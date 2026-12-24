/* Характеризация восстановления между сеансами: реальный контроллер, SOAP и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const date='2026-12-14',index=2,audience='SendToAllAndSaveCopy';
const times=hour=>({start:`${date}T${hour}:00:00.000Z`,end:`${date}T${hour}:30:00.000Z`});
const old=times('09'),change=times('10');
const hash=value=>createHash('sha256').update(value).digest('hex');
const stateReads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const previewReads=[...stateReads,...stateReads,'GetItem','GetItem'];
const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']
  .map(name=>{const filename='xpi/'+name;return [readFileSync(filename,'utf8'),{filename}];});

function setup(serverTimes=old){
  const box={key:'owner@dept.invalid',email:'owner@dept.invalid',ready:true,gen:0,c:{getProperty:()=>false}};
  box.hash=hash(box.key);
  const master={id:'m1',ck:'mk1',folder:'cal-primary',itemType:'RecurringMaster',uid:'u1',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',startTz:'UTC',allDay:false,cancelled:false,
    organizer:box.email,guests:['guest@dept.invalid'],
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occId='o2';
  let occCk='ok2',entries={},tokens=0;
  const soap=[],reads=[],saves=[],refreshes=[];
  const occurrence=()=>({id:occId,ck:occCk,folder:master.folder,itemType:'Occurrence',seriesId:master.id,
    recurrenceId:old.start,uid:master.uid,organizer:master.organizer,cancelled:false,...serverTimes});
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const ctx=createContext({Ews:{Fault},Intl,URL,MeetingWire:{
    folderRequest:(_folder,owner)=>({owner}),parseFolder:(_parser,value)=>value,
    seriesRequest:id=>({id}),series:(_parser,value)=>value,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:(_parser,value)=>value,
    occurrenceChange:(id,ck,index,change,audience)=>({id,ck,index,change,audience}),
    occurrenceAck:(_parser,value)=>value,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,d)=>({id:d.id,ck:d.ck,uid:d.uid,
      type:d.itemType,folder:d.folder,org:d.organizer,mine:'Organizer',allDay:false,meeting:true,sent:true,
      cancelled:d.cancelled,complete:true,modify:true,att:master.guests.map(email=>({email,role:'Required'}))}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const alias=hash(JSON.stringify(['occ-lock-v1',box.key,master.id,index]));
  const sig=hash(JSON.stringify(['occ-command-v1',box.key,master.id,master.ck,index,change.start,change.end,audience]));
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?box:undefined,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>`token-${++tokens}`,session:()=> 'текущий-сеанс',hash,
    async readJournal(b){assert.equal(b,box);reads.push(b);return structuredClone(entries);},
    async saveJournal(b,value){assert.equal(b,box);entries=structuredClone(value);saves.push(entries);},
    refresh:key=>refreshes.push(key),
    async call(b,_auth,op,body){
      assert.equal(b,box);
      soap.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        if(body.index!==undefined){assert.deepEqual({...body},{id:master.id,ck:master.ck,index});return occurrence();}
        if(body.id===master.id)return {...master};
        assert.equal(body.id,occId);
        return occurrence();
      }
      assert.equal(op,'UpdateItem');
      assert.deepEqual({...body,change:{...body.change}},{id:master.id,ck:master.ck,index,change,audience});
      serverTimes=change;
      return {id:occId};
    },
  });
  return {ctl,alias,sig,
    foreign(session='прежний-сеанс'){
      assert.notEqual(session,ctl.session);
      return {state:'pending',at:Date.now(),orgOp:'occChange',item:master.id,ck:master.ck,folder:master.folder,
        occId,occCk,recurrenceId:old.start,index,date,title:master.subject,old,expected:change,sig,audience,session};
    },
    seed:value=>{entries=structuredClone(value);},
    journal:()=>structuredClone(entries),
    bumpOccurrenceKey:()=>{occCk='ok3';},
    preview:()=>ctl.occPreview(box.key,master.id,{date,change,audience}),
    recover:()=>ctl.occRecover(box.key,master.id,index,date),
    mark:()=>({soap:soap.length,reads:reads.length,saves:saves.length,refreshes:refreshes.length}),
    effects(from,{ops=[],post=0,read=0,save=0,refresh=0}={}){
      const calls=soap.slice(from.soap);
      assert.equal(calls.filter(op=>!['GetItem','GetFolder'].includes(op)).length,post,'SOAP POST записи');
      assert.deepEqual(calls,ops);
      assert.equal(reads.length-from.reads,read,'чтения журнала');
      assert.equal(saves.length-from.saves,save,'сохранения журнала');
      assert.deepEqual(refreshes.slice(from.refreshes),Array(refresh).fill(box.key));
      return saves.slice(from.saves);
    },
  };
}

function assertReceipt(h){
  const entries=h.journal(),at=entries[h.sig]?.at;
  assert.ok(Number.isFinite(at));
  assert.deepEqual(entries,{[h.sig]:{state:'sent',at,verified:true}});
  return entries;
}

// Известное ограничение, не разрешение на отправку: occRecover не сверяет session.
// Мутации: проверка session с отказом OccurrenceUncertain (или фильтрация с NothingPending)
// сломает оба успешных исхода, а также шаги восстановления в тестах повтора и одной квитанции.
// При раннем отказе исчезнут SOAP-чтения, сохранение и refresh, а pending останется в журнале.
for(const [label,serverTimes,outcome] of [
  ['целевое время',change,{applied:true,verified:true}],
  ['исходное время',old,{applied:false,retry:true}],
])test(`occRecover читает pending другого сеанса: ${label}`,async()=>{
  const h=setup(serverTimes);
  h.seed({[h.alias]:h.foreign()});
  const from=h.mark();
  assert.deepEqual({...await h.recover()},outcome);
  h.effects(from,{ops:stateReads,read:2,save:1,refresh:1});
  if(outcome.applied)assertReceipt(h);
  else assert.deepEqual(h.journal(),{});
});

// Удаление проверки session из occSubmit позволило бы этому согласованному pending дойти до POST.
async function rejectForeignSubmit(h){
  const pending=h.journal(),beforePreview=h.mark(),{token}=await h.preview();
  h.effects(beforePreview,{ops:previewReads});
  const beforeSubmit=h.mark();
  await assert.rejects(h.ctl.confirm(token),{code:'OccurrenceUncertain'});
  h.effects(beforeSubmit,{read:2});
  assert.deepEqual(h.journal(),pending);
  return token;
}

test('occSubmit не переиспользует согласованный pending другого сеанса',async()=>{
  const h=setup();
  h.seed({[h.alias]:h.foreign()});
  await rejectForeignSubmit(h);
});

test('после снятия блокировки нужны новый токен и повторные проверки',async()=>{
  const h=setup();
  h.seed({[h.alias]:h.foreign()});
  const spent=await rejectForeignSubmit(h),beforeRecover=h.mark();
  assert.deepEqual({...await h.recover()},{applied:false,retry:true});
  h.effects(beforeRecover,{ops:stateReads,read:2,save:1,refresh:1});
  assert.deepEqual(h.journal(),{});

  const beforeReuse=h.mark();
  await assert.rejects(h.ctl.confirm(spent),{code:'PreviewExpired'});
  h.effects(beforeReuse);
  assert.deepEqual(h.journal(),{});

  const beforePreview=h.mark(),{token}=await h.preview();
  assert.notEqual(token,spent);
  h.effects(beforePreview,{ops:previewReads});
  h.bumpOccurrenceKey();
  const beforeStale=h.mark();
  await assert.rejects(h.ctl.confirm(token),{code:'Stale'});
  h.effects(beforeStale,{ops:stateReads,read:2});
  assert.deepEqual(h.journal(),{});

  const beforeFresh=h.mark(),fresh=await h.preview();
  assert.notEqual(fresh.token,token);
  assert.notEqual(fresh.token,spent);
  h.effects(beforeFresh,{ops:previewReads});
  const beforeSend=h.mark();
  assert.deepEqual({...await h.ctl.confirm(fresh.token)},{accepted:true,verified:true,duplicate:false});
  const [pending]=h.effects(beforeSend,{ops:[...stateReads,'GetItem','GetItem','UpdateItem','GetItem'],post:1,read:5,save:3,refresh:1});
  const {at}=pending[h.alias];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(pending,{[h.alias]:{...h.foreign(),at,session:h.ctl.session}});
  assertReceipt(h);
});

test('две согласованные записи разных сеансов дают одну квитанцию по sig',async()=>{
  const h=setup(change),first=h.foreign(),second=h.foreign('другой-прежний-сеанс');
  assert.notEqual(first.session,second.session);
  // Один item/index имеет один alias: pending поступают последовательно, сохраняя уже записанную квитанцию.
  let receipts={};
  for(const record of [first,second]){
    h.seed({...receipts,[h.alias]:record});
    const from=h.mark();
    assert.deepEqual({...await h.recover()},{applied:true,verified:true});
    h.effects(from,{ops:stateReads,read:2,save:1,refresh:1});
    receipts=assertReceipt(h);
  }
  const from=h.mark();
  await assert.rejects(h.recover(),{code:'NothingPending'});
  h.effects(from,{read:1});
  assert.deepEqual(h.journal(),receipts);
});

test('пустой журнал: NothingPending без SOAP, refresh и сохранения',async()=>{
  const h=setup(),from=h.mark();
  await assert.rejects(h.recover(),{code:'NothingPending'});
  h.effects(from,{read:1});
  assert.deepEqual(h.journal(),{});
});
