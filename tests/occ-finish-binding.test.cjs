'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const reads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const duplicate='{"accepted":true,"duplicate":true,"verified":true}';

async function setup(){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}},replacement={...box};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  let current=box,journal={};
  const calls=[],saves=[],refreshes=[],hooks={};
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const name of ['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?current:null,
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>'token',
    credentials:async()=>null,hash:value=>value,refresh:key=>refreshes.push(key),
    async readJournal(){return structuredClone(journal);},
    async saveJournal(b,entries){
      assert.equal(b,box);
      saves.push(structuredClone(entries));
      await hooks.duringSave?.();
      journal=structuredClone(entries);
    },
    async call(b,_auth,op,body){
      assert.equal(b,box);
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      assert.equal(op,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      if(calls.length===reads.length)hooks.afterRead?.();
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const {token}=await ctl.occPreview(box.key,master.id,{date,change,audience});
  assert.equal(ctl.previews.get(token).binding,box);
  calls.length=0;
  Object.assign(occ,change);
  const sig=ctl.sig(box,master.id,master.ck,1,change,audience);
  return {ctl,token,calls,saves,refreshes,hooks,sig,key:box.key,journal:()=>journal,
    replace(){current=replacement;},confirm:()=>ctl.confirm(token)};
}

function assertReceipt(h){
  const journal=h.journal();
  assert.deepEqual(h.saves,[journal]);
  assert.deepEqual(Object.keys(journal),[h.sig]);
  const {at}=journal[h.sig];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(journal[h.sig],{state:'sent',at,verified:true});
}

test('подмена во время записи квитанции: PreviewExpired без новых SOAP, журнал откачен',async()=>{
  const h=await setup();
  h.hooks.duringSave=async()=>{
    assert.deepEqual(h.calls,reads);
    await Promise.resolve();
    h.replace();
  };
  await assert.rejects(h.confirm(),{code:'PreviewExpired'});
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.refreshes,[]);
  // Отказ до подтверждения: квитанция откатывается к прежнему журналу (здесь он пуст).
  assert.deepEqual(h.journal(),{});
  const {at}=h.saves[0][h.sig];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(h.saves,[{[h.sig]:{state:'sent',at,verified:true}},{}]);
});

test('неизменная привязка: прежний duplicate/verified и одна квитанция',async()=>{
  const h=await setup();
  assert.equal(JSON.stringify(await h.confirm()),duplicate);
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.refreshes,[h.key]);
  assertReceipt(h);
});

test('подмена после контрольного чтения на входе в ветку дубликата: PreviewExpired без записи',async()=>{
  const h=await setup();
  h.hooks.afterRead=h.replace;
  await assert.rejects(h.confirm(),{code:'PreviewExpired'});
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.journal(),{});
});

test('старый токен без binding сохраняет прежний результат при подмене во время записи',async()=>{
  const h=await setup();
  delete h.ctl.previews.get(h.token).binding;
  h.hooks.duringSave=h.replace;
  assert.equal(JSON.stringify(await h.confirm()),duplicate);
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.refreshes,[h.key]);
  assertReceipt(h);
});
