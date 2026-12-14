'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const {test} = require('node:test');
const vm = require('node:vm');

const read = name => readFileSync(`xpi/${name}`, 'utf8');
const html = read('meetings.html');
const organizer = read('organizer-ui.js');
const meetings = read('meetings.js');
const backend = ['core', 'meeting-wire', 'organizer-wire', 'meeting-controller',
 'organizer-controller', 'occurrence-controller', 'api'].map(name => {
 const filename = `${name}.js`;
 return new vm.Script(read(filename), {filename: `xpi/${filename}`});
});
const owner = 'first@example.invalid', other = 'second@example.invalid', guest = 'guest@example.invalid';
const id = 'single', folder = 'calendar', title = 'Синтетическая встреча', reason = 'Планы изменились';
const start = '2030-07-01T13:00:00Z', end = '2030-07-01T14:00:00Z', token = 'qa-token-1';
const noSend = 'Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const restored = 'Восстановлен черновик события на весь день.';
const reads = ['GetFolder', 'GetFolder', 'GetItem'];
const setup = [['inspect'], ['orgList', owner], ['occPending', owner], ['orgInspect', owner, id]];

// Узкая модель HTML страницы. focus() намеренно регистрирует даже невалидный вызов:
// браузер мог бы его проигнорировать и замаскировать отсутствие проверки в UI.
function makeDOM() {
 const focus = [], updates = [];
 const document = {createElement: tag => new Element(tag)};
 class Element {
  constructor(tag, attrs = {}) {
   this.tagName = tag.toUpperCase(); this.attrs = attrs; this.id = attrs.id;
   this.children = []; this.parentElement = null; this.dataset = {}; this.listeners = new Map();
   for (const key of ['hidden', 'open', 'disabled', 'checked', 'selected']) this[key] = key in attrs;
   this.type = attrs.type ?? ''; this._value = attrs.value; this.text = '';
  }
  get value() { return this._value ?? (this.selectedOptions[0]?._value ?? ''); }
  set value(v) { this._value = v; }
  get selectedOptions() {
   if (this.tagName !== 'SELECT') return [];
   const options = this.children.filter(n => n.tagName === 'OPTION');
   const selected = this._value === undefined ? options.find(n => n.selected) ?? options[0]
    : options.find(n => n.value === this._value);
   return selected ? [selected] : [];
  }
  get tBodies() { return this.children.filter(n => n.tagName === 'TBODY'); }
  get elements() { return this.querySelectorAll('input,select,textarea,button,fieldset'); }
  get isConnected() { return root.contains(this); }
  get textContent() { return this.text; }
  set textContent(value) {
   this.text = value;
   if (['status', 'pMessage'].includes(this.id)) updates.push([this.id, value]);
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  focus() {
   document.activeElement = this;
   focus.push({id: this.id, hidden: this.hidden, tabindex: this.getAttribute('tabindex'),
    status: document.getElementById('status')?.textContent});
  }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  async fire(type) {
   const event = {target: this, preventDefault() {}};
   for (const fn of this.listeners.get(type) ?? []) await fn.call(this, event);
   return this[`on${type}`]?.(event);
  }
  contains(n) { return this === n || this.children.some(c => c.contains(n)); }
  matches(sel) { return sel.startsWith('#') ? sel.slice(1) === this.id : sel.toUpperCase() === this.tagName; }
  closest(sel) {
   for (let n = this; n; n = n.parentElement) if (sel.split(',').some(s => n.matches(s))) return n;
   return null;
  }
  querySelectorAll(sel) {
   const selectors = sel.split(',').map(s => s.trim().split(' '));
   function walk(n) {
    return n.children.flatMap(c => [
     ...(selectors.some(([a, b]) => b ? c.matches(b) && c.parentElement.closest(a) : c.matches(a)) ? [c] : []),
     ...walk(c),
    ]);
   }
   return walk(this);
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  remove() {
   const p = this.parentElement;
   if (p) p.children.splice(p.children.indexOf(this), 1);
   this.parentElement = null;
  }
  insert(node, index) { node.remove(); node.parentElement = this; this.children.splice(index, 0, node); }
  append(...nodes) { for (const node of nodes) this.insert(node, this.children.length); }
  replaceChildren(...nodes) { for (const n of [...this.children]) n.remove(); this.append(...nodes); }
  beside(node, after) {
   node.remove(); const p = this.parentElement;
   p.insert(node, p.children.indexOf(this) + Number(after));
  }
  before(node) { this.beside(node, false); }
  after(node) { this.beside(node, true); }
 }
 const root = new Element('document'), stack = [root];
 const voids = new Set(['link', 'meta', 'input', 'br', 'hr', 'img']);
 for (const [, closing, tag, raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)) {
  if (closing) { assert.equal(stack.pop().tagName, tag.toUpperCase()); continue; }
  const attrs = Object.fromEntries([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k, v ?? '']));
  const n = new Element(tag, attrs);
  stack.at(-1).append(n);
  if (!voids.has(tag)) stack.push(n);
 }
 assert.deepEqual(stack, [root]);
 document.querySelectorAll = sel => root.querySelectorAll(sel);
 document.getElementById = id => root.querySelector(`#${id}`);
 document.activeElement = document.body = root.querySelector('body');
 return {document, $: document.getElementById, focus, updates};
}

function makeBackend() {
 const ctx = vm.createContext({URL, Intl, Services: {appinfo: {version: '162.0'},
  vc: {compare: (a, b) => a.localeCompare(b, 'en', {numeric: true})}, console: {logStringMessage() {}}},
  ChromeUtils: {importESModule: () => ({ExtensionUtils: {ExtensionError: class extends Error {}},
   ExtensionCommon: {ExtensionAPI: class {}, EventManager: class {api() {}}}})}});
 for (const script of backend) script.runInContext(ctx);
 const calls = [], soap = [], replies = new Map(), journals = new Map();
 const bindings = new Map([owner, other].map(key => [key, {key, email: key, hash: key, ready: true,
  gen: 1, c: {getProperty: () => false}, rows: [{id, title, a: start, organizer: {address: key}, guests: [{address: guest}]}]}]));
 const node = namespaceURI => (localName, content = [], attrs = {}) => ({namespaceURI, localName,
  children: Array.isArray(content) ? content : [], textContent: typeof content === 'string' ? content : '',
  getAttribute: k => attrs[k] ?? null});
 const {Ews, OccurrenceController, OrganizerController, ewsReader} = ctx;
 const M = node(Ews.m), T = node(Ews.t), S = node(Ews.soap);
 const mailbox = email => T('Mailbox', [T('RoutingType', 'SMTP'), T('EmailAddress', email)]);
 let ck = 'ck1', cancelled = false, stamp, sequence = 0;
 const itemId = () => T('ItemId', [], {Id: id, ChangeKey: ck});
 const ctl = new OccurrenceController({binding: key => bindings.get(key), offline: () => false,
  ownerStillMatches: () => true, session: () => 'grid190', credentials: async () => null,
  parser: () => ({parseFromString: key => replies.get(key)}), refresh() {},
  hash: value => createHash('sha256').update(value).digest('hex'), uuid: () => `qa-token-${++sequence}`,
  readJournal: async b => structuredClone(journals.get(b.key) ?? {}),
  saveJournal: async (b, next) => { journals.set(b.key, structuredClone(next)); },
  async call(b, auth, op, body) {
   assert.equal(b, bindings.get(b.key)); assert.equal(auth, null);
   const key = String(soap.push({op, body}));
   let data;
   switch (op) {
    case 'GetFolder': data = M('Folders', [T('CalendarFolder', [T('FolderId', [], {Id: folder})])]); break;
    case 'GetItem': data = M('Items', [T('CalendarItem', [itemId(), T('ParentFolderId', [], {Id: folder}),
     T('UID', 'synthetic-uid'), T('Subject', title), T('Start', start), T('End', end), T('Location', ''),
     T('CalendarItemType', 'Single'), T('IsRecurring', 'false'), T('IsAllDayEvent', 'false'),
     T('IsMeeting', 'true'), T('IsCancelled', String(cancelled)), T('MeetingRequestWasSent', 'true'),
     T('MyResponseType', 'Organizer'), T('Organizer', [mailbox(b.email)]),
     T('RequiredAttendees', [T('Attendee', [mailbox(guest)])]),
     T('EffectiveRights', [T('Modify', 'true'), T('Delete', 'true')]),
     T('ResponseObjects', [T('CancelCalendarItem')])])]); break;
    case 'CreateItem': cancelled = true; ck = 'ck2';
     data = M('Items', [T('CancelCalendarItem', [itemId()])]); break;
    default: assert.fail(`Неожиданный SOAP: ${op}`);
   }
   replies.set(key, {documentElement: S('Envelope', [S('Body', [M(`${op}Response`, [M('ResponseMessages', [
    M(`${op}ResponseMessage`, [M('ResponseCode', 'NoError'), data], {ResponseClass: 'Success'}),
   ])])])])});
   return key;
  }});
 const realSubmit = OrganizerController.prototype.orgSubmit;
 ctl.orgSubmit = function(p) {
  calls.push(['OrganizerController.orgSubmit', p.key, p.id, p.stamp, p.kind, p.note]);
  return realSubmit.call(this, p);
 };
 const api = Object.assign(new ewsReader(), {meet: ctl, initPromise: Promise.resolve(),
  inspectCalendars: () => ({calendars: [...bindings.keys()].map(key => ({key, mail: key}))})}).getAPI({}).ewsReader;
 const hooks = {};
 const browser = {ewsReader: new Proxy(api, {get(target, name) {
  assert.equal(typeof target[name], 'function', `Неизвестный метод API: ${String(name)}`);
  return async (...args) => {
   calls.push([name, ...structuredClone(args)]);
   const result = await target[name](...args);
   if (name === 'orgInspect') stamp = result.stamp;
   if (hooks[name]) await hooks[name](result);
   return result;
  };
 }})};
 return {browser, calls, soap, hooks, stamp: () => stamp};
}

async function page({ui = organizer, js = meetings, manage = true} = {}) {
 const h = {...makeDOM(), ...makeBackend(), backCalls: []}, {$} = h;
 const ctx = vm.createContext({document: h.document, browser: h.browser, location: {hash: ''},
  RosterUI: {bind() {}, clear() {}, start() {}, changed: () => false},
  PlannerUI: {bind() {}, clearResults() {}, setEdit() {}, wallState: () => null}});
 vm.runInContext(ui, ctx, {filename: 'xpi/organizer-ui.js'});
 const bind = ctx.OrganizerUI.bind;
 ctx.OrganizerUI.bind = function(...args) {
  const back = $('cancel'), original = back.onclick;
  assert.equal(typeof original, 'function');
  const observed = function(...args) {
   h.backCalls.push([this, ...args]);
   return original.apply(this, args);
  };
  back.onclick = observed;
  bind.apply(this, args);
  assert.notEqual(back.onclick, observed);
 };
 vm.runInContext(js, ctx, {filename: 'xpi/meetings.js'});
 await new Promise(resolve => setImmediate(resolve));
 assert.equal($('status').textContent, '');
 $('owner').value = owner;
 if (manage) {
  await $('tabOrg').onclick(); $('orgEvent').value = id;
  await $('orgLoad').onclick();
  assert.equal($('orgCancelBox').hidden, false); $('orgCancelBox').open = true;
  $('orgReason').value = reason;
  assert.deepEqual(h.calls, setup);
  assert.match(h.stamp(), /^[a-f0-9]{64}$/);
 } else assert.deepEqual(h.calls, [['inspect']]);
 return Object.assign(h, {ctx, pending: () => vm.runInContext('pending?.token ?? null', ctx),
  announcements: () => h.updates.filter(([k, v]) => k === 'status' && v.startsWith(noSend))});
}
const previewLog = h => [...setup, ['orgPreview', owner, id, h.stamp(), 'cancel', {reason}, {}]];
const focusIds = h => h.focus.map(({id}) => id);
const ops = h => h.soap.map(({op}) => op);
async function openReview(h) {
 await h.$('orgCancel').onclick();
 assert.equal(h.$('review').hidden, false);
 assert.equal(h.pending(), token);
 assert.deepEqual(h.calls, previewLog(h));
 assert.deepEqual(ops(h), [...reads, ...reads]);
}
const focusCheck = 'После предпросмотра должен быть ровно один перевод фокуса';
async function checkPreview(ui) {
 const h = await page({ui});
 await openReview(h);
 assert.equal(h.focus.length, 1, focusCheck);
 const summary = h.$('reviewText').textContent;
 const announced = `${noSend}\n${summary}`;
 assert.match(summary, /^Отмена встречи для всех участников\n/);
 assert.deepEqual(h.focus, [{id: 'reviewHeading', hidden: false, tabindex: '-1', status: announced}]);
 assert.deepEqual(h.announcements(), [['status', announced]]);
 const updates = h.updates.length;
 await h.$('orgCancel').onclick();
 assert.deepEqual(focusIds(h), ['reviewHeading']);
 assert.equal(h.updates.length, updates);
 assert.deepEqual(h.announcements(), [['status', announced]]);
 assert.deepEqual(h.calls, previewLog(h));
 assert.deepEqual(ops(h), [...reads, ...reads]);
 return h;
}

test('Предпросмотр отмены: один фокус на заголовке и одна публикация статуса, повтор ничего не меняет', () => checkPreview());

test('Назад делегирует ровно один раз; только явная отправка вызывает orgSubmit и SOAP CreateItem', async () => {
 const h = await checkPreview(), {$} = h;
 const back = $('cancel'), event = {type: 'click'};
 await back.onclick(event);
 assert.deepEqual(h.backCalls, [[back, event]]);
 assert.deepEqual(focusIds(h), ['reviewHeading', 'orgCancel']);
 assert.equal(h.focus[1].status, 'Ничего не отправлено.');
 assert.equal($('status').textContent, 'Ничего не отправлено.');
 assert.equal($('controls').hidden, false);
 assert.equal($('review').hidden, true);
 assert.equal(h.pending(), null);
 await $('send').onclick();
 assert.deepEqual(h.calls, previewLog(h));
 assert.deepEqual(ops(h), [...reads, ...reads]);
 await $('orgCancel').onclick();
 const secondToken = 'qa-token-2', secondPreview = previewLog(h).at(-1);
 assert.equal(h.pending(), secondToken);
 assert.deepEqual(h.calls, [...previewLog(h), secondPreview]);
 assert.deepEqual(ops(h), [...reads, ...reads, ...reads]);
 await $('send').onclick();
 await $('send').onclick();
 assert.deepEqual(h.calls, [...previewLog(h), secondPreview, ['meetConfirm', secondToken],
  ['OrganizerController.orgSubmit', owner, id, h.stamp(), 'cancel', reason], ['orgList', owner], ['occPending', owner]]);
 assert.deepEqual(ops(h), [...reads, ...reads, ...reads, ...reads, 'CreateItem', 'GetItem']);
 assert.match(h.soap.find(r => r.op === 'CreateItem').body, /<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:CancelCalendarItem>/);
 assert.equal(h.backCalls.length, 1);
 assert.equal(h.pending(), null);
});

const guards = {
 'hidden самого элемента': h => { h.$('orgCancel').hidden = true; },
 'hidden предка': h => { h.$('orgDetail').hidden = true; },
 'закрытый details': h => { assert.equal(h.$('orgCancelBox').tagName, 'DETAILS'); h.$('orgCancelBox').open = false; },
 'disabled': h => { h.$('orgCancel').dataset.unavailable = 'yes'; },
 'isConnected === false': h => {
  const target = h.$('orgCancel'), get = h.document.getElementById;
  target.remove(); assert.equal(target.isConnected, false);
  // Имитируем удержанную ссылку, а не null: проверяем именно ветку isConnected.
  h.document.getElementById = id => id === 'orgCancel' ? target : get(id);
 },
 'нет #orgCancel': h => { h.$('orgCancel').remove(); assert.equal(h.$('orgCancel'), null); },
};
for (const [label, apply] of Object.entries(guards)) test(`Назад без фокуса: ${label}`, async () => {
 const h = await page(); await openReview(h); apply(h);
 await h.$('cancel').onclick();
 assert.deepEqual(focusIds(h), ['reviewHeading']);
 assert.equal(h.backCalls.length, 1);
 assert.equal(h.pending(), null);
 assert.equal(h.$('review').hidden, true);
 assert.deepEqual(h.calls, previewLog(h));
 assert.deepEqual(ops(h), [...reads, ...reads]);
});

test('Назад без открытого подтверждения не переносит фокус', async () => {
 const h = await page();
 await h.$('cancel').onclick();
 assert.deepEqual(focusIds(h), []);
 assert.equal(h.backCalls.length, 1);
 assert.deepEqual(h.calls, setup);
 assert.deepEqual(ops(h), reads);
});

test('reset() без #review безопасен для OrganizerUI', async () => {
 const h = await page(); await openReview(h);
 h.$('review').remove();
 assert.doesNotThrow(() => h.ctx.OrganizerUI.reset());
 assert.deepEqual(focusIds(h), ['reviewHeading']);
 assert.deepEqual(h.calls, previewLog(h));
});

test('Обработчик «Назад» работает и без #review', async () => {
 const h = await page();
 const back = h.$('cancel'); h.$('review').remove();
 assert.doesNotThrow(() => back.onclick());
});

for (const via of ['tab', 'owner', 'reset']) test(`${via}: без переноса фокуса, токен отозван в UI`, async () => {
 const h = await page(), {$} = h;
 await openReview(h);
 // Навигационные обработчики вызываются напрямую: пока открыт review, контролы скрыты/заблокированы.
 if (via === 'tab') await $('tabPersonal').onclick();
 if (via === 'owner') { $('owner').value = other; await $('owner').onchange(); }
 if (via !== 'reset') {
  assert.equal($('review').hidden, true); assert.equal(h.pending(), null);
  assert.deepEqual(focusIds(h), ['reviewHeading']); assert.deepEqual(h.calls, previewLog(h));
  assert.equal($('owner').value, owner); assert.equal($('orgReason').value, reason);
  assert.equal($('switchNotice').hidden, false); await $('switchConfirm').onclick();
  assert.equal($('switchNotice').hidden, true); assert.equal($('orgReason').value, '');
  if (via === 'tab') assert.equal($('personalForm').hidden, false);
  if (via === 'owner') assert.equal($('owner').value, other);
 }
 if (via === 'reset') h.ctx.OrganizerUI.reset();
 assert.equal($('review').hidden, true); assert.equal(h.pending(), null);
 await $('send').onclick();
 assert.deepEqual(focusIds(h), ['reviewHeading']);
 assert.deepEqual(h.backCalls, []);
 assert.deepEqual(h.calls, [...previewLog(h), ...(via === 'owner' ? [['inspect'], ['inspect'], ['orgList', other], ['occPending', other]] : [])]);
 assert.deepEqual(ops(h), [...reads, ...reads]);
});

function deferred() {
 let resolve;
 const promise = new Promise(r => { resolve = r; });
 return {promise, resolve};
}
async function latePreview(change) {
 const h = await page(), ready = deferred(), release = deferred();
 h.hooks.orgPreview = () => { ready.resolve(); return release.promise; };
 const action = h.$('orgCancel').onclick();
 // Если запрос вообще не дошёл до шлюза, не ждём бесконечно.
 assert.equal(await Promise.race([ready.promise.then(() => 'preview'), action.then(() => 'finished')]), 'preview');
 assert.deepEqual(h.calls, previewLog(h));
 assert.deepEqual(ops(h), [...reads, ...reads]);
 assert.equal(h.pending(), null);
 assert.equal(h.$('review').hidden, true);
 assert.deepEqual(focusIds(h), []);
 try { await change(h); } finally { release.resolve(); await action; }
 return h;
}
for (const changed of ['owner', 'generation', 'both']) test(`Поздний ответ: ${changed} блокирует фокус`, async () => {
 const h = await latePreview(async ({$, ctx}) => {
  if (changed === 'owner') {
   // Во время work(busy) откатывается селектор, но ответ до переключения всё равно устарел.
   assert.equal($('owner').disabled, true); $('owner').value = other;
   await $('owner').onchange();
   assert.equal($('owner').value, owner); assert.equal($('orgReason').value, reason);
   assert.equal(vm.runInContext('bound', ctx), `${owner}|manage`);
  } else if (changed === 'generation') {
   ctx.OrganizerUI.reset(); assert.equal($('owner').value, owner);
  } else {
   // Доводим внутренний переход до конца при задержанном API; DOM-кнопки заблокированы.
   await ctx.switchTo(other, 'manage', true);
   assert.equal(vm.runInContext('bound', ctx), `${other}|manage`);
  }
 });
 assert.deepEqual(focusIds(h), []);
 assert.deepEqual(h.calls, [...previewLog(h), ...(changed === 'both' ? [['inspect'], ['inspect'], ['orgList', other], ['occPending', other]] : [])]);
 assert.deepEqual(ops(h), [...reads, ...reads]);
});

test('Поздний ответ не должен повторно открывать подтверждение старого ящика', async () => {
 const h = await latePreview(({ctx}) => ctx.switchTo(other, 'manage', true));
 assert.deepEqual([h.$('review').hidden, h.pending(), h.announcements().length], [true, null, 0]);
});

const timed = ['2030-07-01T09:30', '2030-07-01T12:45'];
const initialDays = ['2030-07-01', '2030-07-02'];
const editedDays = ['2030-07-03', '2030-07-06'];
const personalSubject = 'Личное синтетическое событие';
const datesCheck = 'Второе включение all-day должно восстановить обе отредактированные даты';
const values = h => ['pStart', 'pEnd'].map(id => h.$(id).value);
function setDates(h, [a, b]) { h.$('pStart').value = a; h.$('pEnd').value = b; }
async function toggle(h, checked) {
 const allDay = h.$('pAllDay'); allDay.checked = checked;
 await allDay.fire('change');
 const type = checked ? 'date' : 'datetime-local';
 assert.deepEqual([h.$('pStart').type, h.$('pEnd').type], [type, type]);
 assert.equal(h.$('pAllDayHint').hidden, !checked);
}
async function personal(js) {
 const h = await page({js, manage: false});
 await h.$('tabPersonal').onclick();
 assert.equal(h.$('pMessage').textContent, '');
 h.$('pSubject').value = personalSubject;
 setDates(h, timed);
 return h;
}
async function checkPersonalDays(js) {
 const h = await personal(js);
 await toggle(h, true); assert.deepEqual(values(h), initialDays);
 setDates(h, editedDays);
 for (let i = 0; i < 2; i++) {
  await toggle(h, false); assert.deepEqual(values(h), timed);
  await toggle(h, true); assert.deepEqual(values(h), editedDays, datesCheck);
 }
 assert.equal(h.$('pMessage').textContent, '');
 assert.deepEqual(h.calls, [['inspect']]);
 return h;
}

test('personalDays сохраняет отредактированные даты при двух полных переключениях', () => checkPersonalDays());

test('Только черновик all-day объявляется; API получает полуночи UTC с исключающим концом', async () => {
 const h = await personal(), {$} = h;
 const roundTrip = async () => { await $('tabNew').onclick(); await $('tabPersonal').onclick(); };
 const personalMessages = offset => h.updates.slice(offset).filter(([id]) => id === 'pMessage');
 const timedOffset = h.updates.length;
 await roundTrip();
 assert.equal($('pAllDay').checked, false);
 assert.deepEqual(values(h), timed);
 assert.equal($('pMessage').textContent, '');
 assert.deepEqual(personalMessages(timedOffset), [['pMessage', '']]);
 await toggle(h, true); setDates(h, editedDays);
 const offset = h.updates.length;
 await roundTrip();
 assert.equal($('pAllDay').checked, true);
 assert.deepEqual(values(h), editedDays);
 assert.equal($('pStart').type, 'date'); assert.equal($('pEnd').type, 'date');
 assert.deepEqual(personalMessages(offset), [['pMessage', restored]]);
 await toggle(h, false); await roundTrip();
 assert.equal($('pMessage').textContent, '');
 await toggle(h, true); assert.deepEqual(values(h), editedDays);
 assert.deepEqual(h.calls, [['inspect']]);
 let prevented = 0;
 await $('personalForm').onsubmit({preventDefault() { prevented++; }});
 assert.equal(prevented, 1);
 assert.equal($('pMessage').textContent, ''); assert.equal($('review').hidden, false);
 assert.match($('reviewText').textContent, /Весь день: 2030-07-03 — 2030-07-05/);
 assert.deepEqual(h.calls, [['inspect'], ['personalCreate', owner, {subject: personalSubject,
  body: '', location: '', start: '2030-07-03T00:00:00.000Z', end: '2030-07-06T00:00:00.000Z',
  allDay: true, busy: 'Busy', sensitivity: 'Normal', categories: []}]]);
 assert.deepEqual(ops(h), ['GetFolder', 'GetFolder']);
});

function replaceOnce(source, anchor, substitute) {
 assert.equal(source.split(anchor).length, 2, 'Контроль должен изменить ровно одно место');
 return source.replace(anchor, () => substitute);
}
function rejection(message, actual, expected) {
 return e => {
  assert.equal(e.code, 'ERR_ASSERTION'); assert.equal(e.message.split('\n')[0], message);
  assert.deepEqual(e.actual, actual); assert.deepEqual(e.expected, expected);
  return true;
 };
}
test('Отрицательный контроль фокуса: 0 вместо 1', async () => {
 const ui = replaceOnce(organizer, "focusVisible($('reviewHeading'));", '{}');
 await assert.rejects(checkPreview(ui), rejection(focusCheck, 0, 1));
});
test('Отрицательный контроль personalDays: восстановлено 0 из 2 изменённых дат', async () => {
 const js = replaceOnce(meetings, 'personalDays=personalDateValues();', 'personalDays=null;');
 await assert.rejects(checkPersonalDays(js), rejection(datesCheck, initialDays, editedDays));
});
