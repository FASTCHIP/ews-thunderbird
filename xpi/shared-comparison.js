'use strict';
const {mailboxes,buildMailboxes}=require('./shared-session.js');
const {createSharedWorkspace,createRequestSnapshotWorkspace}=require('./shared-workspace.js');
const {periodBounds}=require('./shared-period.js');

function same(a,b){
 return a.length===b.length&&a.every(({key,label},i)=>key===b[i].key&&label===b[i].label);
}
function confirmed({status}){
 return status==='Занято (UTC). Остальное неизвестно.'||
  status==='За период событий не получено. Доступность неизвестна.';
}
function createSharedComparison(entry){
 return comparison(mailboxes([entry])[0]);
}
function createRequestSnapshotComparison(entry){
 return comparison(buildMailboxes([entry],true)[0],createRequestSnapshotWorkspace);
}
function requestComparisonChoices(entries){
 return requestSharedChoices(entries).map(({box,create})=>({label:box.label,create}));
}
function requestSharedChoices(entries){
 return buildMailboxes(entries,true).map(box=>({box,createWorkspace:createRequestSnapshotWorkspace,
  create:()=>comparison(box,createRequestSnapshotWorkspace)}));
}
// Фабрики замыкают проверенные ящики вместе с привязкой к исходному массиву.
function comparisonChoices(entries){
 return sharedChoices(entries).map(({box,create})=>({label:box.label,create}));
}
function sharedChoices(entries){
 return mailboxes(entries).map(box=>({box,create:()=>comparison(box)}));
}
function comparison(box,workspace=createSharedWorkspace){
 const left=workspace(),right=workspace();
 const snapshots=workspace===createRequestSnapshotWorkspace;
 let revoked=false,request,choices=[],published,checking=false;
 function clear(){
  request=undefined;published=undefined;choices=[];
  left.reset();right.reset();
 }
 function revoke(){revoked=true;clear();}
 function current(token){
  if(!token||request!==token)return false;
  if(box.sessionCurrent())return true;
  revoke();return false;
 }
 // Обе загрузки привязаны к одному source: каждый каталог сам сверяет
 // закрытые цели всех ключей. Публично сравниваем ещё метки и порядок.
 function inspect(token){
  if(!current(token))return;
  const a=left.snapshot();
  if(!current(token))return;
  const b=right.snapshot();
  if(!current(token))return;
  if(!a.choices.length||!same(a.choices,b.choices)||choices.length&&!same(choices,a.choices)){
   clear();return;
  }
  return [a,b];
 }
 // Во время чтения проверяем и второй каталог. Он сам сверяет все
 // исходные handle, но не вызывает встречную проверку читающей стороны.
 function guard(side,peer){
  if(!snapshots)return box.sessionCurrent;
  return ()=>{
   if(!box.sessionCurrent())return false;
   if(request?.reading!==side)return true;
   return same(choices,peer.snapshot().choices)&&box.sessionCurrent();
  };
 }
 async function open(){
  clear();
  if(revoked||!box||!box.sessionCurrent())return;
  const token=request={};
  const {readerSmtp,gen,driver}=box;
  // Даже при одинаковых метках обе загрузки должны видеть те же цели.
  const handles=new Map();
  const source=snapshots?box.source:{...box.source,binding(key){
   const handle=box.source.binding(key);
   if(!handles.has(key))handles.set(key,handle);
   return handles.get(key)===handle?handle:null;
  }};
  await left.open(source,readerSmtp,gen,driver,guard(left,right));
  if(!current(token)||!left.snapshot().choices.length||!current(token))return;
  await right.open(source,readerSmtp,gen,driver,guard(right,left));
  const pair=inspect(token);
  if(pair)choices=pair[0].choices;
 }
 // Отменяем и незавершённый обход, но сохраняем уже выданные билеты.
 function cancel(){
  if(!choices.length)return clear();
  const token=request={};
  published=undefined;
  left.deselect();
  if(request===token)right.deselect();
  return request===token;
 }
 async function compare(x,y,first,last){
  if(!choices.length||!cancel())return;
  const token=request;
  const i=choices.indexOf(x),j=choices.indexOf(y);
  if(i<0||j<0||i===j||!periodBounds(first,last))return;
  const pair=inspect(token);
  if(!pair)return;
  // setPeriod заменяет внутренние билеты, но не публикацию каталога.
  const l=left.setPeriod(first,last,pair[0].choices[i]);
  if(!current(token)||!l)return;
  const r=right.setPeriod(first,last,pair[1].choices[j]);
  if(!current(token)||!r)return;
  token.reading=left;
  await left.select(l);
  token.reading=undefined;
  const before=inspect(token);
  if(!before||!confirmed(before[0]))return;
  token.reading=right;
  await right.select(r);
  token.reading=undefined;
  const after=inspect(token);
  if(after?.every(confirmed))published=[x,y];
 }
 function snapshot(){
  const blank={choices:[],rows:[]};
  if(!choices.length||checking)return blank;
  checking=true;
  try{
   const pair=inspect(request);
   if(!pair)return blank;
   if(!pair.every(confirmed))published=undefined;
   const rows=published?pair.map(({status,list},i)=>({label:published[i].label,status,list})):[];
   return {choices:choices.slice(),rows};
  }finally{checking=false;}
 }
 return {open,snapshot,compare,cancel,revoke};
}
module.exports={createSharedComparison,comparisonChoices,sharedChoices,createRequestSnapshotComparison,requestComparisonChoices,requestSharedChoices};
