const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const html = readFileSync('xpi/meetings.html', 'utf8');
const script = readFileSync('xpi/meetings.js', 'utf8');
const key = 'calendar@dept.invalid';
const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];

async function harness({omitRecurrence = false, planned = false} = {}) {
  const els = new Map(), calls = [];
  function element(value = '', hidden = false, tag = '') {
    const listeners = new Map();
    return {value, hidden, tag, checked: false, disabled: false, textContent: '', dataset: {}, children: [],
      append(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      emit(type) { listeners.get(type)?.({target: this}); },
      localValid: true, reports: 0,
      reportValidity() { this.reports++; return this.localValid; },
      closest(selector) { return selector === '#recurrenceBlock' && this.inRecurrence ? els.get('recurrenceBlock') : null; }
    };
  }
  const markup = html.match(/<fieldset id="recurrenceBlock">[^]*?id="recSummary"[^]*?<\/fieldset>/)[0];
  for (const [source, tag, id] of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const inRecurrence = markup.includes(source);
    if (omitRecurrence && inRecurrence) continue;
    const value = source.match(/\bvalue="([^"]*)"/)?.[1] || '';
    const el = element(value, /\shidden(?:\s|>)/.test(source), tag);
    el.inRecurrence = inRecurrence;
    els.set(id, el);
  }
  const $ = id => els.get(id) ?? null;
  $('newForm').elements = [$('subject'), $('recInterval')].filter(Boolean);
  const document = {getElementById: $, createElement: () => element(), querySelectorAll: selector =>
    [...els.values()].filter(el => selector === 'button' ? el.tag === 'button' : ['input','select','textarea'].includes(el.tag))};
  const methods = {
    inspect: () => ({calendars: [{key, mail: key}]}),
    meetCreate: (owner, draft) => ({...draft, kind: 'create', owner, token: 'preview'}),
    plannedCreate: (owner, draft) => ({...draft, kind: 'create', owner, token: 'preview'}),
    personalCreate: (owner, draft) => ({...draft, kind: 'personal', owner, token: 'personal-preview'})
  };
  const api = new Proxy(methods, {get(target, method) { return async (...args) => {
    calls.push({method, args: structuredClone(args)});
    assert.ok(Object.hasOwn(target, method), `Неожиданный вызов API: ${String(method)}`);
    return target[method](...args);
  }; }});
  vm.runInNewContext(script, {document, location: {hash: ''}, browser: {ewsReader: api},
    RosterUI: {bind() {}}, OrganizerUI: {bind() {}, reset() {}, isAction: () => false},
    PlannerUI: {bind() {}, clearResults() {}, wallState: () => 'unique', guard: () => planned ? {spec: {}} : null,
      stale: () => false, manual: () => false}
  }, {filename: 'xpi/meetings.js'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.splice(0), [{method: 'inspect', args: []}]);
  const set = (id, value) => {const el = $(id); el.value = value; el.emit(el.tag === 'select' ? 'change' : 'input');};
  const check = (day, checked) => {const el = $('rec'+day); el.checked = checked; el.emit('change');};
  const submit = (form = 'newForm') => $(form).onsubmit({preventDefault() {}});
  set('subject', 'Встреча');
  set('start', '2030-01-15T00:30');
  set('end', '2030-01-15T01:30');
  return {$, calls, set, check, submit, checked: () => days.filter(day => $('rec'+day).checked)};
}

test('значения по умолчанию и видимость зависят от типа и местного дня начала', async () => {
  const {$, set, checked} = await harness();
  assert.equal($('recPattern').value, '');
  assert.equal($('recInterval').value, '1');
  assert.equal($('recEndKind').value, 'none');
  assert.equal($('recOptions').hidden, true);
  set('recPattern', 'Weekly');
  assert.equal($('recOptions').hidden, false);
  assert.equal($('recDays').hidden, false);
  assert.equal($('recDayOfMonthRow').hidden, true);
  assert.deepEqual(checked(), ['Tuesday']);
  set('start', '2030-01-16T00:30');
  assert.deepEqual(checked(), ['Wednesday']);
  set('recPattern', 'AbsoluteMonthly');
  assert.equal($('recDays').hidden, true);
  assert.equal($('recDayOfMonthRow').hidden, false);
  assert.equal($('recDayOfMonth').value, '16');
  set('recEndKind', 'count');
  assert.equal($('recCountRow').hidden, false);
  assert.equal($('recCount').value, '1');
  set('recEndKind', 'date');
  assert.equal($('recCountRow').hidden, true);
  assert.equal($('recEndDateRow').hidden, false);
});

test('Weekly без дней не вызывает API и не блокирует кнопку предпросмотра', async () => {
  const {$, set, check, calls, submit} = await harness();
  set('recPattern', 'Weekly');
  check('Tuesday', false);
  await submit();
  assert.match($('recMessage').textContent, /хотя бы один день недели/);
  assert.equal($('previewCreate').disabled, false);
  assert.equal($('review').hidden, true);
  assert.equal($('subject').reports, 1);
  assert.deepEqual(calls, []);
});

test('Weekly передаёт точный контракт; «нет» исключает recurrence, даже если скрытые поля неверны', async () => {
  const {$, set, check, calls, submit} = await harness();
  set('recPattern', 'Weekly');
  set('recInterval', '2');
  check('Thursday', true);
  set('recEndKind', 'count');
  set('recCount', '5');
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['meetCreate']);
  assert.equal(calls[0].args[0], key);
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'Weekly', interval: 2, days: ['Tuesday','Thursday'], range: {kind: 'count', count: 5}});
  const summary = 'Повтор: каждые 2 нед. — вторник, четверг; число встреч: 5';
  assert.equal($('recSummary').textContent, summary);
  assert.ok($('reviewText').textContent.includes('\n'+summary));
  assert.doesNotMatch($('recSummary').textContent, /undefined|NaN|\(\)/);
  $('cancel').onclick();
  set('recCount', '0');
  set('recInterval', '0');
  $('recInterval').localValid = false;
  set('recPattern', '');
  await submit();
  assert.equal($('recInterval').reports, 0);
  assert.deepEqual(calls.map(x => x.method), ['meetCreate','meetCreate']);
  assert.equal(Object.hasOwn(calls[1].args[1], 'recurrence'), false);
  assert.equal($('recMessage').textContent, '');
  assert.match($('reviewText').textContent, /\nПовтор: нет$/);
});

