'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadRuntime() {
  const dir = process.env.EWS_SERIES_XPI_DIR;
  const ctx = vm.createContext({URL});
  if (dir === undefined) {
    for (const filename of ['xpi/zones.js', 'xpi/recurrence.js', 'xpi/core.js', 'xpi/meeting-wire.js',
      'xpi/meeting-controller.js', 'xpi/organizer-controller.js', 'xpi/occurrence-controller.js']) {
      vm.runInContext(fs.readFileSync(filename, 'utf8'), ctx, {filename});
    }
    return ctx;
  }
  a.ok(dir.trim(), 'Не задан каталог EWS_SERIES_XPI_DIR');
  const filename = require('node:path').join(dir, 'api.js');
  const api = fs.readFileSync(filename, 'utf8');
  function unique(anchor) {
    const pos = api.indexOf(anchor);
    a.ok(pos >= 0 && pos === api.lastIndexOf(anchor), `В api.js ожидается ровно один якорь: ${anchor}`);
    return pos;
  }
  const start = unique('function makeEwsRuntime(URL){');
  const end = unique('return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};');
  a.ok(start < end, 'Неверный порядок якорей makeEwsRuntime');
  // Только в тестовой VM открываем расчёт и чтение из одного замыкания.
  const runtime = api.slice(start, end) + 'return {Recurrence,Ews,MeetingWire,OccurrenceController};\n}\nmakeEwsRuntime(URL)';
  return vm.runInContext(runtime, ctx, {filename});
}
const {Recurrence:R, Ews, MeetingWire, OccurrenceController} = loadRuntime();
const plain = value => JSON.parse(JSON.stringify(value));
const daily = range => ({type:'Daily', interval:1, range});
const none = start => ({kind:'none', start});
const pairs = (p, from, to) => Array.from(R.expand(p, from, to), x => `${x.date}#${x.index}`);
const berlin = 'Europe/Berlin';
const zones = {[berlin]:berlin};
const slots = (p, start, end, from, to) => R.seriesSlots(p, {start, end, startTz:berlin}, from, to, zones);

// Для находок выводим код исключения как фактическое значение в diff, не меняя ожидание.
function result(fn) {
  try { return fn(); }
  catch (e) {
    if (typeof e.code !== 'string') throw e;
    return {code:e.code};
  }
}

test('AbsoluteMonthly: 31-е пропускает февраль и апрель, не сдвигаясь на конец месяца', () => {
  const p = {type:'AbsoluteMonthly', interval:1, dayOfMonth:31, range:none('2024-01-31')};
  a.deepEqual(pairs(p, '2024-01-01', '2024-05-31'), ['2024-01-31#1','2024-03-31#2','2024-05-31#3']);
});

test('AbsoluteYearly: 29 февраля пропускает невисокосные годы без потери номера', () => {
  const p = {type:'AbsoluteYearly', interval:1, month:'February', dayOfMonth:29, range:none('2024-02-29')};
  a.deepEqual(pairs(p, '2024-02-29', '2028-03-01'), ['2024-02-29#1','2028-02-29#2']);
});

const februaryMondays = index => ({
  type:'RelativeMonthly', interval:1, days:['Monday'], index, range:none('2026-02-01')
});

test('RelativeMonthly Last: в феврале с четырьмя понедельниками берётся 23-е', () => {
  a.deepEqual(pairs(februaryMondays('Last'), '2026-02-01', '2026-02-28'), ['2026-02-23#1']);
});

test('RelativeMonthly: индекс Fifth продуктом не поддержан и отвергается до развёртывания', () => {
  a.throws(() => pairs(februaryMondays('Fifth'), '2026-02-01', '2026-02-28'), {code:'InvalidPattern'});
});

test('Граница count: ровно три вхождения, начиная с первого', () => {
  const p = daily({kind:'count', start:'2026-01-02', count:3});
  a.deepEqual(pairs(p, '2026-01-01', '2026-01-07'), ['2026-01-02#1','2026-01-03#2','2026-01-04#3']);
});

test('Граница date: конечная дата включена, после неё вхождений нет', () => {
  const p = daily({kind:'date', start:'2026-01-02', end:'2026-01-04'});
  a.deepEqual(pairs(p, '2026-01-01', '2026-01-07'), ['2026-01-02#1','2026-01-03#2','2026-01-04#3']);
});

