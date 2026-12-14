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

function setup(){
  const removing=deferred(),release=deferred();
  let fileExists=true;
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{}}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async remove(path){
      assert.equal(path,`cache/${key}.json`);
      removing.resolve();
      await release.promise;
      fileExists=false;
    }},
  },{filename:apiPath});
  const {MeetingController}=runInNewContext(controllerSource+'\nthis',{
    Ews:{Fault},MeetingWire:{
      draft:value=>value,folderRequest:folder=>folder,parseFolder:(_parser,value)=>value,
      create:(_folder,value)=>value,parseWrite:(_parser,value)=>value,detailsRequest:id=>id,
      details:(_parser,value)=>value,
    },
  },{filename:controllerPath});
  const binding={key,hash:key,email:owner,ready:true,gen:0,rows:[],
    c:{mItems:{},getProperty:()=>false,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(new Api(),{cacheDir:'cache',cacheQueues:new Map(),bindings:new Map([[key,binding]])});
  const soap=[];
  let tokensIssued=0,credentialCalls=0,created,journal={};
  const ctl=api.meet=new MeetingController({
    binding:k=>api.bindings.get(k)??null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>{credentialCalls++;return null;},parser:()=>null,
    uuid:()=>String(++tokensIssued),hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,value)=>{journal=structuredClone(value);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      soap.push(op);
      switch(op){
        case 'GetFolder':return body;
        case 'CreateItem':
          created={...body,id:'item',folder:'calendar',org:owner,isMeeting:true,guests:body.required};
          return {id:created.id};
        case 'GetItem':assert.equal(body,created.id);return created;
        default:assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  return {binding,ctl,soap,removing:removing.promise,finishRemove:release.resolve,
    clear:()=>api.clearCache(key),preview:()=>ctl.previewCreate(key,draft),
    credentials:()=>credentialCalls,tokens:()=>tokensIssued,fileExists:()=>fileExists};
}

function assertConfirmed(result){
  assert.deepEqual({...result},{accepted:true,verified:true,duplicate:false});
}

async function confirmFresh(h){
  const {token}=await h.preview();
  assert.ok(token&&h.ctl.previews.has(token));
  assertConfirmed(await h.ctl.confirm(token));
  assert.deepEqual(h.soap,['GetFolder','GetFolder','GetFolder','GetFolder','CreateItem','GetItem']);
}

test('Предпросмотр после повышения поколения получает PreviewExpired до завершения удаления',{timeout:2000},async()=>{
  const h=setup(),clearing=h.clear();
  try{
    await Promise.race([h.removing,clearing.then(()=>assert.fail('Очистка не дождалась удаления'))]);
    assert.equal(h.binding.gen,1);
    assert.equal(h.binding.clearing,1);
    assert.equal(h.fileExists(),true);
    await assert.rejects(h.preview(),{code:'PreviewExpired'});
    assert.equal(h.tokens(),0);
    assert.equal(h.ctl.previews.size,0);
    assert.equal(h.credentials(),0);
    assert.deepEqual(h.soap,[]);
  }finally{
    h.finishRemove();
    await clearing;
  }
  assert.equal(h.fileExists(),false);
  assert.equal(h.binding.clearing,0);
  await confirmFresh(h);
});

test('Без очистки и поля clearing предпросмотр и подтверждение работают',async()=>{
  const h=setup();
  assert.equal(Object.hasOwn(h.binding,'clearing'),false);
  await confirmFresh(h);
  assert.equal(h.binding.gen,0);
});

test('Отсутствующая привязка даёт Unavailable до получения credentials',async()=>{
  const h=setup();
  await assert.rejects(h.ctl.previewCreate('missing',draft),{code:'Unavailable'});
  assert.equal(h.credentials(),0);
  assert.equal(h.tokens(),0);
  assert.deepEqual(h.soap,[]);
});

test('Очистка отзывает неиспользованные токены, но не блокирует уже начатое подтверждение',{timeout:2000},async()=>{
  const h=setup(),taken=(await h.preview()).token,unused=(await h.preview()).token;
  assert.ok(h.ctl.previews.has(taken)&&h.ctl.previews.has(unused));
  const release=deferred(),lock=h.ctl.serial(key,()=>release.promise,h.ctl.locks);
  const confirmation=h.ctl.confirm(taken);
  const clearing=h.clear();
  try{
    await Promise.race([h.removing,clearing.then(()=>assert.fail('Очистка не дождалась удаления'))]);
    assert.equal(h.binding.clearing,1);
    assert.equal(h.ctl.previews.size,0);
    const before=h.soap.length;
    await assert.rejects(h.ctl.confirm(unused),{code:'PreviewExpired'});
    assert.equal(h.soap.length,before);
    assert.equal((await h.ctl.io(key)).b,h.binding);
    // Токен уже забран; ожидавший в очереди confirm входит в io(key, binding) во время очистки.
    release.resolve();
    assertConfirmed(await confirmation);
    assert.equal(h.fileExists(),true);
    assert.deepEqual(h.soap.slice(before),['GetFolder','GetFolder','CreateItem','GetItem']);
  }finally{
    release.resolve();
    h.finishRemove();
    await Promise.all([lock,clearing,confirmation]);
  }
  assert.equal(h.binding.clearing,0);
  const before=h.soap.length;
  await assert.rejects(h.ctl.confirm(unused),{code:'PreviewExpired'});
  assert.equal(h.soap.length,before);
});
