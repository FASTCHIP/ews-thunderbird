const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const index = 2;
const date = '2026-12-14';
const listCalls = [['orgList', owner], ['occPending', owner]];

function element() {
  return {
    children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

const unknown = 'Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';
const original = 'При чтении состояние экземпляра совпало с исходным. Блокировка снята. Повтор возможен только вручную, с новым подтверждением.';
const changed = 'Экземпляр уже изменён на сервере. Повторной отправки не было.';
const cancelled = 'Отмена экземпляра уже применена на сервере. Повторной отправки не было.';

for (const [name, kind, result, text] of [
  ['применение равно нулю', 'occChange', {retry: true, applied: 0}, unknown],
  ['применение равно пустой строке', 'occChange', {retry: true, applied: ''}, unknown],
  ['применение равно null', 'occChange', {retry: true, applied: null}, unknown],
  ['нет флага применения', 'occChange', {retry: true}, unknown],
  ['повтор операции другого типа', 'change', {retry: true, applied: false}, unknown],
  ['повтор равен пустой строке', 'occChange', {applied: true, retry: ''}, unknown],
  ['повтор равен нулю', 'occCancel', {applied: true, retry: 0}, unknown],
  ['повтор равен null', 'occCancel', {applied: true, retry: null}, unknown],
  ['повтор явно равен undefined', 'occChange', {applied: true, retry: undefined}, unknown],
  ['ответ не объект', 'occChange', Object.assign(() => {}, {applied: true}), unknown],
  ['исходное состояние изменения', 'occChange', {retry: true, applied: false}, original],
  ['исходное состояние отмены', 'occCancel', {retry: true, applied: false}, original],
  ['изменение применено без флага повтора', 'occChange', {applied: true}, changed],
  ['отмена применена без флага повтора', 'occCancel', {applied: true}, cancelled],
  ['изменение применено без разрешения повтора', 'occChange', {applied: true, retry: false}, changed],
  ['отмена применена без разрешения повтора', 'occCancel', {applied: true, retry: false}, cancelled],
]) {
  test(name, async () => {
    const nodes = {owner: {value: owner}, orgEvent: element(), orgPending: element(), status: element()};
    const calls = [];
    const messages = [];
    let pending = [{id, kind, index, date}];
    const reads = new Map([
      ['orgList', () => ({items: [], pending: []})],
      ['occPending', () => pending],
      ['occRecover', () => { pending = []; return result; }],
    ]);
    const api = new Proxy({}, {
      get(_target, method) {
        return async (...args) => {
          calls.push([method, ...args]);
          assert.ok(reads.has(method), `Неожиданный вызов API: ${String(method)}`);
          return reads.get(method)();
        };
      },
    });
    const ctx = vm.createContext({
      $: name => nodes[name] ?? null,
      document: {createElement: element},
      api,
      tell(text) { messages.push(text); },
      work: fn => fn(),
      RosterUI: {clear() {}},
      PlannerUI: {setEdit() {}},
    });
    vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});

    await ctx.OrganizerUI.list();
    await nodes.orgPending.children[0].children[0].onclick();

    assert.deepEqual(calls, [...listCalls, ['occRecover', owner, id, index, date], ...listCalls]);
    assert.deepEqual(messages, [text]);
  });
}
