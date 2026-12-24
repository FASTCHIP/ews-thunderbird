'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const legacy=require(require('node:path').resolve('xpi/shared-period.js'));
const sandbox={};
vm.runInNewContext(readFileSync('xpi/shared-range.js','utf8'),sandbox);
const {periodBounds,adjacentPeriod}=sandbox.SharedRange;
const local=value=>value===null?null:[...value];

test('в отдельной VM доступны только функции расчёта периода',()=>{
 assert.deepEqual(Object.keys(sandbox),['SharedRange']);
 assert.deepEqual(Object.keys(sandbox.SharedRange).sort(),['adjacentPeriod','periodBounds']);
});

test('совпадение с shared-period для окон от 1 до 31 дня в обе стороны',()=>{
 for(const first of ['0001-01-01','0099-12-20','1900-02-15','2000-02-15','2026-12-31','9999-11-30']){
  for(let i=0;i<31;i++){
   const last=new Date(Date.parse(first+'T00:00:00Z')+i*86400000).toISOString().slice(0,10);
   assert.deepEqual(local(periodBounds(first,last)),legacy.periodBounds(first,last));
   for(const direction of [-1,1]){
    assert.deepEqual(local(adjacentPeriod(first,last,direction)),legacy.adjacentPeriod(first,last,direction));
   }
  }
 }
});

test('конец UTC исключён, даты соседнего окна включены',()=>{
 assert.deepEqual(local(periodBounds('2000-02-28','2000-02-29')),['2000-02-28T00:00:00.000Z','2000-03-01T00:00:00.000Z']);
 assert.deepEqual(local(adjacentPeriod('2000-03-01','2000-03-02',-1)),['2000-02-28','2000-02-29']);
 assert.deepEqual(local(adjacentPeriod('2026-12-29','2026-12-30',1)),['2026-12-31','2027-01-01']);
});

function reject(first,last){
 assert.equal(periodBounds(first,last),null);
 for(const direction of [-1,1])assert.equal(adjacentPeriod(first,last,direction),null);
}
const trap={[Symbol.toPrimitive](){assert.fail('приведение объекта');}};
test('строгие даты без нормализации или приведения типов',()=>{
 const date='2024-03-01';
 for(const bad of [trap,null,undefined,0,true,Symbol(),[date],new String(date),'','2024-3-01',' '+date,date+'\n',date+'T00:00:00Z','2024-02-30','1900-02-29','2024-04-31','2024-13-01','0000-12-31','10000-01-01']){
  reject(bad,bad);
  reject(bad,date);
  reject(date,bad);
 }
 for(const direction of [0,2,-2,true,'1',null,undefined,trap])assert.equal(adjacentPeriod(date,date,direction),null);
});

test('обратный диапазон, 32 дня и переполнение границ года',()=>{
 reject('2024-03-01','2024-02-29');
 reject('2024-01-01','2024-02-01');
 reject('9999-12-30','9999-12-31');
 assert.equal(adjacentPeriod('0001-01-01','0001-01-01',-1),null);
 assert.equal(adjacentPeriod('9999-12-30','9999-12-30',1),null);
 assert.equal(adjacentPeriod('9999-12-29','9999-12-30',1),null);
});
