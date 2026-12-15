'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {getFolderReply}=require(resolve('xpi/shared-get-folder.js'));
const {calendarViewReply}=require(resolve('xpi/shared-calendar-view.js'));
const {recheck}=require(resolve('xpi/delegate-policy.js'));

const A={readerSmtp:'a@example.invalid',gen:31},B={readerSmtp:'b@example.invalid',gen:32};
const again={readerSmtp:'a@example.invalid',gen:33};
const key='private-key',ownerSmtp='owner@example.invalid',FolderId='private-folder';
const day='2026-04-10',utc=h=>`${day}T${h}:00:00.000Z`;
const from=utc('00'),to='2026-04-11T00:00:00.000Z';
const morning=[['08','09']],noon=[['11','12']],evening=[['15','16'],['18','19']];
const days=slots=>slots.map(([s,e])=>`${day} ${s}:00:00.000 — ${e}:00:00.000`).join('\n');
const text=slots=>slots.map(([s,e])=>`${utc(s)} — ${utc(e)}`).join('\n');
const proof=['identity','folder'],pending=[...proof,'calendarView'],full=[...pending,...proof];

function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
// Снимки не используют аргументы вызова драйвера или результаты соседних чтений.
function identity(scope){
 return {...scope,operation:'identity',status:'Success',rows:[{ownerSmtp,FolderId}]};
}
function folder(scope,read){
 const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',
  EffectiveRights:[['Read',read],['Modify','true'],['ViewPrivateItems','true']]};
 return getFolderReply(freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]}));
}
function view(scope,slots){
 const Items=slots.map(([s,e],i)=>({CalendarItem:{ItemId:{Id:`private-item-${i}`},
  ParentFolderId:{Id:FolderId},Start:utc(s),End:utc(e),IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}));
 return calendarViewReply(freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',RootFolder:{Items,TotalItemsInView:String(Items.length),
   IncludesLastItemInRange:'true'}}}]}));
}
function fixture(){
 const history=[],calls=[],writes=[];
 const traps=Object.fromEntries(['write','send','sendOnBehalf','create','update','delete','createItem','updateItem','deleteItem','sendItem']
  .map(name=>[name,()=>writes.push(name)]));
 function createElement(tag){
  const events=new Map();let value='',content='';
  return {ownerDocument:{createElement},children:[],replaceChildren(...nodes){this.children=nodes;},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   setAttribute(k,v){history.push([tag,k,v]);if(tag==='pre'&&k==='aria-label'&&v==='Интервалы по дням (UTC)')tag='daily';},set innerHTML(v){writes.push(['innerHTML',v]);},
   get value(){return value;},set value(v){value=v;history.push([tag,'value',v]);},
   get textContent(){return content;},set textContent(v){content=v;history.push([tag,'text',v]);}};
 }
 const root=createElement('div');let screen;
 function checkReads(scope,ops){
  const handle={...scope,ownerSmtp,FolderId};
  a.deepEqual(calls.splice(0),ops.map(op=>{
   if(op==='page')return [op,scope,0];
   if(op==='calendarView')return [op,handle,FolderId,from,to];
   return [op,handle];
  }));
  a.deepEqual(writes,[]);
  a.doesNotMatch(JSON.stringify(history),/private-|@example|review-required|sendOnBehalf|Editor|ViewPrivateItems|свободно/i);
 }
 async function open(scope){
  const raw={...scope,ownerSmtp,FolderId},queue=[];
  const driver={...traps,binding:()=>scope,page(...args){
   calls.push(['page',...args]);
   return {...scope,offset:0,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
  }};
  const read=op=>(...args)=>{calls.push([op,...args]);return queue.shift()();};
  const source=createSharedSource({...traps,binding:k=>k===key?raw:null,
   identity:read('identity'),folder:read('folder'),calendarView:read('calendarView')});
  const boxes=[{...scope,label:'Ящик',driver,source}];
  if(screen)screen.rebind(boxes);else screen=createSharedScreen(root,boxes);
  const [mail,first,last,load,buttons,status,list,,,daily]=root.children;
  function check(ops=[],slots=[]){
   checkReads(scope,ops);
   a.equal(list.textContent,text(slots));a.equal(daily.textContent,days(slots));
   a.equal(status.textContent,slots.length?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  }
  check();a.equal(mail.value,'');a.equal(mail.children[1].textContent,'Ящик');
  mail.value=mail.children[1].value;mail.fire('change');
  first.value=last.value=day;first.fire('input');await load.fire();check(['page']);
  a.deepEqual(buttons.children.map(n=>n.textContent),['Группа']);
  const choice=buttons.children[0];
  async function review(actorSmtp,decision,revoke=false){
   let n=0;
   const result=await recheck(scope.readerSmtp,ownerSmtp,FolderId,{...traps,now:()=>15,
    binding:()=>source.binding(key),evidence(...args){
     calls.push(['evidence',...args]);n++;
     return {actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
      validFromMs:10,expiresAtMs:20,revoked:revoke&&n===2};
    }});
   a.equal(result,decision);
   checkReads(scope,actorSmtp===scope.readerSmtp?['evidence','evidence']:['evidence']);
  }
  function select(slots,{before='true',after='true',gate,identityScope=scope,folderScope=scope,viewScope=scope}={}){
   queue.length=0;
   const firstFolder=folder(folderScope,before),secondFolder=folder(scope,after),page=view(viewScope,slots);
   a.ok(firstFolder&&secondFolder&&page);
   queue.push(()=>identity(identityScope),()=>firstFolder,()=>{
    if(!gate)return page;
    gate.entered.resolve(true);return gate.release.promise.then(()=>page);
   },()=>identity(scope),()=>secondFolder);
   return choice.fire();
  }
  return {choice,select,review,check,list,status};
 }
 return {root,open,history,render:()=>screen.render()};
}

test('A→B→A: смена делегата, отзыв доказательства и Read до и после CalendarView',async()=>{
 const f=fixture(),old=await f.open(A);
 await old.review(A.readerSmtp,'review-required');await old.select(morning);old.check(full,morning);
 const mark=f.history.length,b=await f.open(B);
 old.check();await b.review(A.readerSmtp,'denied');await b.review(B.readerSmtp,'review-required');
 await b.select(noon,{before:'false'});b.check(proof);
 const fresh=await f.open(again);
 await fresh.review(B.readerSmtp,'denied');await fresh.review(A.readerSmtp,'denied',true);
 await fresh.review(A.readerSmtp,'review-required');
 await old.choice.fire();await b.choice.fire();fresh.check();
 await fresh.select(evening,{after:'false'});fresh.check(full);f.render();fresh.check();
 a.doesNotMatch(JSON.stringify(f.history.slice(mark)),/[T ]\d\d:|Занято/);
});

test('A→B→A: каждый ответ отдельно проверяется по читателю и поколению',async()=>{
 const f=fixture();await f.open(A);await f.open(B);const fresh=await f.open(again);
 await fresh.review(A.readerSmtp,'review-required');
 for(const stale of [A,{...B,gen:again.gen}]){
  await fresh.select(morning,{identityScope:stale});fresh.check(['identity']);
  await fresh.select(morning,{folderScope:stale});fresh.check(proof);
  await fresh.select(morning,{viewScope:stale});fresh.check(pending);
 }
 a.doesNotMatch(JSON.stringify(f.history),/[T ]\d\d:|Занято/);
});

for(const back of [false,true])test(`поздний CalendarView при обновлении A→B${back?'→A':''} не меняет новый набор`,async()=>{
 const f=fixture(),old=await f.open(A);
 await old.review(A.readerSmtp,'review-required');await old.select(morning);old.check(full,morning);
 const gate={entered:Promise.withResolvers(),release:Promise.withResolvers()};
 const mark=f.history.length,job=old.select(morning,{gate});
 a.equal(old.list.textContent,'');a.equal(await Promise.race([gate.entered.promise,job]),true);old.check(pending);
 const b=await f.open(B);await b.review(B.readerSmtp,'review-required');
 await b.select(noon);b.check(full,noon);
 let current=b,slots=noon;
 if(back){
  current=await f.open(again);b.check();slots=evening;
  await current.review(A.readerSmtp,'review-required');await current.select(slots);current.check(full,slots);
 }
 const published=f.history.length;
 gate.release.resolve();await job;
 current.check([],slots);old.check();f.render();current.check([],slots);
 a.equal(f.root.children[6],current.list);
 // До запуска обновления обработчик может перерисовать ещё действующий выбор.
 const changes=f.history.slice(mark);
 const cleared=changes.findIndex(([tag,k,v])=>tag==='pre'&&k==='text'&&v==='');
 a.notEqual(cleared,-1);
 for(const [tag,k,v] of changes.slice(0,cleared))if(k==='text'&&['pre','daily'].includes(tag))a.equal(v,tag==='pre'?text(morning):days(morning));
 a.doesNotMatch(JSON.stringify(changes.slice(cleared)),/[T ]08:|[T ]09:/);
 for(const [tag,k,v] of f.history.slice(published))if(k==='text'&&['pre','daily'].includes(tag))a.equal(v,tag==='pre'?text(slots):days(slots));
});
