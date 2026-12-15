'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedView}=require(resolve('xpi/shared-view.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const from='2026-12-14T09:00:00.000Z',mid='2026-12-14T10:00:00.000Z',to='2026-12-14T11:00:00.000Z';
const full=['identityRows','folderRows','calendarView','identityRows','folderRows'];
const unknown={state:'unknown',intervals:[]};
const busy=(start,end)=>({state:'busy',intervals:[{start,end}]});
const alice={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A'};
const bob={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B'};

async function fixture(){
 const A={...alice,gen:1},B={...bob,gen:1},bindings={A,B};
 const calls=[],neighborCalls=[];
 const control={read:true,end:mid};
 function reply(b,method,data){
  if(b===B){neighborCalls.push(method);return data;}
  calls.push(method);
  return control.hook?control.hook(calls.length,data):data;
 }
 const view=createSharedView({
  binding:key=>bindings[key],
  identityRows:b=>reply(b,'identityRows',[{...(b===B?bob:alice)}]),
  folderRows:b=>reply(b,'folderRows',[{FolderId:b===B?bob.FolderId:alice.FolderId,
   FolderClass:'IPF.Appointment',EffectiveRights:[['Read',b===B||control.read]]}]),
  calendarView(b,folderId){
   return reply(b,'calendarView',{folderId,from,to,includesLastItemInRange:true,totalItemsInView:1,
    items:[{folderId,start:b===B?mid:from,end:b===B?to:control.end,cancelled:false,busy:'Busy'}]});
  }
 });
 assert.deepEqual(await view.refresh('B',from,to),busy(mid,to));
 const refresh=()=>view.refresh('A',from,to);
 const row=()=>view.row('A');
 function neighbor(){
  assert.deepEqual(view.row('B'),busy(mid,to));
  assert.deepEqual(neighborCalls,full);
 }
 async function recover(prefix){
  assert.deepEqual(row(),unknown);
  assert.deepEqual(calls,prefix);
  neighbor();
  control.hook=null;control.read=true;control.end=to;
  assert.deepEqual(await refresh(),busy(from,to));
  assert.deepEqual(row(),busy(from,to));
  assert.deepEqual(calls,[...prefix,...full]);
  neighbor();
 }
 return {A,bindings,calls,control,refresh,row,neighbor,recover};
}

function change({A,bindings},field){
 if(field==='объект')bindings.A={...A};
 else if(field==='потеря')bindings.A=null;
 else if(field==='ABA'){
  // Между заменой и возвратом нет наблюдателя: сигналом служит только gen.
  bindings.A=bindings.B;
  bindings.A=A;
  A.gen++;
  return;
 }else A[field]=field==='gen'?2:bob[field];
 return ()=>{bindings.A=A;Object.assign(A,alice,{gen:1});};
}

const fields=['потеря','ownerSmtp','FolderId','gen','объект'];
for(const [i,method] of full.entries())for(const field of fields){
 test(`${i+1}: ${method}, ${field} — восстановление в микрозадаче`,async()=>{
  const f=await fixture();
  let restored=false;
  f.control.hook=(n,data)=>{
   if(n===i+1){
    const restore=change(f,field);
    queueMicrotask(()=>{restore();restored=true;});
   }
   return data;
  };
  assert.deepEqual(await f.refresh(),unknown);
  assert.equal(restored,true);
  await f.recover(full.slice(0,i+1));
 });
}

for(const field of [...fields,'ABA']){
 test(`после публикации: ${field}`,async()=>{
  const f=await fixture();
  assert.deepEqual(await f.refresh(),busy(from,mid));
  assert.deepEqual(f.row(),busy(from,mid));
  const restore=change(f,field);
  assert.deepEqual(f.row(),unknown);
  restore?.();
  await f.recover(full);
 });
 for(const n of [4,5])test(`ожидание второй проверки ${full[n-1]}: ${field}`,async()=>{
  const f=await fixture();
  let signal,release;
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.control.hook=(step,data)=>step!==n?data:new Promise(resolve=>{
   release=()=>resolve(data);signal();
  });
  const pending=f.refresh();
  await waiting;
  const prefix=full.slice(0,n);
  assert.deepEqual(f.calls,prefix);
  const restore=change(f,field);
  if(restore){
   assert.deepEqual(f.row(),unknown);
   restore();
  }
  f.neighbor();
  release();
  assert.deepEqual(await pending,unknown);
  await f.recover(prefix);
 });
}

for(const deniedAt of [2,5])test(`review-required не заменяет Read на шаге ${deniedAt}`,async()=>{
 const f=await fixture();
 const actorSmtp='delegate@dept.invalid',binding={gen:1};
 const review=policy.recheck(actorSmtp,alice.ownerSmtp,alice.FolderId,{
  binding:()=>binding,now:()=>15,evidence:()=>({...alice,actorSmtp,calendarPermission:'Editor',
   sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 });
 f.control.hook=(n,data)=>{
  if(n===deniedAt-1)f.control.read=false;
  return data;
 };
 assert.deepEqual(await Promise.all([review,f.refresh()]),['review-required',unknown]);
 await f.recover(full.slice(0,deniedAt));
});
