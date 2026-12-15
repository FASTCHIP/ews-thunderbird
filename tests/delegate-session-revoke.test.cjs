'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-01',utc=h=>`${day}T${h}:00:00.000Z`;
const ownerSmtp='owner@local.invalid',FolderId='private-folder',key='private-key';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const proof=['identity','folder'],view=[...proof,'calendarView'],full=[...view,...proof];
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
async function fixture(preload=true){
 const history=[],forbidden=[];
 function element(){
  const events=new Map();let text='';
  return {ownerDocument:{createElement:element},children:[],value:'',
   replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){history.push(v);},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   set textContent(v){history.push(v);text=v;},get textContent(){return text;},
   set innerHTML(v){forbidden.push(v);}};
 }
 const traps=Object.fromEntries(['create','update','delete','write','send','sendOnBehalf','delegate'].map(
  name=>[name,()=>forbidden.push(name)]));
 function box(label,readerSmtp,Start,End){
  const scope=Object.freeze({readerSmtp,gen:3}),handle=Object.freeze({...scope,ownerSmtp,FolderId});
  const calls=[],state={folders:0};
  const catalogDriver={...traps,binding:()=>scope,page(b,offset){
   calls.push('page');
   const reply={...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
   if(!state.pageGate||offset)return reply;
   state.entered.resolve(true);return state.pageGate.promise.then(()=>({...reply,complete:false}));
  }};
  const readDriver={...traps,binding:k=>k===key?handle:null,
   identity(){
    calls.push('identity');
    return state.replay||(state.last=freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}}));
   },
   folder(){
    calls.push('folder');
    const EffectiveRights=[['Read',++state.folders===state.deny?'false':'true']];
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(b,folderId,from,to){
    calls.push('calendarView');
    const Items=[{CalendarItem:{ItemId:{Id:'private-item'},ParentFolderId:{Id:FolderId},Start,End,
     IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
    const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(!state.gate)return reply;
    state.entered.resolve(true);return state.gate.promise.then(()=>reply);
   }};
  async function review(){
   const decision=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,
    binding:()=>readDriver.binding(key),now:()=>15,evidence:()=>({actorSmtp:readerSmtp,
     ownerSmtp:'owner@local.invalid',FolderId:'private-folder',calendarPermission:'Editor',
     sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})});
   a.equal(decision,'review-required');
  }
  return {entry:{label,binding:{...scope},catalogDriver,readDriver},state,calls,review,interval:`${Start} — ${End}`};
 }
 const root=element(),A=box('А','a@local.invalid',utc('09'),utc('10')),B=box('Б','b@local.invalid',utc('15'),utc('16'));
 const entries=[A.entry,B.entry],session=createSharedSession(root,entries);
 function choose(box){
  const [mail,first,last,load,buttons]=root.children;
  mail.value=box===A?'0':'1';mail.fire('change');first.value=last.value=day;first.fire('input');
  return {load,buttons};
 }
 async function open(box){
  const {load,buttons}=choose(box);
  await load.fire();await box.review();a.deepEqual(box.calls.splice(0),['page']);
  a.deepEqual(buttons.children.map(n=>n.textContent),['Группа']);return buttons.children[0];
 }
 const choice=preload?await open(A):undefined,[,,,load,buttons,,list,actions]=root.children;
 if(!preload){choose(A);await A.review();}
 async function publish(){
  await choice.fire();a.deepEqual(A.calls.splice(0),full);a.equal(list.textContent,A.interval);
  history.length=0;
 }
 function empty(trace){
  const [,,,,,status,list]=root.children;
  a.deepEqual(A.calls,trace);a.deepEqual(B.calls,[]);a.deepEqual(forbidden,[]);
  a.equal(status.textContent,'Нет данных');a.equal(list.textContent,'');
  a.doesNotMatch(JSON.stringify(history),/Занято|T\d\d:|review-required|private-|@local/i);
 }
 return {A,B,entries,session,choice,load,buttons,list,actions,open,publish,empty,forbidden};
}

