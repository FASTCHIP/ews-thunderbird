'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readBusyWindow:read}=require(require('node:path').resolve('xpi/shared-rights.js'));
const owner='alice@dept.invalid',id='AbC+/==';
const from='2024-01-01T00:00:00.000Z',to='2024-02-01T00:00:00.000Z';
const before='2023-12-31T23:59:59.999Z',after='2024-02-01T00:00:00.001Z',mid='2024-01-15T00:00:00.000Z';
const folder={ownerSmtp:owner,FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:{Read:true}};
const row={folderId:id,start:from,end:to,cancelled:false,busy:'Busy'};
const page={complete:true,items:[row]};
function adapter(data=page){
 const s={current:{gen:0},calls:[],proof:folder,binding(){return this.current;},
  folder(b){this.calls.push(['folder',b]);return this.proof;},
  items(...args){this.calls.push(['items',...args]);return data;}};
 return s;
}
const run=s=>read(owner,id,from,to,s);

test('clip half-open overlaps, disclose only busy endpoints and never cache',async()=>{
 let hits=0;
 const s=adapter({complete:true,items:[{...row,start:before,end:from},
  {...row,start:before,end:mid,busy:'OOF',get subject(){hits++;}},
  {...row,start:mid,end:after,busy:'Tentative',body:'private'},{...row,start:to,end:after}]});
 const result=await run(s);
 a.deepEqual(result,[{start:from,end:mid},{start:mid,end:to}]);
 for(const value of result)a.deepEqual(Reflect.ownKeys(value).sort(),['end','start']);
 a.equal(hits,0);
 const b=s.current;
 a.deepEqual(s.calls,[['folder',b],['items',b,id,from,to],['folder',b]]);
 s.proof={...folder,EffectiveRights:{Read:false}};
 a.equal(await run(s),null);
 a.equal(s.calls.length,4);
});
test('invalid windows never reach folder or items',async()=>{
 const s=adapter();
 for(const [lo,hi] of [[from,after],[from,from],[to,from],[from.slice(0,-5)+'Z',to],
  [from,'2024-01-32T00:00:00.000Z'],[from,to.replace('Z','+00:00')],[new Date(from),to]])
  a.equal(await read(owner,id,lo,hi,s),null);
 a.deepEqual(s.calls,[]);
});
test('both folder responses must independently prove owner, opaque id and Read',async()=>{
 for(const patch of [{ownerSmtp:'bob@dept.invalid'},{FolderId:id.toLowerCase()},{EffectiveRights:{Read:false}}]){
  const s=adapter();s.proof={...folder,...patch};
  a.equal(await run(s),null);
  a.deepEqual(s.calls.map(c=>c[0]),['folder']);
  const t=adapter();t.items=()=>{t.proof=s.proof;return page;};
  a.equal(await run(t),null);
  a.equal(t.calls.length,2);
 }
});
test('pending page: revocation, replacement and generation ABA affect only one binding',async()=>{
 for(const change of ['revoke','replace','ABA']){
  const s=adapter(),other=adapter(),original=s.current;
  const entered=Promise.withResolvers(),pending=Promise.withResolvers();
  s.items=b=>{entered.resolve(b);return pending.promise;};
  const result=run(s);
  a.equal(await entered.promise,original);
  if(change==='revoke')s.proof={...folder,EffectiveRights:{Read:false}};
  else s.current={gen:0};
  if(change==='ABA'){original.gen++;s.current=original;}
  a.deepEqual(await run(other),[{start:from,end:to}]);
  pending.resolve(page);
  a.equal(await result,null);
  a.equal(s.calls.length,change==='revoke'?2:1);
 }
});
test('binding changes during either folder wait and adapter failures fail closed',async()=>{
 for(const phase of [1,2]){
  const s=adapter();let count=0;
  s.folder=async()=>{if(++count===phase)s.current.gen++;return folder;};
  a.equal(await run(s),null);
  a.equal(s.calls.length,phase-1);
 }
 for(const method of ['binding','folder','items']){
  const s=adapter();s[method]=()=>{throw Error('offline');};
  a.equal(await run(s),null);
 }
 const s=adapter();s.folder=async()=>{throw Error('revoked');};
 a.equal(await run(s),null);
});
test('complete bounded evidence only; no partial result or empty availability',async()=>{
 const rows=Array(1000).fill(row);
 a.equal((await run(adapter({complete:true,items:rows}))).length,1000);
 for(const bad of [{...page,complete:false},{items:[row]},{...page,Items:[]},
  ...[[],[...rows,row],Array(2),[{...row,end:from,start:before}],[row,{...row,folderId:'other'}],
   [row,{...row,Start:from}],[row,{...row,busy:'Free'}],[row,null]].map(items=>({complete:true,items}))])
  a.equal(await run(adapter(bad)),null);
});
test('no data getters',async()=>{
 let hits=0;
 const trap=(obj,key)=>Object.defineProperty(obj,key,{get(){hits++;}});
 for(const bad of [trap({...page},'then'),trap({...page},'complete'),trap({...page},'items'),
  {...page,items:trap([row],0)},{...page,items:[trap({...row},'start')]}])a.equal(await run(adapter(bad)),null);
 const s=adapter();trap(s.current,'gen');
 a.equal(await run(s),null);
 const t=adapter();t.proof=trap({...folder},'ownerSmtp');
 a.equal(await run(t),null);
 a.equal(hits,0);
});
