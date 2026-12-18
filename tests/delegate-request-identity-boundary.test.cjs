'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotSharedView}=require(require('node:path').resolve('xpi/shared-comparison-screen.js'));
const scope={readerSmtp:'reader@local.invalid',gen:7},day='2026-03-31';
const ok={ResponseClass:'Success',ResponseCode:'NoError'};
const rows=[{key:'l',label:'Север',ownerSmtp:'north@local.invalid',FolderId:'N1'},
 {key:'r',label:'Юг',ownerSmtp:'south@local.invalid',FolderId:'S2'}];
// Отдельные синтетические ответы, не извлечённые из аргументов запроса или каталога.
const proofs=[{ownerSmtp:'north@local.invalid',FolderId:'N1'},{ownerSmtp:'south@local.invalid',FolderId:'S2'}];
function freeze(x){
 if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}
 return x;
}
const full=['identity','folder','calendarView','identity','folder'];
function trace(n){return [...full.map(op=>'l:'+op),...full.slice(0,n).map(op=>'r:'+op)];}
async function open(){
 const calls=[],history=[],handles=rows.map(({ownerSmtp,FolderId})=>freeze({...scope,ownerSmtp,FolderId}));
 let fault,pass=0;
 function element(tag){
  const events=new Map();let text='';
  return {tag,children:[],value:'',ownerDocument:{createElement:element},setAttribute(){},
   replaceChildren(...nodes){this.children=nodes;},addEventListener(k,f){events.set(k,f);},
   edit(v){this.value=v;events.get('change')();},click(){a.equal(this.disabled,false);return events.get('click')();},
   get textContent(){return text;},set textContent(v){text=v;history.push([this,v]);}};
 }
 const catalogDriver={binding:()=>scope,page(h,offset){
  calls.push(['page',offset]);return {...scope,offset,complete:true,rows:rows.map(r=>({...r}))};
 }};
 function record(h,op){
  const i=handles.indexOf(h);calls.push(rows[i]?.key+':'+op);return i;
 }
 const readDriver={binding:key=>handles[rows.findIndex(r=>r.key===key)],identity(h){
  const i=record(h,'identity'),identity={...proofs[i]};
  if(i===1&&++pass===fault?.at)Object.assign(identity,fault.change);
  return freeze({...scope,status:'Success',identity});
 },folder(h){
  record(h,'folder');
  const CalendarFolder={FolderId:{Id:h.FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
 },calendarView(h,folderId,from,to){
  const i=record(h,'calendarView');
  const CalendarItem={ItemId:{Id:'event-'+i},ParentFolderId:{Id:folderId},IsCancelled:'false',LegacyFreeBusyStatus:'Busy',
   Start:day+(i?'T09':'T08')+':00:00.000Z',End:day+(i?'T12':'T11')+':00:00.000Z'};
  const RootFolder={Items:[{CalendarItem}],TotalItemsInView:'1',IncludesLastItemInRange:'true'};
  return freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
 }};
 const root=element('div'),view=createRequestSnapshotSharedView(root,[{label:'Ящик',binding:{...scope},catalogDriver,readDriver}]);
 const [mail,mode,host]=root.children;mail.edit('0');mode.edit('compare');
 const [load,x,y,first,last,compare,status,l,r,common,,,,,daily,start,end,result]=host.children;
 await load.click();x.edit('0');y.edit('1');first.edit(day);last.edit(day);start.edit(day+'T09:15');end.edit(day+'T09:45');
 a.deepEqual(calls.splice(0),[['page',0],['page',0]]);
 // Положительный контроль на том же экране до обновления.
 await compare.click();view.render();a.deepEqual(calls.splice(0),trace(5));
 a.ok(l.textContent.endsWith(`${day}T08:00:00.000Z — ${day}T11:00:00.000Z`));
 a.ok(r.textContent.endsWith(`${day}T09:00:00.000Z — ${day}T12:00:00.000Z`));
 a.ok(common.textContent.endsWith(`${day}T09:00:00.000Z — ${day}T11:00:00.000Z`));
 a.equal(daily.textContent,day+' 09:00:00.000 — 11:00:00.000');
 a.equal(result.textContent,'Левый: конфликт. Правый: конфликт. Доступность неизвестна.');
 function blank(){
  a.equal(status.textContent,'Нет данных');
  for(const node of [l,r,common,daily,result])a.equal(node.textContent,'');
  for(const [node,value] of history){
   if(node.tag==='pre'||node===result)a.equal(value,'');
   if(node===status)a.ok(value===''||value==='Нет данных');
  }
 }
 return async (at,change)=>{
  history.length=0;pass=0;fault={at,change};
  const job=compare.click();blank();await job;blank();view.render();blank();start.edit(day+'T09:30');blank();
  a.deepEqual(calls,trace(at===1?1:4));
 };
}
for(const change of [{ownerSmtp:'other@local.invalid'},{FolderId:'S3'}])for(const at of [1,2]){
 test(`Только правая identity: иной ${Object.keys(change)[0]} ${at===1?'до':'после'} CalendarView — без выдачи`,async()=>{
  const refresh=await open();await refresh(at,change);
 });
}
