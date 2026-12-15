'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestPageReader,createPageSource}=require(resolve('xpi/shared-page.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const id='A&B',from='2024-01-01T00:00:00.000Z',to='2024-02-01T00:00:00.000Z';
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 '<m:CalendarView MaxEntriesReturned="1000" StartDate="2024-01-01T00:00:00.000Z" EndDate="2024-02-01T00:00:00.000Z"/>'+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;B"/></m:ParentFolderIds></m:FindItem>';
function fixture(){
 const raw={readerSmtp:'r@local.invalid',gen:1,ownerSmtp:'a@local.invalid',FolderId:id};
 const trace=[],replies=[],f={raw,trace,replies,bindings:0};
 const page=f.page={folderId:id,from,to,includesLastItemInRange:true,totalItemsInView:1,
  items:[{folderId:id,start:from,end:to,cancelled:false,busy:'Busy'}]};
 function reply(operation,args,payload){
  (f.edges??=[]).push(f.bindings);trace.push([operation,...args]);
  const r={operation,status:'Success',readerSmtp:raw.readerSmtp,gen:raw.gen,...payload};
  replies.push(r);
  return f.change?f.change(r):r;
 }
 const driver=f.driver={binding(key){f.bindings++;f.onBinding?.();return key==='A'?raw:null;},
  identity:(...args)=>reply('identity',args,{rows:[{ownerSmtp:raw.ownerSmtp,FolderId:id}]}),
  folder:(...args)=>reply('folder',args,{rows:[{FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}]}),
  calendarView(...args){f.boundary=f.bindings;return reply('calendarView',args,{page});}};
 f.reader=createRequestPageReader(driver);
 f.refresh=()=>f.reader.refresh('A',from,to,'<foreign/>');
 return f;
}
test('закрытый reader: пять чтений и точный XML только на CalendarView',async()=>{
 const f=fixture(),b=f.raw;
 a.deepEqual(Reflect.ownKeys(f.reader).sort(),['peek','refresh','reset']);
 a.deepEqual(await f.refresh(),[{start:from,end:to}]);
 a.deepEqual(f.trace,[['identity',b],['folder',b],['calendarView',b,id,from,to,xml],['identity',b],['folder',b]]);
 for(const call of f.trace)a.equal(call[1],b);
 f.reader.reset('A');a.equal(f.reader.peek('A'),null);
 const source=createSharedSource(f.driver),handle=source.binding('A');
 source.calendarView(handle,id,from,to,'<foreign/>');
 await createPageSource(source).items(handle,id,from,to,'<foreign/>');
 a.deepEqual(f.trace.slice(5),Array(2).fill(['calendarView',b,id,from,to]));
});
test('только полная пустая страница даёт пустой список, не гарантию свободного времени',async()=>{
 for(const complete of [true,false]){
  const f=fixture();Object.assign(f.page,{items:[],totalItemsInView:0,includesLastItemInRange:complete});
  a.deepEqual(await f.refresh(),complete?[]:null);a.equal(f.trace.length,complete?5:3);
  a.deepEqual(f.reader.peek('A'),complete?[]:null);
  f.page.includesLastItemInRange=false;a.equal(f.reader.peek('A'),null);
 }
});
test('отзыв в последнем binding до вызова исключает CalendarView',async()=>{
 const base=fixture();a.ok(await base.refresh());
 for(const revoke of [f=>f.replies[0].status='Error',f=>f.replies[0].rows[0].FolderId='X',
  f=>f.replies[1].rows[0].EffectiveRights[0][1]=false,f=>f.reader.reset('A'),f=>f.raw.gen++,
  f=>f.driver.calendarView=()=>f.trace.push(['replacement'])]){
  const f=fixture();let hit=false;
  f.onBinding=()=>{if(f.bindings===base.boundary){hit=true;revoke(f);}};
  a.equal(await f.refresh(),null);a.ok(hit);a.equal(f.trace.length,2);a.equal(f.reader.peek('A'),null);
 }
});
test('восстановление в микрозадаче не скрывает отзыв при ответе или первой реакции',async()=>{
 for(const deferred of [false,true]){
  const f=fixture();
  f.change=r=>{
   if(r.operation!=='calendarView')return r;
   function lose(){f.replies[0].status='Error';queueMicrotask(()=>f.replies[0].status='Success');}
   if(deferred)return new Promise(resolve=>queueMicrotask(()=>{resolve(r);lose();}));
   lose();return r;
  };
  a.equal(await f.refresh(),null);a.equal(f.trace.length,3);a.equal(f.reader.peek('A'),null);
 }
});
test('peek теряет опубликованные интервалы при отзыве любого подтверждения прав',async()=>{
 for(const i of [1,4]){
  const f=fixture();a.ok(await f.refresh());a.ok(f.reader.peek('A'));
  const pair=f.replies[i].rows[0].EffectiveRights[0];pair[1]=false;
  a.equal(f.reader.peek('A'),null);pair[1]=true;a.equal(f.reader.peek('A'),null);
 }
});
test('последняя проверка привязки перед каждым чтением учитывает сброс и отзыв прежнего ответа',async()=>{
 const base=fixture();a.ok(await base.refresh());a.equal(base.edges.length,5);
 for(const [index,edge] of base.edges.entries())for(const reset of [true,false]){
  if(!reset&&!index)continue;
  const f=fixture();let hit=false;
  f.onBinding=()=>{
   if(f.bindings!==edge)return;
   hit=true;
   if(reset)f.reader.reset('A');else f.replies[0].status='Error';
  };
  a.equal(await f.refresh(),null);a.equal(hit,true);
  a.deepEqual(f.trace.map(x=>x[0]),base.trace.slice(0,index).map(x=>x[0]),`reset=${reset}, index=${index}`);
  a.equal(f.reader.peek('A'),null);
 }
});
