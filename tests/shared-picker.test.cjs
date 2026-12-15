'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedPicker}=require(resolve('xpi/shared-picker.js'));
const at=h=>`2024-01-01T${String(h).padStart(2,'0')}:00:00.000Z`;
const interval=(lo,hi)=>({start:at(lo),end:at(hi)});
const busy=(lo,hi)=>({state:'busy',intervals:[interval(lo,hi)]});
const unknown={state:'unknown',intervals:[]};
function fixture(){
 const boxes=new Map([['A',{ownerSmtp:'a@dept.invalid',FolderId:'Ab',gen:0}],
  ['B',{ownerSmtp:'b@dept.invalid',FolderId:'ab',gen:0}]]);
 const source={
  allowed:true,lookups:[],privateReads:0,
  binding(key){this.lookups.push(key);return boxes.get(key);},
  identityRows:({ownerSmtp,FolderId})=>[{ownerSmtp,FolderId}],
  folderRows({FolderId}){return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];},
  calendarView(binding,folderId,from,to){
   const events=binding===boxes.get('A')?[interval(4,8),interval(1,6)]:[interval(10,12)];
   const items=events.map(event=>({...event,folderId,cancelled:false,busy:'Tentative',
    location:'private',get subject(){source.privateReads++;throw Error();}}));
   return {folderId,from,to,includesLastItemInRange:true,totalItemsInView:items.length,items};
  }
 };
 const picker=createSharedPicker(source);
 const run=(key,lo=2,hi=14)=>picker.select(key,at(lo),at(hi));
 return {source,boxes,picker,run};
}
function pauseNext(source){
 const read=source.calendarView;
 let signal,release;
 const started=new Promise(resolve=>{signal=resolve;});
 source.calendarView=function(...args){
  this.calendarView=read;
  const page=read.apply(this,args);
  return new Promise(resolve=>{release=()=>resolve(page);signal();});
 };
 return {started,finish:()=>release()};
}

test('only live merged busy intervals, no private fields or shared results',async()=>{
 const {source,boxes,picker,run}=fixture();
 a.deepEqual(Object.keys(picker).sort(),['clear','reset','row','select']);
 a.deepEqual(picker.row(),unknown);
 const result=await run('A');
 a.deepEqual(result,busy(2,8));
 result.intervals.length=0;
 a.deepEqual(picker.row('B'),busy(2,8));
 picker.row().intervals[0].start='changed';
 a.deepEqual(picker.row(),busy(2,8));
 a.equal(source.privateReads,0);
 boxes.get('A').gen++;
 a.deepEqual(picker.row(),unknown);
 a.deepEqual(await run('B'),busy(10,12));
 boxes.delete('B');
 a.deepEqual(picker.row(),unknown);
});
test('invalid keys never reach the source or coerce; invalid selection hides prior data',async()=>{
 const {source,picker,run}=fixture();let conversions=0;
 for(const key of ['',null,undefined,1,false,Symbol(),new String('A'),
  {toString(){conversions++;return 'A';}},' A','A B','A\n','A\u00a0B','A\0','A\x7f','A\x81']){
  a.deepEqual(await run('A'),busy(2,8));
  picker.reset(key);
  a.deepEqual(picker.row(),busy(2,8));
  source.lookups.length=0;
  a.deepEqual(await run(key),unknown);
  a.deepEqual(picker.row(),unknown);
  a.deepEqual(source.lookups,[]);
 }
 a.equal(conversions,0);
});
test('switch hides old selection immediately; resetting old key leaves new read intact',async()=>{
 const {source,picker,run}=fixture();
 a.deepEqual(await run('A'),busy(2,8));
 const gate=pauseNext(source),pending=run('B');
 a.deepEqual(picker.row(),unknown);
 await gate.started;
 picker.reset('A');
 a.deepEqual(picker.row(),unknown);
 gate.finish();
 a.deepEqual(await pending,busy(10,12));
 picker.reset('A');
 a.deepEqual(picker.row(),busy(10,12));
 a.deepEqual(picker.clear(),unknown);
 a.deepEqual(picker.row(),unknown);
});
test('switch invalidates the old reader slot while the new mailbox is pending',async()=>{
 const {source,picker,run}=fixture();
 const first=pauseNext(source),old=run('A');
 await first.started;
 const second=pauseNext(source),current=run('B');
 await second.started;
 source.lookups.length=0;
 first.finish();
 a.deepEqual(await old,unknown);
 a.equal(source.lookups.includes('A'),false);
 a.deepEqual(picker.row(),unknown);
 second.finish();
 a.deepEqual(await current,busy(10,12));
});
test('denial, missing binding, failed read and empty page never imply free time',async()=>{
 const {source,picker,run}=fixture();
 a.deepEqual(await run('A'),busy(2,8));
 source.allowed=false;
 a.deepEqual(await run('B'),unknown);
 a.deepEqual(picker.row(),unknown);
 source.allowed=true;
 a.deepEqual(await run('missing'),unknown);
 source.calendarView=()=>Promise.reject(Error('private'));
 a.deepEqual(await run('A'),unknown);
 source.calendarView=(_,folderId,from,to)=>({folderId,from,to,includesLastItemInRange:true,totalItemsInView:0,items:[]});
 a.deepEqual(await run('B'),unknown);
 a.deepEqual(picker.row(),unknown);
});
for(const action of ['switch back','new period','reset','clear'])test(`late selection after ${action}`,async()=>{
 const {source,picker,run}=fixture();
 a.deepEqual(await run('A'),busy(2,8));
 const gate=pauseNext(source),old=run('A',3,7);
 a.deepEqual(picker.row(),unknown);
 await gate.started;
 if(action==='switch back')a.deepEqual(await run('B'),busy(10,12));
 if(action==='reset')a.deepEqual(picker.reset('A'),unknown);
 else if(action==='clear')picker.clear();
 else a.deepEqual(await run('A',4,6),busy(4,6));
 gate.finish();
 a.deepEqual(await old,unknown);
 a.deepEqual(picker.row(),action==='reset'||action==='clear'?unknown:busy(4,6));
});
