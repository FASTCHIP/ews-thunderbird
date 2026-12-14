const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

// Фиксируем UTC+03:00 только в процессе этого тестового файла.
process.env.TZ = 'Etc/GMT-3';
const html = readFileSync('xpi/meetings.html', 'utf8');
const script = readFileSync('xpi/meetings.js', 'utf8');
const key = 'calendar@dept.invalid';

async function harness(personal) {
  const formId = personal ? 'personalForm' : 'newForm';
  const prefix = personal ? 'pRec' : 'rec';
  const block = prefix+'urrenceBlock';
  const form = html.match(new RegExp(`<form id="${formId}"[^]*?</form>`))[0];
  const recurrence = form.match(new RegExp(`<fieldset id="${block}"[^]*?id="${prefix}Summary"[^]*?</fieldset>`))[0];
  const els = new Map(), calls = [], fields = [];
  function element(tag = '', value = '', hidden = false, inRecurrence = false) {
    const listeners = new Map();
    return {tag, value, hidden, checked: false, disabled: false, textContent: '', dataset: {}, children: [],
      append(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      emit(type) { listeners.get(type)?.({target: this}); },
      reportValidity() { return true; },
      closest(selector) { return selector === '#'+block && inRecurrence ? els.get(block) : null; }
    };
  }
  for (const [source, tag, id] of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const el = element(tag, source.match(/\bvalue="([^"]*)"/)?.[1] || '',
      /\shidden(?:\s|>)/.test(source), recurrence.includes(source));
    if (form.includes(source) && ['input','select','textarea','button','fieldset'].includes(tag)) fields.push(el);
    els.set(id, el);
  }
  const $ = id => els.get(id) ?? null;
  $(formId).elements = fields;
  const document = {getElementById: $, createElement: () => element(), querySelectorAll: selector =>
    [...els.values()].filter(el => selector === 'button' ? el.tag === 'button' : ['input','select','textarea'].includes(el.tag))};
  const preview = kind => (owner, draft) => ({...draft, kind, owner, token: 'preview'});
  const methods = {inspect: () => ({calendars: [{key, mail: key}]}), personalCreate: preview('personal'), meetCreate: preview('create')};
  const api = new Proxy(methods, {get(target, method) { return async (...args) => {
    calls.push({method, args: structuredClone(args)});
    assert.ok(Object.hasOwn(target, method), `Неожиданный вызов API: ${String(method)}`);
    return target[method](...args);
  }; }});
  vm.runInNewContext(script, {document, location: {hash: ''}, browser: {ewsReader: api},
    RosterUI: {bind() {}}, OrganizerUI: {bind() {}, reset() {}, isAction: () => false},
    PlannerUI: {bind() {}, clearResults() {}, wallState: () => 'unique', guard: () => null,
      stale: () => false, manual: () => false}
  }, {filename: 'xpi/meetings.js'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.splice(0), [{method: 'inspect', args: []}]);
  if (personal) await $('tabPersonal').onclick();
  assert.equal($(formId).hidden, false);
  const set = (id, value) => {const el = $(id); el.value = value; el.emit(el.tag === 'select' ? 'change' : 'input');};
  const submit = () => $(formId).onsubmit({preventDefault() {}});
  const setStart = value => set(personal ? 'pStart' : 'start', value);
  set(personal ? 'pSubject' : 'subject', 'Проверка повтора');
  if (!personal) set('required', 'guest@dept.invalid');
  setStart('2026-12-15T23:45');
  set(personal ? 'pEnd' : 'end', '2026-12-16T01:45');
  set(prefix+'Pattern', 'Daily');
  set(prefix+'EndKind', 'date');
  return {$, calls, submit, setStart, endDate: value => set(prefix+'EndDate', value), message: $(prefix+'Message')};
}

for (const [personal, method, name] of [[true, 'personalCreate', 'Личное событие'], [false, 'meetCreate', 'Новая встреча']]) {
  test(`${name}: проверка окончания по UTC`, async () => {
    const {$, calls, submit, setStart, endDate, message} = await harness(personal);
    for (const [wall, utc] of [['2026-12-15T23:45', '2026-12-15T20:45:00.000Z'],
      ['2026-12-16T00:45', '2026-12-15T21:45:00.000Z']]) {
      setStart(wall);
      for (const invalid of ['', '2026-12-32']) {
        endDate(invalid);
        await submit();
        assert.match(message.textContent, /Укажите допустимую дату окончания повтора/);
        assert.deepEqual(calls, []);
      }
      endDate('2026-12-14');
      await submit();
      assert.deepEqual(calls, []);
      assert.equal($('review').hidden, true);
      const earlyError = message.textContent;
      endDate('2026-12-15');
      await submit();
      assert.equal(message.textContent, '', wall);
      assert.equal($('review').hidden, false);
      assert.deepEqual(calls.map(call => call.method), [method]);
      const [owner, draft] = calls.pop().args;
      assert.equal(owner, key);
      assert.equal(draft.start, utc);
      assert.deepEqual(draft.recurrence, {type: 'Daily', interval: 1, range: {kind: 'date', end: '2026-12-15'}});
      assert.match(earlyError, /не может быть раньше даты начала (?:события|встречи) по UTC/);
      $('cancel').onclick();
    }
  });
}

test('Событие на весь день не получает настроенный повтор', async () => {
  const {$, calls, submit, endDate, message} = await harness(true);
  endDate('2026-12-15');
  $('pAllDay').checked = true;
  $('pAllDay').emit('change');
  assert.match(message.textContent, /Повтор недоступен для событий на весь день/);
  assert.equal($('pRecEndDate').disabled, true);
  await submit();
  assert.deepEqual(calls.map(call => call.method), ['personalCreate']);
  const draft = calls[0].args[1];
  assert.equal(draft.allDay, true);
  assert.equal(Object.hasOwn(draft, 'recurrence'), false);
});
