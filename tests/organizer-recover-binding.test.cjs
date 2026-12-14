'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sources = ['core.js', 'meeting-controller.js', 'organizer-controller.js'].map(name => {
  const filename = `xpi/${name}`;
  return [fs.readFileSync(filename, 'utf8'), {filename}];
});
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const folder = 'calendar-1';
const values = ({subject, location, start, end}) => ({subject, location, start, end});
const folderReads = [['GetFolder', ''], ['GetFolder', owner]];
const itemRead = ['GetItem', id];
const journalRead = ['readJournal'];
const journalSave = ['saveJournal'];
const refresh = ['refresh'];

async function pendingOperation(kind, withBinding) {
  const meeting = {
    id, folder, uid: 'uid-1', ck: 'ck1', org: owner, mine: 'Organizer', type: 'Single',
    subject: 'Планёрка', location: 'Кабинет', start: '2030-10-25T09:00:00.000Z', end: '2030-10-25T09:30:00.000Z',
    meeting: true, sent: true, cancelled: false, recurring: false, allDay: false,
    complete: true, modify: true, remove: true, cancelAction: true,
    att: [{role: 'Required', email: 'guest@dept.invalid'}],
  };
  const binding = {
    key: owner, email: owner, hash: 'mailbox-1', ready: true, dead: false,
    c: {getProperty: () => false},
    rows: [{id, title: meeting.subject, a: meeting.start, organizer: {address: owner}, guests: meeting.att}],
  };
  const replacement = {...binding};
  let current = binding;
  let entries = {};
  let nextToken = 0;
  let submitted;
  const events = [];
  const posts = [];
  const submissions = [];
  const post = kind === 'change' ? 'UpdateItem' : 'CreateItem';
  const ctx = vm.createContext({
    MeetingWire: {
      folderRequest: (name, email) => ({name, email}),
      parseFolder: (_parser, response) => response,
    },
    OrganizerWire: {
      values, edit: values, eq: (a, b) => JSON.stringify(values(a)) === JSON.stringify(values(b)),
      reason: text => text,
      detailXml: item => ({id: item}),
      detail: (_parser, response) => response,
      changeXml: (item, _ck, _old, draft, mark) => ({id: item, draft, mark}),
      cancelXml: item => ({id: item}),
      ack() {},
      cancelAck: (_parser, response) => ({identity: {id: response.id}, slotStatus: 'verified'}),
    },
  });
  for (const [source, options] of sources) vm.runInContext(source, ctx, options);
  const ctl = new ctx.OrganizerController({
    binding: key => key === owner ? current : null,
    offline: () => false,
    ownerStillMatches: box => box === binding || box === replacement,
    credentials: async box => { assert.equal(box, binding); return 'synthetic'; },
    parser: () => null,
    uuid: () => `token-${++nextToken}`,
    hash: value => value,
    refresh(key) { assert.equal(key, owner); events.push(refresh); },
    async readJournal(box) {
      assert.equal(box, binding);
      events.push(journalRead);
      return structuredClone(entries);
    },
    async saveJournal(box, value) {
      assert.equal(box, binding);
      events.push(journalSave);
      entries = structuredClone(value);
    },
    async call(box, auth, op, body) {
      assert.equal(box, binding);
      assert.equal(auth, 'synthetic');
      if (op === 'GetFolder') {
        assert.equal(body.name, 'calendar');
        events.push([op, body.email]);
        return folder;
      }
      assert.equal(body.id, id);
      events.push([op, body.id]);
      if (op === 'GetItem') return structuredClone(meeting);
      assert.equal(op, post);
      posts.push(op);
      submitted = body;
      return {id};
    },
  });
  // Проверяем отсечку в confirm отдельно от повторной проверки привязки в io().
  const submit = ctl.submit;
  ctl.submit = function (preview) {
    submissions.push(preview.kind);
    return submit.call(this, preview);
  };
  const alias = ctl.guardKey(binding, id);
  const {stamp} = await ctl.orgInspect(owner, id);
  const input = kind === 'change' ? {...values(meeting), subject: 'Обновлённая планёрка'} : {reason: ''};
  const {token} = await ctl.orgPreview(owner, id, stamp, kind, input);
  const {token: second} = await ctl.orgPreview(owner, id, stamp, kind, input);
  const savedBinding = ctl.previews.get(token).binding;
  assert.equal(savedBinding, binding);
  assert.equal(ctl.previews.get(second).binding, binding);
  if (!withBinding) {
    delete ctl.previews.get(token).binding;
    delete ctl.previews.get(second).binding;
  }
  events.length = 0;
  assert.deepEqual({...await ctl.confirm(token)}, {
    accepted: true, verified: false, duplicate: false,
    ...(kind === 'cancel' ? {slotStatus: 'verified'} : {}),
  });
  assert.deepEqual(events, [journalRead, ...folderReads, itemRead, journalRead,
    journalRead, journalSave, [post, id], journalRead, journalSave, itemRead, refresh]);
  assert.deepEqual(posts, [post]);
  assert.equal(entries[alias]?.state, 'pending');
  assert.equal(entries[alias].orgOp, kind);
  assert.equal(entries[alias].ack, true);

  // Продукт хранит binding в предпросмотре, не в журнале. Для варианта
  // с полем добавляем сериализуемый снимок именно этой привязки в фикстуру.
  if (withBinding) entries[alias].binding = JSON.parse(JSON.stringify(savedBinding));
  else delete entries[alias].binding;
  assert.equal(Object.hasOwn(entries[alias], 'binding'), withBinding);
  events.length = 0;
  return {
    events, posts, submissions, post, alias, journal: () => structuredClone(entries),
    recover: () => ctl.orgRecover(owner, id),
    confirmAgain: () => ctl.confirm(second),
    replaceBinding() {
      assert.notEqual(replacement, ctl.previews.get(second).binding);
      current = replacement;
      assert.equal(ctl.mailbox(owner), replacement);
    },
    apply() {
      if (kind === 'change') Object.assign(meeting, submitted.draft, {ck: 'ck2', mark: submitted.mark});
      else meeting.cancelled = true;
    },
    mismatch() { meeting.uid = 'another-uid'; },
    disconnect(mode) {
      if (mode === 'мёртвая') binding.dead = true;
      else current = null;
    },
  };
}

