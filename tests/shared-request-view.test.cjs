'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotView}=require(resolve('xpi/shared-view.js'));
const {createRequestSnapshotReader}=require(resolve('xpi/shared-snapshot-source.js'));
const at=h=>`2024-01-01T${String(h).padStart(2,'0')}:00:00.000Z`;
const from=at(0),to=at(18),FolderId='A&B',ownerSmtp='a@local.invalid';
const unknown={state:'unknown',intervals:[]},empty={state:'empty',intervals:[]};
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;B"/></m:ParentFolderIds></m:FindItem>';
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const scope={readerSmtp:'r@local.invalid',gen:1},binding={...scope,ownerSmtp,FolderId};
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 const proof=[['identity',binding],['folder',binding]];
 const f={binding,bindings:0,events:[[1,2]],calls:[],expected:[...proof,['calendarView',binding,FolderId,from,to,xml],...proof]};
 f.driver={
  binding(key){if(++f.bindings===f.revokeAt)binding.gen++;return key==='A'?binding:null;},
  identity(...args){
   f.calls.push(['identity',...args]);
   return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },
  folder(...args){
   f.calls.push(['folder',...args]);
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   f.calls.push(['calendarView',...args]);
   const Items=f.events.map(([lo,hi],i)=>({CalendarItem:{ItemId:{Id:`item${i}`},ParentFolderId:{Id:FolderId},
    Start:at(lo),End:at(hi),IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}));
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:f.partial?'false':'true'};
   const raw=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   return f.pause?f.pause(raw):raw;
  }
 };
 return f;
}
function setup(){
 const f=fixture();
 f.view=createRequestSnapshotView(f.driver);
 f.refresh=()=>f.view.refresh('A',from,to,'<foreign/>');
 return f;
}
test('пять чтений с минимальным XML, перекрытия, стык и независимые копии',async()=>{
 const f=setup();
 a.deepEqual(Reflect.ownKeys(f.view).sort(),['refresh','reset','row']);
 f.events=[[11,12],[6,8],[1,5],[4,6]];
 const expected={state:'busy',intervals:[{start:at(1),end:at(8)},{start:at(11),end:at(12)}]};
 const result=await f.refresh();
 a.deepEqual(result,expected);
 result.intervals[0].end=to;
 const row=f.view.row('A');
 a.deepEqual(row,expected);row.intervals.length=0;
 a.deepEqual(f.view.row('A'),expected);
 a.deepEqual(f.calls,f.expected);
 for(const call of f.calls)a.equal(call[1],f.binding);
 f.binding.gen++;a.deepEqual(f.view.row('A'),unknown);
});
test('только полная пустая страница означает отсутствие занятости',async()=>{
 const f=setup();f.events=[];
 a.deepEqual(f.view.row('A'),unknown);
 a.deepEqual(await f.refresh(),empty);a.deepEqual(f.view.row('A'),empty);
 a.deepEqual(f.calls,f.expected);
 f.partial=true;
 for(const events of [[],[[1,2]]]){
  f.calls.length=0;f.events=events;
  a.deepEqual(await f.refresh(),unknown);a.deepEqual(f.view.row('A'),unknown);
  a.deepEqual(f.calls,f.expected.slice(0,3));
 }
});
test('отзыв привязки после чтения до публикации строки',async()=>{
 const base=fixture();
 a.ok(await createRequestSnapshotReader(base.driver).refresh('A',from,to));
 const f=setup();f.revokeAt=base.bindings+1;
 a.deepEqual(await f.refresh(),unknown);
 a.equal(f.bindings,f.revokeAt);a.deepEqual(f.calls,f.expected);
 a.deepEqual(f.view.row('A'),unknown);
});
for(const action of ['сброс','новый запрос'])test(`поздний ответ не меняет строку: ${action}`,async()=>{
 const f=setup(),entered=Promise.withResolvers(),gate=Promise.withResolvers();
 f.pause=raw=>{entered.resolve(true);return gate.promise.then(()=>raw);};
 const old=f.refresh();
 a.equal(await Promise.race([entered.promise,old]),true);
 a.deepEqual(f.calls,f.expected.slice(0,3));
 f.pause=null;f.events=[];
 const reset=action==='сброс';
 if(reset)a.deepEqual(f.view.reset('A'),unknown);
 else a.deepEqual(await f.refresh(),empty);
 gate.resolve();
 a.deepEqual(await old,unknown);
 a.deepEqual(f.view.row('A'),reset?unknown:empty);
 a.deepEqual(f.calls,[...f.expected.slice(0,3),...(reset?[]:f.expected)]);
});
