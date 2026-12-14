'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',guest='guest@example.invalid';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const firstPhase={occurrence:['GetFolder','GetFolder','GetItem','GetItem','GetItem'],org:['GetFolder','GetFolder','GetItem']};

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(){
  const a={key:'box',hash:'box',email,auth:'basic',ready:true,dead:false,
    c:{getProperty:()=>false},rows:[{id:'single',a:old.start,organizer:{address:email},guests:[{address:guest}]}]};
  const b={...a,auth:'oauth2'};
  let current=a,transition,credentialGate,saveGate,nextToken=0,journal={};
  const calls=[],credentials=[],reads=[],saves=[],lookups=[];
  const single={id:'single',ck:'single-key',uid:'single-uid',folder:'calendar',type:'Single',
    org:email,mine:'Organizer',att:[{email:guest,role:'Required'}],subject:'Встреча',location:'',
    allDay:false,recurring:false,meeting:true,sent:true,cancelled:false,complete:true,
    modify:true,remove:true,cancelAction:true,...old};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:single.folder,itemType:'RecurringMaster',
    organizer:email,guests:[guest],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const values=({subject,location,start,end})=>({subject,location,start,end});
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(_id,_ck,_index,values)=>({id:occ.id,values}),
    cancelOccurrence:()=>({id:occ.id}),occurrenceAck:()=>({id:occ.id}),deleteAck:()=>true,
  },OrganizerWire:{
    values,edit:values,eq:(a,b)=>JSON.stringify(values(a))===JSON.stringify(values(b)),
    reason:reason=>reason,detailXml:id=>({id,detail:true}),detail:(_parser,response)=>response,
    changeXml:(id,_ck,_old,values,mark)=>({id,values,mark}),ack:()=>{},
    cancelXml:id=>({id}),cancelAck:()=>({identity:{id:single.id},slotStatus:'same-slot'}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding(key){
      assert.equal(key,a.key);
      if(transition&&calls.length===transition.after){current=transition.next;transition=null;}
      lookups.push(current);
      return current;
    },
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>String(++nextToken),
    async credentials(box){
      credentials.push(box);
      if(credentialGate){
        const {started,release}=credentialGate;
        credentialGate=null;
        started.resolve();
        await release.promise;
      }
      return box.auth;
    },
    hash:value=>value,refresh:()=>{},
    async readJournal(box){reads.push(box);return structuredClone(journal);},
    async saveJournal(box,entries){
      saves.push(box);
      if(saveGate){
        const {started,release}=saveGate;
        saveGate=null;
        started.resolve();
        await release.promise;
      }
      journal=structuredClone(entries);
    },
    async call(box,auth,op,body){
      calls.push({box,auth,op});
      if(op==='GetFolder')return single.folder;
      if(op==='GetItem'){
        if(body.id===single.id)return {...single};
        const item=body.id===master.id?master:occ;
        assert.equal(body.id,item.id);
        return body.detail?{...single,id:item.id,ck:item.ck,uid:item.uid,type:item.itemType}:{...item};
      }
      if(op==='UpdateItem'){
        const item=body.id===single.id?single:occ;
        assert.equal(body.id,item.id);
        Object.assign(item,body.values);
        if(body.mark)item.mark=body.mark;
        return {};
      }
      if(op==='CreateItem'&&body.id===single.id){single.cancelled=true;return {};}
      if(op==='DeleteItem'&&body.id===occ.id){occ.cancelled=true;return {};}
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  const stamp=ctl.versionStamp(a,single);
  return {ctl,a,b,calls,credentials,reads,saves,lookups,journal:()=>journal,
    org:kind=>ctl.orgPreview(a.key,single.id,stamp,kind,kind==='change'?{...values(single),...change}:{reason:'Отмена'}),
    occurrence:(cancel=false,audience='SendToNone')=>cancel?ctl.occCancelPreview(a.key,master.id,{date,audience}):
      ctl.occPreview(a.key,master.id,{date,audience,change}),
    atBoundary(phase,next=b){transition={after:firstPhase[phase].length,next};},
    replace(){current=b;},
    pauseCredentials(){
      const started=deferred(),release=deferred();
      credentialGate={started,release};
      return {started:started.promise,release:release.resolve};
    },
    pauseSave(){
      const started=deferred(),release=deferred();
      saveGate={started,release};
      return {started:started.promise,release:release.resolve};
    },
  };
}

const variants=[
  [h=>h.occurrence(),'UpdateItem'],[h=>h.occurrence(true,'SendToAllAndSaveCopy'),'DeleteItem'],
  [h=>h.org('change'),'UpdateItem'],[h=>h.org('cancel'),'CreateItem'],
];

function assertEmptyJournal(h){
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.journal(),{});
}

async function assertConfirmed(h,token,box,op){
  const before=h.calls.length;
  const result={accepted:true,verified:true,duplicate:false,...(op==='CreateItem'?{slotStatus:'same-slot'}:{})};
  assert.deepEqual({...await h.ctl.confirm(token)},result);
  const sends=h.calls.slice(before).filter(x=>!['GetItem','GetFolder'].includes(x.op));
  assert.deepEqual(sends,[{box,auth:box.auth,op}]);
  assert.ok(h.saves.length&&h.saves.every(x=>x===box));
  assert.deepEqual(Object.values(h.journal()).map(({state,verified})=>({state,verified})),[{state:'sent',verified:true}]);
}

async function assertBoundary(h,preview,phase,next,code){
  h.atBoundary(phase,next);
  await assert.rejects(preview(h),{code});
  assert.ok(h.lookups.includes(h.a)&&h.lookups.includes(next));
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.credentials,[h.a]);
  assert.deepEqual(h.calls.map(x=>x.op),firstPhase[phase]);
  assert.ok(h.calls.every(x=>x.box===h.a));
  assert.deepEqual(h.reads,[]);
  assertEmptyJournal(h);
}

