'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedIdentitySource,createRequestSnapshotReader}=require(resolve('xpi/shared-snapshot-source.js'));
const FolderId='A&B',from='2024-01-01T00:00:00.000Z',to='2024-02-01T00:00:00.000Z';
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 '<m:CalendarView MaxEntriesReturned="1000" StartDate="2024-01-01T00:00:00.000Z" EndDate="2024-02-01T00:00:00.000Z"/>'+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;B"/></m:ParentFolderIds></m:FindItem>';
function freeze(v){
 if(v&&typeof v==='object'){
  for(const child of Object.values(v))freeze(child);
  Object.freeze(v);
 }
 return v;
}
function fixture(){
 const scope={readerSmtp:'r@local.invalid',gen:1},ownerSmtp='a@local.invalid';
 const f={raw:{...scope,ownerSmtp,FolderId},trace:[],edges:[],bindings:0,reuse:{}};
 function reply(name,args,data){
  f.edges.push(f.bindings);f.trace.push([name,...args]);
  const raw=freeze({...scope,...data});
  return f.answer?f.answer(name,raw):raw;
 }
 f.driver={binding(key){f.bindings++;f.onBinding?.();return key==='A'?f.raw:null;},
  identity(...args){return reply('identity',args,{status:'Success',identity:f.reuse.identity||{ownerSmtp,FolderId}});},
  folder(...args){
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[f.reuse.folder||['Read','true']]};
   return reply('folder',args,{ResponseMessages:[{GetFolderResponseMessage:{ResponseClass:'Success',ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   const Items=f.empty?[]:[{CalendarItem:{ItemId:f.reuse.calendarView||{Id:'item'},ParentFolderId:{Id:FolderId},
    Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:f.partial?'false':'true'};
   return reply('calendarView',args,{folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{ResponseClass:'Success',ResponseCode:'NoError',RootFolder}}]});
  }};
 f.reader=createRequestSnapshotReader(f.driver);
 f.refresh=()=>f.reader.refresh('A',from,to,'<foreign/>');
 return f;
}
test('закрытый reader снимков: точная трасса и только минимальный XML',async()=>{
 const f=fixture(),b=f.raw;
 a.deepEqual(Reflect.ownKeys(f.reader).sort(),['peek','refresh','reset']);
 a.deepEqual(await f.refresh(),[{start:from,end:to}]);
 a.deepEqual(f.trace,[['identity',b],['folder',b],['calendarView',b,FolderId,from,to,xml],['identity',b],['folder',b]]);
 for(const call of f.trace)a.equal(call[1],b);
 a.ok(f.reader.peek('A'));b.gen++;a.equal(f.reader.peek('A'),null);
});
test('полная пустая страница и отказ при неполной странице',async()=>{
 for(const [empty,partial] of [[true,false],[true,true],[false,true]]){
  const f=fixture();Object.assign(f,{empty,partial,answer:(_,raw)=>Promise.resolve(raw)});
  a.deepEqual(await f.refresh(),partial?null:[]);a.equal(f.trace.length,partial?3:5);
  a.deepEqual(f.reader.peek('A'),partial?null:[]);
 }
});
test('вложенные ссылки одноразовы между путями в обоих порядках даже после reset',async()=>{
 for(const [index,name] of ['identity','folder','calendarView'].entries())for(const requestFirst of [true,false]){
  const f=fixture();
  const node={identity:{ownerSmtp:f.raw.ownerSmtp,FolderId},folder:['Read','true'],calendarView:{Id:'item'}}[name];
  function legacy(){
   const source=createSharedIdentitySource(f.driver),h=source.binding('A');
   if(index===0)return source.identityRows(h);
   if(index===1)return source.folderRows(h);
   const page=source.calendarView(h,FolderId,from,to,'<foreign/>');
   a.deepEqual(f.trace.at(-1),['calendarView',f.raw,FolderId,from,to]);return page;
  }
  f.reuse[name]=node;
  f.answer=(op,raw)=>{if(op===name)delete f.reuse[name];return raw;};
  a.ok(await (requestFirst?f.refresh():legacy()));
  f.reader.reset('A');f.trace.length=0;f.reuse[name]=node;
  a.equal(await (requestFirst?legacy():f.refresh()),null);
  a.equal(f.trace.length,requestFirst?1:index+1);a.equal(f.reader.peek('A'),null);
 }
});
test('отзыв привязки и reset внутри последнего binding до каждого вызова',async()=>{
 const base=fixture();a.ok(await base.refresh());
 for(const [index,edge] of base.edges.entries())for(const reset of [true,false]){
  const f=fixture();let hit=false;
  f.onBinding=()=>{if(f.bindings===edge){hit=true;if(reset)f.reader.reset('A');else f.raw.gen++;}};
  a.equal(await f.refresh(),null);a.ok(hit);a.equal(f.trace.length,index);a.equal(f.reader.peek('A'),null);
 }
});
test('первая реакция замечает временный отзыв привязки до восстановления',async()=>{
 const f=fixture();
 f.answer=(name,raw)=>name!=='calendarView'?raw:new Promise(resolve=>queueMicrotask(()=>{
  resolve(raw);f.raw.gen++;queueMicrotask(()=>f.raw.gen--);
 }));
 a.equal(await f.refresh(),null);a.equal(f.trace.length,3);a.equal(f.reader.peek('A'),null);
});
