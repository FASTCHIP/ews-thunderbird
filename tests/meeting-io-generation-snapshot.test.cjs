'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiPath='xpi/api.js',controllerPath='xpi/meeting-controller.js';
const apiSource=readFileSync(apiPath,'utf8'),controllerSource=readFileSync(controllerPath,'utf8');
const key='mailbox',owner='owner@example.invalid';
const draft={subject:'Встреча',start:'2030-10-25T10:00:00Z',end:'2030-10-25T10:30:00Z',
  required:['guest@example.invalid'],optional:[]};
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({ready=true,offline=false,invitation}={}){
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{}}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{remove:async()=>{}},
  },{filename:apiPath});
  const {MeetingController}=runInNewContext(controllerSource+'\nthis',{
    Ews:{Fault},MeetingWire:{
      draft:value=>value,folderRequest:folder=>folder,parseFolder:(_parser,value)=>value,
      create:(_folder,value)=>value,parseWrite:(_parser,value)=>value,detailsRequest:id=>id,
      details:(_parser,value)=>value,response:{accept:'Accept'},comment:()=>'',
      reply:(action,id,ck)=>({kind:'reply',action,id,ck}),
    },
  },{filename:controllerPath});
  const binding={key,hash:key,email:owner,ready,gen:0,rows:[],
    c:{mItems:{},getProperty:()=>false,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(new Api(),{cacheDir:'cache',cacheQueues:new Map(),bindings:new Map([[key,binding]])});
  const started=deferred(),release=deferred(),soap=[];
  let credentialCalls=0,parserCalls=0,tokensIssued=0,created,journal={},beforeRead,replied=false;
  const ctl=api.meet=new MeetingController({
    binding:k=>api.bindings.get(k),offline:()=>offline,ownerStillMatches:()=>true,
    async credentials(b){
      assert.equal(b,binding);
      if(++credentialCalls===1){started.resolve();await release.promise;}
      return {user:owner,password:'synthetic'};
    },
    parser:()=>{parserCalls++;beforeRead?.();return null;},uuid:()=>String(++tokensIssued),hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,value)=>{journal=structuredClone(value);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      soap.push(op);
      switch(op){
        case 'GetFolder':return body;
        case 'CreateItem':
          if(body.kind==='reply'){
            assert.ok(invitation);
            assert.deepEqual(body,{kind:'reply',action:'accept',id:invitation.id,ck:invitation.ck});
            replied=true;
            return {};
          }
          created={...body,id:'item',folder:'calendar',org:owner,isMeeting:true,guests:body.required};
          return {id:created.id};
        case 'GetItem':
          if(invitation&&body===invitation.id)return {...invitation,mine:replied?'Accept':invitation.mine};
          assert.equal(body,created.id);return created;
        default:assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  return {binding,ctl,soap,started:started.promise,resume:release.resolve,
    preview:()=>ctl.previewCreate(key,draft),clearCache:()=>api.clearCache(key),
    credentialCalls:()=>credentialCalls,parserCalls:()=>parserCalls,tokensIssued:()=>tokensIssued,
    beforeRead(fn){beforeRead=fn;},
  };
}

async function previewPaused(h,duringCredentials=()=>{},preview=h.preview){
  const pending=preview();
  try{
    await Promise.race([h.started,pending.then(()=>assert.fail('Предпросмотр не дождался credentials'))]);
    assert.equal(h.credentialCalls(),1);
    assert.deepEqual(h.soap,[]);
    await duringCredentials();
  }finally{
    h.resume();
  }
  return pending;
}

function soapWrites(h){return h.soap.filter(op=>op!=='GetFolder'&&op!=='GetItem');}

test('Очистка во время первого ожидания credentials отзывает старый токен и не выдаёт новый',{timeout:2000},async()=>{
  const h=setup();
  const {token}=h.ctl.remember({key,binding:h.binding,kind:'create',draft},{});
  assert.ok(h.ctl.previews.has(token));
  await assert.rejects(previewPaused(h,async()=>{
    await h.clearCache();
    assert.equal(h.binding.gen,1);
    assert.equal(h.ctl.previews.size,0);
    await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  }),{code:'PreviewExpired'});
  assert.equal(h.tokensIssued(),1);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(soapWrites(h),[]);
  assert.deepEqual(h.soap,[]);
  assert.equal(h.credentialCalls(),1);
  assert.equal(h.parserCalls(),0);
});

test('Без очистки первое ожидание credentials не мешает предпросмотру и подтверждению',{timeout:2000},async()=>{
  const h=setup(),{token}=await previewPaused(h);
  assert.equal(h.binding.gen,0);
  assert.ok(token&&h.ctl.previews.has(token));
  assert.equal(h.tokensIssued(),1);
  assert.deepEqual(soapWrites(h),[]);
  assert.deepEqual(h.soap,['GetFolder','GetFolder']);
  assert.equal(h.ctl.previews.size,1);
  assert.equal(h.credentialCalls(),1);
  assert.equal(h.parserCalls(),1);
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(soapWrites(h),['CreateItem']);
  assert.deepEqual(h.soap,['GetFolder','GetFolder','GetFolder','GetFolder','CreateItem','GetItem']);
});

test('Без очистки подтверждение ответа перечитывает приглашение и проверяет статус',{timeout:2000},async()=>{
  const source={kind:'calendar',id:'invitation'};
  const invitation={...source,folder:'calendar',ck:'ck',uid:'uid',org:'guest@example.invalid',guests:[owner],
    isMeeting:true,itemType:'Single',subject:'Приглашение',start:draft.start,end:draft.end,
    actions:['accept'],mine:'NoResponseReceived'};
  const h=setup({invitation});
  h.binding.rows=[{id:source.id}];
  const {token}=await previewPaused(h,undefined,()=>h.ctl.previewReply(key,source,'accept'));
  assert.deepEqual(h.soap,['GetFolder','GetFolder','GetItem']);
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.soap,['GetFolder','GetFolder','GetItem','GetFolder','GetFolder','GetItem','CreateItem','GetItem']);
});

test('Очистка во время credentials для ответа даёт PreviewExpired, а не RequestMissing',{timeout:2000},async()=>{
  const h=setup(),source={kind:'calendar',id:'invitation'};
  h.binding.rows=[{id:source.id}];
  await assert.rejects(previewPaused(h,()=>h.clearCache(),()=>h.ctl.previewReply(key,source,'accept')),
    {code:'PreviewExpired'});
  assert.equal(h.binding.rows.length,0);
  assert.equal(h.tokensIssued(),0);
  assert.deepEqual(soapWrites(h),[]);
  assert.deepEqual(h.soap,[]);
  assert.equal(h.ctl.previews.size,0);
  assert.equal(h.credentialCalls(),1);
  assert.equal(h.parserCalls(),0);
});

test('Очистка после credentials, но до первого SOAP-чтения, по-прежнему не выдаёт токен',{timeout:2000},async()=>{
  const h=setup();
  let clearing;
  h.beforeRead(()=>{
    assert.equal(h.credentialCalls(),1);
    assert.deepEqual(h.soap,[]);
    clearing=h.clearCache();
    assert.equal(h.binding.gen,1);
  });
  try{
    await assert.rejects(previewPaused(h),{code:'PreviewExpired'});
  }finally{
    assert.ok(clearing);
    await clearing;
    // До хука SOAP-вызовов нет: очистка меняет поколение при получении контекста предпросмотра, до owned().
    // owned() проверяет текущую привязку и делает два GetFolder; затем remember() сверяет снимок
    // поколения с текущим и отклоняет предпросмотр с PreviewExpired, не выдавая токен.
    assert.deepEqual(h.soap,['GetFolder','GetFolder'],'лишние SOAP-вызовы после очистки в хуке парсера');
  }
  assert.equal(h.tokensIssued(),0);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(soapWrites(h),[]);
  assert.equal(h.credentialCalls(),1);
  assert.equal(h.parserCalls(),1);
});

for(const [name,options] of [['Привязка не готова',{ready:false}],['Offline',{offline:true}]]){
  test(`${name}: Unavailable до credentials`,{timeout:2000},async()=>{
    const h=setup(options);
    await assert.rejects(h.preview(),{code:'Unavailable'});
    assert.equal(h.credentialCalls(),0);
    assert.equal(h.tokensIssued(),0);
    assert.deepEqual(h.soap,[]);
  });
}
