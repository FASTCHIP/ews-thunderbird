'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotSharedView}=require(resolve('xpi/shared-comparison-screen.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-31',utc=h=>`${day}T${h}:00:00.000Z`;
const from=utc('00'),to='2026-04-01T00:00:00.000Z';
const busy='Занято (UTC). Остальное неизвестно.';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function xml(id){
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
}
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
function fixture(t){
 const calls=[],history=[],unexpected=[],saved={},state={hours:[['06','07'],['09','12']]};
 const traps=Object.fromEntries(['write','send','sendOnBehalf','create','update','delete','delegate',
  'addDelegate','updateDelegate','removeDelegate'].map(op=>[op,()=>unexpected.push(op)]));
 t.after(()=>a.deepEqual(unexpected,[]));
 const scope=freeze({readerSmtp:'reader@local.invalid',gen:7});
 const rows=[{key:'north',label:'Север',ownerSmtp:'north@local.invalid',FolderId:'N&1'},
  {key:'south',label:'Юг',ownerSmtp:'south@local.invalid',FolderId:'S+2='}];
 const handles=rows.map(({ownerSmtp,FolderId})=>freeze({...scope,ownerSmtp,FolderId}));
 const catalogDriver={...traps,binding:()=>scope,page(...args){
  calls.push(['page',...args]);
  return {...scope,offset:0,complete:true,rows:rows.map(r=>({...r}))};
 }};
 function record(driver,op,args){
  if(driver!==readDriver)unexpected.push(op);
  calls.push([op,...args]);return handles.indexOf(args[0]);
 }
 // Повторяем только вложенный объект из последней сверки одиночного режима.
 function proof(i,key,value){
  if(i===0&&state.replay===key)return saved[key];
  if(i===0&&!state.comparing)saved[key]=value;
  return value;
 }
 const readDriver={...traps,binding(key){
  if(this!==readDriver)unexpected.push('binding');
  return handles[rows.findIndex(r=>r.key===key)];
 },identity(...args){
  const i=record(this,'identity',args),{ownerSmtp,FolderId}=handles[i];
  return freeze({...scope,status:'Success',identity:proof(i,'identity',{ownerSmtp,FolderId})});
 },folder(...args){
  const i=record(this,'folder',args),deny=i===1&&state.denyAt===++state.rightChecks;
  const CalendarFolder={FolderId:{Id:handles[i].FolderId},FolderClass:'IPF.Appointment',
   EffectiveRights:[proof(i,'Read',['Read',deny?'false':'true'])]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  const i=record(this,'calendarView',args),folderId=handles[i].FolderId;
  const [Start,End]=state.hours[i].map(utc);
  const Items=[{CalendarItem:{ItemId:{Id:`event-${i}`},ParentFolderId:{Id:folderId},Start,End,
   IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
  const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
  return freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
 }};
 const page=['page',scope,0];
 const [left,right]=handles.map((h,i)=>{
  const checks=[['identity',h],['folder',h]];
  return [...checks,['calendarView',h,h.FolderId,from,to,xml(i?'S+2=':'N&amp;1')],...checks];
 });
 function trace(...expected){
  a.deepEqual(calls,expected);
  calls.forEach((call,i)=>a.equal(call[1],expected[i][1]));
  calls.length=0;
 }
 function element(tag){
  const events=new Map();let text='';
  return {tag,ownerDocument:{createElement:element},children:[],value:'',attrs:{},
   setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
   addEventListener(k,f){events.set(k,f);},edit(v){this.value=v;return events.get('change')();},
   click(){a.notEqual(this.disabled,true);return events.get('click')();},
   get textContent(){return text;},set textContent(v){text=v;history.push([this,v]);},
   set innerHTML(v){unexpected.push('innerHTML');}
  };
 }
 const root=element('div');
 a.equal(typeof createRequestSnapshotSharedView,'function','Нет экспорта createRequestSnapshotSharedView');
 const view=createRequestSnapshotSharedView(root,[{label:'Ящик',binding:{...scope},catalogDriver,readDriver}]);
 const [mail,mode,host]=root.children;
 a.deepEqual(root.children.map(n=>n.tag),['select','select','div']);
 a.deepEqual([mail.value,mode.value],['','single']);
 a.deepEqual(mode.children.map(n=>n.value),['single','compare']);
 mail.edit('0');trace();
 async function single(){
  const [first,last,load,choices,status,list,,,daily]=host.children;
  first.edit(day);last.edit(day);await load.click();trace(page);
  a.equal(choices.children[0].textContent,'Север');
  await choices.children[0].click();view.render();trace(...left);
  a.deepEqual([status.textContent,list.textContent,daily.textContent],
   [busy,`${utc('06')} — ${utc('07')}`,`${day} 06:00:00.000 — 07:00:00.000`]);
  return [list,daily];
 }
 async function comparison(){
  state.comparing=true;state.rightChecks=0;state.hours=[['08','11'],['09','12']];
  history.length=0;mode.edit('compare');trace();
  a.equal(mail.value,'0');
  const [load,x,y,first,last,compare,status,l,r,common,,,,,daily,start,end,result]=host.children;
  const outputs=[status,l,r,common,daily,result];
  a.deepEqual(outputs.map(n=>n.tag),['div','pre','pre','pre','pre','div']);
  await load.click();trace(page,page);
  x.edit('0');y.edit('1');first.edit(day);last.edit(day);
  start.edit(day+'T09:15');end.edit(day+'T09:45');trace();
  function blank(){
   a.deepEqual(outputs.map(n=>n.textContent),['Нет данных','','','','','']);
   // Учитываем и краткие записи, включая уже отсоединённые узлы.
   for(const [node,value] of history){
    if(node.tag==='pre'||node===result)a.equal(value,'');
    if(node===status)a.ok(value===''||value==='Нет данных');
   }
  }
  function published(){
   a.deepEqual(outputs.map(n=>n.textContent),[
    `Период (UTC): ${day} — ${day} включительно.`,
    `Север\n${busy}\n${utc('08')} — ${utc('11')}`,`Юг\n${busy}\n${utc('09')} — ${utc('12')}`,
    `Одновременная занятость (UTC). Остальное неизвестно.\n${utc('09')} — ${utc('11')}`,
    `${day} 09:00:00.000 — 11:00:00.000`,
    'Левый: конфликт. Правый: конфликт. Доступность неизвестна.'
   ]);
  }
  blank();
  return {compare,blank,published,start};
 }
 async function review(){
  const h=handles[1],{readerSmtp,ownerSmtp,FolderId}=h;
  a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,binding:()=>h,now:()=>15,
   evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false})}),'review-required');
 }
 return {single,comparison,review,state,saved,trace,left,right,history,view};
}

