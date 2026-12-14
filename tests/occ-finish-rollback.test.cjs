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
const duplicate={accepted:true,duplicate:true,verified:true};

async function setup({applied=true,mutate,postError,hasReceipt=!postError}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  let current=box,ownerMatches=true,entries,reads=0;
  const calls=[],saves=[],refreshes=[],hooks={};
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:()=>null,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const [source,options] of sources){
    runInContext(mutate&&options.filename==='xpi/occurrence-controller.js'?mutate(source):source,ctx,options);
  }
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?current:null,
    offline:()=>false,ownerStillMatches:()=>ownerMatches,parser:()=>null,uuid:()=>'token',
    credentials:async()=>null,hash:value=>value,refresh:key=>refreshes.push(key),
    async readJournal(b){
      assert.equal(b,box);
      await hooks.read?.(++reads);
      return structuredClone(entries);
    },
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push(structuredClone(next));
      await hooks.save?.(saves.length);
      entries=structuredClone(next);
    },
    async call(b,_auth,op,body){
      assert.equal(b,box);
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='UpdateItem'&&postError)throw Object.assign(new Error(postError),{code:postError});
      assert.equal(op,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      if(calls.length===soapReads.length)hooks.afterRead?.();
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const {token}=await ctl.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  if(applied)Object.assign(occ,change);
  const sig=ctl.sig(box,master.id,master.ck,1,change,audience),alias=ctl.guard(box,master.id,1),at=Date.now();
  const previous={
    [alias]:{state:'pending',at,orgOp:'occChange',item:master.id,ck:master.ck,folder:master.folder,
      occId:occ.id,occCk:occ.ck,recurrenceId:occ.recurrenceId,index:1,date,old,expected:change,sig,audience},
    ...(hasReceipt?{[sig]:{state:'sent',at,verified:false}}:{}),
    unrelated:{state:'sent',at,verified:true},
  };
  entries=structuredClone(previous);
  return {ctl,token,calls,saves,refreshes,hooks,sig,alias,previous,key:box.key,
    reads:()=>reads,journal:()=>structuredClone(entries),confirm:()=>ctl.confirm(token),
    recover:()=>ctl.occRecover(box.key,master.id,1,date),
    failBinding(code){
      if(code==='PreviewExpired')current={...box};
      else if(code==='Unavailable')current=null;
      else if(code==='IdentityChanged')ownerMatches=false;
      else if(code==='ServerBusy')box.backoff=Date.now()+60000;
      else assert.fail(code);
    },
  };
}

function assertReceipt(h,entries){
  assert.equal(Object.hasOwn(entries,h.alias),false);
  const {at}=entries[h.sig];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(entries,{[h.sig]:{state:'sent',at,verified:true},unrelated:h.previous.unrelated});
}

for(const code of ['PreviewExpired','Unavailable','IdentityChanged','ServerBusy']){
  test(`occFinish: ${code} во время сохранения восстанавливает alias и прежнюю квитанцию`,async()=>{
    const h=await setup();
    h.hooks.save=async n=>{if(n===1){await Promise.resolve();h.failBinding(code);}};
    await assert.rejects(h.confirm(),{code});
    assert.equal(h.saves.length,2);
    assertReceipt(h,h.saves[0]);
    assert.deepEqual(h.saves[1],h.previous);
    assert.deepEqual(h.journal(),h.previous);
    assert.deepEqual(h.calls,soapReads);
    assert.deepEqual(h.refreshes,[]);
  });
}

test('occFinish: ошибка отката доступна в cause и не вызывает новую отправку',async()=>{
  const h=await setup(),diskError=Object.assign(new Error('Ошибка записи'),{code:'DiskFull'});
  h.hooks.save=n=>{if(n===1)h.failBinding('PreviewExpired');else throw diskError;};
  await assert.rejects(h.confirm(),e=>e.code==='PreviewExpired'&&e.cause===diskError);
  assert.equal(h.saves.length,2);
  assert.deepEqual(h.saves[1],h.previous);
  assertReceipt(h,h.journal());
  assert.deepEqual(h.calls,soapReads);
  assert.deepEqual(h.refreshes,[]);
});

