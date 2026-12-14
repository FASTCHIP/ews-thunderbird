'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const files=['xpi/core.js','xpi/meeting-controller.js'];
const sources=files.map(filename=>[readFileSync(filename,'utf8'),{filename}]);
const email='owner@example.invalid',org='guest@example.invalid';
const invite={id:'invite',ck:'ck',uid:'uid',kind:'calendar',folder:'calendar',itemType:'Single',
  isMeeting:true,org,guests:[email],mine:'NoResponseReceived',actions:['accept'],subject:'Встреча',
  start:'2030-10-25T09:00:00Z',end:'2030-10-25T09:30:00Z'};
const note='Новый комментарий';
const alias=JSON.stringify(['uncertain-rsvp','box',invite.uid,invite.start,org,'accept']);
const sig=comment=>JSON.stringify(['rsvp','box',invite.uid,invite.start,org,'accept',invite.ck,...(comment?[comment]:[])]);
const oldSig=sig(''),newSig=sig(note);
const accepted={accepted:true,verified:true,duplicate:false};

function setup(){
  const box={key:'box',hash:'box',email,ready:true,backoff:0,c:{getProperty:()=>false},rows:[{id:invite.id}]};
  const item={...invite},saves=[],posts=[],hooks={};
  let current=box,entries={},token=0;
  const wire={response:{accept:'Accept'},comment:v=>v||'',
    folderRequest:(folder,owner)=>({folder,owner}),parseFolder:(_parser,folder)=>folder,
    detailsRequest:id=>id,details:(_parser,response)=>response,
    reply:(action,id,ck,_proposal,comment)=>({action,id,ck,comment}),parseWrite:()=>null};
  const host={binding:()=>current,credentials:async()=>null,offline:()=>false,ownerStillMatches:()=>true,
    parser:()=>null,hash:v=>v,uuid:()=>String(++token),refresh:()=>{},
    async readJournal(){const snapshot=structuredClone(entries);hooks.read?.();return snapshot;},
    async saveJournal(b,next){
      assert.equal(b,box);
      saves.push(structuredClone(next));
      hooks.beforeSave?.();
      entries=structuredClone(next);
      await hooks.afterSave?.();
    },
    async call(_box,_auth,op,body){
      if(op==='GetFolder')return 'calendar';
      if(op==='GetItem')return {...item};
      assert.equal(op,'CreateItem');
      posts.push({body,journal:structuredClone(entries),writes:saves.length});
      if(posts.length===1)throw new Error('Потерянный ответ');
      item.mine='Accept';
    }};
  const ctx=createContext({MeetingWire:wire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {ctl,box,item,saves,posts,hooks,journal:()=>entries,replace:()=>{current={...box};},
    seed(next){entries=structuredClone(next);},
    async preview(comment){return (await ctl.previewReply(box.key,{kind:'calendar',id:invite.id},'accept',undefined,comment)).token;}};
}

async function interrupted(){
  const h=setup();
  await assert.rejects(h.ctl.confirm(await h.preview()),{code:'Uncertain'});
  const previous=structuredClone(h.journal());
  assert.equal(previous[alias].state,'pending');
  assert.deepEqual(previous[oldSig],previous[alias]);
  h.saves.length=0;
  return {h,previous};
}

function assertReplacement(entries,previous){
  const replacement=entries[newSig];
  assert.ok(replacement,'новая подпись записана');
  assert.deepEqual(replacement,{...previous[oldSig],sig:newSig,at:replacement.at});
  assert.equal(Object.hasOwn(entries,oldSig),false);
  assert.deepEqual(entries[alias],replacement);
}

test('повтор с новым комментарием заменяет пару за один saveJournal до POST',async()=>{
  const {h,previous}=await interrupted();
  const token=await h.preview(note),queued=await h.preview(note);
  assert.deepEqual({...await h.ctl.confirm(token)},accepted);
  assert.equal(h.posts.length,2);
  const retry=h.posts[1];
  assert.equal(retry.body.comment,note);
  assert.equal(retry.writes,1);
  assert.deepEqual(retry.journal,h.saves[0]);
  assertReplacement(h.saves[0],previous);
  assert.equal(h.saves.length,3,'pending, ACK и подтверждение чтением');
  await assert.rejects(h.ctl.confirm(queued),{code:'Stale'});
  assert.equal(h.posts.length,2,'после успешного повтора нет ещё одного POST');
  assert.equal(h.saves.length,3);
});

test('смена привязки во время замены: полная новая пара, затем полный откат',async()=>{
  const {h,previous}=await interrupted();
  h.hooks.afterSave=async()=>{
    delete h.hooks.afterSave;
    await Promise.resolve();
    h.replace();
  };
  await assert.rejects(h.ctl.confirm(await h.preview(note)),{code:'PreviewExpired'});
  assert.equal(h.posts.length,1);
  assert.equal(h.saves.length,2);
  assertReplacement(h.saves[0],previous);
  assert.deepEqual(h.saves[1],previous);
  assert.deepEqual(h.journal(),previous);
});

for(const code of ['PreviewExpired','ServerBusy']){
  const change=h=>{if(code==='PreviewExpired')h.replace();else h.box.backoff=Date.now()+60000;};
  test(`${code} перед заменой не меняет журнал`,async()=>{
    const {h,previous}=await interrupted(),token=await h.preview(note);
    let reads=0;
    h.hooks.read=()=>{if(++reads===3)change(h);};
    await assert.rejects(h.ctl.confirm(token),{code});
    assert.equal(h.saves.length,0);
    assert.deepEqual(h.journal(),previous);
    assert.equal(h.posts.length,1);
  });

  test(`${code} при сбое отката оставляет полную пару и причину отказа`,async()=>{
    const {h,previous}=await interrupted();
    const disk=Object.assign(new Error('Ошибка отката'),{code:'DiskFull'});
    h.hooks.afterSave=async()=>{
      delete h.hooks.afterSave;
      await Promise.resolve();
      change(h);
      h.hooks.beforeSave=()=>{throw disk;};
    };
    await assert.rejects(h.ctl.confirm(await h.preview(note)),e=>e.code===code&&e.cause===disk);
    assert.equal(h.posts.length,1);
    assert.equal(h.saves.length,2);
    assert.deepEqual(h.saves[1],previous);
    assert.deepEqual(h.journal(),h.saves[0]);
    assert.equal(Object.hasOwn(h.journal(),alias),Object.hasOwn(h.journal(),newSig));
    assertReplacement(h.journal(),previous);
  });
}

test('сбой записи новой пары оставляет прежнюю пару и не вызывает POST',async()=>{
  const {h,previous}=await interrupted();
  h.hooks.beforeSave=()=>{throw new Error('Ошибка записи');};
  await assert.rejects(h.ctl.confirm(await h.preview(note)),{code:'JournalWrite'});
  assert.equal(h.saves.length,1);
  assertReplacement(h.saves[0],previous);
  assert.deepEqual(h.journal(),previous);
  assert.equal(h.posts.length,1);
});

test('при лимите учитываются только ключи, оставшиеся после замены',async()=>{
  const {h,previous}=await interrupted();
  const entries={...previous,[newSig]:{...previous[oldSig],sig:newSig}};
  for(let i=0;i<4094;i++)entries['other-'+i]={at:1,state:'pending'};
  const over={...entries,extra:{at:1,state:'pending'}};
  h.seed(over);
  await assert.rejects(h.ctl.confirm(await h.preview(note)),{code:'JournalFull'});
  assert.deepEqual(h.journal(),over);
  assert.equal(h.saves.length,0);
  assert.equal(h.posts.length,1);
  h.seed(entries);
  assert.deepEqual({...await h.ctl.confirm(await h.preview(note))},accepted);
  assert.equal(h.posts[1].writes,1);
  assert.equal(Object.keys(h.saves[0]).length,4096);
  assertReplacement(h.saves[0],previous);
});

test('ответ, применённый после предпросмотра, даёт AlreadyReplied без второго POST',async()=>{
  const {h}=await interrupted(),token=await h.preview(note);
  h.item.mine='Accept';
  h.item.ck='ck2';
  h.item.actions=[];
  await assert.rejects(h.ctl.confirm(token),{code:'AlreadyReplied'});
  assert.equal(h.posts.length,1);
  assert.deepEqual(h.journal(),{});
});
