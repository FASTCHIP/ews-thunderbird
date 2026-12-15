'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestReader}=require(resolve('xpi/shared-reader.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const ownerSmtp='owner@example.invalid',FolderId='Cal+A/01=';
const from='2026-04-10T08:00:00.123Z',to='2026-04-10T18:00:00.456Z';
const interval={start:'2026-04-10T09:00:00.000Z',end:'2026-04-10T10:00:00.000Z'};
const xml='<m:FindItem Traversal="Shallow">'+
 '<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/>'+
 '<t:FieldURI FieldURI="calendar:Start"/>'+
 '<t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/>'+
 '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
 '</t:AdditionalProperties></m:ItemShape>'+
 '<m:CalendarView MaxEntriesReturned="1000" StartDate="2026-04-10T08:00:00.123Z" EndDate="2026-04-10T18:00:00.456Z"/>'+
 '<m:ParentFolderIds><t:FolderId Id="Cal+A/01="/></m:ParentFolderIds></m:FindItem>';
const pair=['identityRows','folderRows'],full=[...pair,'items',...pair];

async function open(){
 const calls=[],boxes=new Map(),traps={};
 for(const name of ['write','create','update','delete','send','sendOnBehalf','addDelegate','updateDelegate','removeDelegate'])
  traps[name]=(...args)=>calls.push([name,...args]);
 for(const key of ['a','b']){
  const readerSmtp=`${key}@example.invalid`,binding={readerSmtp,ownerSmtp,FolderId,gen:7};
  const decision=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
   ...traps,binding:()=>binding,now:()=>10,
   evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',
    sendOnBehalf:true,validFromMs:1,expiresAtMs:20,revoked:false})
  });
  assert.equal(decision,'review-required');
  boxes.set(key,{binding,read:true,identity:{ownerSmtp,FolderId},folder:FolderId});
 }
 assert.deepEqual(calls,[]);
 const box=b=>boxes.get(b.readerSmtp[0]);
 const reader=createRequestReader({
  ...traps,binding:key=>boxes.get(key)?.binding,
  identityRows(...args){
   calls.push(['identityRows',...args]);
   const state=box(args[0]);
   state.rows=[{...state.identity}];
   return state.rows;
  },
  folderRows(...args){
   calls.push(['folderRows',...args]);
   const state=box(args[0]);
   state.onFolder?.(state);
   return [{FolderId:state.folder,FolderClass:'IPF.Appointment',
    EffectiveRights:[['Read',state.read],['Modify',true],['ViewPrivateItems',true]]}];
  },
  items(...args){
   calls.push(['items',...args]);
   const state=box(args[0]);
   state.onPage?.(state);
   return {complete:true,items:[{folderId:FolderId,...interval,busy:'Busy',cancelled:false,
    get Subject(){calls.push(['Subject']);},get Body(){calls.push(['Body']);}}]};
  }
 });
 assert.deepEqual(Object.keys(reader).sort(),['peek','refresh','reset']);
 // Проверяем журнал снаружи: исключение внутри источника может превратиться в отказ.
 function check(binding,trace){
  assert.deepEqual(calls.map(([name])=>name),trace);
  for(const [name,b,...rest] of calls){
   assert.equal(b,binding);
   assert.deepEqual(rest,name==='items'?[FolderId,from,to,xml]:[]);
  }
  calls.length=0;
 }
 return {boxes,check,refresh:key=>reader.refresh(key,from,to),peek:key=>reader.peek(key)};
}

for(const [reason,change,trace] of [
 ['Read=false',s=>{s.read=false;},pair],
 ['чужой владелец',s=>{s.identity.ownerSmtp='other@example.invalid';},['identityRows']],
 ['чужая папка в identityRows',s=>{s.identity.FolderId='Other';},['identityRows']],
 ['чужая папка в folderRows',s=>{s.folder='Other';},pair],
 ['отзыв identity во время folderRows',s=>{s.onFolder=x=>{x.rows[0].ownerSmtp='other@example.invalid';};},pair],
 ['равная замена строки identity',s=>{s.onFolder=x=>{x.rows[0]={...x.rows[0]};};},pair],
 ['равная замена привязки',s=>{s.onFolder=x=>{x.binding={...x.binding};};},pair]
])test(`review-required не разрешает FindItem: ${reason}`,async()=>{
 const f=await open(),state=f.boxes.get('b'),original=state.binding;
 change(state);
 assert.equal(await f.refresh('b'),null);
 assert.equal(f.peek('b'),null);
 f.check(original,trace);
});

test('FindItem: пять чтений, только занятость; право читателя А не действует для Б',async()=>{
 const f=await open(),a=f.boxes.get('a'),b=f.boxes.get('b');
 b.read=false;
 assert.deepEqual(await f.refresh('a'),[interval]);
 assert.deepEqual(f.peek('a'),[interval]);
 assert.equal(f.peek('b'),null);
 f.check(a.binding,full);
 assert.equal(await f.refresh('b'),null);
 assert.equal(f.peek('b'),null);
 assert.deepEqual(f.peek('a'),[interval]);
 f.check(b.binding,pair);
});

test('повторный Read=false после страницы скрывает и новую, и прежнюю занятость',async()=>{
 const f=await open(),a=f.boxes.get('a');
 assert.deepEqual(await f.refresh('a'),[interval]);
 f.check(a.binding,full);
 a.onPage=s=>{s.read=false;};
 const pending=f.refresh('a');
 assert.equal(f.peek('a'),null);
 assert.equal(await pending,null);
 assert.equal(f.peek('a'),null);
 f.check(a.binding,full);
});
