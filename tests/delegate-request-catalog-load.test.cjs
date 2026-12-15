'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const {createSharedCatalogPages}=require(resolve('xpi/shared-catalog-pages.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const readerSmtp='reader@dept.invalid',gen=7,day='2026-03-31';
const from=day+'T00:00:00.000Z',to='2026-04-01T00:00:00.000Z';
const Start=day+'T14:00:00.000Z',End=day+'T15:00:00.000Z';
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
 '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
 '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
 '</t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
 '<m:ParentFolderIds><t:FolderId Id="South&amp;B"/></m:ParentFolderIds></m:FindItem>';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function field(value=''){
 return {value,addEventListener(type,fn){assert.equal(this[type],undefined);this[type]=fn;}};
}
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function fixture(){
 const scope={readerSmtp,gen};
 const rows=[{key:'a',label:'Север',ownerSmtp:'north@dept.invalid',FolderId:'North+A='},
  {key:'b',label:'Юг',ownerSmtp:'south@dept.invalid',FolderId:'South&B'}];
 const pages=rows.map((row,offset)=>({...scope,offset,complete:offset===1,rows:[row]}));
 const options=rows.map(({key,label})=>({value:key,textContent:label}));
 const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,Object.freeze({...scope,ownerSmtp,FolderId})]));
 const b=handles.get('b'),{ownerSmtp,FolderId}=b;
 const proof=[['identity',b],['folder',b]];
 const full=[...proof,['calendarView',b,FolderId,from,to,xml],...proof];
 const calls=[],labels=[],writes=[];
 const state={handle:scope,hits:0,reads:0};
 const provider=createSharedCatalogPages({binding:()=>state.handle,page(...args){
  const [handle,offset]=args;
  calls.push(handle===state.handle&&args.length===2?offset:'Неверный вызов page');
  if(offset===0&&state.first)return state.first.promise;
  return pages[offset];
 }});
 const driver={binding:key=>handles.get(key),identity(...args){
  calls.push(['identity',...args]);
  return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
 },folder(...args){
  calls.push(['folder',...args]);
  const read=++state.reads===state.deny?'false':'true';
  const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  calls.push(['calendarView',...args]);
  const CalendarItem={ItemId:{Id:'private'},ParentFolderId:{Id:FolderId},Start,End,
   IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
  const RootFolder={Items:[{CalendarItem}],IncludesLastItemInRange:'true',TotalItemsInView:'1'};
  const page=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  if(!state.view)return page;
  state.view.entered.resolve(true);return state.view.release.promise.then(()=>page);
 }};
 const key={...field(),tagName:'SELECT',ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},
  appendChild(option){labels.push({...option});this.options.push(option);}};
 function output(name){
  return {set textContent(value){writes.push([name,value]);this.text=value;},get textContent(){return this.text;}};
 }
 const show=field(),list=output('list'),status=output('status');
 const loader=bindRequestSnapshotCatalogLoad({key,show,list,status,first:field(day),last:field(day),clear:field()});
 assert.deepEqual(Reflect.ownKeys(loader).sort(),['load','render','reset']);
 const load=()=>loader.load(driver,readerSmtp,gen,provider);
 function select(){
  state.reads=0;key.value='b';key.selectedIndex=1;key.change();return show.click();
 }
 // Проверяем весь префикс с предыдущей отсечки, включая кратковременные публикации.
 function check(expected=[],open=false,selected=false,visible=false){
  assert.deepEqual(calls,expected);
  for(const call of calls)if(Array.isArray(call))assert.equal(call[1],b);
  calls.length=0;
  assert.equal(state.hits,0);assert.deepEqual(labels.splice(0),open&&expected.includes(1)?options:[]);
  assert.deepEqual(key.options,open?options:[]);
  assert.equal(key.value,selected?'b':'');assert.equal(key.selectedIndex,selected?1:-1);
  const empty={list:'',status:'Нет данных'};
  const target=visible?{list:`${Start} — ${End}`,status:'Занято (UTC). Остальное неизвестно.'}:empty;
  assert.equal(list.textContent,target.list);assert.equal(status.textContent,target.status);
  for(const [name,value] of writes.splice(0))assert.ok(value===empty[name]||value===target[name]);
 }
 async function open(){await load();check([0,1],true);}
 async function publish(){await select();check(full,true,true,true);}
 async function review(){
  assert.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   binding:()=>driver.binding('b'),now:()=>10,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 check();
 return {state,pages,driver,loader,load,open,select,check,full,publish,review};
}

test('Загрузка каталога снимков запросов',async t=>{
 assert.equal(typeof bindRequestSnapshotCatalogLoad,'function','Нет экспорта bindRequestSnapshotCatalogLoad');
 for(const getter of [false,true])await t.test(`Страница 0: ${getter?'getter вместо driver.calendarView':'равная копия handle провайдера'} исключает offset 1 и метки`,async()=>{
  const f=fixture(),gate=f.state.first=Promise.withResolvers();
  const pending=f.load();f.check([0]);
  const original=Object.getOwnPropertyDescriptor(f.driver,'calendarView');
  if(getter)Object.defineProperty(f.driver,'calendarView',{configurable:true,get(){f.state.hits++;return original.value;}});
  else f.state.handle={...f.state.handle};
  gate.resolve(f.pages[0]);await pending;f.check();
  delete f.state.first;Object.defineProperty(f.driver,'calendarView',original);
  f.loader.render();f.check();await f.open();await f.publish();
 });
 for(const delayed of [true,false])await t.test(`Отзыв страницы 0: ${delayed?'ожидание CalendarView второй папки':'render после публикации'} и новый load`,async()=>{
  const f=fixture();await f.open();
  const original=f.pages[0].rows;
  if(delayed){
   const {entered,release}=f.state.view={entered:Promise.withResolvers(),release:Promise.withResolvers()};
   const pending=f.select();
   assert.equal(await Promise.race([entered.promise,pending]),true);
   f.check(f.full.slice(0,3),true,true);
   f.pages[0].rows=original.slice();release.resolve();await pending;delete f.state.view;
  }else{
   await f.publish();f.loader.render();f.check([],true,true,true);
   f.pages[0].rows=original.slice();f.loader.render();
  }
  f.check();f.pages[0].rows=original;f.loader.render();f.check();
  await f.open();await f.publish();f.loader.reset();f.check();f.loader.render();f.check();
 });
 for(const deny of [1,2])await t.test(`review-required не заменяет Read=false при проверке №${deny}`,async()=>{
  const f=fixture();await f.open();await f.publish();await f.review();
  f.state.deny=deny;await f.select();f.check(f.full.slice(0,deny===1?2:5),true,true);
  delete f.state.deny;f.loader.render();f.check([],true,true);
 });
});
