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
const cases=[
  ['ErrorStaleObject','Stale'],
  ['ErrorChangeKeyRequired','Stale'],
  ['ErrorInvalidChangeKey','Stale'],
  ['ErrorItemNotFound','OccurrenceDeleted'],
  ['ErrorAccessDenied','ErrorAccessDenied'],
  ['Authentication','Authentication'],
  ['Unavailable','Unavailable'],
];

async function checkCleanup(serverCode,expected,cleanupError){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const calls=[],saves=[];
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  let entries=structuredClone(initial);
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:()=>null,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const Fault=runInContext('Ews.Fault',ctx);
  const rejection=new Fault(serverCode);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>'token',hash:value=>value,refresh:()=>{},
    async readJournal(){return structuredClone(entries);},
    async saveJournal(_box,next){
      saves.push(structuredClone(next));
      if(Object.hasOwn(entries,alias)&&!Object.hasOwn(next,alias)&&cleanupError)throw cleanupError;
      entries=structuredClone(next);
    },
    async call(_box,_auth,op,body){
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='UpdateItem')throw rejection;
      assert.equal(op,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const alias=ctl.guard(box,master.id,1);
  const {token}=await ctl.occPreview(box.key,master.id,{date,change,audience});
  calls.length=0;
  await assert.rejects(ctl.confirm(token),error=>{
    assert.equal(error.code,expected);
    if(expected===serverCode)assert.equal(error,rejection);
    if(cleanupError)assert.equal(error.cause,cleanupError);
    else assert.equal('cause' in error,false);
    return true;
  });
  assert.deepEqual(calls.filter(op=>op!=='GetFolder'&&op!=='GetItem'),['UpdateItem'],'ровно одна команда записи SOAP');
  assert.deepEqual(calls,['GetFolder','GetFolder','GetItem','GetItem','GetItem','UpdateItem'],'нет SOAP-вызовов после отказа');
  assert.equal(saves.length,2,'запись ожидания и одна попытка очистки');
  assert.equal(saves[0][alias].state,'pending');
  assert.deepEqual(saves[1],initial);
  assert.deepEqual(entries,cleanupError?saves[0]:initial);
}

for(const [serverCode,expected] of cases){
  test(`${serverCode}: сбой очистки сохраняет ${expected} и доступен в cause`,async()=>{
    await checkCleanup(serverCode,expected,Object.assign(new Error('Сбой записи журнала'),{code:'DiskFull'}));
  });
}

test('успешная очистка сохраняет прежние коды без cause',async()=>{
  for(const [serverCode,expected] of cases)await checkCleanup(serverCode,expected);
});
