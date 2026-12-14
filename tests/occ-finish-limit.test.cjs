'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const reads=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});

async function setup(count,{hasAlias=false,hasReceipt=false,expired=false,legacy=false}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  let journal='{}';
  const calls=[],saves=[],refreshes=[];
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?box:null,
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>'token',
    credentials:async()=>null,hash:value=>value,refresh:key=>refreshes.push(key),
    async readJournal(){return JSON.parse(journal);},
    async saveJournal(b,entries){
      assert.equal(b,box);
      journal=JSON.stringify(entries);
      saves.push(journal);
    },
    async call(b,_auth,op,body){
      assert.equal(b,box);
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      assert.equal(op,'GetItem');
      assert.ok(body.id===master.id||body.id===occ.id);
      return {...(body.id===master.id?master:occ)};
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const {token}=await ctl.occPreview(box.key,master.id,{date,change,audience});
  if(legacy)delete ctl.previews.get(token).binding;
  calls.length=0;
  Object.assign(occ,change);
  const sig=ctl.sig(box,master.id,master.ck,1,change,audience),alias=ctl.guard(box,master.id,1),at=Date.now();
  const previous={};
  if(hasAlias)previous[alias]={state:'pending',at,orgOp:'occChange',item:master.id,ck:master.ck,
    folder:master.folder,occId:occ.id,occCk:occ.ck,recurrenceId:occ.recurrenceId,index:1,date,old,expected:change,sig,audience};
  if(hasReceipt)previous[sig]={state:'sent',at,verified:false};
  if(expired){
    const stale=at-401*86400000;
    previous.expired={state:'sent',at:stale,verified:true};
    previous.oldPending={state:'pending',at:stale};
  }
  for(let i=Object.keys(previous).length;i<count;i++)previous[`entry-${i}`]={state:'sent',at,verified:true};
  journal=JSON.stringify(previous,null,2);
  return {sig,alias,previous,calls,saves,refreshes,key:box.key,journal:()=>journal,confirm:()=>ctl.confirm(token)};
}

for(const [count,options,expectedCount,label] of [
  [4095,{hasAlias:true},4095,'замена alias на sig не увеличивает журнал'],
  [4096,{hasAlias:true},4096,'замена alias на sig при полном журнале разрешена'],
  [4094,{},4095,'новая квитанция при свободном месте'],
  [4096,{expired:true},4096,'новая квитанция после удаления старой sent, но не pending'],
  [4096,{hasReceipt:true},4096,'обновление существующей квитанции без alias при полном журнале'],
]){
  test(`${count} записей: ${label}`,async()=>{
    const h=await setup(count,options);
    assert.deepEqual({...await h.confirm()},{accepted:true,duplicate:true,verified:true});
    assert.deepEqual(h.calls,reads);
    assert.deepEqual(h.refreshes,[h.key]);
    assert.deepEqual(h.saves,[h.journal()]);
    const entries=JSON.parse(h.journal());
    assert.equal(Object.keys(entries).length,expectedCount);
    const expected={...h.previous};
    delete expected[h.alias];
    delete expected.expired;
    const {at}=entries[h.sig];
    assert.ok(Number.isFinite(at));
    expected[h.sig]={state:'sent',at,verified:true};
    assert.deepEqual(entries,expected);
  });
}

for(const legacy of [false,true]){
  test(`4096 записей без alias${legacy?' (старый токен)':''}: JournalFull без записи`,async()=>{
    const h=await setup(4096,{legacy});
    const before=h.journal();
    await assert.rejects(h.confirm(),{code:'JournalFull'});
    assert.equal(h.journal(),before);
    assert.equal(Object.hasOwn(JSON.parse(h.journal()),h.sig),false);
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.calls,reads);
    assert.deepEqual(h.refreshes,[]);
  });
}
