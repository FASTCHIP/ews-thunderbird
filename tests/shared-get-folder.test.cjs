'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {getFolderReply}=require(resolve('xpi/shared-get-folder.js'));

function snapshot(change=()=>{},skip=null){
 const rights=[['Read','true']];
 const folder={FolderId:{Id:'cal-A'},FolderClass:'IPF.Appointment',EffectiveRights:rights};
 const folders=[{CalendarFolder:folder}];
 const message={ResponseClass:'Success',ResponseCode:'NoError',Folders:folders};
 const messages=[{GetFolderResponseMessage:message}];
 const root={readerSmtp:'reader@example.invalid',gen:3,ResponseMessages:messages};
 const nodes=[root,messages,messages[0],message,folders,folders[0],folder,folder.FolderId,rights,rights[0]];
 change({root,messages,message,folders,folder,rights,nodes});
 function freeze(value){
  if(!value||typeof value!=='object'||value===skip||Object.isFrozen(value))return;
  for(const d of Object.values(Object.getOwnPropertyDescriptors(value)))freeze(d.value);
  Object.freeze(value);
 }
 freeze(root);
 return root;
}
test('only folder evidence, with explicit XML booleans including a denial',()=>{
 for(const flag of ['true','1','false','0']){
  const pairs=[['Modify','0'],['Read',flag],['Delete','1'],['CreateContents','false'],
   ['CreateAssociated','true'],['CreateHierarchy','0'],['ViewPrivateItems','1']];
  const reply=getFolderReply(snapshot(({folder})=>{folder.EffectiveRights=pairs;}));
  a.deepEqual(reply,{readerSmtp:'reader@example.invalid',gen:3,status:'Success',operation:'folder',
   rows:[{FolderId:'cal-A',FolderClass:'IPF.Appointment',EffectiveRights:[['Modify',false],
    ['Read',flag==='true'||flag==='1'],['Delete',true],['CreateContents',false],
    ['CreateAssociated',true],['CreateHierarchy',false],['ViewPrivateItems',true]]}]});
  a.notEqual(reply.rows[0].EffectiveRights,pairs);
 }
});
test('reject ambiguous messages, folder types, metadata and malformed rights',()=>{
 for(const change of [
  ({messages})=>messages.pop(),({messages})=>messages.push(messages[0]),
  ({message})=>{message.ResponseClass='Warning';},({message})=>{message.ResponseCode='ErrorAccessDenied';},
  ({folders})=>folders.pop(),({folders})=>folders.push(folders[0]),({folders,folder})=>{folders[0]={Folder:folder};},
  ({folder})=>{folder.FolderClass='IPF.Note';},({folder})=>{folder.ownerSmtp='a@example.invalid';},
  ...['','a b','a'.repeat(1025),42].map(id=>({folder})=>{folder.FolderId.Id=id;}),
  ...['A@example.invalid','not-mail','a@-x','a..b@x'].map(s=>({root})=>{root.readerSmtp=s;}),
  ...[-1,'3',1.5,Number.MAX_SAFE_INTEGER+1].map(g=>({root})=>{root.gen=g;})
 ])a.equal(getFolderReply(snapshot(change)),null);
 for(const pairs of [[],[['Modify','1']],[['Read','1'],['Read','1']],
  [['Read','1'],['Delete','0'],['Delete','1']],[['Read','1'],['Other','1']],
  [['Read','true','1']],new Array(100000),[['Read','1'],[, '0']],
  ...[true,false,1,0,'True',' true','yes',null,undefined].map(v=>[['Read','1'],['Modify',v]])
 ])a.equal(getFolderReply(snapshot(({folder})=>{folder.EffectiveRights=pairs;})),null);
});
test('every layer must be frozen plain data; no getters or proxy traps',()=>{
 let hits=0;
 function trap(){hits++;throw Error('unexpected access');}
 for(let i=0;i<10;i++){
  for(const change of [
   v=>Object.defineProperty(v,'then',{get:trap}),v=>{v[Symbol()]=1;},
   v=>Object.defineProperty(v,Object.keys(v)[0],{get:trap}),
   v=>Object.setPrototypeOf(v,{get then(){return trap();}})
  ])a.equal(getFolderReply(snapshot(({nodes})=>change(nodes[i]))),null);
  const root=snapshot();
  // Rebuild a single unfrozen layer, keeping every other layer frozen.
  let index=0;
  function thaw(v){
   if(!v||typeof v!=='object')return v;
   const mutable=index++===i,copy=Array.isArray(v)?[]:{};
   for(const [k,x] of Object.entries(v))copy[k]=thaw(x);
   return mutable?copy:Object.freeze(copy);
  }
  a.equal(getFolderReply(thaw(root)),null);
 }
 const proxy=new Proxy(Object.freeze(['Read','true']),{get:trap,ownKeys:trap,getPrototypeOf:trap,isExtensible:trap});
 a.equal(getFolderReply(snapshot(({rights})=>{rights[0]=proxy;},proxy)),null);
 const revoked=Proxy.revocable(snapshot(),{});revoked.revoke();
 a.equal(getFolderReply(revoked.proxy),null);a.equal(hits,0);
});

const date='2026-03-01',from=date+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const interval={start:date+'T10:00:00.000Z',end:date+'T11:00:00.000Z'};
const unknown={state:'unknown',intervals:[]};
async function check(first,second,owner,count,expected=unknown){
 const binding={readerSmtp:'reader@example.invalid',gen:3,ownerSmtp:'owner@example.invalid',FolderId:'cal-A'};
 const replies=[first,second],trace=[];
 const source=createSharedSource({
  binding:key=>key==='A'?binding:null,
  identity(...args){
   trace.push(['identity',...args]);
   return {readerSmtp:'reader@example.invalid',gen:3,status:'Success',operation:'identity',
    rows:[{ownerSmtp:owner,FolderId:'cal-A'}]};
  },
  folder(...args){trace.push(['folder',...args]);return getFolderReply(replies.shift());},
  calendarView(...args){
   trace.push(['calendarView',...args]);
   return {readerSmtp:'reader@example.invalid',gen:3,status:'Success',operation:'calendarView',
    page:{folderId:'cal-A',from,to,includesLastItemInRange:true,totalItemsInView:1,
     items:[{folderId:'cal-A',...interval,cancelled:false,busy:'Busy'}]}};
  }
 });
 const period=createSharedPeriod(source);
 a.deepEqual(await period.select('A',date,date),expected);a.deepEqual(period.row(),expected);
 a.deepEqual(trace,[['identity',binding],['folder',binding],['calendarView',binding,'cal-A',from,to],
  ['identity',binding],['folder',binding]].slice(0,count));
}
test('independent identity and two folder reads gate publication through the real source and period',async()=>{
 const owner='owner@example.invalid';
 await check(snapshot(),snapshot(),owner,5,{state:'busy',intervals:[interval]});
 await check(snapshot(),snapshot(),'other@example.invalid',1);
 for(const change of [({rights})=>{rights[0][1]='0';},({rights})=>rights.push(['Read','true']),
  ({folder})=>{folder.FolderId.Id='cal-B';},({root})=>{root.readerSmtp='other@example.invalid';},
  ({root})=>{root.gen=4;}
 ]){
  await check(snapshot(change),snapshot(),owner,2);
  await check(snapshot(),snapshot(change),owner,5);
 }
});
