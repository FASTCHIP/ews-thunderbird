'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='mailbox',owner='owner@example.invalid',guest='guest@example.invalid';
const start='2030-10-25T10:00:00Z',end='2030-10-25T10:30:00Z';
const draft={subject:'Встреча',start,end,required:[guest],optional:[]};
const personal={subject:'Личное событие',start,end};
const plan={spec:{duration:30,people:[{email:guest,role:'Required'}]},optionalConflicts:[]};
const calendarSource={kind:'calendar',id:'invitation'};
const cases=[
  ['previewCreate','GetFolder',ctl=>ctl.previewCreate(key,draft)],
  ['previewPlanned','GetUserAvailability',ctl=>ctl.previewPlanned(key,draft,plan)],
  ['previewReply','GetItem',ctl=>ctl.previewReply(key,calendarSource,'accept')],
  ['previewPersonal','GetFolder',ctl=>ctl.previewPersonal(key,personal)],
];
const readOps=new Set(['GetFolder','GetUserAvailability','GetItem']);

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({legacy=false}={}){
  const binding={key,hash:key,email:owner,ready:true,c:{getProperty:()=>false},rows:[{id:calendarSource.id}]};
  if(!legacy)binding.gen=0;
  const invitation={id:calendarSource.id,kind:'calendar',folder:'calendar',ck:'ck',uid:'uid',org:guest,guests:[owner],
    isMeeting:true,itemType:'Single',subject:'Приглашение',start,end,actions:['accept'],mine:'NoResponse'};
  const ctx=createContext({MeetingWire:{
    draft:value=>value,personalDraft:value=>value,comment:()=>'',response:{accept:'Accept'},
    folderRequest:folder=>folder,parseFolder:(_parser,value)=>value,
    detailsRequest:id=>id,details:(_parser,value)=>value,personalCheckRequest:id=>id,personalCheck:(_parser,value)=>value,
    create:(_folder,value)=>({kind:'create',value}),personal:(_folder,value)=>({kind:'personal',value}),
    reply:(_action,id)=>({kind:'reply',id}),parseWrite:(_parser,value)=>value,
  },PlannerWire:{
    spec:(_owner,value)=>value,availabilityRequest:()=>null,availability:(_parser,value)=>value,
    suggestions:(_spec,value)=>value,
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  // В API базовые предпросмотры проходят через унаследованный OrganizerController.remember.
  const calls=[];
  let nextToken=0,gate,created,journal={};
  const ctl=new ctx.OccurrenceController({
    binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>String(++nextToken),hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,value)=>{journal=structuredClone(value);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      calls.push(op);
      if(gate?.op===op){
        const {started,release}=gate;
        gate=null;
        started.resolve();
        await release.promise;
      }
      switch(op){
        case 'GetFolder': return body;
        case 'GetUserAvailability': return [{start,end,optionalConflicts:[]}];
        case 'GetItem':
          if(body===invitation.id)return {...invitation};
          assert.equal(body,created?.id);
          return created;
        case 'CreateItem':
          if(body.kind==='reply'){
            assert.equal(body.id,invitation.id);
            invitation.mine='Accept';
            return {};
          }
          created={...body.value,id:'created',folder:'calendar',org:owner,itemType:'Single',
            isMeeting:body.kind==='create',guests:body.value.required||[]};
          return {id:created.id};
        default: assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  return {ctl,binding,calls,tokensIssued:()=>nextToken,
    clearCache(){
      binding.gen=(binding.gen||0)+1;
      const revoked=ctl.revokePreviews(key);
      binding.rows=[];
      return revoked;
    },
    pause(op){
      const started=deferred(),release=deferred();
      gate={op,started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function previewPaused(h,op,preview,duringRead=()=>{}){
  const gate=h.pause(op),pending=preview(h.ctl);
  try{
    await Promise.race([gate.started,pending.then(()=>assert.fail('Предпросмотр не дождался чтения'))]);
    assert.equal(h.ctl.previews.size,0);
    duringRead();
  }finally{
    gate.resume();
  }
  return pending;
}

function soapWrites(h){return h.calls.filter(op=>!readOps.has(op));}

async function assertConfirmed(h,{token}){
  assert.ok(token&&h.ctl.previews.has(token));
  assert.deepEqual(soapWrites(h),[]);
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(soapWrites(h),['CreateItem']);
}

for(const [name,op,preview] of cases){
  test(`${name}: очистка во время чтения не выдаёт токен`,{timeout:2000},async()=>{
    const h=setup();
    await assert.rejects(previewPaused(h,op,preview,()=>assert.equal(h.clearCache(),0)),{code:'PreviewExpired'});
    assert.equal(h.binding.gen,1);
    assert.equal(h.tokensIssued(),0);
    assert.equal(h.ctl.previews.size,0);
    assert.deepEqual(soapWrites(h),[]);
  });

  test(`${name}: без очистки выданный токен подтверждается`,{timeout:2000},async()=>{
    const h=setup();
    await assertConfirmed(h,await previewPaused(h,op,preview));
  });

  test(`${name}: очистка отзывает выданный токен`,async()=>{
    const h=setup(),{token}=await preview(h.ctl);
    assert.ok(token&&h.ctl.previews.has(token));
    assert.equal(h.clearCache(),1);
    assert.equal(h.ctl.previews.size,0);
    const before=h.calls.length;
    await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
    assert.equal(h.calls.length,before);
    assert.deepEqual(soapWrites(h),[]);
  });

  test(`${name}: привязка без gen по-прежнему поддерживается`,{timeout:2000},async()=>{
    const h=setup({legacy:true});
    assert.equal(Object.hasOwn(h.binding,'gen'),false);
    await assertConfirmed(h,await previewPaused(h,op,preview));
  });
}
