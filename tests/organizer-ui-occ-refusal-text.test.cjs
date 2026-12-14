const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const organizerSource = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const meetingsSource = fs.readFileSync('xpi/meetings.js', 'utf8');
const owner = 'organizer@dept.invalid', id = 'occurrence-1', date = '2030-02-01';
const old = {start: `${date}T09:00:00Z`, end: `${date}T10:00:00Z`};
// api.js передаёт эти сообщения без свойства code.
const refusals = {
  OrganizerRights: ['Нет права на операцию либо Exchange не дал полный проверяемый список получателей.', 'Недостаточно прав для операции с экземпляром.'],
  Stale: ['Организатор или Exchange изменил встречу. Откройте её заново.', 'Данные экземпляра устарели.'],
  SlotChanged: ['Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.', 'Не удалось подтвердить место экземпляра в серии.'],
  NotOrganizer: ['Эту команду может выполнить только организатор в своём основном календаре.', 'Выбранный ящик не принадлежит организатору.'],
  RosterInvalid: ['Не удалось однозначно определить состав. Откройте встречу заново.', 'Не удалось проверить состав экземпляра.'],
};
const legacyPrefix = 'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. ';
const originalHint = 'Выберите исходную дату экземпляра.';

async function harness(message, audience) {
  const nodes = new Map(), calls = [];
  function element() {
    return {value: '', textContent: '', hidden: false, disabled: false, dataset: {}, children: [],
      get selectedOptions() { return this.children.filter(n => n.value === this.value).slice(0, 1); },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      addEventListener() {},
    };
  }
  function get(name) {
    if (!nodes.has(name)) nodes.set(name, element());
    return nodes.get(name);
  }
  for (const name of ['orgPanel', 'replyPanel', 'personalForm', 'review']) get(name).hidden = true;
  get('occHint').textContent = originalHint;
  get('occBox').open = true;
  let refusal = message;
  const preview = (method, kind) => async (key, item, input) => {
    calls.push([method, key, item, input.scope, input.date, input.audience]);
    if (refusal) throw Error(refusal);
    return {kind, owner: key, subject: 'Планёрка', old, date: input.date, audience: input.audience,
      index: 2, notify: false, token: 'preview', ...input.change};
  };
  const api = {
    inspect: async () => ({calendars: [{key: owner, mail: owner}]}),
    refresh: async () => {},
    orgList: async () => ({items: [{id, start: old.start, title: 'Планёрка'}], pending: []}),
    occPending: async () => [],
    occPreview: preview('occPreview', 'occurrence'),
    occCancelPreview: preview('occCancelPreview', 'occCancel'),
  };
  for (const method of ['orgPreview', 'orgConfirm', 'meetConfirm']) api[method] = async () => {
    calls.push([method]);
    throw Error(`Неожиданный вызов: ${method}`);
  };
  const ctx = vm.createContext({browser: {ewsReader: api}, location: {hash: ''},
    document: {getElementById: get, createElement: element, querySelectorAll: selector =>
      selector === 'button' ? ['occPreview', 'occCancelPreview', 'send'].map(get) : []},
    RosterUI: {bind() {}, clear() {}},
    PlannerUI: {bind() {}, setEdit() {}, clearResults() {}, wallState: () => 'valid'},
  });
  vm.runInContext(organizerSource, ctx, {filename: 'organizer-ui.js'});
  vm.runInContext(meetingsSource, ctx, {filename: 'meetings.js'});
  await new Promise(resolve => setImmediate(resolve));
  await get('tabOrg').onclick();
  get('orgEvent').value = id;
  get('occDate').value = date;
  get('occAudience').value = audience;
  get('occStart').value = `${date}T13:00`;
  get('occEnd').value = `${date}T14:00`;
  return {get, calls, allowPreview() { refusal = ''; }};
}

for (const method of ['occPreview', 'occCancelPreview']) {
  for (const [code, [legacy, expected]] of Object.entries(refusals)) {
    test(`${method}: ${code} без рассылки виден в подсказке экземпляра, повтор доступен`, async () => {
      const audience = 'SendToNone';
      const {get, calls, allowPreview} = await harness(legacy, audience);
      const call = [method, owner, id, 'occurrence', date, audience];
      await get(method).onclick();
      assert.deepEqual(calls, [call]);
      assert.equal(get('controls').hidden, false);
      assert.equal(get('orgPanel').hidden, false);
      assert.equal(get('occBox').open, true);
      assert.equal(get('occHint').hidden, false);
      assert.equal(get('occHint').textContent, `${originalHint} ${expected}`);
      assert.equal(get('review').hidden, true);
      assert.equal(get(method).disabled, false);
      allowPreview();
      await get(method).onclick();
      assert.deepEqual(calls, [call, call]);
      assert.equal(get('review').hidden, false);
      assert.equal(get('occHint').textContent, originalHint);
      assert.equal(get('status').textContent, '');
    });

    test(`${method}: ${code} с рассылкой сохраняет прежний текст`, async () => {
      const audience = 'SendToAllAndSaveCopy';
      const {get, calls} = await harness(legacy, audience);
      await get(method).onclick();
      assert.deepEqual(calls, [[method, owner, id, 'occurrence', date, audience]]);
      assert.equal(get('occHint').textContent, originalHint);
      assert.equal(get('status').textContent, legacyPrefix + legacy);
    });
  }
}
