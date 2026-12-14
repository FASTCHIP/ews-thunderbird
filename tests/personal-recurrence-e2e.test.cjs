'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const html = readFileSync('xpi/meetings.html', 'utf8');
const load = name => {
  const filename = `xpi/${name}.js`;
  return new vm.Script(readFileSync(filename, 'utf8'), {filename});
};
const page = load('meetings');
const backend = ['zones', 'core', 'recurrence', 'meeting-wire', 'meeting-controller'].map(load);
const personalForm = html.match(/<form id="personalForm"[^]*>[\s\S]*?<\/form>/)[0];
const recurrenceBlock = personalForm.match(/<fieldset id="pRecurrenceBlock"[^>]*>[\s\S]*?id="pRecSummary"[\s\S]*?<\/fieldset>/)[0];
const fieldTags = ['input', 'select', 'textarea'];
const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const key = 'calendar@dept.invalid';
const folder = 'synthetic-calendar', item = 'synthetic-item';
const draft = {pSubject: 'Личное событие', pBody: 'Синтетический черновик', pLocation: 'Кабинет',
  pStart: '2030-01-15T00:30', pEnd: '2030-01-15T01:30'};
const utcStart = '2030-01-14T21:30:00.000Z', utcEnd = '2030-01-14T22:30:00.000Z';
const utcDate = utcStart.slice(0, 10);
const idle = () => new Promise(resolve => setImmediate(resolve));

// UTC+03:00 только в VM страницы: местная и UTC-даты различаются на любой машине.
const offset = 3 * 60 * 60 * 1000;
class PageDate extends Date {
  constructor(...args) {
    const [value] = args;
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) {
      super(`${value}+03:00`);
    } else super(...args);
  }
  getFullYear() { return new Date(this.getTime() + offset).getUTCFullYear(); }
  getMonth() { return new Date(this.getTime() + offset).getUTCMonth(); }
  getDate() { return new Date(this.getTime() + offset).getUTCDate(); }
  getHours() { return new Date(this.getTime() + offset).getUTCHours(); }
  getMinutes() { return new Date(this.getTime() + offset).getUTCMinutes(); }
  setHours(...args) { return this.setTime(new Date(this.getTime() + offset).setUTCHours(...args) - offset); }
}

function dom(omitRecurrence) {
  const nodes = new Map(), personalFields = [];
  const element = (tag, attrs = new Map(), inRecurrence = false) => {
    const listeners = new Map();
    return {tag, value: attrs.get('value') ?? '', checked: attrs.has('checked'), hidden: attrs.has('hidden'),
      disabled: false, dataset: {}, textContent: '', children: [],
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      emit(type) { for (const fn of listeners.get(type) ?? []) fn({target: this}); },
      reportValidity() { return this.disabled || !attrs.has('required') || this.value !== ''; },
      closest(selector) { return inRecurrence && selector === '#pRecurrenceBlock' ? nodes.get('pRecurrenceBlock') : null; }
    };
  };
  for (const [source, tag, raw] of html.matchAll(/<([a-z]+)\b([^<>]*)>/g)) {
    const attrs = new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? '']));
    if (!attrs.has('id')) continue;
    const inRecurrence = recurrenceBlock.includes(source);
    if (omitRecurrence && inRecurrence) continue;
    const el = element(tag, attrs, inRecurrence);
    nodes.set(attrs.get('id'), el);
    if (personalForm.includes(source) && fieldTags.includes(tag)) personalFields.push(el);
  }
  const $ = id => nodes.get(id) ?? null;
  $('personalForm').elements = personalFields;
  const document = {getElementById: $, createElement: tag => element(tag), querySelectorAll(selector) {
    if (selector === 'button') return [...nodes.values()].filter(el => el.tag === 'button');
    assert.equal(selector, '#controls input,#controls select,#controls textarea');
    return [...nodes.values()].filter(el => el !== $('owner') && fieldTags.includes(el.tag));
  }};
  return {$, document};
}

