'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-01',ownerSmtp='owner@local.invalid',FolderId='private-folder';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const proof=['identity','GetFolder'],pending=[...proof,'CalendarView'],full=[...pending,...proof];
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
function element(tag){
 const events=new Map(),history=[],attrs={};let text='';
 return {tag,attrs,history,children:[],value:'',ownerDocument:{createElement:element},
  setAttribute(k,v){attrs[k]=v;if(k==='type')this.type=v;},
  replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},fire(type='click'){return events.get(type).call(this,{type,target:this});},
  get textContent(){return text;},set textContent(v){history.push(v);text=v;}};
}
function box(label,readerSmtp,title,start,end){
 const scope={readerSmtp,gen:1},state={read:true},calls=[];
 const rows=[{key:'primary',label:title,ownerSmtp,FolderId},
  {key:'other',label:'Архив группы',ownerSmtp,FolderId:'other-folder'}];
 const handles=new Map(rows.map(row=>[row.key,{...scope,ownerSmtp,FolderId:row.FolderId}]));
 const traps=Object.fromEntries(['delegate','sendOnBehalf','send','create','write','update','delete','getItem']
  .map(name=>[name,()=>calls.push(name)]));
 const catalogDriver={...traps,binding:()=>scope,page(b,offset){
  calls.push('каталог');return {...scope,offset,complete:true,rows};
 }};
 const readDriver={...traps,
  // Замороженный GetFolder не меняется задним числом: отзыв виден и локально по привязке.
  binding:key=>key==='primary'&&!state.read?null:handles.get(key),
  identity(b){
   calls.push('identity');return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId:b.FolderId}});
  },
  folder(b){
   calls.push('GetFolder');
   const CalendarFolder={FolderId:{Id:b.FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',String(state.read)]]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(b,folderId,from,to){
   calls.push('CalendarView');
   const Items=[{CalendarItem:{ItemId:{Id:'private-item'},ParentFolderId:{Id:folderId},
    Start:`${day}T${start}Z`,End:`${day}T${end}Z`,LegacyFreeBusyStatus:'Busy',IsCancelled:'false'}}];
   const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   if(!state.gate)return reply;
   state.entered.resolve(true);return state.gate.promise.then(()=>reply);
  }};
 async function review(){
  // Свидетельство политики не передаётся в сеанс и не разрешает отправку.
  const result=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,now:()=>15,
   binding:()=>handles.get('primary'),evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})});
  a.equal(result,'review-required');a.deepEqual(calls,[]);
 }
 return {entry:{label,binding:{...scope},catalogDriver,readDriver},title,state,calls,review,
  expected:[`${day}T${start}Z — ${day}T${end}Z`,`${day} ${start} — ${end}`]};
}
async function fixture(){
 const A=box('А','a@local.invalid','Северный отдел','09:00:00.000','10:00:00.000');
 const B=box('Б','b@local.invalid','Южный отдел','15:00:00.000','16:00:00.000');
 await A.review();await B.review();
 const root=element('div'),session=createSharedSession(root,[A.entry,B.entry]);
 const [mail,first,last,load,choices,status,list,actions,selection,daily]=root.children;
 const lists=[list,daily];
 function trace(left=[],right=[]){a.deepEqual(A.calls,left);a.deepEqual(B.calls,right);}
 function labels(...names){a.deepEqual(choices.children.map(n=>n.textContent),names);}
 function reset(){
  A.calls.length=B.calls.length=0;
  for(const node of [...lists,status,selection])node.history.length=0;
 }
 function empty(){
  for(const node of [...lists,selection]){
   a.equal(node.textContent,'');a.deepEqual(node.history.filter(Boolean),[]);
  }
  a.equal(status.textContent,'Нет данных');a.doesNotMatch(status.history.join('\n'),/Занято/);
  a.deepEqual(actions.children,[]);
 }
 function published(box){
  a.equal(status.textContent,'Занято (UTC). Остальное неизвестно.');
  a.ok(selection.textContent.includes(`«${box.title}»`));a.match(selection.textContent,/Показана занятость/);
  a.equal(actions.children[0].textContent,'Обновить период');
  lists.forEach((node,i)=>{
   a.equal(node.tag,'pre');a.equal(node.textContent,box.expected[i]);
   a.deepEqual([...new Set(node.history.filter(Boolean))],[box.expected[i]]);
  });
 }
 mail.value='0';first.value=last.value=day;mail.fire('change');await load.fire();
 trace(['каталог']);labels(A.title,'Архив группы');reset();
 await choices.children[0].fire();trace(full);published(A);reset();
 function filter(){
  const field=root.children[10];
  a.ok(field,'После положительного контроля отсутствует фильтр календарей root.children[10]');
  a.equal(field.tag,'input');a.equal(field.type,'search');a.equal(field.attrs['aria-label'],'Фильтр календарей');
  a.equal(field.value,'');return field;
 }
 return {A,B,session,mail,load,choices,actions,selection,trace,labels,reset,empty,published,filter};
}

test('Контроль review-required: без фильтра показаны оба списка и выбранный календарь',async()=>{
 await fixture();
});
test('Скрытие и возврат до ответа CalendarView не оживляют выбор и старые кнопки',async()=>{
 const {A,session,choices,actions,selection,trace,labels,reset,empty,published,filter}=await fixture();
 const field=filter(),old=[choices.children[0],...actions.children];
 const gate=A.state.gate=Promise.withResolvers(),entered=A.state.entered=Promise.withResolvers();
 const job=actions.children[0].fire();
 a.equal(await Promise.race([job,entered.promise]),true);trace(pending);
 a.ok(selection.textContent.includes(A.title));selection.history.length=0;
 field.value='  рХиВ  ';field.fire('input');labels('Архив группы');empty();trace(pending);
 field.value='';field.fire('input');labels(A.title,'Архив группы');empty();trace(pending);
 gate.resolve();await job;A.state.gate=null;session.render();empty();trace(pending);
 for(const button of old){await button.fire();empty();trace(pending);}
 reset();await choices.children[0].fire();trace(full);published(A);
});
test('После отзыва привязки чтения даже совпадающий фильтр очищает оба списка без запросов',async()=>{
 const {A,filter,trace,empty}=await fixture();
 const field=filter();A.state.read=false;
 field.value='  вЕрН  ';field.fire('input');empty();trace();
});
test('Смена ящика сбрасывает фильтр, выбор и интервалы даже при одинаковых ключах',async()=>{
 const {A,B,mail,load,choices,actions,filter,labels,trace,empty,reset,published,selection}=await fixture();
 const field=filter();field.value='  вЕрН  ';field.fire('input');labels(A.title);trace();
 const old=[...choices.children,...actions.children];reset();
 mail.value='1';mail.fire('change');a.equal(field.value,'');labels();empty();trace();
 await load.fire();labels(B.title,'Архив группы');empty();trace([],['каталог']);
 for(const button of old){await button.fire();empty();trace([],['каталог']);}
 await choices.children[0].fire();trace([],['каталог',...full]);published(B);
 a.ok(selection.history.every(text=>!text.includes(A.title)));
});
