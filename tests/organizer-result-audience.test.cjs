const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const verified = {accepted: true, verified: true, duplicate: false};
const unverified = {...verified, verified: false};

async function finish(view, result, {withStatus = true} = {}) {
  const nodes = {owner: {value: owner}, orgEvent: {replaceChildren() {}}};
  if (withStatus) nodes.status = {textContent: ''};
  const $ = id => nodes[id] ?? null;
  const calls = [];
  const ctx = vm.createContext({
    $,
    tell(text) { $('status').textContent = text; },
    api: {
      async orgList(key) { calls.push(['orgList', key]); return {items: [], pending: []}; },
      async occPending(key) { calls.push(['occPending', key]); return []; },
    },
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  await ctx.OrganizerUI.finish(view, result);
  assert.deepEqual(calls, [['orgList', owner], ['occPending', owner]]);
  return $('status')?.textContent;
}

const change = {kind: 'occurrence', audience: 'SendToNone', notify: false, recipients: []};
const cancel = {kind: 'occCancel', audience: 'SendToAllAndSaveCopy', notify: true, recipients: ['guest@dept.invalid']};

test('изменение одного экземпляра проверено чтением, письма не отправлялись', async () => {
  const text = await finish(change, verified);
  assert.match(text, /Изменён только выбранный экземпляр/u);
  assert.match(text, /проверено повторным чтением/u);
  assert.match(text, /Письма не запрашивались/u);
});

test('отмена одного экземпляра сохраняет серию и повторяет выбор всех участников', async () => {
  const text = await finish(cancel, verified);
  assert.match(text, /Exchange принял отмену\. Отменён только выбранный экземпляр, серия осталась\./u);
  assert.match(text, /Запрошено уведомление всех участников/u);
});

test('ACK другого экземпляра: предупреждение, без повтора, требуется чтение', async () => {
  const text = await finish(cancel, {...unverified, slotStatus: 'different-slot'});
  assert.match(text, /ответ Exchange не подтверждает, что речь идёт о выбранном экземпляре/u);
  assert.match(text, /Ничего не отправляется повторно/u);
  assert.match(text, /Проверьте состояние чтением/u);
  assert.match(text, /Запрошено уведомление всех участников/u);
  assert.doesNotMatch(text, /Отменён только выбранный экземпляр/u);
  assert.doesNotMatch(text, /подтвердил (?:операцию|отмену|обновление) для другого/u);
});

test('обычный неподтверждённый результат сохраняет область и аудиторию без заявления об успехе', async () => {
  const text = await finish(change, unverified);
  assert.match(text, /запрос на изменение только выбранного экземпляра/u);
  assert.match(text, /не подтверждено повторным чтением/u);
  assert.match(text, /Письма не запрашивались/u);
  assert.doesNotMatch(text, /Изменён только|другого экземпляра/u);
  assert.match(await finish(cancel, unverified), /запрос на отмену только выбранного экземпляра/u);
});

test('изменение всей встречи оставляет прежний текст без изменений', async () => {
  assert.equal(await finish({kind: 'change'}, verified),
    'Exchange принял обновление. Изменения в исходной встрече проверены.');
  assert.equal(await finish({kind: 'change'}, unverified),
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением.');
});

test('дубликат не выдаётся за новую отправку; элемент статуса необязателен', async () => {
  assert.equal(await finish(cancel, {...verified, duplicate: true}), 'Повторная отправка не выполнялась. Запрошено уведомление всех участников. Первоначальный результат проверен чтением.');
  assert.equal(await finish(change, verified, {withStatus: false}), undefined);
});
