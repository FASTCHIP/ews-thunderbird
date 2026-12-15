'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedIdentitySource}=require(resolve('xpi/shared-snapshot-source.js'));
const {createSharedWorkspace}=require(resolve('xpi/shared-workspace.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const first='2026-03-31',last='2026-04-01';
const from='2026-03-31T00:00:00.000Z',to='2026-04-02T00:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:7};
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const options=[{key:'left',label:'Север'},{key:'right',label:'Юг'}];
const events=[['2026-03-31T09:00:00.000Z','2026-03-31T10:00:00.000Z'],
              ['2026-04-01T14:00:00.000Z','2026-04-01T15:00:00.000Z']];
const expected=options.map(({label},i)=>({label,status:'Занято (UTC). Остальное неизвестно.',
 list:events[i].join(' — ')}));
const pages=[['page',0],['page',0]];
function trace(id){
 const proof=[['identity',id],['folder',id]];
 return [...proof,['calendarView',id,from,to],...proof];
}
const left=trace('A'),right=trace('B'),full=[...pages,...left,...right];
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}

async function fixture(t){
 const calls=[],forbidden=[],state={leftFolders:0};
 const traps=Object.fromEntries(['create','update','delete','write','send','sendOnBehalf','delegate'].map(
  name=>[name,()=>forbidden.push(name)]));
 t.after(()=>a.deepEqual(forbidden,[]));
 const binding=Object.freeze({...scope});
 const handles=options.map(({key},i)=>Object.freeze({...scope,ownerSmtp:`${key}@local.invalid`,FolderId:i?'B':'A'}));
 const catalogDriver={...traps,binding:()=>binding,page(b,offset){
  calls.push(['page',offset]);
  return {...scope,offset,complete:true,rows:options.map((option,i)=>({
   ...option,ownerSmtp:handles[i].ownerSmtp,FolderId:handles[i].FolderId}))};
 }};
 const readDriver={...traps,binding:key=>handles[options.findIndex(o=>o.key===key)]??null,
  identity({ownerSmtp,FolderId}){
   calls.push(['identity',FolderId]);
   return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },
  folder({FolderId}){
   calls.push(['folder',FolderId]);
   const denied=FolderId==='A'&&++state.leftFolders===state.deny;
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',denied?'false':'true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(handle,folderId,from,to){
   calls.push(['calendarView',folderId,from,to]);
   const [Start,End]=events[handles.indexOf(handle)];
   const CalendarItem={ItemId:{Id:`item-${folderId}`},ParentFolderId:{Id:folderId},Start,End,
    IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
   const RootFolder={Items:[{CalendarItem}],TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   if(folderId!=='B'||!state.gate)return reply;
   state.entered.resolve(true);return state.gate.promise.then(()=>reply);
  }};
 // Решение политики не передаётся источнику и не заменяет проверку Read.
 for(const {key} of options){
  const {readerSmtp,ownerSmtp,FolderId}=readDriver.binding(key);
  a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,
   binding:()=>readDriver.binding(key),now:()=>15,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 function revokeLeft(){
  // GetFolder требует замороженную пару Read и копирует её. Отзываем только
  // исходную привязку A, сохраняя поля каталога и привязку B без изменений.
  handles[0]=Object.freeze({...handles[0]});
 }
 return {entry:{label:'Читатель',binding:{...scope},catalogDriver,readDriver},calls,state,revokeLeft};
}

test('Контроль: две рабочие области читают один источник, замена привязки снимает результат',async t=>{
 const {entry,calls,revokeLeft}=await fixture(t);
 const source=createSharedIdentitySource(entry.readDriver);
 const workspaces=options.map(()=>createSharedWorkspace());
 for(const w of workspaces){
  await w.open(source,scope.readerSmtp,scope.gen,entry.catalogDriver);
  w.setPeriod(first,last);
  a.deepEqual(w.snapshot().choices,options);
 }
 for(const [i,w] of workspaces.entries()){
  const choice=w.snapshot().choices[i];
  await w.select(choice);
  const {status,list}=w.snapshot();
  a.deepEqual({label:choice.label,status,list},expected[i]);
 }
 a.deepEqual(calls,full);
 revokeLeft();
 a.equal(workspaces[0].snapshot().list,'');
 a.deepEqual(calls,full);
});

test('Сравнение: review-required не даёт права публиковать неполную пару',async t=>{
 const {createSharedComparison}=require(resolve('xpi/shared-comparison.js'));
 async function open(t){
  const f=await fixture(t),comparison=createSharedComparison(f.entry);
  await comparison.open();
  const snapshot=comparison.snapshot();
  a.deepEqual(snapshot,{choices:options,rows:[]});
  a.deepEqual(f.calls,pages);
  const [l,r]=snapshot.choices;
  return {...f,comparison,compare:()=>comparison.compare(l,r,first,last)};
 }
 await t.test('Обе строки публикуются вместе и исчезают при отзыве первой привязки',async t=>{
  const f=await open(t);
  await f.compare();
  a.deepEqual(f.calls,full);
  a.deepEqual(f.comparison.snapshot().rows,expected);
  f.revokeLeft();
  a.deepEqual(f.comparison.snapshot().rows,[]);
  a.deepEqual(f.calls,full);
 });
 for(const pass of [1,2])await t.test(`Отказ Read слева на проверке №${pass}: нет запросов справа`,async t=>{
  const f=await open(t);
  f.state.deny=pass;
  await f.compare();
  a.deepEqual(f.comparison.snapshot().rows,[]);
  a.deepEqual(f.calls,[...pages,...(pass===1?left.slice(0,2):left)]);
 });
 const changes={
  'без отзыва обе строки появляются только после ответа':null,
  'подмена привязки записи':f=>{f.entry.binding={...f.entry.binding};},
  'явный revoke':f=>f.comparison.revoke(),
  'отзыв привязки только первой папки':f=>f.revokeLeft(),
  'отзыв первой папки без промежуточного снимка':f=>f.revokeLeft()
 };
 for(const [name,change] of Object.entries(changes))await t.test(`Второй CalendarView задержан: ${name}`,async t=>{
  const f=await open(t),{state,comparison}=f;
  state.entered=Promise.withResolvers();state.gate=Promise.withResolvers();
  const job=f.compare();
  try{
   a.equal(await Promise.race([state.entered.promise,job.then(()=>false)]),true);
   a.deepEqual(f.calls,full.slice(0,-2));
   a.deepEqual(comparison.snapshot().rows,[]);
   change?.(f);
   if(!name.endsWith('без промежуточного снимка'))a.deepEqual(comparison.snapshot().rows,[]);
  }finally{
   state.gate.resolve();await job;
  }
  a.deepEqual(comparison.snapshot().rows,change?[]:expected);
  a.deepEqual(f.calls,change?full.slice(0,-2):full);
 });
});
