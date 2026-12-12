/* Серии (P2, строка 09): развёртывание по датам и местное время → UTC.
   Продукт: xpi/recurrence.js. Сети, диска и Thunderbird нет; календарные даты
   считаются в UTC-полночь, поэтому результат не зависит от зоны машины.
   Проверяются конкретные ожидаемые даты/индексы и поведение на переходах часов. */
'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = {URL, Intl};
vm.createContext(ctx);
for(const n of ['zones.js','recurrence.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const R = ctx.Recurrence;
/* Массив приходит из vm-контекста, поэтому сравнивается после перевода в обычный JSON. */
const dates = (p, from, to) => JSON.parse(JSON.stringify(R.expand(p, from, to).map(x => x.date)));
const pairs = (p, from, to) => JSON.parse(JSON.stringify(R.expand(p, from, to).map(x => x.date + '#' + x.index)));
const code = f => { try { f(); } catch(e) { return e.code; } return 'NO_THROW'; };
const none = start => ({kind:'none', start});
const byDate = (start, end) => ({kind:'date', start, end});
const byCount = (start, count) => ({kind:'count', start, count});

test('Daily: шаг 3 дня, окно обрезает, но номера остаются от начала серии',()=>{
  const p = {type:'Daily', interval:3, range:byDate('2026-12-01','2026-12-15')};
  a.deepEqual(pairs(p,'2026-12-05','2026-12-15'), ['2026-12-07#3','2026-12-10#4','2026-12-13#5']);
  a.deepEqual(dates(p,'2026-12-01','2026-12-15'), ['2026-12-01','2026-12-04','2026-12-07','2026-12-10','2026-12-13']);
});

test('Weekly: недели считаются от недели start, а не от первого совпавшего дня',()=>{
  const p = {type:'Weekly', interval:2, days:['Monday','Wednesday'], firstDay:'Monday', range:none('2026-12-01')};
  a.deepEqual(pairs(p,'2026-12-01','2026-12-31'),
    ['2026-12-02#1','2026-12-14#2','2026-12-16#3','2026-12-28#4','2026-12-30#5']);
});

test('Weekly: воскресенье при firstDay=Sunday попадает на 2026-12-06, а не раньше',()=>{
  const p = {type:'Weekly', interval:1, days:['Sunday'], firstDay:'Sunday', range:none('2026-12-01')};
  a.deepEqual(pairs(p,'2026-12-01','2026-12-20'), ['2026-12-06#1','2026-12-13#2','2026-12-20#3']);
});

test('AbsoluteMonthly: 31-е пропускает короткие месяцы, номер не занимает',()=>{
  const p = {type:'AbsoluteMonthly', interval:1, dayOfMonth:31, range:byCount('2026-01-31',6)};
  a.deepEqual(pairs(p,'2026-01-01','2027-12-31'),
    ['2026-01-31#1','2026-03-31#2','2026-05-31#3','2026-07-31#4','2026-08-31#5','2026-10-31#6']);
});

test('AbsoluteMonthly: шаг 2 месяца, окно даёт исходные номера 2 и 3',()=>{
  const p = {type:'AbsoluteMonthly', interval:2, dayOfMonth:15, range:none('2026-01-15')};
  a.deepEqual(pairs(p,'2026-03-01','2026-06-30'), ['2026-03-15#2','2026-05-15#3']);
});

test('AbsoluteYearly: 29 февраля только в високосные годы',()=>{
  const p = {type:'AbsoluteYearly', interval:1, month:'February', dayOfMonth:29, range:byCount('2028-02-29',3)};
  a.deepEqual(pairs(p,'2028-01-01','2040-12-31'), ['2028-02-29#1','2032-02-29#2','2036-02-29#3']);
});

test('RelativeMonthly: последняя пятница января–апреля 2026',()=>{
  const p = {type:'RelativeMonthly', interval:1, days:['Friday'], index:'Last', range:none('2026-01-30')};
  a.deepEqual(pairs(p,'2026-01-01','2026-04-30'),
    ['2026-01-30#1','2026-02-27#2','2026-03-27#3','2026-04-24#4']);
});

test('RelativeYearly: последний четверг ноября 2026 и 2027',()=>{
  const p = {type:'RelativeYearly', interval:1, days:['Thursday'], index:'Last', month:'November', range:none('2026-11-26')};
  a.deepEqual(pairs(p,'2026-11-01','2027-12-31'), ['2026-11-26#1','2027-11-25#2']);
});

test('EndDate включается в серию',()=>{
  const p = {type:'Daily', interval:1, range:byDate('2026-12-01','2026-12-03')};
  a.deepEqual(dates(p,'2026-01-01','2027-01-01'), ['2026-12-01','2026-12-02','2026-12-03']);
});

test('Numbered: окно позже начала не сбрасывает номера на 1',()=>{
  const p = {type:'Daily', interval:1, range:byCount('2026-12-01',5)};
  a.deepEqual(pairs(p,'2026-12-03','2026-12-31'), ['2026-12-03#3','2026-12-04#4','2026-12-05#5']);
});

test('Неверные входы отвергаются, а не дают пустую серию',()=>{
  const ok = {type:'Daily', interval:1, range:none('2026-12-01')};
  a.equal(code(()=>R.expand(ok,'2026-12-10','2026-12-01')),'InvalidRange');
  a.equal(code(()=>R.expand(ok,'2026-02-30','2026-03-01')),'InvalidRange');
  a.equal(code(()=>R.expand(ok,'2026-12-01','2026-13-01')),'InvalidRange');
  a.equal(code(()=>R.expand({...ok, interval:0},'2026-12-01','2026-12-02')),'InvalidPattern');
  a.equal(code(()=>R.expand({type:'Daily', interval:1, range:byCount('2026-12-01',0)},'2026-12-01','2026-12-02')),'InvalidPattern');
  a.equal(code(()=>R.expand({type:'Daily', interval:1, range:byDate('2026-12-01','2026-11-01')},'2026-12-01','2026-12-02')),'InvalidPattern');
  a.equal(code(()=>R.expand({type:'Weekly', interval:1, days:['Monday'], firstDay:'Freeday', range:none('2026-12-01')},'2026-12-01','2026-12-02')),'InvalidPattern');
  a.equal(code(()=>R.expand({type:'RelativeMonthly', interval:1, days:['Monday','Tuesday'], index:'Last', range:none('2026-12-01')},'2026-12-01','2026-12-02')),'InvalidPattern');
  a.equal(code(()=>R.expand({type:'Unknown', interval:1, range:none('2026-12-01')},'2026-12-01','2026-12-02')),'InvalidPattern');
});

test('Окно шире предела выдачи даёт TooMany, а не обрезанный список',()=>{
  const p = {type:'Daily', interval:1, range:none('2026-01-01')};
  a.equal(code(()=>R.expand(p,'2026-01-01','2056-12-31')),'TooMany');
});

test('Weekly: шаг interval идёт от недели start, а не от первого совпавшего дня',()=>{
  // Старт в понедельник 12-07; «шаг от первого совпадения» потерял бы пятницу 12-11.
  const p = {type:'Weekly', interval:2, days:['Monday','Friday'], firstDay:'Sunday', range:none('2026-12-07')};
  a.deepEqual(pairs(p,'2026-12-01','2026-12-31'), ['2026-12-07#1','2026-12-11#2','2026-12-21#3','2026-12-25#4']);
});

test('AbsoluteMonthly: count=3 при пропуске февраля — номера 1,2,3, а не 1,3,5',()=>{
  const p = {type:'AbsoluteMonthly', interval:1, dayOfMonth:31, range:byCount('2026-01-31',3)};
  a.deepEqual(pairs(p,'2026-01-01','2026-12-31'), ['2026-01-31#1','2026-03-31#2','2026-05-31#3']);
});

test('AbsoluteYearly: 30 и 31 февраля отвергаются как шаблон, 29 — допустим',()=>{
  const y = (day, month) => ({type:'AbsoluteYearly', interval:1, month, dayOfMonth:day, range:none('2026-01-01')});
  a.equal(code(()=>R.expand(y(31,'February'),'2026-01-01','2026-12-31')),'InvalidPattern');
  a.equal(code(()=>R.expand(y(30,'February'),'2026-01-01','2026-12-31')),'InvalidPattern');
  a.equal(code(()=>R.expand(y(31,'April'),'2026-01-01','2026-12-31')),'InvalidPattern');
  a.deepEqual(dates(y(29,'February'),'2028-01-01','2028-12-31'), ['2028-02-29']);
});

test('Месячный шаблон без существующих дат завершается пустым списком, а не зависает',()=>{
  const p = {type:'AbsoluteMonthly', interval:12, dayOfMonth:31, range:none('2026-02-28')};
  a.deepEqual(dates(p,'2026-01-01','2028-12-31'), []);
});

test('Шаблон не мутируется, результат не зависит от порядка дней в days',()=>{
  const p = {type:'Weekly', interval:1, days:['Friday','Monday'], firstDay:'Monday', range:none('2026-12-01')};
  const copy = JSON.stringify(p);
  a.deepEqual(pairs(p,'2026-12-01','2026-12-13'), ['2026-12-04#1','2026-12-07#2','2026-12-11#3']);
  a.equal(JSON.stringify(p), copy);
});

/* ── местное время → UTC, переходы часов ────────────────────────────────── */

test('Берлин: 09:00 до и после весеннего перевода даёт разные моменты UTC',()=>{
  a.equal(R.localToUtc('2026-03-27','09:00:00','W. Europe Standard Time').iso,'2026-03-27T08:00:00.000Z');
  a.equal(R.localToUtc('2026-03-28','09:00:00','W. Europe Standard Time').iso,'2026-03-28T08:00:00.000Z');
  a.equal(R.localToUtc('2026-03-29','09:00:00','W. Europe Standard Time').iso,'2026-03-29T07:00:00.000Z');
  a.equal(R.localToUtc('2026-03-30','09:00:00','W. Europe Standard Time').iso,'2026-03-30T07:00:00.000Z');
});

test('Берлин: осенний перевод — 09:00 остаётся 08:00Z после перехода',()=>{
  a.equal(R.localToUtc('2026-10-24','09:00:00','W. Europe Standard Time').iso,'2026-10-24T07:00:00.000Z');
  a.equal(R.localToUtc('2026-10-25','09:00:00','W. Europe Standard Time').iso,'2026-10-25T08:00:00.000Z');
  a.equal(R.localToUtc('2026-10-26','09:00:00','W. Europe Standard Time').iso,'2026-10-26T08:00:00.000Z');
});

test('Берлин: 01:30 в день весеннего перевода — ещё до пропуска, 00:30Z',()=>{
  a.equal(R.localToUtc('2026-03-29','01:30:00','W. Europe Standard Time').iso,'2026-03-29T00:30:00.000Z');
  a.equal(R.localToUtc('2026-03-29','01:30:00','W. Europe Standard Time').ambiguous,false);
  a.equal(R.localToUtc('2026-03-29','03:30:00','W. Europe Standard Time').iso,'2026-03-29T01:30:00.000Z');
});

test('Несуществующий час весной — отказ, повторяющийся час осенью — флаг ambiguous',()=>{
  a.equal(code(()=>R.localToUtc('2026-03-29','02:30:00','W. Europe Standard Time')),'InvalidLocalTime');
  const d = R.localToUtc('2026-10-25','02:30:00','W. Europe Standard Time');
  a.equal(d.ambiguous,true);
  a.equal(d.iso,'2026-10-25T00:30:00.000Z');  // более ранний из двух моментов, выбор остаётся за вызывающим
});

test('UTC и неизвестная зона: UTC работает, незнакомая зона — отказ',()=>{
  a.equal(R.localToUtc('2026-12-01','09:00:00','UTC').iso,'2026-12-01T09:00:00.000Z');
  a.equal(R.localToUtc('2026-12-01','09:00:00','UTC').ambiguous,false);
  a.equal(code(()=>R.localToUtc('2026-12-01','09:00:00','Nowhere Standard Time')),'UnsupportedZone');
  a.equal(code(()=>R.localToUtc('2026-12-01','24:00:00','UTC')),'InvalidLocalTime');
  a.equal(code(()=>R.localToUtc('2026-02-30','09:00:00','UTC')),'InvalidLocalTime');
});

test('Зона с шагом 30 минут (Лорд-Хау) переводится верно',()=>{
  const z = {'Lord Howe Standard Time':'Australia/Lord_Howe'};
  a.equal(R.localToUtc('2026-06-01','09:00:00','Lord Howe Standard Time',z).iso,'2026-05-31T22:30:00.000Z');
  a.equal(R.localToUtc('2026-12-01','09:00:00','Lord Howe Standard Time',z).iso,'2026-11-30T22:00:00.000Z');
});

/* ── моменты экземпляров серии ──────────────────────────────────────────── */

test('utcToWall: момент UTC даёт местные дату и время в зоне мастера',()=>{
  a.deepEqual(JSON.parse(JSON.stringify(R.utcToWall('2026-03-28T08:00:00.000Z','W. Europe Standard Time'))), {date:'2026-03-28', time:'09:00:00'});
  a.deepEqual(JSON.parse(JSON.stringify(R.utcToWall('2026-03-30T07:00:00.000Z','W. Europe Standard Time'))), {date:'2026-03-30', time:'09:00:00'});
  a.equal(code(()=>R.utcToWall('2026-03-28T08:00:00','W. Europe Standard Time')),'InvalidInstant');
  a.equal(code(()=>R.utcToWall('2026-03-28T08:00:00.000Z','Nowhere')),'UnsupportedZone');
});

test('seriesSlots: недельная серия 09:00 Берлина переживает весенний перевод',()=>{
  const p = {type:'Weekly', interval:1, days:['Monday'], firstDay:'Monday', range:none('2026-03-23')};
  const m = {start:'2026-03-23T08:00:00.000Z', end:'2026-03-23T08:30:00.000Z', startTz:'W. Europe Standard Time', allDay:false};
  const s = JSON.parse(JSON.stringify(R.seriesSlots(p, m, '2026-03-23', '2026-04-06')));
  a.deepEqual(s.map(x=>x.start), ['2026-03-23T08:00:00.000Z','2026-03-30T07:00:00.000Z','2026-04-06T07:00:00.000Z']);
  a.deepEqual(s.map(x=>x.end), ['2026-03-23T08:30:00.000Z','2026-03-30T07:30:00.000Z','2026-04-06T07:30:00.000Z']);
  a.deepEqual(s.map(x=>x.index), [1,2,3]);
  a.deepEqual(s.map(x=>x.ambiguous), [false,false,false]);
});

test('seriesSlots: событие «весь день» идёт по календарным датам',()=>{
  const p = {type:'Daily', interval:2, range:none('2026-12-01')};
  const m = {start:'2026-12-01T00:00:00.000Z', end:'2026-12-03T00:00:00.000Z', startTz:'W. Europe Standard Time', allDay:true};
  a.deepEqual(JSON.parse(JSON.stringify(R.seriesSlots(p, m, '2026-12-01', '2026-12-06').map(x=>[x.start,x.end]))),
    [['2026-12-01T00:00:00.000Z','2026-12-03T00:00:00.000Z'],['2026-12-03T00:00:00.000Z','2026-12-05T00:00:00.000Z'],['2026-12-05T00:00:00.000Z','2026-12-07T00:00:00.000Z']]);
});

test('seriesSlots: экземпляр в повторяющемся часе помечается ambiguous, а не выбирается молча',()=>{
  const p = {type:'Daily', interval:1, range:none('2026-10-24')};
  const m = {start:'2026-10-24T00:30:00.000Z', end:'2026-10-24T01:00:00.000Z', startTz:'W. Europe Standard Time', allDay:false};
  const s = JSON.parse(JSON.stringify(R.seriesSlots(p, m, '2026-10-24', '2026-10-26')));
  a.deepEqual(s.map(x=>x.start), ['2026-10-24T00:30:00.000Z','2026-10-25T00:30:00.000Z','2026-10-26T01:30:00.000Z']);
  a.deepEqual(s.map(x=>x.ambiguous), [false,true,false]);
});

test('seriesSlots: битые данные мастера отвергаются',()=>{
  const p = {type:'Daily', interval:1, range:none('2026-12-01')};
  a.equal(code(()=>R.seriesSlots(p, {start:'2026-12-01T00:00:00.000Z', end:'2026-11-01T00:00:00.000Z'}, '2026-12-01','2026-12-02')),'InvalidInstant');
  a.equal(code(()=>R.seriesSlots(p, {start:'x', end:'2026-12-02T00:00:00.000Z'}, '2026-12-01','2026-12-02')),'InvalidInstant');
  a.equal(code(()=>R.seriesSlots(p, null, '2026-12-01','2026-12-02')),'InvalidInstant');
});