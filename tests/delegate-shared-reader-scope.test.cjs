'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createReader}=require(resolve('xpi/shared-reader.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const A='a@dept.invalid',B='b@dept.invalid',ownerSmtp='owner@dept.invalid',FolderId='Cal';
const from='2026-12-14T09:00:00.000Z',mid='2026-12-14T10:00:00.000Z',to='2026-12-14T11:00:00.000Z';
const first={start:from,end:mid},second={start:mid,end:to};
const proof=['identityRows','folderRows'],full=[...proof,'items',...proof];

async function review(actorSmtp){
 const binding={gen:1},calls=[];
 const result=await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>binding,now:()=>10,
  evidence(){
   calls.push(actorSmtp);
   return {actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:1,expiresAtMs:20,revoked:false};
  }
 });
 assert.equal(result,'review-required');
 assert.deepEqual(calls,[actorSmtp,actorSmtp]);
}
function fixture(){
 const binding={readerSmtp:A,ownerSmtp,FolderId,gen:7},calls=[];
 const state={read:true,interval:first,hits:0};
 const reader=createReader({
  binding:key=>key==='calendar'?binding:null,
  identityRows(){calls.push('identityRows');return [{ownerSmtp,FolderId}];},
  folderRows(){
   calls.push('folderRows');
   return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.read]]}];
  },
  items(b,folderId,lo,hi){
   calls.push('items');
   assert.equal(b,binding);assert.deepEqual([folderId,lo,hi],[FolderId,from,to]);
   const page={complete:true,items:[{folderId,...state.interval,busy:'Busy',cancelled:false,
    get subject(){state.hits++;}}]};
   return state.hook?state.hook(page):page;
  }
 });
 return {binding,calls,state,refresh:()=>reader.refresh('calendar',from,to),peek:()=>reader.peek('calendar')};
}
for(const pending of [true,false])test(`смена A на B: ${pending?'ожидание items':'peek после загрузки'}`,async()=>{
 const {binding,calls,state,refresh,peek}=fixture();
 await review(A);
 const prefix=pending?[...proof,'items']:full;
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 if(pending)state.hook=async page=>{entered.resolve();await release.promise;return page;};
 const result=refresh();
 if(pending)await entered.promise;
 else {assert.deepEqual(await result,[first]);assert.deepEqual(peek(),[first]);}
 assert.deepEqual(calls,prefix);
 binding.readerSmtp=B;
 await review(B);
 if(pending){release.resolve();assert.equal(await result,null);}
 assert.equal(peek(),null);
 binding.readerSmtp=A;
 assert.equal(peek(),null);
 assert.deepEqual(calls,prefix);
 binding.readerSmtp=B;
 state.hook=null;state.interval=second;state.read=false;
 assert.equal(await refresh(),null);assert.equal(peek(),null);
 assert.deepEqual(calls,[...prefix,...proof]);
 state.read=true;
 assert.deepEqual(await refresh(),[second]);assert.deepEqual(peek(),[second]);
 assert.deepEqual(calls,[...prefix,...proof,...full]);assert.equal(state.hits,0);
});
test('наблюдаемая смена при вызове items не исправляется микрозадачей',async()=>{
 const {binding,calls,state,refresh,peek}=fixture();
 state.hook=page=>{
  binding.readerSmtp=B;
  queueMicrotask(()=>{binding.readerSmtp=A;});
  return Promise.resolve(page);
 };
 assert.equal(await refresh(),null);assert.equal(binding.readerSmtp,A);
 assert.equal(peek(),null);assert.deepEqual(calls,[...proof,'items']);
});
test('отсутствие readerSmtp допустимо только пока поле не появляется и не исчезает',async()=>{
 for(const legacy of [true,false]){
  const {binding,calls,refresh,peek}=fixture();
  if(legacy)delete binding.readerSmtp;
  assert.deepEqual(await refresh(),[first]);assert.deepEqual(peek(),[first]);
  if(legacy)binding.readerSmtp=A;else delete binding.readerSmtp;
  assert.equal(peek(),null);assert.deepEqual(calls,full);
 }
});
test('геттер и явный undefined не заменяют отсутствие readerSmtp',async()=>{
 for(const mode of ['own','inherited','undefined','cached']){
  const {binding,calls,refresh,peek}=fixture();
  let hits=0;
  if(mode==='cached')assert.deepEqual(await refresh(),[first]);
  delete binding.readerSmtp;
  if(mode==='undefined')binding.readerSmtp=undefined;
  else {
   const target=mode==='inherited'?{}:binding;
   if(target!==binding)Object.setPrototypeOf(binding,target);
   Object.defineProperty(target,'readerSmtp',{get(){hits++;return A;}});
  }
  assert.equal(peek(),null);assert.equal(await refresh(),null);
  assert.equal(hits,0);assert.deepEqual(calls,mode==='cached'?full:[]);
 }
});
