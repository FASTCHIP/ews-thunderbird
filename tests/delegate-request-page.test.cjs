'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestPageReader}=require(resolve('xpi/shared-page.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const from='2026-04-10T08:00:00.123Z',mid='2026-04-10T12:00:00.000Z',to='2026-04-10T18:00:00.456Z';
const pair=['identity','folder'],page=[...pair,'calendarView'],full=[...page,...pair];
// Эталон не использует построитель запроса и не зависит от аргументов драйвера.
function expectedXml({start,end,escaped}){
 return '<m:FindItem Traversal="Shallow">'+
  '<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  '<t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/>'+
  '<t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/>'+
  '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${start}" EndDate="${end}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
}

async function open(){
 const calls=[],traps={};
 for(const name of ['send','sendOnBehalf','create','update','delete','addDelegate','updateDelegate','removeDelegate'])
  traps[name]=()=>calls.push([name]);
 const a={key:'A',id:'Cal+A/01=',escaped:'Cal+A/01=',start:from,end:mid,pairs:[]};
 const b={key:'B',id:'Cal&B',escaped:'Cal&amp;B',start:mid,end:to,pairs:[]};
 const boxes={A:a,B:b};
 for(const box of [a,b]){
  const actorSmtp=`reader-${box.key.toLowerCase()}@dept.invalid`,ownerSmtp='owner@dept.invalid',FolderId=box.id;
  box.raw={readerSmtp:actorSmtp,ownerSmtp,FolderId,gen:7};
  const decision=await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
   ...traps,binding:()=>box.raw,now:()=>10,
   evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:1,expiresAtMs:20,revoked:false})
  });
  assert.equal(decision,'review-required');
 }
 function reply(operation,args){
  calls.push([operation,...args]);
  const [raw]=args,box=raw===a.raw?a:raw===b.raw?b:null;
  if(!box)return null;
  const {readerSmtp,ownerSmtp,gen}=raw,FolderId=box.id;
  const result={operation,status:'Success',readerSmtp,gen};
  if(operation==='identity')result.rows=[{ownerSmtp,FolderId}];
  if(operation==='folder'){
   const read=['Read',true];
   box.pairs.push(read);
   box.onFolder?.(read);
   result.rows=[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[read]}];
  }
  if(operation==='calendarView'){
   const {start,end}=box;
   result.page={folderId:FolderId,from:start,to:end,includesLastItemInRange:true,totalItemsInView:1,
    items:[{folderId:FolderId,start,end,busy:'Busy',cancelled:false,location:'закрыто',
     get subject(){calls.push(['subject']);},get body(){calls.push(['body']);}}]};
   if(box.onPage)return box.onPage(result);
  }
  return result;
 }
 const driver={...traps,binding:key=>boxes[key]?.raw,
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 assert.deepEqual(calls,[]);
 const reader=createRequestPageReader(driver);
 assert.deepEqual(Object.keys(reader).sort(),['peek','refresh','reset']);
 const refresh=box=>reader.refresh(box.key,box.start,box.end);
 const peek=box=>reader.peek(box.key);
 // Проверки снаружи: исключение внутри драйвера могло бы выглядеть как штатный отказ.
 function check(box,trace,raw=box.raw){
  assert.deepEqual(calls.map(([name])=>name),trace);
  for(const [name,actual,...args] of calls){
   assert.equal(actual,raw);
   assert.deepEqual(args,name==='calendarView'?[box.id,box.start,box.end,expectedXml(box)]:[]);
  }
  calls.length=0;
 }
 async function publish(box){
  const busy=await refresh(box);
  assert.deepEqual(busy,[{start:box.start,end:box.end}]);
  assert.ok(Object.isFrozen(busy)&&Object.isFrozen(busy[0]));
  assert.equal(peek(box),busy);
  check(box,full);
  return busy;
 }
 const neighbor=await publish(b);
 function isolated(){
  assert.equal(peek(a),null);
  assert.equal(peek(b),neighbor);
  assert.deepEqual(calls,[]);
 }
 return {a,b,driver,reader,refresh,peek,publish,check,isolated};
}

test('два ящика: по пять чтений, точный FindItem только у calendarView, наружу только интервалы',async()=>{
 const f=await open();
 f.isolated();
 await f.publish(f.a);
 f.reader.reset('A');
 f.isolated();
});

for(const [stage,trace] of [['первой',pair],['повторной',full]]){
 test(`review-required не заменяет Read: отказ при ${stage} проверке стирает прежнюю выдачу`,async()=>{
  const f=await open(),{a}=f;
  await f.publish(a);
  let count=0;
  a.onFolder=read=>{if(++count===(stage==='первой'?1:2))read[1]=false;};
  const pending=f.refresh(a);
  assert.equal(f.peek(a),null);
  assert.equal(await pending,null);
  f.check(a,trace);
  f.isolated();
 });
}

test('подмена calendarView внутри folder останавливает чтение до передачи XML',async()=>{
 const f=await open(),{a,driver}=f;
 await f.publish(a);
 const original=driver.calendarView;
 let hits=0;
 a.onFolder=()=>{driver.calendarView=(...args)=>{hits++;return original(...args);};};
 assert.equal(await f.refresh(a),null);
 assert.equal(f.peek(a),null);
 assert.equal(hits,0);
 f.check(a,pair);
});

for(const [index,stage] of [[0,'первой'],[1,'повторной']]){
 test(`после публикации отзыв удержанной пары Read из ${stage} проверки окончателен`,async()=>{
  const f=await open(),{a}=f;
  await f.publish(a);
  const read=a.pairs[index];
  read[1]=false;
  f.isolated();
  read[1]=true;
  f.isolated();
 });
}

test('равная замена привязки при ожидании страницы: нет повторной проверки и старой выдачи',async()=>{
 const f=await open(),{a}=f,old=a.raw;
 await f.publish(a);
 let started,release;
 const waiting=new Promise(resolve=>{started=resolve;});
 a.onPage=result=>new Promise(resolve=>{release=()=>resolve(result);started();});
 const pending=f.refresh(a);
 await Promise.race([waiting,pending.then(()=>assert.fail('страница не дождалась разрешения'))]);
 assert.equal(f.peek(a),null);
 f.check(a,page,old);
 a.raw={...old};
 release();
 assert.equal(await pending,null);
 f.isolated();
});
