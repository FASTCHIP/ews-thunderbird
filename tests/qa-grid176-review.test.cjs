'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {Script} = require('node:vm');

const path = 'xpi/meetings.js';
const page = new Script(readFileSync(path, 'utf8'), {filename: path});
const [A, B] = ['qa-a@example.invalid', 'qa-b@example.invalid'];
const fallback = 'Уберите отклонённый файл или выберите файлы заново.';
const rejected = name => `«${name}»: размер файла больше 50 МиБ.\nЧтобы продолжить, выберите файлы заново или уберите ненужное вложение.`;
const small = (name, text = name) => ({name, text, size: Buffer.byteLength(text), type: 'text/plain'});
const oversize = name => ({name, size: 50 * 1024 * 1024 + 1});
const wire = ({name, text, type}) => ({name, contentType: type, base64: Buffer.from(text).toString('base64')});

class Element {
  constructor(tag = '') {
    this.tag = tag;
    this.value = this.textContent = '';
    this.hidden = this.checked = this.disabled = false;
    this.children = [];
    this.dataset = {};
    this.listeners = {};
  }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren() { this.children.length = 0; }
  querySelector(tag) { return this.children.find(child => child.tag === tag); }
  get lastElementChild() { return this.children.at(-1); }
  get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1]; }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  reset() { this.listeners.reset?.(); }
  setAttribute() {}
  focus() {}
}

async function openPage() {
  const dom = new Map(), previews = [], requests = [], confirmations = [], unexpected = [];
  const $ = id => {
    if (!dom.has(id)) dom.set(id, new Element());
    return dom.get(id);
  };
  for (const id of ['newForm', 'personalForm', 'orgPanel', 'replyPanel', 'review', 'switchNotice']) $(id).hidden = true;
  for (const prefix of ['out', 'p']) $(prefix + 'Attachments').append(new Element('button'));
  for (const id of ['send', 'cancel', 'previewCreate', 'pPreview', 'tabNew', 'tabPersonal', 'switchStay', 'switchConfirm']) {
    $(id).tag = 'button';
  }
  const preview = kind => (owner, draft) => {
    const token = `qa-${previews.length + 1}`;
    requests.push({kind, owner, draft: structuredClone(draft)});
    const {attachments, ...fields} = structuredClone(draft);
    const files = attachments ?? [];
    previews.push({kind, owner, subject: fields.subject, token, files});
    return {...fields, kind, owner, token, recipients: [], attachments: files.length ? {
      count: files.length, names: files.map(file => file.name),
      bytes: files.reduce((sum, file) => sum + Buffer.from(file.base64, 'base64').length, 0)
    } : null};
  };
  const handlers = {
    inspect: () => ({calendars: [A, B].map(key => ({key, mail: key}))}),
    personalCreate: preview('personal'),
    meetCreate: preview('create'),
    meetConfirm(token) {
      confirmations.push(token);
      assert.ok(previews.some(item => item.token === token), 'неизвестный токен');
      return {accepted: true, verified: true};
    }
  };
  const ewsReader = new Proxy(handlers, {get(target, method) {
    return async (...args) => {
      if (!Object.hasOwn(target, method)) { unexpected.push(method); throw Error(String(method)); }
      return target[method](...args);
    };
  }});
  class FileReader {
    readAsDataURL(file) {
      queueMicrotask(() => { this.result = `data:${file.type};base64,${wire(file).base64}`; this.onload(); });
    }
  }
  page.runInNewContext({
    document: {getElementById: $, createElement: tag => new Element(tag),
      querySelectorAll: selector => selector === 'button' ? [...dom.values()].filter(el => el.tag === 'button') : []},
    browser: {ewsReader}, FileReader, location: {hash: ''},
    RosterUI: {bind() {}}, OrganizerUI: {bind() {}, reset() {}, isAction: () => false},
    PlannerUI: {bind() {}, clearResults() {}, resetOwner() {}, wallState: () => null,
      guard: () => null, stale: () => false, manual: () => false}
  });
  await new Promise(resolve => setImmediate(resolve));
  const select = owner => { $('owner').value = owner; return $('owner').onchange(); };
  await select(A);
  const click = async id => {
    assert.equal($(id).disabled, false, id);
    await $(id).onclick();
    assert.deepEqual(unexpected, []);
  };
  return {$, select, click, previews, requests, confirmations};
}

