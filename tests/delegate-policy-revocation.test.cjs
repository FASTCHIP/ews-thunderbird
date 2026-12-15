'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {recheck}=require(require('node:path').resolve('xpi/delegate-policy.js'));

const full=['now1','evidence1','now2','evidence2','now3'];
async function check(step,scenario,expected,prefix){
 const first={actorSmtp:'delegate@dept.invalid',ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A',
  calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false};
 const second={...first},original={gen:1},calls=[],handles=[];
 let binding=original,reads=0,ticks=0;
 const source={
  binding:()=>binding,
  now(){
   calls.push(`now${++ticks}`);
   if(ticks===step+1){
    binding=original;
    original.gen=1;
    first.revoked=false;
    if(scenario==='отзыв в now')original.gen++;
   }
   return 15;
  },
  evidence(handle){
   handles.push(handle);
   calls.push(`evidence${++reads}`);
   const row=reads===1?first:second;
   if(reads!==step)return Promise.resolve(row);
   return Promise.resolve().then(()=>{
    if(scenario==='binding')binding={gen:original.gen};
    if(scenario==='gen')original.gen++;
    if(scenario==='первая строка')first.revoked=true;
    if(scenario==='отклонение')throw Error('offline');
    return row;
   });
  }
 };
 const decision=await recheck(first.actorSmtp,first.ownerSmtp,first.FolderId,source);
 if(scenario==='отклонение')await new Promise(done=>setImmediate(done));
 assert.equal(decision,expected);
 assert.deepEqual(calls,full.slice(0,prefix));
 for(const handle of handles)assert.equal(handle,original);
}

for(const step of [1,2]){
 for(const scenario of ['binding','gen','отклонение']){
  test(`evidence${step}: ${scenario} останавливает проверку до now`,()=>
   check(step,scenario,'denied',step*2));
 }
 test(`после evidence${step} сам now отзывает gen`,()=>
  check(step,'отзыв в now','denied',step*2+1));
}
test('now не должен успеть восстановить первую строку после второго ответа',()=>
 check(2,'первая строка','denied',4));
test('два независимых ответа дают только ручную проверку',()=>
 check(2,'контроль','review-required',5));
