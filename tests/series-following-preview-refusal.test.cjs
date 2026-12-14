'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const vm = require('node:vm');

const source = file => readFileSync(`xpi/${file}`, 'utf8');
const markup = source('meetings.html');
const firstDate = '2030-02-01', date = '2030-02-02';
const at = (day, time) => `${day}T${time}:00.000Z`;
const old = {start: at(date, '09:00'), end: at(date, '09:30')};
const change = {start: at(date, '11:15'), end: at(date, '12:00')};
const key = 'work-calendar', owner = 'organizer@dept.invalid', guest = 'guest@dept.invalid';
const folder = 'primary-calendar', masterId = 'series-master', itemId = 'second-instance';
const subject = 'Синтетическая серия', audience = 'SendToNone';
const draft = {scope: 'future', date, audience, change};
const warning = 'В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';

// ID и варианты берутся из настоящей разметки: не добавляем несуществующий переключатель области.
function mockDocument() {
  const nodes = new Map();
  function element(tag, attrs = new Map()) {
    return {tag, dataset: {}, children: [], value: attrs.get('value') ?? '', textContent: '',
      hidden: attrs.has('hidden'), disabled: attrs.has('disabled'), open: attrs.has('open'),
      get selectedOptions() {return this.children.filter(n => n.value === this.value).slice(0, 1);},
      append(...children) {this.children.push(...children);},
      replaceChildren(...children) {this.children = children;},
      getAttribute: name => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
      removeAttribute: name => attrs.delete(name), addEventListener() {}};
  }
  for (const [, tag, raw] of markup.matchAll(/<([a-z][\w-]*)\b([^<>]*)>/gi)) {
    const attrs = new Map([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k, v ?? '']));
    if (attrs.has('id')) nodes.set(attrs.get('id'), element(tag, attrs));
  }
  return {getElementById: id => nodes.get(id) ?? null, createElement: element,
    querySelectorAll: selector => selector === 'button' ? [...nodes.values()].filter(n => n.tag === 'button') : []};
}

// Вместо Gecko DOMParser: минимальное дерево SOAP. Запросы и разбор ответов — штатные.
function exchange(Ews) {
  const node = (namespaceURI, localName, value, attrs = {}) => ({namespaceURI, localName,
    children: Array.isArray(value) ? value : [], textContent: typeof value === 'string' ? value : '',
    getAttribute: name => attrs[name] ?? null});
  const T = (name, value, attrs) => node(Ews.t, name, value, attrs);
  const M = (name, value, attrs) => node(Ews.m, name, value, attrs);
  const mailbox = email => T('Mailbox', [T('EmailAddress', email)]);
  const soap = (op, payload) => ({documentElement: node(Ews.soap, 'Envelope', [node(Ews.soap, 'Body', [
    M(`${op}Response`, [M('ResponseMessages', [M(`${op}ResponseMessage`, [M('ResponseCode', 'NoError'), payload],
      {ResponseClass: 'Success'})])]),
  ])])});
  const item = (master, times, ck) => T('CalendarItem', [
    T('ItemId', '', {Id: master ? masterId : itemId, ChangeKey: ck}), T('ParentFolderId', '', {Id: folder}),
    T('CalendarItemType', master ? 'RecurringMaster' : 'Occurrence'), T('UID', 'series-uid'), T('Subject', subject),
    T('Start', times.start), T('End', times.end), T('StartTimeZone', '', {Id: 'UTC'}),
    T('IsAllDayEvent', 'false'), T('IsCancelled', 'false'), T('IsMeeting', 'true'),
    T('MeetingRequestWasSent', 'true'), T('MyResponseType', 'Organizer'), T('EffectiveRights', [T('Modify', 'true')]),
    T('Organizer', [mailbox(owner)]), T('RequiredAttendees', [T('Attendee', [mailbox(guest)])]),
    ...(master ? [T('Recurrence', [T('DailyRecurrence', [T('Interval', '1')]),
      T('NoEndRecurrence', [T('StartDate', firstDate)])])] :
      [T('SeriesId', '', {Id: masterId}), T('RecurrenceId', old.start)]),
  ]);
  let times = old, ck = 'slot-ck';
  const responses = new Map(), log = [];
  return {log, current: () => times, parser: () => ({parseFromString: id => responses.get(id)}),
    async call(_binding, _auth, op, body) {
      log.push({op, body});
      let payload;
      const slotRef = `<t:OccurrenceItemId RecurringMasterId="${masterId}" ChangeKey="master-ck" InstanceIndex="2"/>`;
      if (op === 'GetFolder') {
        payload = M('Folders', [T('CalendarFolder', [T('FolderId', '', {Id: folder})])]);
      } else if (op === 'GetItem' && body.includes(`<t:ItemId Id="${masterId}"/>`)) {
        payload = M('Items', [item(true, {start: at(firstDate, '09:00'), end: at(firstDate, '09:30')}, 'master-ck')]);
      } else {
        if (op === 'UpdateItem') {
          assert.ok(body.includes(slotRef));
          assert.match(body, /<m:UpdateItem\b[^>]*SendMeetingInvitationsOrCancellations="SendToNone"/);
          times = {start: /<t:Start>([^<]+)<\/t:Start>/.exec(body)?.[1], end: /<t:End>([^<]+)<\/t:End>/.exec(body)?.[1]};
          ck = 'updated-slot-ck';
        } else {
          assert.equal(op, 'GetItem');
          assert.ok(body.includes(slotRef) || body.includes(`<t:ItemId Id="${itemId}"/>`));
        }
        payload = M('Items', [item(false, times, ck)]);
      }
      const id = `response-${log.length}`;
      responses.set(id, soap(op, payload));
      return id;
    }};
}

