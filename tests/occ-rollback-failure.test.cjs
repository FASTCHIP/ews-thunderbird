'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};

function setup({loseResponse=false}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  let current=box,ownerMatches=true,token=0,bytes='{}',now=Date.parse(old.start);
  const calls=[],saves=[],hooks={};
  const ctx=createContext({Date:class extends Date{static now(){return now;}},MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(_id,_ck,_index,values)=>values,occurrenceAck:()=>({id:occ.id}),
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const name of ['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const readJournalBytes=()=>Buffer.from(bytes,'utf8');
  const host={
    binding:key=>key===box.key?current:null,
    offline:()=>false,ownerStillMatches:()=>ownerMatches,parser:()=>null,uuid:()=>String(++token),
    credentials:async()=>null,hash:value=>value,refresh:()=>{},
    async readJournal(b){assert.equal(b,box);return JSON.parse(readJournalBytes());},
    async saveJournal(b,entries){
      assert.equal(b,box);
      const attempted=JSON.stringify(entries);
      saves.push(attempted);
      hooks.beforeSave?.();
      bytes=attempted;
      hooks.afterSave?.();
    },
    async call(b,_auth,op,body){
      assert.equal(b,box);
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        assert.ok(body.id===master.id||body.id===occ.id);
        return {...(body.id===master.id?master:occ)};
      }
      if(op==='UpdateItem'){
        if(loseResponse){loseResponse=false;throw Object.assign(new Error('Тайм-аут'),{code:'ErrorTimeoutExpired'});}
        Object.assign(occ,body);
        return {};
      }
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  };
  const ctl=new ctx.OccurrenceController(host);
  ctl.slot=()=>({index:1,start:old.start});
  return {ctl,calls,saves,hooks,readJournalBytes,readJournal:()=>host.readJournal(box),
    alias:ctl.guard(box,master.id,1),sig:ctl.sig(box,master.id,master.ck,1,change,audience),
    seedLegacyPending(){
      bytes=JSON.stringify({[ctl.guard(box,master.id,1)]:{state:'pending',at:now,orgOp:'occChange',
        item:master.id,ck:master.ck,folder:master.folder,occId:occ.id,occCk:occ.ck,
        recurrenceId:occ.recurrenceId,index:1,date,title:'Серия',old,expected:change,
        sig:ctl.sig(box,master.id,master.ck,1,change,audience),audience}});},
    preview:()=>ctl.occPreview(box.key,master.id,{date,change,audience}),
    writes:()=>calls.filter(op=>op!=='GetFolder'&&op!=='GetItem'),
    advance(){now++;},
    invalidate(code){
      if(code==='PreviewExpired')current={...box};
      else if(code==='Unavailable')current=null;
      else if(code==='ServerBusy')box.backoff=now+1000;
      else if(code==='IdentityChanged')ownerMatches=false;
      else assert.fail('Неизвестный код отказа: '+code);
    },
  };
}

/* Откат к прежней записи проверяется на записи из версии без признака сеанса: только такие
   записи и запись, оставшаяся от потерянного ответа, попадают в этот путь. Повтор после
   потерянного ответа в текущем сеансе блокируется до явного occRecover —
   tests/occ-recover-second-write.test.cjs. */
async function leavePending(h){
  h.seedLegacyPending();
  assert.equal((await h.readJournal())[h.alias].state,'pending');
  assert.deepEqual(h.writes(),[]);
  h.advance();
}

async function rejectAtSave(h,{code='PreviewExpired',rollbackError}={}){
  const {token}=await h.preview(),before=h.saves.length;
  let callsAtInvalidation;
  h.hooks.afterSave=()=>{
    h.hooks.afterSave=null;
    callsAtInvalidation=h.calls.length;
    h.invalidate(code);
    if(rollbackError)h.hooks.beforeSave=()=>{throw rollbackError;};
  };
  await assert.rejects(h.ctl.confirm(token),error=>{
    assert.equal(error.code,code);
    if(rollbackError)assert.equal(error.cause,rollbackError);
    return true;
  });
  assert.equal(h.calls.length,callsAtInvalidation,'после отказа нет новых SOAP-вызовов');
  const attempted=h.saves.slice(before);
  assert.equal(attempted.length,2,'одна запись pending и одна попытка отката');
  assert.equal(JSON.parse(attempted[0])[h.alias].state,'pending');
  return attempted;
}

for(const code of ['PreviewExpired','Unavailable','ServerBusy','IdentityChanged']){
  test(`ошибка отката прежнего pending не подменяет ${code}`,async()=>{
    const h=setup();
    await leavePending(h);
    const saved=h.readJournalBytes();
    const [updated,rollback]=await rejectAtSave(h,{code,rollbackError:new Error('Сбой saveJournal')});
    assert.deepEqual(Buffer.from(rollback),saved);
    assert.notEqual(updated,rollback);
    assert.deepEqual(h.writes(),[]);
  });
}

test('ошибка удаления нового pending не подменяет PreviewExpired',async()=>{
  const h=setup();
  assert.deepEqual(await h.readJournal(),{});
  const [,rollback]=await rejectAtSave(h,{rollbackError:new Error('Сбой saveJournal')});
  assert.deepEqual(JSON.parse(rollback),{});
  assert.deepEqual(h.writes(),[]);
});

test('успешный откат побайтово восстанавливает прежний pending',async()=>{
  const h=setup();
  await leavePending(h);
  const saved=h.readJournalBytes();
  const [updated]=await rejectAtSave(h);
  assert.notDeepEqual(Buffer.from(updated),saved);
  assert.deepEqual(h.readJournalBytes(),saved);
  assert.deepEqual(h.writes(),[]);
});

test('неизменная привязка подтверждает повторную команду по записи без признака сеанса',async()=>{
  const h=setup();
  await leavePending(h);
  const {token}=await h.preview();
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.writes(),['UpdateItem']);
  const journal=await h.readJournal();
  assert.deepEqual(Object.keys(journal),[h.sig]);
  assert.equal(journal[h.sig].state,'sent');
  assert.equal(journal[h.sig].verified,true);
});

test('подмена при первом подтверждении оставляет журнал пустым',async()=>{
  const h=setup();
  await rejectAtSave(h);
  assert.deepEqual(await h.readJournal(),{});
  assert.deepEqual(h.writes(),[]);
});