for (const kind of ['change', 'cancel']) {
  test(`${kind}: confirm отклоняет другую живую привязку и сохраняет предыдущий pending`, async () => {
    // Положительный контроль: первый confirm с неизменной привязкой прошёл и отправил один POST.
    const h = await pendingOperation(kind, true);
    assert.deepEqual(h.submissions, [kind]);
    const before = h.journal();
    const postCount = h.posts.length;

    h.replaceBinding();
    await assert.rejects(h.confirmAgain(), {code: 'PreviewExpired'});
    assert.deepEqual(h.events, []);
    assert.deepEqual(h.posts.slice(postCount), []);
    assert.deepEqual(h.posts, [h.post]);
    assert.deepEqual(h.journal(), before);
    assert.equal(h.journal()[h.alias]?.state, 'pending');
    assert.deepEqual(h.submissions, [kind], 'confirm не должен передавать просроченный токен в submit');
  });
}

for (const withBinding of [true, false]) {
  const schema = withBinding ? 'pending со снимком binding' : 'старый pending без binding';
  for (const kind of ['change', 'cancel']) {
    const name = `${kind}: ${schema}`;
    test(`${name}: подтверждённый результат снимает блокировку ровно один раз`, async () => {
      const h = await pendingOperation(kind, withBinding);
      const {sig} = h.journal()[h.alias];
      h.apply();
      assert.deepEqual({...await h.recover()}, {verified: true, kind});
      assert.deepEqual(h.events, [journalRead, ...folderReads, itemRead, journalRead, journalSave, refresh]);
      const journal = h.journal();
      assert.ok(Number.isFinite(journal[sig]?.at));
      assert.deepEqual(journal, {[sig]: {state: 'sent', at: journal[sig].at, verified: true}});
      await assert.rejects(h.recover(), {code: 'NothingPending'});
      assert.deepEqual(h.events, [journalRead, ...folderReads, itemRead, journalRead, journalSave, refresh, journalRead]);
      assert.deepEqual(h.journal(), journal);
      assert.deepEqual(h.posts, [h.post]);
    });

    test(`${name}: другая встреча сохраняет блокировку и не допускает второй POST`, async () => {
      const h = await pendingOperation(kind, withBinding);
      const journal = h.journal();
      h.apply();
      h.mismatch();
      await assert.rejects(h.recover(), {code: 'OrganizerUncertain'});
      const recovery = [journalRead, ...folderReads, itemRead, ...(kind === 'change' ? [itemRead] : [])];
      assert.deepEqual(h.events, recovery);
      await assert.rejects(h.confirmAgain(), {code: 'OrganizerUncertain'});
      assert.deepEqual(h.events, [...recovery, journalRead]);
      assert.deepEqual(h.journal(), journal);
      assert.deepEqual(h.posts, [h.post]);
    });

    for (const mode of ['мёртвая', 'отсутствующая']) {
      test(`${name}: ${mode} привязка даёт Unavailable без записи`, async () => {
        const h = await pendingOperation(kind, withBinding);
        const journal = h.journal();
        h.disconnect(mode);
        await assert.rejects(h.recover(), {code: 'Unavailable'});
        assert.deepEqual(h.events, []);
        assert.deepEqual(h.journal(), journal);
        assert.deepEqual(h.posts, [h.post]);
      });
    }
  }

  test(`change: ${schema}: исходная встреча разрешает только ручной повтор`, async () => {
    const h = await pendingOperation('change', withBinding);
    assert.deepEqual({...await h.recover()}, {applied: false, retry: true});
    assert.deepEqual(h.events, [journalRead, ...folderReads, itemRead, itemRead, journalRead, journalSave, refresh]);
    assert.deepEqual(h.journal(), {});
    assert.deepEqual(h.posts, [h.post]);
  });
}