// Заглушка DOMParser отдаёт деревья ответов; SOAP-запросы и разбор деревьев штатные.
function response({m, t, soap}, op, weekly, {location = draft.pLocation, minutes, categoryBlocks = [[]]}) {
  const node = (namespaceURI, localName, content = [], attrs = {}) => ({namespaceURI, localName,
    textContent: typeof content === 'string' ? content : '', children: Array.isArray(content) ? content : [],
    getAttribute: name => attrs[name] ?? null});
  const M = (...args) => node(m, ...args), T = (...args) => node(t, ...args);
  const id = T('ItemId', [], {Id: item, ChangeKey: 'synthetic-ck'});
  let payload;
  if (op === 'GetFolder') {
    payload = M('Folders', [T('CalendarFolder', [T('FolderId', [], {Id: folder})])]);
  } else {
    assert.ok(op === 'CreateItem' || op === 'GetItem', `Неожиданная операция: ${op}`);
    const fields = [id];
    if (op === 'GetItem') {
      fields.push(T('ParentFolderId', [], {Id: folder}), T('Subject', draft.pSubject),
        T('Start', utcStart), T('End', utcEnd), T('Location', location),
        T('CalendarItemType', weekly ? 'RecurringMaster' : 'Single'), T('IsMeeting', 'false'),
        T('IsCancelled', 'false'), T('IsAllDayEvent', 'false'), T('LegacyFreeBusyStatus', 'Busy'),
        T('Sensitivity', 'Normal'), T('ReminderIsSet', String(minutes !== undefined)));
      if (minutes !== undefined) fields.push(T('ReminderMinutesBeforeStart', String(minutes)));
      for (const names of categoryBlocks) fields.push(T('Categories', names.map(name => T('String', name))));
      if (weekly) fields.push(T('Recurrence', [
        T('WeeklyRecurrence', [T('Interval', '1'), T('DaysOfWeek', 'Monday Thursday'), T('FirstDayOfWeek', 'Monday')]),
        T('NumberedRecurrence', [T('StartDate', utcDate), T('NumberOfOccurrences', '5')])
      ]));
    }
    payload = M('Items', [T('CalendarItem', fields)]);
  }
  const message = M(`${op}ResponseMessage`, [M('ResponseCode', 'NoError'), payload], {ResponseClass: 'Success'});
  return {documentElement: node(soap, 'Envelope', [node(soap, 'Body', [
    M(`${op}Response`, [M('ResponseMessages', [message])])
  ])])};
}

async function harness({omitRecurrence = false, weeklyReadback = false, readback = {}} = {}) {
  const {$, document} = dom(omitRecurrence);
  const requests = [], apiCalls = [];
  const ctx = vm.createContext({});
  for (const script of backend) script.runInContext(ctx);
  const box = {key, email: key, hash: key, ready: true, gen: 1, c: {getProperty: () => false}};
  let journal = {}, serial = 0;
  const controller = new ctx.MeetingController({
    binding: owner => owner === key ? box : null,
    offline: () => false, ownerStillMatches: candidate => candidate === box, credentials: async () => null,
    parser: () => ({parseFromString: op => response(ctx.Ews, op, weeklyReadback, readback)}),
    async call(binding, auth, op, body) {
      requests.push({op, body});
      assert.equal(binding, box);
      assert.equal(body.match(/<s:Body><m:(\w+)\b/)?.[1], op, 'SOAP-операция в теле запроса');
      return op;
    },
    hash: value => createHash('sha256').update(value).digest('hex'), uuid: () => `preview-${++serial}`,
    readJournal: async () => structuredClone(journal),
    saveJournal: async (_, entries) => { journal = structuredClone(entries); }, refresh() {}
  });
  // Мост API передаёт исходный черновик и токен без изменений.
  const methods = {inspect: () => ({calendars: [{key, mail: key}]}),
    personalCreate: controller.previewPersonal.bind(controller), meetConfirm: controller.confirm.bind(controller)};
  const api = new Proxy(methods, {get(target, method) { return async (...args) => {
    apiCalls.push(method);
    assert.ok(Object.hasOwn(target, method), `Неожиданный вызов API: ${String(method)}`);
    return target[method](...args);
  }; }});
  page.runInNewContext({document, Date: PageDate, location: {hash: ''}, browser: {ewsReader: api},
    RosterUI: {bind() {}}, OrganizerUI: {bind() {}, reset() {}, isAction: () => false},
    PlannerUI: {bind() {}, clearResults() {}, wallState: () => 'unique'}
  });
  await idle();
  assert.deepEqual(apiCalls, ['inspect']);
  assert.equal($('owner').value, key);
  await $('tabPersonal').onclick();
  assert.equal($('personalForm').hidden, false, $('status').textContent);
  const set = (id, value) => {
    const el = $(id);
    el.value = value;
    el.emit(el.tag === 'select' ? 'change' : 'input');
  };
  const check = (id, checked) => { const el = $(id); el.checked = checked; el.emit('change'); };
  for (const [id, value] of Object.entries(draft)) set(id, value);
  return {$, set, check, requests, apiCalls, async submit() {
    let prevented = false;
    await $('personalForm').onsubmit({preventDefault() { prevented = true; }});
    assert.equal(prevented, true);
  }, confirm: () => $('send').onclick()};
}