test('нецелый интервал, число месяца, количество и даты проверяются до plannedCreate', async t => {
  // Фиксируем переход через полночь UTC независимо от часового пояса машины CI.
  const oldTZ = process.env.TZ;
  t.after(() => { if (oldTZ === undefined) delete process.env.TZ; else process.env.TZ = oldTZ; });
  process.env.TZ = 'Europe/Moscow';
  assert.equal(new Date('2030-01-15T00:30').toISOString(), '2030-01-14T21:30:00.000Z');
  const {$, set, calls, submit} = await harness({planned: true});
  set('recPattern', 'AbsoluteMonthly');
  for (const interval of ['1.5','0','1000','']) {
    set('recInterval', interval);
    await submit();
    assert.match($('recMessage').textContent, /Интервал повтора/);
  }
  set('recInterval', '999');
  set('recDayOfMonth', '32');
  await submit();
  assert.match($('recMessage').textContent, /Число месяца/);
  set('recDayOfMonth', '31');
  set('recEndKind', 'count');
  for (const count of ['1.5','0','1000']) {
    set('recCount', count);
    await submit();
    assert.match($('recMessage').textContent, /Количество встреч/);
  }
  set('recEndKind', 'date');
  set('recEndDate', '2030-02-31');
  await submit();
  assert.match($('recMessage').textContent, /допустимую дату/);
  set('recEndDate', '2030-01-13');
  await submit();
  assert.match($('recMessage').textContent, /не может быть раньше/);
  assert.deepEqual(calls, []);
  // Местное 15.01 00:30 — это 14.01 по UTC, поэтому граница повтора считается по UTC.
  set('recEndDate', '2030-01-14');
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['plannedCreate']);
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'AbsoluteMonthly', interval: 999, dayOfMonth: 31, range: {kind: 'date', end: '2030-01-14'}});
  assert.match($('reviewText').textContent, /Повтор: каждые 999 мес\. — 31-го числа; до 14\.01\.2030 включительно/);
});

test('личное событие не получает повтор; возврат восстанавливает черновик новой встречи', async () => {
  const {$, set, check, calls, submit, checked} = await harness();
  set('recPattern', 'Weekly');
  check('Thursday', true);
  check('Tuesday', false);
  await $('tabPersonal').onclick();
  assert.equal($('newForm').hidden, true);
  assert.equal($('personalForm').hidden, false);
  assert.equal($('pPreview').disabled, false);
  set('pSubject', 'Личное событие');
  set('pStart', '2030-01-17T09:00');
  set('pEnd', '2030-01-17T10:00');
  await submit('personalForm');
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.equal(Object.hasOwn(calls[0].args[1], 'recurrence'), false);
  assert.doesNotMatch($('reviewText').textContent, /Повтор:/);
  $('cancel').onclick();
  await $('tabNew').onclick();
  assert.equal($('recPattern').value, 'Weekly');
  assert.deepEqual(checked(), ['Thursday']);
});

test('Daily без окончания и обычная проверка обязательных полей', async () => {
  const {$, set, calls, submit} = await harness();
  set('recPattern', 'Daily');
  $('subject').localValid = false;
  await submit();
  assert.deepEqual(calls, []);
  $('subject').localValid = true;
  await submit();
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'Daily', interval: 1, range: {kind: 'none'}});
  assert.match($('reviewText').textContent, /Повтор: ежедневно; без окончания/);
});

test('если блока повтора нет, обычный предпросмотр работает', async () => {
  const {calls, submit} = await harness({omitRecurrence: true});
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['meetCreate']);
  assert.equal(Object.hasOwn(calls[0].args[1], 'recurrence'), false);
});
