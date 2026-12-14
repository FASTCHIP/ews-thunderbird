'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const DAY=86400000, TODAY=Date.parse('2026-12-12T12:00:00Z');
const windowFor=now=>{
  const edge=Math.floor(now/DAY)*DAY;
  return {start:edge-30*DAY,end:edge+366*DAY};
};
const plain=x=>JSON.parse(JSON.stringify(x));
function result({now},extra={}){
  const {start,end}=windowFor(now);
  return {folder:'calendar',start,end,rows:[],coverage:{from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1},...extra};
}
function setup({restricted=false}={}){
  let now=TODAY;
  const calls=[],writes=[],transport=[],logs=[];
  const w={TextEncoder,TextDecoder,AbortController,DOMParser:class{},fetch:async(url,{headers})=>{
    transport.push(headers.SOAPAction);
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>({done:true})})}};
  }};
  const io={write:async(file,bytes)=>writes.push(JSON.parse(Buffer.from(bytes).toString('utf8'))),remove:async()=>{}};
  const {ewsReader:Api}=runInNewContext(readFileSync('xpi/api.js','utf8')+'\n;this',{
    Date:class extends Date{static now(){return now;}},IOUtils:io,PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout,cal:{dtz:{defaultTimezone:{tzid:'UTC'}}}})},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version:restricted?'163.0':'140.15.0'},
      vc:{compare:()=>restricted?0:-1},console:{logStringMessage:msg=>logs.push(msg)}}
  });
  const api=Object.create(Api.prototype);
  const b={key:'binding',hash:'a'.repeat(64),email:'alice@example.invalid',url:'https://ews.example.invalid/',auth:'system',rows:[],last:0,ready:true,backoff:0,
    c:{mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  let reply=args=>result(args,{syncState:'first=='});
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache',
    E:{m:'urn:ews',Fault:class Fault extends Error{constructor(code){super(code);this.code=code;}},snapshot:args=>{calls.push(args);return reply(args);}}});
  return {api,b,io,calls,writes,transport,logs,next:fn=>{reply=fn;},advance:()=>{now+=DAY;},refresh:()=>api.syncFor(b.key,true)};
}

test('syncFor передаёт курсор и строки того же окна и пишет курсор в кэш',async()=>{
  const s=setup();
  await s.refresh();
  const cursor={folder:'calendar',...windowFor(TODAY),syncState:'first=='};
  assert.deepEqual(plain(s.b.sync),cursor);
  assert.equal(s.calls[0].previousSync,undefined);
  assert.deepEqual(s.writes[0],{schema:2,owner:s.b.hash,at:TODAY,rows:s.b.rows,coverage:s.b.coverage,sync:cursor});
  const rows=s.b.rows;
  s.next(args=>result(args,{syncState:'second=='}));
  await s.refresh();
  assert.deepEqual(plain(s.calls[1].previousSync),cursor);
  assert.equal(s.calls[1].previous,rows);
  assert.deepEqual(windowFor(s.calls[1].now),windowFor(s.calls[0].now));
  assert.deepEqual(plain(s.b.sync),{...cursor,syncState:'second=='});
});

for(const [name,reply,writeCount] of [
  ['FindItem без курсора',result,2],
  ['ошибка снимка',()=>{throw new Error('snapshot');},1]
]){
  test(name+': старый курсор не сохраняется',async()=>{
    const s=setup();
    await s.refresh();
    s.next(reply);
    await s.refresh();
    assert.equal(s.calls[1].previousSync.syncState,'first==');
    assert.equal(s.b.sync,undefined);
    assert.equal(s.writes.length,writeCount);
    s.next(result);
    await s.refresh();
    assert.equal(s.calls.length,3);
    assert.equal(s.calls[2].previousSync,undefined);
  });
}

test('смена окна или известной папки не передаёт старый курсор',async()=>{
  for(const change of [s=>s.advance(),s=>{s.b.folder='other';}]){
    const s=setup();
    await s.refresh();
    change(s);
    s.next(result);
    await s.refresh();
    assert.equal(s.calls[1].previousSync,undefined);
    assert.equal(s.b.sync,undefined);
  }
});

test('курсор из ответа для другой папки или границы окна не сохраняется',async()=>{
  for(const extra of [{folder:'other'},{start:0},{end:0}]){
    const s=setup();
    await s.refresh();
    s.next(args=>result(args,{syncState:'wrong==',...extra}));
    await s.refresh();
    assert.equal(s.b.sync,undefined);
    assert.equal(s.writes.length,2);
  }
});

test('курсор не сохраняется при сбое записи, отключении или закрытии во время записи',async()=>{
  for(const onWrite of [()=>{throw new Error('disk');},s=>{s.b.dead=true;},s=>{s.api.closed=true;}]){
    const s=setup();
    await s.refresh();
    const rows=s.b.rows;
    s.io.write=async()=>onWrite(s);
    await s.refresh();
    assert.equal(s.calls[1].previousSync.syncState,'first==');
    assert.equal(s.b.sync,undefined);
    assert.equal(s.b.rows,rows);
  }
});

test('очистка строк сбрасывает связанный с ними курсор',async()=>{
  for(const method of ['clearCache','forgetLocal']){
    const s=setup();
    await s.refresh();
    await s.api[method](s.b.key,{force:true});
    assert.equal(s.b.sync,undefined);
    await s.refresh();
    assert.equal(s.calls[1].previousSync,undefined);
  }
});

test('TB163 блокирует SyncFolderItems, а FindItem завершает синхронизацию без ошибки',async()=>{
  const s=setup({restricted:true});
  await s.refresh();
  let denied;
  s.next(async args=>{
    try{await args.call('SyncFolderItems','sync');}catch(e){denied=e.code;}
    await args.call('FindItem','find');
    return result(args);
  });
  await s.refresh();
  assert.equal(s.calls[1].previousSync.syncState,'first==');
  assert.equal(denied,'Unavailable');
  assert.deepEqual(s.transport,['"urn:ews/FindItem"']);
  assert.deepEqual(s.logs,[]);
  assert.equal(s.b.status,'Синхронизировано');
  assert.equal(s.writes.length,2);
  assert.equal(s.b.sync,undefined);
});
