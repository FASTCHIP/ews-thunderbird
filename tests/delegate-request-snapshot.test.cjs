'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotReader}=require(resolve('xpi/shared-snapshot-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const proof=['identity','folder'],page=[...proof,'calendarView'],full=[...page,...proof];
const ownerSmtp='owner@dept.invalid';
function freeze(value){
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))freeze(child);
  Object.freeze(value);
 }
 return value;
}
function mailbox(key,FolderId,escaped,day,gen){
 const readerSmtp=`reader-${key.toLowerCase()}@dept.invalid`;
 const from=day+'T07:00:00.123Z',to=day+'T19:00:00.456Z';
 const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
 // Эталон строим из условий сценария, независимо от драйвера и shared-find-item.
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 return {key,FolderId,from,to,start,end,xml,scope:{readerSmtp,gen},
  raw:freeze({readerSmtp,gen,ownerSmtp,FolderId}),saved:{}};
}

async function setup(){
 const a=mailbox('A','A&B','A&amp;B','2026-04-10',7);
 const b=mailbox('B','Cal+B/02=','Cal+B/02=','2026-04-11',9);
 const boxes=[a,b],calls=[],traps={};
 for(const name of ['send','sendOnBehalf','create','update','delete','addDelegate','updateDelegate','removeDelegate'])
  traps[name]=(...args)=>calls.push([name,...args]);
 for(const box of boxes){
  const {FolderId,scope:{readerSmtp:actorSmtp}}=box;
  const decision=await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
   ...traps,binding:()=>box.raw,now:()=>10,
   evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:1,expiresAtMs:20,revoked:false})
  });
  assert.equal(decision,'review-required');
 }
 // Повторяем только выбранный узел, все его предки создаются заново.
 function node(box,name,value){
  if(box.replay===name)return box.saved[name];
  box.saved[name]=value;
  return value;
 }
 function reply(name,args){
  calls.push([name,...args]);
  const box=boxes.find(x=>x.raw===args[0]);
  if(!box)return null;
  const {scope,FolderId,from,to,start,end}=box;
  if(name==='identity')return freeze({...scope,status:'Success',identity:node(box,'identity',{ownerSmtp,FolderId})});
  const success={ResponseClass:'Success',ResponseCode:'NoError'};
  if(name==='folder'){
   box.onFolder?.();
   const read=node(box,'Read',['Read',++box.checks===box.deny?'false':'true']);
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[read]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  }
  const CalendarItem={ItemId:node(box,'ItemId',{Id:`private-${box.key}`}),ParentFolderId:{Id:FolderId},
   Start:start,End:end,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
  const RootFolder={TotalItemsInView:'1',IncludesLastItemInRange:'true',Items:[{CalendarItem}]};
  const result=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return box.delay?box.delay(result):result;
 }
 const driver={...traps,binding:key=>boxes.find(x=>x.key===key)?.raw,
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 assert.deepEqual(calls,[]);
 assert.equal(typeof createRequestSnapshotReader,'function','нет экспорта createRequestSnapshotReader');
 const reader=createRequestSnapshotReader(driver);
 assert.deepEqual(Object.keys(reader).sort(),['peek','refresh','reset']);
 const peek=box=>reader.peek(box.key);
 function refresh(box){
  box.checks=0;
  const pending=reader.refresh(box.key,box.from,box.to);
  assert.equal(peek(box),null);
  return pending;
 }
 // Вне драйвера: его исключение не должно засчитываться как ожидаемый отказ.
 function trace(box,names,raw=box.raw){
  assert.deepEqual(calls,names.map(name=>name==='calendarView'?
   [name,raw,box.FolderId,box.from,box.to,box.xml]:[name,raw]));
  for(const call of calls)assert.equal(call[1],raw);
  calls.length=0;
 }
 async function publish(box){
  const busy=await refresh(box);
  trace(box,full);
  assert.deepEqual(busy,[{start:box.start,end:box.end}]);
  assert.ok(Object.isFrozen(busy)&&Object.isFrozen(busy[0]));
  assert.equal(peek(box),busy);
  return busy;
 }
 const neighbor=await publish(b);
 await publish(a);
 function isolated(){
  assert.equal(peek(a),null);
  assert.equal(peek(b),neighbor);
  assert.deepEqual(calls,[]);
 }
 return {a,driver,reader,peek,refresh,trace,isolated};
}

test('два ящика: пять чтений, точный XML своей папки и периода, только интервалы, раздельный сброс',async()=>{
 const f=await setup();
 f.reader.reset(f.a.key);
 f.isolated();
});

for(const [deny,stage,steps] of [[1,'первой',proof],[2,'повторной',full]]){
 test(`review-required не даёт прав: Read=false при ${stage} проверке снимает выдачу`,async()=>{
  const f=await setup();
  f.a.deny=deny;
  assert.equal(await f.refresh(f.a),null);
  f.trace(f.a,steps);
  f.isolated();
 });
}

for(const [name,steps] of [['identity',['identity']],['Read',proof],['ItemId',page]]){
 test(`refresh: прежний узел ${name} в новом снимке останавливает чтение`,async()=>{
  const f=await setup();
  assert.ok(Object.isFrozen(f.a.saved[name])&&f.a.saved[name]);
  f.a.replay=name;
  assert.equal(await f.refresh(f.a),null);
  f.trace(f.a,steps);
  f.isolated();
 });
}

test('подмена calendarView внутри folder: ни исходный, ни подменённый метод не получает XML',async()=>{
 const {a,driver,refresh,trace,peek}=await setup();
 let hits=0;
 a.onFolder=()=>{driver.calendarView=()=>{hits++;return null;};};
 assert.equal(await refresh(a),null);
 assert.equal(peek(a),null);
 assert.equal(hits,0);
 trace(a,proof);
});

test('смена привязки с тем же адресом при ожидании страницы исключает повторную проверку и выдачу',async()=>{
 const {a,refresh,trace,isolated}=await setup(),old=a.raw;
 let started,release;
 const waiting=new Promise(resolve=>{started=resolve;});
 a.delay=result=>new Promise(resolve=>{release=()=>resolve(result);started();});
 const pending=refresh(a);
 await Promise.race([waiting,pending.then(()=>assert.fail('чтение завершилось до возврата страницы'))]);
 trace(a,page,old);
 isolated();
 a.raw=freeze({...old});
 release();
 assert.equal(await pending,null);
 isolated();
});
