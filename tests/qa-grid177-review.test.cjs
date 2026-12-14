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
const {Ews} = load(vm.createContext({}), 'zones', 'core', 'meeting-wire');
const {soap, m, t} = Ews;
const unknown = 'QA Grid177 Unknown Zone';
function element(namespaceURI, localName, content = [], attrs = {}) {
  return {namespaceURI, localName, textContent: typeof content === 'string' ? content : '',
    children: typeof content === 'string' ? [] : content, getAttribute: name => attrs[name] ?? null};
}
const types = (name, value, attrs) => element(t, name, value, attrs);
const msg = (name, value, attrs) => element(m, name, value, attrs);
function soapOK(op, ...payload) {
  const result = msg(`${op}ResponseMessage`, [msg('ResponseCode', 'NoError'), ...payload], {ResponseClass: 'Success'});
  return {documentElement: element(soap, 'Envelope', [element(soap, 'Body', [
    msg(`${op}Response`, [msg('ResponseMessages', [result])])
  ])])};
}
const itemId = (id, ck = `ck-${id}`) => types('ItemId', [], {Id: id, ChangeKey: ck});
const folderReply = id => soapOK('GetFolder', msg('Folders', [types('CalendarFolder', [types('FolderId', [], {Id: id})])]));
function allDay(id, start, end, zone, endZone) {
  const fields = [itemId(id), types('CalendarItemType', 'Single'), types('IsAllDayEvent', 'true'),
    types('IsCancelled', 'false'), types('Start', start), types('End', end)];
  if (zone !== undefined) fields.push(types('StartTimeZone', [], {Id: zone}));
  if (endZone !== undefined) fields.push(types('EndTimeZone', [], {Id: endZone}));
  return types('CalendarItem', fields);
}
function snapshot(full, {delta, localZone} = {}) {
  const trace = [];
  const replies = new Map([
    ['GetFolder', folderReply('qa-folder')],
    ['FindItem', soapOK('FindItem', msg('RootFolder', [types('Items', full.map(row =>
      types('CalendarItem', [row.children[0]])))], {IncludesLastItemInRange: 'true', TotalItemsInView: String(full.length)}))],
    ['GetItem', soapOK('GetItem', msg('Items', full))]
  ]);
  if (delta) replies.set('SyncFolderItems', soapOK('SyncFolderItems', msg('SyncState', 'qa-next'),
    msg('IncludesLastItemInRange', 'true'), msg('Changes', delta.map(row => types('Create', [row])))));
  const result = Ews.snapshot({email: 'calendar@example.invalid', localZone, initialSync: !!delta,
    from: Date.parse('2026-12-01T00:00:00Z'), to: Date.parse('2027-01-03T00:00:00Z'),
    async call(op) { trace.push(op); assert.ok(replies.has(op), op); return op; },
    parser: {parseFromString: token => replies.get(token)}});
  return {result, trace};
}
const dates = rows => Array.from(rows, r => [r.id, r.a, r.b, r.dateOnly]);
const reads = ['GetFolder', 'FindItem', 'GetItem'];

