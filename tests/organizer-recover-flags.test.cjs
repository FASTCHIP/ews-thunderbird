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
  ['противоречивые флаги', 'occChange', {retry: true, applied: true}, unknown],
  ['применение операции другого типа', 'change', {applied: true}, unknown],
  ['повтор без флага применения', 'occChange', {retry: true}, unknown],
  ['повтор при явно неприменённой операции', 'occCancel', {retry: true, applied: false}, original],
  ['применённое изменение', 'occChange', {applied: true}, changed],
  ['применённая отмена', 'occCancel', {applied: true, retry: false}, cancelled],
  ['небулевы флаги', 'occChange', {retry: 1, applied: 'true'}, unknown],
  ['небулев флаг применения при разрешении повтора', 'occChange', {retry: true, applied: 'true'}, unknown],
  ['небулев флаг повтора при применённой операции', 'occCancel', {applied: true, retry: 1}, unknown],
  ['явно отрицательные флаги', 'occCancel', {retry: false, applied: false}, unknown],
  ['нет флагов', 'occCancel', {}, unknown],
  ['пустой ответ', 'occCancel', null, unknown],
  ['нет ответа', 'occCancel', undefined, unknown],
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
