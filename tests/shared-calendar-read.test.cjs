'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response','calendar-union','calendar-read'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarRead),['read']);
const selected={service:'https://ews.example/EWS/Exchange.asmx',reader:'r@example.org',owner:'o@example.org',id:'Cal&+/=',gen:7};
const {service,reader,owner,id,gen}=selected,day='2024-02-29';
const get=['GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
const requests=[get,['FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
const s='http://schemas.xmlsoap.org/soap/envelope/';
const m='http://schemas.microsoft.com/exchange/services/2006/messages';
const t='http://schemas.microsoft.com/exchange/services/2006/types';
function el(namespaceURI,localName,children=[],attrs={},textContent=''){
 return {namespaceURI,localName,children,textContent,getAttribute:key=>attrs[key]??null};
}
const text=(name,value)=>el(t,name,[],{},value);
const a=day+'T01:00:00.000Z',b=day+'T02:00:00.000Z',c=day+'T03:00:00.000Z';
function reply(f,n){
 const op=requests[n-1][0];
 let payload;
 if(n===2){
  const items=f.rows.map(([start,end],i)=>el(t,'CalendarItem',[
   el(t,'ItemId',[],{Id:'private'+i,ChangeKey:'hidden'}),el(t,'ParentFolderId',[],{Id:id}),
   text('Start',start),text('End',end),text('IsCancelled','false'),text('LegacyFreeBusyStatus','OOF')]));
  if(f.private)items[0].children.push(text('Subject','private'));
  payload=el(m,'RootFolder',[el(t,'Items',items)],{IncludesLastItemInRange:f.complete,TotalItemsInView:String(items.length)});
 }else{
  payload=el(m,'Folders',[el(t,'CalendarFolder',[el(t,'FolderId',[],{Id:id}),text('FolderClass','IPF.Appointment'),
   el(t,'EffectiveRights',[text('Read',String(f.deny!==n))])])]);
 }
 const msg=el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 const response=el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
 return {documentElement:el(s,'Envelope',[el(s,'Body',[response])])};
}
function fixture(){
 const f={binding:{...selected},evidence:{...selected,allowed:true},calls:[],rows:[[b,c],[a,b]],complete:'true'};
 const send=op=>async(...args)=>{
  const n=f.calls.push([op,...args]);
  if(f.pending===n)f.change();
  if(f.fail===n)throw Error('offline');
  return `<response${n}/>`;
 };
 const parser={parseFromString(xml){
  const n=f.calls.length;
  if(xml!==`<response${n}/>`)throw Error('wrong response');
  // После синхронного разбора и проверки guard, до продолжения read.
  if(f.gap===n)queueMicrotask(f.change);
  return reply(f,n);
 }};
 f.sources={binding:()=>f.binding,evidence:()=>f.evidence,parser,getFolder:send('GetFolder'),findItem:send('FindItem')};
 f.run=()=>scope.SharedCalendarRead.read(service,reader,owner,id,gen,day,day,f.sources);
 return f;
}
async function denied(f,n){
 assert.equal(await f.run(),null);
 assert.deepEqual(f.calls,requests.slice(0,n));
}
test('только пары UTC без идентификаторов и прав; подтверждённый ноль',async()=>{
 for(const empty of [false,true]){
  const f=fixture();if(empty)f.rows=[];
  const result=await f.run();
  assert.deepEqual(structuredClone(result),empty?[]:[[a,c]]);
  for(const arr of [result,...result])assert.deepEqual(Reflect.ownKeys(arr),[...arr.keys()].map(String).concat('length'));
  assert.deepEqual(f.calls,requests);
 }
});
for(const key of ['binding','evidence'])test(`${key}: отзыв при ожидании и после каждого guard`,async()=>{
 const changes={service:service+'/b',reader:'b@example.org',owner:'c@example.org',id:'B',gen:8};
 if(key==='evidence')changes.allowed=false;
 const mutations=[f=>{f[key]=null;},...Object.entries(changes).map(([k,v])=>f=>{f[key][k]=v;})];
 for(const mutate of mutations)for(const stage of [{},{pending:1},{gap:1},{pending:2},{pending:3},{gap:3}]){
  const f=Object.assign(fixture(),stage),n=f.pending||f.gap||0;
  f.change=()=>mutate(f);
  if(!n)f.change();
  await denied(f,n);
 }
});
test('A → B → A не восстанавливает поколение',async()=>{
 const f=fixture();f.pending=2;
 f.change=()=>{
  for(const row of [f.binding,f.evidence]){
   Object.assign(row,{id:'B',gen:8});
   Object.assign(row,{id,gen:9});
  }
 };
 await denied(f,2);
});
test('Read=false до и после, неполнота, приватное поле и ошибки транспорта',async()=>{
 for(const deny of [1,3])await denied(Object.assign(fixture(),{deny}),deny);
 for(const patch of [{complete:'false'},{complete:'false',rows:[]},{private:true}])await denied(Object.assign(fixture(),patch),2);
 for(const fail of [1,2,3])await denied(Object.assign(fixture(),{fail}),fail);
 const f=fixture();delete f.sources.findItem;await denied(f,0);
});
