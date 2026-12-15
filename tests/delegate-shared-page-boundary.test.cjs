'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createReader}=require(resolve('xpi/shared-reader.js'));
const {createPageSource}=require(resolve('xpi/shared-page.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const from='2026-12-14T09:00:00.000Z',mid='2026-12-14T10:00:00.000Z',to='2026-12-14T11:00:00.000Z';
const first=['identityRows','folderRows','calendarView'];
const full=[...first,'identityRows','folderRows'];

async function fixture(view,allowed=true){
 const A={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A',gen:1};
 const B={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B',gen:1};
 const bindings={A,B},calls=[];
 let read;
 const source={
  binding:key=>bindings[key],
  identityRows(b){
   if(b!==B)calls.push('identityRows');
   return [{ownerSmtp:b.ownerSmtp,FolderId:b.FolderId}];
  },
  folderRows(b){
   const pair=['Read',b===B||allowed];
   if(b!==B){calls.push('folderRows');read=pair;}
   return [{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}];
  },
  calendarView(b,folderId){
   const page={folderId,from,to,includesLastItemInRange:true,totalItemsInView:1,
    items:[{folderId,start:b===B?mid:from,end:b===B?to:mid,cancelled:false,busy:'Busy',subject:'private'}]};
   if(b===B)return page;
   calls.push('calendarView');
   return view(page,read);
  }
 };
 const reader=createReader(createPageSource(source));
 const neighbor=await reader.refresh('B',from,to);
 assert.deepEqual(neighbor,[{start:mid,end:to}]);
 return {A,calls,reader,refresh:()=>reader.refresh('A',from,to),
  checkNeighbor:()=>assert.equal(reader.peek('B'),neighbor)};
}

test('calendarView: восстановление Read в микрозадаче не разрешает повторную проверку',async()=>{
 let restored=false;
 const f=await fixture((page,read)=>{
  read[1]=false;
  queueMicrotask(()=>{read[1]=true;restored=true;});
  return page;
 });
 assert.equal(await f.refresh(),null);
 assert.equal(restored,true);
 assert.deepEqual(f.calls,first);
 assert.equal(f.reader.peek('A'),null);
 f.checkNeighbor();
});

test('контроль: две проверки и только замороженные интервалы',async()=>{
 const f=await fixture(page=>page);
 const busy=await f.refresh();
 assert.deepEqual(f.calls,full);
 assert.deepEqual(busy,[{start:from,end:mid}]);
 assert.ok(Object.isFrozen(busy)&&Object.isFrozen(busy[0]));
 assert.equal(f.reader.peek('A'),busy);
 f.checkNeighbor();
});

for(const change of ['отзыв Read','смена поколения','reset и новый refresh']){
 test(`ожидание calendarView: ${change}`,async()=>{
  let started,release;
  const waiting=new Promise(resolve=>{started=resolve;});
  const f=await fixture((page,read)=>{
   if(release)return page;
   page.items[0].end=to;
   started(read);
   return new Promise(resolve=>{release=()=>resolve(page);});
  });
  const old=f.refresh();
  const read=await waiting;
  assert.deepEqual(f.calls,first);
  let current=null;
  if(change==='отзыв Read')read[1]=false;
  else if(change==='смена поколения')f.A.gen++;
  else{
   f.reader.reset('A');
   current=await f.refresh();
   assert.deepEqual(current,[{start:from,end:mid}]);
  }
  release();
  assert.equal(await old,null);
  assert.deepEqual(f.calls,current?[...first,...full]:first);
  assert.equal(f.reader.peek('A'),current);
  f.checkNeighbor();
 });
}

test('независимое review-required не заменяет Read',async()=>{
 const f=await fixture(page=>page,false);
 const binding={gen:1},actorSmtp='delegate@dept.invalid';
 const {ownerSmtp,FolderId}=f.A;
 const review=policy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>binding,now:()=>15,evidence:()=>({actorSmtp,ownerSmtp,FolderId,
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 });
 assert.deepEqual(await Promise.all([review,f.refresh()]),['review-required',null]);
 assert.deepEqual(f.calls,['identityRows','folderRows']);
 assert.equal(f.reader.peek('A'),null);
 f.checkNeighbor();
});
