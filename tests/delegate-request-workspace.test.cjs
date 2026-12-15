'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotWorkspace}=require(resolve('xpi/shared-workspace.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const readerSmtp='reader@dept.invalid',gen=8,scope={readerSmtp,gen};
const day='2026-03-31',next='2026-04-01',after='2026-04-02';
const time=(d,h='00')=>`${d}T${h}:00:00.000Z`;
const options=[{key:'a',label:'Север'},{key:'b',label:'Юг'}];
const ownerSmtp='south@dept.invalid',FolderId='South&B';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const unknown={status:'Нет данных',list:''};
const empty={status:'За период событий не получено. Доступность неизвестна.',list:''};
const busy=d=>({status:'Занято (UTC). Остальное неизвестно.',list:`${time(d,'14')} — ${time(d,'15')}`});
function xml(from,to){
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  '<m:ParentFolderIds><t:FolderId Id="South&amp;B"/></m:ParentFolderIds></m:FindItem>';
}
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function fixture(){
 const w=createRequestSnapshotWorkspace(),calls=[];
 const rows=[{...options[0],ownerSmtp:'north@dept.invalid',FolderId:'North+A='},{...options[1],ownerSmtp,FolderId}];
 const pages=rows.map((row,offset)=>({...scope,offset,complete:offset===1,rows:[row]}));
 const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,freeze({...scope,ownerSmtp,FolderId})]));
 const b=handles.get('b'),state={handle:scope,current:true,bindings:0,reads:0};
 const catalog={binding(){state.bindings++;return state.handle;},page(...args){
  calls.push(['page',...args]);
  return args[1]===0&&state.first?state.first.promise:pages[args[1]];
 }};
 const driver={binding(key){state.bindings++;return handles.get(key);},identity(...args){
  calls.push(['identity',...args]);
  return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
 },folder(...args){
  calls.push(['folder',...args]);
  const read=++state.reads===state.deny?'false':'true';
  const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  calls.push(['calendarView',...args]);
  const [,,from,to]=args,d=from.slice(0,10);
  const CalendarItem={ItemId:{Id:'event'},ParentFolderId:{Id:FolderId},Start:time(d,'14'),End:time(d,'15'),
   IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
  const Items=state.empty?[]:[{CalendarItem}];
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  const reply=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  if(!state.gate)return reply;
  const gate=state.gate;delete state.gate;
  gate.entered.resolve(true);return gate.release.promise.then(()=>reply);
 }};
 const walk=[['page',scope,0],['page',scope,1]],proof=[['identity',b],['folder',b]];
 function full(d=day){
  const from=time(d),to=time(d===day?next:after);
  return [...proof,['calendarView',b,FolderId,from,to,xml(from,to)],...proof];
 }
 // Каждая отсечка проверяет все вызовы с предыдущей, включая вызовы из snapshot.
 function check(expected=[],result=unknown,choices=options){
  const snapshot=w.snapshot();
  assert.deepEqual(calls,expected);
  for(const [name,handle] of calls)assert.equal(handle,name==='page'?scope:b);
  calls.length=0;
  assert.deepEqual(snapshot,{choices,...result});
  return snapshot.choices[1];
 }
 function open(){return w.open(driver,readerSmtp,gen,catalog,()=>state.current);}
 async function load(){await open();return check(walk);}
 async function pause(ticket){
  const entered=Promise.withResolvers(),release=Promise.withResolvers();state.gate={entered,release};
  const pending=w.select(ticket);
  assert.equal(await Promise.race([entered.promise,pending]),true);
  check(full().slice(0,3));
  return async()=>{release.resolve();await pending;};
 }
 async function stale(ticket){
  const before=state.bindings;
  await w.select(ticket);
  assert.equal(state.bindings,before);assert.deepEqual(calls,[]);
 }
 async function review(){
  assert.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   binding:()=>driver.binding('b'),now:()=>10,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 w.setPeriod(day,day);check([],unknown,[]);
 return {w,state,pages,walk,proof,full,check,open,load,pause,stale,review};
}

test('Рабочая область снимков запросов делегата',async t=>{
 assert.equal(typeof createRequestSnapshotWorkspace,'function','Нет экспорта createRequestSnapshotWorkspace');
 for(const source of ['страница 0','сеанс'])for(const waiting of [true,false])
  await t.test(`Отзыв (${source}): ${waiting?'ожидание CalendarView второй папки':'после публикации'}`,async()=>{
   const f=fixture(),old=await f.load(),original=f.pages[0].rows;
   let finish;
   if(waiting)finish=await f.pause(old);
   else{await f.w.select(old);f.check(f.full(),busy(day));}
   if(source==='сеанс')f.state.current=false;
   else f.pages[0].rows=original.slice();
   if(waiting)await finish();
   f.check([],unknown,[]);
   f.state.current=true;f.pages[0].rows=original;
   await f.stale(old);f.check([],unknown,[]);
   const fresh=await f.load();await f.stale(old);
   await f.w.select(fresh);f.check(f.full(),busy(day));
   f.w.reset();f.check([],unknown,[]);await f.stale(fresh);
  });
 await t.test('Равная копия привязки между страницами исключает запрос offset 1',async()=>{
  const f=fixture(),first=f.state.first=Promise.withResolvers();
  const pending=f.open();f.check(f.walk.slice(0,1),unknown,[]);
  f.state.handle={...scope};first.resolve(f.pages[0]);await pending;
  f.check([],unknown,[]);f.state.handle=scope;delete f.state.first;
  f.check([],unknown,[]);await f.load();
 });
 await t.test('Перенос периода: старый выбор и поздний ответ не заменяют новый интервал',async()=>{
  const f=fixture(),old=await f.load(),finish=await f.pause(old);
  const fresh=f.w.setPeriod(next,next,old);
  assert.notEqual(fresh,old);assert.equal(fresh,f.check());
  await f.stale(old);await f.stale({...fresh});
  await f.w.select(fresh);f.check(f.full(next),busy(next));
  await finish();await f.stale(old);f.check([],busy(next));
  f.w.deselect();f.check();
 });
 for(const deny of [1,2])await t.test(`review-required не заменяет Read=false при проверке №${deny}`,async()=>{
  const f=fixture(),ticket=await f.load();
  await f.w.select(ticket);f.check(f.full(),busy(day));
  await f.review();f.state.reads=0;f.state.deny=deny;
  await f.w.select(ticket);f.check(deny===1?f.proof:f.full());
  delete f.state.deny;f.check();
 });
 await t.test('Пустой подтверждённый ответ не означает «свободно»',async()=>{
  const f=fixture(),ticket=await f.load();await f.review();
  f.state.empty=true;await f.w.select(ticket);f.check(f.full(),empty);
 });
});
