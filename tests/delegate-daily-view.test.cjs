'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const ownerSmtp='owner@local.invalid',FolderId='private-folder',key='private-key';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const from='2024-02-28T00:00:00.000Z',to='2024-03-02T00:00:00.000Z';
const proof=['identity','GetFolder'];
const reads=[...proof,['CalendarView',FolderId,from,to],...proof];
// Оба списка видят только объединённые интервалы shared-view, не границы отдельных событий.
const rows=[
 ['2024-03-01T22:30:00.001Z','2024-03-03T03:00:00.000Z','OOF'],
 ['2024-03-01T01:02:03.456Z','2024-03-01T02:00:00.000Z','Tentative'],
 ['2024-02-27T20:00:00.000Z','2024-02-28T08:00:00.000Z','Busy'],
 ['2024-02-28T23:59:59.999Z','2024-03-01T01:02:03.456Z','Busy'],
 ['2024-03-01T01:30:00.000Z','2024-03-01T03:00:00.000Z','Busy']
];
const intervals=[
 '2024-02-28T00:00:00.000Z — 2024-02-28T08:00:00.000Z',
 '2024-02-28T23:59:59.999Z — 2024-03-01T03:00:00.000Z',
 '2024-03-01T22:30:00.001Z — 2024-03-02T00:00:00.000Z'
].join('\n');
const daily=[
 '2024-02-28 00:00:00.000 — 08:00:00.000',
 '2024-02-28 23:59:59.999 — 24:00:00.000',
 '2024-02-29 00:00:00.000 — 24:00:00.000',
 '2024-03-01 00:00:00.000 — 03:00:00.000',
 '2024-03-01 22:30:00.001 — 24:00:00.000'
].join('\n');
function freeze(value){
 if(value&&typeof value==='object')Object.values(value).forEach(freeze);
 return Object.freeze(value);
}
async function fixture(){
 const history=[],calls=[],atRead=[],state={rows};
 function element(tag){
  let text='';
  return {tag,children:[],attrs:{},events:{},value:'',ownerDocument:{createElement:element},
   replaceChildren(...nodes){this.children=nodes;},
   setAttribute(k,v){this.attrs[k]=v;history.push(v);},
   addEventListener(k,fn){this.events[k]=fn;},
   get textContent(){return text;},set textContent(v){text=v;history.push(v);},
   set innerHTML(v){calls.push(['innerHTML',v]);}};
 }
 const root=element('div');
 function box(label,readerSmtp){
  const scope={readerSmtp,gen:1},handle={...scope,ownerSmtp,FolderId};
  function record(op){
   atRead.push([root.children[6].textContent,root.children[9]?.textContent]);
   calls.push([label,op]);
  }
  const traps=Object.fromEntries(['getItem','details','delegate','sendOnBehalf','send','write','create','update','delete']
   .map(name=>[name,()=>record(name)]));
  const catalogDriver={...traps,binding:()=>scope,page(b,offset){
   record('каталог');
   return {...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
  }};
  const readDriver={...traps,binding:k=>k===key?handle:null,
   identity(){
    record('identity');return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
   },
   folder(){
    record('GetFolder');
    const read=state.deny===calls.length?'false':'true';
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(b,folderId,from,to){
    record(['CalendarView',folderId,from,to]);
    const Items=state.rows.map(([Start,End,LegacyFreeBusyStatus],i)=>({CalendarItem:{
     ItemId:{Id:`private-item-${i}`},ParentFolderId:{Id:FolderId},Start,End,LegacyFreeBusyStatus,IsCancelled:'false'}}));
    const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(!state.gate)return reply;
    state.entered.resolve(true);return state.gate.promise.then(()=>reply);
   }};
  return {label,binding:{...scope},catalogDriver,readDriver};
 }
 const A=box('А','a@local.invalid'),B=box('Б','b@local.invalid');
 const session=createSharedSession(root,[A,B]);
 const [mail,first,last,load,choices,status,list,actions]=root.children;
 mail.value='0';first.value='2024-02-28';last.value='2024-03-01';mail.events.change();
 await load.events.click();
 // Отдельное синтетическое свидетельство политики не передаётся в сеанс.
 const decision=await policy.recheck('a@local.invalid',ownerSmtp,FolderId,{
  binding:()=>A.readDriver.binding(key),now:()=>15,
  evidence:()=>({actorSmtp:'a@local.invalid',ownerSmtp:'owner@local.invalid',FolderId:'private-folder',
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 });
 assert.equal(decision,'review-required');
 assert.deepEqual(calls,[['А','каталог']]);
 const select=choices.children[0].events.click;
 await select();
 function trace(ops){
  assert.deepEqual(calls,ops.map(op=>['А',op]));
  assert.doesNotMatch(history.join('\n'),/private-|@local|review-required|Editor|sendOnBehalf|Busy|Tentative|OOF|свобод|\bfree\b/i);
 }
 trace(['каталог',...reads]);
 assert.equal(status.textContent,'Занято (UTC). Остальное неизвестно.');
 assert.equal(list.textContent,intervals);
 assert.equal(actions.children[0].textContent,'Обновить период');
 const refresh=actions.children[0].events.click;
 function days(){
  const node=root.children[9];
  assert.ok(node,'После успешного чтения отсутствует root.children[9]');
  assert.equal(node.tag,'pre');assert.equal(node.attrs['aria-label'],'Интервалы по дням (UTC)');
  return node;
 }
 function published(expected=['каталог',...reads]){
  trace(expected);
  const node=days();assert.equal(node.textContent,daily);
  assert.ok(history.includes(daily));
  for(const text of history)if(/\d\d:\d\d/.test(text))assert.ok(text===intervals||text===daily,text);
  assert.deepEqual(atRead,calls.map(()=>['','']));
  calls.length=history.length=atRead.length=0;
  return node;
 }
 function cleared(ops,expected='Нет данных'){
  trace(ops);
  assert.deepEqual(atRead,calls.map(()=>['','']));
  assert.equal(root.children[5].textContent,expected);
  assert.equal(root.children[6].textContent,'');assert.equal(days().textContent,'');
  assert.doesNotMatch(history.join('\n'),/\d\d:\d\d|Занято \(UTC\)|Показана занятость/i);
  if(expected==='Нет данных')assert.doesNotMatch(history.join('\n'),/событий не получено/i);
 }
 return {A,session,mail,list,select,refresh,state,published,cleared};
}

test('Контроль review-required: старый список UTC и ровно одно чтение CalendarView',async()=>{
 await fixture();
});
test('Дни UTC: отсечение, високосная полночь, миллисекунды и отдельные сегменты без деталей',async()=>{
 const f=await fixture();f.published();
 f.session.render();f.published([]);
 // Та же занятость одним событием вместо трёх: различий на экране быть не может.
 f.state.rows=[rows[0],rows[2],[rows[3][0],rows[4][1],'Busy']];
 await f.refresh();f.published(reads);
});
for(const reason of ['отзыв привязки','revoke'])test(`${reason} после публикации очищает оба представления`,async()=>{
 const f=await fixture(),old=f.published();
 if(reason==='revoke')f.session.revoke();
 else{f.A.binding.gen++;f.session.render();}
 assert.equal(f.list.textContent,'');assert.equal(old.textContent,'');f.cleared([]);
 await f.refresh();await f.select();f.session.render();f.cleared([]);
});
for(const stop of [2,5])test(`Повтор: запрет Read ${stop===2?'до':'после'} CalendarView`,async()=>{
 const f=await fixture(),old=f.published();f.state.deny=stop;
 const job=f.refresh();
 assert.equal(f.list.textContent,'');assert.equal(old.textContent,'');
 await job;f.cleared(reads.slice(0,stop));f.session.render();f.cleared(reads.slice(0,stop));
});
test('Пустой ответ не означает свободу',async()=>{
 const f=await fixture();f.published();f.state.rows=[];
 await f.refresh();f.cleared(reads,'За период событий не получено. Доступность неизвестна.');
});
for(const reason of ['смена ящика','revoke'])test(`${reason} во время следующего CalendarView: поздний ответ не виден`,async()=>{
 const f=await fixture(),old=f.published(),prefix=reads.slice(0,3);
 f.state.rows=[['2024-02-29T11:11:11.111Z','2024-02-29T12:12:12.222Z','Busy']];
 f.state.gate=Promise.withResolvers();f.state.entered=Promise.withResolvers();
 const job=f.refresh();
 assert.equal(await Promise.race([job,f.state.entered.promise]),true);f.cleared(prefix);
 if(reason==='revoke')f.session.revoke();
 else{f.mail.value='1';f.mail.events.change();}
 f.cleared(prefix);f.state.gate.resolve();await job;f.cleared(prefix);
 await f.select();await f.refresh();f.session.render();f.cleared(prefix);
 assert.equal(f.list.textContent,'');assert.equal(old.textContent,'');
});
