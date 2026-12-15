'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedWorkspace}=require(resolve('xpi/shared-workspace.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const day='2026-12-14',next='2026-12-15',after='2026-12-16';
const stamp=(d,h='00')=>`${d}T${h}:00:00.000Z`;
const option={key:'same',label:'Группа'};
const pages=k=>[[k,'page',0],[k,'page',1]];
const proof=(k,read=true)=>[[k,'identity'],[k,'folder',read]];
const view=(k,d=day)=>[...proof(k),[k,'calendarView','Cal'+k,stamp(d),stamp(d===day?next:after)]];
const full=(k,d)=>[...view(k,d),...proof(k)];
function fixture(){
 const w=createSharedWorkspace(),calls=[],bindings=[],sent=[];
 const send=(...args)=>sent.push(args);
 w.setPeriod(day,day);
 function box(k){
  const readerSmtp=k.toLowerCase()+'@dept.invalid',gen=7,scope={readerSmtp,gen};
  const ownerSmtp='owner@dept.invalid',FolderId='Cal'+k;
  const handles={same:{...scope,ownerSmtp,FolderId},other:{...scope,ownerSmtp,FolderId:'Other'+k}};
  const state={scope,handles,read:true,hour:'09',rights:[],pages:[]};
  function hook(name){
   if(state.at===name){state.at=null;state.nested=state.run();}
  }
  const driver={send,binding(){bindings.push([k,'catalog']);hook('catalog');return state.scope;},
   page(handle,offset){
    calls.push([k,'page',offset]);
    const row=offset?{key:'other',label:'Другая',ownerSmtp,FolderId:'Other'+k}:{...option,ownerSmtp,FolderId};
    const reply={...handle,offset,complete:offset===1,rows:[row]};
    state.pages[offset]=reply;hook('page');return reply;
   }};
  function result(b,operation,...args){
   calls.push([b.FolderId===FolderId?k:b.FolderId,operation,...args]);hook(operation);
   return {...scope,operation,status:'Success'};
  }
  const source=createSharedSource({send,sendOnBehalf:send,
   binding(key){bindings.push([k,key]);hook('source');return handles[key];},
   identity(b){return {...result(b,'identity'),rows:[{ownerSmtp:b.ownerSmtp,FolderId:b.FolderId}]};},
   folder(b){
    const pair=['Read',state.read];state.rights.push(pair);
    return {...result(b,'folder',pair[1]),rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}]};
   },
   calendarView(b,folderId,from,to){
    const start=stamp(from.slice(0,10),state.hour),end=start.replace(':00:00.',':30:00.');
    const reply={...result(b,'calendarView',folderId,from,to),page:{folderId,from,to,totalItemsInView:1,
     includesLastItemInRange:true,items:[{folderId,start,end,busy:'Busy',cancelled:false}]}};
    if(!state.gate)return reply;
    const gate=state.gate;state.gate=null;gate.entered.resolve(true);return gate.release.promise.then(()=>reply);
   }});
  state.open=()=>w.open(source,readerSmtp,gen,driver);
  state.review=async()=>a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   send,sendOnBehalf:send,binding:()=>source.binding('same'),now:()=>15,
   evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false})
  }),'review-required');
  return state;
 }
 function check(trace,hour,d=day,closed=false){
  const s=w.snapshot();
  a.deepEqual(s.choices,closed?[]:[option,{key:'other',label:'Другая'}]);
  a.equal(s.status,hour?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  a.equal(s.list,hour?`${stamp(d,hour)} — ${d}T${hour}:30:00.000Z`:'');
  a.deepEqual(calls,trace);a.deepEqual(sent,[]);return s.choices[0];
 }
 async function stale(...choices){
  const before=bindings.length,trace=calls.slice();
  for(const choice of choices)await w.select(choice);
  a.deepEqual(calls,trace);a.equal(bindings.length,before);
 }
 const A=box('A'),B=box('B');
 async function pause(choice){
  const entered=Promise.withResolvers(),release=Promise.withResolvers();A.gate={entered,release};
  const job=w.select(choice);a.equal(await Promise.race([entered.promise,job]),true);
  return async fail=>{if(fail)release.reject(Error('late'));else release.resolve();await job;};
 }
 return {w,A,B,check,stale,pause};
}
const initial=pages('A'),waiting=[...initial,...view('A')],published=[...initial,...full('A')];
test('review-required не даёт Read до страницы или при повторном доказательстве',async()=>{
 const {w,A,check,pause}=fixture();await A.open();await A.review();const ticket=check(initial);
 A.read=false;await w.select(ticket);const denied=[...initial,...proof('A',false)];check(denied);
 A.read=true;const finish=await pause(ticket);check([...denied,...view('A')]);
 await A.review();A.read=false;await finish();check([...denied,...view('A'),...proof('A',false)]);
});
for(const at of ['catalog','page','source','identity','folder','calendarView'])
 test(`повторный open из ${at}: старый обход останавливается на границе вызова`,async()=>{
  const {w,A,B,check}=fixture();const load=['catalog','page','source'].includes(at);
  if(!load)await A.open();
  const old=load?null:check(initial);A.at=at;A.run=B.open;
  await (load?A.open():w.select(old));await A.nested;
  const prefix={catalog:[],page:initial.slice(0,1),source:initial,identity:waiting.slice(0,3),folder:waiting.slice(0,4),calendarView:waiting};
  const trace=[...prefix[at],...pages('B')];const fresh=check(trace);
  await w.select(fresh);check([...trace,...full('B')],'09');
 });
