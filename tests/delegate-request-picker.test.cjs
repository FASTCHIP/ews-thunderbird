'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotPicker}=require(resolve('xpi/shared-picker.js'));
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
function mailbox(key,FolderId,escaped,gen){
 const raw=freeze({readerSmtp:`reader-${key}@dept.invalid`,ownerSmtp:`owner-${key}@dept.invalid`,FolderId,gen});
 return {key,raw,binding:raw,escaped};
}
function period(box,day){
 const at=h=>`${day}T${h}:00:00.000Z`;
 const from=at('08'),to=at('18'),{raw,escaped}=box;
 // Эталон не зависит от аргументов драйвера и построителя запросов.
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 const proof=[['identity',raw],['folder',raw]];
 return {box,at,from,to,expected:{state:'busy',intervals:[{start:at('09'),end:at('13')}]},
  calls:[...proof,['calendarView',raw,raw.FolderId,from,to,xml],...proof]};
}
async function setup(){
 const north=mailbox('a','North&A','North&amp;A',2),south=mailbox('b','South+B=','South+B=',7);
 const a=period(north,'2026-03-10'),next=period(north,'2026-03-11'),b=period(south,'2026-03-12');
 const boxes=[north,south],calls=[],traps={};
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
  const {readerSmtp,gen,ownerSmtp,FolderId}=box.raw;
  if(name==='identity')return freeze({readerSmtp,gen,status:'Success',identity:{ownerSmtp,FolderId}});
  const p=box.current;
  if(name==='folder'){
   const read=++p.checks===p.deny?'false':'true';
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
   return freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  }
  const {at,from,to}=p;
  const Items=[['12','13','OOF'],['09','11','Busy'],['10','12','Tentative']].map(([lo,hi,status],i)=>({
   CalendarItem:{ItemId:i===0&&p.replay?p.replay:{Id:`private-${box.key}-${i}`},ParentFolderId:{Id:FolderId},
    Start:at(lo),End:at(hi),IsCancelled:'false',LegacyFreeBusyStatus:status}
  }));
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  p.page=freeze({readerSmtp,gen,folderId:FolderId,from,to,
   ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return p.delay?p.delay(p.page):p.page;
 }
 const driver={...traps,binding:key=>boxes.find(x=>x.key===key)?.binding,
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 assert.equal(typeof createRequestSnapshotPicker,'function','Нет экспорта createRequestSnapshotPicker');
 const picker=createRequestSnapshotPicker(driver);
 assert.deepEqual(Reflect.ownKeys(picker).sort(),['clear','reset','row','select']);
 function row(expected){
  assert.deepEqual(picker.row(),expected);
  assert.deepEqual(calls,[]);
 }
 // Проверяем вне драйвера: исключение внутри могло бы замаскировать неверный запрос.
 function trace(p,count){
  assert.deepEqual(calls,p.calls.slice(0,count));
  for(const call of calls)assert.equal(call[1],p.box.raw);
  calls.length=0;
 }
 function start(p){
  p.box.current=p;
  p.checks=0;
  const pending=picker.select(p.box.key,p.from,p.to);
  assert.deepEqual(picker.row(),unknown);
  return pending;
 }
 async function select(p,expected=p.expected,count=5){
  const result=await start(p);
  trace(p,count);
  assert.deepEqual(result,expected);
  row(expected);
 }
 async function pause(p){
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;});
  p.delay=page=>new Promise(resolve=>{release=()=>resolve(page);signal();});
  const pending=start(p);
  await Promise.race([started,pending.then(()=>assert.fail('Выбор завершился до возврата страницы'))]);
  delete p.delay;
  trace(p,3);
  row(unknown);
  return async expected=>{
   release();
   assert.deepEqual(await pending,unknown);
   row(expected);
  };
 }
 row(unknown);
 await select(a);
 return {a,b,next,picker,row,select,pause};
}

for(const [deny,stage,count] of [[1,'первом',2],[2,'втором',5]]){
 test(`review-required не даёт прав: Read=false на ${stage} чтении папки снимает прежнюю выдачу`,async()=>{
  const {a,select,row}=await setup();
  a.deny=deny;
  await select(a,unknown,count);
  delete a.deny;
  row(unknown);
 });
}

test('Подмена binding при смене периода останавливает чтение после страницы и не возвращает старую строку',async()=>{
 const {a,next,pause,row}=await setup();
 const finish=await pause(next);
 a.box.binding=freeze({...a.box.raw});
 await finish(unknown);
 a.box.binding=a.box.raw;
 row(unknown);
});

test('После clear прежний ItemId в новой оболочке не проходит повторно, свежий снимок проходит',async()=>{
 const {a,picker,row,select}=await setup();
 const item=page=>page.ResponseMessages[0].FindItemResponseMessage.RootFolder.Items[0].CalendarItem;
 const old=a.page;
 assert.ok(Object.isFrozen(item(old).ItemId));
 assert.deepEqual(picker.clear(),unknown);
 row(unknown);
 a.replay=item(old).ItemId;
 await select(a,unknown,3);
 assert.notEqual(item(a.page),item(old));
 assert.equal(item(a.page).ItemId,item(old).ItemId);
 delete a.replay;
 await select(a);
});

test('А → Б → А: только объединённые интервалы текущего периода, запоздавший выбор не публикуется',async()=>{
 const {a,b,next,picker,row,select,pause}=await setup();
 const finish=await pause(a);
 await select(b);
 await select(next);
 await finish(next.expected);
 assert.deepEqual(picker.reset(b.box.key),unknown);
 row(next.expected);
 assert.deepEqual(picker.reset(a.box.key),unknown);
 row(unknown);
});

test('Переход в другой ящик отменяет чтение первого ещё до возврата к нему',async()=>{
 const {a,b,select,pause}=await setup();
 const finish=await pause(a);
 await select(b);
 await finish(b.expected);
 await select(a);
});
