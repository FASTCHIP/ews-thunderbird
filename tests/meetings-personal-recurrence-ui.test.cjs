const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const html = readFileSync('xpi/meetings.html', 'utf8');
const script = readFileSync('xpi/meetings.js', 'utf8');
const key = 'calendar@dept.invalid';
const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
const personal = html.match(/<form id="personalForm"[^]*?<\/form>/)[0];
const personalRec = personal.match(/<fieldset id="pRecurrenceBlock"[^]*?id="pRecSummary"[^]*?<\/fieldset>/)[0];
const meetingRec = html.match(/<fieldset id="recurrenceBlock"[^]*?id="recSummary"[^]*?<\/fieldset>/)[0];
const controls = new Set(['input', 'select', 'textarea', 'button', 'fieldset']);

async function harness({omitRecurrence = false} = {}) {
  const els = new Map(), calls = [];
  function element(tag = '', value = '', hidden = false) {
    const listeners = new Map();
    return {tag, value, hidden, checked: false, disabled: false, dataset: {}, textContent: '', children: [],
      append(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      emit(type) { listeners.get(type)?.({target: this}); },
      valid: true, reports: 0,
      reportValidity() { this.reports++; return this.disabled || this.valid; },
      closest(selector) { return selector === '#'+this.block ? els.get(this.block) : null; }
    };
  }
  const personalElements = [];
  for (const [source, tag, id] of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const isPersonalRec = personalRec.includes(source);
    if (omitRecurrence && isPersonalRec) continue;
    const value = source.match(/\bvalue="([^"]*)"/)?.[1] || '';
    const el = element(tag, value, /\shidden(?:\s|>)/.test(source));
    if (isPersonalRec) el.block = 'pRecurrenceBlock';
    if (meetingRec.includes(source)) el.block = 'recurrenceBlock';
    if (controls.has(tag) && personal.includes(source)) personalElements.push(el);
    els.set(id, el);
  }
  const $ = id => els.get(id) ?? null;
  $('personalForm').elements = personalElements;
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
  const set = (id, value) => {const el = $(id); el.value = value; el.emit(el.tag === 'select' ? 'change' : 'input');};
  const check = (id, checked) => {const el = $(id); el.checked = checked; el.emit('change');};
  const submit = (form = 'personalForm') => $(form).onsubmit({preventDefault() {}});
  const openPersonal = async () => {
    await $('tabPersonal').onclick();
    set('pSubject', 'Личное событие');
    set('pStart', '2030-01-15T00:30');
    set('pEnd', '2030-01-15T01:30');
  };
  return {$, calls, set, check, submit, openPersonal, checked: () => days.filter(day => $('pRec'+day).checked)};
}

test('значения по умолчанию и видимость зависят от типа и местной даты личного события', async () => {
  const {$, set, checked, openPersonal} = await harness();
  await openPersonal();
  assert.equal($('pRecPattern').value, '');
  assert.equal($('pRecInterval').value, '1');
  assert.equal($('pRecEndKind').value, 'none');
  assert.equal($('pRecCount').value, '1');
  assert.equal($('pRecEndDate').value, '');
  assert.equal($('pRecOptions').hidden, true);
  assert.equal($('pRecSummary').textContent, 'Повтор: нет');
  set('pRecPattern', 'Weekly');
  assert.equal($('pRecOptions').hidden, false);
  assert.equal($('pRecDays').hidden, false);
  assert.equal($('pRecDayOfMonthRow').hidden, true);
  assert.deepEqual(checked(), ['Tuesday']);
  set('pStart', '2030-01-16T00:30');
  assert.deepEqual(checked(), ['Wednesday']);
  set('pRecPattern', 'AbsoluteMonthly');
  assert.equal($('pRecDays').hidden, true);
  assert.equal($('pRecDayOfMonthRow').hidden, false);
  assert.equal($('pRecDayOfMonth').value, '16');
  set('pRecEndKind', 'count');
  assert.equal($('pRecCountRow').hidden, false);
  assert.equal($('pRecEndDateRow').hidden, true);
  set('pRecEndKind', 'date');
  assert.equal($('pRecCountRow').hidden, true);
  assert.equal($('pRecEndDateRow').hidden, false);
});

test('Weekly без дней показывает причину и не вызывает API', async () => {
  const {$, set, check, calls, submit, openPersonal} = await harness();
  await openPersonal();
  set('pRecPattern', 'Weekly');
  check('pRecTuesday', false);
  await submit();
  assert.match($('pRecMessage').textContent, /хотя бы один день недели/);
  assert.equal($('pRecSummary').hidden, true);
  assert.equal($('pPreview').disabled, false);
  assert.equal($('review').hidden, true);
  assert.deepEqual(calls, []);
});

test('Weekly передаёт точный объект, а снятие выбора исключает recurrence', async () => {
  const {$, set, check, calls, submit, openPersonal} = await harness();
  await openPersonal();
  set('pRecPattern', 'Weekly');
  set('pRecInterval', '2');
  check('pRecThursday', true);
  set('pRecEndKind', 'count');
  set('pRecCount', '5');
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.equal(calls[0].args[0], key);
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'Weekly', interval: 2, days: ['Tuesday','Thursday'], range: {kind: 'count', count: 5}});
  const summary = 'Повтор: каждые 2 нед. — вторник, четверг; число событий: 5';
  assert.equal($('pRecSummary').textContent, summary);
  assert.equal($('pRecSummary').hidden, false);
  assert.ok($('reviewText').textContent.endsWith('\n'+summary));
  $('cancel').onclick();
  set('pRecCount', '0');
  $('pRecCount').valid = false;
  set('pRecPattern', '');
  await submit();
  assert.equal($('pRecCount').reports, 0);
  assert.deepEqual(calls.map(x => x.method), ['personalCreate','personalCreate']);
  assert.equal(Object.hasOwn(calls[1].args[1], 'recurrence'), false);
  assert.equal($('pRecMessage').textContent, '');
  assert.equal($('pRecSummary').textContent, 'Повтор: нет');
});

