'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const soapReads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const serverDetails=`<soap:Fault>${email} https://ews.example.invalid/EWS</soap:Fault>`;
const passthrough=(_parser,response)=>response;
class ExtensionError extends Error{}

async function setup(op,{serverCode='ErrorStaleObject',failCleanup=false,expireOnClear=false,
  full=false,saveCode,readCode}={}){
  const cancel=op==='DeleteItem';
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  if(full)for(let i=1;i<4096;i++)initial['receipt-'+i]={...initial.unrelated};
  let binding=box,entries=structuredClone(initial),confirming=false;
  const journal=()=>structuredClone(entries);
  const calls=[],posts=[],saves=[],refreshes=[],logs=[];
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:passthrough,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:passthrough,occurrenceRead:passthrough,
    occurrenceChange:()=>null,cancelOccurrence:()=>null,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true,remove:true}),
  },ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
  Services:{appinfo:{version:'158.0'},vc:{compare:()=>-1},console:{logStringMessage:s=>logs.push(s)}}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const Fault=runInContext('Ews.Fault',ctx);
  const serverError=Object.assign(new Fault(serverCode),{message:serverDetails});
  const diskError=Object.assign(new Error('Сбой очистки журнала'),{code:'DiskFull'});
  const saveError=saveCode&&new Fault(saveCode),readError=readCode&&new Fault(readCode);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>'token',hash:value=>value,
    refresh:key=>refreshes.push({key,journal:journal()}),
    async readJournal(b){assert.equal(b,box);return journal();},
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push({before:journal(),next:structuredClone(next)});
      if(saveError)throw saveError;
      if(failCleanup&&saves.length===2)throw diskError;
      entries=structuredClone(next);
      if(expireOnClear&&saves.length===2)binding={...box};
    },
    async call(b,_auth,method,body){
      assert.equal(b,box);
      calls.push(method);
      if(method==='GetFolder')return master.folder;
      if(method==='UpdateItem'||method==='DeleteItem'){
        assert.equal(method,op);
        posts.push({method,journal:journal()});
        throw serverError;
      }
      assert.equal(method,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      if(confirming&&readError&&body.id===occ.id)throw readError;
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const hostAPI=new ctx.ewsReader();
  hostAPI.ensure=async()=>{};
  hostAPI.meet=ctl;
  const api=hostAPI.getAPI({}).ewsReader;
  const {token}=cancel?await api.occCancelPreview(box.key,master.id,{date,audience}):
    await api.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  confirming=true;
  return {calls,posts,saves,refreshes,logs,journal,initial,serverError,diskError,saveError,readError,
    key:box.key,alias:ctl.guard(box,master.id,1),statusText:ctx.statusText,
    confirm:()=>ctl.confirm(token),publicConfirm:()=>api.meetConfirm(token)};
}

async function rejected(action,check){
  await assert.rejects(action,err=>{check(err);return true;});
}

function pendingSnapshot(h,op){
  assert.deepEqual(h.calls,[...soapReads,op],'ровно один POST, без SOAP после отказа');
  const pending=h.saves[0]?.next,record=pending?.[h.alias];
  assert.equal(record?.state,'pending');
  assert.equal(record.orgOp,op==='DeleteItem'?'occCancel':'occChange');
  assert.equal(typeof record.sig,'string');
  assert.deepEqual(pending,{...h.initial,[h.alias]:record});
  assert.deepEqual(h.posts,[{method:op,journal:pending}],'POST видит уже сохранённую блокировку');
  return pending;
}

/* Мутации и проверки, которые они ломают (исходники не меняются):
   - Пробросить ErrorStaleObject вместо Stale или затереть cause очистки — код и точный объект причины.
   - Вернуть сырую SOAP-ошибку, убрать код из текста или добавить спецтекст в API — тип и точный текст.
   - Вернуть Stale вместо PreviewExpired, прикрепить cause или пропустить откат — код, cause и снимки.
   - Не очищать распознанный отказ, очищать неизвестный или повторять POST — журнал, refresh и SOAP-трасса.
   - Свести диагностику к общему сообщению/коду или отправить POST после локального сбоя — статусы и счётчики. */
for(const op of ['UpdateItem','DeleteItem']){
  test(`${op}: ErrorStaleObject → Stale, cause при сбое очистки`,async()=>{
    // Текущий контракт, не идеал: исходный код заменяется на Stale и не попадает даже в cause.
    // При сбое очистки cause существует, но содержит только ошибку журнала.
    const h=await setup(op,{failCleanup:true});
    await rejected(h.confirm,err=>{
      assert.equal(err.code,'Stale');
      assert.ok(Object.hasOwn(err,'cause'));
      assert.equal(err.cause,h.diskError);
      assert.equal(err.cause.code,'DiskFull');
    });
    const pending=pendingSnapshot(h,op);
    assert.deepEqual(h.saves,[{before:h.initial,next:pending},{before:pending,next:h.initial}]);
    assert.deepEqual(h.journal(),pending);
    assert.deepEqual(h.refreshes,[]);
  });

  test(`${op}: публичный API сообщает OccurrenceUncertain обычным ExtensionError`,async()=>{
    // Текущий контракт API, не идеал: код есть только в тексте, специального предупреждения
    // на этой границе нет. Экран meetings.js добавляет предупреждение отдельно.
    const h=await setup(op,{serverCode:'ErrorServerBusy'});
    await rejected(h.publicConfirm,err=>{
      assert.ok(err instanceof ExtensionError);
      assert.equal(err.message,'Не удалось выполнить операцию EWS: OccurrenceUncertain');
      assert.equal(err.code,undefined);
      assert.equal(err.cause,undefined);
      assert.doesNotMatch(err.message,/<|soap|https?:|@|example\.invalid/iu);
    });
    const pending=pendingSnapshot(h,op);
    assert.deepEqual(h.saves,[{before:h.initial,next:pending}]);
    assert.deepEqual(h.journal(),pending);
    assert.deepEqual(h.refreshes,[{key:h.key,journal:pending}]);
    assert.deepEqual(h.logs,[]);
  });

  test(`${op}: PreviewExpired после очистки и успешного отката не сохраняет cause`,async()=>{
    // Текущий контракт, не идеал: успешный откат восстанавливает pending, но теряет
    // диагностику исходного серверного отказа: cause отсутствует, его значение undefined.
    const h=await setup(op,{expireOnClear:true});
    await rejected(h.confirm,err=>{
      assert.equal(err.code,'PreviewExpired');
      assert.equal(err.cause,undefined);
      assert.equal('cause' in err,false);
    });
    const pending=pendingSnapshot(h,op);
    assert.deepEqual(h.saves,[{before:h.initial,next:pending},{before:pending,next:h.initial},
      {before:h.initial,next:pending}]);
    assert.deepEqual(h.journal(),pending);
    assert.deepEqual(h.refreshes,[]);
  });

  for(const [serverCode,code,status] of [
    ['ErrorStaleObject','Stale','Ошибка: Stale'],
    ['ErrorAccessDenied','ErrorAccessDenied','Ошибка: ErrorAccessDenied'],
    ['Authentication','Authentication','Нужен вход в EWS'],
    ['Unavailable','Unavailable','Ошибка: Unavailable'],
    ['ErrorItemNotFound',op==='DeleteItem'?'ErrorItemNotFound':'OccurrenceDeleted',
      op==='DeleteItem'?'Ошибка: ErrorItemNotFound':'Ошибка: OccurrenceDeleted'],
  ]){
    test(`${op}: ${serverCode} снимает блокировку и отображает «${status}»`,async()=>{
      const h=await setup(op,{serverCode});
      await rejected(h.confirm,err=>{
        assert.equal(err.code,code);
        if(serverCode===code)assert.equal(err,h.serverError);
        assert.equal('cause' in err,false);
        assert.equal(h.statusText(err),status);
      });
      const pending=pendingSnapshot(h,op);
      assert.deepEqual(h.saves,[{before:h.initial,next:pending},{before:pending,next:h.initial}]);
      assert.deepEqual(h.journal(),h.initial);
      assert.deepEqual(h.refreshes,[]);
    });
  }

  test(`${op}: неизвестный отказ оставляет pending и возвращает OccurrenceUncertain`,async()=>{
    const h=await setup(op,{serverCode:'ErrorSyntheticUnknown'});
    await rejected(h.confirm,err=>assert.equal(err.code,'OccurrenceUncertain'));
    const pending=pendingSnapshot(h,op);
    assert.deepEqual(h.saves,[{before:h.initial,next:pending}]);
    assert.deepEqual(h.journal(),pending);
    assert.deepEqual(h.refreshes,[{key:h.key,journal:pending}]);
  });

  for(const [code,options,status,reads,saveAttempts] of [
    ['JournalFull',{full:true},'Ошибка: JournalFull',soapReads,0],
    // В occurrence типизированный JournalWrite поступает от адаптера журнала, не от SOAP.
    ['JournalWrite',{saveCode:'JournalWrite'},'Ошибка: JournalWrite',soapReads,1],
    ['TooLarge',{readCode:'TooLarge'},'Ответ или снимок превышает лимит',soapReads.slice(0,4),0],
  ]){
    test(`${op}: ${code} до POST не маскируется под серверный отказ`,async()=>{
      const h=await setup(op,options);
      await rejected(h.confirm,err=>{
        assert.equal(err.code,code);
        if(h.saveError||h.readError)assert.equal(err,h.saveError||h.readError);
        assert.equal(h.statusText(err),status);
      });
      assert.deepEqual(h.calls,reads);
      assert.deepEqual(h.posts,[]);
      assert.equal(h.saves.length,saveAttempts);
      if(saveAttempts){
        const {before,next}=h.saves[0];
        assert.deepEqual(before,h.initial);
        assert.equal(next[h.alias]?.state,'pending');
        assert.deepEqual(next,{...h.initial,[h.alias]:next[h.alias]});
      }
      assert.deepEqual(h.journal(),h.initial);
      assert.deepEqual(h.refreshes,[]);
    });
  }
}
