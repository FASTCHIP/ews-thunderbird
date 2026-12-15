'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedCatalogPages}=require(resolve('xpi/shared-catalog-pages.js'));
const {bindSharedCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const readerSmtp='reader@local.invalid',gen=0,day='2026-03-01';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
function row(i){return {key:'k'+i,label:'Группа '+i,ownerSmtp:'owner@local.invalid',FolderId:'id'+i};}
function fixture(){
 const handle={readerSmtp,gen},rows=[row(0),row(1),row(2),row(3)];
 const pages=[{...handle,offset:0,complete:false,rows:rows.slice(0,2)},
  {...handle,offset:2,complete:false,rows:[rows[2]]},{...handle,offset:3,complete:true,rows:[rows[3]]}];
 const calls=[],trace=[],state={handle,allowed:false,read:i=>i===1?Promise.resolve(pages[i]):pages[i]};
 const driver={binding(){return state.handle;},page(h,offset){calls.push([this,h,offset,arguments.length]);return state.read(calls.length-1);}};
 const provider=createSharedCatalogPages(driver);
 const boxes=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...handle,ownerSmtp,FolderId}]));
 function result(operation){trace.push(operation);return {...handle,operation,status:'Success'};}
 const source=createSharedSource({binding:key=>boxes.get(key),
  identity:({ownerSmtp,FolderId})=>({...result('identity'),rows:[{ownerSmtp,FolderId}]}),
  folder:({FolderId})=>({...result('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.allowed]]}]}),
  calendarView:(b,folderId,from,to)=>({...result('calendarView'),page:{folderId,from,to,totalItemsInView:1,
   includesLastItemInRange:true,items:[{folderId,start,end,busy:'Busy',cancelled:false}]}})});
 const field=()=>({value:day,addEventListener(name,fn){this[name]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.children=[];},appendChild(o){this.children.push(o);}};
 const list={},show=field(),status={};
 const loader=bindSharedCatalogLoad({key,first:field(),last:field(),show,clear:field(),list,status});
 function load(){calls.length=0;return loader.load(source,readerSmtp,gen,provider);}
 function select(){key.value='k3';return show.click();}
 function closed(){a.deepEqual(key.children,[]);a.equal(list.textContent,'');a.equal(status.textContent,'Нет данных');}
 function open(){a.deepEqual(key.children,rows.map(r=>({value:r.key,textContent:r.label})));}
 function offsets(expected){
  a.deepEqual(calls.map(c=>c[2]),expected);
  for(const [self,h,,n] of calls){a.equal(self,driver);a.equal(h,handle);a.equal(n,2);}
 }
 return {driver,provider,handle,pages,state,trace,loader,list,load,select,closed,open,offsets};
}
test('точные смещения, полный список не даёт Read, новый выбор заново проверяет права',async()=>{
 const f=fixture();await f.load();f.open();f.offsets([0,2,3]);a.deepEqual(f.trace,[]);
 await f.select();a.deepEqual(f.trace,['identity','folder']);a.equal(f.list.textContent,'');
 f.state.allowed=true;await f.select();f.loader.render();a.equal(f.list.textContent,start+' — '+end);
 f.state.allowed=false;await f.select();a.equal(f.list.textContent,'');a.equal(f.trace.filter(x=>x==='calendarView').length,1);
});
test('обрыв не оставляет прежнего списка или префикса; новое чтение начинается с нуля',async()=>{
 for(const fail of [()=>{throw Error();},()=>Promise.reject(Error()),()=>null]){
  const f=fixture(),read=f.state.read;await f.load();f.open();
  f.state.read=i=>i===1?fail():read(i);await f.load();f.closed();f.offsets([0,2]);
  f.state.read=read;await f.load();f.open();f.offsets([0,2,3]);
 }
});
test('поздняя страница заменённой загрузки не продолжает обход и не отзывает новую',async()=>{
 const f=fixture(),read=f.state.read;let send;
 f.state.read=()=>new Promise(r=>{send=r;});const old=f.load();f.closed();
 f.state.read=read;await f.load();f.open();send(f.pages[0]);await old;f.loader.render();f.open();f.offsets([0,2,3]);
});
test('строгая форма, область, уникальность и плотность до запроса продолжения',async()=>{
 for(const change of [p=>p.offset++,p=>p.gen++,p=>p.readerSmtp='x@local.invalid',p=>p.complete=0,
  p=>p.rows=[],p=>delete p.rows[0],p=>p.rows[0].key='k0',p=>p.rows[0].extra=true,
  p=>p[Symbol()]=1,p=>p.rows.extra=0,p=>p.rows[0].label=null]){
  const f=fixture();change(f.pages[1]);await f.load();f.closed();f.offsets([0,2]);
 }
});
test('лимит всего списка, ровно 100 допустимы только при завершении',async()=>{
 for(const [n,complete,ok] of [[98,true,true],[98,false,false],[99,true,false]]){
  const f=fixture();Object.assign(f.pages[1],{complete,rows:Array.from({length:n},(_,i)=>row(i+2))});
  const result=await f.provider.list(f.provider.binding());f.offsets([0,2]);
  if(ok)a.deepEqual(result,{...f.handle,complete:true,rows:[...f.pages[0].rows,...f.pages[1].rows]});
  else a.equal(result,null);
 }
});
test('геттеры, прокси и thenable не исполняются',async()=>{
 let hits=0;function trap(){hits++;throw Error();}
 const accessor=(o,k)=>Object.defineProperty(o,k,{get:trap});
 for(const bad of [p=>accessor(p,'rows'),p=>({then:trap}),p=>accessor({},'then'),p=>new Proxy(p,{ownKeys:trap}),
  p=>({...p,rows:new Proxy(p.rows,{get:trap})}),p=>({...p,rows:accessor(p.rows,0)}),
  p=>({...p,rows:[accessor(row(0),'key')]}),p=>({...p,rows:[new Proxy(row(0),{getPrototypeOf:trap})]}),
  p=>accessor(Promise.resolve(p),'constructor')]){
  const f=fixture();f.state.read=()=>bad(f.pages[0]);await f.load();f.closed();f.offsets([0]);
 }
 for(const driver of [new Proxy({},{getOwnPropertyDescriptor:trap}),accessor({},'binding'),
  {binding:new Proxy(trap,{apply:trap}),page:trap},{binding:()=>accessor({readerSmtp,gen},'gen'),page:trap}]){
  a.equal(createSharedCatalogPages(driver).binding(),null);
 }
 a.equal(hits,0);
});
test('микрозадача не исправляет страницу при синхронном или отложенном ответе',async()=>{
 for(const deferred of [false,true])for(const repair of [false,true]){
  const f=fixture(),p=f.pages[0];let send;if(repair)delete p.rows[0].label;
  if(deferred)f.state.read=i=>i?f.pages[i]:new Promise(r=>{send=r;});
  const pending=f.load();if(deferred)send(p);
  queueMicrotask(()=>{if(repair)p.rows[0].label='Группа 0';else p.rows[0]={...p.rows[0]};});
  await pending;f.closed();
 }
});
test('подмену при вызове page нельзя скрыть восстановлением до реакции Promise',async()=>{
 for(const field of ['binding','page','handle']){
  const f=fixture(),target=field==='handle'?f.state:f.driver,original=target[field];
  f.state.read=i=>{
   if(i===0){
    target[field]=field==='handle'?{...original}:()=>null;
    queueMicrotask(()=>{target[field]=original;});
   }
   return Promise.resolve(f.pages[i]);
  };
  await f.load();f.closed();f.offsets([0]);
 }
});
test('отзыв оригиналов, методов и привязки при ожидании, выборе или render',async()=>{
 for(const change of [f=>f.pages[0].complete=true,f=>f.pages[0].rows=f.pages[0].rows.slice(),
  f=>f.pages[0].rows[1]={...f.pages[0].rows[1]},f=>f.pages[0].rows[0].label='Другая',
  f=>f.driver.page=()=>null,f=>f.driver.binding=()=>f.handle,f=>f.state.handle={...f.handle},f=>f.handle.gen++]){
  for(const when of ['pending','select','render']){
   const f=fixture();f.state.allowed=true;
   if(when==='pending'){
    let send;f.state.read=i=>i===1?new Promise(r=>{send=r;}):f.pages[i];
    const pending=f.load();await Promise.resolve();change(f);send(f.pages[1]);await pending;f.offsets([0,2]);
   }else{
    await f.load();f.open();
    if(when==='select'){change(f);await f.select();a.deepEqual(f.trace,[]);}
    else{await f.select();a.equal(f.list.textContent,start+' — '+end);change(f);f.loader.render();}
   }
   f.closed();
  }
 }
});

test('После сброса во время первой страницы продолжение не запрашивается',async()=>{
 for(const reset of [f=>f.loader.reset(),f=>f.provider.list=null]){
  const f=fixture(),first=Promise.withResolvers();
  f.state.read=i=>i?f.pages[i]:first.promise;
  const job=f.load();reset(f);first.resolve(f.pages[0]);await job;
  f.closed();f.offsets([0]);a.deepEqual(f.trace,[]);
 }
});
test('Повторный обход не подменяет доказательства опубликованного списка',async()=>{
 const f=fixture();f.state.allowed=true;await f.load();f.open();
 const newer=structuredClone(f.pages);let i=0;f.state.read=()=>newer[i++];
 const result=await f.provider.list(f.provider.binding());a.equal(result.complete,true);
 f.pages[0].complete=true;await f.select();a.deepEqual(f.trace,[]);f.closed();
});
