'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-31',from=day+'T00:00:00.000Z',to='2026-04-01T00:00:00.000Z';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const unknown=['Нет данных','',''];
function findItem(name){
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${name}&amp;1"/></m:ParentFolderIds></m:FindItem>`;
}
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
function fixture(){
 const calls=[],history=[];
 let bindings=0;
 function element(){
  const events=new Map();let text='';
  return {ownerDocument:{createElement:element},children:[],value:'',
   replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){history.push(v);},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   set textContent(v){history.push(v);text=v;},get textContent(){return text;}};
 }
 function box(name,label,start,end){
  const readerSmtp=`${name}@local.invalid`,ownerSmtp=`owner-${name}@local.invalid`,FolderId=`${name}&1`;
  const scope=freeze({readerSmtp,gen:7}),handle=freeze({...scope,ownerSmtp,FolderId});
  const Start=`${day}T${start}:00:00.000Z`,End=`${day}T${end}:00:00.000Z`;
  const state={reads:0};
  const catalogDriver={binding(){bindings++;return scope;},page(...args){
   calls.push(['page',...args]);
   const offset=args[1],rows=[{key:'same',label:'Группа',ownerSmtp,FolderId}];
   const reply={...scope,offset,rows,complete:true};
   if(!state.page||offset)return reply;
   state.page.entered.resolve(true);
   return state.page.release.promise.then(()=>({...reply,complete:false}));
  }};
  const readDriver={binding(key){bindings++;return key==='same'?handle:null;},identity(...args){
   calls.push(['identity',...args]);
   return state.replay||(state.last=freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}}));
  },folder(...args){
   calls.push(['folder',...args]);
   const EffectiveRights=[['Read',++state.reads===state.deny?'false':'true']];
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },calendarView(...args){
   calls.push(['calendarView',...args]);
   const Items=[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:FolderId},Start,End,
    IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   if(!state.view)return reply;
   state.view.entered.resolve(true);return state.view.release.promise.then(()=>reply);
  }};
  async function review(){
   const decision=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
    binding:()=>readDriver.binding('same'),now:()=>15,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
     calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})});
   assert.equal(decision,'review-required');
  }
  const proof=[['identity',handle],['folder',handle]];
  const view=[...proof,['calendarView',handle,FolderId,from,to,findItem(name)]];
  const result=['Занято (UTC). Остальное неизвестно.',`${Start} — ${End}`,`${day} ${start}:00:00.000 — ${end}:00:00.000`];
  return {entry:{label,binding:{...scope},catalogDriver,readDriver},state,review,page:[['page',scope,0]],
   view,full:[...view,...proof],result};
 }
 const root=element(),A=box('a','Первый','09','10'),B=box('b','Второй','14','15');
 const entries=[A.entry,B.entry],session=createRequestSnapshotSession(root,entries);
 function controls(){
  const [mail,first,last,load,choices,status,list,actions,selection,daily]=root.children;
  function check(expected=[],result=unknown){
   assert.deepEqual(calls,expected);
   calls.forEach((call,i)=>assert.equal(call[1],expected[i][1]));
   calls.length=0;
   assert.deepEqual([status.textContent,list.textContent,daily.textContent],result);
   assert.doesNotMatch(JSON.stringify(history),/свободно|review-required|FindItem|@local/i);
   if(result===unknown)assert.doesNotMatch(JSON.stringify(history),/Занято|Показана занятость|T\d\d:|\d\d:\d\d:/i);
   history.length=0;
  }
  function cleared(){
   assert.equal(selection.textContent,'');assert.deepEqual(choices.children,[]);assert.deepEqual(actions.children,[]);
  }
  async function open(box){
   mail.value=mail.children.find(n=>n.textContent===box.entry.label).value;mail.fire('change');
   first.value=last.value=day;first.fire('input');check();cleared();
   await load.fire();check(box.page);
   assert.deepEqual(choices.children.map(n=>n.textContent),['Группа']);
   return choices.children[0];
  }
  async function publish(box){
   const choice=await open(box);await choice.fire();check(box.full,box.result);
   const [refresh]=actions.children;assert.equal(refresh.textContent,'Обновить период');
   return {choice,refresh,old:[choice,...actions.children]};
  }
  async function inert(buttons,result=unknown){
   const before=bindings;
   for(const button of buttons){await button.fire();check([],result);}
   assert.equal(bindings,before);
  }
  function pending(){assert.deepEqual([status.textContent,list.textContent,daily.textContent],unknown);}
  return {load,check,cleared,open,publish,inert,pending};
 }
 return {A,B,entries,session,controls,ui:controls()};
}

test('Сеанс снимков запросов',async t=>{
 assert.equal(typeof createRequestSnapshotSession,'function','Нет экспорта createRequestSnapshotSession');
 await t.test('Два ящика с общим ключом: исходные привязки и точный FindItem пятым аргументом',async()=>{
  const {A,B,ui,session}=fixture(),first=await ui.publish(A),second=await ui.publish(B);
  await ui.inert(first.old,B.result);
  session.revoke();ui.check();ui.cleared();await ui.inert([...second.old,ui.load]);
 });
 await t.test('review-required не заменяет повторную проверку Read=false после CalendarView',async()=>{
  const {A,ui,session}=fixture(),{refresh}=await ui.publish(A);
  await A.review();A.state.deny=A.state.reads+2;
  const job=refresh.fire();ui.pending();
  await job;ui.check(A.full);session.render();ui.check();
 });
 for(const phase of ['page','view']){
  const title=phase==='page'?'Замена явной привязки исключает вторую страницу':
   'Замена элемента массива до завершения CalendarView исключает вторую identity';
  await t.test(title,async()=>{
   const {A,B,entries,ui,session}=fixture(),{refresh,old}=await ui.publish(A);
   const page=phase==='page',target=page?A.entry:entries,key=page?'binding':0,original=target[key];
   const gate=A.state[phase]={entered:Promise.withResolvers(),release:Promise.withResolvers()};
   const job=(page?ui.load:refresh).fire();
   assert.equal(await Promise.race([gate.entered.promise,job]),true);ui.check(page?A.page:A.view);
   target[key]={...original};
   // Между заменой и ответом нет внешнего render.
   gate.release.resolve();await job;ui.check();ui.cleared();
   target[key]=original;session.render();ui.check();ui.cleared();
   await ui.inert(old);await ui.load.fire();ui.check();ui.cleared();
   await ui.publish(B);await ui.inert(old,B.result);
  });
 }
 await t.test('После rebind исходный readDriver не принимает повторный снимок identity',async()=>{
  const {A,entries,session,controls,ui}=fixture(),{old}=await ui.publish(A);
  A.state.replay=A.state.last;session.rebind(entries);ui.check();ui.cleared();
  const fresh=controls(),choice=await fresh.open(A);
  await fresh.inert([...old,ui.load]);await choice.fire();fresh.check(A.full.slice(0,1));
 });
});
