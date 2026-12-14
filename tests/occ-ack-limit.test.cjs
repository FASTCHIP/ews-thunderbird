'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const date='2030-10-25';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const pendingAt=Date.parse(`${date}T08:00:00.000Z`),ackAt=pendingAt+1,verifiedAt=ackAt+1;
const receipt=(at,verified=false)=>({state:'sent',at,verified});
const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});

function setup(count,{foreignSlot=false,foreignId=false,hasReceipt=false,failSaveAt}={}){
  const box={key:'box',hash:'box',email:'owner@example.invalid'};
  const p={key:box.key,kind:'occurrence',id:'master',ck:'master-key',folder:'calendar',
    occId:'occ',occCk:'occ-key',recurrenceId:old.start,index:1,date,old,change,audience:'SendToNone'};
  const ack={id:foreignId?'other-occ':p.occId,slotStatus:foreignSlot?'different-slot':'verified'};
  let now=pendingAt;
  const ctx=createContext({Date:class extends Date{static now(){return now;}},
    MeetingWire:{occurrenceChange:()=>null,occurrenceAck:(_parser,response)=>response}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const posts=[],reads=[],saves=[];
  const initialFillers=Object.fromEntries(Array.from({length:count-1},(_,i)=>[
    createHash('sha256').update(`entry-${i}`).digest('hex'),receipt(pendingAt,true),
  ]));
  let entries={...initialFillers};
  const fillers={...initialFillers};
  const ctl=new ctx.OccurrenceController({
    hash:value=>createHash('sha256').update(value).digest('hex'),refresh:()=>{},
    readJournal:async()=>structuredClone(entries),
    saveJournal:async(_,next)=>{
      const snapshot=structuredClone(next);
      saves.push(snapshot);
      if(saves.length===failSaveAt)throw new Error('Сбой saveJournal');
      entries=snapshot;
    },
  });
  const alias=ctl.guard(box,p.id,p.index),sig=ctl.sig(box,p.id,p.ck,p.index,change,p.audience);
  const master={id:p.id,ck:p.ck,subject:'Серия'};
  ctl.occState=async()=>({master,item:{id:p.occId,recurrenceId:p.recurrenceId,cancelled:false,allDay:false,...old},occ:{id:p.occId,ck:p.occCk,cancelled:false,allDay:false,...old}});
  ctl.occItem=async(_,__,id)=>{reads.push(id);now=verifiedAt;return {id,recurrenceId:p.recurrenceId,cancelled:false,...change};};
  ctl.io=async()=>({b:box,read:async op=>{
    posts.push(op);
    assert.equal(Object.keys(entries).length,count);
    assert.equal(entries[alias].sig,sig);
    assert.equal(Object.hasOwn(entries,sig),false);
    // Квитанция появилась после начального чтения, пока POST был в полёте.
    if(hasReceipt){
      const replaced=Object.keys(fillers)[0];
      entries={...entries,[sig]:receipt(pendingAt-1)};
      delete entries[replaced];
      delete fillers[replaced];
    }
    now=ackAt;
    return ack;
  }});
  return {alias,sig,initialFillers,fillers,posts,reads,saves,journal:()=>entries,submit:()=>ctl.occSubmit(p),
    recover:()=>ctl.occRecover(box.key,p.id,p.index,date)};
}

const foreignResult=ackIdDiffers=>({accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers});
function assertJournal(h,count,{locked=false,verified=false}={}){
  const entries=h.journal();
  assert.equal(Object.keys(entries).length,count);
  const {at}=entries[h.sig];
  assert.ok(Number.isFinite(at));
  const expected={...h.fillers,[h.sig]:{state:'sent',at,verified}};
  if(locked)expected[h.alias]=h.saves[0][h.alias];
  assert.deepEqual(entries,expected);
  assert.deepEqual(h.posts,['UpdateItem']);
  assert.ok(h.saves.every(saved=>Object.keys(saved).length<=4096));
}

function assertReceiptSaves(h,{locked=false,verified=false}={}){
  assert.equal(h.saves.length,verified?3:2,'Число вызовов saveJournal');
  const pending=h.saves[0][h.alias];
  assert.equal(pending?.state,'pending');
  assert.equal(pending.at,pendingAt);
  assert.equal(pending.sig,h.sig);
  const ack={...h.fillers,[h.sig]:receipt(ackAt)};
  if(locked)ack[h.alias]=pending;
  const expected=[{...h.initialFillers,[h.alias]:pending},ack];
  if(verified)expected.push({...ack,[h.sig]:receipt(verifiedAt,true)});
  assert.deepEqual(h.saves,expected);
}

test('4096 записей: ACK чужого слота заменяет блокировку непроверенной квитанцией',async()=>{
  const h=setup(4096,{foreignSlot:true});
  assert.deepEqual({...await h.submit()},foreignResult(false));
  assertJournal(h,4096);
  assert.deepEqual(h.reads,[]);
  await assert.rejects(h.recover(),{code:'NothingPending'});
});

test('4096 записей: обычный ACK заменяет блокировку квитанцией',async()=>{
  const h=setup(4096);
  assert.deepEqual({...await h.submit()},{accepted:true,verified:true,duplicate:false});
  assertJournal(h,4096,{verified:true});
  assert.deepEqual(h.reads,['occ']);
});

test('4096 записей: существующая квитанция обновляется без снятия блокировки',async()=>{
  const h=setup(4096,{foreignSlot:true,hasReceipt:true});
  assert.deepEqual({...await h.submit()},foreignResult(false));
  assertReceiptSaves(h,{locked:true});
  assertJournal(h,4096,{locked:true});
  assert.deepEqual(h.reads,[]);
});

test('4096 записей: ACK своего слота обновляет существующую квитанцию и подтверждает её чтением',async()=>{
  const h=setup(4096,{hasReceipt:true});
  assert.deepEqual({...await h.submit()},{accepted:true,verified:true,duplicate:false});
  assertReceiptSaves(h,{verified:true});
  assertJournal(h,4095,{verified:true});
  assert.deepEqual(h.reads,['occ']);
});

test('4096 записей: сбой обновления квитанции чужого слота оставляет прежнюю квитанцию и блокировку',async()=>{
  const h=setup(4096,{foreignSlot:true,hasReceipt:true,failSaveAt:2});
  await assert.rejects(h.submit(),{code:'OccurrenceUncertain'});
  assertReceiptSaves(h,{locked:true});
  assertJournal(h,4096,{locked:true});
  assert.deepEqual(h.journal()[h.sig],receipt(pendingAt-1));
  assert.deepEqual(h.reads,[]);
});

test('4095 записей: ACK чужого слота сохраняет блокировку и добавляет квитанцию',async()=>{
  const h=setup(4095,{foreignSlot:true});
  assert.deepEqual({...await h.submit()},foreignResult(false));
  assertJournal(h,4096,{locked:true});
  assert.deepEqual(h.reads,[]);
});

test('4096 записей: после ACK с чужим Id повтор не отправляется и не дублирует квитанцию',async()=>{
  const h=setup(4096,{foreignId:true});
  assert.deepEqual({...await h.submit()},foreignResult(true));
  assertJournal(h,4096);
  const saved=structuredClone(h.journal()),writes=h.saves.length;
  assert.deepEqual({...await h.submit()},{accepted:true,duplicate:true,verified:false});
  assert.deepEqual(h.posts,['UpdateItem']);
  assert.deepEqual(h.journal(),saved);
  assert.equal(h.saves.length,writes);
  assert.deepEqual(h.reads,[]);
});
