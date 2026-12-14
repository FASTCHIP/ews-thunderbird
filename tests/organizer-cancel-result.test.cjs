const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const listCalls = [['orgList', owner], ['occPending', owner]];

function element() {
  return {
    textContent: '', dataset: {}, children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

function harness(recoveryResult) {
  const nodes = {owner: {value: owner}, orgEvent: element(), orgPending: element(), status: element()};
  const $ = name => nodes[name] ?? null;
  const calls = [];
  let pending = recoveryResult === undefined ? [] : [{id, kind: 'change'}];
  const ctx = vm.createContext({
    $, document: {createElement: element},
    tell(text) { nodes.status.textContent = text; },
    work: fn => fn(),
    api: {
      async orgList(key) {
        calls.push(['orgList', key]);
        return {items: [], pending};
      },
      async occPending(key) {
        calls.push(['occPending', key]);
        return [];
      },
      async orgRecover(key, item) {
        calls.push(['orgRecover', key, item]);
        pending = [];
        return recoveryResult;
      },
    },
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  return {ui: ctx.OrganizerUI, nodes, calls};
}

const cancel = {kind: 'cancel', audience: null};
const change = {kind: 'change', audience: {mode: 'SendToChangedAndSaveCopy'}};
for (const [name, view, result, text] of [
  ['отмена с подтверждённым идентификатором', cancel, {verified: true, slotStatus: 'verified'},
    'Exchange принял отмену. Встреча больше не активна в календаре организатора. Отмена адресована всем участникам.'],
  ['отмена подтверждена для другого элемента', cancel, {verified: false, slotStatus: 'different-slot'},
    'Внимание: идентификатор элемента в ответе Exchange на запрос об отмене отличается от идентификатора выбранной встречи. Ничего не отправляется повторно. Проверьте состояние чтением Exchange. Запрос был адресован всем участникам.'],
  ['идентификатор в подтверждении отмены не проверен', cancel, {verified: false, slotStatus: 'unverified'},
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением. Идентификатор элемента в подтверждении Exchange не подтверждён. Запрос был адресован всем участникам.'],
  ['отмена проверена чтением отдельно от идентификатора в подтверждении', cancel, {verified: true, slotStatus: 'unverified'},
    'Exchange принял отмену. Встреча больше не активна в календаре организатора. Идентификатор элемента в подтверждении Exchange не подтверждён. Запрос был адресован всем участникам.'],
  ['изменение без статуса идентификатора сохраняет текст и аудиторию', change, {verified: true},
    'Exchange принял обновление. Изменения в исходной встрече проверены. Рассылка запрошена: только добавленным и исключённым адресатам.'],
]) {
  test(name, async () => {
    const {ui, nodes, calls} = harness();
    await ui.finish(view, {accepted: true, duplicate: false, ...result});
    assert.equal(nodes.status.textContent, text);
    assert.deepEqual(calls, listCalls);
  });
}

for (const [name, result, text] of [
  ['проверка отмены', {verified: true, kind: 'cancel'},
    'Отмена проверена чтением Exchange. Повторного уведомления не было.'],
  ['проверка изменения', {verified: true, kind: 'change'},
    'Изменение проверено чтением Exchange. Повторного уведомления не было.'],
  ['проверка без указания вида операции', {verified: true},
    'Изменение проверено чтением Exchange. Повторного уведомления не было.'],
  ['доступна только ручная повторная отправка', {applied: false, retry: true},
    'Встреча в Exchange не изменилась. Ничего не отправлялось повторно. Повторная отправка возможна только вручную.'],
  ['неизвестный результат проверки', {},
    'Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.'],
]) {
  test(name, async () => {
    const {ui, nodes, calls} = harness(result);
    await ui.list();
    await nodes.orgPending.children[0].children[0].onclick();
    assert.equal(nodes.status.textContent, text);
    assert.deepEqual(calls, [...listCalls, ['orgRecover', owner, id], ...listCalls]);
  });
}
