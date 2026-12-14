/* Порядок ACK, записи квитанции и контрольного чтения одного экземпляра. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

const copy=value=>JSON.parse(JSON.stringify(value));
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const now=Date.UTC(2026,11,13,12);
const date='2026-12-14',audience='SendToNone';
const old={start:date+'T09:00:00.000Z',end:date+'T09:30:00.000Z'};
const change={start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'};
const accepted={accepted:true,verified:false,duplicate:false};
const duplicate={accepted:true,verified:false,duplicate:true};
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(op,{readError,differentSlot=false,rejectReceipt=false}={}){
  const cancel=op==='DeleteItem';
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'mailbox',ready:true,backoff:0,c:{getProperty:()=>false}};
  const common={folder:'cal-primary',organizer:b.email,uid:'u1',cancelled:false,subject:'Планёрка',guests:[]};
  const master={...common,id:'m1',ck:'mk1',itemType:'RecurringMaster',startTz:'UTC',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occ={...common,id:'o2',ck:'ok2',itemType:'Occurrence',seriesId:'m1',recurrenceId:old.start,...old};
  const alias=hash(JSON.stringify(['occ-lock-v1',b.key,'m1',2]));
  const sig=hash(JSON.stringify(cancel?['occ-cancel-v1',b.key,'m1','mk1',2,audience]:
    ['occ-command-v1',b.key,'m1','mk1',2,change.start,change.end,audience]));
  const pending={[alias]:{state:'pending',at:now,orgOp:cancel?'occCancel':'occChange',item:'m1',ck:'mk1',
    folder:'cal-primary',occId:'o2',occCk:'ok2',recurrenceId:old.start,index:2,date,title:'Планёрка',
    old,expected:cancel?null:change,sig,audience,session:'sess-1'}};
  const sent={[sig]:{state:'sent',at:now,verified:false}};
  const journal=()=>copy(entries);
  const trace=[],writes=[];
  let entries={},posted=false,tokens=0,sessions=0,clock=now;
  const parse=(_,item)=>item;
  const W={folderRequest:()=>common.folder,parseFolder:parse,seriesRequest:id=>id,series:parse,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:parse,
    occurrenceChange:(...args)=>args,cancelOccurrence:(...args)=>args,
    occurrenceAck:parse,cancelOccurrenceAck:parse};
  const ctx=vm.createContext({Intl,URL,Date:class extends Date{static now(){return clock;}},MeetingWire:W,Ews:{Fault}});
  for(const name of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(fs.readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
  const host={binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),session:()=>'sess-'+(++sessions),hash,refresh:()=>{},
    readJournal:async()=>journal(),
    async saveJournal(_,next){
      await Promise.resolve();
      if(rejectReceipt&&next[sig]?.state==='sent'){
        rejectReceipt=false;
        trace.push(['rejected save',copy(next),journal()]);
        throw new Error('receipt save failed');
      }
      entries=copy(next);
      trace.push(['save',journal()]);
    },
    async call(_,__,method,body){
      if(method==='GetFolder')return common.folder;
      if(method==='GetItem'){
        if(posted){
          trace.push(['readback',body,journal()]);
          if(readError)throw readError;
        }
        if(body==='m1')return copy(master);
        if(body==='o2'||body?.index===2)return copy(occ);
        throw new Error('unexpected GetItem');
      }
      writes.push(method);
      trace.push([method,journal()]);
      posted=true;
      // ACK получен, но чтения пока показывают прежнее состояние: от повтора защищает журнал.
      return differentSlot?{id:'o3',slotStatus:'different-slot'}:cancel?{slotStatus:'unconfirmed'}:{id:'o2'};
    }};
  function start(){
    const ctl=new ctx.OccurrenceController({...host});
    // Предпросмотр SendToNone сверяет идентичность и право записи по серверному GetItem;
    // здесь чтение подменено готовыми записями, поэтому деталь отдаётся из той же фикстуры.
    ctl.orgDetail=async(_,id)=>{const d=id===master.id?master:occ;
      return {...d,org:d.organizer,mine:'Organizer',type:d.itemType,allDay:false,
        meeting:true,sent:true,cancelled:false,modify:true,remove:true,complete:true,att:[]};};
    return async()=>{
      const preview=cancel?await ctl.occCancelPreview(b.key,'m1',{date,audience}):
        await ctl.occPreview(b.key,'m1',{date,audience,change});
      try{return copy(await ctl.confirm(preview.token));}
      finally{posted=false;}
    };
  }
  return {start,journal,pending,sent,trace,writes,restart:(delta=1)=>{clock+=delta;return start();},
    seedLegacyPending(){const {session:_,...legacy}=pending[alias];entries={[alias]:legacy};}};
}

for(const op of ['UpdateItem','DeleteItem']){
  for(const [name,readError] of [['сбой',new Error('readback failed')],['тайм-аут',new Fault('ErrorTimeoutExpired')]]){
    test(`${op}: ${name} чтения после сохранения квитанции не разрешает повтор`,async()=>{
      const h=boot(op,{readError}),confirm=h.start();
      a.deepEqual(await confirm(),accepted);
      const trace=[['save',h.pending],[op,h.pending],['save',h.sent],['readback','o2',h.sent]];
      a.deepEqual(h.trace,trace);
      a.deepEqual(h.journal(),h.sent);
      a.deepEqual(h.writes,[op]);
      a.deepEqual(await confirm(),duplicate);
      // Новый контроллер получает новый предпросмотр, но читает тот же сохранённый журнал.
      a.deepEqual(await h.start()(),duplicate);
      a.deepEqual(h.journal(),h.sent);
      a.deepEqual(h.trace,trace);
      a.deepEqual(h.writes,[op]);
    });
  }

  test(`${op}: ошибка сохранения квитанции блокирует повтор и после перезапуска`,async()=>{
    const h=boot(op,{rejectReceipt:true}),confirm=h.start();
    await a.rejects(confirm(),{code:'OccurrenceUncertain'});
    const trace=[['save',h.pending],[op,h.pending],['rejected save',h.sent,h.pending]];
    a.deepEqual(h.trace,trace);
    a.deepEqual(h.journal(),h.pending);
    a.deepEqual(h.writes,[op]);
    const retry=await confirm().catch(e=>({code:e.code}));
    a.deepEqual(h.writes,[op]);
    a.deepEqual(retry,{code:'OccurrenceUncertain'});
    await a.rejects(h.restart()(),{code:'OccurrenceUncertain'});
    a.deepEqual(h.writes,[op]);
    a.deepEqual(h.journal(),h.pending);
    a.deepEqual(h.trace,trace);
  });

  for(const [delta,label] of [[0,'метки времени совпали'],[-1,'часы переведены назад']]){
    test(`${op}: после сбоя записи квитанции новый сеанс блокирует повтор (${label})`,async()=>{
      const h=boot(op,{rejectReceipt:true}),confirm=h.start();
      await a.rejects(confirm(),{code:'OccurrenceUncertain'});
      const trace=[['save',h.pending],[op,h.pending],['rejected save',h.sent,h.pending]];
      a.deepEqual(h.trace,trace);
      await a.rejects(h.restart(delta)(),{code:'OccurrenceUncertain'});
      a.deepEqual(h.trace,trace);
      a.deepEqual(h.journal(),h.pending);
      a.deepEqual(h.writes,[op]);
    });
  }

  test(`${op}: pending без признака сеанса сохраняет прежнюю проверку времени`,async()=>{
    const h=boot(op);
    h.seedLegacyPending();
    const legacy=h.journal();
    await a.rejects(h.restart()(),{code:'OccurrenceUncertain'});
    a.deepEqual(h.trace,[]);
    a.deepEqual(h.journal(),legacy);
    a.deepEqual(h.writes,[]);

    a.deepEqual(await h.restart(-1)(),accepted);
    a.deepEqual(h.journal(),h.sent);
    a.deepEqual(h.writes,[op]);
  });

  test(`${op}: ACK чужого слота сохраняет блокировку вместе с квитанцией`,async()=>{
    const h=boot(op,{differentSlot:true}),confirm=h.start(),locked={...h.pending,...h.sent};
    a.deepEqual(await confirm(),{...accepted,slotStatus:'different-slot',ackIdDiffers:true});
    const trace=[['save',h.pending],[op,h.pending],['save',locked]];
    a.deepEqual(h.trace,trace);
    a.deepEqual(h.journal(),locked);
    a.deepEqual(h.writes,[op]);
    a.deepEqual(await confirm(),duplicate);
    await a.rejects(h.start()(),{code:'OccurrenceUncertain'});
    a.deepEqual(h.journal(),locked);
    a.deepEqual(h.trace,trace);
    a.deepEqual(h.writes,[op]);
    await a.rejects(h.restart()(),{code:'OccurrenceUncertain'});
    a.deepEqual(h.journal(),locked);
    a.deepEqual(h.trace,trace);
    a.deepEqual(h.writes,[op]);
  });
}