for (const [value, expected] of [
  ['2026-12-14T00:00:00+03:00', '2026-12-14'], ['2026-12-14T00:00:00-05:00', '2026-12-14'],
  ['2026-12-14T20:00:00-05:00', '2026-12-14'],
  ['2027-01-01T00:00:00.000001+14:00', '2027-01-01'],
  ['2026-12-31T23:59:59.999999-12:00', '2026-12-31']
]) {
  test(`civil: неизвестная зона, ${value}`, () => {
    assert.equal(Ews.civil(value, unknown, 'UTC'), expected);
  });
}
test('civil: Z при неизвестной и известной зонах; пустая зона и отказ fallback', () => {
  const utc = '2026-12-31T23:59:59.999Z';
  const offset = '2026-12-31T23:59:59.999-12:00';
  assert.throws(() => Ews.civil(utc, unknown, 'Europe/Moscow'), {code: 'UnknownTimeZone'});
  assert.equal(Ews.civil(utc, 'Russian Standard Time', unknown), '2027-01-01');
  assert.equal(Ews.civil(offset, '', 'Europe/Moscow'), '2027-01-01');
  for (const value of [utc, offset]) {
    assert.throws(() => Ews.civil(value, '', unknown), {code: 'UnknownTimeZone'});
  }
});
test('снимок: IsAllDayEvent=true без тегов зон и без переданной зоны профиля', async () => {
  const row = allDay('no-zones', '2026-12-30T23:00:00-12:00', '2026-12-31T23:00:00-12:00');
  const {result, trace} = snapshot([row]);
  assert.deepEqual(dates((await result).rows), [['no-zones', '2026-12-31', '2027-01-01', true]]);
  assert.deepEqual(trace, reads);
});
test('снимок: явное смещение первого элемента не влияет на известную зону второго', async () => {
  const local = allDay('local', '2026-12-30T23:00:00-12:00', '2026-12-31T23:00:00-12:00', unknown, 'another unknown zone');
  const utc = allDay('utc', '2026-12-30T23:00:00-12:00', '2026-12-31T23:00:00-12:00', 'UTC');
  const {result, trace} = snapshot([], {delta: [local, utc]});
  const page = await result;
  assert.equal(page.syncState, 'qa-next');
  assert.deepEqual(dates(page.rows), [
    ['local', '2026-12-30', '2026-12-31', true], ['utc', '2026-12-31', '2027-01-01', true]]);
  assert.deepEqual(trace, ['GetFolder', 'SyncFolderItems']);
});
test('снимок: строка с неизвестной зоной и `Z` пропускается и в дельте, и при полном чтении', async () => {
  // Правка координатора после grid178/R1: снимок аудита описывал прежнее ограничение (отказ всей
  // страницы). Теперь плохая строка отбрасывается, соседние сохраняются, пропуск виден вызывающему.
  const good = allDay('next', '2026-12-29T23:30:00Z', '2026-12-30T23:30:00Z', 'Europe/Moscow');
  const bad = allDay('broken', '2026-12-30T00:00:00Z', '2026-12-31T00:00:00Z', unknown);
  const {result, trace} = snapshot([good], {delta: [bad, good]});
  const page = await result;
  assert.equal(page.syncState, undefined);
  assert.deepEqual(dates(page.rows), [['next', '2026-12-30', '2026-12-31', true]]);
  assert.deepEqual(structuredClone(page.skipped), {count: 1, reason: 'UnknownTimeZone'});
  assert.equal(page.coverage.complete, false);
  assert.deepEqual(trace, ['GetFolder', 'SyncFolderItems']);
  const full = snapshot([bad, good]);
  const fullPage = await full.result;
  assert.deepEqual(dates(fullPage.rows), [['next', '2026-12-30', '2026-12-31', true]]);
  assert.deepEqual(structuredClone(fullPage.skipped), {count: 1, reason: 'UnknownTimeZone'});
  assert.deepEqual(full.trace, reads);
});
test('снимок: InvalidDate и InvalidAllDay не подменяются UnknownTimeZone', async () => {
  const start = '2026-12-30T09:00:00+14:00';
  assert.throws(() => Ews.civil('not-a-date', unknown, 'UTC'), {code: 'InvalidDate'});
  for (const [end, code] of [
    ['2026-12-31T00:00:00+14:99', 'InvalidDate'],
    ['2026-12-30T08:00:00+14:00', 'InvalidDate'],
    ['2026-12-30T10:00:00+14:00', 'InvalidAllDay']
  ]) {
    const {result, trace} = snapshot([allDay('broken', start, end, unknown)]);
    await assert.rejects(result, {code});
    assert.deepEqual(trace, reads);
  }
});

