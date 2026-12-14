'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');

const owner = 'organizer@dept.invalid', guest = 'guest@dept.invalid';
const quiet = 'SendToNone', all = 'SendToAllAndSaveCopy';
const date = '2030-02-01';
const old = {start: `${date}T09:00:00.000Z`, end: `${date}T10:00:00.000Z`};
const change = {start: `${date}T11:00:00.000Z`, end: `${date}T12:00:00.000Z`};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function boot({detail = {}, reread = {}} = {}) {
  const roster = [{email: guest, role: 'Required'}];
  const master = {id: 'series', ck: 'master-key', folder: 'calendar', uid: 'series-uid',
    itemType: 'RecurringMaster', organizer: owner, subject: 'Планёрка', guests: [guest],
    recurrence: {type: 'Daily', interval: 1}, ...old};
  const occ = {id: 'slot', ck: 'slot-key', folder: master.folder, uid: master.uid,
    itemType: 'Occurrence', seriesId: master.id, organizer: owner, recurrenceId: old.start, ...old};
  const full = {id: occ.id, ck: occ.ck, folder: occ.folder, uid: occ.uid, type: occ.itemType,
    org: owner, mine: 'Organizer', allDay: false, meeting: true, sent: true, cancelled: false,
    modify: true, remove: true, complete: true, att: roster, ...detail};
  const series = {...full, id: master.id, ck: master.ck, type: master.itemType, complete: true, att: roster};
  const b = {key: owner, email: owner, hash: 'mailbox', ready: true, c: {getProperty: () => false}};
  const writes = [], saves = [], detailReads = [];
  let entries = {}, tokens = 0, slotReads = 0;
  const W = {seriesRequest: id => ({id}), series: (_, response) => response,
    occurrenceReadRequest: (id, ck, index) => ({id, ck, index}), occurrenceRead: (_, response) => response,
    occurrenceChange: (id, ck, index, values, audience) => ({id, ck, index, values, audience}),
    cancelOccurrence: (id, ck, index, audience) => ({id, ck, index, audience})};
  const ctx = vm.createContext({MeetingWire: W,
    OrganizerWire: {detailXml: id => ({detail: id}), detail: (_, response) => response},
    Ews: {Fault: class extends Error {constructor(code) {super(code); this.code = code;}}}});
  for (const file of ['meeting-controller.js', 'organizer-controller.js', 'occurrence-controller.js']) {
    vm.runInContext(fs.readFileSync(`xpi/${file}`, 'utf8'), ctx, {filename: file});
  }
  const ctl = new ctx.OccurrenceController({binding: key => key === owner ? b : null,
    offline: () => false, ownerStillMatches: () => true, credentials: async () => ({}), parser: () => ({}),
    uuid: () => `token-${++tokens}`, hash: value => createHash('sha256').update(value).digest('hex'),
    readJournal: async () => structuredClone(entries), refresh() {},
    saveJournal: async (_, next) => {entries = structuredClone(next); saves.push(entries);},
    async call(_, __, op, req) {
      if (op !== 'GetItem') {
        writes.push(op);
        throw new Error('Ответ на запись потерян');
      }
      if (req.detail) {
        detailReads.push(req.detail);
        assert.ok([occ.id, master.id].includes(req.detail));
        return req.detail === occ.id ? full : series;
      }
      if (req.index) {
        assert.equal(req.index, 2);
        return ++slotReads === 2 ? {...occ, ...reread} : occ;
      }
      assert.ok([occ.id, master.id].includes(req.id));
      return req.id === occ.id ? (slotReads === 2 ? {...occ, ...reread} : occ) : master;
    }});
  ctl.owned = async () => master.folder;
  ctl.slot = () => ({index: 2, start: old.start});
  const preview = (cancel, audience = quiet) => cancel ? ctl.occCancelPreview(owner, master.id, {date, audience}) :
    ctl.occPreview(owner, master.id, {date, audience, change});
  return {ctl, preview, writes, saves, detailReads, tokens: () => tokens, journal: () => entries};
}

function assertNoWrites(h) {
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.saves, []);
  assert.deepEqual(h.journal(), {});
}

async function refuses(h, cancel, code, audience = quiet) {
  await assert.rejects(h.preview(cancel, audience), {code});
  assert.equal(h.tokens(), 0);
  assert.equal(h.ctl.previews.size, 0);
  assertNoWrites(h);
}

for (const [cancel, right, op] of [[false, 'modify', 'UpdateItem'], [true, 'remove', 'DeleteItem']]) {
  test(`${op}: без права ${right} — OrganizerRights до токена и записи`, async () => {
    for (const value of [false, undefined]) {
      await refuses(boot({detail: {[right]: value}}), cancel, 'OrganizerRights');
    }
  });

  test(`${op}: неполный или пустой состав разрешён только без рассылки`, async () => {
    for (const detail of [{complete: false}, {att: []}]) {
      const h = boot({detail});
      const view = await h.preview(cancel);
      assert.equal(view.token, 'token-1');
      assert.equal(view.notify, false);
      assert.equal(view.recipients.length, 0);
      assert.equal(Object.hasOwn(view, 'masterRoster'), false);
      assert.deepEqual(h.detailReads, ['slot']);
      assertNoWrites(h);
      await refuses(boot({detail}), cancel, 'RosterInvalid', all);
    }
  });

  test(`${op}: чужой слот, устаревшие данные и чужой организатор`, async () => {
    await refuses(boot({reread: {id: 'sibling-slot'}}), cancel, 'SlotChanged');
    await refuses(boot({reread: {ck: 'updated-key'}}), cancel, 'Stale');
    await refuses(boot({detail: {ck: 'other-key'}}), cancel, 'Stale');
    await refuses(boot({detail: {org: 'other@dept.invalid'}}), cancel, 'NotOrganizer');
  });

  test(`${op}: при потере ответа остаётся ровно одна pending-запись своей подписи`, async () => {
    const h = boot({detail: {att: [], [cancel ? 'modify' : 'remove']: false}});
    const {token} = await h.preview(cancel);
    assertNoWrites(h);
    await assert.rejects(h.ctl.confirm(token), {code: 'OccurrenceUncertain'});
    assert.deepEqual(h.writes, [op]);
    assert.equal(h.saves.length, 1);
    const alias = hash(['occ-lock-v1', owner, 'series', 2]);
    const sig = hash(cancel ? ['occ-cancel-v1', owner, 'series', 'master-key', 2, quiet] :
      ['occ-command-v1', owner, 'series', 'master-key', 2, change.start, change.end, quiet]);
    const entries = h.journal();
    assert.deepEqual(Object.keys(entries), [alias]);
    const {state, sig: actualSig, occId, audience} = entries[alias];
    assert.deepEqual({state, actualSig, occId, audience},
      {state: 'pending', actualSig: sig, occId: 'slot', audience: quiet});
  });
}
