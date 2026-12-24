'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = {};
vm.runInNewContext(fs.readFileSync('xpi/recurrence.js','utf8'), ctx);
const R = ctx.Recurrence;
const daily = {type:'Daily', interval:2, range:{kind:'none', start:'2026-12-30'}};
const monthly = {type:'AbsoluteMonthly', interval:1, dayOfMonth:31, range:{kind:'none', start:'2027-01-01'}};

function verify(p, dates, limit) {
  const before = structuredClone(p);
  const rows = R.nextDates(p, limit);
  a.deepEqual(p, before);
  a.deepEqual(structuredClone(rows), dates.map((date,i) => ({date, index:i+1})));
  const end = dates.at(-1) || p.range.end || '9999-12-31';
  a.deepEqual(rows, R.expand(p, p.range.start, end));
}

test('Daily: по умолчанию три даты, переход года и границы лимита',()=>{
  verify(daily, ['2026-12-30','2027-01-01','2027-01-03']);
  verify(daily, ['2026-12-30'], 1);
  a.deepEqual(R.nextDates(daily,10), R.expand(daily,'2026-12-30','2027-01-17'));
  verify({...daily, range:{kind:'none', start:'9999-12-31'}}, ['9999-12-31']);
});

test('Weekly: неполная первая неделя, шаг от воскресенья и включительный конец',()=>{
  const p = {type:'Weekly', interval:2, days:['Friday','Sunday'], firstDay:'Sunday',
    range:{kind:'date', start:'2026-12-30', end:'2027-01-10'}};
  verify(p, ['2027-01-01','2027-01-10']);
  verify({...p, range:{...p.range, end:'2026-12-31'}}, []);
});

test('AbsoluteMonthly: пропуски не расходуют count, недостижимая дата даёт пустой прогноз',()=>{
  verify({...monthly, range:{kind:'count', start:'2027-01-01', count:2}}, ['2027-01-31','2027-03-31']);
  verify({...monthly, interval:12, range:{kind:'none', start:'2027-02-01'}}, []);
  verify({...monthly, range:{kind:'none', start:'9999-11-01'}}, ['9999-12-31']);
});

test('Новое: ежегодно без Interval и относительный месяц',()=>{
  verify({...monthly,type:'AbsoluteYearly',month:'January'},['2027-01-31','2028-01-31','2029-01-31'],3);
  verify({...daily,type:'RelativeMonthly',days:['Monday'],index:'First'},['2027-02-01','2027-04-05','2027-06-07'],3);
});

test('Отказ: неверный лимит, исходный диапазон, правило или дни недели',()=>{
  for(const n of [0,-1,11,1.5,'3',null,NaN,Infinity])
    a.throws(()=>R.nextDates(daily,n), {code:'InvalidLimit'});
  for(const p of [null, {...daily, interval:0}, {...daily, range:{...daily.range, kind:'count', count:1000}},
    {...monthly, type:'AbsoluteYearly', month:'January',interval:2},
    {...daily, type:'RelativeMonthly', days:['Monday'], index:'Fifth'},
    {...daily, type:'RelativeYearly', days:['Monday'], index:'First', month:'May'},
    {...daily, type:'Weekly', firstDay:'Monday', days:Array(1)}])
    a.throws(()=>R.nextDates(p), {code:'InvalidPattern'});
  a.throws(()=>R.nextDates({...daily, range:{kind:'none', start:'2027-02-29'}}), {code:'InvalidRange'});
});
