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

async function setup({cancel=false}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  let current=box,entries=structuredClone(initial);
  const calls=[],saves=[],refreshes=[],hooks={},atPost=[];
  const op=cancel?'DeleteItem':'UpdateItem';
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
  const serverError=new Fault('ErrorStaleObject');
  const diskError=Object.assign(new Error('Сбой записи журнала'),{code:'DiskFull'});
  const journal=()=>structuredClone(entries);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?current:null,
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>'token',
    credentials:async()=>null,hash:value=>value,refresh:key=>refreshes.push(key),
    async readJournal(b){assert.equal(b,box);return journal();},
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push(structuredClone(next));
      await hooks.save?.(saves.length);
      entries=structuredClone(next);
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
  const {token}=cancel?await ctl.occCancelPreview(box.key,master.id,{date,audience}):
    await ctl.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  return {calls,saves,refreshes,hooks,atPost,op,initial,journal,diskError,
    alias:ctl.guard(box,master.id,1),confirm:()=>ctl.confirm(token),
    failBinding(){current={...box};},
  };
}

/* Мутации для отдельной копии вне tests/ (здесь исходники не меняются):
   1. В occSubmit убрать `if(bindingFailed)throw cleanupError` — сломается
      assert.equal(error.code,code) в тройном сценарии: Stale вместо PreviewExpired.
   2. В occWriteChecked подавить rollbackError без записи cause — сломается
      assert.equal(error.cause,cause) в тройном сценарии: undefined вместо DiskFull.
   3. В обработчике серверного отказа повторить тот же POST и затем продолжить
      обработку исходного отказа — сломается assert.deepEqual(h.calls,[...soapReads,h.op]):
      в журнале SOAP-вызовов появится второй UpdateItem или DeleteItem. */
async function assertRejection(h,code,cause){
  await assert.rejects(h.confirm(),error=>{
    assert.equal(error.code,code);
    assert.equal(error.cause,cause);
    return true;
  });
  assert.deepEqual(h.calls,[...soapReads,h.op],'ровно один POST, после отказа SOAP-вызовов нет');
  assert.deepEqual(h.refreshes,[]);
  assert.equal(h.saves[0][h.alias].state,'pending');
  assert.equal(h.saves[0][h.alias].orgOp,h.op==='DeleteItem'?'occCancel':'occChange');
  assert.deepEqual(h.atPost,[h.saves[0]]);
}

test('UpdateItem → PreviewExpired: успешный откат очистки восстанавливает ожидание',async()=>{
  const h=await setup();
  h.hooks.save=n=>{if(n===2)h.failBinding();};
  await assertRejection(h,'PreviewExpired',undefined);
  // Исходное состояние для отката очистки — журнал перед POST, уже с pending.
  assert.deepEqual(h.saves,[h.atPost[0],h.initial,h.atPost[0]]);
  assert.deepEqual(h.journal(),h.atPost[0]);
});

test('UpdateItem: при действующей привязке сбой снятия ожидания не подменяет Stale',async()=>{
  const h=await setup();
  // Без отказа проверки привязки нет отдельного отката очистки: падает само снятие pending.
  h.hooks.save=n=>{if(n===2)throw h.diskError;};
  await assertRejection(h,'Stale',h.diskError);
  assert.deepEqual(h.saves,[h.atPost[0],h.initial]);
  assert.deepEqual(h.journal(),h.atPost[0]);
});

for(const cancel of [false,true]){
  test(`${cancel?'occCancel/DeleteItem':'UpdateItem'} → PreviewExpired → сбой отката: очистка остаётся в журнале`,async()=>{
    const h=await setup({cancel});
    h.hooks.save=n=>{
      if(n===2)h.failBinding();
      if(n===3){
        assert.deepEqual(h.journal(),h.initial,'очистка уже зафиксирована до попытки отката');
        throw h.diskError;
      }
    };
    await assertRejection(h,'PreviewExpired',h.diskError);
    assert.deepEqual(h.saves,[h.atPost[0],h.initial,h.atPost[0]]);
    assert.deepEqual(h.journal(),h.initial);
  });
}
