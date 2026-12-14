'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');

const owner = 'organizer@dept.invalid', guest = 'guest@dept.invalid';
const date = '2026-12-14', audience = 'SendToNone';
const old = {start: `${date}T09:00:00.000Z`, end: `${date}T09:30:00.000Z`};
const change = {start: `${date}T10:00:00.000Z`, end: `${date}T10:30:00.000Z`};
const ck1 = 'CK1', ck2 = 'CK2';

function boot() {
  const ctx = vm.createContext({URL, Intl});
  for (const file of ['zones.js', 'core.js', 'recurrence.js', 'meeting-wire.js', 'organizer-wire.js',
    'meeting-controller.js', 'organizer-controller.js', 'occurrence-controller.js']) {
    const source = fs.readFileSync(`xpi/${file}`, 'utf8');
    vm.runInContext(source, ctx, {filename: file});
  }
  const W = ctx.MeetingWire, O = ctx.OrganizerWire;
  // Подменяем декодирование ответов, но не построение исходящих SOAP-запросов.
  const decoded = (_, response) => response;
  Object.assign(W, {parseFolder: decoded, series: decoded, occurrenceRead: decoded, occurrenceAck: decoded});
  O.detail = decoded;

  const common = {folder: 'calendar', uid: 'series-uid', organizer: owner, subject: 'Планёрка',
    cancelled: false, allDay: false, isMeeting: true, guests: [guest], startTz: 'UTC'};
  const master = {...common, id: 'master', itemType: 'RecurringMaster', ck: ck1,
    start: '2026-12-07T09:00:00.000Z', end: '2026-12-07T09:30:00.000Z',
    recurrence: {type: 'Weekly', interval: 1, days: ['Monday'], firstDay: 'Monday',
      range: {kind: 'none', start: '2026-12-07'}}};
  const occ = {...common, ...old, id: 'occurrence', ck: ck1, itemType: 'Occurrence',
    seriesId: master.id, recurrenceId: old.start};
  let detailCk;
  const detail = () => ({...occ, ck: detailCk ?? occ.ck, type: occ.itemType, org: owner,
    mine: 'Organizer', meeting: true, sent: true, modify: true, remove: true, complete: true,
    att: [{email: guest, role: 'Required'}]});
  const binding = {key: owner, email: owner, hash: 'mailbox', ready: true, c: {getProperty: () => false}};
  const writes = [];
  let saves = 0;
  let journal = Buffer.from(`{\n  "unrelated": {"state":"sent","at":${Date.now()},"verified":true}\n}\n`);
  const ctl = new ctx.OccurrenceController({
    binding: key => key === owner ? binding : null,
    offline: () => false, ownerStillMatches: () => true, credentials: async () => ({}), parser: () => ({}),
    uuid: () => 'preview-token', hash: value => createHash('sha256').update(value).digest('hex'),
    readJournal: async () => JSON.parse(journal.toString('utf8')),
    saveJournal: async (_, entries) => {saves++; journal = Buffer.from(JSON.stringify(entries));},
    refresh() {},
    async call(_, __, op, xml) {
      if (op === 'GetFolder') return master.folder;
      if (op === 'GetItem') {
        if (xml === W.seriesRequest(master.id)) return {...master};
        if (xml === W.occurrenceReadRequest(master.id, master.ck, 2)) return {...occ};
        // Подтверждение читает деталь по ItemId через seriesRequest; полная форма с правами
        // запрашивается при предпросмотре. Обе адресуют один и тот же элемент на сервере.
        if (xml === W.seriesRequest(occ.id) || xml === O.detailXml(occ.id)) return detail();
      } else {
        writes.push({op, xml});
        if (op === 'UpdateItem') {
          // ACK намеренно успешен даже при старом ключе: проверяем отказ клиента до SOAP,
          // а не Stale, полученный в результате серверного конфликта на записи.
          Object.assign(occ, change);
          return {id: occ.id, ck: occ.ck};
        }
      }
      assert.fail(`Неожиданный SOAP-запрос: ${op} ${xml}`);
    }});
  return {ctl, writes, saves: () => saves, snapshot: () => Buffer.from(journal),
    preview: () => ctl.occPreview(owner, master.id, {date, audience, change}),
    advance: () => {master.ck = occ.ck = ck2;},
    setDetailCk: ck => {detailCk = ck;}};
}

async function previewAtCK1(h) {
  const view = await h.preview();
  assert.ok(view.token);
  assert.equal(view.audience, audience);
  const p = h.ctl.previews.get(view.token);
  assert.equal(p.ck, ck1);
  assert.equal(p.occCk, ck1);
  assert.deepEqual(h.writes, []);
  return view.token;
}

function assertUnchanged(h, before) {
  assert.deepEqual(h.writes.map(({op}) => op), [], 'не должно быть ни одного SOAP-запроса записи');
  assert.equal(h.saves(), 0);
  assert.deepEqual(h.snapshot(), before);
}

test('SendToNone: CK2 в свежих чтениях и детали не заменяет CK1 токена', async () => {
  const h = boot();
  const token = await previewAtCK1(h), before = h.snapshot();
  h.advance();
  await assert.rejects(h.ctl.confirm(token), {code: 'Stale'});
  assertUnchanged(h, before);
  await assert.rejects(h.ctl.confirm(token), {code: 'PreviewExpired'});
  assertUnchanged(h, before);
});

test('SendToNone: один лишь CK2 в GetItem по ItemId даёт Stale при свежем токене CK1', async () => {
  const h = boot();
  const token = await previewAtCK1(h), before = h.snapshot();
  h.setDetailCk(ck2);
  await assert.rejects(h.ctl.confirm(token), {code: 'Stale'});
  assertUnchanged(h, before);
});

test('SendToNone: совпадающие ключи дают один UpdateItem без рассылки', async () => {
  const h = boot();
  const token = await previewAtCK1(h);
  assert.deepEqual({...await h.ctl.confirm(token)}, {accepted: true, verified: true, duplicate: false});
  assert.deepEqual(h.writes.map(({op}) => op), ['UpdateItem']);
  assert.match(h.writes[0].xml, /<m:UpdateItem\b[^>]*\bSendMeetingInvitationsOrCancellations="SendToNone"/);
});
