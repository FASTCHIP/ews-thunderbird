'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const {createReader}=require(resolve('xpi/shared-reader.js'));
const actor='delegate@dept.invalid';
const A={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A'};
const B={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B'};
const from='2026-12-14T09:00:00.000Z',mid='2026-12-14T10:00:00.000Z',to='2026-12-14T11:00:00.000Z';
function proof(scope,revoked=false){
 return {...scope,actorSmtp:actor,calendarPermission:'Editor',sendOnBehalf:true,
  validFromMs:10,expiresAtMs:20,revoked};
}
function check(scope,source){
 return DelegatePolicy.recheck(actor,scope.ownerSmtp,scope.FolderId,source);
}

for(const step of [1,2])for(const kind of ['record','resolved','rejected','getter']){
 test(`разрыв gen при возврате evidence №${step}: ${kind}`,async()=>{
  const binding={gen:1};
  let calls=0,hits=0;
  const result=await check(A,{binding:()=>binding,now:()=>15,evidence(){
   if(++calls!==step)return proof(A);
   binding.gen++;
   queueMicrotask(()=>binding.gen--);
   if(kind==='record')return proof(A);
   const value=kind==='getter'?proof(A):kind==='rejected'?Promise.reject(Error('offline')):Promise.resolve(proof(A));
   return Object.defineProperty(value,'then',{get(){hits++;throw Error('then');}});
  }});
  assert.equal(binding.gen,1);
  assert.equal(hits,0);
  assert.equal(result,'denied');
  assert.equal(calls,step);
  // Дать node:test обнаружить необработанное отклонение до завершения теста.
  if(kind==='rejected')await new Promise(resolve=>setImmediate(resolve));
 });
}

for(const step of [1,2])test(`отзыв нельзя исправить после возврата ответа №${step}`,async()=>{
 const binding={gen:1};
 let calls=0;
 const result=await check(A,{binding:()=>binding,now:()=>15,evidence(){
  const row=proof(A,++calls===step);
  queueMicrotask(()=>{row.revoked=false;});
  return row;
 }});
 assert.equal(result,'denied');
 assert.equal(calls,step);
});

for(const revokeDelegate of [false,true])for(const revokeRead of [false,true]){
 test(`параллельный отзыв: делегат=${revokeDelegate}, Read=${revokeRead}`,async()=>{
  const second=Promise.withResolvers(),items=Promise.withResolvers();
  const evidenceReady=Promise.withResolvers(),itemsReady=Promise.withResolvers();
  const actions=[];
  function delegate(scope){
   const binding={gen:1};
   let calls=0;
   return {binding:()=>binding,now:()=>15,send:()=>actions.push('send'),count:()=>calls,
    evidence(){
     if(++calls===2&&scope===A){evidenceReady.resolve();return second.promise;}
     return proof(scope);
    }};
  }
  const a=delegate(A),b=delegate(B);
  const bindings=new Map([[A,{...A,gen:1}],[B,{...B,gen:1}]]);
  const calls=[];
  let read=true;
  function page(scope){
   return {complete:true,items:[{folderId:scope.FolderId,start:scope===A?from:mid,end:scope===A?mid:to,
    busy:'Busy',cancelled:false,get subject(){actions.push('subject');}}]};
  }
  const reader=createReader({binding:key=>bindings.get(key),write:()=>actions.push('write'),
   identityRows(binding){
    if(binding===bindings.get(A))calls.push('identity');
    return [{...(binding===bindings.get(A)?A:B)}];
   },
   folderRows(binding){
    const primary=binding===bindings.get(A);
    if(primary)calls.push(['Read',read]);
    return [{FolderId:primary?A.FolderId:B.FolderId,FolderClass:'IPF.Appointment',
     EffectiveRights:[['Read',primary?read:true],['Modify',true]]}];
   },
   items(binding){
    if(binding===bindings.get(B))return page(B);
    calls.push('items');itemsReady.resolve();return items.promise;
   }});
  const pending=Promise.all([check(A,a),reader.refresh(A,from,to)]);
  await Promise.all([evidenceReady.promise,itemsReady.promise]);
  assert.equal(reader.peek(A),null);
  read=!revokeRead;
  const [control,busy]=await Promise.all([check(B,b),reader.refresh(B,from,to)]);
  assert.equal(control,'review-required');
  assert.deepEqual(busy,[{start:mid,end:to}]);
  second.resolve(proof(A,revokeDelegate));
  items.resolve(page(A));
  const [decision,window]=await pending;
  assert.equal(decision,revokeDelegate?'denied':'review-required');
  assert.deepEqual(window,revokeRead?null:[{start:from,end:mid}]);
  assert.equal(reader.peek(A),window);
  assert.equal(reader.peek(B),busy);
  assert.deepEqual([a.count(),b.count()],[2,2]);
  assert.deepEqual(calls,['identity',['Read',true],'items','identity',['Read',!revokeRead]]);
  assert.deepEqual(actions,[]);
 });
}