test('Один календарь → сравнение: точный XML пятым аргументом и новые интервалы при свежих доказательствах',async t=>{
 const f=fixture(t),old=await f.single(),p=await f.comparison();
 a.deepEqual(old.map(n=>n.textContent),['','']);
 await p.compare.click();p.published();f.view.render();p.published();f.trace(...f.left,...f.right);
});

for(const [key,count] of [['identity',1],['Read',2]]){
 test(`Один календарь → сравнение: повтор вложенной ссылки ${key} обрывает чтение до CalendarView`,async t=>{
  const f=fixture(t);await f.single();
  a.ok(f.saved[key]&&Object.isFrozen(f.saved[key]));
  f.state.replay=key;
  const p=await f.comparison();
  await p.compare.click();p.blank();f.view.render();p.blank();f.trace(...f.left.slice(0,count));
 });
}

for(const denyAt of [1,2]){
 test(`Обновление: review-required не заменяет Read=false справа ${denyAt===1?'до':'после'} CalendarView`,async t=>{
  const f=fixture(t),p=await f.comparison();
  await p.compare.click();p.published();f.trace(...f.left,...f.right);
  await f.review();
  Object.assign(f.state,{rightChecks:0,denyAt,hours:[['13','16'],['14','17']]});
  f.history.length=0;
  const job=p.compare.click();p.blank();await job;p.blank();
  f.view.render();p.blank();p.start.edit(day+'T09:30');p.blank();
  a.equal(f.state.rightChecks,denyAt);
  f.trace(...f.left,...(denyAt===1?f.right.slice(0,2):f.right));
 });
}
