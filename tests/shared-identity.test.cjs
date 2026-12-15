'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedIdentitySource}=require(resolve('xpi/shared-snapshot-source.js'));
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:3},ownerSmtp='owner@local.invalid',FolderId='private-folder';
const key='private-key',binding={...scope,ownerSmtp,FolderId};
const proof=[['identity',binding],['folder',binding]],steps=[...proof,['calendarView',binding,FolderId,from,to],...proof];
const freeze=Object.freeze;
function identity(fields={},outer={}){
 return freeze({...scope,status:'Success',identity:freeze({ownerSmtp,FolderId,...fields}),...outer});
}
function snapshot(value){
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))snapshot(child);
  freeze(value);
 }
 return value;
}
function folder(read){
 const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
 return snapshot({...scope,ResponseMessages:[{GetFolderResponseMessage:{ResponseClass:'Success',
  ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
}
function view(){
 const Items=[{CalendarItem:{ItemId:{Id:'private-item'},ParentFolderId:{Id:FolderId},
  Start:start,End:end,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
 return snapshot({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',RootFolder:{Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'}}}]});
}
function element(){
 const events=new Map();
 return {ownerDocument:{createElement:element},attrs:{},children:[],value:'',
  setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},click(){return events.get('click')();}};
}
async function setup(){
 const root=element(),trace=[],state={binding,identity,read:'true'};
 const source=createSharedIdentitySource({binding:k=>k===key?state.binding:null,
  identity(...args){trace.push(['identity',...args]);return state.identity();},
  folder(...args){trace.push(['folder',...args]);return folder(state.read);},
  calendarView(...args){trace.push(['calendarView',...args]);return view();}});
 const screen=createSharedScreen(root,[{...scope,label:'Ящик',source,driver:{binding:()=>scope,
  page(b,offset){trace.push(['page',b,offset]);return {...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};}}}]);
 const [mail,first,last,load,choices,status,list]=root.children;
 mail.value='0';first.value=last.value=day;screen.render();await load.click();
 a.deepEqual(trace.splice(0),[['page',scope,0]]);
 function check(busy=false){
  a.equal(status.textContent,busy?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  a.equal(list.textContent,busy?`${start} — ${end}`:'');
  a.doesNotMatch(JSON.stringify(root),/private|@local|свободно/i);
 }
 async function refresh(count){
  const pending=choices.children[0].click();check();await pending;check(count===undefined);
  a.deepEqual(trace.splice(0),steps.slice(0,count));
 }
 return {state,refresh};
}
test('экран: пять чтений, несовпадение на каждой из двух проверок identity, отзыв Read',async()=>{
 for(const count of [1,4])for(const bad of [()=>identity({ownerSmtp:'other@local.invalid'}),
  ()=>identity({FolderId:'other'}),()=>identity({},{gen:4}),()=>identity({},{readerSmtp:'other@local.invalid'})]){
  const {state,refresh}=await setup();await refresh();
  state.identity=count===1?bad:()=>{state.identity=bad;return identity();};
  await refresh(count);
 }
 const {state,refresh}=await setup();await refresh();
 state.identity=()=>{state.identity=()=>{state.read='false';return identity();};return identity();};
 await refresh(5);
});
test('повтор сырого ответа внутри чтения и при обновлении',async()=>{
 for(const nested of [false,true])for(const deferred of [false,true])for(const count of [1,4]){
  const {state,refresh}=await setup(),raw=identity(),replay=()=>{
   const answer=nested?freeze({...raw}):raw;
   return deferred?Promise.resolve(answer):answer;
  };
  if(count===1)state.identity=()=>{state.identity=identity;return replay();};
  await refresh();state.identity=replay;await refresh(count);
 }
});
test('отзыв в первой реакции Promise до восстановления binding, без чтения then',async()=>{
 for(const count of [1,4]){
  const {state,refresh}=await setup();let hits=0;
  state.identity=()=>Object.defineProperty(Promise.resolve(identity()),'then',{get(){hits++;throw Error();}});
  await refresh();a.equal(hits,0);
  const revoke=()=>new Promise(resolve=>queueMicrotask(()=>{
   state.binding=null;resolve(identity());queueMicrotask(()=>{state.binding=binding;});
  }));
  state.identity=count===1?revoke:()=>{state.identity=revoke;return identity();};
  await refresh(count);a.equal(state.binding,binding);
 }
});
test('только собственные замороженные данные, без старого конверта, ловушек и подстановок',async()=>{
 const {identityReply}=require(resolve('xpi/shared-identity.js'));
 const raw=identity(),reply=identityReply(raw);
 a.deepEqual(reply,{...scope,status:'Success',operation:'identity',rows:[{ownerSmtp,FolderId}]});
 a.notEqual(reply.rows[0],raw.identity);
 for(const part of [reply,reply.rows,reply.rows[0]])a.ok(Object.isFrozen(part));
 let hits=0;function trap(){hits++;throw Error();}
 const traps={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap,has:trap};
 const {state,refresh}=await setup();
 for(const bad of [reply,freeze({...binding}),folder('true'),{...raw},freeze({...raw,identity:{...raw.identity}}),
  identity({},{status:'Error'}),identity({},{readerSmtp:'bad'}),identity({},{gen:-1}),identity({},{gen:1.5}),
  identity({ownerSmtp:'a..b@local.invalid'}),identity({FolderId:'a b'}),identity({FolderId:'x'.repeat(1025)}),
  identity({label:'Группа'}),identity({},{[Symbol()]:1}),freeze({...raw,identity:freeze({FolderId})}),
  freeze({...raw,get then(){return trap();}}),freeze({...raw,get identity(){return trap();}}),
  freeze({...raw,identity:freeze({get ownerSmtp(){return trap();},FolderId})}),
  new Proxy(raw,traps),freeze({...raw,identity:new Proxy(raw.identity,traps)})]){
  a.equal(identityReply(bad),null);state.identity=()=>bad;await refresh(1);
 }
 a.equal(hits,0);
});
