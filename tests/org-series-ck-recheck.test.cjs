'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');

const owner = 'owner@dept.invalid', guest = 'guest@dept.invalid';
const master = 'master', instance = 'instance', folder = 'calendar', key = 'binding';
const start = '2030-07-01T13:00:00Z', end = '2030-07-01T14:00:00Z';
const paths = ['RecurringMaster', 'Occurrence', 'Exception'];
const element = namespaceURI => (localName, children = [], attrs = {}, textContent = '') => ({
  namespaceURI, localName, children, textContent,
  getAttribute: name => Object.hasOwn(attrs, name) ? attrs[name] : null,
});
const t = element('http://schemas.microsoft.com/exchange/services/2006/types');
const m = element('http://schemas.microsoft.com/exchange/services/2006/messages');
const s = element('http://schemas.xmlsoap.org/soap/envelope/');
const field = (name, value) => t(name, [], {}, String(value));
const mailbox = email => t('Mailbox', [field('RoutingType', 'SMTP'), field('EmailAddress', email)]);
const parser = {parseFromString: doc => doc};

function response(op, name, child) {
  const message = m(`${op}ResponseMessage`, [m('ResponseCode', [], {}, 'NoError'), m(name, [child])],
    {ResponseClass: 'Success'});
  return {documentElement: s('Envelope', [s('Body', [m(`${op}Response`, [m('ResponseMessages', [message])])])])};
}

function item(id, type, ck) {
  // undefined моделирует отсутствие XML-атрибута (getAttribute → null), '' — ChangeKey="".
  const attrs = ck === undefined ? {Id: id} : {Id: id, ChangeKey: ck};
  const values = {CalendarItemType: type, UID: 'series-uid', Subject: 'Встреча', Start: start, End: end,
    IsAllDayEvent: false, IsMeeting: true, IsCancelled: false, IsRecurring: true,
    MeetingRequestWasSent: true, MyResponseType: 'Organizer'};
  const children = [t('ItemId', [], attrs), t('ParentFolderId', [], {Id: folder}),
    ...Object.entries(values).map(([name, value]) => field(name, value)), t('Organizer', [mailbox(owner)]),
    t('RequiredAttendees', [t('Attendee', [mailbox(guest)])]),
    t('EffectiveRights', [field('Modify', true), field('Delete', true)]), t('ResponseObjects', [t('CancelCalendarItem')])];
  if (id === master) children.push(t('Recurrence', [t('DailyRecurrence', [field('Interval', 1)]),
    t('NoEndRecurrence', [field('StartDate', '2030-07-01')])]));
  else children.push(t('SeriesId', [], {Id: master}), field('RecurrenceId', start));
  return t('CalendarItem', children);
}

