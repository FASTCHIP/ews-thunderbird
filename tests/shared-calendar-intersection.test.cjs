'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope=Object.create(null);
for(const name of ['range','calendar-intersection'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
assert.deepEqual(Reflect.ownKeys(scope),['SharedRange','SharedCalendarIntersection']);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarIntersection),['compare','suggest']);
const {compare}=scope.SharedCalendarIntersection;
const first='2024-02-28',last='2024-02-29';
const start=first+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const a=first+'T01:00:00.000Z',b=first+'T23:59:59.999Z';
const midnight=last+'T00:00:00.000Z',c=last+'T00:00:00.001Z',d=last+'T12:00:00.000Z';
function snap(key,intervals=[]){return {key,start,end,complete:true,intervals};}
function run(left,right){return compare(first,last,left,right);}
test('границы окна, полночь, вложение и 1 мс: только новые пары в обоих направлениях',()=>{
 const left=snap('A+/=',[[start,a],[b,c],[d,end]]),right=snap('a+/=',[[start,midnight],[c,end]]);
 const before=structuredClone([left,right]);
 for(const row of [left,right]){
  row.intervals.forEach(Object.freeze);
  Object.freeze(row.intervals);
  Object.freeze(row);
 }
 for(const result of [run(left,right),run(right,left)]){
  assert.deepEqual(structuredClone(result),[[start,a],[b,midnight],[d,end]]);
  assert.deepEqual(Reflect.ownKeys(result),['0','1','2','length']);
  for(const pair of result){
   assert.deepEqual(Reflect.ownKeys(pair),['0','1','length']);
   assert.ok(!left.intervals.includes(pair)&&!right.intervals.includes(pair));
  }
  result[0][0]='changed';
 }
 assert.deepEqual([left,right],before);
 assert.deepEqual(structuredClone(run(left,snap('B',[[a,d]]))),[[b,c]]);
});
test('касание и пустой сосед: нет пересечений, доступность неизвестна',()=>{
 for(const rows of [[],[[a,b]],[[a,midnight],[d,end]]])
  assert.deepEqual(structuredClone(run(snap('L',[[start,a],[midnight,c]]),snap('R',rows))),[]);
});
test('только разные ключи, точное окно и полные снимки',()=>{
 const left=snap('L'),right=snap('R');
 for(const key of ['L','','a b','a\u200b','a\0',42,null])assert.equal(run(left,snap(key)),null);
 for(const bad of [null,[],{...right,start:a},{...right,end:d},{...right,complete:false},
  {...right,complete:1},{...right,label:'private'},{...right,[Symbol()]:1},Object.create(right)]){
  assert.equal(run(left,bad),null);
  assert.equal(run(bad,left),null);
 }
 assert.equal(run({...left,end:d},{...right,end:d}),null);
 assert.equal(compare(first,first,left,right),null);
 assert.equal(compare(first,'2024-02-30',left,right),null);
 assert.equal(compare(first,last,left,right,0),null);
});
test('нарушение даже после найденной пары или рядом с пустым союзом отменяет весь результат',()=>{
 const prefix=[start,a];
 for(const rows of [null,{},Array(1),[[start,end,1]],[[a]],[[a,a]],[[b,a]],
  [['2024-02-27T23:59:59.999Z',a]],[[d,'2024-03-01T00:00:00.001Z']],
  [[a,'2024-02-30T00:00:00.000Z']],[[a,last+'T00:00:00Z']],[[a,new Date(midnight)]],
  [[b,c],prefix],[prefix,[a,b]],[prefix,[start,b]],[prefix,[b,c],[d,d]],
  [prefix,Object.assign([b,c],{id:'private'})],Object.assign([prefix],{id:'private'})]){
  const bad=snap('R',rows);
  for(const peer of [snap('L'),snap('L',[prefix])]){
   assert.equal(run(peer,bad),null);
   assert.equal(run(bad,peer),null);
  }
 }
});
test('не читает геттеры, исключения не выходят наружу',()=>{
 let reads=0;
 const getter={get(){reads++;return a;}};
 for(const bad of [Object.defineProperty(snap('R'),'key',getter),
  snap('R',[Object.defineProperty([start,a],1,getter)]),
  new Proxy(snap('R'),{ownKeys(){throw Error('private');}})])
  assert.equal(run(snap('L'),bad),null);
 assert.equal(reads,0);
});

test('Поиск времени: объединение занятости, а не дополнение пересечения',()=>{
 const when=hm=>first+'T'+hm+':00.000Z';
 const x=snap('a',[[when('09:00'),when('11:00')],[when('13:00'),midnight]]);
 const y=snap('b',[[when('11:00'),when('12:15')],[midnight,end]]);
 const find=scope.SharedCalendarIntersection.suggest;
 assert.deepEqual(structuredClone(find(first,last,x,y,30)),[[when('12:15'),when('12:45')]]);
 assert.deepEqual(structuredClone(find(first,last,y,x,60)),[]);
 assert.deepEqual(structuredClone(find(first,last,x,snap('b',[[start,when('12:15').replace('.000','.001')]]),30))[0],[when('12:30'),when('13:00')]);
 for(const row of [{...y,complete:false},{...y,key:'a'},snap('b',[[end,start]]),{...y,end:midnight}])assert.equal(find(first,last,x,row,30),null);
 for(const length of [0,31,Infinity,'30',null])assert.equal(find(first,last,x,y,length),null);
 const free=find(first,last,snap('a'),snap('b'),60);assert.equal(free.length,2);assert.equal(free[1][0],last+'T09:00:00.000Z');
});
