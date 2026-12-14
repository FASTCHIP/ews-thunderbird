'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {setImmediate: settle} = require('node:timers/promises');
const {test} = require('node:test');
const vm = require('node:vm');

function load(ctx, ...names) {
  for (const name of names) {
    const filename = `xpi/${name}.js`;
    vm.runInContext(readFileSync(filename, 'utf8'), ctx, {filename});
  }
  return ctx;
}
const scripts = ['zones', 'core', 'meeting-wire'];
const {Ews} = load(vm.createContext({}), ...scripts);
const {soap, m, t} = Ews;
function node(namespaceURI, localName, value = [], attrs = {}) {
  return {namespaceURI, localName, children: Array.isArray(value) ? value : [],
    textContent: typeof value === 'string' ? value : '', getAttribute: name => attrs[name] ?? null};
}
const M = (...args) => node(m, ...args);
const T = (...args) => node(t, ...args);
function response(op, ...payload) {
  const message = M(`${op}ResponseMessage`, [M('ResponseCode', 'NoError'), ...payload], {ResponseClass: 'Success'});
  return {documentElement: node(soap, 'Envelope', [node(soap, 'Body', [
    M(`${op}Response`, [M('ResponseMessages', [message])])
  ])])};
}
const itemId = (id, ck = `v2-${id}`) => T('ItemId', [], {Id: id, ChangeKey: ck});
const folderReply = id => response('GetFolder', M('Folders', [T('CalendarFolder', [T('FolderId', [], {Id: id})])]));
const itemReply = items => response('GetItem', M('Items', items));
const requestedIds = xml => Array.from(xml.matchAll(/<t:ItemId Id="([^"]+)"/g), match => match[1]);

const before = ['before', '2026-12-29T21:00:00Z', '2026-12-30T21:00:00Z', 'Europe/Moscow'];
const broken = ['broken', '2026-12-30T00:00:00Z', '2026-12-31T00:00:00Z', 'QA Grid178 Unknown Zone'];
const after = ['after', '2027-01-02T05:00:00Z', '2027-01-03T05:00:00Z', 'America/New_York'];
const mixed = [before, broken, after];
const expectedNeighbors = [['before', '2026-12-30', '2026-12-31', true], ['after', '2027-01-02', '2027-01-03', true]];
function allDay([id, start, end, zone], details) {
  return T('CalendarItem', [itemId(id), ...(details ? [T('CalendarItemType', 'Single'),
    T('IsAllDayEvent', 'true'), T('IsCancelled', 'false'), T('Start', start), T('End', end),
    T('StartTimeZone', [], {Id: zone})] : [])]);
}
async function snapshot(events, {delta = false, previous = []} = {}) {
  const trace = [], replies = new Map(), folder = 'test-calendar';
  const from = Date.parse('2026-12-28T00:00:00Z'), to = Date.parse('2027-01-04T00:00:00Z');
  const previousSync = delta ? {folder, start: from, end: to, syncState: 'test-saved==', rows: [
    {id: 'broken', ck: 'v1-broken', a: '2026-12-30', b: '2026-12-31', dateOnly: true}
  ]} : undefined;
  const result = await Ews.snapshot({email: 'calendar@example.invalid', from, to, previousSync,
    previous: delta ? previousSync.rows : previous,
    previousCoverage: {covered: [{from, to}]}, cursor: true,
    parser: {parseFromString: token => replies.get(token)},
    async call(op, xml) {
      trace.push(op === 'GetItem' ? [op, ...requestedIds(xml)] : [op]);
      let reply;
      if (op === 'GetFolder') reply = folderReply(folder);
      else if (op === 'FindItem' && !delta) {
        reply = response(op, M('RootFolder', [T('Items', events.map(row => allDay(row, false)))],
          {IncludesLastItemInRange: 'true', TotalItemsInView: String(events.length)}));
      } else if (op === 'GetItem' && !delta) {
        const byId = new Map(events.map(row => [row[0], row]));
        reply = itemReply(requestedIds(xml).map(id => allDay(byId.get(id), true)));
      } else if (op === 'SyncFolderItems' && delta) {
        assert.match(xml, /<m:SyncState>test-saved==<\/m:SyncState>/);
        reply = response(op, M('SyncState', 'test-next=='), M('IncludesLastItemInRange', 'true'),
          M('Changes', events.map(row => T(row === broken ? 'Update' : 'Create', [allDay(row, true)]))));
      } else assert.fail(`Неожиданный вызов: ${op}`);
      const token = `soap-${trace.length}`;
      replies.set(token, reply);
      return token;
    }
  });
  return {result, trace};
}
function assertPartial({result, trace}, expectedRows, expectedTrace) {
  assert.deepEqual(Array.from(result.rows, row => [row.id, row.a, row.b, row.dateOnly]), expectedRows);
  assert.deepEqual(structuredClone(result.skipped), {count: 1, reason: 'UnknownTimeZone'});
  assert.equal(result.coverage.complete, false);
  assert.equal(Object.hasOwn(result, 'syncState'), false);
  assert.deepEqual(trace, expectedTrace);
}