function fixture(path, seriesCk, detailCk) {
  const env = vm.createContext({Intl, URL});
  for (const name of ['zones', 'core', 'recurrence', 'meeting-wire', 'organizer-wire',
    'meeting-controller', 'organizer-controller', 'occurrence-controller']) {
    const filename = `xpi/${name}.js`;
    const source = readFileSync(filename, 'utf8');
    vm.runInContext(source, env, {filename});
  }
  const id = path === 'RecurringMaster' ? master : instance;
  const calls = [], writes = [], journalReads = [], cardTimes = [];
  const utcToWall = env.Recurrence.utcToWall;
  env.Recurrence.utcToWall = (instant, zone) => {
    cardTimes.push(instant);
    return utcToWall(instant, zone);
  };
  const calendar = {getProperty: () => false};
  const b = {key, email: owner, hash: 'test-box', ready: true, gen: 1, c: calendar,
    rows: [{id, a: start, title: 'Встреча', organizer: {address: owner}, guests: [guest], itemType: path}]};
  const rows = b.rows;
  const snapshot = ({c, ...data}) => structuredClone(data);
  const before = snapshot(b);
  const tag = op => () => { writes.push(op); };
  const ctl = new env.OccurrenceController({
    binding: k => k === key ? b : null, offline: () => false, ownerStillMatches: () => true,
    credentials: async () => null, parser: () => parser, hash: v => createHash('sha256').update(v).digest('hex'),
    readJournal: async box => { journalReads.push(box); return {}; },
    saveJournal: tag('saveJournal'), refresh: tag('refresh'),
    async call(box, _auth, op, body) {
      assert.equal(box, b, 'использована исходная привязка');
      if (op === 'GetFolder') {
        calls.push([op]);
        return response(op, 'Folders', t('CalendarFolder', [t('FolderId', [], {Id: folder})]));
      }
      if (op !== 'GetItem') {
        writes.push(op);
        assert.fail(`Неожиданный SOAP: ${op}`);
      }
      const itemId = /<t:ItemId Id="([^"]+)"/.exec(body)?.[1];
      const series = body.includes('calendar:RecurrenceId');
      calls.push([op, itemId, series ? 'series' : 'detail']);
      assert.ok(itemId === master || itemId === id, `Неожиданный ItemId: ${itemId}`);
      return response(op, 'Items', item(itemId, itemId === master ? 'RecurringMaster' : path,
        itemId === master ? (series ? seriesCk : detailCk) : 'instance-ck'));
    },
  });
  const detail = itemId => ['GetItem', itemId, 'detail'];
  const series = itemId => ['GetItem', itemId, 'series'];
  return {env, inspect: () => ctl.orgInspect(key, id), assertReadOnly(built) {
    const expected = id === master ? [detail(master), series(master)] :
      [detail(instance), series(instance), series(master), detail(master)];
    assert.deepEqual(calls, [['GetFolder'], ['GetFolder'], ...expected], `${path}: точный набор чтений`);
    assert.deepEqual(cardTimes, built ? [start, end] : [], `${path}: построение карточки`);
    assert.deepEqual(journalReads, built ? [b] : [], 'только чтение журнала для готовой карточки');
    assert.deepEqual(writes, [], 'нет записи SOAP, записи журнала или обновления календаря');
    assert.equal(ctl.previews.size, 0, 'нет токенов предпросмотра');
    assert.equal(ctl.h.binding(key), b);
    assert.equal(b.c, calendar);
    assert.equal(b.rows, rows);
    assert.deepEqual(snapshot(b), before, 'данные привязки и строки не изменились');
  }};
}

async function rejectsCard(h, label) {
  await assert.rejects(h.inspect(), {code: 'InvalidResponse'}, label);
  h.assertReadOnly(false);
}

test('совпадающие непустые версии: карточка серии с версией и правами мастера', async () => {
  for (const path of paths) {
    const h = fixture(path, 'master-ck', 'master-ck');
    const card = await h.inspect();
    assert.equal(card.kind, 'seriesReadOnly');
    assert.equal(card.id, master);
    assert.equal(card.key, key);
    assert.deepEqual([...card.roster.addresses], [guest]);
    assert.match(card.stamp, /^[a-f0-9]{64}$/);
    assert.deepEqual([card.pending, card.canChange, card.canCancel], [false, true, true]);
    assert.equal(Object.hasOwn(card, 'token'), false);
    h.assertReadOnly(true);
  }
});

for (const [label, seriesCk, detailCk] of [
  ['пустой ключ в метаданных мастера', '', 'master-ck'],
  ['пустой ключ в detail мастера', 'master-ck', ''],
  ['оба ключа мастера пусты', '', ''],
  ['разные непустые ключи мастера', 'master-ck', 'other-ck'],
]) test(`${label}: InvalidResponse`, async () => {
  for (const path of paths) await rejectsCard(fixture(path, seriesCk, detailCk), path);
});

test('отсутствующий ChangeKey и ChangeKey="" дают одинаковую пустую версию, но не карточку', async () => {
  for (const ck of [undefined, '']) {
    const xmlItem = item(master, 'RecurringMaster', ck);
    const xml = response('GetItem', 'Items', xmlItem);
    assert.equal(xmlItem.children[0].getAttribute('ChangeKey'), ck ?? null);
    for (const path of paths) {
      const h = fixture(path, 'master-ck', ck);
      if (path === 'RecurringMaster') {
        // Ews.key сводит null и '' к ''; OrganizerWire.detail с ckOptional не синтезирует версию.
        assert.equal(h.env.OrganizerWire.detail(parser, xml, master, {ckOptional: true}).ck, '');
        assert.throws(() => h.env.OrganizerWire.detail(parser, xml, master), {code: 'InvalidId'});
        assert.equal(h.env.MeetingWire.series(parser, xml).ck, '');
      }
      await rejectsCard(h, `${path}: пустой detail`);
      await rejectsCard(fixture(path, ck, 'master-ck'), `${path}: пустые метаданные`);
    }
  }
});
