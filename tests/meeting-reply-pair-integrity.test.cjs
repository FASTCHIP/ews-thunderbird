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
const source={kind:'calendar',id:invite.id};
const note='Новый комментарий';
const alias=JSON.stringify(['uncertain-rsvp','box',invite.uid,invite.start,org,'accept']);
const sig=comment=>JSON.stringify(['rsvp','box',invite.uid,invite.start,org,'accept',invite.ck,...(comment?[comment]:[])]);
const oldSig=sig('');
const reads=['GetFolder','GetFolder','GetItem'];
const fault=code=>Object.assign(new Error(code),{code});
function gate(){let open;const wait=new Promise(resolve=>{open=resolve;});return {open,wait};}

function setup(){
  const box={key:'box',hash:'box',email,ready:true,backoff:0,c:{getProperty:()=>false},rows:[{id:invite.id}]};
  const item={...invite},calls=[],saves=[],hooks={};
  let entries={},token=0;
  const wire={response:{accept:'Accept'},comment:v=>v||'',
    folderRequest:folder=>folder,parseFolder:(_parser,folder)=>folder,
    detailsRequest:id=>id,details:(_parser,response)=>response,
    reply:(_action,_id,_ck,_proposal,comment)=>comment,parseWrite:()=>null};
  const host={binding:()=>box,credentials:async()=>null,offline:()=>false,ownerStillMatches:()=>true,
    parser:()=>null,hash:v=>v,uuid:()=>String(++token),refresh:()=>{},
    async readJournal(){return structuredClone(entries);},
    async saveJournal(_box,next){
      await hooks.beforeSave?.();
      entries=structuredClone(next);
      saves.push(structuredClone(entries));
    },
    async call(_box,_auth,op,body){
      calls.push(op);
      if(op==='GetFolder')return 'calendar';
      if(op==='GetItem')return {...item};
      assert.equal(op,'CreateItem');
      if(hooks.post)return hooks.post(body);
      throw fault('Timeout');
    }};
  const ctx=createContext({MeetingWire:wire,Date:class extends Date{static now(){return 1900000000000;}}});
  for(const [text,options] of sources)runInContext(text,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {ctl,box,item,calls,saves,hooks,journal:()=>entries,
    seed(next){entries=structuredClone(next);},
    preview:comment=>ctl.previewReply(box.key,source,'accept',undefined,comment)};
}

async function interrupted(){
  const h=setup();
  await assert.rejects(h.ctl.confirm((await h.preview()).token),{code:'Uncertain'});
  const pending=h.journal()[oldSig];
  assert.ok(pending);
  assert.deepEqual(h.journal(),{[alias]:pending,[oldSig]:pending});
  h.calls.length=0;h.saves.length=0;
  return {h,pending};
}

for(const comment of [note,'']){
  test(`очистка из предпросмотра сохраняет новую пару (${comment?'новая подпись':'та же подпись'})`,{timeout:3000},async()=>{
    const {h,pending}=await interrupted(),{ctl}=h,token=(await h.preview(comment)).token;
    h.calls.length=0;
    const retryRead=gate(),resumeRetry=gate(),previewSawOld=gate(),enqueueClear=gate(),
      clearQueued=gate(),saving=gate(),commit=gate();
    const get=ctl.get.bind(ctl),clear=ctl.clearReply.bind(ctl);
    ctl.get=async(...args)=>{
      const entry=await get(...args);
      if(args[1]===alias&&args[2]){
        assert.deepEqual(entry,pending);
        retryRead.open();await resumeRetry.wait;
      }
      return entry;
    };
    ctl.clearReply=async(...args)=>{
      assert.deepEqual(args[2],pending);
      previewSawOld.open();await enqueueClear.wait;
      const result=clear(...args);
      clearQueued.open();return result;
    };
    h.hooks.beforeSave=async()=>{
      delete h.hooks.beforeSave;
      saving.open();await commit.wait;
    };
    h.hooks.post=value=>{assert.equal(value,comment);throw fault('Timeout');};
    const retry=assert.rejects(ctl.confirm(token),{code:'Uncertain'});
    await retryRead.wait;
    h.item.mine='Accept';
    const preview=assert.rejects(h.preview(),{code:'AlreadyReplied'});
    await previewSawOld.wait;
    resumeRetry.open();await saving.wait;
    enqueueClear.open();await clearQueued.wait;
    commit.open();
    await Promise.all([retry,preview]);
    const newSig=sig(comment),replacement=h.saves[0][newSig];
    assert.ok(replacement);
    assert.notDeepEqual(replacement,pending);
    assert.deepEqual(h.journal(),{[newSig]:replacement,[alias]:replacement});
    assert.equal(h.saves.length,1);
    assert.deepEqual(h.calls,[...reads,...reads,'CreateItem']);
  });
}

test('clearReply снимает свою пару, а повтор очистки не пишет и не вызывает SOAP',async()=>{
  const {h,pending}=await interrupted();
  const other={...pending,sig:sig(note)};
  h.seed({...h.journal(),[other.sig]:other});
  await h.ctl.clearReply(h.box,alias,pending);
  await h.ctl.clearReply(h.box,alias,pending);
  assert.deepEqual(h.journal(),{[other.sig]:other});
  assert.deepEqual(h.saves,[{[other.sig]:other}]);
  assert.deepEqual(h.calls,[]);
});

test('clearReply снимает свой alias, но не чужую запись под прежним sig',async()=>{
  const {h,pending}=await interrupted();
  const foreign={...pending,uid:'чужой UID'};
  h.seed({[alias]:pending,[oldSig]:foreign});
  await h.ctl.clearReply(h.box,alias,pending);
  assert.deepEqual(h.journal(),{[oldSig]:foreign});
  assert.deepEqual(h.calls,[]);
});

test('applied в confirm возвращает AlreadyReplied и снимает только свою пару',async()=>{
  const {h,pending}=await interrupted(),token=(await h.preview(note)).token;
  const other={...pending,sig:sig(note)};
  h.seed({...h.journal(),[other.sig]:other});
  h.calls.length=0;
  h.item.mine='Accept';
  await assert.rejects(h.ctl.confirm(token),{code:'AlreadyReplied'});
  assert.deepEqual(h.journal(),{[other.sig]:other});
  assert.deepEqual(h.saves,[{[other.sig]:other}]);
  assert.deepEqual(h.calls,reads);
});

test('applied в confirm не снимает пару, заменённую после чтения',async()=>{
  const {h,pending}=await interrupted(),token=(await h.preview(note)).token;
  const replacement={...pending,at:pending.at+1};
  const next={[alias]:replacement,[oldSig]:replacement};
  const clear=h.ctl.clearReply.bind(h.ctl);
  h.ctl.clearReply=(...args)=>{h.seed(next);return clear(...args);};
  h.calls.length=0;
  h.item.mine='Accept';
  await assert.rejects(h.ctl.confirm(token),{code:'AlreadyReplied'});
  assert.deepEqual(h.journal(),next);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.calls,reads);
});

for(const replace of [false,true]){
  test(`finish(null) ${replace?'не трогает заменённую пару':'снимает свою пару'}`,async()=>{
    const h=setup(),token=(await h.preview()).token;
    h.calls.length=0;
    let next={};
    h.hooks.post=()=>{
      const pending=h.journal()[oldSig];
      assert.ok(pending);
      assert.deepEqual(h.journal()[alias],pending);
      if(replace){
        const replacement={...pending,at:pending.at+1};
        next={[alias]:replacement,[oldSig]:replacement};
        h.seed(next);
      }
      throw fault('ErrorAccessDenied');
    };
    await assert.rejects(h.ctl.confirm(token),{code:'ErrorAccessDenied'});
    assert.deepEqual(h.journal(),next);
    assert.equal(h.saves.length,replace?1:2);
    assert.deepEqual(h.calls,[...reads,'CreateItem']);
  });
}
