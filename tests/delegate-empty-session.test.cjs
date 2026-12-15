'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const empty='За период событий не получено. Доступность неизвестна.';
const reads=['identity','folder','calendarView','identity','folder'];
const ownerSmtp='owner@local.invalid',FolderId='calendar',day='2026-03-01';
const Start=`${day}T09:00:00.000Z`,End=`${day}T10:00:00.000Z`;
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object')Object.values(value).forEach(freeze);
 return Object.freeze(value);
}

async function fixture(){
 const calls=[],history=[],state={};
 function element(){
  const handlers={};let text='';
  return {ownerDocument:{createElement:element},children:[],value:'',
   replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){history.push(v);},
   addEventListener(k,f){handlers[k]=f;},fire(k='click'){return handlers[k]();},
   set textContent(v){text=v;history.push(v);},get textContent(){return text;}};
 }
 function box(label,readerSmtp){
  const scope={readerSmtp,gen:1},handle={...scope,ownerSmtp,FolderId};
  const record=name=>calls.push(label==='А'?name:`Б:${name}`);
  const catalogDriver={binding:()=>scope,page(b,offset){
   record('page');return {...scope,offset,complete:true,rows:[{key:'k',label:'Группа',ownerSmtp,FolderId}]};
  }};
  const readDriver={binding:key=>key==='k'?handle:null,
   identity(){
    const owner=record('identity')===state.swap?'other@local.invalid':ownerSmtp;
    return freeze({...scope,status:'Success',identity:{ownerSmtp:owner,FolderId}});
   },
   folder(){
    const right=record('folder')===state.deny?state.right:['Read','true'];
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[right]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(b,folderId,from,to){
    record('calendarView');
    const Items=state.empty?[]:[{CalendarItem:{ItemId:{Id:'old'},ParentFolderId:{Id:FolderId},
     Start,End,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
    const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true',...state.page};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(!state.gate)return reply;
    state.entered.resolve(true);return state.gate.promise.then(()=>reply);
   }};
  return {label,binding:{...scope},catalogDriver,readDriver};
 }
 const root=element(),entry=box('А','a@local.invalid');
 const session=createSharedSession(root,[entry,box('Б','b@local.invalid')]);
 const [mail,first,last,load,buttons,status,list,actions]=root.children;
 mail.value='0';mail.fire('change');first.value=last.value=day;first.fire('input');
 await load.fire();a.deepEqual(calls.splice(0),['page']);
 await buttons.children[0].fire();a.deepEqual(calls.splice(0),reads);
 a.equal(list.textContent,`${Start} — ${End}`);
 const actorSmtp=entry.binding.readerSmtp;
 a.equal(await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>entry.readDriver.binding('k'),now:()=>15,
  evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
   validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 state.empty=true;history.length=0;
 function check(stop,expected='Нет данных'){
  session.render();
  a.equal(list.textContent,'');a.doesNotMatch(history.join('\n'),/свобод|Занято|T\d\d:/i);
  if(expected!==empty)a.doesNotMatch(history.join('\n'),/За период событий не получено/);
  a.deepEqual(calls,reads.slice(0,stop));a.equal(status.textContent,expected);
 }
 return {state,entry,mail,check,refresh:()=>actions.children[0].fire()};
}

test('Пустой CalendarView: только после повторной проверки владельца и Read',async()=>{
 const f=await fixture();await f.refresh();f.check(5,empty);
});

for(const [phase,index] of [['до страницы',1],['после страницы',4]]){
 test(`Подмена владельца ${phase}`,async()=>{
  const f=await fixture();f.state.swap=index;await f.refresh();f.check(index);
 });
 for(const [name,right] of [['отозван',['Read','false']],['отсутствует',['Modify','true']]]){
  test(`review-required: Read ${name} ${phase}`,async()=>{
   const f=await fixture();f.state.deny=index+1;f.state.right=right;
   await f.refresh();f.check(index+1);
  });
 }
}
for(const page of [{IncludesLastItemInRange:'false'},{TotalItemsInView:'1'}]){
 test(`Неполная пустая страница: ${Object.keys(page)[0]}`,async()=>{
  const f=await fixture();f.state.page=page;await f.refresh();f.check(3);
 });
}
for(const change of ['замена привязки','смена ящика']){
 test(`Поздний пустой ответ: ${change}`,async()=>{
  const f=await fixture(),{state,mail,entry}=f;
  state.entered=Promise.withResolvers();state.gate=Promise.withResolvers();
  const job=f.refresh();a.equal(await Promise.race([job,state.entered.promise]),true);f.check(3);
  if(change==='замена привязки')entry.binding={...entry.binding};
  else{mail.value='1';mail.fire('change');}
  state.gate.resolve();await job;f.check(3);
 });
}
