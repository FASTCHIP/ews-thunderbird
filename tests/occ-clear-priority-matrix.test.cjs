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

async function setup(op,serverCode,{expire=false,failRollback=false}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  let binding=box,entries=structuredClone(initial);
  const journal=()=>structuredClone(entries);
  const calls=[],refreshes=[],saves=[],atPost=[],beforeRollback=[];
  const diskError=Object.assign(new Error('Сбой записи журнала'),{code:'DiskFull'});
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:()=>null,cancelOccurrence:()=>null,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true,remove:true}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const Fault=runInContext('Ews.Fault',ctx);
  const serverError=new Fault(serverCode);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>'token',hash:value=>value,
    refresh:key=>refreshes.push(key),
    async readJournal(b){assert.equal(b,box);return journal();},
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push(structuredClone(next));
      if(saves.length===3){
        beforeRollback.push(journal());
        if(failRollback)throw diskError;
      }
      entries=structuredClone(next);
      if(saves.length===2&&expire)binding={...box};
    },
    async call(b,_auth,method,body){
      assert.equal(b,box);
      calls.push(method);
      if(method==='GetFolder')return master.folder;
      if(method===op){atPost.push(journal());throw serverError;}
      assert.equal(method,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const {token}=op==='DeleteItem'?await ctl.occCancelPreview(box.key,master.id,{date,audience}):
    await ctl.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  refreshes.length=0;
  return {calls,refreshes,saves,atPost,beforeRollback,initial,journal,diskError,serverError,
    alias:ctl.guard(box,master.id,1),confirm:()=>ctl.confirm(token)};
}

/* Мутации для отдельной копии (исходники здесь не меняются):
   1. Убрать `if(bindingFailed)throw cleanupError` в occSubmit: при подмене
      привязки проверка code получит серверный код вместо PreviewExpired.
   2. Убрать присваивание cause в catch(rollbackError) в occWriteChecked:
      при неудачном откате проверка cause получит undefined вместо diskError. */
async function reject(h,op,orgOp,code,cause){
  let error;
  await assert.rejects(h.confirm(),e=>{error=e;return true;});
  assert.deepEqual(h.calls,[...soapReads,op],'одна SOAP-запись, без SOAP-вызовов после отказа');
  assert.deepEqual(h.atPost,[h.saves[0]],'pending сохранён до отправки');
  assert.equal(h.atPost[0][h.alias]?.state,'pending');
  assert.equal(h.atPost[0][h.alias].orgOp,orgOp);
  assert.equal(error.code,code);
  assert.equal(error.cause,cause);
  return error;
}

function assertNoRefresh(h){assert.deepEqual(h.refreshes,[],'после отказа нет refresh');}

const operations=[['UpdateItem','occChange'],['DeleteItem','occCancel']];
const recognized=[['IdentityChanged','IdentityChanged'],['Unavailable','Unavailable'],
  ['ErrorStaleObject','Stale']];
for(const [op,orgOp] of operations){
  for(const [serverCode,code] of recognized){
    test(`${op}: ${serverCode} → успешная очистка`,async()=>{
      const h=await setup(op,serverCode);
      const error=await reject(h,op,orgOp,code);
      if(code===serverCode)assert.equal(error,h.serverError);
      assert.deepEqual(h.saves,[h.atPost[0],h.initial]);
      assert.deepEqual(h.beforeRollback,[]);
      assert.deepEqual(h.journal(),h.initial);
      assertNoRefresh(h);
    });
    for(const failRollback of [false,true]){
      test(`${op}: ${serverCode} → PreviewExpired → ${failRollback?'сбой':'успех'} отката`,async()=>{
        const h=await setup(op,serverCode,{expire:true,failRollback});
        await reject(h,op,orgOp,'PreviewExpired',failRollback?h.diskError:undefined);
        assert.deepEqual(h.saves,[h.atPost[0],h.initial,h.atPost[0]]);
        assert.deepEqual(h.beforeRollback,[h.initial],'очистка зафиксирована до отката');
        assert.deepEqual(h.journal(),failRollback?h.initial:h.atPost[0]);
        assertNoRefresh(h);
      });
    }
  }
  test(`${op}: неизвестный серверный код → OccurrenceUncertain, ожидание сохраняется, один refresh`,async()=>{
    const h=await setup(op,'ErrorSyntheticUnknown');
    await reject(h,op,orgOp,'OccurrenceUncertain');
    assert.deepEqual(h.saves,h.atPost,'неопознанный отказ не запускает очистку журнала');
    assert.deepEqual(h.journal(),h.atPost[0],'pending остаётся до явного восстановления');
    // Неопознанный исход обновляет статус чтением: refresh — не запись и не повтор POST.
    assert.deepEqual(h.refreshes,['box']);
  });
  // ErrorServerBusy намеренно не входит в список распознанных отказов xpi/occurrence-controller.js:181-191:
  // при сетевом сбое сервер мог применить запись, поэтому операция остаётся неразрешённой до occRecover.
  test(`${op}: ErrorServerBusy → OccurrenceUncertain без очистки, один refresh`,async()=>{
    const h=await setup(op,'ErrorServerBusy');
    await reject(h,op,orgOp,'OccurrenceUncertain');
    assert.deepEqual(h.saves,h.atPost,'очистки журнала нет');
    assert.deepEqual(h.journal(),h.atPost[0]);
    assert.deepEqual(h.refreshes,['box'],'обновление статуса чтением, без повторной записи');
    assert.deepEqual(h.beforeRollback,[]);
  });
}