test('Дельта: неизвестная зона между двумя корректными строками', async () => {
  assertPartial(await snapshot(mixed, {delta: true}), expectedNeighbors, [['GetFolder'], ['SyncFolderItems']]);
});
test('Дельта: единственная испорченная строка даёт пустой снимок', async () => {
  assertPartial(await snapshot([broken], {delta: true}), [], [['GetFolder'], ['SyncFolderItems']]);
});
test('Полное чтение: GetItem с испорченной серединой сохраняет точные даты соседей', async () => {
  assertPartial(await snapshot(mixed), expectedNeighbors,
    [['GetFolder'], ['FindItem'], ['GetItem', 'before', 'broken', 'after']]);
});
test('Полное чтение: страница из одной испорченной строки', async () => {
  assertPartial(await snapshot([broken]), [], [['GetFolder'], ['FindItem'], ['GetItem', 'broken']]);
});
test('Полное чтение: совпавшие ChangeKey соседей не требуют GetItem для них', async () => {
  const previous = expectedNeighbors.map(([id, a, b, dateOnly]) => ({id, ck: `v2-${id}`, a, b, dateOnly}));
  assertPartial(await snapshot(mixed, {previous}), expectedNeighbors,
    [['GetFolder'], ['FindItem'], ['GetItem', 'broken']]);
});

