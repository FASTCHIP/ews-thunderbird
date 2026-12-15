'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const file='xpi/delegate-policy.js';
const {evaluate}=require(require('node:path').resolve(file));
const actor='delegate@dept.invalid',owner='owner@dept.invalid',id='AbC+/==';
const proof=Object.freeze({actorSmtp:'delegate@dept.invalid',ownerSmtp:'owner@dept.invalid',
 FolderId:'AbC+/==',calendarPermission:'Editor',sendOnBehalf:true,
 validFromMs:10,expiresAtMs:20,revoked:false});
const nowMs=15;
const deny=e=>a.equal(evaluate(actor,owner,id,e,nowMs),'denied');

test('complete evidence only requests manual review in both module forms',()=>{
 a.equal(evaluate(actor,owner,id,proof,nowMs),'review-required');
 const ctx={actor,owner,id,nowMs,json:JSON.stringify(proof)};
 const vm=require('node:vm');
 vm.runInNewContext(require('node:fs').readFileSync(file,'utf8'),ctx);
 a.equal(vm.runInNewContext('DelegatePolicy.evaluate(actor,owner,id,JSON.parse(json),nowMs)',ctx),'review-required');
});
test('bind both independent roles and the exact opaque folder Id',()=>{
 const other='other@dept.invalid';
 for(const [who,whose,folder] of [[other,owner,id],[actor,other,id],[owner,actor,id],[actor,owner,id.toLowerCase()]])
  a.equal(evaluate(who,whose,folder,proof,nowMs),'denied');
 for(const patch of [{actorSmtp:other},{ownerSmtp:other},{actorSmtp:owner,ownerSmtp:actor},{FolderId:'other'}])
  deny({...proof,...patch});
 a.equal(evaluate(actor,actor,id,{...proof,ownerSmtp:actor},nowMs),'denied');
});
test('even matching malformed inputs cannot pass or trigger coercion',()=>{
 let calls=0;
 const obj={toString(){calls++;return actor;}};
 for(const v of ['',null,undefined,42,obj,[actor],' a@dept.invalid','x..y@dept.invalid','x@-dept.invalid',
  'x@dept.invalid;z@dept.invalid','K@dept.invalid','x@@dept.invalid',actor.toUpperCase()]){
  a.equal(evaluate(v,owner,id,{...proof,actorSmtp:v},nowMs),'denied');
  a.equal(evaluate(actor,v,id,{...proof,ownerSmtp:v},nowMs),'denied');
 }
 for(const v of ['',null,42,[id],obj,' ',id+'\n','a b'])
  a.equal(evaluate(actor,owner,v,{...proof,FolderId:v},nowMs),'denied');
 a.equal(calls,0);
});
test('current half-open interval and explicit non-revocation required',()=>{
 for(const t of [10,19])a.equal(evaluate(actor,owner,id,proof,t),'review-required');
 for(const revoked of [true,'false',0,null])deny({...proof,revoked});
 for(const t of [9,20,21])a.equal(evaluate(actor,owner,id,proof,t),'denied');
 for(const key of ['validFromMs','expiresAtMs'])
  for(const v of [NaN,Infinity,-1,Number.MAX_SAFE_INTEGER+1,String(proof[key]),proof[key]+0.5])deny({...proof,[key]:v});
});
test('require a separate safe integer clock even for legacy evidence',()=>{
 a.equal(evaluate(actor,owner,id,proof),'denied');
 a.equal(evaluate(actor,owner,id,{...proof,nowMs}),'denied');
 for(const t of [undefined,null,NaN,Infinity,-1,Number.MAX_SAFE_INTEGER+1,String(nowMs),nowMs+0.5,[nowMs]])
  a.equal(evaluate(actor,owner,id,proof,t),'denied');
});
test('reject embedded clocks even when matching or forged on an expired copy',()=>{
 const copy={...proof,nowMs};
 a.equal(evaluate(actor,owner,id,copy,21),'denied');
 deny(copy);
 let calls=0;
 deny(Object.defineProperty({...proof},'nowMs',{get(){calls++;return nowMs;}}));
 a.equal(calls,0);
});
test('recheck revocation on the same evidence within its validity interval',()=>{
 const current={...proof};
 a.equal(evaluate(actor,owner,id,current,nowMs),'review-required');
 current.revoked=true;
 deny(current);
});
test('no substitute for Editor and explicit sendOnBehalf together',()=>{
 for(const calendarPermission of ['Read','Modify','SendAs','editor',['Editor'],true])deny({...proof,calendarPermission});
 for(const sendOnBehalf of [false,'true',1,[true],new Boolean(true)])deny({...proof,sendOnBehalf});
 deny({...proof,calendarPermission:'Read',Modify:true,SendAs:true,sendOnBehalf:false});
});
test('reject incomplete, inherited and accessor evidence without reading getters',()=>{
 let calls=0;
 for(const key of Object.keys(proof)){
  const copy={...proof};delete copy[key];
  deny(copy);
  deny(Object.assign(Object.create({[key]:proof[key]}),copy));
  deny(Object.defineProperty(copy,key,{enumerable:true,get(){calls++;return proof[key];}}));
 }
 a.equal(calls,0);
});
test('fail closed on aliases, unrelated data and inspection failures',()=>{
 for(const e of [undefined,null,{},[proof],Object.assign(Object.create({revoked:true}),proof),
  new Proxy(proof,{ownKeys(){throw Error('unavailable');}})])deny(e);
 for(const key of ['folderId','OwnerSmtp','Read','Modify','SendAs','guests','ViewPrivateItems',Symbol()])
  deny({...proof,[key]:true});
 deny(Object.defineProperty({...proof},'Revoked',{value:true}));
});
