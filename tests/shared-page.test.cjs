'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createReader}=require(resolve('xpi/shared-reader.js'));
const {createPageSource}=require(resolve('xpi/shared-page.js'));
const from='2024-01-01T00:00:00.000Z',mid='2024-01-01T12:00:00.000Z',to='2024-01-02T00:00:00.000Z';
const before='2023-12-31T23:59:59.999Z',after='2024-01-02T00:00:00.001Z';
const row={folderId:'Ab',start:from,end:to,cancelled:false,busy:'Busy'};
function page(items=[{...row}]){
 return {folderId:'Ab',from,to,includesLastItemInRange:true,totalItemsInView:items.length,items};
}
function read(data){return createPageSource({calendarView:()=>data}).items({},'Ab',from,to);}

test('strict request before dispatch, inclusive 31 day and 1000 item limits',async()=>{
 let calls=0;
 const source=createPageSource({calendarView(b,id,lo,hi){
  calls++;return {...page(Array.from({length:1000},()=>({...row}))),to:hi};
 }});
 for(const [id,lo,hi] of [['',from,to],['Ab ',from,to],['Ab',from,from],['Ab',to,from],
  ['Ab',from,'2024-02-01T00:00:00.001Z'],['Ab','2023-12-32T00:00:00.000Z',to],
  ['Ab',from,to.replace('.000','')],['Ab',from,to.replace('Z','+00:00')]]){
  a.equal(await source.items({},id,lo,hi),null);
 }
 a.equal(calls,0);
 a.equal((await source.items({},'Ab',from,'2024-02-01T00:00:00.000Z')).items.length,1000);
 a.equal(calls,1);
});
test('reject incomplete envelopes and inconsistent counts before inspecting entries',async()=>{
 let hits=0;
 const items=new Proxy([row],{getOwnPropertyDescriptor(target,key){
  if(key!=='length')hits++;return Reflect.getOwnPropertyDescriptor(target,key);
 }});
 for(const change of [{folderId:'ab'},{from:mid},{to:mid},{includesLastItemInRange:1},
  {includesLastItemInRange:false},{totalItemsInView:'1'},{totalItemsInView:2},{[Symbol()]:true}]){
  a.equal(await read({...page(items),...change}),null);
 }
 items.length=1001;a.equal(await read(page(items)),null);a.equal(hits,0);
 for(const value of [null,[page()],page([]),page(Array(1)),page([row,,row]),
  Object.defineProperty(page(),'next',{value:null})])a.equal(await read(value),null);
});
test('one invalid row rejects the entire page, including touching but disjoint intervals',async()=>{
 for(const change of [{folderId:'ab'},{start:before,end:from},{start:to,end:after},{start:to},
  {start:'2023-02-29T12:00:00.000Z'},{end:to.replace('.000','')},{cancelled:true},
  {cancelled:0},{busy:'Free'},{busy:['Busy']},{FolderId:'Ab'}]){
  a.equal(await read(page([row,{...row,...change}])),null);
 }
 a.equal(await read(page([Object.create(row)])),null);
});
test('only own data fields, no accessors or private descriptors',async()=>{
 let hits=0;
 function get(){hits++;throw Error();}
 const item=new Proxy({...row,subject:'private',get body(){return get();}}, {
  getOwnPropertyDescriptor(target,key){if(key==='subject')get();return Reflect.getOwnPropertyDescriptor(target,key);}
 });
 a.deepEqual(await read(page([item])),{complete:true,items:[row]});
 for(const [target,key] of [[p=>p,'then'],[p=>p,'from'],[p=>p.items,0],
  [p=>p.items[0],'busy'],[p=>p.items[0],'START']]){
  const p=page();Object.defineProperty(target(p),key,{get});a.equal(await read(p),null);
 }
 const promise=Promise.resolve(page());Object.defineProperty(promise,'then',{get});
 a.deepEqual(await read(promise),{complete:true,items:[row]});a.equal(hits,0);
});
test('snapshot before yielding, no repair, no cache, failures become null',async()=>{
 const p=page();let calls=0;
 const source=createPageSource({calendarView(){
  calls++;if(calls===3)throw Error();if(calls===4)return Promise.reject(Error());
  const item=p.items[0];queueMicrotask(()=>{item.cancelled=!item.cancelled;});return p;
 }});
 const run=()=>source.items({},'Ab',from,to);
 a.deepEqual(await run(),{complete:true,items:[row]});
 for(let i=0;i<3;i++)a.equal(await run(),null);
 a.equal(calls,4);
});
test('reader clips two independent mailboxes; revocation and empty pages never mean free',async()=>{
 const bindings={A:{gen:0,ownerSmtp:'a@dept.invalid',FolderId:'Ab'},B:{gen:1,ownerSmtp:'b@dept.invalid',FolderId:'ab'}};
 const source={allowed:true,empty:false,revoke:false,
  binding(key){a.equal(this,source);return bindings[key];},
  identityRows({ownerSmtp,FolderId}){a.equal(this,source);return [{ownerSmtp,FolderId}];},
  folderRows({FolderId}){return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];},
  async calendarView(b,id,lo,hi){
   a.equal(this,source);a.equal(b,id==='Ab'?bindings.A:bindings.B);a.deepEqual([lo,hi],[from,to]);
   if(this.revoke)this.allowed=false;
   const item=id==='Ab'?{...row,start:before,end:mid,busy:'OOF'}:{...row,folderId:id,start:mid,end:after,busy:'Tentative'};
   return {...page(this.empty?[]:[item]),folderId:id};
  }};
 const reader=createReader(createPageSource(source)),run=key=>reader.refresh(key,from,to);
 const first=[{start:from,end:mid}],second=[{start:mid,end:to}];
 a.deepEqual(await Promise.all([run('A'),run('B')]),[first,second]);
 source.revoke=true;a.equal(await run('A'),null);a.equal(reader.peek('A'),null);
 source.revoke=false;source.allowed=true;a.deepEqual(await run('A'),first);
 source.empty=true;a.equal(await run('A'),null);a.equal(reader.peek('A'),null);a.deepEqual(reader.peek('B'),second);
});