test('неверные числовые поля и дата окончания не доходят до API', async t => {
  // Фиксируем переход через полночь UTC независимо от часового пояса машины CI.
  const oldTZ = process.env.TZ;
  t.after(() => { if (oldTZ === undefined) delete process.env.TZ; else process.env.TZ = oldTZ; });
  process.env.TZ = 'Europe/Moscow';
  assert.equal(new Date('2030-01-15T00:30').toISOString(), '2030-01-14T21:30:00.000Z');
  const {$, set, calls, submit, openPersonal} = await harness();
  await openPersonal();
  set('pRecPattern', 'AbsoluteMonthly');
  for (const [id, values, valid, message] of [
    ['pRecInterval', ['0','1000','1.5',''], '999', /Интервал повтора/],
    ['pRecDayOfMonth', ['0','32','1.5'], '31', /Число месяца/],
    ['pRecCount', ['0','1000','1.5'], '999', /Количество событий/]
  ]) {
    if (id === 'pRecCount') set('pRecEndKind', 'count');
    for (const value of values) {
      set(id, value);
      await submit();
      assert.match($('pRecMessage').textContent, message);
      assert.deepEqual(calls, []);
    }
    set(id, valid);
  }
  set('pRecEndKind', 'date');
  set('pRecEndDate', '2030-02-31');
  await submit();
  assert.match($('pRecMessage').textContent, /допустимую дату/);
  set('pRecEndDate', '2030-01-13');
  await submit();
  assert.match($('pRecMessage').textContent, /не может быть раньше даты начала события/);
  assert.deepEqual(calls, []);
  // Местное 15.01 00:30 — это 14.01 по UTC, поэтому граница повтора считается по UTC.
  set('pRecEndDate', '2030-01-14');
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'AbsoluteMonthly', interval: 999, dayOfMonth: 31, range: {kind: 'date', end: '2030-01-14'}});
  assert.equal($('pRecSummary').textContent, 'Повтор: каждые 999 мес. — 31-го числа; до 14.01.2030 включительно');
});

test('весь день блокирует все поля повтора даже после предпросмотра; объект не передаётся', async () => {
  const {$, set, check, calls, submit, openPersonal} = await harness();
  await openPersonal();
  set('pRecPattern', 'Daily');
  set('pRecInterval', '0');
  set('pEnd', '2030-01-16T00:30');
  const fields = ['Pattern','Interval','DayOfMonth','EndKind','Count','EndDate',...days];
  check('pAllDay', true);
  assert.match($('pRecMessage').textContent, /недоступен для событий на весь день/);
  for (const field of fields) assert.equal($('pRec'+field).disabled, true, field);
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.equal(calls[0].args[1].allDay, true);
  assert.equal(Object.hasOwn(calls[0].args[1], 'recurrence'), false);
  for (const field of fields) assert.equal($('pRec'+field).disabled, true, field);
  $('cancel').onclick();
  check('pAllDay', false);
  assert.equal($('pRecPattern').disabled, false);
  assert.match($('pRecMessage').textContent, /Интервал повтора/);
  set('pRecInterval', '1');
  assert.equal($('pRecMessage').textContent, '');
  assert.equal($('pRecSummary').textContent, 'Повтор: ежедневно; без окончания');
});

test('смена вкладок сохраняет независимые черновики без переноса повтора', async () => {
  const {$, set, calls, submit, openPersonal} = await harness();
  set('subject', 'Встреча');
  set('start', '2030-01-15T12:00');
  set('end', '2030-01-15T13:00');
  set('recPattern', 'Daily');
  set('recInterval', '3');
  await openPersonal();
  assert.equal($('pRecPattern').value, '');
  set('pRecPattern', 'Weekly');
  set('pSubject', ''); // Один настроенный повтор тоже сохраняется в черновике.
  await $('tabNew').onclick();
  assert.equal($('personalForm').hidden, true);
  assert.equal($('recPattern').value, 'Daily');
  await submit('newForm');
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'Daily', interval: 3, range: {kind: 'none'}});
  await $('tabPersonal').onclick();
  assert.equal($('newForm').hidden, true);
  assert.equal($('pRecPattern').value, 'Weekly');
  set('pSubject', 'Личное событие');
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['meetCreate','personalCreate']);
  assert.deepEqual(calls[1].args[1].recurrence, {type: 'Weekly', interval: 1, days: ['Tuesday'], range: {kind: 'none'}});
});

test('Daily не отменяет нативную проверку обычных полей', async () => {
  const {$, set, calls, submit, openPersonal} = await harness();
  await openPersonal();
  set('pRecPattern', 'Daily');
  $('pSubject').valid = false;
  await submit();
  assert.equal($('pSubject').reports, 1);
  assert.deepEqual(calls, []);
  $('pSubject').valid = true;
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.deepEqual(calls[0].args[1].recurrence, {type: 'Daily', interval: 1, range: {kind: 'none'}});
});

test('без разметки повторов личная форма работает как раньше', async () => {
  const {calls, submit, openPersonal} = await harness({omitRecurrence: true});
  await openPersonal();
  await submit();
  assert.deepEqual(calls.map(x => x.method), ['personalCreate']);
  assert.equal(Object.hasOwn(calls[0].args[1], 'recurrence'), false);
});
