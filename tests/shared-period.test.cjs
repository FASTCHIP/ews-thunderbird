'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const midnight=date=>date+'T00:00:00.000Z';
const busy=(first,after)=>({state:'busy',intervals:[{start:midnight(first),end:midnight(after)}]});
const unknown={state:'unknown',intervals:[]};
const leap='2024-02-29',march='2024-03-01';
function fixture(){
 const boxes=new Map(['A','B'].map(key=>[key,{ownerSmtp:key.toLowerCase()+'@dept.invalid',FolderId:key,gen:0}]));
 const trace=[];
 const source={
  allowed:true,lookups:0,privateReads:0,
  binding(key){this.lookups++;return boxes.get(key);},
  identityRows({ownerSmtp,FolderId}){
   trace.push(['identity',FolderId]);
   return [{ownerSmtp,FolderId}];
  },
  folderRows({FolderId}){
   trace.push(['rights',FolderId]);
   return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];
  },
  calendarView(binding,folderId,from,to){
   trace.push(['view',binding.FolderId,folderId,from,to]);
   const items=[{folderId,start:from,end:to,cancelled:false,busy:'Busy',location:'private',
    get subject(){source.privateReads++;throw Error();}}];
   return {folderId,from,to,includesLastItemInRange:true,totalItemsInView:1,items};
  }
 };
 return {period:createSharedPeriod(source),source,trace,boxes};
}

test('inclusive UTC dates reach the calendar between both rights checks',async()=>{
 for(const [first,last,after] of [
  ['0001-01-01','0001-01-01','0001-01-02'],[leap,leap,march],
  ['2024-02-28',march,'2024-03-02'],['2024-03-01','2024-03-31','2024-04-01'],
  ['2023-12-31','2023-12-31','2024-01-01'],['9999-12-30','9999-12-30','9999-12-31']]){
  const {period,trace}=fixture();
  a.deepEqual(await period.select('A',first,last),busy(first,after));
  a.deepEqual(trace,[['identity','A'],['rights','A'],['view','A','A',midnight(first),midnight(after)],
   ['identity','A'],['rights','A']]);
 }
});
test('invalid input clears synchronously without source access or coercion',async()=>{
 const {period,source,trace}=fixture();let conversions=0;
 const bad={toString(){conversions++;return leap;}};
 const cases=[[' A',leap,leap],[bad,leap,leap],['A',march,leap],['A','2024-01-01','2024-02-01'],
  ['A','9999-12-30','9999-12-31'],['A','0000-12-31','0001-01-01'],['A','1900-02-29','1900-03-01']];
 for(const date of [null,undefined,0,Symbol(),bad,new String(leap),[leap],midnight(leap),leap+'\n',
  ' 2024-02-29','2024-2-29','2024-02-30','2024-13-01','2024-03-00','10000-01-01']){
  cases.push(['A',date,march],['A',leap,date]);
 }
 for(const args of cases){
  a.deepEqual(await period.select('A',leap,leap),busy(leap,march));
  source.lookups=0;trace.length=0;
  const result=period.select(...args);
  a.deepEqual(period.row(),unknown);
  a.deepEqual(await result,unknown);
  a.equal(source.lookups,0);a.deepEqual(trace,[]);
 }
 a.equal(conversions,0);
});
test('private picker exposes only live copies and never infers free time',async()=>{
 const {period,source,boxes,trace}=fixture();
 a.deepEqual(Object.keys(period).sort(),['clear','reset','row','select']);
 a.deepEqual(period.row(),unknown);
 const result=await period.select('A',leap,leap);
 a.deepEqual(result,busy(leap,march));
 result.intervals.length=0;
 period.row().intervals[0].start='changed';
 period.reset('B');
 a.deepEqual(period.row(),busy(leap,march));
 a.equal(source.privateReads,0);
 boxes.get('A').gen++;
 a.deepEqual(period.row(),unknown);
 a.deepEqual(await period.select('A',leap,leap),busy(leap,march));
 source.allowed=false;trace.length=0;
 a.deepEqual(await period.select('A',leap,leap),unknown);
 a.deepEqual(trace,[['identity','A'],['rights','A']]);
 a.deepEqual(period.row(),unknown);
 source.allowed=true;
 source.calendarView=(_,folderId,from,to)=>({folderId,from,to,includesLastItemInRange:true,totalItemsInView:0,items:[]});
 a.deepEqual(await period.select('A',leap,leap),unknown);
});
for(const action of ['period','mailbox','reset','clear','invalid'])test(`late response after ${action}`,async()=>{
 const {period,source}=fixture();
 const read=source.calendarView;
 let release,signal;
 const started=new Promise(resolve=>{signal=resolve;});
 source.calendarView=function(...args){
  this.calendarView=read;
  const page=read.apply(this,args);
  return new Promise(resolve=>{release=()=>resolve(page);signal();});
 };
 const pending=period.select('A',leap,leap);
 a.equal(await Promise.race([started.then(()=>true),pending.then(()=>false)]),true,'calendarView must start');
 let expected=unknown;
 if(action==='period'||action==='mailbox'){
  expected=busy(march,'2024-03-02');
  a.deepEqual(await period.select(action==='period'?'A':'B',march,march),expected);
 }else if(action==='invalid')a.deepEqual(await period.select('A',march,leap),unknown);
 else if(action==='reset')a.deepEqual(period.reset('A'),unknown);
 else a.deepEqual(period.clear(),unknown);
 release();
 a.deepEqual(await pending,unknown);
 a.deepEqual(period.row(),expected);
});
