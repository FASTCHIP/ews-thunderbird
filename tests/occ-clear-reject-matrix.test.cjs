'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const soapReads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const passthrough=(_parser,response)=>response;

async function setup(op,serverCode,...failSaves){
  const cancel=op==='DeleteItem';
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  let binding=box,entries=structuredClone(initial),applied=false,expireOnSave;
  const journal=()=>structuredClone(entries);
  const calls=[],posts=[],refreshes=[],saves=[];
  const diskError=Object.assign(new Error('Сбой записи журнала'),{code:'DiskFull'});
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:passthrough,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:passthrough,occurrenceRead:passthrough,
    occurrenceChange:()=>null,cancelOccurrence:()=>null,
    occurrenceAck:passthrough,cancelOccurrenceAck:passthrough,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true,remove:true}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const Fault=runInContext('Ews.Fault',ctx);
  const serverError=serverCode===undefined?undefined:new Fault(serverCode);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>'token',hash:value=>value,
    // Host выполняет refresh чтением; это не SOAP-команда записи контроллера.
    refresh:key=>refreshes.push({key,journal:journal()}),
    async readJournal(b){assert.equal(b,box);return journal();},
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push({before:journal(),next:structuredClone(next)});
      if(failSaves.includes(saves.length))throw diskError;
      entries=structuredClone(next);
      if(saves.length===expireOnSave)binding={...box};
    },
    async call(b,_auth,method,body){
      assert.equal(b,box);
      calls.push(method);
      if(method==='GetFolder')return master.folder;
      if(method==='UpdateItem'||method==='DeleteItem'){
        posts.push({method,journal:journal()});
        assert.equal(method,op);
        if(serverError)throw serverError;
        applied=true;
        return {id:occ.id,slotStatus:'verified'};
      }
      assert.equal(method,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      if(body.id===master.id)return {...master};
      return {...occ,...(applied?(cancel?{cancelled:true}:change):{})};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const {token}=cancel?await ctl.occCancelPreview(box.key,master.id,{date,audience}):
    await ctl.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  return {calls,posts,refreshes,saves,initial,journal,diskError,serverError,key:box.key,
    alias:ctl.guard(box,master.id,1),confirm:()=>ctl.confirm(token),
    recover:()=>ctl.occRecover(box.key,master.id,1,date),
    expireAfterSave(n){expireOnSave=n;},
  };
}

/* Мутации (исходники здесь не меняются):
   - Добавить ErrorServerBusy к распознанным или пропускать очистку для распознанного кода:
     сломаются проверки главного кода, журнала и refresh соответствующей строки.
   - Убрать или удвоить refresh для неизвестного исхода: не совпадёт список обновлений.
   - Повторить POST: не совпадут SOAP-трасса и список отправок.
   - Подменить OccurrenceUncertain на DiskFull или потерять cause: упадут отдельные проверки кода и причины.
   - Убрать приоритет отказа привязки в occSubmit: Stale вытеснит PreviewExpired.
   - Пропустить проверку после записи, откатить не тот снимок или скрыть ошибку отката:
     не совпадут код, cause, история сохранений или итоговый журнал. */
async function reject(action,code,cause,sameError){
  await assert.rejects(action(),error=>{
    assert.equal(error.code,code,'главный код');
    assert.equal(error.cause,cause,'причина');
    if(cause)assert.equal(error.cause.code,'DiskFull');
    if(sameError)assert.equal(error,sameError,'исходный серверный отказ');
    return true;
  });
}

function assertSinglePost(h,op,orgOp,afterPost=[]){
  assert.deepEqual(h.calls,[...soapReads,op,...afterPost]);
  const pending=h.saves[0].next;
  const record=pending[h.alias];
  assert.equal(record?.state,'pending');
  assert.equal(record.orgOp,orgOp);
  assert.deepEqual(pending,{...h.initial,[h.alias]:record});
  assert.deepEqual(h.posts,[{method:op,journal:pending}],'один POST после фиксации pending');
  return pending;
}

function withReceipt(h,pending,attempt,verified){
  const sig=pending[h.alias].sig;
  assert.equal(typeof sig,'string');
  const at=attempt[sig]?.at;
  assert.ok(Number.isFinite(at),'время квитанции');
  return {...h.initial,[sig]:{state:'sent',at,verified}};
}

const matrix=[
  {server:'IdentityChanged',code:'IdentityChanged',outcome:'clear'},
  {server:'Unavailable',code:'Unavailable',outcome:'clear'},
  {server:'ErrorStaleObject',code:'Stale',outcome:'clear'},
  {server:'ErrorServerBusy',code:'OccurrenceUncertain',outcome:'refresh'},
  {server:'ErrorSyntheticUnknown',code:'OccurrenceUncertain',outcome:'refresh'},
  {code:'OccurrenceUncertain',outcome:'ack',failSave:2},
  {server:'ErrorStaleObject',code:'PreviewExpired',outcome:'rollback'},
  {server:'ErrorStaleObject',code:'PreviewExpired',outcome:'rollback',failSave:3},
];

for(const [op,orgOp] of [['UpdateItem','occChange'],['DeleteItem','occCancel']]){
  for(const {server,code,outcome,failSave} of matrix){
    test(`${op}: ${server??'ACK'} → ${code} (${outcome}${failSave?', DiskFull':''})`,async()=>{
      const h=await setup(op,server,failSave);
      if(outcome==='rollback')h.expireAfterSave(2);
      await reject(h.confirm,code,failSave?h.diskError:undefined,server===code?h.serverError:undefined);
      const pending=assertSinglePost(h,op,orgOp);
      const writes=[{before:h.initial,next:pending}];
      let final=pending;
      if(outcome==='ack'){
        writes.push({before:pending,next:withReceipt(h,pending,h.saves[1].next,false)});
      }else if(outcome!=='refresh'){
        // Снятие pending оставляет ровно одну прежнюю квитанцию; отказ не создаёт новую.
        writes.push({before:pending,next:h.initial});
        final=h.initial;
        if(outcome==='rollback'){
          writes.push({before:h.initial,next:pending});
          if(!failSave)final=pending;
        }
      }
      assert.deepEqual(h.saves,writes);
      assert.deepEqual(h.journal(),final);
      assert.deepEqual(h.refreshes,outcome==='refresh'?[{key:h.key,journal:pending}]:[]);
    });
  }

  for(const failRollback of [false,true]){
    test(`${op}: occFinish → PreviewExpired (${failRollback?'сбой':'успех'} отката)`,async()=>{
      // ACK получен, но не сохранён. Затем явное восстановление читает применённую операцию.
      const h=await setup(op,undefined,2,...(failRollback?[4]:[]));
      await reject(h.confirm,'OccurrenceUncertain',h.diskError);
      const pending=assertSinglePost(h,op,orgOp);
      assert.deepEqual(h.journal(),pending);
      assert.deepEqual(h.refreshes,[]);
      h.expireAfterSave(3);
      await reject(h.recover,'PreviewExpired',failRollback?h.diskError:undefined);
      assertSinglePost(h,op,orgOp,soapReads);
      const receipt=withReceipt(h,pending,h.saves[2].next,true);
      assert.deepEqual(h.saves,[
        {before:h.initial,next:pending},
        {before:pending,next:withReceipt(h,pending,h.saves[1].next,false)},
        {before:pending,next:receipt},
        {before:receipt,next:pending},
      ]);
      assert.deepEqual(h.journal(),failRollback?receipt:pending);
      assert.deepEqual(h.refreshes,[]);
    });
  }
}
