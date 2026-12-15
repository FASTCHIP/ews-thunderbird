'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const readerSmtp='reader@dept.invalid',gen=7,day='2026-12-14';
const from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const slot=h=>({start:`${day}T${h}:00:00.000Z`,end:`${day}T${h}:30:00.000Z`});
const proof=k=>[[k,'identity'],[k,'folder']];
const view=k=>[...proof(k),[k,'calendarView','Cal'+k,from,to]];
const full=k=>[...view(k),...proof(k)];
function fixture(){
 const calls=[],bindings=[],writes=[],rights=[],boxes={},providers={};
 for(const k of ['A','B']){
  const target={ownerSmtp:k.toLowerCase()+'@dept.invalid',FolderId:'Cal'+k};
  const handle={readerSmtp,gen};
  boxes[k]={...handle,...target};
  const reply={...handle,complete:true,rows:[{key:k,label:'Группа '+k,...target}]};
  providers[k]={reply,binding(){bindings.push(k);this.hook?.();return handle;},
   list(h){calls.push([k,'list',h===handle]);return reply;}};
 }
 const state={read:true,hour:'09'};
 function result(b,operation,...args){
  calls.push([Object.keys(boxes).find(k=>boxes[k]===b),operation,...args]);
  return {readerSmtp,gen,operation,status:'Success'};
 }
 const source=createSharedSource({
  binding:k=>boxes[k],
  identity(b){return {...result(b,'identity'),rows:[{ownerSmtp:b.ownerSmtp,FolderId:b.FolderId}]};},
  folder(b){
   const pair=['Read',state.read];rights.push(pair);
   return {...result(b,'folder'),rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}]};
  },
  calendarView(b,folderId,from,to){
   const reply={...result(b,'calendarView',folderId,from,to),page:{folderId,from,to,totalItemsInView:1,
    includesLastItemInRange:true,items:[{folderId,...slot(state.hour),busy:'Busy',cancelled:false}]}};
   if(!state.gate)return reply;
   const gate=state.gate;state.gate=null;gate.entered.resolve(true);
   return gate.release.promise.then(()=>reply);
  }
 });
 const field=()=>({value:day,addEventListener(type,fn){a.equal(this[type],undefined);this[type]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},appendChild(o){this.options.push(o);}};
 const list={set textContent(v){writes.push(v);this.text=v;}},status={},show=field();
 const loader=bindSharedCatalogLoad({key,show,list,status,first:field(),last:field(),clear:field()});
 function check(trace,option='',selected='',h){
  a.deepEqual(calls,trace);
  a.deepEqual(key.options,option?[{value:option,textContent:'Группа '+option}]:[]);
  a.equal(key.value,selected);a.equal(key.selectedIndex,selected?0:-1);
  const text=h?slot(h).start+' — '+slot(h).end:'';
  a.equal(list.text,text);a.equal(status.textContent,h?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  for(const value of writes)if(value)a.equal(value,text);
  writes.length=0;
 }
 function select(k){key.value=k;key.selectedIndex=0;key.change();return show.click();}
 async function delay(){
  const entered=Promise.withResolvers(),release=Promise.withResolvers();state.gate={entered,release};
  const pending=select('A');a.equal(await Promise.race([entered.promise,pending]),true);
  check(waiting,'A','A');
  return async fail=>{if(fail)release.reject(Error('late'));else release.resolve();await pending;};
 }
 async function review(k){
  const {ownerSmtp,FolderId}=boxes[k];
  a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   binding:()=>source.binding(k),now:()=>15,
   evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 return {loader,load:k=>loader.load(source,readerSmtp,gen,providers[k]),select,delay,review,check,
  state,rights,bindings,writes,A:providers.A};
}
const list=k=>[k,'list',true],initial=[list('A')],waiting=[...initial,...view('A')];
for(const back of [false,true])for(const fail of [false,true])
 test(`load ${back?'A→B→A':'A→B'}: поздний ${fail?'reject':'resolve'} calendarView`,async()=>{
  const f=fixture();await f.load('A');const finish=await f.delay();
  const next=f.load('B');f.check([...waiting,list('B')]);await next;
  f.state.hour='12';await f.select('B');const trace=[...waiting,list('B'),...full('B')];
  f.check(trace,'B','B','12');
  if(back){
   await f.load('A');trace.push(list('A'));f.check(trace,'A');
   f.state.hour='15';await f.select('A');trace.push(...full('A'));f.check(trace,'A','A','15');
  }
  const k=back?'A':'B',h=back?'15':'12';
  const before=f.bindings.slice();await finish(fail);
  a.deepEqual(f.bindings,before);a.deepEqual(f.writes,[]);f.check(trace,k,k,h);
  f.rights[0][1]=false;f.loader.render();f.check(trace,k,k,h);
  await f.review(k);f.rights.at(-1)[1]=false;f.loader.render();f.check(trace,k);
  f.rights.at(-1)[1]=true;f.loader.render();f.check(trace,k);
 });
test('review-required не заменяет Read при выборе A→B→A',async()=>{
 const f=fixture(),trace=[];
 for(const k of ['A','B','A']){
  await f.load(k);trace.push(list(k));await f.review(k);f.check(trace,k);
  f.state.read=k==='B';await f.select(k);trace.push(...(k==='B'?full(k):proof(k)));
  f.check(trace,k,k,k==='B'?'09':undefined);
 }
});
test('Подмена списка при возврате calendarView отзывает загрузку без render',async()=>{
 const f=fixture();await f.load('A');const finish=await f.delay();
 const row=f.A.reply.rows[0];f.A.reply.rows[0]={...row};
 await finish(false);f.check(waiting);const before=f.bindings.slice();
 f.A.reply.rows[0]=row;f.loader.render();f.check(waiting);a.deepEqual(f.bindings,before);
});
for(const phase of ['выбор','показ','ожидание'])test(`Подмена списка: ${phase}, восстановление не оживляет провайдера`,async()=>{
 const f=fixture();await f.load('A');await f.review('A');
 const trace=[...initial];let finish;
 if(phase==='показ'){await f.select('A');trace.push(...full('A'));f.check(trace,'A','A','09');}
 if(phase==='ожидание'){finish=await f.delay();trace.push(...view('A'));}
 const rows=f.A.reply.rows;f.A.reply.rows=rows.slice();
 if(phase==='выбор')await f.select('A');else f.loader.render();
 f.check(trace);const before=f.bindings.slice();f.A.reply.rows=rows;
 if(finish)await finish(false);
 f.loader.render();f.check(trace);a.deepEqual(f.bindings,before);
});
for(const phase of ['load','выбор','render','ответ'])test(`reset внутри binding: ${phase}`,async()=>{
 const f=fixture();let finish,trace=[];
 if(phase!=='load'){await f.load('A');trace=initial;}
 if(phase==='ответ'||phase==='render'){finish=await f.delay();trace=waiting;}
 f.bindings.length=0;f.A.hook=f.loader.reset;
 if(phase==='load')await f.load('A');
 if(phase==='выбор')await f.select('A');
 if(phase==='render'){f.loader.render();f.check(trace);await finish(true);}
 if(phase==='ответ')await finish(false);
 f.loader.render();f.check(trace);a.deepEqual(f.bindings,['A']);
});
