/* Контракт восстановления отмены: реальный контроллер, транспорт и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-controller.js',
  'organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='owner@example.invalid',id='master',ck='mk',folder='calendar',occId='occ',occCk='ok';
const first='2026-12-07',date='2026-12-14',index=2,audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const expected={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const hash=value=>createHash('sha256').update(value).digest('hex');
const alias=hash(JSON.stringify(['occ-lock-v1',key,id,index]));
const readCalls=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];

function boot(orgOp,overrides,observed){
  const sig=hash(JSON.stringify(orgOp==='occCancel'?['occ-cancel-v1',key,id,ck,index,audience]:
    ['occ-command-v1',key,id,ck,index,expected.start,expected.end,audience]));
  const pending={state:'pending',at:Date.now(),orgOp,item:id,ck,folder,occId,occCk,
    recurrenceId:old.start,index,date,old,expected,sig,audience,
    session:'тестовый сеанс',...overrides};
  let bytes=Buffer.from(JSON.stringify({[alias]:pending},null,2)+'\n');
  const entries=()=>JSON.parse(bytes);
  const calls=[],writes=[];
  const box={key,email:key,hash:'mailbox',ready:true,c:{getProperty:()=>false}};
  const master={id,ck,folder,itemType:'RecurringMaster',uid:'series',organizer:key,startTz:'UTC',
    start:`${first}T09:00:00.000Z`,end:`${first}T09:30:00.000Z`,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:first}}};
  const occ={id:occId,ck:occCk,folder,itemType:'Occurrence',uid:master.uid,organizer:key,
    seriesId:id,recurrenceId:old.start,cancelled:observed==='cancelled',
    ...(observed==='moved'?expected:old)};
  const MeetingWire={folderRequest:()=>({folder}),parseFolder:(_,data)=>data,
    seriesRequest:item=>({id:item}),series:(_,data)=>data,
    occurrenceReadRequest:(masterId,masterCk,instance)=>({masterId,masterCk,index:instance}),
    occurrenceRead:(_,data)=>data};
  const ctx=createContext({Intl,URL,MeetingWire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:mailbox=>mailbox===key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,hash,session:()=>pending.session,
    refresh:()=>{},readJournal:async()=>entries(),
    async saveJournal(_,next){bytes=Buffer.from(JSON.stringify(next));writes.push(bytes);},
    async call(_,__,op,body){
      calls.push(op);
      if(op==='GetFolder')return folder;
      assert.equal(op,'GetItem','неожиданная команда SOAP');
      if(body.id===id)return master;
      if(body.id!==occId)assert.deepEqual(body,{masterId:id,masterCk:ck,index});
      return occ;
    }
  });
  return {calls,writes,sig,entries,bytes:()=>Buffer.from(bytes),recover:()=>ctl.occRecover(key,id,index,date)};
}

async function rejectUnchanged(h,soapCalls=[]){
  const before=h.bytes();
  await assert.rejects(h.recover(),{code:'OccurrenceUncertain'});
  assert.deepEqual(h.calls,soapCalls,'SOAP-вызовы');
  assert.deepEqual(h.writes,[],'без сохранений журнала');
  assert.deepEqual(h.bytes(),before,'байты журнала не изменились');
}

const malformedExpected=[
  ['expected = null',null],
  ['expected — массив',[expected.start,expected.end]],
  ['expected.end — число',{...expected,end:42}],
  ['expected.end — пустая строка',{...expected,end:''}],
];

// xpi/occurrence-controller.js:250–251: old проверяется всегда, expected — только для occChange.
// Игнорирование expected при отмене — текущий контракт восстановления, а не ослабление
// проверки и не разрешение записывать мусор в журнал. На строке 255 цель отмены — occ.cancelled.
// Контракт ломается, если убрать !cancel из проверки expected или начать сверять expected.start/end
// при отмене: например, считать совпавшие времена целью даже у неотменённого экземпляра.
for(const [label,value] of [['expected корректной формы',expected],...malformedExpected]){
  test(`occCancel: ${label}, отменённый экземпляр — проверенная квитанция`,async()=>{
    const h=boot('occCancel',{expected:value},'cancelled');
    assert.deepEqual({...await h.recover()},{applied:true,verified:true});
    assert.deepEqual(h.calls,readCalls);
    assert.equal(h.writes.length,1);
    const entries=h.entries();
    assert.deepEqual(Object.keys(entries),[h.sig]);
    assert.equal(entries[h.sig].state,'sent');
    assert.equal(entries[h.sig].verified,true);
  });

  test(`occCancel: ${label}, исходный экземпляр — разрешён явный повтор`,async()=>{
    const h=boot('occCancel',{expected:value},'old');
    assert.deepEqual({...await h.recover()},{applied:false,retry:true});
    assert.deepEqual(h.calls,readCalls);
    assert.equal(h.writes.length,1);
    assert.deepEqual(h.entries(),{});
  });

  test(`occCancel: ${label}, перенесённый, но не отменённый экземпляр — журнал неизменен`,async()=>{
    await rejectUnchanged(boot('occCancel',{expected:value},'moved'),readCalls);
  });
}

for(const [label,value] of [
  ['old — массив',[old.start,old.end]],
  ['old.start — число',{...old,start:42}],
  ['old.end — пустая строка',{...old,end:''}],
  ['old без поля end',{start:old.start}],
  ['old = null',null],
]){
  test(`occCancel: ${label} — отказ до SOAP, байты журнала неизменны`,async()=>{
    await rejectUnchanged(boot('occCancel',{old:value},'cancelled'));
  });
}

for(const [label,value] of malformedExpected){
  test(`occChange: ${label} — отказ до SOAP, байты журнала неизменны`,async()=>{
    await rejectUnchanged(boot('occChange',{expected:value},'moved'));
  });
}
