'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {getFolderReply}=require(resolve('xpi/shared-get-folder.js'));
const {calendarViewReply}=require(resolve('xpi/shared-calendar-view.js'));

const date='2026-03-01',from=date+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const start=date+'T10:00:00.000Z',end=date+'T11:00:00.000Z';
const scope={readerSmtp:'reader@example.invalid',gen:3};
function freeze(v,skip){
 if(!v||typeof v!=='object'||v===skip||Object.isFrozen(v))return v;
 for(const d of Object.values(Object.getOwnPropertyDescriptors(v)))freeze(d.value,skip);
 return Object.freeze(v);
}
function entry(Id){
 return {CalendarItem:{ItemId:{Id},ParentFolderId:{Id:'cal-A'},Start:start,End:end,
  IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}};
}
function snapshot(change=()=>{}){
 const items=[entry('private-id')],item=items[0].CalendarItem;
 const root={TotalItemsInView:'1',IncludesLastItemInRange:'true',Items:items};
 const message={ResponseClass:'Success',ResponseCode:'NoError',RootFolder:root};
 const messages=[{FindItemResponseMessage:message}];
 const response={...scope,folderId:'cal-A',from,to,ResponseMessages:messages};
 const nodes=[response,messages,messages[0],message,root,items,items[0],item,item.ItemId,item.ParentFolderId];
 const ctx={response,messages,message,root,items,item,nodes};
 change(ctx);
 return freeze(response,ctx.skip);
}
function empty({root}){root.TotalItemsInView='0';root.Items=[];}
function expected(items){
 return {...scope,operation:'calendarView',status:'Success',page:{folderId:'cal-A',from,to,
  includesLastItemInRange:true,totalItemsInView:items.length,items}};
}
test('minimal frozen envelope, explicit empty page and exact upper bound',()=>{
 for(const busy of ['Busy','Tentative','OOF']){
  const reply=calendarViewReply(snapshot(({item,root})=>{
   item.LegacyFreeBusyStatus=busy;item.IsCancelled='0';root.IncludesLastItemInRange='1';
  }));
  a.deepEqual(reply,expected([{folderId:'cal-A',start,end,cancelled:false,busy}]));
  for(const node of [reply,reply.page,reply.page.items,reply.page.items[0]])a.ok(Object.isFrozen(node));
 }
 a.deepEqual(calendarViewReply(snapshot(empty)),expected([]));
 for(const n of [1000,1001]){
  const reply=calendarViewReply(snapshot(({root})=>{
   root.TotalItemsInView=String(n);root.Items=Array.from({length:n},(_,i)=>entry(String(i)));
  }));
  if(n===1000)a.equal(reply.page.items.length,n);else a.equal(reply,null);
 }
});
test('no ambiguous success, partial pages, duplicate ids, bad intervals or private fields',()=>{
 for(const change of [
  ({messages})=>messages.pop(),({messages})=>messages.push(messages[0]),
  ({message})=>{message.ResponseClass='Warning';},({message})=>{message.ResponseCode='ErrorAccessDenied';},
  ({message})=>{delete message.RootFolder;},({root})=>{delete root.IncludesLastItemInRange;},
  ({root})=>{root.IncludesLastItemInRange='false';},({root})=>{root.Items=Array(1);},
  ({root})=>{root.IndexedPagingOffset='1';},({items})=>{items[0]={Item:items[0].CalendarItem};},
  ...['0','2','01','1.0','+1',' 1',1].map(n=>({root})=>{root.TotalItemsInView=n;}),
  ...[{gen:-1},{readerSmtp:'bad'},{folderId:''},{from:to},{to:'2026-04-02T00:00:00.000Z'},
   {ownerSmtp:'owner@example.invalid'}].map(p=>({response})=>Object.assign(response,p)),
  ...[{ItemId:{Id:'private-id'}},{ItemId:{Id:'x'.repeat(1025)}},{ParentFolderId:{Id:'cal-B'}},
   {ParentFolderId:null},{Start:end},{Start:to,End:'2026-03-03T00:00:00.000Z'},
   {Start:'2026-02-29T12:00:00.000Z'},{End:from},{IsCancelled:'true'},{IsCancelled:false},
   {LegacyFreeBusyStatus:'Free'},{LegacyFreeBusyStatus:'Unknown'},{Subject:'private'},
   {Body:'secret'},{Name:'private'},{start}].map(p=>({root,items})=>{
    const second=entry('second');Object.assign(second.CalendarItem,p);items.push(second);root.TotalItemsInView='2';
   })
 ])a.equal(calendarViewReply(snapshot(change)),null);
});
test('every layer is frozen plain data, no hooks invoked',()=>{
 let hits=0;
 function trap(){hits++;throw Error();}
 for(let i=0;i<10;i++){
  for(const change of [ctx=>{ctx.skip=ctx.nodes[i];},
   ({nodes})=>Object.defineProperty(nodes[i],'then',{get:trap}),
   ({nodes})=>Object.defineProperty(nodes[i],Object.keys(nodes[i])[0],{get:trap}),
   ({nodes})=>{nodes[i][Symbol()]=1;},({nodes})=>Object.setPrototypeOf(nodes[i],{get then(){return trap();}})
  ])a.equal(calendarViewReply(snapshot(change)),null);
 }
 const proxy=new Proxy({}, {get:trap,ownKeys:trap,getPrototypeOf:trap,isExtensible:trap,has:trap});
 a.equal(calendarViewReply(snapshot(ctx=>{ctx.skip=ctx.item.ParentFolderId=proxy;})),null);
 const revoked=Proxy.revocable(snapshot(),{});revoked.revoke();a.equal(calendarViewReply(revoked.proxy),null);
 a.equal(hits,0);
});
async function check(change,count,{wrongIdentity=0,deny=0,busy=false,confirmedEmpty=false}={}){
 const binding={...scope,ownerSmtp:'owner@example.invalid',FolderId:'cal-A'},trace=[];
 const response=snapshot(change);
 let identities=0,folders=0;
 const period=createSharedPeriod(createSharedSource({
  binding:key=>key==='A'?binding:null,
  identity(...args){
   trace.push(['identity',...args]);
   const ownerSmtp=++identities===wrongIdentity?'other@example.invalid':'owner@example.invalid';
   return {...scope,operation:'identity',status:'Success',rows:[{ownerSmtp,FolderId:'cal-A'}]};
  },
  folder(...args){
   trace.push(['folder',...args]);
   const CalendarFolder={FolderId:{Id:'cal-A'},FolderClass:'IPF.Appointment',
    EffectiveRights:[['Read',++folders===deny?'false':'true']]};
   return getFolderReply(freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{
    ResponseClass:'Success',ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]}));
  },
  calendarView(...args){trace.push(['calendarView',...args]);return calendarViewReply(response);}
 }));
 const result=busy?{state:'busy',intervals:[{start,end}]}:{state:confirmedEmpty?'empty':'unknown',intervals:[]};
 a.deepEqual(await period.select('A',date,date),result);a.deepEqual(period.row(),result);
 a.deepEqual(trace,[['identity',binding],['folder',binding],['calendarView',binding,'cal-A',from,to],
  ['identity',binding],['folder',binding]].slice(0,count));
}
test('independent identity and rights before and after view; empty never means free',async()=>{
 await check(undefined,5,{busy:true});
 await check(undefined,1,{wrongIdentity:1});await check(undefined,4,{wrongIdentity:2});
 await check(undefined,2,{deny:1});await check(undefined,5,{deny:2});
 await check(empty,5,{confirmedEmpty:true});
 await check(empty,4,{wrongIdentity:2});await check(empty,5,{deny:2});
 for(const change of [({root})=>{root.IncludesLastItemInRange='0';},
  ({message})=>{message.ResponseCode='ErrorAccessDenied';},({item})=>{item.ParentFolderId.Id='cal-B';},
  ({item,response})=>{response.folderId=item.ParentFolderId.Id='cal-B';},
  ({response})=>{response.readerSmtp='other@example.invalid';},({response})=>{response.gen=4;},
  ({response})=>{response.from=start;},({response})=>{response.to=end;}
 ])await check(change,3);
});

