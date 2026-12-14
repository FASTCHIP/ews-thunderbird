'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const date='2026-12-14';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const stateReads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const initialCalls=[...stateReads,'savePending','UpdateItem','saveReceipt'];

function setup({failReceipt=true,ack={id:'occ',slotStatus:'verified'},visibleOnAck=false,
  storageError=new Error('Не удалось сохранить квитанцию')}={}){
  const box={key:'box',hash:'box',email:'owner@example.invalid',ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',folder:'calendar',itemType:'RecurringMaster',uid:'series',
    subject:'Серия',organizer:box.email,startTz:'UTC',...old,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
  const p={key:box.key,binding:box,kind:'occurrence',id:master.id,ck:master.ck,folder:master.folder,
    occId:'occ',occCk:'occ-key',recurrenceId:old.start,index:1,date,old,change,audience:'SendToNone'};
  const W={folderRequest:()=>({}),parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),series:(_parser,response)=>response,
    occurrenceReadRequest:()=>({id:p.occId}),occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(_id,_ck,_index,times)=>times,occurrenceAck:(_parser,response)=>response};
  const ctx=createContext({Intl,MeetingWire:W});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const calls=[],saves=[];
  let entries={},applied,visible=old;
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>null,refresh:()=>{},
    hash:value=>createHash('sha256').update(value).digest('hex'),
    readJournal:async()=>structuredClone(entries),
    saveJournal:async(_,next)=>{
      const save=structuredClone(next);
      calls.push(save[sig]?'saveReceipt':'savePending');
      saves.push(save);
      if(save[sig]&&failReceipt){failReceipt=false;throw storageError;}
      entries=save;
    },
    call:async(_,__,op,body)=>{
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        if(body.id===master.id)return master;
        assert.equal(body.id,p.occId);
        return {id:p.occId,ck:p.occCk,folder:p.folder,itemType:'Occurrence',uid:master.uid,
          organizer:box.email,seriesId:master.id,recurrenceId:p.recurrenceId,cancelled:false,...visible};
      }
      assert.equal(op,'UpdateItem');
      assert.equal(entries[alias]?.sig,sig);
      applied=body;
      if(visibleOnAck)visible=applied;
      return ack;
    },
  });
  const alias=ctl.guard(box,p.id,p.index),sig=ctl.sig(box,p.id,p.ck,p.index,change,p.audience);
  return {calls,saves,alias,sig,storageError,journal:()=>entries,applied:()=>applied,showApplied:()=>{visible=applied;},
    submit:()=>ctl.occSubmit(p),recover:()=>ctl.occRecover(box.key,p.id,p.index,date)};
}

async function assertReceiptFailure(h,{warning={},causeCode}={}){
  await assert.rejects(h.submit(),e=>{
    assert.equal(e.code,'OccurrenceUncertain');
    assert.equal(e.message,'OccurrenceUncertain');
    assert.equal(e.cause,h.storageError);
    assert.deepEqual(Object.getOwnPropertyDescriptor(e,'cause'),{
      value:h.storageError,writable:true,configurable:true,enumerable:false,
    });
    if(causeCode!==undefined)assert.equal(e.cause.code,causeCode);
    assert.equal(e.slotStatus,warning.slotStatus);
    assert.equal(e.ackIdDiffers,warning.ackIdDiffers);
    assert.equal(Object.hasOwn(e,'slotStatus'),Object.hasOwn(warning,'slotStatus'),'собственное поле slotStatus');
    assert.equal(Object.hasOwn(e,'ackIdDiffers'),Object.hasOwn(warning,'ackIdDiffers'),'собственное поле ackIdDiffers');
    return true;
  });
  assert.deepEqual(h.applied(),change);
  assert.deepEqual(h.calls,initialCalls);
  assert.equal(h.saves[0][h.alias].state,'pending');
  assert.equal(h.saves[1][h.sig].state,'sent');
  assert.deepEqual(h.journal(),{[h.alias]:h.saves[0][h.alias]});
}

async function assertRetryBlocked(h){
  await assert.rejects(h.submit(),{code:'OccurrenceUncertain'});
  assert.deepEqual(h.calls,[...initialCalls,...stateReads]);
  assert.deepEqual(h.journal(),{[h.alias]:h.saves[0][h.alias]});
}

test('Сбой записи ACK сохраняет причину и блокировку до восстановления чтением',async()=>{
  const h=setup();
  await assertReceiptFailure(h);
  await assertRetryBlocked(h);
  h.showApplied();
  assert.deepEqual({...await h.recover()},{applied:true,verified:true});
  assert.deepEqual(h.calls,[...initialCalls,...stateReads,...stateReads,'saveReceipt']);
  assert.deepEqual(Object.keys(h.journal()),[h.sig]);
  assert.equal(h.journal()[h.sig].verified,true);
});

test('Отказ записи своего ACK сохраняет серверный код в cause без полей слота',async()=>{
  const storageError=Object.assign(new Error('Не удалось сохранить квитанцию'),{code:'ErrorAccessDenied'});
  const h=setup({storageError});
  await assertReceiptFailure(h,{causeCode:'ErrorAccessDenied'});
  await assertRetryBlocked(h);
});

for(const [ack,ackIdDiffers] of [
  // Парсер уже отметил чужой RecurrenceId при совпадающем Id.
  [{id:'occ',slotStatus:'different-slot'},false],
  [{id:'other-occ',slotStatus:'verified'},true],
]){
  test(`Сбой записи чужого ACK сохраняет предупреждение (ackIdDiffers=${ackIdDiffers})`,async()=>{
    const h=setup({ack});
    await assertReceiptFailure(h,{warning:{slotStatus:'different-slot',ackIdDiffers}});
    await assertRetryBlocked(h);
  });
}

for(const verified of [false,true]){
  test(`Успешная запись ACK возвращает accepted и одну квитанцию (verified=${verified})`,async()=>{
    const h=setup({failReceipt:false,visibleOnAck:verified});
    assert.deepEqual({...await h.submit()},{accepted:true,verified,duplicate:false});
    assert.deepEqual(h.calls,[...initialCalls,'GetItem',...(verified?['saveReceipt']:[])]);
    assert.deepEqual(Object.keys(h.journal()),[h.sig]);
    const receipt=h.journal()[h.sig];
    assert.equal(receipt.state,'sent');
    assert.equal(receipt.verified,verified);
  });
}
