'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const date='2026-03-01',from=date+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const unknown={state:'unknown',intervals:[]};
const busy=k=>({state:'busy',intervals:[{start:date+(k==='A'?'T10':'T11')+':00:00.000Z',end:date+'T12:00:00.000Z'}]});
const steps=k=>[['identity',k],['folder',k],['calendarView',k,k,from,to],['identity',k],['folder',k]];
function fixture(change){
 const trace=[],boxes={};let hits=0;
 for(const k of ['A','B'])boxes[k]={readerSmtp:'reader@local.invalid',gen:1,ownerSmtp:k.toLowerCase()+'@local.invalid',FolderId:k};
 function reply(operation,{readerSmtp,gen,ownerSmtp,FolderId:k},...args){
  trace.push([operation,k,...args]);
  const r={operation,status:'Success',readerSmtp,gen};
  if(operation==='identity')r.rows=[{ownerSmtp,FolderId:k}];
  if(operation==='folder')r.rows=[{FolderId:k,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}];
  if(operation==='calendarView')r.page={folderId:k,from,to,includesLastItemInRange:true,totalItemsInView:1,
   items:[{folderId:k,...busy(k).intervals[0],cancelled:false,busy:'Busy',get subject(){hits++;throw Error();}}]};
  return change(r,trace.length);
 }
 const source=createSharedSource({binding:k=>boxes[k],identity:b=>reply('identity',b),folder:b=>reply('folder',b),
  calendarView:(...args)=>reply('calendarView',...args)});
 return {trace,period:createSharedPeriod(source),other:createSharedPeriod(source),hits:()=>hits};
}
const select=(period,k='A')=>period.select(k,date,date);
for(const field of ['status','operation','gen','readerSmtp','rows','page','accessor']){
 test(`late ${field} change stops the current selection even with queued repair`,async()=>{
  for(const [at,during] of [[1,2],[2,3],[3,4],[4,5],[1,5],[3,5]]){
   if(field==='page'&&at!==3||field==='rows'&&at===3)continue;
   for(const asyncReply of [false,true]){
    let saved,hits=0;
    const f=fixture((r,i)=>{
     if(i===at)saved=r;
     if(i===during){
      const key=field==='accessor'?'status':field,original=Object.getOwnPropertyDescriptor(saved,key);
      if(field==='accessor')Object.defineProperty(saved,key,{get(){hits++;return original.value;}});
      else saved[key]=field==='page'?{...saved.page}:field==='rows'?saved.rows.slice():
       {status:'Error',operation:'other',gen:2,readerSmtp:'other@local.invalid'}[key];
      queueMicrotask(()=>Object.defineProperty(saved,key,original));
     }
     return asyncReply?Promise.resolve(r):r;
    });
    a.deepEqual(await select(f.period),unknown);a.deepEqual(f.period.row(),unknown);
    const prefix=steps('A').slice(0,during);
    a.deepEqual(f.trace,prefix);
    for(const k of ['B','A'])a.deepEqual(await select(f.period,k),busy(k));
    a.deepEqual(f.trace,[...prefix,...steps('B'),...steps('A')]);a.equal(hits,0);a.equal(f.hits(),0);
   }
  }
 });
}
test('a change at promise settlement or before publication revokes only the active proof',async()=>{
 for(const at of [3,5]){
  let first;
  const f=fixture((r,i)=>{
   if(i===1)first=r;
   if(i!==at)return r;
   if(at===5){queueMicrotask(()=>{r.rows=r.rows.slice();});return r;}
   return new Promise(resolve=>queueMicrotask(()=>{
    first.status='Error';resolve(r);queueMicrotask(()=>{first.status='Success';});
   }));
  });
  a.deepEqual(await select(f.period),unknown);a.deepEqual(f.period.row(),unknown);
  a.deepEqual(f.trace,steps('A').slice(0,at));a.equal(f.hits(),0);
 }
});
test('parallel selections do not inherit completed envelopes',async()=>{
 for(const key of ['A','B']){
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();let old;
  const f=fixture((r,i)=>{
   if(i===3){entered.resolve();return resume.promise.then(()=>r);}
   if(i===6)old=r;
   return r;
  });
  const pending=select(f.period);
  await entered.promise;
  a.deepEqual(await select(f.other,key),busy(key));
  old.status='Error';resume.resolve();
  a.deepEqual(await pending,busy('A'));a.deepEqual(f.other.row(),busy(key));
  a.deepEqual(await select(f.other,key),busy(key));
  a.deepEqual(f.trace,[...steps('A').slice(0,3),...steps(key),...steps('A').slice(3),...steps(key)]);a.equal(f.hits(),0);
 }
});
