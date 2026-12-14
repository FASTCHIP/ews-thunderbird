'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const email='owner@example.invalid',guest='guest@example.invalid';
const slot={subject:'Встреча',start:'2030-10-25T09:00:00Z',end:'2030-10-25T09:30:00Z'};
const draft={...slot,required:[guest],optional:[]};
const personal={...slot,allDay:false,busy:'Busy',sensitivity:'Normal',reminder:{set:false},categories:[]};
const folderReads=[['GetFolder',{folder:'calendar',owner:''}],['GetFolder',{folder:'calendar',owner:email}]];
const snapshot=kind=>kind==='reply'?[...folderReads,['GetItem','invite']]:folderReads;
const signatures={create:JSON.stringify(['new','box',draft]),personal:JSON.stringify(['personal','box',personal]),
  reply:JSON.stringify(['rsvp','box','uid',slot.start,guest,'accept','ck'])};
const sent={at:Date.now(),state:'sent',verified:true};
const accepted={accepted:true,verified:true,duplicate:false};
const duplicate={...accepted,duplicate:true};

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(kind){
  const a={key:'box',hash:'box',email,auth:'basic',ready:true,dead:false,
    c:{getProperty:()=>false},rows:[{id:'invite'}]};
  const b={...a,auth:'oauth2'};
  let current=a,nextToken=0,journal={},item;
  const gates={},calls=[],credentials=[],reads=[],saves=[];
  const invite={...slot,id:'invite',ck:'ck',uid:'uid',kind:'calendar',folder:'calendar',itemType:'Single',
    isMeeting:true,org:guest,guests:[email],mine:'NoResponseReceived',actions:['accept']};
  const wire={
    draft:v=>v,personalDraft:v=>v,comment:()=>'',response:{accept:'Accept'},
    folderRequest:(folder,owner)=>({folder,owner}),parseFolder:(_parser,response)=>response,
    create:(folder,item,sig)=>({folder,item,sig}),personal:(folder,item,sig)=>({folder,item,sig}),
    reply:(action,id,ck)=>({action,id,ck}),parseWrite:(_parser,id)=>({id}),
    detailsRequest:id=>id,details:(_parser,response)=>response,
    personalCheckRequest:id=>id,personalCheck:(_parser,response)=>response,
  };
  function waitAt(phase){
    const gate=gates[phase];
    if(gate&&gate.skip--===0){delete gates[phase];gate.started.resolve();return gate.release.promise;}
  }
  const host={
    binding(key){assert.equal(key,a.key);return current;},
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>String(++nextToken),
    hash:v=>v,refresh:()=>{},
    async credentials(box){credentials.push(box);await waitAt('credentials');return box.auth;},
    async readJournal(box){reads.push(box);const entries=structuredClone(journal);await waitAt('read');return entries;},
    async saveJournal(box,entries){
      journal=structuredClone(entries);
      saves.push({box,entries:structuredClone(entries)});
      await waitAt('save');
    },
    async call(box,auth,op,body){
      calls.push({box,auth,op,body});
      if(op==='GetFolder')return 'calendar';
      if(op==='GetItem'){
        assert.equal(body,kind==='reply'?'invite':'created');
        return kind==='reply'?{...invite}:item;
      }
      if(op==='CreateItem'){
        if(kind==='reply')invite.mine='Accept';
        else item={...body.item,id:'created',folder:body.folder,itemType:'Single',
          isMeeting:kind==='create',org:email,guests:body.item.required||[]};
        return 'created';
      }
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  };
  const ctx=createContext({MeetingWire:wire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {ctl,a,b,calls,credentials,reads,saves,journal:()=>journal,
    async preview(){
      const {token}=await (kind==='create'?ctl.previewCreate(a.key,draft):kind==='personal'?
        ctl.previewPersonal(a.key,personal):ctl.previewReply(a.key,{kind:'calendar',id:'invite'},'accept'));
      assert.equal(ctl.previews.get(token).binding,a);
      calls.length=0;credentials.length=0;
      return token;
    },
    seed(entries){journal=structuredClone(entries);},
    replace(next=b){current=next;},
    pause(phase,skip=0){
      const started=deferred(),release=deferred();
      gates[phase]={started,release,skip};
      return {started:started.promise,release:release.resolve};
    },
  };
}

function assertCalls(h,box,expected){
  assert.deepEqual(h.calls.map(({op,body})=>[op,JSON.parse(JSON.stringify(body))]),expected);
  for(const call of h.calls){assert.equal(call.box,box);assert.equal(call.auth,box.auth);}
}

async function assertConfirmed(h,kind,token,box){
  assert.deepEqual({...await h.ctl.confirm(token)},accepted);
  const body=kind==='reply'?{action:'accept',id:'invite',ck:'ck'}:
    {folder:'calendar',item:kind==='create'?draft:personal,sig:signatures[kind]};
  assertCalls(h,box,[...snapshot(kind),['CreateItem',body],['GetItem',kind==='reply'?'invite':'created']]);
  const entries=h.journal();
  assert.deepEqual(entries,{[signatures[kind]]:{...sent,at:entries[signatures[kind]].at}});
  assert.equal(h.saves.length,3);
  assert.ok(h.saves.every(save=>save.box===box));
}

async function rejectAt(h,token,gate,next,code){
  const active=h.ctl.confirm(token);
  const rejected=assert.rejects(active,{code});
  rejected.catch(()=>{});
  try{
    await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания в проверяемой фазе'))]);
    h.replace(next);
  }finally{gate.release();}
  await rejected;
}

for(const kind of ['create','reply','personal']){
  test(`${kind}: A подтверждается на той же привязке`,async()=>{
    const h=setup(kind);
    await assertConfirmed(h,kind,await h.preview(),h.a);
  });

  test(`${kind}: A → B в ожидании credentials, без SOAP и журнала`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview();
    await rejectAt(h,token,h.pause('credentials'),h.b,'PreviewExpired');
    assert.deepEqual(h.credentials,[h.a]);
    assertCalls(h,h.a,[]);
    assert.deepEqual(h.reads,[]);
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.journal(),{});
  });

  test(`${kind}: A → B в очереди перед чтением sent, не duplicate`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview(),entries={[signatures[kind]]:sent};
    h.seed(entries);
    const release=deferred(),queued=deferred();
    const block=h.ctl.withJournalQueue(h.a.hash,()=>release.promise);
    const enqueue=h.ctl.withJournalQueue.bind(h.ctl);
    h.ctl.withJournalQueue=(...args)=>{const job=enqueue(...args);queued.resolve();return job;};
    await rejectAt(h,token,{started:queued.promise,release:release.resolve},h.b,'PreviewExpired');
    await block;
    assertCalls(h,h.a,snapshot(kind));
    assert.deepEqual(h.reads,[]);
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.journal(),entries);
  });

  test(`${kind}: A → B во время чтения sent, не duplicate`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview(),entries={[signatures[kind]]:sent};
    h.seed(entries);
    await rejectAt(h,token,h.pause('read',kind==='reply'?1:0),h.b,'PreviewExpired');
    assertCalls(h,h.a,snapshot(kind));
    assert.deepEqual(h.reads,kind==='reply'?[h.a,h.a]:[h.a]);
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.journal(),entries);
  });

  test(`${kind}: A → B перед записью pending, журнал не изменён`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview(),entries={unrelated:sent};
    h.seed(entries);
    await rejectAt(h,token,h.pause('read',kind==='reply'?3:1),h.b,'PreviewExpired');
    assertCalls(h,h.a,snapshot(kind));
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.journal(),entries);
  });

  test(`${kind}: A → B после записи pending, ожидание снято без POST`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview(),entries={unrelated:sent};
    h.seed(entries);
    await rejectAt(h,token,h.pause('save'),h.b,'PreviewExpired');
    assertCalls(h,h.a,snapshot(kind));
    assert.equal(h.saves.length,2);
    assert.ok(h.saves.every(save=>save.box===h.a));
    assert.deepEqual(Object.values(h.saves[0].entries).map(e=>e.state),kind==='reply'?['sent','pending','pending']:['sent','pending']);
    assert.deepEqual(h.journal(),entries);
  });

  test(`${kind}: исчезновение в ожидании credentials даёт Unavailable`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview();
    await rejectAt(h,token,h.pause('credentials'),null,'Unavailable');
    assertCalls(h,h.a,[]);
    assert.deepEqual(h.reads,[]);
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.journal(),{});
  });

  test(`${kind}: старый токен без binding подтверждается на B`,async()=>{
    const h=setup(kind),token=await h.preview();
    delete h.ctl.previews.get(token).binding;
    h.replace();
    await assertConfirmed(h,kind,token,h.b);
  });

  test(`${kind}: старый токен без binding по-прежнему принимает sent`,{timeout:2000},async()=>{
    const h=setup(kind),token=await h.preview();
    delete h.ctl.previews.get(token).binding;
    h.seed({[signatures[kind]]:sent});
    const gate=h.pause('read'),active=h.ctl.confirm(token);
    try{
      await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания чтения журнала'))]);
      h.replace();
    }finally{gate.release();}
    assert.deepEqual({...await active},duplicate);
    assertCalls(h,h.a,snapshot(kind));
    assert.deepEqual(h.saves,[]);
  });
}
