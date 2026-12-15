'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const shared=require(resolve('xpi/shared-rights.js'));
const {evaluate}=require(resolve('xpi/delegate-policy.js'));
const actor='delegate@dept.invalid';
const A={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A+/=='};
const B={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B+/=='};
const start='2026-12-14T09:00:00.000Z',end='2026-12-14T10:00:00.000Z';
const review='review-required',deny='denied';

function fixture(scope){
 const binding={gen:1};
 const s={now:19,calls:[],hits:0,
  folder:{...scope,FolderClass:'IPF.Appointment',EffectiveRights:{Read:true,Modify:true,ViewPrivateItems:true}},
  proof:{...scope,actorSmtp:actor,calendarPermission:'Editor',sendOnBehalf:true,
   validFromMs:10,expiresAtMs:20,revoked:false},
  page:{complete:true,items:[{folderId:scope.FolderId,start,end,busy:'Busy',cancelled:false,
   sensitivity:'Private',body:'private',get subject(){s.hits++;return 'private';}}]},
  source:{binding:()=>binding,
   folder(){s.calls.push('folder');return s.folder;},
   items(){s.calls.push('items');return s.page;}},
  decide:(proof=s.proof)=>evaluate(actor,scope.ownerSmtp,scope.FolderId,proof,s.now),
  read:()=>shared.readBusyWindow(scope.ownerSmtp,scope.FolderId,start,end,s.source),
  canRead:()=>shared.canReadSharedCalendar(scope.ownerSmtp,scope.FolderId,s.folder)};
 return s;
}
function onlyBusy(s,result){
 assert.deepEqual(result,[{start,end}]);
 assert.deepEqual(Reflect.ownKeys(result),['0','length']);
 assert.deepEqual(Reflect.ownKeys(result[0]).sort(),['end','start']);
 assert.equal(s.hits,0);
}

test('review-required и Modify с ViewPrivateItems не заменяют Read',async()=>{
 for(const scope of [A,B]){
  const s=fixture(scope);
  for(const rights of [{Read:false,Modify:true,ViewPrivateItems:true},{Modify:true,ViewPrivateItems:true}]){
   s.folder.EffectiveRights=rights;
   assert.equal(s.decide(),review);
   assert.equal(s.canRead(),false);
   assert.equal(await s.read(),null);
  }
  assert.deepEqual(s.calls,['folder','folder']);
 }
});

test('ни папка, ни окно, ни интервал не доказывают делегирование',async()=>{
 for(const scope of [A,B]){
  const s=fixture(scope);
  for(const Modify of [true,false]){
   s.folder.EffectiveRights.Modify=Modify;
   assert.equal(s.canRead(),true);
   const window=await s.read();
   onlyBusy(s,window);
   for(const evidence of [s.folder,s.folder.EffectiveRights,window,window[0],
    {...s.proof,calendarPermission:'Reviewer'},{...s.proof,sendOnBehalf:false}]){
    assert.equal(s.decide(evidence),deny);
   }
   assert.equal(s.decide(),review);
  }
 }
});

test('подмена владельца или папки отвергается независимо для каждого доказательства',async()=>{
 for(const [scope,other] of [[A,B],[B,A]]){
  for(const patch of [{ownerSmtp:other.ownerSmtp},{FolderId:other.FolderId},other]){
   const s=fixture(scope);
   assert.equal(s.decide({...s.proof,...patch}),deny);
   onlyBusy(s,await s.read());
   s.folder={...s.folder,...patch};
   assert.equal(s.decide(),review);
   assert.equal(s.canRead(),false);
   assert.equal(await s.read(),null);
   assert.deepEqual(s.calls,['folder','items','folder','folder']);
  }
 }
});

// Время проверяет только evaluate. Повторную оценку вызывает сам тест.
for(const [name,change,decision,readable] of [
 ['отзыв Read',s=>{s.folder={...s.folder,EffectiveRights:{...s.folder.EffectiveRights,Read:false}};},review,false],
 ['отзыв Modify',s=>{s.folder={...s.folder,EffectiveRights:{...s.folder.EffectiveRights,Modify:false}};},review,true],
 ['отзыв делегирования',s=>{s.proof.revoked=true;},deny,true],
 ['отзыв Editor',s=>{s.proof.calendarPermission='Reviewer';},deny,true],
 ['отзыв sendOnBehalf',s=>{s.proof.sendOnBehalf=false;},deny,true],
 ['истечение делегирования',s=>{s.now=20;},deny,true],
 ['смена владельца',(s,other)=>{s.folder={...s.folder,ownerSmtp:other.ownerSmtp};},review,false],
 ['смена папки',(s,other)=>{s.folder={...s.folder,FolderId:other.FolderId};},review,false],
]){
 test(`во время ожидания items: ${name}`,async()=>{
  for(const [scope,other] of [[A,B],[B,A]]){
   const s=fixture(scope),control=fixture(other);
   const entered=Promise.withResolvers(),pending=Promise.withResolvers();
   const page=s.page;
   s.source.items=()=>{s.calls.push('items');entered.resolve();return pending.promise;};
   assert.equal(s.decide(),review);
   const result=s.read();
   await entered.promise;
   assert.deepEqual(s.calls,['folder','items']);
   change(s,other);
   assert.equal(s.decide(),decision);
   assert.equal(control.decide(),review);
   onlyBusy(control,await control.read());
   pending.resolve(page);
   const window=await result;
   assert.deepEqual(s.calls,['folder','items','folder']);
   if(readable)onlyBusy(s,window);
   else assert.equal(window,null);
   assert.equal(s.hits,0);
   assert.equal(s.decide(),decision);

   s.now=21;
   assert.equal(s.decide(),deny);
   assert.equal(control.decide(),review);
   assert.equal(s.canRead(),readable);
   if(readable)onlyBusy(s,await s.read());
   else assert.equal(await s.read(),null);
   control.now=20;
   assert.equal(control.decide(),deny);
   onlyBusy(control,await control.read());
  }
 });
}
