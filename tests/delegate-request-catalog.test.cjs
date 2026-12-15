'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotCatalog}=require(resolve('xpi/shared-catalog.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const readerSmtp='reader@dept.invalid',gen=7,day='2026-03-31';
const from=day+'T00:00:00.000Z',to='2026-04-01T00:00:00.000Z';
const at=h=>`${day}T${h}:00:00.000Z`;
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function mailbox(key,label,FolderId,escaped,late){
 const ownerSmtp=`owner-${key}@dept.invalid`;
 const raw=freeze({readerSmtp,ownerSmtp,FolderId,gen});
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 return {key,row:{key,label,ownerSmtp,FolderId},raw,binding:raw,xml,late};
}
function control(value=''){
 const listeners=new Map();
 return {value,addEventListener(type,fn){assert.ok(!listeners.has(type));listeners.set(type,fn);},
  fire(type){return listeners.get(type)();}};
}
function fixture(){
 const a=mailbox('a','Север','North&A','North&amp;A','19');
 const b=mailbox('b','Юг','South+B=','South+B=','17');
 const boxes=[a,b],rows=[a.row,b.row];
 const options=rows.map(({key,label})=>({value:key,textContent:label}));
 const calls=[],writes=[],published=[],bound=new Set();
 const state={active:true,reads:0,hits:0};
 function output(name){
  let text='старые данные';
  return {get textContent(){return text;},set textContent(value){writes.push([name,value]);text=value;},
   set innerHTML(value){writes.push(['HTML',value]);}};
 }
 const key=Object.assign(control(),{tagName:'SELECT',ownerDocument:{createElement:()=>({})},
  replaceChildren(){this.options=[];},appendChild(option){
   published.push([{...option},new Set(bound)]);this.options.push(option);
  }});
 const list=output('list'),status=output('status'),show=control();
 const catalog=bindRequestSnapshotCatalog({key,list,status,show,first:control(day),last:control(day),clear:control()});
 assert.deepEqual(Reflect.ownKeys(catalog).sort(),['render','replace','reset']);
 function reply(name,args){
  calls.push([name,...args]);
  const box=boxes.find(x=>x.raw===args[0]);
  if(!box)return null;
  const {ownerSmtp,FolderId}=box.raw;
  if(name==='identity')return freeze({readerSmtp,gen,status:'Success',identity:{ownerSmtp,FolderId}});
  if(name==='folder'){
   const read=++state.reads===state.deny?'false':'true';
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
   return freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  }
  const events=[[box.late,'23','Busy'],['12','13','OOF'],['09','11','Busy'],['10','12','Tentative']];
  const Items=events.map(([lo,hi,status],i)=>({CalendarItem:{ItemId:{Id:`private-${i}`},ParentFolderId:{Id:FolderId},
   Start:at(lo),End:at(hi),IsCancelled:'false',LegacyFreeBusyStatus:status}}));
  const RootFolder={Items,IncludesLastItemInRange:'true',TotalItemsInView:'4'};
  const page=freeze({readerSmtp,gen,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return state.hold?state.hold(page):page;
 }
 const driver={binding(value){bound.add(value);return boxes.find(x=>x.key===value)?.binding;},
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 function trace(box,n=0){
  const expected=[];
  if(box){
   const {raw,xml}=box,proof=[['identity',raw],['folder',raw]];
   expected.push(...proof,['calendarView',raw,raw.FolderId,from,to,xml],...proof);
  }
  assert.deepEqual(calls,expected.slice(0,n));
  for(const call of calls)assert.equal(call[1],box.raw);
  calls.length=0;
 }
 function screen(box){
  const empty={list:'',status:'Нет данных'};
  const expected=box?{list:`${at('09')} — ${at('13')}\n${at(box.late)} — ${at('23')}`,
   status:'Занято (UTC). Остальное неизвестно.'}:empty;
  assert.equal(list.textContent,expected.list);assert.equal(status.textContent,expected.status);
  // Проверяем и кратковременную публикацию до последующей очистки.
  for(const [name,value] of writes){
   assert.ok(Object.hasOwn(empty,name));assert.ok(value===expected[name]||value===empty[name]);
  }
  writes.length=0;
  assert.deepEqual(published,[]);assert.equal(state.hits,0);
 }
 function cleared(open=false){
  trace();screen();assert.deepEqual(key.options,open?options:[]);
  assert.equal(key.value,'');assert.equal(key.selectedIndex,-1);
 }
 function replace(open=true,active){
  bound.clear();
  if(active)catalog.replace(driver,readerSmtp,gen,rows,active);
  else catalog.replace(driver,readerSmtp,gen,rows);
  if(open)assert.deepEqual(published.splice(0),options.map(option=>[option,new Set(['a','b'])]));
  cleared(open);
 }
 function start(box){
  if(key.value!==box.key){
   key.value=box.key;key.selectedIndex=boxes.indexOf(box);key.fire('change');trace();screen();
  }
  state.reads=0;
  const pending=show.fire('click');screen();return pending;
 }
 async function select(box,n=5,allowed=true){
  await start(box);trace(box,n);screen(allowed?box:null);
 }
 async function delay(box){
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  state.hold=page=>{entered.resolve(true);return release.promise.then(()=>page);};
  const pending=start(box);
  assert.equal(await Promise.race([entered.promise,pending]),true);
  delete state.hold;trace(box,3);screen();
  return async()=>{release.resolve();await pending;};
 }
 cleared();
 return {a,b,rows,driver,state,key,catalog,replace,cleared,select,delay,trace,screen};
}

test('Каталог снимков запросов',async t=>{
 assert.equal(typeof bindRequestSnapshotCatalog,'function','Нет экспорта bindRequestSnapshotCatalog');
 await t.test('Обе привязки до меток, выбор второй папки, XML, reset и новый выбор',async()=>{
  const f=fixture();f.replace();await f.select(f.a);await f.select(f.b);
  f.catalog.render();f.trace();f.screen(f.b);
  f.catalog.reset();f.cleared(true);f.catalog.render();f.cleared(true);
  await f.select(f.b);
 });
 for(const [field,value] of Object.entries({readerSmtp:'other@dept.invalid',gen:8,ownerSmtp:'other-owner@dept.invalid',FolderId:'Other'})){
  await t.test(`Несовпадение ${field} у второй папки исключает даже краткий показ меток и чтение первой`,async()=>{
   const f=fixture();f.b.binding=freeze({...f.b.raw,[field]:value});f.replace(false);
   f.b.binding=f.b.raw;await f.select(f.a,0,false);assert.deepEqual(f.key.options,[]);
   f.replace();await f.select(f.b);
  });
  await t.test(`Изменение ${field} у невыбранной папки до чтения блокирует первый identity`,async()=>{
   const f=fixture();f.a.binding={...f.a.raw};f.replace();
   f.a.binding[field]=value;
   await f.select(f.b,0,false);f.cleared();
  });
 }
 for(const deny of [1,2])await t.test(`review-required не заменяет Read=false при проверке №${deny}`,async()=>{
  const f=fixture();f.replace();await f.select(f.b);
  const {ownerSmtp,FolderId}=f.b.raw;
  assert.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   binding:()=>f.driver.binding(f.b.key),now:()=>10,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
  f.state.deny=deny;await f.select(f.b,deny===1?2:5,false);
  delete f.state.deny;f.catalog.render();f.trace();f.screen();
 });
 const changes=[
  ['равная копия строки',f=>{f.rows[0]={...f.a.row};return ()=>{f.rows[0]=f.a.row;};}],
  ['отзыв active',f=>{f.state.active=false;return ()=>{f.state.active=true;};}],
  ...['a','b'].map(k=>[`равная копия handle ${k}`,f=>{
   f[k].binding=freeze({...f[k].raw});return ()=>{f[k].binding=f[k].raw;};
  }]),
  ...['binding','identity','folder','calendarView'].map(name=>[`getter вместо ${name}`,f=>{
   const descriptor=Object.getOwnPropertyDescriptor(f.driver,name);
   Object.defineProperty(f.driver,name,{configurable:true,get(){f.state.hits++;return descriptor.value;}});
   return ()=>Object.defineProperty(f.driver,name,descriptor);
  }])
 ];
 for(const [name,change] of changes)for(const pending of [true,false]){
  await t.test(`${name}: ${pending?'отложенный CalendarView':'render после показа'} закрывает весь каталог до replace`,async()=>{
   const f=fixture();f.replace(true,()=>f.state.active);
   const finish=pending?await f.delay(f.b):null;
   if(!pending)await f.select(f.b);
   const restore=change(f);
   if(pending)await finish();else f.catalog.render();
   f.cleared();restore();f.catalog.render();f.cleared();
   await f.select(f.b,0,false);assert.deepEqual(f.key.options,[]);
   f.replace();await f.select(f.b);
  });
 }
});