const previewOps = ['GetFolder', 'GetFolder'];
const fullOps = [...previewOps, 'GetFolder', 'GetFolder', 'CreateItem', 'GetItem'];
function assertOps(h, expected) {
  assert.deepEqual(h.requests.map(({op}) => op), expected, 'Точная последовательность вызовов транспорта');
}
function createBody(h) {
  assertOps(h, fullOps);
  const writes = h.requests.filter(({op}) => op === 'CreateItem');
  assert.equal(writes.length, 1);
  return writes[0].body;
}
async function preview(h) {
  assertOps(h, []);
  await h.submit();
  assertOps(h, previewOps);
  assert.equal(h.$('review').hidden, false, h.$('status').textContent);
  assert.equal(h.$('send').disabled, false);
}
function assertRefusal(h, reason) {
  assertOps(h, []);
  assert.equal(h.$('review').hidden, true, 'Подтверждение не открылось');
  assert.equal(h.$('controls').hidden, false);
  assert.equal(h.$('personalForm').hidden, false);
  const messages = ['pMessage', 'pRecMessage'].map(h.$).filter(el => el && !el.hidden);
  assert.match(messages.map(el => el.textContent).join('\n'), reason);
}
function selectWeekly(h) {
  h.set('pRecPattern', 'Weekly');
  for (const day of days) h.check(`pRec${day}`, day === 'Monday' || day === 'Thursday');
  h.set('pRecEndKind', 'count');
  h.set('pRecCount', '5');
}

test('личный повтор пн/чт на 5 событий: один CreateItem без приглашений и без повторной отправки', async () => {
  const h = await harness({weeklyReadback: true});
  selectWeekly(h);
  await preview(h);
  await h.confirm();
  const body = createBody(h);
  assert.match(body, /<m:CreateItem\b[^>]*\bSendMeetingInvitations="SendToNone"/);
  assert.doesNotMatch(body, /<t:(?:RequiredAttendees|OptionalAttendees|Resources)\b/);
  const start = body.match(/<t:Start>([^<]+)<\/t:Start>/)?.[1];
  assert.equal(start, utcStart);
  const blocks = [...body.matchAll(/<t:Recurrence>(.*?)<\/t:Recurrence>/gs)];
  assert.equal(blocks.length, 1);
  assert.match(blocks[0][1], /<t:WeeklyRecurrence><t:Interval>1<\/t:Interval><t:DaysOfWeek>Monday Thursday<\/t:DaysOfWeek><t:FirstDayOfWeek>Monday<\/t:FirstDayOfWeek><\/t:WeeklyRecurrence>/);
  const range = blocks[0][1].match(/<t:NumberedRecurrence><t:StartDate>([^<]+)<\/t:StartDate><t:NumberOfOccurrences>5<\/t:NumberOfOccurrences><\/t:NumberedRecurrence>/);
  assert.ok(range, 'Ожидался NumberedRecurrence с пятью событиями');
  assert.equal(range[1], start.slice(0, 10));
  assert.match(h.$('status').textContent, /Изменение проверено чтением/);
  assert.equal(h.$('review').hidden, true);
  await h.confirm(); // Напрямую вызываем тот же обработчик даже после закрытия подтверждения.
  await idle();
  assertOps(h, fullOps);
  assert.deepEqual(h.apiCalls, ['inspect', 'personalCreate', 'meetConfirm']);
});

const unverified = 'Exchange принял запрос. Приглашения не отправлялись. Событие пока не подтверждено чтением. Проверьте календарь.';

