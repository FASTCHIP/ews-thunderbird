const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const controller = fs.readFileSync('xpi/occurrence-controller.js', 'utf8');
const owner = 'organizer@dept.invalid';
const readCalls = [['orgList', owner], ['occPending', owner]];

async function finish(view, result) {
  const nodes = {
    owner: {value: owner}, status: {textContent: ''},
    orgEvent: {replaceChildren() {}}, orgPending: {replaceChildren() {}},
  };
  const calls = [];
  const messages = [];
  const ctx = vm.createContext({
    $: id => nodes[id] ?? null,
    tell(text) { messages.push(text); nodes.status.textContent = text; },
    api: {
      async orgList(key) { calls.push(['orgList', key]); return {items: [], pending: []}; },
      async occPending(key) { calls.push(['occPending', key]); return []; },
    },
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  await ctx.OrganizerUI.finish(view, {accepted: true, duplicate: false, verified: false, ...result});
  assert.deepEqual(calls, readCalls);
  assert.deepEqual(messages, [nodes.status.textContent]);
  return nodes.status.textContent;
}

async function submitOccurrence(view, ack) {
  const cancel = view.kind === 'occCancel';
  const op = cancel ? 'DeleteItem' : 'UpdateItem';
  const calls = [];
  const ctx = vm.createContext({
    OrganizerController: class {},
    MeetingWire: {
      [cancel ? 'cancelOccurrence' : 'occurrenceChange']: () => 'request',
      [cancel ? 'cancelOccurrenceAck' : 'occurrenceAck']: () => ack,
    },
  });
  vm.runInContext(controller, ctx, {filename: 'occurrence-controller.js'});
  const ctl = new ctx.OccurrenceController();
  const old = {start: '2026-12-14T09:00:00Z', end: '2026-12-14T09:30:00Z'};
  const p = {...view, key: owner, id: 'm1', ck: 'mk1', occId: 'o2', occCk: 'ok2', index: 2,
    recurrenceId: old.start, old, change: {start: '2026-12-14T10:00:00Z', end: '2026-12-14T10:30:00Z'}};
  Object.assign(ctl, {
    h: {hash: v => v, refresh() {}, readJournal: async () => ({})},
    withJournalQueue: async (_, fn) => fn(),
    io: async () => ({b: {key: owner}, read: async (...args) => { calls.push(args); }}),
    get: async () => undefined,
    journal: async (_, fn) => fn({}),
    occState: async () => ({master: {ck: p.ck, subject: 'Планёрка'},
      item: {ck: p.occCk, allDay: false, ...old}, occ: {ck: p.occCk, allDay: false, ...old}}),
    occItem: async () => { calls.push(['GetItem']); },
  });
  // Здесь проверяется обработка ACK, а полный состав — в occurrence-isolation.
  const checks = [];
  if (cancel) p.roster = ['Required guest@dept.invalid'];
  ctl.occurrenceDetails = async (io, intent) => {
    assert.equal(intent, p);
    checks.push([io.b.key, intent.occId, intent.id, calls.length]);
    return {series: {mine: 'Organizer', remove: true, allDay: false, meeting: true, sent: true, cancelled: false},
      roster: ['Required guest@dept.invalid']};
  };
  const result = await ctl.occSubmit(p);
  assert.deepEqual(checks, cancel ? [[owner, 'o2', 'm1', 0]] : []);
  assert.deepEqual(calls, [[op, 'request']]);
  return result;
}

const change = {kind: 'occurrence', audience: 'SendToNone'};
const occCancel = {kind: 'occCancel', audience: 'SendToAllAndSaveCopy'};
const cancel = {kind: 'cancel', audience: null};
const foreign = {slotStatus: 'different-slot', ackIdDiffers: true};
const noSlotProof = {slotStatus: 'different-slot', ackIdDiffers: false};
const unverified = {slotStatus: 'unverified'};
const verified = {verified: true};
const occurrenceAcks = new Map([
  [change, new Map([[foreign, {id: 'o3'}], [noSlotProof, {id: 'o2', slotStatus: 'different-slot'}]])],
  [occCancel, new Map([[foreign, {identity: {id: 'o3'}, slotStatus: 'unverified'}]])],
]);

for (const [name, view, result, expected] of [
  ['изменение экземпляра: другой ItemId', change, foreign,
    'Внимание: идентификатор элемента в подтверждении Exchange отличается от идентификатора выбранного экземпляра. Был отправлен запрос на изменение только выбранного экземпляра. Ничего не отправляется повторно. Проверьте состояние чтением.'],
  ['отмена экземпляра: другой ItemId', occCancel, foreign,
    'Внимание: идентификатор элемента в подтверждении Exchange отличается от идентификатора выбранного экземпляра. Был отправлен запрос на отмену только выбранного экземпляра. Ничего не отправляется повторно. Проверьте состояние чтением. Запрошено уведомление всех участников.'],
  ['изменение экземпляра: слот не подтверждён, ItemId не отличается', change, noSlotProof,
    'Внимание: ответ Exchange не подтверждает, что речь идёт о выбранном экземпляре. Был отправлен запрос на изменение только выбранного экземпляра. Ничего не отправляется повторно. Проверьте состояние чтением.'],
  ['отмена встречи: другой ItemId', cancel, {slotStatus: 'different-slot'},
    'Внимание: идентификатор элемента в ответе Exchange на запрос об отмене отличается от идентификатора выбранной встречи. Ничего не отправляется повторно. Проверьте состояние чтением Exchange. Запрос был адресован всем участникам.'],
  ['изменение экземпляра: состояние не проверено чтением', change, {},
    'Exchange принял запрос на изменение только выбранного экземпляра. Изменение в календаре пока не подтверждено повторным чтением. Письма не запрашивались.'],
  ['отмена экземпляра: состояние не проверено чтением', occCancel, {},
    'Exchange принял запрос на отмену только выбранного экземпляра. Изменение в календаре пока не подтверждено повторным чтением. Запрошено уведомление всех участников.'],
  ['отмена встречи: идентификатор и состояние не подтверждены', cancel, unverified,
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением. Идентификатор элемента в подтверждении Exchange не подтверждён. Запрос был адресован всем участникам.'],
  ['отмена встречи: состояние проверено, идентификатор не подтверждён', cancel, {...verified, ...unverified},
    'Exchange принял отмену. Встреча больше не активна в календаре организатора. Идентификатор элемента в подтверждении Exchange не подтверждён. Запрос был адресован всем участникам.'],
  ['отмена встречи: идентификатор подтверждён, состояние не проверено', cancel, {slotStatus: 'verified'},
    'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением. Отмена адресована всем участникам.'],
  ['изменение экземпляра: состояние проверено', change, verified,
    'Exchange принял обновление. Изменён только выбранный экземпляр. Изменение проверено повторным чтением. Письма не запрашивались.'],
  ['отмена экземпляра: состояние проверено', occCancel, verified,
    'Exchange принял отмену. Отменён только выбранный экземпляр, серия осталась. Запрошено уведомление всех участников.'],
  ['отмена встречи: идентификатор и состояние подтверждены', cancel, {...verified, slotStatus: 'verified'},
    'Exchange принял отмену. Встреча больше не активна в календаре организатора. Отмена адресована всем участникам.'],
]) {
  test(name, async () => {
    const ack = occurrenceAcks.get(view)?.get(result);
    const reported = ack ? await submitOccurrence(view, ack) : result;
    if (ack) assert.deepEqual({...reported}, {accepted: true, duplicate: false, verified: false, ...result});
    const text = await finish(view, reported);
    assert.equal(text, expected);
    assert.doesNotMatch(text, /Exchange подтвердил (?:операцию|отмену) для друг|Другой (?:экземпляр|элемент) (?:был )?(?:изменён|отменён)/iu);
  });
}
