'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {readBusyWindow}=require(resolve('xpi/shared-rights.js'));
const {folder}=require(resolve('xpi/shared-evidence.js'));
const alice={ownerSmtp:'alice@dept.invalid',FolderId:'AbC+/=='};
const bob={ownerSmtp:'bob@dept.invalid',FolderId:'abc+/=='};
const calendar={FolderId:'AbC+/==',FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]};
const other={...calendar,FolderId:'abc+/=='};
const project=EffectiveRights=>folder([alice],[{...calendar,EffectiveRights}]);

test('only Read survives validation of every pair',()=>{
 const pairs=['Modify','ViewPrivateItems','Read','Delete','CreateAssociated','CreateContents','CreateHierarchy'].map(k=>[k,true]);
 const result=project(pairs);
 pairs[2][1]=false;
 a.deepEqual(result,{...alice,FolderClass:'IPF.Appointment',EffectiveRights:{Read:true}});
 a.deepEqual(Reflect.ownKeys(result.EffectiveRights),['Read']);
 for(const bad of [[],{Read:true},[['Modify',true]],[['Read',false]],...[
  ['Read',false],['Read',true],['read',true],['Unknown',false],['Modify',1],['Delete'],['Modify',true,false],null
 ].map(pair=>[['Read',true],pair]),[['Read','true']],[['Read',true],['Delete',false],['Delete',false]]])a.equal(project(bad),null);
});
test('independent singleton responses, exact class, bounded canonical owner and opaque id',()=>{
 for(const bad of [null,{},[],Array(1),[alice,alice],[{...alice,FolderClass:calendar.FolderClass}],
  [Object.assign({...alice},{[Symbol()]:true})],[Object.create(alice)]])a.equal(folder(bad,[calendar]),null);
 for(const bad of [null,calendar,[],[calendar,calendar],[{...calendar,ownerSmtp:alice.ownerSmtp}],
  [{...calendar,FolderClass:'IPF.Note'}],[other]])a.equal(folder([alice],bad),null);
 for(const ownerSmtp of ['Alice@dept.invalid',' a@b','a@b\n','a..b@c','a@-b.c','a@b.','a@é','a'.repeat(65)+'@b','a@'+'b'.repeat(64),null])
  a.equal(folder([{...alice,ownerSmtp}],[calendar]),null);
 for(const FolderId of ['',1,'a b','a\n','é','x'.repeat(1025)])
  a.equal(folder([{...alice,FolderId}],[{...calendar,FolderId}]),null);
});
test('no inherited fields, holes, extra keys or getter calls at any level',()=>{
 let hits=0;
 const trap=(o,k)=>Object.defineProperty(o,k,{get(){hits++;}});
 for(const bad of [trap([alice],0),[trap({...alice},'ownerSmtp')],Object.assign([alice],{extra:true}),
  [Object.assign(Object.create({extra:true}),alice)]])a.equal(folder(bad,[calendar]),null);
 a.equal(folder([alice],[trap({...calendar},'EffectiveRights')]),null);
 for(const bad of [trap([['Read',true]],0),[trap(['Read',true],1)],[['Read',true],,],
  [Object.defineProperty(['Read',true],'extra',{value:1})],Object.setPrototypeOf(Array(1),[['Read',true]]),Array(1e8)])a.equal(project(bad),null);
 a.equal(hits,0);
});
const start='2024-01-01T00:00:00.000Z',end='2024-01-02T00:00:00.000Z';
function source(identity,details,after,items=[{folderId:details.FolderId,start,end,cancelled:false,busy:'Busy',subject:'private'}]){
 const binding={gen:0};
 return {binding:()=>binding,calls:[],folder(){this.calls.push('folder');return folder([identity],[details]);},
  items(){this.calls.push('items');if(after)[identity,details]=after;return {complete:true,items};}};
}
const windowFor=(owner,s)=>readBusyWindow(owner.ownerSmtp,owner.FolderId,start,end,s);
test('two mailboxes: recheck after items; revocation or either swapped response means unknown',async()=>{
 for(const after of [[alice,{...calendar,EffectiveRights:[['Read',false]]}],[bob,calendar],[alice,other],[{...bob,FolderId:alice.FolderId},calendar]]){
  const s=source(alice,calendar,after);
  a.deepEqual(await Promise.all([windowFor(alice,s),windowFor(bob,source(bob,other))]),[null,[{start,end}]]);
  a.deepEqual(s.calls,['folder','items','folder']);
 }
 for(const s of [source(bob,calendar),source(alice,other),source(bob,other)]){
  a.equal(await windowFor(alice,s),null);
  a.deepEqual(s.calls,['folder']);
 }
 a.equal(await windowFor(alice,source(alice,calendar,null,[])),null);
});
