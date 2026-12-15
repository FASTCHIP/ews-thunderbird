'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotView}=require(resolve('xpi/shared-view.js'));
const {createRequestSnapshotReader}=require(resolve('xpi/shared-snapshot-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const unknown={state:'unknown',intervals:[]};
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function mailbox(key,FolderId,escaped,day,gen){
 const at=h=>`${day}T${h}:00:00.000Z`;
 const from=at('08'),to=at('18');
 const raw=freeze({readerSmtp:`reader-${key}@dept.invalid`,ownerSmtp:`owner-${key}@dept.invalid`,FolderId,gen});
 // Эталон не зависит от построителя XML и аргументов, полученных драйвером.
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 const proof=[['identity',raw],['folder',raw]];
 return {key,raw,binding:raw,at,from,to,events:[['09','13','Busy']],
  expected:{state:'busy',intervals:[{start:at('09'),end:at('13')}]},
  calls:[...proof,['calendarView',raw,FolderId,from,to,xml],...proof]};
}
async function fixture(){
 const a=mailbox('a','North&A','North&amp;A','2026-03-10',2);
 const b=mailbox('b','South+B=','South+B=','2026-03-11',7);
 const boxes=[a,b],calls=[],traps={};
 for(const name of ['send','sendOnBehalf','create','update','delete','getItem','getDelegate','addDelegate','updateDelegate','removeDelegate'])
  traps[name]=(...args)=>calls.push([name,...args]);
 for(const box of boxes){
  const {readerSmtp:actorSmtp,ownerSmtp,FolderId}=box.raw;
  assert.equal(await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
   ...traps,binding:()=>box.binding,now:()=>10,
   evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 assert.deepEqual(calls,[]);
 function reply(name,args){
  calls.push([name,...args]);
  const box=boxes.find(x=>x.raw===args[0]);
  if(!box)return null;
  const {raw:{readerSmtp,gen,ownerSmtp,FolderId},at,from,to}=box;
  if(name==='identity')return freeze({readerSmtp,gen,status:'Success',identity:{ownerSmtp,FolderId}});
  if(name==='folder'){
   const read=++box.checks===box.deny?'false':'true';
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
   const result=freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   if(box.checks===2)box.afterLast?.();
   return result;
  }
  const Items=box.events.map(([lo,hi,status],i)=>({CalendarItem:{
   ItemId:{Id:`private-${box.key}-${i}`},ParentFolderId:{Id:FolderId},Start:at(lo),End:at(hi),
   IsCancelled:'false',LegacyFreeBusyStatus:status}}));
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  return freeze({readerSmtp,gen,folderId:FolderId,from,to,
   ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
 }
 const driver={...traps,binding:key=>boxes.find(x=>x.key===key)?.binding,
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 // Проверяем снаружи: исключение драйвера само по себе могло бы дать unknown.
 function trace(box,count=5){
  assert.deepEqual(calls,box.calls.slice(0,count));
  for(const call of calls)assert.equal(call[1],box.raw);
  calls.length=0;
 }
 return {a,b,driver,calls,trace};
}
async function setup(){
 const {a,b,driver,calls,trace}=await fixture();
 assert.equal(typeof createRequestSnapshotView,'function','Нет экспорта createRequestSnapshotView');
 const view=createRequestSnapshotView(driver);
 assert.deepEqual(Reflect.ownKeys(view).sort(),['refresh','reset','row']);
 async function refresh(box,expected,count=5){
  box.checks=0;
  const pending=view.refresh(box.key,box.from,box.to);
  assert.deepEqual(view.row(box.key),unknown);
  if(box===a)assert.deepEqual(view.row(b.key),b.expected);
  const result=await pending;
  trace(box,count);
  assert.deepEqual(result,expected);
  assert.deepEqual(view.row(box.key),expected);
  assert.deepEqual(view.row(b.key),b.expected);
  assert.deepEqual(calls,[]);
  return result;
 }
 function isolated(){
  assert.deepEqual(view.row(a.key),unknown);
  assert.deepEqual(view.row(b.key),b.expected);
  assert.deepEqual(calls,[]);
 }
 await refresh(b,b.expected);
 const single=await refresh(a,a.expected);
 return {a,view,refresh,isolated,single};
}

for(const [deny,stage,count] of [[1,'первом',2],[2,'втором',5]]){
 test(`review-required не даёт прав: Read=false при ${stage} GetFolder снимает прежнюю выдачу`,async()=>{
  const {a,refresh,isolated}=await setup();
  a.deny=deny;
  await refresh(a,unknown,count);
  a.deny=0;
  isolated();
 });
}

// Синхронный GetFolder: пропускаем продолжения до публикации внутри reader.
// Контроль ниже отличает эту границу от отказа во время чтения.
function lateSwitch(box){
 box.afterLast=()=>{
  let turn=0;
  function step(){
   if(++turn<6)return queueMicrotask(step);
   box.binding=freeze({...box.raw});
  }
  queueMicrotask(step);
 };
}
test('Контроль границы: читатель уже получил интервалы, но привязка сменилась к моменту выдачи',async()=>{
 const {a,driver,trace}=await fixture();
 const reader=createRequestSnapshotReader(driver);
 a.checks=0;
 lateSwitch(a);
 const result=await reader.refresh(a.key,a.from,a.to);
 trace(a);
 assert.notEqual(a.binding,a.raw);
 assert.deepEqual(result,a.expected.intervals);
 assert.equal(reader.peek(a.key),null);
});
test('Подмена binding после последнего чтения до выдачи: refresh не возвращает готовые интервалы',async()=>{
 const {a,refresh,isolated}=await setup();
 lateSwitch(a);
 await refresh(a,unknown);
 assert.notEqual(a.binding,a.raw);
 a.binding=a.raw;
 isolated();
});
test('После публикации row замечает замену равной привязки; возврат исходной не оживляет строку',async()=>{
 const {a,isolated}=await setup();
 a.binding=freeze({...a.raw});
 isolated();
 a.binding=a.raw;
 isolated();
});
test('Одна и несколько записей дают одинаковую занятость без деталей и делегирования; сброс локален',async()=>{
 const {a,view,single,refresh,isolated}=await setup();
 a.events=[['12','13','OOF'],['09','11','Busy'],['10','12','Tentative']];
 const merged=await refresh(a,a.expected);
 assert.deepEqual(merged,single);
 assert.deepEqual(view.row(a.key),single);
 assert.deepEqual(view.reset(a.key),unknown);
 isolated();
});
