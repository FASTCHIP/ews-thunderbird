'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createReader}=require(require('node:path').resolve('xpi/shared-reader.js'));
const from='2024-01-01T00:00:00.000Z',mid='2024-01-01T12:00:00.000Z',to='2024-01-02T00:00:00.000Z';
const first=[{start:from,end:mid}],second=[{start:mid,end:to}];
function row(id='A'){
 return {folderId:id,...(id==='A'?first:second)[0],cancelled:false,busy:'Busy'};
}
function fixture(){
 const bindings={},entered=Promise.withResolvers(),release=Promise.withResolvers();
 for(const id of ['A','B'])bindings[id]={gen:1,ownerSmtp:id.toLowerCase()+'@dept.invalid',FolderId:id};
 const f={page:{complete:true,items:[row()]},folders:0,hits:0};
 Object.defineProperty(f.page.items[0],'subject',{enumerable:true,get(){f.hits++;throw Error();}});
 f.reader=createReader({
  binding:key=>bindings[key],
  identityRows:({ownerSmtp,FolderId})=>[{ownerSmtp,FolderId}],
  folderRows({FolderId}){
   const n=FolderId==='A'?++f.folders:0;
   const rows=[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',n!==f.deny]]}];
   if(n===2&&f.pause){entered.resolve();return release.promise.then(()=>rows);}
   return rows;
  },
  items(_,id){return id==='B'?{complete:true,items:[row(id)]}:f.reply?f.reply():f.page;}
 });
 f.run=(key='A')=>f.reader.refresh(key,from,to);
 f.entered=entered.promise;f.resume=release.resolve;
 return f;
}
const changes={
 complete:[p=>p,'complete',false],folderId:[p=>p.items[0],'folderId','B'],
 cancelled:[p=>p.items[0],'cancelled',true],busy:[p=>p.items[0],'busy','Free'],
 item:[p=>p.items,0,row('B')]
};
for(const [name,[target,key,bad]] of Object.entries(changes)){
 for(const sync of [false,true])test(`${name}: repair ${sync?'in microtask':'after settlement'} is too late`,async()=>{
  const f=fixture(),obj=target(f.page),good=obj[key];
  a.deepEqual(await f.run('B'),second);
  obj[key]=bad;
  f.reply=()=>{
   if(!sync)return new Promise(resolve=>queueMicrotask(()=>{
    resolve(f.page);queueMicrotask(()=>{obj[key]=good;});
   }));
   queueMicrotask(()=>{obj[key]=good;});return f.page;
  };
  a.equal(await f.run(),null);a.equal(obj[key],good);
  a.equal(f.folders,1);a.equal(f.reader.peek('A'),null);
  a.deepEqual(f.reader.peek('B'),second);a.equal(f.hits,0);
 });
}
for(const [name,[target,key,bad]] of Object.entries(changes))test(`${name}: valid page lost during second proof`,async()=>{
 const f=fixture();f.pause=true;const pending=f.run();
 a.equal(await Promise.race([f.entered.then(()=>true),pending]),true);
 target(f.page)[key]=bad;f.resume();
 a.equal(await pending,null);a.equal(f.folders,2);a.equal(f.reader.peek('A'),null);a.equal(f.hits,0);
});
test('valid-to-valid drift and equal replacements invalidate the snapshot',async()=>{
 for(const change of [p=>{p.items=[...p.items];},p=>{p.items[0]=row();},p=>{p.items.push(row());},
  p=>{p.items[0].busy='OOF';},p=>{p.items[0].start='2024-01-01T01:00:00.000Z';},
  p=>{p.items[0].end=to;},p=>{p.items[0].Busy='Busy';}]){
  const f=fixture();f.pause=true;
  const pending=f.run();await f.entered;change(f.page);f.resume();
  a.equal(await pending,null);a.equal(f.reader.peek('A'),null);a.equal(f.hits,0);
 }
});
test('private accessors stay untouched; both folder proofs required',async()=>{
 for(const deny of [undefined,1,2])for(const deferred of [false,true]){
  const f=fixture();f.deny=deny;
  if(deferred)f.reply=()=>Promise.resolve(f.page);
  a.deepEqual(await f.run(),deny?null:first);a.equal(f.folders,deny===1?1:2);
  f.page.items[0].end=to;
  a.deepEqual(f.reader.peek('A'),deny?null:first);a.equal(f.hits,0);
 }
});
test('reject competing names, required getters and oversized lists before reading rows',async()=>{
 for(const key of ['FolderId','START','End','CANCELLED','Busy','busy',null]){
  const f=fixture(),get=()=>{f.hits++;throw Error();};
  if(key)Object.defineProperty(f.page.items[0],key,{get});
  else{
   f.page.items.length=1001;
   f.page.items[0]=new Proxy(row(),{ownKeys:get,getOwnPropertyDescriptor:get});
  }
  a.equal(await f.run(),null);a.equal(f.hits,0);
 }
});