function latch() {
  let release;
  const pause = new Promise(resolve => { release = resolve; });
  return {pause, release};
}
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
    const node = new Element(tag);
    node.hidden = /(?:^|\s)hidden(?:\s|$)/.test(attrs);
    node.value = /\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? '';
    elements.set(id, node);
  }
  const $ = id => elements.get(id) ?? null;
  return {$, document: {getElementById: $, createElement: tag => new Element(tag),
    querySelectorAll: tag => tag === 'button' ? [...elements.values()].filter(e => e.tag === tag).concat($('verbs').children) : []}};
}
const addr = key => `${key}@example.invalid`;
const verb = (id, key) => `<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:AcceptItem><t:ReferenceItemId Id="${id}" ChangeKey="ck-${key}-${id}"/></t:AcceptItem></m:Items></m:CreateItem>`;
async function ui() {
  const {$, document} = dom();
  const hooks = {}, transport = [], bridge = [], replies = new Map(), journals = new Map(), applied = new Map();
  let sequence = 0;
  const boxes = new Map([['alpha', ['invite-a', 'invite-b']], ['beta', ['invite-b', 'invite-c']]].map(([key, ids]) =>
    [key, {key, hash: key, email: addr(key), ready: true, c: {getProperty: () => false}, rows: ids.map(id => ({id}))}]));
  function item(box, id) {
    const address = email => types('Mailbox', [types('EmailAddress', email)]);
    return types('CalendarItem', [itemId(id, `ck-${box.key}-${id}`), types('ParentFolderId', [], {Id: `cal-${box.key}`}),
      types('Subject', `${box.key}/${id}`), types('UID', `uid-${box.key}-${id}`), types('IsMeeting', 'true'),
      types('CalendarItemType', 'Single'), types('Start', '2026-12-14T09:00:00Z'), types('End', '2026-12-14T10:00:00Z'),
      types('Organizer', [address(addr('organizer'))]), types('RequiredAttendees', [types('Attendee', [address(box.email)])]),
      types('ResponseObjects', [types('AcceptItem'), types('DeclineItem')]),
      types('MyResponseType', applied.get(box.key) === id ? 'Accept' : 'NoResponseReceived')]);
  }
  const host = {binding: key => boxes.get(key), offline: () => false, ownerStillMatches: () => true,
    credentials: async () => null, parser: () => ({parseFromString: token => replies.get(token)}),
    uuid: () => `token-${++sequence}`, hash: value => value, refresh() {},
    async readJournal(box) { return structuredClone(journals.get(box.key) ?? {}); },
    async saveJournal(box, journal) { journals.set(box.key, structuredClone(journal)); },
    async call(box, _auth, op, xml) {
      transport.push({key: box.key, op, xml});
      let reply;
      if (op === 'GetFolder') reply = folderReply(`cal-${box.key}`);
      else if (op === 'GetItem') {
        const id = /<t:ItemId Id="([^"]+)"/.exec(xml)[1];
        assert.ok(box.rows.some(row => row.id === id));
        reply = soapOK(op, msg('Items', [item(box, id)]));
      } else if (op === 'CreateItem') {
        await hooks.write?.pause;
        applied.set(box.key, /<t:ReferenceItemId Id="([^"]+)"/.exec(xml)[1]);
        reply = soapOK(op);
      } else assert.fail(`Неожиданный EWS: ${op}`);
      const token = `response-${++sequence}`;
      replies.set(token, reply);
      return token;
    }};
  const api = {
    async inspect() { await hooks.switch?.pause; return {calendars: [...boxes.values()].map(b => ({key: b.key, mail: b.email}))}; },
    async meetList(key) { return boxes.get(key).rows.map(({id}) => ({id, start: '2026-12-14T09:00:00Z'})); },
    async meetInspect(key, source) {
      bridge.push(['inspect', key, source.id]);
      await hooks.inspect?.pause;
      if (hooks.inspectError) throw Error(hooks.inspectError);
      return controller.inspectInvitation(key, source);
    },
    async meetReply(key, source, action, proposal, note) {
      bridge.push(['preview', key, source.id, action, proposal, note]);
      await hooks.preview?.pause;
      return controller.previewReply(key, source, action, proposal, note);
    },
    async meetConfirm(token) { bridge.push(['confirm']); return controller.confirm(token); }
  };
  const ctx = load(vm.createContext({document, browser: {ewsReader: api}, location: {hash: ''},
    RosterUI: {bind() {}}, PlannerUI: {bind() {}, clearResults() {}},
    OrganizerUI: {bind() {}, reset() {}, isAction: () => false}}),
  'zones', 'core', 'meeting-wire', 'meeting-controller');
  const controller = new ctx.MeetingController(host);
  load(ctx, 'meetings');
  await settle();
  $('owner').value = 'alpha';
  await $('owner').onchange();
  await $('tabReply').onclick();
  assert.equal($('replyPanel').hidden, false, $('status').textContent);
  const choose = id => { $('event').value = id; return $('loadEvent').onclick(); };
  return {$, hooks, transport, bridge, choose,
    accept: () => $('verbs').children.find(button => button.dataset.action === 'accept'),
    ops: () => transport.map(({key, op}) => `${key}:${op}`)};
}
const lookup = key => [`${key}:GetFolder`, `${key}:GetFolder`, `${key}:GetItem`];
function checkWrite(h, key, id) {
  const writes = h.transport.filter(r => r.op === 'CreateItem' || r.op === 'RespondToMeetingInvitation');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].op, 'CreateItem');
  assert.equal(writes[0].key, key);
  assert.equal(writes[0].xml.split('<s:Body>')[1].split('</s:Body>')[0], verb(id, key));
}

