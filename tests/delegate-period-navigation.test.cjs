'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const ownerSmtp='owner@local.invalid',FolderId='calendar';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const refresh='Обновить период',previous='Предыдущий период',next='Следующий период';
const empty='За период событий не получено. Доступность неизвестна.';
const unknown='Нет данных';
// Первая и последняя даты на экране, затем исключающая граница CalendarView.
const initial=['2024-02-28','2024-03-01','2024-03-02'];
const before=['2024-02-25','2024-02-27','2024-02-28'];
const after=['2024-03-02','2024-03-04','2024-03-05'];
const utc=day=>day+'T00:00:00.000Z';
function reads(box,[first,,end]){
 const proof=[[box,'identity'],[box,'GetFolder']];
 return [...proof,[box,'CalendarView',FolderId,utc(first),utc(end)],...proof];
}
function freeze(value){
 if(value&&typeof value==='object')Object.values(value).forEach(freeze);
 return Object.freeze(value);
}
function button(container,label){
 const nodes=container.children.filter(node=>node.textContent===label);
 assert.equal(nodes.length,1,`Ожидалась одна кнопка «${label}»`);
 const [node]=nodes;
 assert.equal(node.tag,'button');assert.equal(node.type,'button');
 assert.ok(!node.disabled);assert.equal(typeof node.handlers.click,'function');
 return node;
}

async function fixture(){
 const calls=[],history=[],atRead=[],state={};
 function element(tag){
  let text='';
  return {tag,ownerDocument:{createElement:element},children:[],handlers:{},value:'',
   replaceChildren(...nodes){this.children=nodes;},setAttribute(){},
   addEventListener(name,fn){this.handlers[name]=fn;},
   get textContent(){return text;},set textContent(value){text=value;history.push(value);}};
 }
 const root=element('div');
 function record(label,operation,...args){
  atRead.push(root.children[6].textContent);
  return calls.push([label,operation,...args]);
 }
 function box(label,readerSmtp){
  const scope={readerSmtp,gen:1},handle={...scope,ownerSmtp,FolderId};
  const catalogDriver={binding:()=>scope,page(b,offset){
   record(label,'каталог');
   return {...scope,offset,complete:true,rows:[{key:'group',label:'Группа',ownerSmtp,FolderId}]};
  }};
  const readDriver={binding:key=>key==='group'?handle:null,
   identity(){
    const owner=record(label,'identity')===state.swap?'other@local.invalid':ownerSmtp;
    return freeze({...scope,status:'Success',identity:{ownerSmtp:owner,FolderId}});
   },
   folder(){
    const read=record(label,'GetFolder')===state.deny?'false':'true';
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(b,folderId,from,to){
    record(label,'CalendarView',folderId,from,to);
    const Items=state.empty?[]:[{CalendarItem:{ItemId:{Id:'busy'},ParentFolderId:{Id:FolderId},
     Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
    const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(state.gate){state.entered.resolve(true);return state.gate.promise.then(()=>reply);}
    return reply;
   }};
  return {label,binding:{...scope},catalogDriver,readDriver};
 }
 const entry=box('А','a@local.invalid');
 const session=createSharedSession(root,[entry,box('Б','b@local.invalid')]);
 const [mail,first,last,load,calendars,status,list,actions,selection]=root.children;
 [first.value,last.value]=initial;mail.value='0';mail.handlers.change();
 await load.handlers.click();
 await button(calendars,'Группа').handlers.click();
 assert.deepEqual(calls,[['А','каталог'],...reads('А',initial)]);
 const old=`${utc(initial[0])} — ${utc(initial[2])}`;
 assert.equal(list.textContent,old);
 const actorSmtp=entry.binding.readerSmtp;
 assert.equal(await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>entry.readDriver.binding('group'),now:()=>15,
  evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
   validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 calls.length=history.length=atRead.length=0;
 function handler(label){
  const update=button(actions,refresh),node=button(actions,label);
  if(label!==refresh)assert.ok(actions.children.indexOf(node)>actions.children.indexOf(update));
  return node.handlers.click;
 }
 function check(expected,result=unknown,interval=''){
  session.render();
  assert.deepEqual(calls,expected);
  assert.ok(atRead.every(text=>text===''),'Старый интервал виден при чтении');
  assert.ok(!history.some(text=>text.includes(old)),'Повторная публикация старого интервала');
  if(result!==empty)assert.doesNotMatch(history.join('\n'),/За период событий не получено|свобод/i);
  if(!interval)assert.doesNotMatch(history.join('\n'),/T\d\d:|Занято/i);
  assert.equal(root.children[5].textContent,result);assert.equal(root.children[6].textContent,interval);
 }
 function start(click){
  const job=click();
  assert.equal(list.textContent,'');assert.equal(status.textContent,unknown);
  return job;
 }
 function selected(period){
  assert.equal(mail.value,'0');assert.deepEqual([first.value,last.value],period.slice(0,2));
  assert.ok(selection.textContent.includes(`«Группа». Период (UTC): ${period[0]} — ${period[1]} включительно.`));
 }
 return {root,session,state,mail,check,start,handler,selected};
}

test('Контроль: «Обновить период» подтверждает пустую страницу после двух GetFolder',async()=>{
 const f=await fixture();f.state.empty=true;
 await f.start(f.handler(refresh));f.check(reads('А',initial),empty);f.selected(initial);
});

for(const [label,period] of [[previous,before],[next,after]]){
 test(`${label}: один шаг на три дня UTC без перезагрузки каталога`,async()=>{
  const f=await fixture();
  await f.start(f.handler(label));
  f.check(reads('А',period),'Занято (UTC). Остальное неизвестно.',`${utc(period[0])} — ${utc(period[2])}`);
  f.selected(period);
 });
}

for(const [reason,field,stop] of [['подмена владельца','swap',1],['отзыв Read','deny',2],
 ['подмена владельца','swap',4],['отзыв Read','deny',5]]){
 test(`review-required: ${reason} ${stop<3?'до':'после'} CalendarView`,async()=>{
  const f=await fixture();f.state.empty=true;f.state[field]=stop;
  await f.start(f.handler(next));f.check(reads('А',after).slice(0,stop));
 });
}

for(const revoke of [false,true]){
 test(`Поздний CalendarView и сохранённый обработчик после ${revoke?'revoke':'смены ящика'}`,async()=>{
  const f=await fixture(),{state,mail,root}=f;
  state.empty=true;state.entered=Promise.withResolvers();state.gate=Promise.withResolvers();
  const saved=f.handler(next),click=f.handler(previous),job=f.start(click);
  assert.equal(await Promise.race([state.entered.promise,job]),true);
  const prefix=reads('А',before).slice(0,3);
  f.check(prefix);
  if(revoke)f.session.revoke();
  else{mail.value='1';mail.handlers.change();}
  const fields=()=>root.children.slice(0,3).map(node=>node.value);
  const values=fields();
  assert.equal(values[0],revoke?'':'1');
  assert.equal(root.children[7].children.length,0);
  state.gate.resolve();await job;f.check(prefix);
  for(const stale of [saved,click]){
   await stale();f.check(prefix);assert.deepEqual(fields(),values);
   assert.equal(root.children[7].children.length,0);assert.equal(root.children[8].textContent,'');
  }
 });
}
