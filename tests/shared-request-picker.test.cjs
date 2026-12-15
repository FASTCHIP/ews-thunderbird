'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotPicker}=require(resolve('xpi/shared-picker.js'));
const at=h=>`2024-01-01T${String(h).padStart(2,'0')}:00:00.000Z`;
const unknown={state:'unknown',intervals:[]},empty={state:'empty',intervals:[]};
const busy=(lo,hi)=>({state:'busy',intervals:[{start:at(lo),end:at(hi)}]});
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const scope={readerSmtp:'r@local.invalid',gen:1};
 const A={...scope,ownerSmtp:'a@local.invalid',FolderId:'A&B'};
 const B={...scope,ownerSmtp:'b@local.invalid',FolderId:'B'};
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 const calls=[],f={A,B,allowed:true};
 const driver={
  binding:key=>key==='A'?A:key==='B'?B:null,
  identity(...args){
   calls.push(['identity',...args]);
   const {FolderId}=args[0];
   const ownerSmtp=calls.length===f.mismatchAt?B.ownerSmtp:args[0].ownerSmtp;
   return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },
  folder(...args){
   calls.push(['folder',...args]);
   const CalendarFolder={FolderId:{Id:args[0].FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',String(f.allowed)]]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   calls.push(['calendarView',...args]);
   const [binding,folderId,from,to]=args;
   const Items=f.empty?[]:[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},
    Start:at(binding===A?1:10),End:at(binding===A?8:12),IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:String(!f.partial)};
   const raw=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   return f.pause?f.pause(raw):raw;
  }
 };
 f.picker=createRequestSnapshotPicker(driver);
 f.select=(key,lo=0,hi=18)=>f.picker.select(key,at(lo),at(hi),'<foreign/>');
 f.check=(binding,lo=0,hi=18,count=5)=>{
  const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
   '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
   '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
   `<m:CalendarView MaxEntriesReturned="1000" StartDate="${at(lo)}" EndDate="${at(hi)}"/>`+
   `<m:ParentFolderIds><t:FolderId Id="${binding===A?'A&amp;B':'B'}"/></m:ParentFolderIds></m:FindItem>`;
  const proof=[['identity',binding],['folder',binding]];
  const expected=[...proof,['calendarView',binding,binding.FolderId,at(lo),at(hi),xml],...proof];
  a.deepEqual(calls,expected.slice(0,count));
  for(const call of calls)a.equal(call[1],binding);
  calls.length=0;
 };
 f.noReads=()=>a.deepEqual(calls,[]);
 return f;
}
test('выбор ящика и периода: только четыре метода и собственный XML',async()=>{
 const {picker,select,check,A,B}=fixture();
 a.deepEqual(Reflect.ownKeys(picker).sort(),['clear','reset','row','select']);
 a.deepEqual(picker.row(),unknown);
 a.deepEqual(await select('A',2,7),busy(2,7));check(A,2,7);
 const pending=select('B');
 a.deepEqual(picker.row(),unknown);
 picker.reset('A');
 a.deepEqual(await pending,busy(10,12));
 a.deepEqual(picker.row(),busy(10,12));check(B);
});
for(const action of ['новый период','A → B → A','reset','clear'])test(`отложенный CalendarView: ${action}`,async()=>{
 const f=fixture(),{picker,select,check,A,B}=f;
 a.deepEqual(await select('A'),busy(1,8));check(A);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 f.pause=raw=>{entered.resolve(true);return gate.promise.then(()=>raw);};
 const old=select('A',2,7);
 a.deepEqual(picker.row(),unknown);
 a.equal(await Promise.race([entered.promise,old]),true);
 a.deepEqual(picker.row(),unknown);check(A,2,7,3);
 f.pause=null;
 let expected=unknown;
 if(action==='reset')a.deepEqual(picker.reset('A'),unknown);
 else if(action==='clear')a.deepEqual(picker.clear(),unknown);
 else{
  if(action==='A → B → A'){
   a.deepEqual(await select('B'),busy(10,12));check(B);
  }
  const current=select('A',4,6);
  a.deepEqual(picker.row(),unknown);
  expected=busy(4,6);
  a.deepEqual(await current,expected);check(A,4,6);
 }
 a.deepEqual(picker.row(),expected);
 gate.resolve();
 a.deepEqual(await old,unknown);
 a.deepEqual(picker.row(),expected);f.noReads();
});
test('отзыв привязки и отказ в чтении: старый результат не возвращается',async()=>{
 const f=fixture(),{picker,select,check,A}=f;
 a.deepEqual(await select('A'),busy(1,8));check(A);
 A.gen++;
 a.deepEqual(picker.row(),unknown);
 A.gen--;
 a.deepEqual(picker.row(),unknown);f.noReads();
 a.deepEqual(await select('A'),busy(1,8));check(A);
 f.allowed=false;
 a.deepEqual(await select('A'),unknown);check(A,0,18,2);
 f.allowed=true;
 a.deepEqual(picker.row(),unknown);f.noReads();
});
test('несовпадение владельца прерывает первое или повторное подтверждение',async()=>{
 const f=fixture();
 for(const count of [1,4]){
  f.mismatchAt=count;
  a.deepEqual(await f.select('A'),unknown);
  a.deepEqual(f.picker.row(),unknown);f.check(f.A,0,18,count);
 }
});
test('только полная пустая страница даёт empty',async()=>{
 const f=fixture(),{picker,select,check,A}=f;
 f.empty=true;
 a.deepEqual(await select('A'),empty);
 a.deepEqual(picker.row(),empty);check(A);
 f.partial=true;
 for(const blank of [true,false]){
  f.empty=blank;
  a.deepEqual(await select('A'),unknown);
  a.deepEqual(picker.row(),unknown);check(A,0,18,3);
 }
});
