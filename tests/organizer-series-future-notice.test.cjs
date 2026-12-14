const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const source = name => readFileSync(`xpi/${name}`, 'utf8');
const markup = source('meetings.html');
const noticeId = 'occScopeNote';
const noticeText = 'изменение и отмена доступны только для выбранного экземпляра; «этот и последующие» и вся серия в этой версии не изменяются.';
const owner = 'organizer@dept.invalid', date = '2030-02-01', audience = 'SendToNone';
const old = {start: `${date}T09:00:00.000Z`, end: `${date}T10:00:00.000Z`};
const change = {start: `${date}T13:00:00.000Z`, end: `${date}T14:00:00.000Z`};
const items = ['RecurringMaster', 'Occurrence', 'Single'].map((type, i) => ({
  id: type, type, title: 'Планёрка', start: ['2030-01-31T09:00:00.000Z', old.start, '2030-02-03T09:00:00.000Z'][i],
}));

async function harness() {
  const nodes = new Map(), calls = [];
  function element(tag, attrs = new Map()) {
    return Object.assign(new EventTarget(), {
      tag, value: attrs.get('value') ?? '', textContent: '', dataset: {}, children: [],
      hidden: attrs.has('hidden'), disabled: attrs.has('disabled'), open: attrs.has('open'),
      getAttribute: name => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
      removeAttribute: name => attrs.delete(name),
      append(...children) { for (const child of children) child.parentElement = this; this.children.push(...children); },
      replaceChildren() { this.children = []; },
      click() {
        this.dispatchEvent(new Event('click', {bubbles: true}));
        return this.onclick?.();
      },
    });
  }
  for (const [, tag, raw] of markup.matchAll(/<([a-z][\w-]*)\b([^<>]*)>/gi)) {
    const attrs = new Map([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k, v ?? '']));
    if (attrs.has('id')) nodes.set(attrs.get('id'), element(tag, attrs));
  }
  const get = id => nodes.get(id) ?? null;
  for (const id of ['owner', 'orgEvent']) Object.defineProperty(get(id), 'selectedOptions', {
    get() { return this.children.filter(n => n.value === this.value).slice(0, 1); },
  });
  const boxMarkup = /<details id="occBox">([\s\S]*?)<\/details>/.exec(markup)[1];
  for (const id of ['occHint', noticeId]) {
    const paragraph = new RegExp(`<p\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/p>`).exec(boxMarkup);
    assert.ok(paragraph, `#${id} вне серийной формы`);
    get(id).textContent = paragraph[1].replace(/<[^>]+>/g, '');
    get('occBox').append(get(id));
  }
  get('orgDetail').append(get('occBox'));
  const methods = {
    inspect: () => ({calendars: [{key: owner, mail: owner}]}),
    refresh: () => {},
    orgList: () => ({items, pending: []}),
    occPending: () => [],
    orgInspect: (_, id) => id === 'RecurringMaster' ? {
      kind: 'seriesReadOnly', owner, subject: 'Планёрка', startLocal: '09:00', endLocal: '10:00', startTz: 'UTC',
      recurrence: {type: 'Daily', interval: 1, range: {start: '2030-01-31'}}, exceptions: {},
      roster: {addresses: [], resources: []},
    } : {owner, subject: 'Планёрка', ...old, att: []},
    occPreview: (_, __, input) => ({kind: 'occurrence', owner, subject: 'Планёрка', old,
      date: input.date, audience: input.audience, index: 2, notify: false, token: 'preview', ...input.change}),
  };
  const api = new Proxy({}, {
    get(_, name) {
      return async (...args) => {
        calls.push([name, ...structuredClone(args)]);
        assert.ok(Object.hasOwn(methods, name), `Неожиданный вызов: ${name}`);
        return methods[name](...args);
      };
    },
  });
  const ctx = vm.createContext({browser: {ewsReader: api}, location: {hash: ''},
    document: {getElementById: get, createElement: element, querySelectorAll: selector =>
      selector === 'button' ? [...nodes.values()].filter(n => n.tag === 'button') : []},
    RosterUI: {bind() {}, clear() {}, start() {}},
    PlannerUI: {bind() {}, setEdit() {}, clearResults() {}, wallState: () => 'valid'},
  });
  for (const file of ['organizer-ui.js', 'meetings.js']) vm.runInContext(source(file), ctx, {filename: file});
  await new Promise(resolve => setImmediate(resolve));
  await get('tabOrg').click();
  assert.equal(get('status').textContent, '');
  const select = async id => { get('orgEvent').value = id; await get('orgEvent').onchange(); };
  const open = async id => { get('orgEvent').value = id; await get('orgLoad').click(); };
  const visible = () => !get('orgPanel').hidden && !get('controls').hidden &&
    !get('occBox').hidden && get('occBox').open && !get(noticeId).hidden;
  return {get, select, open, visible, calls, formatLocal: vm.runInContext('formatLocal', ctx)};
}

for (const [type, action] of [['RecurringMaster', 'open'], ['Occurrence', 'select']]) {
  test(`${type}: видимое пояснение совпадает посимвольно`, async () => {
    const h = await harness();
    await h[action](type);
    assert.equal(h.visible(), true);
    assert.equal(h.get(noticeId).getAttribute('role'), 'note');
    assert.equal(h.get(noticeId).textContent, noticeText);
  });
}

test('После серии пояснение скрывается для одиночной встречи', async () => {
  const h = await harness();
  await h.select('Occurrence');
  assert.equal(h.visible(), true);
  await h.select('Single');
  assert.equal(h.get(noticeId).hidden, true);
  await h.open('Single');
  assert.equal(h.get('orgDetail').hidden, false);
  assert.equal(h.get(noticeId).hidden, true);
});

test('Связь с датой добавляется и снимается, исходная подсказка остаётся', async () => {
  const h = await harness();
  const describedBy = () => h.get('occDate').getAttribute('aria-describedby');
  assert.equal(describedBy(), 'occHint');
  await h.select('Occurrence');
  assert.equal(describedBy(), `occHint ${noticeId}`);
  await h.open('RecurringMaster');
  assert.equal(describedBy(), `occHint ${noticeId}`);
  await h.select('Single');
  assert.equal(describedBy(), 'occHint');
});

test('Клик по пояснению не вызывает чтений или записей', async () => {
  const h = await harness();
  await h.select('Occurrence');
  assert.equal(h.visible(), true);
  const before = h.calls.length;
  await h.get(noticeId).click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.slice(before), []);
  assert.equal(h.get('review').hidden, true);
});

test('Предпросмотр одного экземпляра выполняет штатные чтения без записи', async () => {
  const h = await harness();
  await h.select('Occurrence');
  h.get('occDate').value = date;
  h.get('occAudience').value = audience;
  h.get('occStart').value = h.formatLocal(new Date(change.start));
  h.get('occEnd').value = h.formatLocal(new Date(change.end));
  const before = h.calls.length;
  await h.get('occPreview').click();
  assert.deepEqual(h.calls.slice(before), [
    ['refresh', owner], ['orgList', owner], ['occPreview', owner, 'Occurrence', {scope: 'occurrence', date, audience, change}],
  ]);
  assert.equal(h.get('review').hidden, false);
  assert.match(h.get('reviewText').textContent, /^Изменение только этого экземпляра серии\n/);
});
