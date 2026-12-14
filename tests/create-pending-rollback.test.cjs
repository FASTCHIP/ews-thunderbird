'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const files=['xpi/core.js','xpi/meeting-controller.js'];
const sources=files.map(filename=>[readFileSync(filename,'utf8'),{filename}]);
const email='owner@example.invalid',guest='guest@example.invalid';
const slot={subject:'Встреча',start:'2030-10-25T09:00:00Z',end:'2030-10-25T09:30:00Z'};
const draft={...slot,required:[guest],optional:[]};
const personal={...slot,allDay:false,busy:'Busy',sensitivity:'Normal',reminder:{set:false},categories:[]};
const opts={timeout:2000};
const accepted={accepted:true,verified:true,duplicate:false};
const unrelated={state:'sent',at:Date.now(),verified:true};
const alias=JSON.stringify(['uncertain-rsvp','box','uid',slot.start,guest,'accept']);
const sig=JSON.stringify(['rsvp','box','uid',slot.start,guest,'accept','ck']);

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(kind){
  const a={key:'box',hash:'box',email,ready:true,backoff:0,c:{getProperty:()=>false},rows:[{id:'invite'}]};
  const b={...a};
  const invite={...slot,id:'invite',ck:'ck',uid:'uid',kind:'calendar',folder:'calendar',itemType:'Single',
    isMeeting:true,org:guest,guests:[email],mine:'NoResponseReceived',actions:['accept']};
  let current=a,journal={unrelated},item,nextToken=0,gate,failSave=false,failPost=null;
  const posts=[],saves=[];
  const wire={
    draft:v=>v,personalDraft:v=>v,comment:v=>v||'',response:{accept:'Accept'},
    folderRequest:(folder,owner)=>({folder,owner}),parseFolder:(_parser,folder)=>folder,
    create:(folder,item,sig)=>({folder,item,sig}),personal:(folder,item,sig)=>({folder,item,sig}),
    reply:(action,id,ck)=>({action,id,ck}),parseWrite:(_parser,id)=>({id}),
    detailsRequest:id=>id,details:(_parser,response)=>response,
    personalCheckRequest:id=>id,personalCheck:(_parser,response)=>response,
  };
  const host={
    binding:key=>{assert.equal(key,a.key);return current;},
    credentials:async box=>box,offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,
    hash:v=>v,uuid:()=>String(++nextToken),refresh:()=>{},
    readJournal:async box=>{assert.equal(box.hash,a.hash);return structuredClone(journal);},
    async saveJournal(box,entries){
      saves.push({box,entries:structuredClone(entries)});
      if(failSave)throw Object.assign(new Error('Ошибка записи'),{code:'DiskFull'});
      journal=structuredClone(entries);
      if(gate&&gate.skip--===0){const paused=gate;gate=null;paused.started.resolve();await paused.release.promise;}
    },
    async call(box,auth,op,body){
      assert.equal(auth,box);
      if(op==='GetFolder')return 'calendar';
      if(op==='GetItem')return kind==='reply'?{...invite}:item;
      assert.equal(op,'CreateItem');
      posts.push({box,journal:structuredClone(journal)});
      if(failPost)throw Object.assign(new Error(failPost),{code:failPost});
      if(kind==='reply')invite.mine='Accept';
      else item={...body.item,id:'created',folder:body.folder,itemType:'Single',isMeeting:kind==='create',
        org:email,guests:body.item.required||[]};
      return 'created';
    },
  };
  const ctx=createContext({MeetingWire:wire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {ctl,a,b,invite,posts,saves,journal:()=>journal,
    async preview(note){
      const {token}=await (kind==='create'?ctl.previewCreate(a.key,draft):kind==='personal'?
        ctl.previewPersonal(a.key,personal):ctl.previewReply(a.key,{kind:'calendar',id:'invite'},'accept',undefined,note));
      assert.equal(ctl.previews.get(token).binding,a);
      return token;
    },
    changeBinding(next=b){current=next;},
    failSave(){failSave=true;},
    failPost(code){failPost=code;},
    pauseSave(skip=0){
      const started=deferred(),release=deferred();
      gate={started,release,skip};
      return {started:started.promise,release:release.resolve};
    },
  };
}

async function rejectOnSave(h,token,code,change,skip=0){
  const gate=h.pauseSave(skip),active=h.ctl.confirm(token),rejected=assert.rejects(active,{code});
  rejected.catch(()=>{});
  try{
    await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания записи'))]);
    change();
  }finally{gate.release();}
  await rejected;
}

async function pendingReply(){
  const h=setup('reply');
  h.failPost('ECONNRESET');
  await assert.rejects(h.ctl.confirm(await h.preview()),{code:'Uncertain'});
  h.failPost(null);
  const previous=structuredClone(h.journal());
  assert.equal(previous[alias].state,'pending');
  assert.deepEqual(previous[sig],previous[alias]);
  assert.equal(h.posts.length,1);
  return {h,previous};
}

for(const kind of ['create','personal','reply']){
  test(`${kind}: backoff во время записи снимает ложный pending`,opts,async()=>{
    const h=setup(kind);
    await rejectOnSave(h,await h.preview(),'ServerBusy',()=>{h.a.backoff=Date.now()+60000;});
    assert.equal(h.posts.length,0);
    assert.deepEqual(h.journal(),{unrelated});
    assert.equal(h.saves.length,2);
    assert.ok(h.saves.every(save=>save.box===h.a));
    h.a.backoff=0;
    assert.deepEqual({...await h.ctl.confirm(await h.preview())},accepted);
    assert.equal(h.posts.length,1);
  });

  test(`${kind}: сбой отката не подменяет PreviewExpired`,opts,async()=>{
    const h=setup(kind);
    await rejectOnSave(h,await h.preview(),'PreviewExpired',()=>{h.changeBinding();h.failSave();});
    assert.equal(h.posts.length,0);
    assert.deepEqual(h.saves.map(save=>save.entries).slice(1),[{unrelated}]);
    assert.ok(h.saves.every(save=>save.box===h.a));
  });

  test(`${kind}: неизменная привязка и старый токен сохраняют успешное подтверждение`,async()=>{
    for(const legacy of [false,true]){
      const h=setup(kind),token=await h.preview();
      if(legacy){delete h.ctl.previews.get(token).binding;h.changeBinding();}
      assert.deepEqual({...await h.ctl.confirm(token)},accepted);
      assert.equal(h.posts.length,1);
      assert.equal(h.posts[0].box,legacy?h.b:h.a);
      assert.equal(Object.values(h.posts[0].journal).filter(e=>e.state==='pending').length,kind==='reply'?2:1);
    }
  });
}

for(const applied of [false,true]){
  test(`reply: смена привязки при clearReply восстанавливает пару (${applied?'ответ применён':'повтор'})`,opts,async()=>{
    const {h,previous}=await pendingReply(),token=await h.preview();
    if(applied)h.invite.mine='Accept';
    await rejectOnSave(h,token,'PreviewExpired',()=>{
      const now=h.journal();
      if(applied)assert.deepEqual(now,{unrelated});
      else{
        // Один записывающий переход: в журнале уже полная новая пара, половины нет.
        assert.equal(now[alias]?.state,'pending');
        assert.deepEqual(now[sig],now[alias]);
      }
      h.changeBinding();
    });
    assert.equal(h.posts.length,1);
    assert.deepEqual(h.journal(),previous);
    assert.equal(h.saves.at(-1).box,h.a);
  });
}

test('reply: backoff при записи повтора восстанавливает прежние alias и sig',opts,async()=>{
  const {h,previous}=await pendingReply();
  // При новом комментарии подпись меняется; восстановить нужно прежнюю, а не только текущую.
  const token=await h.preview('Повтор');
  await rejectOnSave(h,token,'ServerBusy',()=>{h.a.backoff=Date.now()+60000;});
  assert.equal(h.posts.length,1);
  assert.deepEqual(h.journal(),previous);
});

test('reply: сбой восстановления после clearReply не подменяет PreviewExpired',opts,async()=>{
  const {h,previous}=await pendingReply();
  await rejectOnSave(h,await h.preview(),'PreviewExpired',()=>{h.changeBinding();h.failSave();});
  assert.equal(h.posts.length,1);
  assert.deepEqual(h.saves.at(-1),{box:h.a,entries:previous});
});

test('create: старый токен при подмене после записи сохраняет IdentityChanged',opts,async()=>{
  const h=setup('create'),token=await h.preview();
  delete h.ctl.previews.get(token).binding;
  await rejectOnSave(h,token,'IdentityChanged',()=>h.changeBinding());
  assert.equal(h.posts.length,0);
  assert.deepEqual(h.journal(),{unrelated});
});

test('reply: неизменная привязка позволяет явный повтор',async()=>{
  const {h}=await pendingReply();
  assert.deepEqual({...await h.ctl.confirm(await h.preview())},accepted);
  assert.equal(h.posts.length,2);
  assert.equal(h.journal()[sig].state,'sent');
  assert.equal(h.journal()[alias],undefined);
});

test('create: ServerBusy от сервера остаётся Uncertain и сохраняет pending',async()=>{
  const h=setup('create');
  h.failPost('ServerBusy');
  await assert.rejects(h.ctl.confirm(await h.preview()),{code:'Uncertain'});
  assert.equal(h.posts.length,1);
  assert.equal(Object.values(h.journal()).filter(e=>e.state==='pending').length,1);
});
