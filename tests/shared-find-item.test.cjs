'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createReader,createRequestReader}=require(resolve('xpi/shared-reader.js'));
const {sharedFindItem}=require(resolve('xpi/shared-find-item.js'));
const owner='alice@dept.invalid',id=`A&<>'"`,from='2024-01-01T00:00:00.000Z',to='2024-02-01T00:00:00.000Z';
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 '<m:CalendarView MaxEntriesReturned="1000" StartDate="2024-01-01T00:00:00.000Z" EndDate="2024-02-01T00:00:00.000Z"/>'+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;&lt;&gt;&apos;&quot;"/></m:ParentFolderIds></m:FindItem>';
const identity=()=>[{ownerSmtp:owner,FolderId:id}];
const folder=()=>[{FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}];
const args=()=>[owner,id,identity(),folder(),from,to];
test('точный XML, экранирование и границы UTC',()=>{
 a.equal(sharedFindItem(...args()),xml);
 for(const end of [from,'2023-12-31T23:59:59.999Z','2024-02-01T00:00:00.001Z','2024-01-32T00:00:00.000Z',
  '2024-01-01T24:00:00.000Z','2024-01-02T00:00:00Z','2024-01-02T00:00:00.000+00:00',new Date(to)])
  a.equal(sharedFindItem(owner,id,identity(),folder(),from,end),null);
 a.equal(sharedFindItem(owner,id,identity(),folder(),'0000-01-01T00:00:00.000Z','0000-01-02T00:00:00.000Z'),null);
 for(const n of [1024,1025]){
  const p=args();p[1]=p[2][0].FolderId=p[3][0].FolderId='a'.repeat(n);
  a.equal(typeof sharedFindItem(...p)==='string',n===1024);
 }
});
test('нужны канонический владелец, та же папка и недвусмысленное право чтения',()=>{
 for(const change of [p=>p[0]=owner.toUpperCase(),p=>p[0]=p[2][0].ownerSmtp=owner.toUpperCase(),
  p=>p[1]='other',p=>p[2].push(...identity()),p=>p[3][0].FolderClass='IPF.Note',p=>p[3][0].FolderId='other',
  p=>p[3][0].EffectiveRights.push(['Read',true]),p=>p[3][0].EffectiveRights[0][1]=false]){
  const p=args();change(p);a.equal(sharedFindItem(...p),null);
 }
});
test('прокси и геттеры доказательств не вызываются',async()=>{
 let hits=0;
 function trap(){hits++;throw Error();}
 for(const proxy of [true,false])for(const path of [[2],[2,0],[3],[3,0],[3,0,'EffectiveRights'],[3,0,'EffectiveRights',0]]){
  const p=args(),key=path.pop(),parent=path.reduce((v,k)=>v[k],p);
  if(proxy)parent[key]=new Proxy(parent[key],{get:trap,has:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap});
  else Object.defineProperty(parent[key],Array.isArray(parent[key])?0:'FolderId',{get:trap});
  a.equal(sharedFindItem(...p),null);
  const f=fixture();f.source.identityRows=()=>p[2];f.source.folderRows=()=>p[3];
  a.equal(await createRequestReader(f.source).refresh('A',from,to),null);a.equal(f.calls.length,0);
 }
 a.equal(hits,0);
});
function fixture(){
 const binding={...identity()[0],gen:1},calls=[],order=[],first=folder();
 const source={binding:()=>binding,identityRows(){order.push('identity');return identity();},
  folderRows(){order.push('folder');return calls.length?folder():first;},
  items(...values){order.push('items');calls.push(values);return {complete:true,items:[{folderId:id,start:from,end:to,cancelled:false,busy:'Busy'}]};}};
 return {binding,source,calls,order,first};
}
test('пять чтений; пятый аргумент только у нового reader',async()=>{
 for(const create of [createReader,createRequestReader]){
  const f=fixture(),reader=create(f.source);
  a.deepEqual(await reader.refresh('A',from,to),[{start:from,end:to}]);
  a.deepEqual(f.order,['identity','folder','items','identity','folder']);
  a.deepEqual(f.calls,[[f.binding,id,from,to,...(create===createReader?[]:[xml])]]);
 }
});
test('после сборки XML повторно проверяются привязка и исходные строки',async t=>{
 const evidence=require(resolve('xpi/shared-evidence.js')),join=evidence.folder;
 let f,revoke,initial;
 t.mock.method(evidence,'folder',(ids,folders)=>{
  const proof=join(ids,folders);
  if(!initial)initial=[ids,folders];
  else revoke(ids,folders);
  return proof;
 });
 for(const change of ['binding','pair']){
  f=fixture();initial=null;
  let copies;
  revoke=(ids,folders)=>{
   copies=[ids,folders];
   if(change==='binding')f.binding.gen++;
   else f.first[0].EffectiveRights[0]=['Read',true];
  };
  const reader=createRequestReader(f.source);
  a.equal(await reader.refresh('A',from,to),null);a.equal(f.calls.length,0);
  a.equal(copies[0],initial[0]);a.equal(copies[1],initial[1]);a.notEqual(copies[1],f.first);
 }
});
test('отзыв до запроса и после него не оставляет результата',async()=>{
 for(const when of ['before','during','latest']){
  const f=fixture(),read=f.source.folderRows;
  f.source.folderRows=()=>{
   const rows=read();
   if(when==='before'||(when==='latest'&&f.calls.length))rows[0].EffectiveRights[0][1]=false;
   if(when==='during'&&f.calls.length)f.first[0].EffectiveRights[0][1]=false;
   return rows;
  };
  const reader=createRequestReader(f.source);
  a.equal(await reader.refresh('A',from,to),null);a.equal(reader.peek('A'),null);
  a.deepEqual(f.order,when==='before'?['identity','folder']:['identity','folder','items','identity','folder']);
  a.equal(f.calls.length,when==='before'?0:1);
 }
});

test('После публикации непустой страницы отзыв прав необратимо очищает peek',async()=>{
 for(const latest of [false,true]){
  const f=fixture(),second=folder();
  f.source.folderRows=()=>f.calls.length?second:f.first;
  const r=createRequestReader(f.source);
  a.deepEqual(await r.refresh('A',from,to),[{start:from,end:to}]);
  a.deepEqual(r.peek('A'),[{start:from,end:to}]);
  const pair=(latest?second:f.first)[0].EffectiveRights[0];
  pair[1]=false;a.equal(r.peek('A'),null);pair[1]=true;a.equal(r.peek('A'),null);
  a.equal(f.calls.length,1);
 }
});
test('Подмена обработчика items во время проверки папки не получает запрос',async()=>{
 const f=fixture(),calls=[];
 f.source.folderRows=()=>{f.source.items=(...args)=>{calls.push(args);return null;};return f.first;};
 const r=createRequestReader(f.source);
 a.equal(await r.refresh('A',from,to),null);a.equal(calls.length,0);a.equal(f.calls.length,0);
});
