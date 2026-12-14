'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const files=['xpi/core.js','xpi/meeting-controller.js'];
const sources=files.map(filename=>[readFileSync(filename,'utf8'),{filename}]);
const email='owner@example.invalid',org='guest@example.invalid',note='Новый комментарий';
const start='2030-10-25T09:00:00Z';
const alias=JSON.stringify(['uncertain-rsvp','box','uid',start,org,'accept']);
const sig=['rsvp','box','uid',start,org,'accept','ck'];
const oldSig=JSON.stringify(sig),newSig=JSON.stringify([...sig,note]);
const pending={at:1900000000000,state:'pending',ck:'ck',uid:'uid',org,start,sig:oldSig,action:'accept'};
const replacement={...pending,at:pending.at+1,sig:newSig};
const reads=['GetFolder','GetFolder','GetItem'];

function setup(seed){
  const box={key:'box',hash:'box',email,ready:true,backoff:0,c:{getProperty:()=>false},rows:[{id:'invite'}]};
  const item={id:'invite',ck:'ck',uid:'uid',kind:'calendar',folder:'calendar',itemType:'Single',
    isMeeting:true,org,guests:[email],mine:'NoResponseReceived',actions:['accept'],subject:'Встреча',
    start,end:'2030-10-25T09:30:00Z'};
  const calls=[],posts=[],saves=[],hooks={};
  let entries=structuredClone(seed),binding=box;
  const wire={response:{accept:'Accept'},comment:v=>v||'',
    folderRequest:folder=>folder,parseFolder:(_parser,folder)=>folder,
    detailsRequest:id=>id,details:(_parser,response)=>response,
    reply:(_action,_id,_ck,_proposal,comment)=>comment};
  const host={binding:()=>binding,credentials:async()=>null,offline:()=>false,ownerStillMatches:()=>true,
    parser:()=>null,hash:v=>v,uuid:()=> 'preview',refresh:()=>{},
    readJournal:async()=>structuredClone(entries),
    async saveJournal(_box,next){
      entries=structuredClone(next);
      saves.push(structuredClone(entries));
      hooks.afterSave?.();
    },
    async call(_box,_auth,op,body){
      calls.push(op);
      if(op==='GetFolder')return 'calendar';
      if(op==='GetItem')return {...item};
      assert.equal(op,'CreateItem');
      posts.push({body,entries:structuredClone(entries)});
      throw Object.assign(new Error('Timeout'),{code:'Timeout'});
    }};
  const ctx=createContext({MeetingWire:wire,Date:class extends Date{static now(){return pending.at;}}});
  for(const [text,options] of sources)runInContext(text,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {calls,posts,saves,hooks,journal:()=>entries,
    replaceBinding(){binding={...box};},
    async retry(comment=note){
      const {token}=await ctl.previewReply(box.key,{kind:'calendar',id:item.id},'accept',undefined,comment);
      calls.length=0;
      return ctl.confirm(token);
    }};
}

for(const [label,foreign] of [
  ['другой UID',{...pending,uid:'чужой UID'}],
  ['лишнее поле',{...pending,orgOp:'update'}],
  ['отсутствующее поле',Object.fromEntries(Object.entries(pending).filter(([key])=>key!=='action'))],
]){
  test(`повтор сохраняет чужой pending под старой подписью: ${label}`,async()=>{
    const h=setup({[alias]:pending,[oldSig]:foreign});
    await assert.rejects(h.retry(),{code:'Uncertain'});
    const expected={[oldSig]:foreign,[alias]:replacement,[newSig]:replacement};
    assert.deepEqual(h.journal(),expected);
    assert.deepEqual(h.saves,[expected]);
    assert.deepEqual(h.posts,[{body:note,entries:expected}]);
    assert.deepEqual(h.calls,[...reads,'CreateItem']);
  });
}

test('повтор с прежней подписью не затирает чужой pending',async()=>{
  const seed={[alias]:pending,[oldSig]:{...pending,uid:'чужой UID'}};
  const h=setup(seed);
  await assert.rejects(h.retry(''),{code:'Uncertain'});
  assert.deepEqual(h.journal(),seed);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.calls,reads);
});

test('обычный повтор удаляет свою старую подпись даже при полном журнале',async()=>{
  const others=fill();
  const h=setup({...others,[alias]:pending,[oldSig]:pending});
  await assert.rejects(h.retry(),{code:'Uncertain'});
  const expected={...others,[alias]:replacement,[newSig]:replacement};
  assert.deepEqual(h.journal(),expected);
  assert.deepEqual(h.posts,[{body:note,entries:expected}]);
  assert.deepEqual(h.calls,[...reads,'CreateItem']);
});

test('откат сохраняет свежие записи, появившиеся после снятия старой подписи',async()=>{
  const freshOld={...pending,uid:'чужой UID'},freshNew={...replacement,at:replacement.at+1};
  const h=setup({[alias]:pending,[oldSig]:pending});
  h.hooks.afterSave=()=>{
    delete h.hooks.afterSave;
    assert.deepEqual(h.journal(),{[alias]:replacement,[newSig]:replacement});
    h.journal()[oldSig]=freshOld;
    h.journal()[newSig]=freshNew;
    h.replaceBinding();
  };
  await assert.rejects(h.retry(),{code:'PreviewExpired'});
  assert.deepEqual(h.journal(),{[alias]:pending,[oldSig]:freshOld,[newSig]:freshNew});
  assert.deepEqual(h.calls,reads);
});

function fill(){
  return Object.fromEntries(Array.from({length:4094},(_,i)=>[`other-${i}`,{at:pending.at,state:'sent'}]));
}

test('сохранение чужого pending в полном журнале даёт JournalFull до POST',async()=>{
  const seed={...fill(),[alias]:pending,[oldSig]:{...pending,uid:'чужой UID'}};
  const h=setup(seed);
  await assert.rejects(h.retry(),{code:'JournalFull'});
  assert.deepEqual(h.journal(),seed);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.calls,reads);
});
