'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const controllerSource=readFileSync('xpi/meeting-controller.js','utf8');
const hash='a'.repeat(64), key='ews-reader://mailbox/'+hash, owner='owner@example.invalid';
const snapshotPath=`cache/${hash}.json`, journalPath=`cache/${hash}.sendlog`;
const snapshot=JSON.stringify({schema:2,owner:hash,at:1,rows:[]});
const draft={subject:'Встреча',start:'2026-12-14T12:00:00Z',end:'2026-12-14T13:00:00Z',
  required:['guest@example.invalid'],optional:[]};
const expired='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.';
class ExtensionError extends Error{}
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({failRemove=false}={}){
  const journal=JSON.stringify({version:1,owner:hash,entries:failRemove?{
    ['1'.repeat(64)]:{state:'pending',at:1},
  }:{}});
  const files=new Map([[snapshotPath,snapshot],[journalPath,journal]]);
  const removes=[],writes=[],soap=[];
  const removeError=new Error('IOUtils.remove: отказ');
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{
      ExtensionAPI:class{},EventManager:class{api(){}}
    }})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    IOUtils:{
      exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),
      readJSON:async path=>JSON.parse(files.get(path)),
      async remove(path){
        removes.push(path);
        if(failRemove&&path===snapshotPath){failRemove=false;throw removeError;}
        files.delete(path);
      },
      async write(path,bytes){writes.push(path);files.set(path,Buffer.from(bytes).toString('utf8'));},
    },
  },{filename:'xpi/api.js'});
  const {MeetingController}=runInNewContext(controllerSource+'\nthis',{
    Ews:{Fault},MeetingWire:{
      draft:d=>d,folderRequest:(folder,email)=>({folder,email}),parseFolder:(_parser,reply)=>reply,
      create:(_folder,value)=>value,parseWrite:(_parser,reply)=>reply,detailsRequest:id=>id,
      details:(_parser,reply)=>reply,
    },
  },{filename:'xpi/meeting-controller.js'});
  const binding={hash,key,email:owner,ready:true,rows:[],
    c:{mItems:{},getProperty:()=>false,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(new Api(),{
    cacheDir:'cache',cacheQueues:new Map(),bindings:new Map([[key,binding]]),E:{Fault},ensure:async()=>{},
  });
  let nextToken=0,nextFolder,created;
  api.meet=new MeetingController({
    binding:k=>api.bindings.get(k),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>String(++nextToken),refresh:()=>{},
    hash:value=>createHash('sha256').update(value).digest('hex'),
    readJournal:b=>api.readJournal(b),saveJournal:(b,value)=>api.saveJournal(b,value),
    async call(b,_auth,op,body){
      soap.push(op);
      assert.equal(b,binding);
      switch(op){
        case 'GetFolder': {
          const gate=nextFolder;
          nextFolder=undefined;
          if(gate){gate.started.resolve();await gate.release.promise;}
          return 'calendar';
        }
        case 'CreateItem':
          created={...body,id:'item',folder:'calendar',org:owner,isMeeting:true,guests:body.required};
          return {id:created.id};
        case 'GetItem':
          assert.equal(body,created.id);
          return created;
        default: assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  const reader=api.getAPI({}).ewsReader;
  return {reader,files,journal,removes,writes,soap,removeError,
    preview:async ()=>(await reader.meetCreate(key,draft)).token,
    pauseNextFolder(){
      const started=deferred(),release=deferred();
      nextFolder={started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function assertExpired(h,token){
  const {soap,writes,removes}=h;
  const before=[soap.length,writes.length,removes.length];
  await assert.rejects(h.reader.meetConfirm(token),{message:expired});
  assert.deepEqual([soap.length,writes.length,removes.length],before,'отказ не выполняет SOAP или файловый ввод-вывод записи');
}

function assertConfirmed(h,result,expectedSoap){
  assert.equal(result.accepted,true);
  assert.equal(result.duplicate,false);
  assert.equal(result.verified,true);
  assert.deepEqual(h.soap,expectedSoap);
  assert.deepEqual(h.writes,[journalPath,journalPath,journalPath]);
  assert.deepEqual(h.removes,[snapshotPath]);
  assert.deepEqual([...h.files.keys()],[journalPath]);
  const entries=Object.values(JSON.parse(h.files.get(journalPath)).entries);
  assert.deepEqual(entries.map(e=>[e.state,e.verified]),[['sent',true]]);
}

// Известное ограничение (docs/qa-grid48-review.md): отзыв токенов не отменяет
// начатое подтверждение; поздняя запись результата может воссоздать .sendlog,
// если журнал уже удалён. Здесь clearCache удаляет только снимок.
test('clearCache: начатое подтверждение продолжается, старые токены больше не принимаются',{timeout:2000},async()=>{
  const h=setup();
  const taken=await h.preview(), unused=await h.preview();
  const gate=h.pauseNextFolder();
  const confirmation=h.reader.meetConfirm(taken);
  try{
    // Первый GetFolder подтверждения уже означает, что токен забран, но CreateItem ещё не вызван.
    await Promise.race([gate.started,confirmation.then(()=>assert.fail('Подтверждение не дождалось транспорта'))]);
    await h.reader.clearCache(key);
    assert.deepEqual(h.soap,['GetFolder','GetFolder','GetFolder','GetFolder','GetFolder']);
    assert.deepEqual(h.removes,[snapshotPath]);
    assert.deepEqual(h.writes,[]);
    assert.deepEqual([...h.files],[[journalPath,h.journal]]);
    await assertExpired(h,taken);
    await assertExpired(h,unused);
  }finally{
    gate.resume();
  }
  assertConfirmed(h,await confirmation,[...Array(6).fill('GetFolder'),'CreateItem','GetItem']);
  await assertExpired(h,taken);
});

test('clearCache: предпросмотр после очистки подтверждается ровно одним CreateItem',async()=>{
  const h=setup();
  await h.reader.clearCache(key);
  assert.deepEqual(h.removes,[snapshotPath]);
  assert.deepEqual([...h.files],[[journalPath,h.journal]]);
  assert.deepEqual(h.soap,[]);
  const fresh=await h.preview();
  assert.deepEqual(h.soap,['GetFolder','GetFolder']);
  assert.deepEqual(h.writes,[]);
  assertConfirmed(h,await h.reader.meetConfirm(fresh),[...Array(4).fill('GetFolder'),'CreateItem','GetItem']);
  await assertExpired(h,fresh);
});

test('clearCache: сбой удаления снимка отзывает токен, не меняет журнал и допускает повтор',async()=>{
  const h=setup({failRemove:true});
  const stale=await h.preview();
  await assert.rejects(h.reader.clearCache(key),error=>error===h.removeError);
  assert.deepEqual(h.removes,[snapshotPath]);
  assert.deepEqual(h.writes,[]);
  assert.deepEqual(h.soap,['GetFolder','GetFolder']);
  assert.deepEqual([...h.files],[[snapshotPath,snapshot],[journalPath,h.journal]]);
  await assertExpired(h,stale);

  await h.reader.clearCache(key);
  assert.deepEqual(h.removes,[snapshotPath,snapshotPath]);
  assert.deepEqual(h.writes,[]);
  assert.deepEqual(h.soap,['GetFolder','GetFolder']);
  assert.deepEqual([...h.files],[[journalPath,h.journal]]);
  await assertExpired(h,stale);
});