async function openForm({restricted = false, mutate = false} = {}) {
  const services = {appinfo: {version: restricted ? '163.0' : '140.15.0'},
    vc: {compare: (a, b) => a.localeCompare(b, 'en', {numeric: true})}, console: {logStringMessage() {}}};
  const backend = vm.createContext({Services: services, ChromeUtils: {importESModule: () => ({
    ExtensionCommon: {ExtensionAPI: class {}, EventManager: class {api() {}}},
    ExtensionUtils: {ExtensionError: class extends Error {}},
  })}});
  for (const file of ['zones.js', 'core.js', 'recurrence.js', 'meeting-wire.js', 'organizer-wire.js', 'meeting-controller.js',
    'organizer-controller.js', 'occurrence-controller.js', 'api.js']) {
    let code = source(file);
    if (mutate && file === 'occurrence-controller.js') {
      // Меняем только отказ изменения для future, не отмену и не gate TB163.
      const marker = "if(scope!=='occurrence')this.fail('InvalidScope');\n    const {master,hit,aud,seen,item,identity}=await this.occSelection(ctx,id,input.date,input.audience);\n    if(seen.allDay===true||item.allDay===true)this.fail('AllDayUnsupported');\n    const change";
      assert.equal(code.split(marker).length, 2);
      code = code.replace(marker, marker.replace("scope!=='occurrence'", "scope!=='occurrence'&&scope!=='future'"));
    }
    vm.runInContext(code, backend, {filename: `xpi/${file}`});
  }
  const transport = exchange(backend.Ews);
  const binding = {key, email: owner, hash: key, ready: true, gen: 1, c: {getProperty: () => false},
    rows: [{id: itemId, a: old.start, title: subject, itemType: 'Occurrence', startTz: 'UTC',
      organizer: {address: owner}, guests: [{address: guest}]}]};
  let journal = {}, tokens = 0, credentials = 0;
  const controller = new backend.OccurrenceController({binding: k => k === key ? binding : null,
    offline: () => false, ownerStillMatches: () => true, credentials: async () => {credentials++;},
    parser: transport.parser, call: transport.call, refresh() {},
    hash: value => createHash('sha256').update(value).digest('hex'), uuid: () => `preview-${++tokens}`,
    readJournal: async () => structuredClone(journal), saveJournal: async (_, entries) => {journal = structuredClone(entries);}});

  // Реальный API и gate; инициализация Thunderbird, обновление списка с сервера и диск заменены стабами.
  const api = Object.assign(new backend.ewsReader(), {meet: controller, cfg: {domains: []},
    bindings: new Map([[key, binding]]), initPromise: Promise.resolve(), journalState: async () => ({}),
    async refresh(k) {assert.equal(k, key);}});
  const reader = api.getAPI({}).ewsReader, calls = [], recorded = {};
  for (const [name, fn] of Object.entries(reader)) if (typeof fn === 'function') recorded[name] = (...args) => {
    calls.push([name, ...structuredClone(args)]);
    return fn(...args);
  };
  const document = mockDocument(), $ = document.getElementById;
  const ui = vm.createContext({document, browser: {ewsReader: recorded}, location: {hash: ''},
    RosterUI: {bind() {}, clear() {}}, PlannerUI: {bind() {}, clearResults() {}, setEdit() {}, wallState: () => 'valid'}});
  for (const file of ['organizer-ui.js', 'meetings.js']) vm.runInContext(source(file), ui, {filename: `xpi/${file}`});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($('status').textContent, '');
  const click = async id => {
    const button = $(id);
    assert.equal(typeof button.onclick, 'function', id);
    if (!button.disabled) await button.onclick();
  };
  await click('tabOrg');
  $('orgEvent').value = itemId;
  await $('orgEvent').onchange();
  assert.equal($('controls').hidden, false);
  assert.equal($('orgPanel').hidden, false);
  assert.equal($('occBox').hidden, false);
  assert.equal($('occBox').open, true);
  assert.equal($('occDate').value, date);
  const formatLocal = vm.runInContext('formatLocal', ui);
  $('occStart').value = formatLocal(new Date(change.start));
  $('occEnd').value = formatLocal(new Date(change.end));
  return {$, click, calls, transport, recorded, tokens: () => tokens, credentials: () => credentials};
}

function operations(h, expected) {
  assert.deepEqual(h.transport.log.map(({op}) => op), expected);
  const writes = ['UpdateItem', 'DeleteItem', 'CreateItem'];
  assert.deepEqual(h.transport.log.filter(({op}) => writes.includes(op)).map(({op}) => op),
    expected.filter(op => writes.includes(op)));
}