test('Граница none: серию ограничивает только запрошенное окно', () => {
  const p = daily(none('2026-01-02'));
  a.deepEqual(pairs(p, '2026-01-05', '2026-01-07'), ['2026-01-05#4','2026-01-06#5','2026-01-07#6']);
});

test('seriesSlots Europe/Berlin: 09:00 сохраняется до, в день и после весеннего перехода', () => {
  const p = daily(none('2026-03-28'));
  const s = slots(p, '2026-03-28T08:00:00Z', '2026-03-28T08:30:00Z', '2026-03-28', '2026-03-30');
  a.deepEqual(Array.from(s, x => [x.start, x.ambiguous]), [
    ['2026-03-28T08:00:00.000Z',false],
    ['2026-03-29T07:00:00.000Z',false],
    ['2026-03-30T07:00:00.000Z',false]
  ]);
});

test('seriesSlots Europe/Berlin: повторяющиеся 02:30 помечены ambiguous, ранний UTC не скрыт', () => {
  const p = daily(none('2026-10-24'));
  const s = slots(p, '2026-10-24T00:30:00Z', '2026-10-24T01:00:00Z', '2026-10-24', '2026-10-26');
  a.deepEqual(Array.from(s, x => [x.start, x.ambiguous]), [
    ['2026-10-24T00:30:00.000Z',false],
    ['2026-10-25T00:30:00.000Z',true],
    ['2026-10-26T01:30:00.000Z',false]
  ]);
});

const west = 'W. Europe Standard Time';
const autumn = master => R.seriesSlots(daily(none('2026-10-24')), master, '2026-10-24', '2026-10-26');
const slotFields = x => [x.date, x.index, x.start, x.end, x.ambiguous];

test('seriesSlots W. Europe Standard Time: берлинские 09:00 сохраняются при переходе на зимнее время', () => {
  const s = autumn({startTz:west, start:'2026-10-24T07:00:00Z', end:'2026-10-24T07:30:00Z'});
  a.deepEqual(Array.from(s, slotFields), [
    ['2026-10-24',1,'2026-10-24T07:00:00.000Z','2026-10-24T07:30:00.000Z',false],
    ['2026-10-25',2,'2026-10-25T08:00:00.000Z','2026-10-25T08:30:00.000Z',false],
    ['2026-10-26',3,'2026-10-26T08:00:00.000Z','2026-10-26T08:30:00.000Z',false]
  ]);
});

test('utcToWall W. Europe Standard Time: оба момента UTC дают 02:30 в Берлине', () => {
  const wall = {date:'2026-10-25', time:'02:30:00'};
  a.deepEqual(plain(R.utcToWall('2026-10-25T00:30:00Z', west)), wall);
  a.deepEqual(plain(R.utcToWall('2026-10-25T01:30:00Z', west)), wall);
});

test('seriesSlots W. Europe Standard Time: для повторных 02:30 только ранний кандидат с ambiguous=true', () => {
  const s = autumn({startTz:west, start:'2026-10-24T00:30:00Z', end:'2026-10-24T01:00:00Z'});
  a.deepEqual(Array.from(s, slotFields), [
    ['2026-10-24',1,'2026-10-24T00:30:00.000Z','2026-10-24T01:00:00.000Z',false],
    ['2026-10-25',2,'2026-10-25T00:30:00.000Z','2026-10-25T01:00:00.000Z',true],
    ['2026-10-26',3,'2026-10-26T01:30:00.000Z','2026-10-26T02:00:00.000Z',false]
  ]);
});

