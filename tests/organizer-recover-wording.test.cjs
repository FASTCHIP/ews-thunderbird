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
    textContent: '', dataset: {}, children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

function harness(kind, result) {
  const nodes = {owner: {value: owner}, orgEvent: element(), orgPending: element(), status: element()};
  const $ = name => nodes[name] ?? null;
  const calls = [];
  const messages = [];
  let pending = [{id, kind, index, date}];
  function tell(text) {
    messages.push(text);
    nodes.status.textContent = text;
  }
  const ctx = vm.createContext({
    $, document: {createElement: element}, tell,
    async work(fn) {
      tell('');
      try { await fn(); } catch (e) { tell(e.message || 'Ошибка EWS'); }
    },
    api: {
      async orgList(key) {
        calls.push(['orgList', key]);
        return {items: [], pending: []};
      },
      async occPending(key) {
        calls.push(['occPending', key]);
        return pending;
      },
      async occRecover(key, item, slot, day) {
        calls.push(['occRecover', key, item, slot, day]);
        if (result instanceof Error) throw result;
        if (result?.applied === true || result?.retry === true) pending = [];
        return result;
      },
    },
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  return {ui: ctx.OrganizerUI, nodes, calls, messages};
}

const changed = 'Экземпляр уже изменён на сервере.';
const cancelled = 'Отмена экземпляра уже применена на сервере.';
const original = 'При чтении состояние экземпляра совпало с исходным.';
const unknown = 'Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';
for (const [name, kind, result, text, forbidden] of [
  ['изменение экземпляра уже применено', 'occChange', {applied: true},
    changed + ' Повторной отправки не было.', [cancelled, original]],
  ['отмена экземпляра уже применена', 'occCancel', {applied: true},
    cancelled + ' Повторной отправки не было.', [changed, original]],
  ['исходное состояние прочитано, повтор только вручную', 'occChange', {applied: false, retry: true},
    original + ' Блокировка снята. Повтор возможен только вручную, с новым подтверждением.', [changed, cancelled]],
  ['результат без разрешения повтора неизвестен', 'occCancel', {applied: false},
    unknown, [changed, cancelled, original]],
  ['пустой ответ не подтверждает результат', 'occCancel', null,
    unknown, [changed, cancelled, original]],
  ['неожиданный ответ не подтверждает результат', 'occChange', {applied: 'true', retry: 1},
    unknown, [changed, cancelled, original]],
  ['ошибка чтения не подтверждает результат', 'occCancel', new Error('Чтение недоступно'),
    unknown, [changed, cancelled, original]],
]) {
  test(name, async () => {
    const {ui, nodes, calls, messages} = harness(kind, result);
    await ui.list();
    await nodes.orgPending.children[0].children[0].onclick();
    assert.deepEqual(calls, [...listCalls, ['occRecover', owner, id, index, date], ...listCalls]);
    assert.equal(nodes.status.textContent, text);
    assert.deepEqual(messages, ['', text]);
    for (const message of messages) {
      for (const claim of ['Сервер не применил операцию', ...forbidden]) {
        assert.ok(!message.includes(claim), message);
      }
    }
  });
}
