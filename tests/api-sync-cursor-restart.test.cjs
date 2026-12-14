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
const coverageFor=({start,end})=>({from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1});
const row=(id,title)=>({id,title,a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'});
const plain=value=>JSON.parse(JSON.stringify(value));

function setup(){
  let now=TODAY;
  const reads=[],writes=[],calls=[],loads=[];
  const c={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},
    observers:{notify(name){if(name==='onLoad')loads.push(Object.keys(c.mItems));}}};
  const b={key:'binding',hash:'a'.repeat(64),email:'alice@example.invalid',auth:'system',rows:[],last:0,backoff:0,ready:true,c};
  const saved={schema:2,owner:b.hash,at:TODAY-3600000,rows:[row('saved','Из локальной копии')],coverage:coverageFor(windowFor(TODAY))};
  const file='cache/'+b.hash+'.json', bytes=new TextEncoder().encode(JSON.stringify(saved));
  const io={
    async stat(path){assert.equal(path,file);return {size:bytes.length};},
    async read(path){assert.equal(path,file);reads.push(path);return bytes;},
    async readJSON(path){return JSON.parse(new TextDecoder().decode(await io.read(path)));},
    async write(...args){writes.push(args);}
  };
  const Api=runInNewContext(readFileSync('xpi/api.js','utf8')+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}},IOUtils:io,PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{io:{offline:false},wm:{getMostRecentWindow:()=>({TextEncoder,DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError:class extends Error{}},
      CalEvent:class{setProperty(){}makeImmutable(){}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  const api=Object.create(Api.prototype);
  let reply,fault;
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache',ensure:async()=>{},
    E:{MAX:100,snapshot:args=>{calls.push(args);if(fault)throw fault;return reply;}}});
  return {api,b,saved,file,reads,writes,calls,loads,advance:()=>{now+=DAY;},
    restore:()=>api.restore(b),refresh:()=>api.refresh(b.key),fail:code=>{fault={code};},
    next:(rows,syncState)=>{
      fault=undefined;
      const window=windowFor(now);
      reply={folder:'calendar',...window,rows,coverage:coverageFor(window),syncState};
    }};
}

test('После перезапуска восстанавливаются строки и курсор, курсор действует только в своём окне',async()=>{
  const s=setup();
  await s.restore();
  assert.deepEqual(s.reads,[s.file]);
  assert.deepEqual(s.b.rows,s.saved.rows);
  const restored=s.b.rows;
  assert.equal(s.b.last,s.saved.at);
  assert.deepEqual(s.loads,[['ews:saved']]);
  assert.equal(s.api.publicationStamp,undefined);

  const firstRows=[row('first','Первое обновление')];
  s.next(firstRows,'first==');
  const firstStamp=await s.refresh();
  assert.equal(s.calls.length,1);
  assert.equal(s.calls[0].previousSync,undefined);
  assert.equal(s.calls[0].previous,restored);
  assert.deepEqual(s.calls[0].previous,s.saved.rows);
  assert.equal(s.writes.length,1);
  const [file,bytes]=s.writes[0];
  assert.equal(file,s.file);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)),{
    schema:2,owner:s.b.hash,at:TODAY,rows:firstRows,coverage:coverageFor(windowFor(TODAY)),
    sync:{folder:'calendar',...windowFor(TODAY),syncState:'first=='}
  });

  const secondRows=[row('second','Второе обновление')];
  s.next(secondRows,'second==');
  assert.equal(await s.refresh(),firstStamp+1);
  assert.equal(s.calls.length,2);
  assert.deepEqual(plain(s.calls[1].previousSync),{folder:'calendar',...windowFor(TODAY),syncState:'first=='});
  assert.equal(s.calls[1].previous,firstRows);
  assert.deepEqual(plain(s.b.sync),{folder:'calendar',...windowFor(TODAY),syncState:'second=='});

  s.advance();
  const shiftedRows=[row('shifted','Новое окно')];
  s.next(shiftedRows,'shifted==');
  const shiftedStamp=await s.refresh();
  assert.equal(shiftedStamp,firstStamp+2);
  assert.equal(s.calls.length,3);
  assert.equal(s.calls[2].now,TODAY+DAY);
  assert.equal(s.calls[2].previousSync,undefined);
  assert.deepEqual(plain(s.b.sync),{folder:'calendar',...windowFor(TODAY+DAY),syncState:'shifted=='});
  const last=s.b.last;
  assert.deepEqual(s.loads,[['ews:saved'],['ews:first'],['ews:second'],['ews:shifted']]);

  s.next(shiftedRows.map(item=>({...item})),'shifted==');
  await assert.rejects(s.refresh(),{code:'NoPublication'});
  assert.equal(s.calls.length,4);
  assert.equal(s.calls[3].previousSync.syncState,'shifted==');
  assert.equal(s.b.last,last);
  assert.equal(s.api.publicationStamp,shiftedStamp);
  assert.equal(s.b.publication.stamp,shiftedStamp);
  assert.deepEqual(s.loads,[['ews:saved'],['ews:first'],['ews:second'],['ews:shifted']]);
});

test('Отказ полного чтения оставляет маркер; принятый снимок с теми же строками снимает его без новой публикации',async()=>{
  const s=setup();
  await s.restore();
  const disk=()=>JSON.parse(new TextDecoder().decode(s.writes.at(-1)[1]));
  s.fail('InvalidResponse');
  await assert.rejects(s.refresh(),{code:'NoPublication'});
  assert.equal(s.b.needsFullSync,true);
  assert.deepEqual(disk(),{...s.saved,needsFullSync:true});

  s.next(s.saved.rows,'new==');
  await assert.rejects(s.refresh(),{code:'NoPublication'});
  assert.equal(s.b.needsFullSync,undefined);
  assert.equal(s.api.publicationStamp,undefined);
  assert.deepEqual(s.loads,[['ews:saved']]);
  assert.deepEqual(s.calls.map(({previousSync,initialSync})=>[previousSync,initialSync]),[[undefined,undefined],[undefined,undefined]]);
  assert.deepEqual(s.writes.map(([path])=>path),[s.file,s.file]);
  assert.deepEqual(disk(),{...s.saved,sync:{folder:'calendar',...windowFor(TODAY),syncState:'new=='}});
});