const html = readFileSync('xpi/meetings.html', 'utf8');
function dom() {
  class Element {
    value = ''; textContent = ''; hidden = false; checked = false; disabled = false;
    dataset = {}; children = [];
    constructor(tag) { this.tag = tag; }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; this.value = ''; }
    querySelectorAll(tag) { return this.children.filter(child => child.tag === tag); }
    setAttribute() {}
    addEventListener(name, fn) { this[`on${name}`] = fn; }
  }
  const elements = new Map();
  for (const [, tag, attrs, id] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const el = new Element(tag);
    el.hidden = /(?:^|\s)hidden(?:\s|$)/.test(attrs);
    el.value = /\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? '';
    elements.set(id, el);
  }
  const $ = id => elements.get(id) ?? null;
  return {$, document: {getElementById: $, createElement: tag => new Element(tag),
    querySelectorAll: tag => tag === 'button' ? [...elements.values()].filter(el => el.tag === tag).concat($('verbs').children) : []}};
}
const invitation = 'shared-invite'; // Один Id в двух ящиках, разные тема, UID и ChangeKey.
const addr = key => `${key}@example.invalid`;
const meetingStart = '2026-12-14T09:00:00Z';
function meeting(box) {
  const mailbox = email => T('Mailbox', [T('EmailAddress', email)]);
  return T('CalendarItem', [itemId(invitation, `ck-${box.key}`), T('ParentFolderId', [], {Id: `cal-${box.key}`}),
    T('Subject', `${box.key}/${invitation}`), T('UID', `uid-${box.key}`), T('IsMeeting', 'true'),
    T('CalendarItemType', 'Single'), T('Start', meetingStart), T('End', '2026-12-14T10:00:00Z'),
    T('Organizer', [mailbox(addr('organizer'))]), T('RequiredAttendees', [T('Attendee', [mailbox(box.email)])]),
    T('ResponseObjects', [T('AcceptItem')]), T('MyResponseType', 'NoResponseReceived')]);
}
async function ui() {
  const {$, document} = dom();
  const calls = [], bridge = [], replies = new Map();
  const boxes = new Map(['alpha', 'beta'].map(key => [key, {key, hash: key, email: addr(key), ready: true,
    c: {getProperty: () => false}, rows: [{id: invitation}]}]));
  const host = {binding: key => boxes.get(key), offline: () => false, ownerStillMatches: () => true,
    credentials: async () => null, parser: () => ({parseFromString: token => replies.get(token)}),
    uuid: () => 'test-preview-token', hash: value => value, readJournal: async () => ({}),
    async call(box, _auth, op, xml) {
      calls.push(`${box.key}:${op}`);
      let reply;
      if (op === 'GetFolder') reply = folderReply(`cal-${box.key}`);
      else if (op === 'GetItem') {
        assert.deepEqual(requestedIds(xml), [invitation]);
        reply = itemReply([meeting(box)]);
      } else assert.fail(`Неожиданный вызов: ${box.key}:${op}`);
      const token = `soap-${calls.length}`;
      replies.set(token, reply);
      return token;
    }};
  const api = {
    async inspect() { return {calendars: [...boxes.values()].map(b => ({key: b.key, mail: b.email}))}; },
    async meetList(key) {
      bridge.push(['list', key]);
      return boxes.get(key).rows.map(({id}) => ({id, start: meetingStart}));
    },
    async meetInspect(key, source) {
      bridge.push(['inspect', key, source.id]);
      return controller.inspectInvitation(key, source);
    },
    async meetReply(key, source, action, proposal, note) {
      bridge.push(['preview', key, source.id, action]);
      return controller.previewReply(key, source, action, proposal, note);
    },
    async meetConfirm(token) { bridge.push(['confirm']); return controller.confirm(token); }
  };
  const ctx = load(vm.createContext({document, browser: {ewsReader: api}, location: {hash: ''},
    RosterUI: {bind() {}}, PlannerUI: {bind() {}, clearResults() {}},
    OrganizerUI: {bind() {}, reset() {}, isAction: () => false}}), ...scripts, 'meeting-controller');
  const controller = new ctx.MeetingController(host);
  load(ctx, 'meetings');
  await settle();
  $('owner').value = 'alpha';
  await $('owner').onchange();
  await $('tabReply').onclick();
  assert.equal($('replyPanel').hidden, false, $('status').textContent);
  return {$, calls, bridge,
    async open(key) {
      assert.ok($('event').children.some(option => option.value === invitation));
      $('event').value = invitation;
      await $('loadEvent').onclick();
      assert.equal($('details').textContent.split('\n')[0], `${key}/${invitation}`);
      const accept = $('verbs').children.find(button => button.dataset.action === 'accept');
      assert.ok(accept);
      assert.equal(accept.disabled, false);
      return accept;
    }};
}
const lookup = key => [`${key}:GetFolder`, `${key}:GetFolder`, `${key}:GetItem`];
const alphaBridge = [['list', 'alpha'], ['inspect', 'alpha', invitation]];

test('Без onchange: ответ из карточки alpha отклоняется после смены owner.value на beta', async () => {
  const {$, calls, bridge, open} = await ui();
  const accept = await open('alpha');
  $('owner').value = 'beta';
  await accept.onclick();
  assert.equal($('status').textContent, 'Выбран другой почтовый ящик. Откройте приглашение заново.');
  assert.equal($('review').hidden, true);
  assert.equal($('reviewText').textContent, '');
  await $('send').onclick();
  assert.deepEqual(bridge, alphaBridge);
  assert.deepEqual(calls, lookup('alpha'));
});

test('Штатный onchange: старая карточка очищается, то же приглашение открывается в beta', async () => {
  const {$, calls, bridge, open} = await ui();
  const old = await open('alpha');
  assert.equal($('replyCommentRow').hidden, false);
  $('replyComment').value = 'Комментарий только для alpha';
  $('owner').value = 'beta';
  await $('owner').onchange();
  assert.equal($('owner').value, 'beta');
  assert.equal($('details').textContent, '');
  assert.deepEqual($('verbs').children, []);
  assert.equal($('replyComment').value, '');
  assert.equal($('replyCommentRow').hidden, true);
  assert.equal($('review').hidden, true);
  await old.onclick();
  await $('send').onclick();
  assert.deepEqual(bridge, [...alphaBridge, ['list', 'beta']]);
  assert.deepEqual(calls, lookup('alpha'));
  const accept = await open('beta');
  assert.notEqual(accept, old);
  await accept.onclick();
  assert.equal($('review').hidden, false, $('status').textContent);
  assert.deepEqual(bridge, [...alphaBridge, ['list', 'beta'], ['inspect', 'beta', invitation],
    ['preview', 'beta', invitation, 'accept']]);
  assert.deepEqual(calls, [...lookup('alpha'), ...lookup('beta'), ...lookup('beta')]);
});
