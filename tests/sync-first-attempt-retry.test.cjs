'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const TODAY=Date.parse('2026-12-12T12:00:00Z');
const id='event',title='Встреча',cursor='first==',nextCursor='second==',hash='a'.repeat(64);
const fullRead=['GetFolder','FindItem','GetItem'];
const syncRead=['GetFolder','SyncFolderItems'];
const cacheDir='cache',snapshotPath=`${cacheDir}/${hash}.json`,journalPath=`${cacheDir}/${hash}.sendlog`;
const journal=JSON.stringify({version:1,owner:hash,entries:{['b'.repeat(64)]:{state:'pending',at:TODAY}}});

function syncStates(requests){
  return requests.filter(({op})=>op==='SyncFolderItems').map(({body})=>
    Array.from(body.matchAll(/<m:SyncState>([^<]*)<\/m:SyncState>/g),match=>match[1]));
}

// Сверяем и вызовы до ограничения версии TB, и фактические SOAP-запросы.
// Точные списки исключают любые дополнительные чтения и команды записи EWS.
function assertReads(s,attempted,sent=attempted){
  assert.deepEqual(s.attempts.map(({op})=>op),attempted);
  assert.deepEqual(s.requests.map(({op})=>op),sent);
}

function setup({version='140.15.0',failFirstWrite=false,localFiles=[]}={}){
  const requests=[],attempts=[],cacheWrites=[],notifications=[];
  const files=new Map(localFiles),fileOps=[];
  let writeAttempts=0;
  const notFound=file=>Object.assign(Error(`Нет файла: ${file}`),{name:'NotFoundError'});
  function readFile(file){
    if(!files.has(file))throw notFound(file);
    return files.get(file);
  }
  const io={
    exists:async file=>{fileOps.push(['exists',file]);return files.has(file);},
    stat:async file=>{fileOps.push(['stat',file]);return {size:Buffer.byteLength(readFile(file))};},
    readJSON:async file=>{fileOps.push(['readJSON',file]);return JSON.parse(readFile(file));},
    write:async(file,bytes)=>{
      fileOps.push(['write',file]);
      if(++writeAttempts===1&&failFirstWrite)throw Error('Сбой записи кэша');
      const text=new TextDecoder().decode(bytes);
      cacheWrites.push(JSON.parse(text));
      files.set(file,text);
    },
    remove:async(file,{ignoreAbsent=false}={})=>{
      fileOps.push(['remove',file]);
      if(!files.delete(file)&&!ignoreAbsent)throw notFound(file);
    }
  };
  const account={key:'account1'},key='ews-reader://mailbox/binding';
  const target={key,hash,email:'owner@example.invalid',url:'https://ews.example.invalid/',
    auth:'system',account:account.key,identity:'id1'};
  const c={type:'ews-client-reader',uri:{spec:key},mItems:Object.create(null),getProperty:()=>null,setProperty(){},
    addObserver(){},startBatch(){},endBatch(){},observers:{notify:name=>notifications.push(name)}};
  const w={TextEncoder,TextDecoder,AbortController};
  const ctx=createContext({
    Date:class extends Date{static now(){return TODAY;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[account]}},cal:{manager:{getCalendars:()=>[c]},
        createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{setProperty(){} makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version},
      vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:io
  });
  for(const name of ['core.js','meeting-wire.js','api.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const {Ews:E,ewsReader:Api}=ctx;
  const {soap,m,t}=E;
  const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const msg=(tag,children)=>node(m,tag,children);
  const field=(tag,value)=>node(t,tag,[],value);
  const itemId=node(t,'ItemId',[],'',{Id:id,ChangeKey:'key'});
  const item=node(t,'CalendarItem',[itemId,field('Subject',title),field('CalendarItemType','Single'),
    field('Start','2026-12-15T10:00:00Z'),field('End','2026-12-15T11:00:00Z'),
    field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const replies={
    GetFolder:()=>[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:'calendar'})])])],
    FindItem:()=>[node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[itemId])])],'',{
      IncludesLastItemInRange:'true',TotalItemsInView:'1'
    })],
    GetItem:()=>[msg('Items',[item])],
    SyncFolderItems:request=>{
      const continuation=syncStates([request])[0].length!==0;
      return [node(m,'SyncState',[],continuation?nextCursor:cursor),node(m,'IncludesLastItemInRange',[],'true'),
        msg('Changes',continuation?[]:[node(t,'Create',[item])])];
    }
  };
  w.fetch=async(_url,{headers,body})=>{
    requests.push({op:headers.SOAPAction.slice(m.length+2,-1),body});
    return new Response(String(requests.length-1));
  };
  w.DOMParser=class{
    parseFromString(index,mime){
      assert.equal(mime,'application/xml');
      const request=requests[Number(index)],{op}=request;
      assert.ok(Object.hasOwn(replies,op),`Неожиданная операция: ${op}`);
      const response=node(m,op+'ResponseMessage',[
        node(m,'ResponseCode',[],'NoError'),...replies[op](request)
      ],'',{ResponseClass:'Success'});
      return {documentElement:node(soap,'Envelope',[
        node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[response])])])
      ])};
    }
  };
  const api=Object.assign(Object.create(Api.prototype),{
    E,closed:false,bindings:new Map(),cacheQueues:new Map(),cacheDir,getConfig:()=>({}),target:()=>target,
    call(b,auth,op,body){attempts.push({op,body});return Api.prototype.call.call(this,b,auth,op,body);}
  });
  api.reconcile();
  const b=api.bindings.get(key);
  return {api,b,requests,attempts,cacheWrites,notifications,files,fileOps,io,
    async first(){await b.starting;return b.running;}};
}