for(const field of ['entries[0]','catalogDriver','readDriver'])for(const getter of [false,true]){
 for(const phase of ['до загрузки','во время page','после публикации','во время calendarView']){
  test(`review-required: ${getter?'геттер':'равная замена'} ${field} ${phase}`,async()=>{
   const published=phase==='после публикации'||phase==='во время calendarView';
   const f=await fixture(published),{A,B,session,buttons,actions,load}=f;
   const [target,prop]=field==='entries[0]'?[f.entries,0]:[A.entry,field];
   const original=Object.getOwnPropertyDescriptor(target,prop);
   if(published)await f.publish();
   const refresh=actions.children[0];
   if(published)a.equal(refresh.textContent,'Обновить период');
   const trace=phase==='во время page'?['page']:phase==='во время calendarView'?view:[];
   let job,gate;
   if(trace.length){
    A.state.entered=Promise.withResolvers();
    gate=A.state[published?'gate':'pageGate']=Promise.withResolvers();
    job=(published?refresh:load).fire();
    a.equal(await Promise.race([job,A.state.entered.promise]),true);f.empty(trace);
   }
   if(getter)Object.defineProperty(target,prop,{get(){f.forbidden.push(field);return original.value;}});
   else target[prop]={...original.value};
   if(gate){gate.resolve();await job;}
   else if(!published)await load.fire();
   session.render();f.empty(trace);a.deepEqual(buttons.children,[]);a.deepEqual(actions.children,[]);
   Object.defineProperty(target,prop,original);
   await refresh?.fire();await f.choice?.fire();await load.fire();session.render();
   f.empty(trace);a.deepEqual(buttons.children,[]);a.deepEqual(actions.children,[]);
   const other=await f.open(B);await other.fire();await refresh?.fire();session.render();
   a.deepEqual(A.calls,trace);a.deepEqual(B.calls,full);a.equal(f.list.textContent,B.interval);
   a.deepEqual(f.forbidden,[]);
  });
 }
}

const changes={
 readerSmtp:entry=>{entry.binding.readerSmtp='b@local.invalid';},
 gen:entry=>{entry.binding.gen++;},
 'равная замена':entry=>{entry.binding={...entry.binding};},
 'удаление':entry=>{delete entry.binding;},
 'getter binding':(entry,log)=>Object.defineProperty(entry,'binding',{get(){log.push('binding');}}),
 'getter gen':(entry,log)=>Object.defineProperty(entry.binding,'gen',{get(){log.push('gen');}})
};
for(const [name,change] of Object.entries(changes))for(const pending of [false,true]){
 test(`review-required: ${name} ${pending?'во время calendarView':'после публикации'}`,async()=>{
  const f=await fixture(),{A,B,session,choice,buttons}=f;
  await f.publish();
  if(pending){
   A.state.entered=Promise.withResolvers();A.state.gate=Promise.withResolvers();
   const job=choice.fire();a.equal(await Promise.race([job,A.state.entered.promise]),true);
   f.empty(view);change(A.entry,f.forbidden);
   // Без внешнего render до ответа: проверка нужна в самом чтении.
   A.state.gate.resolve();await job;
  }else change(A.entry,f.forbidden);
  session.render();f.empty(pending?view:[]);a.deepEqual(buttons.children,[]);
  await choice.fire();session.render();f.empty(pending?view:[]);
  const other=await f.open(B);await other.fire();await choice.fire();session.render();
  a.deepEqual(A.calls,pending?view:[]);a.deepEqual(B.calls,full);a.equal(f.list.textContent,B.interval);
  a.deepEqual(f.forbidden,[]);
 });
}
for(const pass of [1,2])test(`review-required без Read на GetFolder №${pass}: первое и повторное чтение`,async()=>{
 for(const repeat of [false,true]){
  const f=await fixture();
  if(repeat)await f.publish();
  f.A.state.deny=f.A.state.folders+pass;
  await f.choice.fire();f.session.render();f.empty(pass===1?proof:full);
 }
});
test('повторная привязка того же драйвера не разрешает повтор снимка identity',async()=>{
 const f=await fixture();await f.publish();f.A.state.replay=f.A.state.last;
 f.session.rebind(f.entries);const fresh=await f.open(f.A);await fresh.fire();f.session.render();
 f.empty(['identity']);a.equal(f.list.textContent,'');
});