test('Пустая страница: отзыв доказательств сразу убирает подтверждение без новых чтений',async()=>{
 for(const what of ['Read','owner','items']){
  const binding={...scope,ownerSmtp:'owner@example.invalid',FolderId:'cal-A'},trace=[];
  let right,identity,page;
  const period=createSharedPeriod(createSharedSource({
   binding:()=>binding,
   identity(){trace.push('identity');identity={ownerSmtp:binding.ownerSmtp,FolderId:'cal-A'};
    return {...scope,operation:'identity',status:'Success',rows:[identity]};},
   folder(){trace.push('folder');right=['Read',true];
    return {...scope,operation:'folder',status:'Success',rows:[{FolderId:'cal-A',FolderClass:'IPF.Appointment',EffectiveRights:[right]}]};},
   calendarView(){trace.push('view');const reply=expected([]);page=reply.page;return reply;}
  }));
  a.deepEqual(await period.select('A',date,date),{state:'empty',intervals:[]});
  const repair=what==='Read'?()=>{right[1]=true;}:()=>{};
  if(what==='Read')right[1]=false;
  else if(what==='owner')identity.ownerSmtp='other@example.invalid';
  else page.items=[];
  a.deepEqual(period.row(),{state:'unknown',intervals:[]},what);repair();
  a.deepEqual(period.row(),{state:'unknown',intervals:[]});
  a.deepEqual(trace,['identity','folder','view','identity','folder']);
 }
});
