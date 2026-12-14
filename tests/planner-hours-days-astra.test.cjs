'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
process.env.TZ='UTC';
const source=readFileSync('xpi/planner-ui.js','utf8');
const email='owner@example.invalid',guest='guest@example.invalid';
const period=(days,start='09:00',end='12:00',timeZone='UTC')=>({days,start,end,timeZone});
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
function setup(day='2030-07-15',from='09:00',until='12:00'){
 const elements=new Map(),calls=[];
 function element(){return {value:'',children:[],dataset:{},classList:{toggle(){}},focus(){},scrollIntoView(){},
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(type,fn){this['on'+type]=fn;},setAttribute(){},querySelectorAll(){return [];}};}
 const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
 for(const [id,value] of Object.entries({owner:'key',planDate:day,planFrom:from,planUntil:until,planDuration:'30',required:guest}))$(id).value=value;
 $('owner').selectedOptions=[{textContent:email}];
 let rows;
 const writes=[];
 const api=new Proxy({async availability(...args){
  calls.push(args);
  if(args[2]===true)return {rows};
  const {start}=args[1];
  return {start,count:12,rows:[{email,role:'Organizer',slots:'0'.repeat(12)},{email:guest,role:'Required',slots:'0'.repeat(12)}],
   choices:[{index:0,start,end:new Date(Date.parse(start)+30*60000).toISOString(),optionalConflicts:[]}]};
 }},{get(target,name){return target[name]??(()=>{writes.push(name);throw Error(`Неожиданный вызов: ${name}`);});}});
 const ctx=vm.createContext({$,api,formatLocal,document:{createElement:element,body:element()},addresses:v=>v?[v]:[],work:fn=>fn(),tell(){}});
 vm.runInContext(source,ctx,{filename:'xpi/planner-ui.js'});
 const ui=ctx.PlannerUI;ui.bind();
 return {$,ui,calls,async hours(data){
  rows=data;const before=calls.length;await $('planHours').onclick();
  assert.deepEqual(writes,[]);assert.equal(calls.length,before+1);
  assert.equal(calls.at(-1)[2],true);
  return $('planHoursRows').children.map(n=>n.textContent);
 }};
}
test('У каждого периода свои дни, у участника — местное время; null сохраняет адрес',async()=>{
 const h=setup();
 assert.deepEqual(await h.hours([{working:[period([1,3]),period([0],'14:00','17:00')]},null]),[
  `${email} — Пн, Ср 09:00–12:00; Вс 14:00–17:00 (местное время участника)`,`${guest} — нет данных о рабочих часах`]);
 assert.deepEqual(await h.hours([]),[]);
 assert.equal(h.$('planMessage').textContent,'Нет данных о рабочих часах.');
});
test('Нет графика или дни недостоверны — нет данных',async()=>{
 const h=setup();
 const invalid=[[],null,'1',[1,7],[-1],[1,1],['1'],[2.5]].map(days=>period(days));
 for(const working of [null,[],[null],{start:'09:00',end:'12:00'},period([1],'09:73'),period([1],'09:00','24:01'),...invalid]){
  assert.deepEqual(await h.hours([{working}]),[`${email} — нет данных о рабочих часах`]);
 }
});
const unknown=' — не удалось сопоставить выбранное время с графиком';
test('Проверка выбранного слота учитывает день участника и сохраняет выбор',async()=>{
 const h=setup();await h.$('planCheck').onclick();assert.equal(h.calls[0].length,2);
 await h.$('planChoices').children[0].onclick();
 const guard=h.ui.guard();assert.ok(guard);
 const day=new Date(guard.spec.start).getUTCDay();
 const full=days=>period(days,'00:00','24:00');
 const lines=await h.hours([{working:full([day])},{working:full([(day+1)%7])}]);
 assert.match(lines[0],/ — в рабочих часах$/);assert.match(lines[1],/ — вне рабочих часов$/);
 assert.deepEqual(await h.hours([{working:full([])}]),[`${email} — нет данных о рабочих часах`]);
 for(const timeZone of ['{"Bias":"0"}','Tokyo Standard Time',null,{Bias:0}]){
  assert.deepEqual(await h.hours([{working:{...full([day]),timeZone}}]),[`${email} — Пн 00:00–24:00 (местное время участника)${unknown}`]);
 }
 assert.deepEqual(h.ui.guard(),guard);
});
test('Местное воскресенье и понедельник при одном выборе, исключающий конец в полночь',async()=>{
 const h=setup('2030-07-15','09:30','12:30');await h.$('planCheck').onclick();await h.$('planChoices').children[0].onclick();
 const guard=h.ui.guard();assert.ok(guard);
 assert.deepEqual(await h.hours([{working:period([0],'23:30','24:00','Pacific/Honolulu')},{working:period([1],'18:30','19:00','Asia/Tokyo')}]),[
  `${email} — Вс 23:30–24:00 (местное время участника) — в рабочих часах`,`${guest} — Пн 18:30–19:00 (местное время участника) — в рабочих часах`]);
 assert.deepEqual(await h.hours([{working:period([0],'23:30','23:59','Pacific/Honolulu')},null]),[
  `${email} — Вс 23:30–23:59 (местное время участника) — вне рабочих часов`,`${guest} — нет данных о рабочих часах`]);
 assert.deepEqual(h.ui.guard(),guard);
});
test('При переводе часов сравнение не выдаёт ложного совпадения',async()=>{
 const h=setup('2030-03-31','00:45','03:45');await h.$('planCheck').onclick();await h.$('planChoices').children[0].onclick();
 assert.ok(h.ui.guard());
 assert.deepEqual(await h.hours([{working:period([0],'01:00','04:00','Europe/Berlin')}]),[
  `${email} — Вс 01:00–04:00 (местное время участника)${unknown}`]);
});