test('неизменная привязка: токен закрепляет A, изменение и отмена подтверждаются',async()=>{
  for(const [preview,op] of variants){
    const h=setup(),{token}=await preview(h);
    assert.equal(h.ctl.previews.get(token).binding,h.a);
    await assertConfirmed(h,token,h.a,op);
  }
});

test('экземпляр: A → B между фазами отклоняет изменение и отмену без второй выборки',async()=>{
  for(const [preview] of variants.slice(0,2)){
    const h=setup();
    await assertBoundary(h,preview,'occurrence',h.b,'PreviewExpired');
  }
});

for(const kind of ['change','cancel'])test(`организатор (${kind}): A → B после чтения отклоняет предпросмотр`,async()=>{
  const h=setup();
  await assertBoundary(h,x=>x.org(kind),'org',h.b,'PreviewExpired');
});

test('исчезновение между фазами даёт Unavailable без второй выборки',async()=>{
  for(const [i,[preview]] of variants.entries()){
    await assertBoundary(setup(),preview,i<2?'occurrence':'org',null,'Unavailable');
  }
});

test('подмена в ожидании credentials отклоняет подтверждение до SOAP и журнала',{timeout:2000},async()=>{
  for(const [preview] of variants){
    const h=setup(),{token}=await preview(h),before=h.calls.length,reads=h.reads.length;
    const gate=h.pauseCredentials(),active=h.ctl.confirm(token);
    const rejected=assert.rejects(active,{code:'PreviewExpired'});
    try{
      await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания credentials'))]);
      assert.equal(h.credentials.at(-1),h.a);
      h.replace();
    }finally{gate.release();}
    await rejected;
    assert.equal(h.calls.length,before);
    assert.equal(h.reads.length,reads);
    assertEmptyJournal(h);
  }
});

test('подмена в очереди журнала отклоняет подтверждение до SOAP и журнала',{timeout:2000},async()=>{
  for(const [preview] of variants){
    const h=setup(),{token}=await preview(h),before=h.calls.length,reads=h.reads.length;
    const gate=deferred(),queued=deferred(),block=h.ctl.withJournalQueue(h.a.hash,()=>gate.promise);
    const enqueue=h.ctl.withJournalQueue.bind(h.ctl);
    h.ctl.withJournalQueue=(...args)=>{const job=enqueue(...args);queued.resolve();return job;};
    const active=h.ctl.confirm(token),rejected=assert.rejects(active,{code:'PreviewExpired'});
    try{
      await Promise.race([queued.promise,active.then(()=>assert.fail('Нет ожидания журнала'))]);
      h.replace();
    }finally{gate.resolve();}
    await Promise.all([block,rejected]);
    assert.equal(h.calls.length,before);
    assert.equal(h.reads.length,reads);
    assertEmptyJournal(h);
  }
});

test('подмена при сохранении pending: нет отправки, ожидание снято',{timeout:2000},async()=>{
  for(const [preview] of variants){
    const h=setup(),{token}=await preview(h);
    const gate=h.pauseSave(),active=h.ctl.confirm(token),rejected=assert.rejects(active,{code:'PreviewExpired'});
    try{
      await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания записи pending'))]);
      h.replace();
    }finally{gate.release();}
    await rejected;
    assert.ok(h.calls.every(x=>x.box===h.a&&['GetItem','GetFolder'].includes(x.op)));
    assert.deepEqual(h.saves,[h.a,h.a]);
    assert.deepEqual(h.journal(),{});
  }
});

test('старые записи без binding подтверждаются на текущей привязке',async()=>{
  for(const [preview,op] of variants){
    const h=setup(),{token}=await preview(h);
    delete h.ctl.previews.get(token).binding;
    h.replace();
    await assertConfirmed(h,token,h.b,op);
  }
});
