'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const old='2026-12-14',next='2026-12-15',after='2026-12-16';
const utc=date=>date+'T00:00:00.000Z';
const unknown={state:'unknown',intervals:[]};
const identity=['identityRows','A',1],rights=['folderRows','A',1,true];
const view=(id,gen,first,end)=>['calendarView',id,gen,id,utc(first),utc(end)];
const prefix=[identity,rights,view('A',1,old,next)];

function gate(){
 let signal,release;
 const started=new Promise(resolve=>{signal=resolve;});
 return {started,hold:data=>new Promise(resolve=>{release=()=>resolve(data);signal();}),release:()=>release()};
}
function fixture(){
 const initial={ownerSmtp:'alice@dept.invalid',FolderId:'A',gen:1};
 const state={binding:initial,read:true,privateReads:0};
 const trace=[];
 const period=createSharedPeriod({
  binding:key=>key==='box'?state.binding:null,
  identityRows({ownerSmtp,FolderId,gen}){
   trace.push(['identityRows',FolderId,gen]);
   const rows=[{ownerSmtp,FolderId}];
   return state.onIdentity?state.onIdentity(rows):rows;
  },
  folderRows({FolderId,gen}){
   trace.push(['folderRows',FolderId,gen,state.read]);
   return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.read]]}];
  },
  calendarView({FolderId,gen},folderId,from,to){
   trace.push(['calendarView',FolderId,gen,folderId,from,to]);
   const page={folderId,from,to,includesLastItemInRange:true,totalItemsInView:1,
    items:[{folderId,start:from,end:to,cancelled:false,busy:'Busy',location:'private-location',
     get subject(){state.privateReads++;throw Error('private-subject');}}]};
   return state.onView?state.onView(page):page;
  }
 });
 const select=date=>period.select('box',date,date);
 function check(expected){
  assert.deepEqual(trace,expected);
  assert.deepEqual(period.row(),unknown);
  assert.equal(state.privateReads,0);
 }
 async function recover(expected){
  state.onIdentity=state.onView=null;
  state.binding={ownerSmtp:'bob@dept.invalid',FolderId:'B',gen:3};
  state.read=true;
  const busy={state:'busy',intervals:[{start:utc(next),end:utc(after)}]};
  assert.deepEqual(await select(next),busy);
  assert.deepEqual(period.row(),busy);
  const proof=[['identityRows','B',3],['folderRows','B',3,true]];
  assert.deepEqual(trace,[...expected,...proof,view('B',3,next,after),...proof]);
  assert.equal(state.privateReads,0);
 }
 return {initial,state,select,check,recover};
}
async function review({ownerSmtp,FolderId}){
 const actorSmtp='delegate@dept.invalid',binding={gen:1};
 const result=await DelegatePolicy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>binding,now:()=>15,evidence:()=>({actorSmtp,ownerSmtp,FolderId,
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 });
 assert.equal(result,'review-required');
}

for(const change of ['Read до страницы','Read после страницы','gen']){
 test(`тот же ключ, новый период: ${change}, затем поздняя старая страница`,async()=>{
  const {initial,state,select,check,recover}=fixture();
  const page=gate();
  state.onView=page.hold;
  const pending=select(old);
  assert.equal(await Promise.race([page.started,pending]),undefined);
  check(prefix);
  await review(initial);
  const expected=[...prefix,identity];
  if(change==='Read до страницы'){
   state.read=false;
   expected.push(['folderRows','A',1,false]);
  }else{
   expected.push(rights,view('A',1,next,after));
   state.onView=data=>{
    if(change==='gen')initial.gen++;
    else state.read=false;
    return data;
   };
   if(change!=='gen')expected.push(identity,['folderRows','A',1,false]);
  }
  assert.deepEqual(await select(next),unknown);
  check(expected);
  page.release();
  assert.deepEqual(await pending,unknown);
  check(expected);
  await recover(expected);
 });
}

for(const restore of [false,true])test(`отзыв при разрешении второй identityRows, возврат в микрозадаче: ${restore}`,async()=>{
 const {initial,state,select,check,recover}=fixture();
 const second=gate();
 let reads=0;
 state.onIdentity=rows=>++reads===2?second.hold(rows):rows;
 const pending=select(old);
 assert.equal(await Promise.race([second.started,pending]),undefined);
 const expected=[...prefix,identity];
 check(expected);
 state.binding=null;
 second.release();
 // Не вызываем row(): потерю должен заметить сам обработчик ответа до продолжения await.
 if(restore)queueMicrotask(()=>{state.binding=initial;});
 assert.deepEqual(await pending,unknown);
 assert.equal(state.binding,restore?initial:null);
 check(expected);
 await recover(expected);
});