test('вложенный выбор из binding источника имеет приоритет над внешним',async()=>{
 const {w,A,check}=fixture();await A.open();const ticket=check(initial);
 A.at='source';A.run=()=>w.select(ticket);await w.select(ticket);await A.nested;check(published,'09');
});
for(const at of ['page','source'])for(const action of ['reset','period'])
 test(`${action} из ${at} при ${at==='page'?'загрузке':'выборе'} отменяет старый запрос`,async()=>{
  const {w,A,check,stale}=fixture();
  if(at==='source')await A.open();
  const ticket=at==='source'?check(initial):null;
  A.at=at;A.run=action==='reset'?w.reset:()=>w.setPeriod(next,next);
  await (ticket?w.select(ticket):A.open());
  const trace=ticket?initial:initial.slice(0,1);
  const fresh=check(trace,undefined,day,!ticket||action==='reset');
  if(ticket)await stale(ticket);
  if(fresh){await w.select(fresh);check([...trace,...full('A',next)],'09',next);}
 });
for(const period of [true,false])for(const fail of [true,false])
 test(`${period?'смена периода':'A→B→A'}: старый билет и поздний ${fail?'reject':'resolve'}`,async()=>{
  const {w,A,B,check,pause,stale}=fixture();await A.open();await A.review();const old=check(initial);
  const finish=await pause(old);check(waiting);const trace=waiting.slice(),tickets=[old];
  if(period)w.setPeriod(next,next);
  else{
   await B.open();trace.push(...pages('B'));const b=check(trace);tickets.push(b);
   await B.review();B.read=false;await w.select(b);trace.push(...proof('B',false));check(trace);
   await A.open();trace.push(...initial);
  }
  const current=check(trace);a.notEqual(old,current);await stale(...tickets,{...current});
  const d=period?next:day;A.hour='14';await w.select(current);trace.push(...full('A',d));check(trace,'14',d);
  await finish(fail);await stale(...tickets);check(trace,'14',d);
 });
for(const phase of ['ожидание','показ'])for(const kind of ['scope','handle','row','Read'])
 test(`${phase}: подмена ${kind}, восстановление не возвращает интервалы`,async()=>{
  const {w,A,check,pause}=fixture();await A.open();const ticket=check(initial);
  let finish;
  if(phase==='ожидание')finish=await pause(ticket);else await w.select(ticket);
  const trace=finish?waiting:published;check(trace,finish?undefined:'09');await A.review();
  const [obj,key]={scope:[A,'scope'],handle:[A.handles,'same'],row:[A.pages[0].rows,0],Read:[A.rights.at(-1),1]}[kind];
  const old=obj[key];obj[key]=kind==='Read'?false:{...old};
  if(finish)await finish();
  const closed=kind!=='Read';check(trace,undefined,day,closed);obj[key]=old;
  if(closed)await w.select(ticket);
  check(trace,undefined,day,closed);
 });