function form(h, kind = 'create') {
  const {$} = h, personal = kind === 'personal', prefix = personal ? 'p' : 'out';
  const panel = $(personal ? 'personalForm' : 'newForm');
  const input = $(prefix + 'AttachPick'), status = $(prefix + 'AttachStatus'), list = $(prefix + 'AttachList');
  const subject = $(personal ? 'pSubject' : 'subject');
  return {panel, subject, status, names: () => list.children.map(row => row.children[0].textContent),
    async pick(...files) {
      assert.equal(panel.hidden, false);
      input.files = files;
      await input.onchange();
    },
    remove(name) {
      const row = list.children.find(item => item.children[0].textContent === name);
      assert.ok(row, name);
      row.lastElementChild.onclick();
    },
    fill(title) {
      subject.value = title;
      $(personal ? 'pStart' : 'start').value = '2032-01-14T12:00';
      $(personal ? 'pEnd' : 'end').value = '2032-01-14T13:00';
      if (!personal) $('required').value = 'guest@example.invalid';
    },
    async preview() {
      assert.equal(panel.hidden, false);
      assert.equal($('controls').hidden, false);
      let prevented = false;
      await panel.onsubmit({preventDefault() { prevented = true; }});
      assert.equal(prevented, true);
    }
  };
}

async function blocked(h, f) {
  await f.preview();
  assert.equal(h.$('review').hidden, true);
  await h.click('send'); // Даже прямой вызов скрытой кнопки не подтверждает несуществующий предпросмотр.
  assert.deepEqual(h.previews, []);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.confirmations, []);
}