// Синтетический SOAP и его DOM для штатного MeetingWire. Меняется только RecurrenceId.
function occurrenceResponse(rid) {
  const ns = {s:Ews.soap, m:Ews.m, t:Ews.t};
  function node(tag, attrs = {}, ...children) {
    const [prefix, localName] = tag.split(':');
    const textContent = typeof children[0] === 'string' ? children.shift() : '';
    const attributes = Object.entries(attrs).map(([k,v]) => ` ${k}="${Ews.esc(v)}"`).join('');
    return {localName, namespaceURI:ns[prefix], children, textContent, getAttribute:k => attrs[k] ?? null,
      xml:`<${tag}${attributes}>${Ews.esc(textContent)}${children.map(c => c.xml).join('')}</${tag}>`};
  }
  const item = node('t:CalendarItem', {},
    node('t:ItemId', {Id:'occ-2', ChangeKey:'occ-key'}), node('t:ParentFolderId', {Id:'calendar'}),
    node('t:CalendarItemType', {}, 'Occurrence'), node('t:SeriesId', {Id:'master'}),
    node('t:RecurrenceId', {}, rid), node('t:UID', {}, 'series-uid'),
    node('t:IsAllDayEvent', {}, 'false'), node('t:IsCancelled', {}, 'false'), node('t:IsMeeting', {}, 'true'),
    node('t:Start', {}, '2026-10-25T00:30:00Z'), node('t:End', {}, '2026-10-25T01:00:00Z'),
    node('t:Organizer', {}, node('t:Mailbox', {}, node('t:EmailAddress', {}, 'host@example.invalid'))));
  const message = node('m:GetItemResponseMessage', {ResponseClass:'Success'},
    node('m:ResponseCode', {}, 'NoError'), node('m:Items', {}, item));
  return node('s:Envelope', {'xmlns:s':ns.s, 'xmlns:m':ns.m, 'xmlns:t':ns.t},
    node('s:Body', {}, node('m:GetItemResponse', {}, node('m:ResponseMessages', {}, message))));
}

for (const [rid, expected] of [
  ['2026-10-25T00:30:00Z', 'совпадает исходный момент'],
  ['2026-10-25T01:30:00Z', 'SlotChanged']
]) {
  test(`slot → occurrenceView: Берлин 02:30, RecurrenceId ${rid} — ${expected}`, async () => {
    const controller = new OccurrenceController({});
    const master = {id:'master', ck:'master-key', folder:'calendar', uid:'series-uid', organizer:'host@example.invalid',
      recurrence:daily(none('2026-10-24')), startTz:west, start:'2026-10-24T00:30:00Z', end:'2026-10-24T01:00:00Z'};
    const hit = controller.slot(master, '2026-10-25');
    a.deepEqual(slotFields(hit), ['2026-10-25',2,'2026-10-25T00:30:00.000Z','2026-10-25T01:00:00.000Z',true]);
    const documentElement = occurrenceResponse(rid);
    const calls = [];
    const ctx = {
      parser:{parseFromString(xml) { a.equal(xml, documentElement.xml); return {documentElement}; }},
      async read(...args) { calls.push(args); return documentElement.xml; }
    };
    // Совпадение при чтении не означает разрешения на изменение.
    const view = controller.occurrenceView(ctx, master, hit);
    if (expected === 'SlotChanged') await a.rejects(view, {code:'SlotChanged'});
    else {
      const seen = await view;
      a.equal(seen.id, 'occ-2');
      a.equal(seen.recurrenceId, rid);
    }
    a.deepEqual(calls, [['GetItem', MeetingWire.occurrenceReadRequest('master', 'master-key', 2)]]);
    a.deepEqual(calls[0][1].match(/<m:ItemIds>.*?<\/m:ItemIds>/gs), [
      '<m:ItemIds><t:OccurrenceItemId RecurringMasterId="master" ChangeKey="master-key" InstanceIndex="2"/></m:ItemIds>'
    ]);
  });
}

test('seriesSlots: неизвестная зона отвергается без перехода на UTC', () => {
  const master = {startTz:'Unknown Standard Time', start:'2026-10-24T07:00:00Z', end:'2026-10-24T07:30:00Z'};
  a.throws(() => autumn(master), {code:'UnsupportedZone'});
});

test('P2 — seriesSlots Europe/Berlin: несуществующий час отвергается InvalidLocalTime, а не выдаётся за встречу', () => {
  const p = daily(none('2026-03-28'));
  const actual = result(() => Array.from(
    slots(p, '2026-03-28T01:30:00Z', '2026-03-28T02:00:00Z', '2026-03-29', '2026-03-29'),
    ({date, ambiguous}) => ({date, ambiguous})
  ));
  a.deepEqual(actual, {code:'InvalidLocalTime'});
});

test('Валидное окно между вхождениями даёт пустой массив', () => {
  const p = {...daily(none('2026-01-02')), interval:2};
  a.deepEqual(plain(R.expand(p, '2026-01-03', '2026-01-03')), []);
});

test('Неверный pattern даёт код InvalidPattern', () => {
  const p = {...daily(none('2026-01-02')), interval:0};
  a.throws(() => R.expand(p, '2026-01-02', '2026-01-07'), {code:'InvalidPattern'});
});
