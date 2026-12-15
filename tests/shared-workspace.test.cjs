'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedWorkspace}=require(resolve('xpi/shared-workspace.js'));
const day='2026-03-01',next='2026-03-02';
const midnight=d=>d+'T00:00:00.000Z';
const stamp=(d,h)=>`${d}T${h}:00:00.000Z`;
function fixture(){
 const w=createSharedWorkspace(),trace=[];
 function box(name){
  const readerSmtp=name+'@local.invalid',gen=0,scope={readerSmtp,gen};
  const rows=[0,1].map(i=>({key:'k'+i,label:'Группа '+i,ownerSmtp:'owner@local.invalid',FolderId:name+i}));
  const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
  const state={scope,allowed:true,hours:['10','11']};
  const driver={binding:()=>state.scope,page(handle,offset){
   trace.push([handle.readerSmtp,'page',offset]);
   const reply={...scope,offset,complete:offset===1,rows:[rows[offset]]};
   return state.page?state.page(reply):reply;
  }};
  function result(operation){return {...scope,operation,status:'Success'};}
  const source=createSharedSource({binding:key=>handles.get(key),
   identity({ownerSmtp,FolderId}){
    trace.push([readerSmtp,'identity',FolderId]);
    return {...result('identity'),rows:[{ownerSmtp,FolderId}]};
   },
   folder({FolderId}){
    trace.push([readerSmtp,'folder',FolderId]);
    return {...result('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.allowed]]}]};
   },
   calendarView(b,folderId,from,to){
    trace.push([readerSmtp,'calendarView',folderId,from,to]);
    const [start,end]=state.hours.map(h=>stamp(from.slice(0,10),h));
    const items=state.empty?[]:[{folderId,start,end,busy:'Busy',cancelled:false}];
    const reply={...result('calendarView'),page:{folderId,from,to,includesLastItemInRange:true,totalItemsInView:items.length,items}};
    return state.view?state.view(reply):reply;
   }});
  state.open=()=>w.open(source,readerSmtp,gen,driver);
  return state;
 }
 w.setPeriod(day,day);
 return {w,A:box('a'),B:box('b'),trace};
}
function pages(n){return [[n+'@local.invalid','page',0],[n+'@local.invalid','page',1]];}
function proof(n){return [[n+'@local.invalid','identity',n+'1'],[n+'@local.invalid','folder',n+'1']];}
function read(n,from=day,to=next){return [...proof(n),[n+'@local.invalid','calendarView',n+'1',midnight(from),midnight(to)]];}
// All confirmed results require a second identity and rights proof before publication.
function published(n){return [...read(n),...proof(n)];}
function choice(w){
 const {choices}=w.snapshot();
 a.deepEqual(choices,[{key:'k0',label:'Группа 0'},{key:'k1',label:'Группа 1'}]);
 return choices[1];
}
function unknown(w){
 const {status,list}=w.snapshot();a.equal(status,'Нет данных');a.equal(list,'');
}
function busy(w,d=day,h='10',end='11'){
 const s=w.snapshot();a.equal(s.status,'Занято (UTC). Остальное неизвестно.');
 a.equal(s.list,stamp(d,h)+' — '+stamp(d,end));
}
function pause(state,method){
 const started=Promise.withResolvers(),gate=Promise.withResolvers();
 state[method]=reply=>{delete state[method];started.resolve();return gate.promise.then(()=>reply);};
 return {started:started.promise,release:gate.resolve};
}
test('A → B → A: одинаковые ключи, старый выбор и поздний CalendarView',async()=>{
 const {w,A,B,trace}=fixture();unknown(w);await A.open();unknown(w);
 const old=choice(w);await w.select(old);busy(w);
 const loading=B.open();unknown(w);a.deepEqual(w.snapshot().choices,[]);await loading;
 await w.select(old);unknown(w);const b=choice(w);await w.select(b);busy(w);
 const late=pause(B,'view'),job=w.select(b);unknown(w);await late.started;
 A.hours=['12','13'];await A.open();await w.select(old);await w.select(b);unknown(w);
 const fresh=choice(w);await w.select({...fresh});unknown(w);await w.select(fresh);busy(w,day,'12','13');
 late.release();await job;busy(w,day,'12','13');
 a.deepEqual(trace,[...pages('a'),...published('a'),...pages('b'),...published('b'),...read('b'),...pages('a'),...published('a')]);
});
test('поздний ответ первого A не заменяет результат второго A с тем же периодом',async()=>{
 const {w,A,B,trace}=fixture();await A.open();const old=choice(w);
 const late=pause(A,'view'),job=w.select(old);await late.started;
 await B.open();await A.open();A.hours=['14','15'];await w.select(choice(w));busy(w,day,'14','15');
 late.release();await job;await w.select(old);busy(w,day,'14','15');
 a.deepEqual(trace,[...pages('a'),...read('a'),...pages('b'),...pages('a'),...published('a')]);
});
test('смена дат сбрасывает синхронно; пустой ответ и отказ Read не означают «свободно»',async()=>{
 const {w,A,trace}=fixture();await A.open();const old=choice(w);await w.select(old);busy(w);
 w.setPeriod(next,next);unknown(w);const late=pause(A,'view'),job=w.select(choice(w));await late.started;
 w.setPeriod(day,day);await w.select(old);unknown(w);late.release();await job;unknown(w);
 const current=choice(w);await w.select(current);busy(w);
 A.allowed=false;const denied=w.select(current);unknown(w);await denied;unknown(w);
 A.allowed=true;A.empty=true;await w.select(current);const result=w.snapshot();a.equal(result.status,'За период событий не получено. Доступность неизвестна.');a.equal(result.list,'');
 w.setPeriod(next,day);await w.select(choice(w));unknown(w);
 a.deepEqual(trace,[...pages('a'),...published('a'),...read('a',next,'2026-03-03'),...published('a'),...proof('a'),...published('a')]);
});
test('до выбора проверяется живая привязка без предварительного snapshot',async()=>{
 const {w,A,trace}=fixture();await A.open();const old=choice(w);await w.select(old);busy(w);
 A.scope={...A.scope};await w.select(old);unknown(w);a.deepEqual(w.snapshot().choices,[]);
 a.deepEqual(trace,[...pages('a'),...published('a')]);
});
test('после смены ящика, периода или сброса нет второй страницы старого обхода',async()=>{
 for(const action of ['switch','period','reset']){
  const {w,A,B,trace}=fixture(),late=pause(A,'page'),job=A.open();await late.started;
  if(action==='switch'){await B.open();await A.open();await w.select(choice(w));}
  else if(action==='period')w.setPeriod(next,next);
  else w.reset();
  late.release();await job;
  if(action==='switch')busy(w);else{unknown(w);a.deepEqual(w.snapshot().choices,[]);}
  const newer=action==='switch'?[...pages('b'),...pages('a'),...published('a')]:[];
  a.deepEqual(trace,[pages('a')[0],...newer]);
 }
});
