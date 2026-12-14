// Ответ участника из письма: предпросмотр и подтверждение в настоящем UI.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const tick = () => new Promise(resolve => setImmediate(resolve));
const owner = 'organizer@dept.invalid';
const respondent = 'participant@dept.invalid';
const account = 'acct-organizer';
const headers = {proposal: 'proposal@dept.invalid', unrelated: 'ordinary-response@dept.invalid'};
const invitationError = 'В письме нет приглашения на встречу.';
const old = {subject: 'Планёрка', location: '', start: '2030-02-01T09:10:00.000Z', end: '2030-02-01T09:55:00.000Z'};
const proposed = {start: '2030-02-02T13:20:00.000Z', end: '2030-02-02T14:05:00.000Z'};
const view = {
  ...old, ...proposed, old, kind: 'change', owner, token: 'tok-organizer-proposal-42',
  recipients: [respondent, 'colleague@dept.invalid'], resources: [], audience: null,
  proposal: {...proposed, from: respondent, responseType: 'Tentative'}, optionalConflicts: [],
};

function dom() {
  const els = new Map();
  const buttons = new Set();
  const hidden = new Set(['newForm', 'personalForm', 'replyPanel', 'orgPanel', 'fromMail', 'review']);
  function el() {
    return {
      value: '', textContent: '', hidden: false, disabled: false, checked: false,
      dataset: {}, children: [],
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      addEventListener(name, fn) { this['on' + name] = fn; },
    };
  }
  function $(id) {
    if (!els.has(id)) {
      const node = el();
      node.hidden = hidden.has(id);
      if (id === 'orgRoster') node.tBodies = [el()];
      els.set(id, node);
    }
    return els.get(id);
  }
  for (const id of ['send', 'cancel']) buttons.add($(id));
  const document = {
    getElementById: $,
    createElement(tag) {
      const node = el();
      if (tag === 'button') buttons.add(node);
      return node;
    },
    querySelectorAll: selector => selector === 'button' ? [...buttons] : [],
  };
  return {$, document};
}

function harness() {
  const calls = [];
  const contexts = new Map(Object.entries(headers));
  let finishConfirm;
  const confirmation = new Promise(resolve => { finishConfirm = resolve; });
  const methods = {
    inspect: () => ({cfg: {domains: ['dept.invalid']}, calendars: [
      {key: 'other@dept.invalid', mail: 'other@dept.invalid'}, {key: owner, mail: owner},
    ]}),
    meetMail: () => { throw new Error(invitationError); },
    meetProposalMail: (_account, header) => header === headers.proposal ? {key: owner, view} : null,
    orgList: () => ({items: [{id: 'meeting-1', start: old.start, title: old.subject}], pending: []}),
    occPending: () => [],
    meetConfirm: () => confirmation,
  };
  const ewsReader = new Proxy(methods, {
    get(target, name) {
      return async (...args) => {
        calls.push([name, ...args]);
        if (!Object.hasOwn(target, name)) throw new Error(`Неожиданный вызов API: ${String(name)}`);
        return target[name](...args);
      };
    },
  });
  const browser = {ewsReader, runtime: {async sendMessage(message) {
    calls.push(['runtime', {...message}]);
    const header = contexts.get(message.key);
    contexts.delete(message.key);
    return header ? {account, header} : {error: 'Контекст письма не найден.'};
  }}};
  async function open(key) {
    // Действие в письме открывает новую вкладку, но использует тот же API.
    const {$, document} = dom();
    const ctx = vm.createContext({document, browser, location: {hash: '#mail-' + key}});
    for (const script of ['roster-ui.js', 'planner-ui.js', 'organizer-ui.js', 'meetings.js']) {
      vm.runInContext(fs.readFileSync('xpi/' + script, 'utf8'), ctx, {filename: script});
    }
    await tick();
    return $;
  }
  return {calls, open, finishConfirm};
}

function openingCalls(key) {
  return [
    ['inspect'], ['runtime', {type: 'exchange-mail-context', key}],
    ['meetMail', account, headers[key]], ['meetProposalMail', account, headers[key]],
    ...(key === 'proposal' ? [['orgList', owner], ['occPending', owner]] : []),
  ];
}

function checkPreview($) {
  assert.equal($('owner').value, owner);
  assert.equal($('owner').disabled, true);
  assert.equal($('review').hidden, false, $('status').textContent);
  assert.equal($('controls').hidden, true);
  assert.equal($('send').disabled, false);
  assert.equal($('send').textContent, 'Отправить обновление всем');
  const range = ({start, end}) => `${new Date(start).toLocaleString()} — ${new Date(end).toLocaleString()}`;
  const lines = $('reviewText').textContent.split('\n');
  for (const line of [
    `Было: ${range(old)}`,
    `Будет: ${range(proposed)}`,
    `Предложил участник: ${respondent} (ответ: Предварительно принял)`,
    'Принятие изменит время для всех и разошлёт обновление всем участникам.',
  ]) assert.ok(lines.includes(line), `Нет строки «${line}» в предпросмотре:\n${lines.join('\n')}`);
}

test('предложение из письма: точный предпросмотр без записи, отмена не оставляет подтверждения', async () => {
  const h = harness();
  const $ = await h.open('proposal');
  checkPreview($);
  assert.deepEqual(h.calls, openingCalls('proposal'), 'открытие не вызывает запись');

  $('cancel').onclick();
  assert.equal($('review').hidden, true);
  assert.equal($('controls').hidden, false);
  assert.equal($('status').textContent, 'Ничего не отправлено.');
  assert.deepEqual(h.calls, openingCalls('proposal'), 'отмена не вызывает запись');
  $('send').onclick(); // Проверяем, что даже вызов скрытой кнопки не использует отменённый токен.
  await tick();
  assert.deepEqual(h.calls, openingCalls('proposal'), 'после отмены нет токена для записи');
});

test('явное подтверждение предложения передаёт полученный токен ровно один раз', async () => {
  const h = harness();
  const $ = await h.open('proposal');
  checkPreview($);
  const expected = openingCalls('proposal');
  assert.deepEqual(h.calls, expected, 'до подтверждения нет записи');

  $('send').onclick();
  $('send').onclick(); // Повторный вызов, пока запрос ещё не завершён.
  await tick();
  expected.push(['meetConfirm', view.token]);
  assert.deepEqual(h.calls, expected);
  h.finishConfirm({accepted: true, verified: true, duplicate: false});
  await tick();
  assert.equal($('review').hidden, true);
  assert.equal($('status').textContent, 'Exchange принял обновление. Изменения в исходной встрече проверены.');
  $('send').onclick();
  await tick();
  assert.deepEqual(h.calls, [...expected, ['orgList', owner], ['occPending', owner]], 'повторной записи нет');
});

test('другой ответ без предложения не наследует предпросмотр и не вызывает запись', async () => {
  const h = harness();
  checkPreview(await h.open('proposal'));
  const $ = await h.open('unrelated');
  assert.equal($('status').textContent, invitationError);
  assert.equal($('review').hidden, true);
  assert.equal($('reviewText').textContent, '');
  assert.equal($('verbs').children.length, 0);
  $('send').onclick();
  await tick();
  assert.deepEqual(h.calls, [...openingCalls('proposal'), ...openingCalls('unrelated')]);
});