function onlyOccurrenceForm() {
  const form = /<details id="occBox">([\s\S]*?)<\/details>/.exec(markup)?.[1];
  assert.ok(form);
  assert.match(form, /^<summary>Серия: изменить или отменить один экземпляр<\/summary>/);
  assert.match(form, /<p id="occHint">Серия целиком не изменяется: действие затрагивает только выбранный экземпляр\./);
  assert.deepEqual([...form.matchAll(/<select\b[^>]*\bid="([^"]+)"/g)].map(([, id]) => id), ['occAudience']);
  assert.doesNotMatch(form, /этот и последующие|future/i);
}

const slotReads = ['GetFolder', 'GetFolder', 'GetItem', 'GetItem', 'GetItem'];
const previewReads = [...slotReads, ...slotReads, 'GetItem'];
async function following(mutate) {
  const h = await openForm({mutate});
  onlyOccurrenceForm();
  // Выбора и текста отказа нет в UI. Проверяем реальный API отдельно, не выдавая это за клик.
  await assert.rejects(h.recorded.occPreview(key, itemId, draft),
    {message: 'Не удалось выполнить операцию EWS: InvalidScope'});
  assert.equal(h.$('occMessage').textContent, '');
  assert.equal(h.$('review').hidden, true);
  await h.click('send');
  assert.equal(h.calls.some(([op]) => op === 'meetConfirm'), false);
  assert.equal(h.tokens(), 0);
  operations(h, []);
}

async function restrictedFollowing(mutate) {
  const h = await openForm({restricted: true, mutate});
  onlyOccurrenceForm();
  assert.equal(h.$('writeWarning').hidden, false);
  assert.equal(h.$('writeWarning').textContent, warning);
  assert.equal(h.$('orgWarning').textContent, warning);
  for (const id of ['occPreview', 'occCancelPreview', 'send']) {
    assert.equal(h.$(id).disabled, true, id);
    assert.equal(h.$(id).getAttribute('aria-disabled'), 'true', id);
  }
  const before = h.calls.length;
  await h.click('occPreview');
  // Даже при прямом вызове обработчика (не пользовательский клик) UI не обращается к API.
  await h.$('occPreview').onclick();
  assert.deepEqual(h.calls.slice(before), []);
  assert.equal(h.$('review').hidden, true);
  // Отдельный явный API-вызов должен остановиться на штатном gate, до контроллера и SOAP.
  await assert.rejects(h.recorded.occPreview(key, itemId, draft), {message: warning});
  assert.equal(h.credentials(), 0);
  assert.equal(h.tokens(), 0);
  operations(h, []);
}

async function previewOne(h) {
  h.$('occAudience').value = audience;
  await h.click('occPreview');
  assert.equal(h.$('occMessage').textContent, '');
  assert.equal(h.$('review').hidden, false);
  assert.match(h.$('reviewText').textContent, /^Изменение только этого экземпляра серии\n/);
  assert.deepEqual(h.calls.filter(([op]) => op === 'occPreview'), [['occPreview', key, itemId, {...draft, scope: 'occurrence'}]]);
  operations(h, previewReads);
}

async function recovery(mutate) {
  const h = await openForm({mutate});
  // Переключателя области нет. Проверяем, что фактический видимый отказ формы не залипает.
  await h.click('occPreview');
  assert.equal(h.$('occMessage').textContent, 'Явно выберите, кому сообщать об изменении экземпляра.');
  assert.equal(h.$('review').hidden, true);
  operations(h, []);
  await previewOne(h);
}

async function positive(mutate) {
  const h = await openForm({mutate});
  await previewOne(h);
  await h.click('send');
  operations(h, [...previewReads, ...slotReads, 'UpdateItem', 'GetItem']);
  assert.deepEqual(h.transport.current(), change);
  assert.match(h.$('occMessage').textContent, /Изменён только выбранный экземпляр\. Изменение проверено повторным чтением\./);
}

const scenarios = [
  ['(1) Нет области «этот и последующие» в форме; future отклоняется API без чтения и записи', following],
  ['(2) TB163 restricted: UI не вызывает API записи, прямой запрос остановлен gate', restrictedFollowing],
  ['(3) После видимого отказа формы предпросмотр одного экземпляра доступен', recovery],
  ['(4) Подтверждение одного экземпляра даёт ровно один UpdateItem', positive],
];
for (const [name, run] of scenarios) test(name, () => run(false));

test('(5) Изолированная мутация отказа future ломает только сценарий (1)', async () => {
  // Лимит записи — только этот файл; мутированная копия исходника живёт в отдельном VM, не в TMPDIR.
  const failures = [];
  for (const [name, run] of scenarios) {
    try {await run(true);} catch (error) {failures.push({name, code: error.code, message: error.message});}
  }
  assert.deepEqual(failures, [{name: scenarios[0][0], code: 'ERR_ASSERTION', message: 'Missing expected rejection.'}]);
});