test('Текущее поведение (остаточный риск): непринятый снимок повторяет чтение без курсора',async()=>{
  const s=setup({version:'163.0',failFirstWrite:true});
  // TB 163.0 не пробует SyncFolderItems: после сбоя записи повторяется полное чтение окна.
  assert.equal(await s.first(),undefined);
  assertReads(s,fullRead);
  assert.equal(s.b.status,'Не удалось сохранить снимок в профиль');
  assert.equal(s.b.freshSync,true);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.b.publication,undefined);
  assert.deepEqual(Object.keys(s.b.c.mItems),[]);
  assert.deepEqual(s.notifications,[]);
  assert.deepEqual(s.cacheWrites,[]);

  assert.equal((await s.api.syncFor(s.b.key))?.stamp,1);
  assertReads(s,[...fullRead,...fullRead]);
  const ops=s.attempts.map(({op})=>op);
  assert.ok(!ops.includes('SyncFolderItems'));
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
  assert.deepEqual(s.notifications,['onAddItem','onLoad']);
  assert.equal(s.cacheWrites.length,1);
  assert.equal(Object.hasOwn(s.cacheWrites[0],'sync'),false);
});

test('Принятый снимок выключает freshSync: следующее обновление читает дельту',async()=>{
  const s=setup();
  assert.equal((await s.first())?.stamp,1);
  assertReads(s,syncRead);
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
  assert.equal(s.b.sync.syncState,cursor);
  assert.deepEqual(s.cacheWrites.map(copy=>copy.sync?.syncState),[cursor]);

  await s.api.syncFor(s.b.key);
  assertReads(s,[...syncRead,...syncRead]);
  assert.deepEqual(syncStates(s.requests),[[],[cursor]]);
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.sync.syncState,nextCursor);
  assert.deepEqual(s.cacheWrites.map(copy=>copy.sync?.syncState),[cursor,nextCursor]);
});

test('clearCache удаляет курсор, но не включает freshSync и не повторяет initialSync',async()=>{
  const s=setup({localFiles:[[journalPath,journal]]});
  assert.equal((await s.first())?.stamp,1);
  assertReads(s,syncRead);
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.sync.syncState,cursor);

  const beforeClear=s.fileOps.length;
  await s.api.clearCache(s.b.key);
  assert.deepEqual(s.fileOps.slice(beforeClear),[['remove',snapshotPath]],'Очистка удаляет только снимок и ничего не читает');
  assert.equal(s.files.get(journalPath),journal);
  assertReads(s,syncRead);
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.files.has(snapshotPath),false);
  assert.deepEqual(Object.keys(s.b.c.mItems),[]);

  assert.equal((await s.api.syncFor(s.b.key))?.stamp,2);
  assertReads(s,[...syncRead,...fullRead,'SyncFolderItems']);
  assert.equal(s.b.freshSync,false);
  assert.equal(s.b.sync.syncState,cursor);
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
  assert.deepEqual(s.cacheWrites.map(copy=>copy.sync?.syncState),[cursor,cursor]);
});

test('Восстановление и обновление читают и пишут снимок, не журнал отправки',async()=>{
  const snapshot=JSON.stringify({schema:2,owner:hash,rows:[],at:TODAY});
  const s=setup({localFiles:[[snapshotPath,snapshot],[journalPath,journal]]});

  assert.equal((await s.first())?.stamp,1);
  assertReads(s,[...fullRead,'SyncFolderItems']);
  assert.deepEqual(s.fileOps,[['stat',snapshotPath],['readJSON',snapshotPath],['write',snapshotPath]]);
  assert.equal(JSON.parse(s.files.get(snapshotPath)).rows[0].title,title);
  assert.equal(s.files.get(journalPath),journal);
});

test('Отсутствующий журнал не подменяется существующим снимком',async()=>{
  const s=setup();
  assert.equal((await s.first())?.stamp,1);
  assert.equal(s.files.has(snapshotPath),true);
  const beforeRead=s.fileOps.length;

  assert.deepEqual(Object.keys(await s.api.readJournal(s.b)),[]);
  assert.deepEqual(s.fileOps.slice(beforeRead),[['exists',journalPath]]);
  assert.equal(await s.io.exists(journalPath),false);
  await assert.rejects(s.io.stat(journalPath),{name:'NotFoundError'});
  await assert.rejects(s.io.readJSON(journalPath),{name:'NotFoundError'});
});
