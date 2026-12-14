'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const source=readFileSync('xpi/planner-ui.js','utf8');
const day='2030-07-15',key='mailbox',email='owner@example.invalid';
const local=time=>`${day}T${time}`;
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const period=(start,end)=>({start,end,days:[1,2,3,4,5],timeZone:'Europe/Berlin'});
const workday=period('09:00','18:00');

function setup({start='10:00',end='10:30',working=workday,hold}={}){
 let active;
 class Element{
  constructor(tag){Object.assign(this,{tag,value:'',children:[],dataset:{},listeners:{},textContent:'',isConnected:true,classList:{toggle(){}}});}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;this.textContent='';}
  querySelectorAll(selector){
   const walk=n=>[n,...n.children.flatMap(walk)];
   return this.children.flatMap(walk).filter(n=>selector==='[data-slot]'?'slot' in n.dataset:n.tag==='button'&&'index' in n.dataset);
  }
  setAttribute(name,value){this[name]=value;}
  addEventListener(name,fn){this.listeners[name]=fn;}
  click(){return (this.onclick||this.listeners.click)();}
  focus(){active=this;}
  scrollIntoView(){}
 }
 const els=new Map(),$=id=>{
  if(!els.has(id))els.set(id,new Element('div'));
  return els.get(id);
 };
 const body=new Element('body');active=body;
 const document={body,get activeElement(){return active;},createElement:tag=>new Element(tag)};
 const values={owner:key,planDate:day,planFrom:'09:00',planUntil:'20:00',planDuration:'30',start:local(start),end:local(end)};
 for(const [id,value] of Object.entries(values))$(id).value=value;
 $('owner').selectedOptions=[{textContent:email}];$('includeOptional').checked=true;
 const iso=time=>new Date(local(time)).toISOString();
 const p={start:iso('09:00'),end:iso('20:00'),duration:(Date.parse(iso(end))-Date.parse(iso(start)))/60000,
  required:[],optional:[],resources:[],rooms:[],includeOptional:true};
 $('planDuration').value=String(p.duration);
 const count=44,v={index:(Date.parse(iso(start))-Date.parse(p.start))/900000,start:iso(start),end:iso(end),optionalConflicts:[]};
 const calls=[],writes=[];
 const api=new Proxy({async availability(...args){
  calls.push(structuredClone(args));
  const withHours=args[2]===true,row={email,role:'Organizer',slots:'0'.repeat(count)};
  if(withHours){await hold;row.working=working;}
  return {start:p.start,count,rows:[row],choices:withHours?[]:[v]};
 }},{get(target,name){return target[name]??(()=>{writes.push(name);throw Error(`Неожиданный вызов API: ${name}`);});}});
 const ctx=vm.createContext({$,document,api,formatLocal,addresses:()=>[],tell(){},work(fn,report){report?.('');return fn();}});
 vm.runInContext(source,ctx,{filename:'xpi/planner-ui.js'});
 const ui=ctx.PlannerUI;ui.bind();
 return {$,ui,rows:()=>$('planHoursRows').children.map(n=>n.textContent),
  async choose(){await $('planCheck').click();await $('planChoices').children[0].click();assert.ok(ui.guard());},
  async hours(){
   const before=calls.length;
   await $('planHours').click();
   assert.deepEqual(calls.slice(before),[[key,p,true]]);
   assert.deepEqual(writes,[]);
  }};
}

const weekdays='Пн, Вт, Ср, Чт, Пт',localLabel='(местное время участника)';
const regular=`${email} — ${weekdays} 09:00–18:00 ${localLabel}`;
test('Выбранный слот 10:00–10:30 — в рабочих часах',async()=>{
 const h=setup();await h.choose();const guard=h.ui.guard();await h.hours();
 assert.deepEqual(h.rows(),[`${regular} — в рабочих часах`]);
 assert.deepEqual(h.ui.guard(),guard);
});

test('Вне рабочих часов: вечер, перерыв и выход за конец периода',async()=>{
 const parts=[period('09:00','13:00'),period('14:00','18:00')];
 for(const [start,end,working,hours] of [
  ['19:00','19:30',workday,'09:00–18:00'],
  ['13:30','14:00',parts,'09:00–13:00, 14:00–18:00'],
  ['17:45','18:15',workday,'09:00–18:00'],
 ]){
  const h=setup({start,end,working});await h.choose();await h.hours();
  const intervals=hours.split(', ').map(range=>`${weekdays} ${range}`).join('; ');
  assert.deepEqual(h.rows(),[`${email} — ${intervals} ${localLabel} — вне рабочих часов`],`${start}–${end}`);
 }
});

test('working:null — нет данных о рабочих часах даже с выбором',async()=>{
 const h=setup({working:null});await h.choose();await h.hours();
 assert.deepEqual(h.rows(),[`${email} — нет данных о рабочих часах`]);
});

test('Без выбранного слота строка прежняя, даже если время есть в полях',async()=>{
 const h=setup();await h.$('planCheck').click();await h.hours();
 assert.equal(h.ui.guard(),null);
 assert.deepEqual(h.rows(),[regular]);
});

test('Рабочие часы не снимают stale и не меняют manual',async()=>{
 const h=setup();await h.choose();h.ui.invalidate();await h.hours();
 assert.equal(h.ui.stale(),true);assert.equal(h.ui.manual(),false);
 assert.equal(h.$('planTimeGate').hidden,false);assert.equal(h.ui.guard(),null);
 assert.deepEqual(h.rows(),[regular]);
 await h.$('planManualTime').click();await h.hours();
 assert.equal(h.ui.stale(),false);assert.equal(h.ui.manual(),true);
 assert.equal(h.ui.guard(),null);
});

test('Запоздалый ответ не публикуется после смены ящика или встречи',async()=>{
 for(const change of [h=>{h.$('owner').value='other-mailbox';},h=>h.ui.setEdit({})]){
  let release;const hold=new Promise(resolve=>{release=resolve;});
  const h=setup({hold});await h.choose();const pending=h.hours();
  let message;
  try{change(h);message=h.$('planMessage').textContent;}finally{release();await pending;}
  assert.deepEqual(h.rows(),[]);
  assert.equal(h.$('planMessage').textContent,message);
 }
});
