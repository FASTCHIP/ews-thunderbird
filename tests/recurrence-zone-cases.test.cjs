'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx = vm.createContext({});
const source = 'xpi/recurrence.js';
vm.runInContext(fs.readFileSync(source, 'utf8'), ctx, {filename:source});
const R = ctx.Recurrence;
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