test('loadEvent сбрасывает сведения до завершения чтения; старая кнопка после B не действует', async () => {
  const h = await ui(), {$, hooks, choose} = h;
  assert.equal($('replyCommentRow').hidden, true);
  assert.equal($('commentNote').hidden, true);
  await choose('invite-a');
  const old = h.accept();
  assert.ok(old);
  assert.equal($('replyCommentRow').hidden, false);
  assert.equal($('commentNote').hidden, false);
  $('replyComment').value = 'только для A';
  hooks.inspect = latch();
  const loading = choose('invite-b'); // Намеренно без event.onchange: проверяем именно loadEvent.
  assert.equal($('details').textContent, '');
  assert.deepEqual($('verbs').children, []);
  assert.equal($('replyComment').value, '');
  assert.equal($('replyCommentRow').hidden, true);
  assert.equal($('commentNote').hidden, true);
  await old.onclick();
  hooks.inspect.release();
  await loading;
  assert.match($('details').textContent, /^alpha\/invite-b\n/);
  assert.equal($('replyCommentRow').hidden, false);
  await old.onclick();
  await $('send').onclick();
  assert.equal($('review').hidden, true);
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-a'], ['inspect', 'alpha', 'invite-b']]);
  assert.deepEqual(h.ops(), [...lookup('alpha'), ...lookup('alpha')]);
  assert.notEqual(h.accept(), old);
  await h.accept().onclick();
  assert.deepEqual(h.ops(), [...lookup('alpha'), ...lookup('alpha'), ...lookup('alpha')]);
  await $('send').onclick();
  assert.deepEqual(h.ops(), [...Array.from({length: 4}, () => lookup('alpha')).flat(), 'alpha:CreateItem', 'alpha:GetItem']);
  checkWrite(h, 'alpha', 'invite-b');
});

test('после ошибки загрузки старые сведения не возвращаются и комментарий скрыт', async () => {
  const h = await ui();
  await h.choose('invite-a');
  const old = h.accept();
  h.hooks.inspectError = 'Синтетический отказ чтения';
  await h.choose('invite-b');
  assert.equal(h.$('status').textContent, h.hooks.inspectError);
  assert.equal(h.$('details').textContent, '');
  assert.equal(h.$('replyCommentRow').hidden, true);
  assert.equal(h.$('commentNote').hidden, true);
  await old.onclick();
  await h.$('send').onclick();
  assert.deepEqual(h.ops(), lookup('alpha'));
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-a'], ['inspect', 'alpha', 'invite-b']]);
});

test('двойное нажатие ответа и отправки: один preview и один CreateItem', async () => {
  const h = await ui();
  await h.choose('invite-a');
  const button = h.accept();
  h.hooks.preview = latch();
  const first = button.onclick();
  await button.onclick();
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-a'], ['preview', 'alpha', 'invite-a', 'accept', undefined, undefined]]);
  h.hooks.preview.release();
  await first;
  assert.equal(h.$('review').hidden, false);
  assert.deepEqual(h.ops(), [...lookup('alpha'), ...lookup('alpha')]);
  h.hooks.write = latch();
  const send = h.$('send').onclick();
  await settle();
  assert.deepEqual(h.ops(), [...lookup('alpha'), ...lookup('alpha'), ...lookup('alpha'), 'alpha:CreateItem']);
  await h.$('send').onclick();
  h.hooks.write.release();
  await send;
  await h.$('send').onclick();
  assert.deepEqual(h.bridge.slice(2), [['confirm']]);
  assert.deepEqual(h.ops(), [...lookup('alpha'), ...lookup('alpha'), ...lookup('alpha'), 'alpha:CreateItem', 'alpha:GetItem']);
  checkWrite(h, 'alpha', 'invite-a');
});

test('обычный onchange ящика: старая кнопка не читает и не пишет в beta', async () => {
  const h = await ui();
  await h.choose('invite-b'); // Одинаковый Id в двух синтетических ящиках.
  const old = h.accept();
  h.hooks.switch = latch();
  h.$('owner').value = 'beta';
  const switching = h.$('owner').onchange();
  await old.onclick();
  h.hooks.switch.release();
  await switching;
  await old.onclick();
  await h.$('send').onclick();
  assert.equal(h.$('owner').value, 'beta');
  assert.equal(h.$('replyCommentRow').hidden, true);
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-b']]);
  assert.deepEqual(h.ops(), lookup('alpha'));
});

test('граница защиты: смена owner.value без onchange отклоняется старым обработчиком', async () => {
  const h = await ui();
  await h.choose('invite-b');
  const old = h.accept();
  h.$('owner').value = 'beta'; // Программная смена, не штатный выбор пользователем.
  await old.onclick();
  // Сохранённый обработчик привязан к ящику загрузки: ни чтения, ни предпросмотра в beta.
  assert.equal(h.$('status').textContent, 'Выбран другой почтовый ящик. Откройте приглашение заново.');
  assert.equal(h.$('reviewText').textContent, '');
  assert.equal(h.$('review').hidden, true);
  assert.deepEqual(h.ops(), lookup('alpha'));
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-b']]);
  await h.$('send').onclick(); // Подтверждать нечего: записи нет.
  assert.deepEqual(h.bridge, [['inspect', 'alpha', 'invite-b']]);
  assert.deepEqual(h.ops(), lookup('alpha'));
  assert.equal(h.transport.filter(r => r.op === 'CreateItem' || r.op === 'RespondToMeetingInvitation').length, 0);
});
