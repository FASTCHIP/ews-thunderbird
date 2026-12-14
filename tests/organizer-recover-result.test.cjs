const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const date = '2026-12-14';
const emptyList = {items: [], pending: []};
const listSteps = [[['orgList', owner], emptyList], [['occPending', owner], []]];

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
  const calls = [];
  const messages = [];
  const api = Object.fromEntries(['orgList', 'occPending', 'orgRecover', 'occRecover'].map(name => [name, async (...args) => {
    const call = [name, ...args];
    const step = script[calls.length];
    calls.push(call);
    assert.deepEqual(call, step?.[0]);
    if (step[1] instanceof Error) throw step[1];
    return step[1];
  }]));
  function tell(text) {
    messages.push(text);
    $('status').textContent = text;
  }
  async function work(fn) {
    tell('');
    try { await fn(); } catch (e) { tell(e.message || 'Ошибка EWS'); }
  }
  const ctx = vm.createContext({$, document: {createElement: element}, api, tell, work,
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  return {
    ui: ctx.OrganizerUI,
    recover: () => $('orgPending').children[0].children[0].onclick(),
    check(text, recovering = false) {
      assert.deepEqual(calls, script.map(([call]) => call));
      assert.equal($('status').textContent, text);
      assert.deepEqual(messages, recovering ? ['', text] : [text]);
    },
  };
}

test('ошибка обновления списка не скрывает проверенное изменение встречи', async () => {
  const h = harness([
    [['orgList', owner], {items: [], pending: [{id, kind: 'change'}]}],
    listSteps[1],
    [['orgRecover', owner, id], {verified: true, kind: 'change'}],
    [['orgList', owner], new Error('Список недоступен')],
  ]);
  await h.ui.list();
  await h.recover();
  h.check('Изменение проверено чтением Exchange. Повторного уведомления не было. Не удалось обновить список встреч: строки могут быть неактуальны.', true);
});

test('пустой список не скрывает результат проверки экземпляра', async () => {
  const h = harness([
    listSteps[0],
    [['occPending', owner], [{id, kind: 'occChange', index: 2, date}]],
    [['occRecover', owner, id, 2, date], {applied: true}],
    ...listSteps,
  ]);
  await h.ui.list();
  await h.recover();
  h.check('Экземпляр уже изменён на сервере. Повторной отправки не было.', true);
});

for (const [mode, audience] of [
  ['SendToNone', 'Письма не запрашивались.'],
  ['SendToAllAndSaveCopy', 'Запрошено уведомление всех участников.'],
]) {
  for (const [verified, readback] of [
    [true, 'Первоначальный результат проверен чтением.'],
    [false, 'Первоначальный результат чтением не подтверждён.'],
  ]) {
    test(`дубликат экземпляра: ${mode}, verified=${verified}`, async () => {
      const h = harness(listSteps);
      await h.ui.finish({kind: 'occurrence', audience: mode}, {accepted: true, duplicate: true, verified});
      h.check(`Повторная отправка не выполнялась. ${audience} ${readback}`);
    });
  }
}

test('дубликат изменения встречи сохраняет аудиторию без неизвестного результата чтения', async () => {
  const h = harness(listSteps);
  await h.ui.finish({kind: 'change', audience: {mode: 'SendToChangedAndSaveCopy'}}, {accepted: true, duplicate: true});
  h.check('Повторная отправка не выполнялась. Рассылка запрошена: только добавленным и исключённым адресатам.');
});
