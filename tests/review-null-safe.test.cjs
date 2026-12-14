'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync('xpi/meetings.html', 'utf8');
const scripts = ['xpi/organizer-ui.js', 'xpi/meetings.js'].map(filename =>
 new vm.Script(readFileSync(filename, 'utf8'), {filename}));
const owner = 'owner@example.invalid', token = 'review-token';

function dom() {
 const nodes = [], missing = new Set(), stack = [];
 const element = (tag, attrs = {}) => ({
  tag, id: attrs.id, dataset: {}, hidden: 'hidden' in attrs, checked: 'checked' in attrs,
  value: attrs.value ?? '', textContent: '', children: [],
  append(...children) { this.children.push(...children); },
  replaceChildren(...children) { this.children = children; },
  contains(node) { return this === node || this.children.some(child => child.contains(node)); },
  querySelector(tag) { return this.children.find(child => child.tag === tag) ?? null; },
  addEventListener() {}, setAttribute(name, value) { attrs[name] = value; },
  getAttribute(name) { return attrs[name] ?? null; },
  removeAttribute(name) { delete attrs[name]; },
 });
 const voids = new Set(['link', 'meta', 'input', 'br', 'hr', 'img']);
 for (const [, closing, tag, raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)) {
  if (closing) { assert.equal(stack.pop()?.tag, tag); continue; }
  const attrs = Object.fromEntries([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)]
   .map(([, name, value]) => [name, value ?? '']));
  const node = element(tag, attrs);
  stack.at(-1)?.append(node);
  nodes.push(node);
  if (!voids.has(tag)) stack.push(node);
 }
 assert.equal(stack.length, 0);
 const get = id => missing.has(id) ? null : nodes.find(node => node.id === id) ?? null;
 const document = {getElementById: get, createElement: element, querySelectorAll(selector) {
  if (selector === 'button') return nodes.filter(node => node.tag === 'button');
  assert.equal(selector, '#controls input,#controls select,#controls textarea');
  return nodes.filter(node => get('controls')?.contains(node) && ['input', 'select', 'textarea'].includes(node.tag));
 }};
 // Теряем только доступ к указанным узлам; ссылки на кнопки уже удерживаются обработчиками.
 return {document, get, omit: id => missing.add(id)};
}

async function fixture() {
 const h = dom(), $ = h.get;
 const apiCalls = [], soapCalls = [], backCalls = [], writeButtons = [];
 const soap = op => { soapCalls.push(op); };
 const methods = {
  inspect: () => ({calendars: [{key: owner, mail: owner}]}),
  // Запись отмечается на обеих границах; реального транспорта в VM нет.
  meetConfirm: () => { soap('CreateItem'); return {accepted: false}; },
 };
 const ewsReader = new Proxy(methods, {get(target, name) {
  return async (...args) => {
   apiCalls.push([name, ...args]);
   assert.ok(Object.hasOwn(target, name), `Неожиданный вызов API: ${String(name)}`);
   return target[name](...args);
  };
 }});
 const ctx = vm.createContext({document: h.document, browser: {ewsReader}, location: {hash: ''},
  RosterUI: {bind() {}, clear() {}, changed: () => false},
  PlannerUI: {bind() {}, clearResults() {}, setEdit() {}},
  FileReader: class {
   readAsDataURL() { this.result = 'data:text/plain;base64,YQ=='; this.onload(); }
  },
 });
 scripts[0].runInContext(ctx);
 const bind = ctx.OrganizerUI.bind;
 ctx.OrganizerUI.bind = function() {
  const back = $('cancel'), original = back.onclick;
  assert.equal(typeof original, 'function');
  back.onclick = function(...args) {
   backCalls.push([this, ...args]);
   return original.apply(this, args);
  };
  const observed = back.onclick;
  bind.call(this);
  assert.notEqual(back.onclick, observed);
 };
 scripts[1].runInContext(ctx);
 await new Promise(resolve => setImmediate(resolve));
 assert.equal($('status').textContent, '');

 for (const [form, prefix] of [['newForm', 'out'], ['personalForm', 'p']]) {
  const field = $(form), hidden = field.hidden, picker = $(prefix + 'AttachPick');
  field.hidden = false;
  picker.files = [{name: `${prefix}.txt`, size: 1, type: 'text/plain'}];
  await picker.onchange();
  field.hidden = hidden;
  assert.equal($(prefix + 'AttachList').children[0].children[0].textContent, `${prefix}.txt`);
 }
 ctx.review({kind: 'cancel', token, owner, old: {subject: 'Встреча',
  start: '2030-07-01T13:00:00Z', end: '2030-07-01T14:00:00Z'}, recipients: [], resources: []});
 const evalPage = source => vm.runInContext(source, ctx);
 evalPage('meetingAttachments.suspend(); personalAttachments.suspend();');
 assert.equal(evalPage('pending.token'), token);
 assert.equal($('review').hidden, false);
 assert.equal($('controls').hidden, true);
 for (const prefix of ['out', 'p']) assert.equal($(prefix + 'AttachList').children.length, 0);
 const setWriteButton = ctx.setWriteButton;
 ctx.setWriteButton = button => { writeButtons.push(button); return setWriteButton(button); };
 return {...h, $, evalPage, apiCalls, soapCalls, backCalls, writeButtons};
}

for (const missing of [[], ['review', 'controls'], ['review'], ['controls']]) {
 const label = missing.length ? `без ${missing.map(id => '#' + id).join(' и ')}` : 'со штатной разметкой';
 test(`Назад ${label}: отзывает токен без записи`, async () => {
  const h = await fixture(), {$} = h;
  const back = $('cancel'), send = $('send'), event = {type: 'click'};
  for (const id of missing) { h.omit(id); assert.equal($(id), null); }
  assert.doesNotThrow(() => back.onclick(event));
  assert.deepEqual(h.backCalls, [[back, event]]);
  assert.equal(h.evalPage('pending'), null);
  assert.equal($('status').textContent, 'Ничего не отправлено.');
  if ($('review')) assert.equal($('review').hidden, true);
  if ($('controls')) assert.equal($('controls').hidden, false);
  for (const prefix of ['out', 'p']) {
   const rows = $(prefix + 'AttachList').children;
   assert.equal(rows.length, 1);
   assert.equal(rows[0].children[0].textContent, `${prefix}.txt`);
   assert.equal($(prefix + 'AttachStatus').textContent, 'Выбрано файлов: 1.');
  }
  assert.deepEqual(h.writeButtons, [send]);
  // Даже вызов «Отправить» по сохранённой ссылке после «Назад» не использует старый токен.
  await send.onclick();
  assert.deepEqual(h.apiCalls, [['inspect']]);
  assert.deepEqual(h.soapCalls, []);
 });
}

test('Явное подтверждение достигает поддельных API и SOAP', async () => {
 const h = await fixture();
 assert.deepEqual(h.apiCalls, [['inspect']]);
 assert.deepEqual(h.soapCalls, []);
 await h.$('send').onclick();
 assert.deepEqual(h.apiCalls, [['inspect'], ['meetConfirm', token]]);
 assert.deepEqual(h.soapCalls, ['CreateItem']);
});
