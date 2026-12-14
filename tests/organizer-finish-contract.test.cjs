const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const verified = {accepted: true, verified: true, duplicate: false};
const unverified = {...verified, verified: false};
const emptyList = {items: [], pending: []};
const listCalls = [[['orgList', owner], emptyList], [['occPending', owner], []]];

function element() {
  return {
    textContent: '', dataset: {}, children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

function harness(script) {
  const nodes = {owner: {value: owner}, orgEvent: element(), orgPending: element(), status: element()};
  const $ = name => nodes[name] ?? null;
  const document = {getElementById: $, createElement: element};
  const calls = [];
  const api = new Proxy({}, {
    get(_target, name) {
      return async (...args) => {
        const call = [name, ...args];
        const step = script[calls.length];
        calls.push(call);
        assert.deepEqual(call, step?.[0], 'неожиданный вызов API');
        if (step[1] instanceof Error) throw step[1];
        return step[1];
      };
    },
  });
  const tell = text => { $('status').textContent = text; };
  async function work(fn) {
    tell('');
    try { await fn(); } catch (e) { tell(e.message || 'Ошибка EWS'); }
  }
  const ctx = vm.createContext({document, $, api, tell, work,
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  return {ui: ctx.OrganizerUI, $, check(text) {
    assert.deepEqual(calls, script.map(([call]) => call));
    assert.equal($('status').textContent, text);
  }};
}

const changed = {kind: 'change', audience: {mode: 'SendToChangedAndSaveCopy'}};
const all = {kind: 'change', audience: {mode: 'SendToAllAndSaveCopy'}};
const cancel = {kind: 'cancel', audience: null};

for (const [name, view, result, text] of [
  ['изменение: только добавленные и исключённые адресаты', changed, verified,
    'Exchange принял обновление. Изменения в исходной встрече проверены. Рассылка запрошена: только добавленным и исключённым адресатам.'],
  ['изменение: все затронутые адресаты, проверка ещё не завершена', all, unverified,
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением. Рассылка запрошена: всем затронутым адресатам.'],
  ['отмена всей встречи подтверждена', cancel, {...verified, slotStatus: 'verified'},
    'Exchange принял отмену. Встреча больше не активна в календаре организатора. Отмена адресована всем участникам.'],
  ['отмена всей встречи ещё не подтверждена чтением', cancel, {...unverified, slotStatus: 'verified'},
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением. Отмена адресована всем участникам.'],
]) {
  test(name, async () => {
    const h = harness(listCalls);
    await h.ui.finish(view, result);
    h.check(text);
  });
}

test('ошибка обновления списка не скрывает подтверждённый результат', async () => {
  const h = harness([[['orgList', owner], new Error('Список недоступен')]]);
  await h.ui.finish(all, verified);
  h.check('Exchange принял обновление. Изменения в исходной встрече проверены. Рассылка запрошена: всем затронутым адресатам. Не удалось обновить список встреч: строки могут быть неактуальны.');
});

test('неизвестный результат проверки не выдаётся за подтверждение Exchange', async () => {
  const h = harness([
    [['orgList', owner], {items: [], pending: [{id, kind: 'change'}]}],
    listCalls[1],
    [['orgRecover', owner, id], {verified: false, retry: false}],
    ...listCalls,
  ]);
  await h.ui.list();
  await h.$('orgPending').children[0].children[0].onclick();
  h.check('Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.');
});