for (const {change, readback, fields, xml, reason, retry} of [
  {change: 'другое место', readback: {location: 'Другой кабинет'}, fields: {}, retry: true,
    xml: '<t:Location>Кабинет</t:Location>', reason: 'Не удалось подтвердить место события.'},
  {change: 'нет запрошенных категорий', readback: {categoryBlocks: []}, fields: {pCategories: 'Проект; Архив'},
    xml: '<t:Categories><t:String>Проект</t:String><t:String>Архив</t:String></t:Categories>',
    reason: 'Не удалось подтвердить категории события.'},
  {change: 'другое время напоминания', readback: {minutes: 37}, fields: {pReminder: '0'},
    xml: '<t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>0</t:ReminderMinutesBeforeStart>',
    reason: 'Не удалось подтвердить напоминание.'}
]) {
  test(`Single после подтверждения Exchange: ${change} в GetItem, причина без значений`, async () => {
    const h = await harness({readback});
    for (const [id, value] of Object.entries(fields)) h.set(id, value);
    await preview(h);
    await h.confirm();
    const body = createBody(h);
    assert.doesNotMatch(body, /<t:Recurrence\b/);
    assert.ok(body.includes(xml), xml);
    const status = h.$('status').textContent;
    if (retry) {
      for (const [id, value] of Object.entries(draft)) h.set(id, value);
      await h.submit();
      assertOps(h, [...fullOps, ...previewOps]);
      assert.equal(h.$('review').hidden, false);
      await h.confirm();
      assertOps(h, [...fullOps, ...previewOps, 'GetFolder', 'GetFolder']);
      assert.equal(h.$('status').textContent, 'Повторная отправка не выполнялась. Для личного события приглашения не отправляются. Первоначальный результат чтением не подтверждён.');
    }
    assert.equal(status, `${unverified}\n${reason}`);
  });
}

test('RecurringMaster: два блока Categories не подтверждают запись, без причины о поле или вложениях', async () => {
  const h = await harness({weeklyReadback: true, readback: {categoryBlocks: [['Проект'], ['Архив']]}});
  selectWeekly(h);
  h.set('pCategories', 'Проект');
  await preview(h);
  await h.confirm();
  const body = createBody(h);
  assert.match(body, /<t:Recurrence><t:WeeklyRecurrence>/);
  assert.deepEqual(body.match(/<t:Categories>.*?<\/t:Categories>/gs), ['<t:Categories><t:String>Проект</t:String></t:Categories>']);
  assert.equal(h.$('status').textContent, unverified);
});

test('повтор для события на весь день не попадает в запрос: причина видна, запись без Recurrence', async () => {
  const h = await harness();
  selectWeekly(h);
  h.set('pEnd', '2030-01-16T00:30'); // Корректная длительность для события на весь день.
  h.check('pAllDay', true);
  assert.equal(h.$('pRecPattern').value, 'Weekly');
  assert.equal(h.$('pRecMessage').textContent, 'Повтор недоступен для событий на весь день.');
  await preview(h);
  await h.confirm();
  const body = createBody(h);
  assert.match(body, /<t:IsAllDayEvent>true<\/t:IsAllDayEvent>/);
  assert.doesNotMatch(body, /<t:Recurrence>/, 'Повтор не должен уходить в запрос для события на весь день');
  assert.deepEqual(h.apiCalls, ['inspect', 'personalCreate', 'meetConfirm']);
});

test('неверный интервал или дата окончания: ноль запросов, причина видна, черновик сохранён', async () => {
  for (const {fields, reason} of [
    {fields: {pRecInterval: '0'}, reason: /Интервал повтора/},
    {fields: {pRecEndKind: 'date', pRecEndDate: '2030-01-13'}, reason: /не может быть раньше даты начала события/}
  ]) {
    const h = await harness();
    selectWeekly(h);
    for (const [id, value] of Object.entries(fields)) h.set(id, value);
    await h.submit();
    assertRefusal(h, reason);
    const expected = {...draft, pRecPattern: 'Weekly', pRecEndKind: 'count', pRecCount: '5', ...fields};
    const assertDraft = () => {
      for (const [id, value] of Object.entries(expected)) assert.equal(h.$(id).value, value, id);
      assert.deepEqual(days.filter(day => h.$(`pRec${day}`).checked), ['Monday', 'Thursday']);
    };
    assertDraft();
    await h.$('tabNew').onclick();
    await h.$('tabPersonal').onclick();
    assertDraft();
    assertRefusal(h, reason);
  }
});

test('снятый выбор повтора даёт побайтно тот же CreateItem, что и форма без блока повторов', async () => {
  const baseline = await harness({omitRecurrence: true});
  assert.equal(baseline.$('pRecurrenceBlock'), null);
  await preview(baseline);
  await baseline.confirm();
  const expected = createBody(baseline);
  assert.doesNotMatch(expected, /<t:Recurrence\b/);

  const h = await harness();
  selectWeekly(h);
  h.set('pRecPattern', '');
  await preview(h);
  await h.confirm();
  assert.deepEqual(Buffer.from(createBody(h), 'utf8'), Buffer.from(expected, 'utf8'));
});
