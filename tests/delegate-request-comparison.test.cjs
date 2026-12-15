'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedComparison,createRequestSnapshotComparison,requestComparisonChoices}=
 require(resolve('xpi/shared-comparison.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const first='2026-03-31',last='2026-04-01';
const from=first+'T00:00:00.000Z',to='2026-04-02T00:00:00.000Z';
const Start=first+'T09:00:00.000Z',End=first+'T10:00:00.000Z';
const choices=[{key:'a',label:'Север'},{key:'b',label:'Юг'}];
const rows=[{label:'Север',status:'Занято (UTC). Остальное неизвестно.',list:`${Start} — ${End}`},
 {label:'Юг',status:'За период событий не получено. Доступность неизвестна.',list:''}];
function xml(id){
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
}
function freeze(x){
 if(x&&typeof x==='object'){
  Object.values(x).forEach(freeze);Object.freeze(x);
 }
 return x;
}
function fixture(t){
 const scope={readerSmtp:'reader@local.invalid',gen:7};
 const handles=choices.map(({key},i)=>freeze({...scope,ownerSmtp:`${key}@local.invalid`,FolderId:i?'B+02=':'A&B'}));
 const calls=[],unexpected=[],state={},saved=[{},{}];
 const traps=Object.fromEntries(['write','send','sendOnBehalf','create','update','delete','addDelegate','updateDelegate','removeDelegate']
  .map(name=>[name,()=>unexpected.push(name)]));
 t.after(()=>a.deepEqual(unexpected,[]));
 const catalogDriver={...traps,binding:()=>scope,page(...args){
  calls.push(['page',...args]);
  return {...scope,offset:0,complete:true,rows:choices.map((c,i)=>({...c,
   ownerSmtp:handles[i].ownerSmtp,FolderId:handles[i].FolderId}))};
 }};
 // Все предки узла создаются заново, даже при повторе вложенной ссылки.
 function node(i,name,value){
  if(state.replay===name&&i===state.target)return saved[state.source][name];
  saved[i][name]=value;return value;
 }
 function record(driver,name,args){
  if(driver!==readDriver)unexpected.push(name);
  calls.push([name,...args]);return handles.indexOf(args[0]);
 }
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 const readDriver={...traps,binding(key){
  if(this!==readDriver)unexpected.push('binding');
  return handles[choices.findIndex(c=>c.key===key)];
 },identity(...args){
  const i=record(this,'identity',args),{ownerSmtp,FolderId}=handles[i];
  return freeze({...scope,status:'Success',identity:node(i,'identity',{ownerSmtp,FolderId})});
 },folder(...args){
  const i=record(this,'folder',args);
  const denied=state.deny===i&&++state.checks===2;
  const CalendarFolder={FolderId:{Id:handles[i].FolderId},FolderClass:'IPF.Appointment',
   EffectiveRights:[node(i,'Read',['Read',denied?'false':'true'])]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  const i=record(this,'calendarView',args),folderId=handles[i].FolderId;
  const Items=i?[]:[{CalendarItem:{ItemId:{Id:'private-a'},ParentFolderId:{Id:folderId},Start,End,
   IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return i&&state.delay?state.delay(reply):reply;
 }};
 const entry={label:'Читатель',binding:{...scope},catalogDriver,readDriver};
 function trace(...expected){
  a.deepEqual(calls,expected);
  for(const [i,call] of calls.entries())a.equal(call[1],expected[i][1]);
  calls.length=0;
 }
 async function open(create=createRequestSnapshotComparison,legacy=false){
  a.equal(typeof create,'function','нет экспорта createRequestSnapshotComparison');
  const c=create(entry);
  await c.open();
  const s=c.snapshot();
  a.deepEqual(s,{choices,rows:[]});trace(['page',scope,0],['page',scope,0]);
  const [left,right]=handles.map((h,i)=>{
   const proof=[['identity',h],['folder',h]],view=['calendarView',h,h.FolderId,from,to];
   if(!legacy)view.push(xml(i?'B+02=':'A&amp;B'));
   return [...proof,view,...proof];
  });
  const compare=(reverse=false)=>c.compare(s.choices[+reverse],s.choices[+!reverse],first,last);
  async function publish(){
   await compare();a.deepEqual(c.snapshot(),{choices,rows});trace(...left,...right);
  }
  return {c,compare,publish,left,right};
 }
 return {entry,handles,state,saved,trace,open};
}

test('Точный XML обеих папок: пустой ответ не означает свободное время',async t=>{
 const f=fixture(t),p=await f.open();
 await p.publish();
 await p.compare(true);f.trace(...p.right,...p.left);
 a.deepEqual(p.c.snapshot().rows,[rows[1],rows[0]]);
});

for(const i of [0,1])test(`review-required: повторный отказ Read ${i?'справа':'слева'} снимает всю пару`,async t=>{
 const f=fixture(t),{readerSmtp,ownerSmtp,FolderId}=f.handles[i];
 a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
  binding:()=>f.handles[i],now:()=>15,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 const p=await f.open();await p.publish();
 f.state.deny=i;f.state.checks=0;
 const pending=p.compare();a.deepEqual(p.c.snapshot().rows,[]);
 await pending;a.equal(f.state.checks,2);
 a.deepEqual(p.c.snapshot().rows,[]);f.trace(...p.left,...(i?p.right:[]));
});

test('Пара Read слева не годится справа даже в новом ответе GetFolder',async t=>{
 const f=fixture(t),p=await f.open();
 Object.assign(f.state,{replay:'Read',source:0,target:1});
 await p.compare();f.trace(...p.left,...p.right.slice(0,2));
 a.deepEqual(p.c.snapshot().rows,[]);
});

for(const [name,count] of [['identity',1],['Read',2]]){
 for(const [title,firstLegacy,nextLegacy] of [['контроль прежнего API',true,true],['смена сторон',false,false],
  ['прежний → новый',true,false],['новый → прежний',false,true]]){
  test(`${title}: использованный справа узел ${name} останавливает чтение слева`,async t=>{
   const f=fixture(t);
   const p=await f.open(firstLegacy?createSharedComparison:createRequestSnapshotComparison,firstLegacy);
   await p.publish();
   // Та же папка меняет сторону: содержимое identity по-прежнему верно.
   const q=firstLegacy===nextLegacy?p:await f.open(nextLegacy?createSharedComparison:createRequestSnapshotComparison,nextLegacy);
   a.ok(f.saved[1][name]&&Object.isFrozen(f.saved[1][name]));
   Object.assign(f.state,{replay:name,source:1,target:1});
   await q.compare(true);f.trace(...q.right.slice(0,count));
   a.deepEqual(q.c.snapshot().rows,[]);
  });
 }
}

for(const replace of [false,true])test(`Правый CalendarView: ${replace?'возврат записи после обнаружения подмены не восстанавливает доступ':'до ответа нет частичной публикации'}`,async t=>{
 const f=fixture(t),entries=[f.entry];
 const options=requestComparisonChoices(entries);
 a.deepEqual(options.map(o=>o.label),[f.entry.label]);
 a.deepEqual(Object.keys(options[0]).sort(),['create','label']);
 const p=await f.open(()=>options[0].create());await p.publish();
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 f.state.delay=reply=>{entered.resolve(true);return gate.promise.then(()=>reply);};
 const pending=p.compare();
 try{
  a.equal(await Promise.race([entered.promise,pending.then(()=>false)]),true);
  f.trace(...p.left,...p.right.slice(0,3));a.deepEqual(p.c.snapshot(),{choices,rows:[]});
  if(replace){
   entries[0]={...f.entry};
   a.deepEqual(p.c.snapshot(),{choices:[],rows:[]});
   entries[0]=f.entry;
  }
 }finally{gate.resolve();await pending;}
 if(replace){
  a.deepEqual(p.c.snapshot(),{choices:[],rows:[]});
  await p.c.open();await p.compare();f.trace();
  a.deepEqual(p.c.snapshot(),{choices:[],rows:[]});
 }else{
  f.trace(...p.right.slice(3));a.deepEqual(p.c.snapshot(),{choices,rows});
 }
});
