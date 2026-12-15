'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {createReader}=require(resolve('xpi/shared-reader.js'));
const {createPageSource}=require(resolve('xpi/shared-page.js'));
const date='2026-03-01',from=date+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const unknown={state:'unknown',intervals:[]};
const busy=k=>({state:'busy',intervals:[{start:date+(k==='A'?'T10':'T11')+':00:00.000Z',end:to}]});
const steps=k=>[['identity',k],['folder',k],['calendarView',k,k,from,to],['identity',k],['folder',k]];
function fixture(at,prepare,pause){
 const boxes={},trace=[],order=[];
 for(const k of ['A','B'])boxes[k]={readerSmtp:'reader@local.invalid',gen:1,ownerSmtp:k.toLowerCase()+'@local.invalid',FolderId:k};
 function reply(operation,{readerSmtp,gen,ownerSmtp,FolderId:k},...args){
  trace.push([operation,k,...args]);
  const r={operation,status:'Success',readerSmtp,gen};
  if(operation==='identity')r.rows=[{ownerSmtp,FolderId:k}];
  if(operation==='folder')r.rows=[{FolderId:k,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}];
  if(operation==='calendarView')r.page={folderId:k,from,to,includesLastItemInRange:true,totalItemsInView:1,
   items:[{folderId:k,...busy(k).intervals[0],cancelled:false,busy:'Busy'}]};
  if(trace.length!==at)return Promise.resolve(r);
  return new Promise(resolve=>{
   function settle(){
    const change=prepare(r);
    // The source's registered reaction runs before change, downstream projection after it.
    order.push('resolve');resolve(r);
    queueMicrotask(()=>{change();order.push('change');});
   }
   if(pause)pause.resolve(settle);else queueMicrotask(settle);
  });
 }
 const source=createSharedSource({binding:k=>boxes[k],identity:b=>reply('identity',b),
  folder:b=>reply('folder',b),calendarView:(...args)=>reply('calendarView',...args)});
 const period=createSharedPeriod(source);
 return {source,trace,order,period,select:k=>period.select(k,date,date)};
}
function repair(obj,key,bad){
 const good=obj[key];obj[key]=bad;
 return ()=>{obj[key]=good;};
}
for(const [name,positions,prepare] of [
 ['Read restored',[2,5],r=>repair(r.rows[0].EffectiveRights[0],1,false)],
 ['equal identity row',[1,4],r=>()=>{r.rows[0]={...r.rows[0]};}],
 ['equal rights pair',[2,5],r=>()=>{const rights=r.rows[0].EffectiveRights;rights[0]=rights[0].slice();}],
 ['incomplete page',[3],r=>repair(r.page,'includesLastItemInRange',false)],
 ['foreign page',[3],r=>repair(r.page,'folderId','B')],
 ['foreign item',[3],r=>repair(r.page.items[0],'folderId','B')],
 ['equal items array',[3],r=>()=>{r.page.items=r.page.items.slice();}],
 ['equal item',[3],r=>()=>{const items=r.page.items;items[0]={...items[0]};}]
])for(const at of positions)test(`${name} after settlement at ${at}`,async()=>{
 const f=fixture(at,prepare),result=await f.select('A');
 a.deepEqual(f.order,['resolve','change']);
 a.deepEqual(result,unknown);a.deepEqual(f.period.row(),unknown);
 const prefix=steps('A').slice(0,at);
 a.deepEqual(f.trace,prefix);
 for(const k of ['B','A'])a.deepEqual(await f.select(k),busy(k));
 a.deepEqual(f.trace,[...prefix,...steps('B'),...steps('A')]);
});
test('same promise schedule with stable evidence publishes busy',async()=>{
 const f=fixture(3,()=>()=>{});
 a.deepEqual(await f.select('A'),busy('A'));a.deepEqual(f.period.row(),busy('A'));
 a.deepEqual(f.order,['resolve','change']);a.deepEqual(f.trace,steps('A'));
});
test('a pending denial cannot affect another reader on the same handle or a cached second key',async()=>{
 const pause=Promise.withResolvers();
 const f=fixture(2,r=>repair(r.rows[0].EffectiveRights[0],1,false),pause);
 const reader=createReader(createPageSource(f.source));
 const pending=reader.refresh('A',from,to);
 const settle=await pause.promise;
 a.deepEqual(await reader.refresh('B',from,to),busy('B').intervals);
 a.deepEqual(await f.select('A'),busy('A'));
 settle();
 a.equal(await pending,null);a.equal(reader.peek('A'),null);
 a.deepEqual(reader.peek('B'),busy('B').intervals);a.deepEqual(f.period.row(),busy('A'));
 a.deepEqual(await reader.refresh('A',from,to),busy('A').intervals);
 a.deepEqual(f.trace,[...steps('A').slice(0,2),...steps('B'),...steps('A'),...steps('A')]);
});
