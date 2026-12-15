'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {recheck}=require(resolve('xpi/delegate-policy.js'));
const {createReader}=require(resolve('xpi/shared-reader.js'));
const actor='delegate@dept.invalid',owner='alice@dept.invalid';
const other={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B'};
const start='2026-12-14T09:00:00.000Z',end='2026-12-14T10:00:00.000Z';
function proof(){
 return {actorSmtp:actor,ownerSmtp:owner,FolderId:'Cal-A',calendarPermission:'Editor',
  sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false};
}

for(const scenario of ['revoked','actorSmtp','ownerSmtp','геттер','отклонённый Promise',
 'перестановка сторон','новый binding с тем же gen','gen A→B→A','два свежих ответа']){
 test(`возврат второго evidence: ${scenario}; независимое чтение другого ящика`,async()=>{
  const actions=[],calls=[],original={gen:1},first=proof(),second=proof();
  const forbidden=()=>actions.push('действие или геттер');
  let binding=original,restored=false;
  const source={binding:()=>binding,now:()=>15,send:forbidden,write:forbidden,evidence(handle){
   if(calls.push(handle)===1)return first;
   switch(scenario){
    case 'revoked':case 'отклонённый Promise':first.revoked=true;break;
    case 'actorSmtp':case 'ownerSmtp':first[scenario]=other.ownerSmtp;break;
    case 'геттер':Object.defineProperty(first,'revoked',{get:forbidden,configurable:true});break;
    case 'перестановка сторон':second.actorSmtp=owner;second.ownerSmtp=actor;break;
    case 'новый binding с тем же gen':binding={gen:original.gen};break;
    case 'gen A→B→A':binding.gen=2;break;
   }
   queueMicrotask(()=>{
    Object.defineProperties(first,Object.getOwnPropertyDescriptors(proof()));
    binding=original;binding.gen=1;restored=true;
   });
   if(scenario==='отклонённый Promise')return Object.defineProperty(Promise.reject(Error('offline')),'then',{get:forbidden});
   return scenario==='revoked'?second:Promise.resolve(second);
  }};
  const handle={...other,gen:1};
  const reader=createReader({binding:()=>handle,write:forbidden,identityRows:()=>[{...other}],
   folderRows:()=>[{FolderId:other.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}],
   items:()=>({complete:true,items:[{folderId:other.FolderId,start,end,busy:'Busy',cancelled:false,
    get subject(){forbidden();}}]})});
  const [decision,busy]=await Promise.all([recheck(actor,owner,'Cal-A',source),reader.refresh(other,start,end)]);
  if(scenario==='отклонённый Promise')await new Promise(done=>setImmediate(done));
  assert.equal(restored,true);
  assert.deepEqual(first,proof());
  assert.equal(calls.length,2);
  for(const call of calls)assert.equal(call,original);
  assert.deepEqual(busy,[{start,end}]);
  assert.equal(reader.peek(other),busy);
  assert.deepEqual(actions,[]);
  assert.equal(decision,scenario==='два свежих ответа'?'review-required':'denied');
 });
}