async function assertRejectedBeforeFinish(mutate){
  const h=await setup({mutate});
  const finish=h.ctl.occFinish;
  let entered=false;
  h.ctl.occFinish=function (...args){entered=true;return finish.apply(this,args);};
  h.hooks.afterRead=()=>h.failBinding('PreviewExpired');
  await assert.rejects(h.confirm(),{code:'PreviewExpired'});
  assert.deepEqual(h.calls,soapReads);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.journal(),h.previous);
  assert.equal(entered,false,'отказ должен произойти до входа в occFinish');
}

async function assertRejectedDuringJournalRead(mutate){
  const h=await setup({mutate});
  h.hooks.read=async n=>{if(n===3){await Promise.resolve();h.failBinding('PreviewExpired');}};
  await assert.rejects(h.confirm(),{code:'PreviewExpired'});
  assert.equal(h.reads(),3);
  assert.deepEqual(h.calls,soapReads);
  assert.equal(h.saves.length,0,'отказ должен произойти до записи квитанции');
  assert.deepEqual(h.journal(),h.previous);
}

function removeCheck(fragment){
  return source=>{
    assert.equal(source.split(fragment).length,2,'проверка для мутации должна встречаться ровно один раз');
    return source.replace(fragment,fragment.replace('check?.();','').replace('check();',''));
  };
}

test('подмена после occState отсекается до входа в occFinish; без проверки сценарий падает',async()=>{
  await assertRejectedBeforeFinish();
  await assert.rejects(assertRejectedBeforeFinish(removeCheck('const before=await this.occState(ctx,p);check?.();')),
    {code:'ERR_ASSERTION',message:/до входа в occFinish/});
});

test('подмена при readJournal отсекается до saveJournal; без проверки сценарий падает',async()=>{
  await assertRejectedDuringJournalRead();
  await assert.rejects(assertRejectedDuringJournalRead(removeCheck('const previous=await this.h.readJournal(b);check();')),
    {code:'ERR_ASSERTION',message:/до записи квитанции/});
});

for(const legacy of [false,true]){
  test(`${legacy?'старый токен без binding':'неизменная привязка'}: duplicate и одна квитанция без alias`,async()=>{
    const h=await setup();
    if(legacy){
      delete h.ctl.previews.get(h.token).binding;
      h.hooks.save=()=>h.failBinding('PreviewExpired');
    }
    assert.deepEqual({...await h.confirm()},duplicate);
    assert.deepEqual(h.calls,soapReads);
    assert.deepEqual(h.refreshes,[h.key]);
    assertReceipt(h,h.journal());
    assert.deepEqual(h.saves,[h.journal()]);
  });
}

for(const applied of [true,false]){
  test(`occRecover: подмена при ${applied?'occFinish удаляет новую квитанцию':'occClear возвращает прежнюю квитанцию'}`,async()=>{
    const h=await setup({applied,hasReceipt:!applied});
    h.hooks.save=n=>{if(n===1)h.failBinding('PreviewExpired');};
    await assert.rejects(h.recover(),{code:'PreviewExpired'});
    assert.equal(h.saves.length,2);
    if(applied)assertReceipt(h,h.saves[0]);
    else assert.deepEqual(h.saves[0],{unrelated:h.previous.unrelated});
    assert.deepEqual(h.saves[1],h.previous);
    assert.deepEqual(h.journal(),h.previous);
    assert.deepEqual(h.calls,soapReads);
    assert.deepEqual(h.refreshes,[]);
  });
}

test('отказ UpdateItem: подмена при occClear восстанавливает ожидание без повторного POST',async()=>{
  const h=await setup({applied:false,postError:'ErrorStaleObject'});

  h.hooks.save=n=>{if(n===2)h.failBinding('PreviewExpired');};
  await assert.rejects(h.confirm(),{code:'PreviewExpired'});
  assert.equal(h.saves.length,3);
  assert.deepEqual(h.saves[1],{unrelated:h.previous.unrelated});
  assert.deepEqual(h.saves[2],h.saves[0]);
  assert.deepEqual(h.journal(),h.saves[0]);
  assert.deepEqual(h.calls,[...soapReads,'UpdateItem']);
  assert.deepEqual(h.refreshes,[]);
});
