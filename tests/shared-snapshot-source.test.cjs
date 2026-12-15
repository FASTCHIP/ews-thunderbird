'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedSnapshotSource}=require(resolve('xpi/shared-snapshot-source.js'));
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:3},ownerSmtp='owner@local.invalid',FolderId='private-folder';
const key='private-key',binding={...scope,ownerSmtp,FolderId};
const proof=[['identity',binding],['folder',binding]],steps=[...proof,['calendarView',binding,FolderId,from,to],...proof];
function freeze(value){
 if(value&&typeof value==='object'){
  for(const d of Object.values(Object.getOwnPropertyDescriptors(value)))freeze(d.value);
  Object.freeze(value);
 }
 return value;
}
function folder(read='true'){
 const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
 return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{ResponseClass:'Success',
  ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
}
function view(empty=false){
 const Items=empty?[]:[{CalendarItem:{ItemId:{Id:'private-item'},ParentFolderId:{Id:FolderId},
  Start:start,End:end,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
 return freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',RootFolder:{Items,TotalItemsInView:String(Items.length),
   IncludesLastItemInRange:'true'}}}]});
}
function element(){
 const events=new Map();
 return {ownerDocument:{createElement:element},attrs:{},children:[],value:'',
  setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},click(){return events.get('click')();}};
}
async function setup(){
 const root=element(),trace=[],state={binding,folder,view};
 const driver={binding:k=>k===key?state.binding:null,
  identity(...args){
   trace.push(['identity',...args]);
   return state.identity={...scope,status:'Success',operation:'identity',rows:[{ownerSmtp:state.owner||ownerSmtp,FolderId}]};
  },
  folder(...args){trace.push(['folder',...args]);return state.folder();},
  calendarView(...args){trace.push(['calendarView',...args]);return state.view();}};
 const source=createSharedSnapshotSource(driver);
 const screen=createSharedScreen(root,[{...scope,label:'Ящик',source,driver:{binding:()=>scope,
  page(b,offset){trace.push(['page',b,offset]);return {...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};}}}]);
 const [mail,first,last,load,choices,status,list]=root.children;
 mail.value='0';first.value=last.value=day;screen.render();await load.click();
 a.deepEqual(trace.splice(0),[['page',scope,0]]);
 function check(busy=false,empty=false){
  a.equal(status.textContent,busy?'Занято (UTC). Остальное неизвестно.':empty?'За период событий не получено. Доступность неизвестна.':'Нет данных');
  a.equal(list.textContent,busy?`${start} — ${end}`:'');
  a.doesNotMatch(JSON.stringify(root),/private|@local|свободно/i);
 }
 return {trace,state,driver,screen,check,click:()=>choices.children[0].click()};
}
test('экран: независимая identity, Read до и после просмотра, пустая страница',async()=>{
 for(const [change,count,empty] of [
  [s=>{s.owner='other@local.invalid';},1],[s=>{s.folder=()=>folder('false');},2],
  [s=>{s.view=()=>view(true);},5,true],[s=>{s.view=()=>{s.owner='other@local.invalid';return view();};},4],
  [s=>{s.view=()=>{s.folder=()=>folder('false');return view();};},5]
 ]){
  const f=await setup();await f.click();f.check(true);change(f.state);
  const pending=f.click();f.check();await pending;f.check(false,empty);
  a.deepEqual(f.trace,[...steps,...steps.slice(0,count)]);
 }
});
test('повтор сырой ссылки внутри чтения и при обновлении, включая Promise',async()=>{
 for(const asyncReply of [false,true])for(const count of [2,3,5]){
  const f=await setup(),raw=count===3?view():folder();
  const replay=()=>asyncReply?Promise.resolve(raw):raw;
  if(count===3)f.state.view=replay;
  if(count===2){f.state.folder=()=>{f.state.folder=folder;return replay();};}
  await f.click();f.check(true);
  if(count!==3)f.state.folder=replay;
  const pending=f.click();f.check();await pending;f.check();
  a.deepEqual(f.trace,[...steps,...steps.slice(0,count)]);
 }
});
test('один снимок на обе проверки Read не разрешает первую публикацию',async()=>{
 for(const asyncReply of [false,true]){
  const f=await setup(),raw=folder();
  f.state.folder=()=>asyncReply?Promise.resolve(raw):raw;
  await f.click();f.check();a.deepEqual(f.trace,steps);
 }
});
test('настоящий Promise: без чтения then, отзыв до микрозадачи восстановления',async()=>{
 const f=await setup();let hits=0;
 function answer(raw){
  return Object.defineProperty(Promise.resolve(raw),'then',{get(){hits++;throw Error();}});
 }
 f.state.folder=()=>answer(folder());f.state.view=()=>answer(view());
 await f.click();f.check(true);a.equal(hits,0);
 f.state.view=()=>new Promise(resolve=>queueMicrotask(()=>{
  f.state.binding=null;resolve(view());queueMicrotask(()=>{f.state.binding=binding;});
 }));
 const pending=f.click();f.check();await pending;f.check();
 a.deepEqual(f.trace,[...steps,...steps.slice(0,3)]);
});
test('отзыв и подмена метода снимают публикацию и останавливают поздний ответ',async()=>{
 for(const late of [false,true])for(const revoke of [f=>{f.state.binding=null;},f=>{f.driver.folder=folder;}]){
  const f=await setup();await f.click();f.check(true);
  const gate=Promise.withResolvers(),started=Promise.withResolvers();let pending;
  if(late){f.state.view=()=>{started.resolve();return gate.promise;};pending=f.click();a.equal(await Promise.race([started.promise.then(()=>true),pending.then(()=>false)]),true);}
  revoke(f);f.screen.render();f.check();gate.resolve(view());await pending;f.check();
  a.deepEqual(f.trace,late?[...steps,...steps.slice(0,3)]:steps);
 }
});
test('без вызова геттеров и thenable, без замораживания за драйвер',async()=>{
 let hits=0;function trap(){hits++;throw Error();}
 for(const raw of [{then:trap},{get then(){return trap();}},freeze({...folder(),get ResponseMessages(){return trap();}}),{...folder()}]){
  const f=await setup();f.state.folder=()=>raw;await f.click();f.check();a.deepEqual(f.trace,proof);
 }
 const driver={binding:()=>binding,identity(){},get folder(){return trap();},calendarView(){}};
 a.equal(createSharedSnapshotSource(driver).binding(key),null);a.equal(hits,0);
});

test('смена владельца identity при получении снимка необратима даже до следующей микрозадачи',async()=>{
 for(const field of ['folder','view']){
  const f=await setup();let changed=false,restored=false;
  f.state[field]=()=>new Promise(resolve=>queueMicrotask(()=>{
   const row=f.state.identity.rows[0];
   row.ownerSmtp='wrong@local.invalid';changed=true;
   resolve(field==='folder'?folder():view());
   queueMicrotask(()=>{row.ownerSmtp=ownerSmtp;restored=true;});
  }));
  await f.click();a.equal(changed,true);a.equal(restored,true);f.check();
  a.deepEqual(f.trace,steps.slice(0,field==='folder'?2:3));
 }
});
