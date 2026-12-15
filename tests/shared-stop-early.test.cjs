'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {createReader}=require(resolve('xpi/shared-reader.js'));
const {createPageSource}=require(resolve('xpi/shared-page.js'));
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const unknown={state:'unknown',intervals:[]},busy={state:'busy',intervals:[{start,end}]};
const full=['identity','folder','calendarView','identity','folder'];
function fixture(stop,fault){
 const boxes=new Map(),calls={A:[],B:[]};
 for(const key of ['A','B'])boxes.set(key,{readerSmtp:'reader@test.invalid',gen:1,
  ownerSmtp:key.toLowerCase()+'@test.invalid',FolderId:key});
 let reads=0;
 function trap(){reads++;throw Error('unexpected getter');}
 function send({readerSmtp,gen,FolderId},operation,data){
  const n=calls[FolderId].push(operation);
  const reply={readerSmtp,gen,operation,status:'Success',...data};
  return FolderId==='A'&&n===stop?fault(reply,trap):reply;
 }
 const source=createSharedSource({
  binding:key=>boxes.get(key),
  identity(b){return send(b,'identity',{rows:[{ownerSmtp:b.ownerSmtp,FolderId:b.FolderId}]});},
  folder(b){return send(b,'folder',{rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}]});},
  calendarView(b,folderId,from,to){
   const item={folderId,start:from,end:to,cancelled:false,busy:'Busy',get subject(){return trap();}};
   return send(b,'calendarView',{page:{folderId,from,to,includesLastItemInRange:true,totalItemsInView:1,items:[item]}});
  }
 });
 return {source,calls,check:()=>a.equal(reads,0)};
}
const failures={
 missing:()=>null,throws:()=>{throw Error('read');},rejected:()=>Promise.reject(Error('read')),
 error:r=>({...r,status:'Error'}),wrongReader:r=>Promise.resolve({...r,readerSmtp:'other@test.invalid'}),
 accessor:(r,get)=>Object.defineProperty(r,'status',{get})
};
const identity={...failures,empty:r=>({...r,rows:[]}),
 owner:r=>{r.rows[0].ownerSmtp='other@test.invalid';return r;},
 folder:r=>{r.rows[0].FolderId='B';return Promise.resolve(r);},
 getter:(r,get)=>{Object.defineProperty(r.rows[0],'ownerSmtp',{get});return r;}
};
const view={...failures,noPage:r=>({...r,page:null}),
 incomplete:r=>{r.page.includesLastItemInRange=false;return r;},
 count:r=>{r.page.totalItemsInView=2;return Promise.resolve(r);},
 mismatch:r=>{r.page.folderId='B';return r;},
 getter:(r,get)=>{Object.defineProperty(r.page.items[0],'busy',{get});return r;}
};
for(const [stop,cases] of [[1,identity],[3,view],[4,identity]]){
 for(const [name,fault] of Object.entries(cases))test(`stop at ${stop} ${full[stop-1]}: ${name}`,async()=>{
  const f=fixture(stop,fault),period=createSharedPeriod(f.source);
  a.deepEqual(await period.select('A',day,day),unknown);
  a.deepEqual(period.row(),unknown);
  f.check();
  a.deepEqual(f.calls,{A:full.slice(0,stop),B:[]});
 });
}
test('failed view discards only its own reader slot',async()=>{
 const f=fixture(3,view.incomplete),reader=createReader(createPageSource(f.source));
 const saved=await reader.refresh('B',start,end);
 a.deepEqual(saved,busy.intervals);
 a.equal(await reader.refresh('A',start,end),null);
 a.equal(reader.peek('A'),null);
 a.equal(reader.peek('B'),saved);
 a.deepEqual(f.calls,{A:full.slice(0,3),B:full});
 f.check();
});
test('successful rights recheck remains live across another key failure',async()=>{
 const f=fixture(3,failures.rejected),period=createSharedPeriod(f.source),other=createSharedPeriod(f.source);
 a.deepEqual(await other.select('B',day,day),busy);
 a.deepEqual(await period.select('A',day,day),unknown);
 a.deepEqual(other.row(),busy);
 a.deepEqual(f.calls,{A:full.slice(0,3),B:full});
 f.check();
});