async function confirm(h, {kind = 'create', owner = A, subject, files = []}) {
  const last = h.previews.at(-1);
  assert.ok(last);
  assert.deepEqual(last, {kind, owner, subject, token: last.token, files: files.map(wire)});
  assert.equal(h.$('review').hidden, false);
  const text = h.$('reviewText').textContent;
  if (files.length) assert.ok(text.includes(`Вложения (${files.length}): ${files.map(file => file.name).join(', ')}`));
  else assert.doesNotMatch(text, /Вложения \(/);
  const previous = h.confirmations.slice();
  await h.click('send');
  assert.deepEqual(h.confirmations, [...previous, last.token]);
}

if (require.main !== module) {
  module.exports = {A, openPage, form, small, oversize, wire, blocked, confirm};
  return;
}

for (const kind of ['create', 'personal']) {
  test(`${kind}: отказ без файлов переживает подмену статуса и повторный предпросмотр`, async () => {
    const h = await openPage();
    if (kind === 'personal') await h.click('tabPersonal');
    const f = form(h, kind), bad = 'архив.bin';
    f.fill('Проверка статуса');
    await f.pick(oversize(bad));
    assert.deepEqual(f.names(), []);
    await blocked(h, f);
    assert.equal(f.status.textContent, rejected(bad));
    for (const foreign of ['Чтение вложений…', `Убрано: ${bad}.`]) {
      f.status.textContent = foreign; // Только DOM: ни чтение, ни удаление не запускались.
      await blocked(h, f);
      assert.equal(f.status.textContent, fallback);
      await blocked(h, f);
      assert.equal(f.status.textContent, fallback);
    }
  });
}

test('встреча → личное → встреча: потерю файла нужно подтвердить, отказ остаётся в черновике', async () => {
  const h = await openPage(), f = form(h), p = form(h, 'personal');
  const title = 'Встреча со сметой';
  f.fill(title);
  await f.pick(small('смета.txt'));
  await f.pick(oversize('архив.bin'));
  await blocked(h, f);
  assert.deepEqual(f.names(), ['смета.txt']);
  assert.equal(f.status.textContent, rejected('архив.bin'));
  await h.click('tabPersonal');
  assert.equal(p.panel.hidden, true);
  assert.equal(h.$('switchNotice').hidden, false);
  assert.match(h.$('switchText').textContent, /«смета\.txt»/);
  await h.click('switchStay');
  assert.equal(p.panel.hidden, true);
  assert.equal(f.status.textContent, rejected('архив.bin'));
  assert.deepEqual(f.names(), ['смета.txt']);
  await blocked(h, f);
  await h.click('tabPersonal');
  await h.click('switchConfirm');
  assert.equal(p.panel.hidden, false);
  assert.equal(h.$('switchNotice').hidden, true);
  assert.equal(f.status.textContent, '');
  assert.deepEqual(f.names(), []);
  assert.deepEqual(p.names(), []);
  await h.click('tabNew');
  assert.equal(f.subject.value, title);
  assert.equal(f.status.textContent, rejected('архив.bin'));
  assert.deepEqual(f.names(), []);
  await blocked(h, f);
  const fresh = small('смета.txt');
  await f.pick(fresh);
  await f.preview();
  await confirm(h, {subject: title, files: [fresh]});
});

test('смена ящика при прежнем файле: «Остаться» сохраняет оба, подтверждение удаляет только файл', async () => {
  const h = await openPage();
  await h.click('tabPersonal');
  const f = form(h, 'personal'), title = 'Личное событие A';
  f.fill(title);
  await f.pick(small('заметки.txt'));
  await f.pick(oversize('заметки.txt'));
  await h.select(B);
  assert.equal(h.$('owner').value, A);
  assert.equal(h.$('switchNotice').hidden, false);
  assert.match(h.$('switchText').textContent, /Вложения не сохранятся: «заметки\.txt»\. Отказ выбора вложений останется в этом черновике\./);
  await h.click('switchStay');
  assert.equal(h.$('owner').value, A);
  assert.equal(h.$('switchNotice').hidden, true);
  assert.deepEqual(f.names(), ['заметки.txt']);
  assert.equal(f.status.textContent, rejected('заметки.txt'));
  await blocked(h, f);
  await h.select(B);
  await h.click('switchConfirm');
  assert.equal(h.$('owner').value, B);
  assert.deepEqual(f.names(), []);
  assert.equal(f.status.textContent, '');
  assert.equal(f.subject.value, '');
  await h.select(A);
  assert.equal(h.$('owner').value, A);
  assert.equal(f.subject.value, title);
  assert.deepEqual(f.names(), []);
  assert.equal(f.status.textContent, rejected('заметки.txt'));
  await blocked(h, f);
  f.panel.reset();
  f.fill(title);
  assert.equal(f.status.textContent, '');
  await f.preview();
  await confirm(h, {kind: 'personal', subject: title});
});

for (const hasText of [false, true]) {
  test(`смена ящика с одним отказом ${hasText ? 'и темой' : 'без темы'}: отказ не исчезает`, async () => {
    const h = await openPage(), f = form(h), title = 'Черновик A';
    if (hasText) f.fill(title);
    await f.pick(oversize('архив.bin'));
    assert.deepEqual(f.names(), []);
    assert.equal(f.status.textContent, rejected('архив.bin'));
    await h.select(B);
    assert.equal(h.$('switchNotice').hidden, false);
    assert.equal(h.$('owner').value, A);
    assert.match(h.$('switchText').textContent, /Отказ выбора вложений останется в этом черновике\./);
    assert.doesNotMatch(h.$('switchText').textContent, /Вложения не сохранятся/);
    await h.click('switchConfirm');
    assert.equal(h.$('owner').value, B);
    assert.equal(f.status.textContent, '');
    await h.select(A);
    assert.equal(h.$('owner').value, A);
    assert.equal(f.subject.value, hasText ? title : '');
    assert.deepEqual(f.names(), []);
    assert.equal(f.status.textContent, rejected('архив.bin'));
    await blocked(h, f);
    f.panel.reset();
    f.fill(title);
    await f.preview();
    await confirm(h, {subject: title});
  });
}

test('реальное удаление всех прежних файлов: повторный предпросмотр разрешён без файлов', async () => {
  const h = await openPage(), f = form(h), title = 'Удаление всех файлов';
  f.fill(title);
  await f.pick(small('первый.txt'), small('второй.txt'));
  await f.pick(oversize('первый.txt'));
  await blocked(h, f);
  f.remove('первый.txt');
  assert.deepEqual(f.names(), ['второй.txt']);
  f.remove('второй.txt');
  assert.deepEqual(f.names(), []);
  assert.equal(f.status.textContent, 'Убрано: второй.txt.');
  await f.preview();
  assert.equal(f.status.textContent, '');
  await confirm(h, {subject: title});
});

test('удаление другого файла не разрешает подтвердить старую версию без новой порции', async () => {
  const h = await openPage(), f = form(h), title = 'Замена договора';
  const old = small('договор.txt', 'версия 1'), extra = small('приложение.txt');
  f.fill(title);
  await f.pick(old, small('лишнее.txt'));
  await f.pick(oversize(old.name), extra);
  assert.equal(f.status.textContent, rejected(old.name));
  assert.deepEqual(f.names(), [old.name, 'лишнее.txt']);
  await blocked(h, f);
  f.remove('лишнее.txt');
  assert.equal(f.status.textContent, rejected(old.name));
  assert.deepEqual(f.names(), [old.name]);
  await blocked(h, f);
  const fresh = small(old.name, 'версия 2');
  await f.pick(fresh, extra);
  await f.preview();
  await confirm(h, {subject: title, files: [fresh, extra]});
});

test('после «Убрано», удачного предпросмотра и «Назад» второй предпросмотр сохраняет файл', async () => {
  const h = await openPage(), f = form(h), title = 'Повтор после возврата';
  const keep = small('оставить.txt');
  f.fill(title);
  await f.pick(keep, small('убрать.txt'));
  await f.pick(oversize('убрать.txt'));
  await blocked(h, f);
  await f.pick(keep);
  f.remove('убрать.txt');
  assert.equal(f.status.textContent, 'Убрано: убрать.txt.');
  await f.preview();
  assert.deepEqual(h.previews[0].files, [wire(keep)]);
  assert.ok(h.$('reviewText').textContent.includes('Вложения (1): оставить.txt'));
  assert.equal(h.$('review').hidden, false);
  await h.click('cancel');
  assert.equal(h.$('review').hidden, true);
  assert.deepEqual(f.names(), ['оставить.txt']);
  assert.equal(f.status.textContent, 'Убрано: убрать.txt.');
  await f.preview();
  assert.equal(h.previews.length, 2);
  await confirm(h, {subject: title, files: [keep]});
  assert.notEqual(h.confirmations[0], h.previews[0].token);
});
