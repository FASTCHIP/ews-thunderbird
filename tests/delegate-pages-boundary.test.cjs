'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedCatalogPages}=require(resolve('xpi/shared-catalog-pages.js'));
const {bindSharedCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const readerSmtp='reader@dept.invalid',gen=7,day='2026-12-14';
const from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const slot=k=>({start:day+`T${k==='A'?'09':'14'}:00:00.000Z`,end:day+`T${k==='A'?'09':'14'}:30:00.000Z`});
const proof=k=>[['identity',k],['folder',k]];
const full=k=>[...proof(k),['calendarView',k,'Cal'+k,from,to],...proof(k)];
const offsets=[0,2,3],keys=['A','X','Y','B'];
function fixture(){
 const handle={readerSmtp,gen},boxes=new Map(),calls=[],writes=[],rights=[];
 const rows=keys.map(key=>{
  const target={ownerSmtp:key.toLowerCase()+'@dept.invalid',FolderId:'Cal'+key};
  boxes.set(key,{...handle,...target});return {key,label:'Группа '+key,...target};
 });
 const pages=offsets.map((offset,i)=>({...handle,offset,complete:i===2,rows:rows.slice(offset,offsets[i+1])}));
 const state={pages,read:true,bindings:0};
 const driver={binding(){state.hook?.(++state.bindings);return handle;},page(h,offset){
  calls.push(this===driver&&h===handle&&arguments.length===2?offset:'неверный вызов');
  if(offset===2&&state.gate){const gate=state.gate;state.gate=null;return gate.promise;}
  return state.pages[offsets.indexOf(offset)];
 }};
 const provider=createSharedCatalogPages(driver);
 function result(operation,b,...args){
  calls.push([operation,keys.find(k=>boxes.get(k)===b),...args]);
  return {...handle,operation,status:'Success'};
 }
 const source=createSharedSource({binding:k=>boxes.get(k),
  identity(b){return {...result('identity',b),rows:[{ownerSmtp:b.ownerSmtp,FolderId:b.FolderId}]};},
  folder(b){const pair=['Read',state.read];rights.push(pair);
   return {...result('folder',b),rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}]};},
  calendarView(b,folderId,from,to){
   const reply={...result('calendarView',b,folderId,from,to),page:{folderId,from,to,
    totalItemsInView:1,includesLastItemInRange:true,items:[{folderId,...slot(b===boxes.get('A')?'A':'B'),busy:'Busy',cancelled:false}]}};
   const gate=state.view;if(!gate)return reply;
   state.view=null;gate.entered.resolve(true);return gate.release.promise.then(()=>reply);
  }
 });
 const field=()=>({value:day,addEventListener(type,fn){this[type]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},appendChild(o){this.options.push(o);}};
 const list={set textContent(v){writes.push(v);this.text=v;}},show=field(),status={};
 const loader=bindSharedCatalogLoad({key,show,list,status,first:field(),last:field(),clear:field()});
 const load=()=>loader.load(source,readerSmtp,gen,provider);
 function select(k){key.value=k;key.selectedIndex=keys.indexOf(k);key.change();return show.click();}
 function check(trace,open=false,selected='',visible=false){
  a.deepEqual(calls,trace);
  a.deepEqual(key.options,open?keys.map(value=>({value,textContent:'Группа '+value})):[]);
  a.equal(key.value,selected);a.equal(key.selectedIndex,keys.indexOf(selected));
  const text=visible?slot(selected).start+' — '+slot(selected).end:'';
  a.equal(list.text,text);a.equal(status.textContent,visible?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  for(const v of writes)if(v)a.equal(v,text);
  writes.length=0;
 }
 async function review(k){
  const {ownerSmtp,FolderId}=boxes.get(k);let reads=0;
  a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   binding:()=>source.binding(k),now:()=>15,
   evidence(){reads++;return {actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false};}
  }),'review-required');a.equal(reads,2);
 }
 function pause(){
  const gate=state.gate=Promise.withResolvers(),pending=load();check([0,2]);
  return fail=>{if(fail)gate.reject(Error('late'));else gate.resolve(pages[1]);return pending;};
 }
 return {state,pages,load,pause,review,select,check,rights,writes,render:loader.render};
}
for(const phase of ['ожидание','перед offset 3','поздний отказ'])test(`Подмена первой страницы: ${phase}`,async()=>{
 const f=fixture(),finish=f.pause();await f.review('A');
 const first=f.pages[0],original=first.rows;
 const revoke=()=>{first.rows=original.slice();};
 if(phase==='перед offset 3'){
  const pending=finish(false);queueMicrotask(revoke);await pending;
 }else{revoke();await finish(phase==='поздний отказ');}
 f.check([0,2]);first.rows=original;f.render();f.check([0,2]);
});
for(const later of [false,true])test(`review-required не заменяет Read: ${later?'перед offset 3':'ожидание второй страницы'}`,async()=>{
 const f=fixture(),finish=f.pause();await f.review('B');
 if(!later)f.state.read=false;
 const pending=finish(false);if(later)queueMicrotask(()=>{f.state.read=false;});
 await pending;f.check(offsets,true);await f.select('B');f.check([...offsets,...proof('B')],true,'B');
});
for(const page of [true,false])test(`Отзыв после показа: ${page?'первая страница':'Read'}`,async()=>{
 const f=fixture(),trace=[...offsets,...full('B')];await f.load();await f.select('B');f.check(trace,true,'B',true);
 await f.review('B');const row=f.pages[0].rows[0];
 if(page)f.pages[0].rows[0]={...row};else f.rights.at(-1)[1]=false;
 f.render();f.check(trace,!page);f.pages[0].rows[0]=row;f.rights.at(-1)[1]=true;f.render();f.check(trace,!page);
});
for(const fail of [false,true])test(`Новый выбор B сохраняется: поздний ${fail?'reject':'resolve'} второй страницы`,async()=>{
 const f=fixture(),finish=f.pause();f.state.pages=structuredClone(f.pages);
 await f.load();await f.review('B');await f.select('B');
 const trace=[0,2,...offsets,...full('B')];f.check(trace,true,'B',true);
 f.pages[0].rows[0].FolderId='CalB';await finish(fail);a.deepEqual(f.writes,[]);f.render();f.check(trace,true,'B',true);
});
for(const fail of [false,true])test(`После новой загрузки поздний ${fail?'reject':'resolve'} calendarView A не меняет B`,async()=>{
 const f=fixture();await f.load();
 const {entered,release}=f.state.view={entered:Promise.withResolvers(),release:Promise.withResolvers()};
 const old=f.select('A');a.equal(await Promise.race([entered.promise,old]),true);
 const trace=[...offsets,...proof('A'),['calendarView','A','CalA',from,to]];
 f.check(trace,true,'A');f.state.pages=structuredClone(f.pages);
 const gate=f.state.gate=Promise.withResolvers(),next=f.load();trace.push(0,2);f.check(trace);
 f.rights[0][1]=false;f.pages[0].rows=[];await f.review('B');
 gate.resolve(f.state.pages[1]);await next;await f.select('B');trace.push(3,...full('B'));f.check(trace,true,'B',true);
 if(fail)release.reject(Error('late'));else release.resolve();
 await old;a.deepEqual(f.writes,[]);f.render();f.check(trace,true,'B',true);
});
test('Новая загрузка внутри binding при входе в обход сохраняет свой список и выбор',async()=>{
 const f=fixture();let newer;
 // Две проверки загрузчика, затем привязка самого обхода.
 f.state.hook=n=>{if(n===3)newer=f.load();};
 await f.load();a.ok(newer);await newer;f.check(offsets,true);
 await f.select('B');f.render();f.check([...offsets,...full('B')],true,'B',true);
});
