'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {recheck}=require(require('node:path').resolve('xpi/delegate-policy.js'));
const actor='delegate@dept.invalid';
const A={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A+/=='};
const B={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B+/=='};

function fixture(scope){
 const first={...scope,actorSmtp:actor,calendarPermission:'Editor',sendOnBehalf:true,
  validFromMs:10,expiresAtMs:20,revoked:false};
 const s={first,second:{...first},binding:{gen:0},now:15,calls:[]};
 s.source={binding:()=>s.binding,now:()=>s.now,evidence(binding){
  s.calls.push(binding);
  return s.calls.length===1?s.first:s.second;
 }};
 s.run=()=>recheck(actor,scope.ownerSmtp,scope.FolderId,s.source);
 return s;
}

test('два независимых чтения дают только ручную проверку',async()=>{
 for(const scope of [A,B]){
  const s=fixture(scope);
  a.equal(await s.run(),'review-required');
  a.equal(s.calls.length,2);
  for(const binding of s.calls)a.equal(binding,s.binding);
 }
});

test('невалидный первый ответ или смена поколения до него останавливают чтение',async()=>{
 for(const change of [s=>s.first.revoked=true,s=>s.first.validFromMs=16,
  s=>s.first.ownerSmtp=B.ownerSmtp,s=>s.binding.gen++,s=>s.binding={gen:0},s=>s.now--]){
  const s=fixture(A),pending=Promise.withResolvers();
  s.source.evidence=b=>{s.calls.push(b);return pending.promise;};
  const result=s.run();
  change(s);
  pending.resolve(s.first);
  a.equal(await result,'denied');
  a.equal(s.calls.length,1);
 }
});

test('ожидание второго ответа: изменения в одном ящике не затрагивают другой',async()=>{
 for(const [scope,other] of [[A,B],[B,A]]){
  for(const change of [s=>s.binding.gen++,s=>s.binding={gen:0},s=>s.now--,s=>s.now=20,
   s=>{s.now=20;s.second.expiresAtMs=30;},
   s=>{s.now=20;s.first.expiresAtMs=s.second.expiresAtMs=30;},
   s=>s.first.revoked=true,s=>s.second=s.first,s=>s.second.revoked=true,
   s=>s.second.actorSmtp=other.ownerSmtp,s=>s.second.ownerSmtp=other.ownerSmtp,
   s=>s.second.FolderId=other.FolderId,s=>s.second.calendarPermission='Reviewer',
   s=>s.second.sendOnBehalf=false,s=>s.second.nowMs=15,s=>s.second.validFromMs=11,
   s=>s.now=NaN,s=>s.second=null]){
   const s=fixture(scope),control=fixture(other);
   const entered=Promise.withResolvers(),pending=Promise.withResolvers();
   s.source.evidence=b=>{
    if(s.calls.push(b)===1)return s.first;
    entered.resolve();return pending.promise;
   };
   const result=s.run();
   await entered.promise;
   change(s);
   a.equal(await control.run(),'review-required');
   pending.resolve(s.second);
   a.equal(await result,'denied',String(change));
   a.equal(s.calls.length,2);
  }
 }
});

test('синхронный ответ с then не подменяет отзыв и не вызывает геттер',async()=>{
 for(const step of [1,2]){
  const s=fixture(A);
  let hits=0;
  s.source.evidence=b=>s.calls.push(b)===step?{
   ...s.first,revoked:true,get then(){hits++;return resolve=>resolve({...s.first});}
  }:{...s.first};
  a.equal(await s.run(),'denied');
  a.equal(hits,0);
  a.equal(s.calls.length,step);
 }
});

test('сбои источника и некорректные данные дают отказ',async()=>{
 for(const key of ['binding','now','evidence']){
  const s=fixture(A);
  s.source[key]=()=>{throw Error('unavailable');};
  a.equal(await s.run(),'denied');
 }
 for(const gen of [undefined,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]){
  const s=fixture(A);s.binding.gen=gen;
  a.equal(await s.run(),'denied');
 }
 const s=fixture(A);
 s.source.evidence=async b=>{if(s.calls.push(b)===1)return s.first;throw Error('offline');};
 a.equal(await s.run(),'denied');
 a.equal(s.calls.length,2);
 let hits=0;
 const t=fixture(B);
 Object.defineProperty(t.second,'revoked',{get(){hits++;return false;}});
 a.equal(await t.run(),'denied');
 a.equal(hits,0);
});
