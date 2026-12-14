'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
class ExtensionError extends Error{}
class Fault extends Error{constructor(code){super('synthetic snapshot failure');this.code=code;}}
const noPublication=error=>error instanceof ExtensionError&&error.code==='NoPublication'&&/не опубликован/.test(error.message);
const initial=Date.parse('2026-12-12T12:00:00Z');
const snapshot=id=>({rows:[{id,title:id,a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'}],coverage:null});
function setup(){
  let now=initial,reply=()=>snapshot('old');
  const io={offline:false},reads=[],loads=[];
  const c={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},
    observers:{notify(name){if(name==='onLoad')loads.push(Object.keys(c.mItems));}}};
  const b={key:'binding',hash:'a'.repeat(64),auth:'system',rows:[],last:0,backoff:0,ready:true,c};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}},PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{write:async()=>{},exists:async()=>false,stat:async()=>({size:512}),readJSON:async()=>({schema:2,owner:b.hash,at:now,rows:snapshot('old').rows})},
    Services:{io,vc:{compare:()=>-1},appinfo:{version:'140.0'},wm:{getMostRecentWindow:()=>({TextEncoder,DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},CalEvent:class{setProperty(){}makeImmutable(){}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  const api=Object.create(Api.prototype);
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache',ensure:async()=>{},
    cfg:{endpoint:'',domains:[],auth:'system'},
    E:{MAX:100,Fault,snapshot:args=>{reads.push(args);return reply();}},meet:{orgList:()=>({items:b.rows})}});
  const entry=api.getAPI({}).ewsReader;
  return {api,b,io,loads,reads,next:fn=>{reply=fn;},advance:()=>{now+=1000;},
    refresh:(...args)=>entry.refresh(b.key,...args),inspect:async()=>(await entry.inspect()).calendars[0],
    list:async()=>Array.from((await entry.orgList(b.key)).items,r=>r.id)};
}

test('Обновление во время чтения ждёт публикации новых строк',{timeout:2000},async()=>{
  const s=setup();
  const stamp=await s.refresh(),reading=deferred();
  s.next(()=>reading.promise);
  const running=s.api.syncFor(s.b.key);
  await tick();
  assert.equal(s.reads.length,2);
  let done=false;
  const refreshing=s.refresh().then(async next=>{done=true;assert.deepEqual(await s.list(),['new']);return next;});
  await tick();
  assert.equal(done,false);
  assert.deepEqual(await s.list(),['old']);
  reading.resolve(snapshot('new'));
  assert.equal(await refreshing,stamp+1);
  await running;
  assert.equal(s.reads.length,2);
  assert.deepEqual(s.loads,[['ews:old'],['ews:new']]);
});

test('Неизменившийся снимок не выдаёт предыдущие строки за новые',async()=>{
  const s=setup();
  const stamp=await s.refresh(),last=s.b.last;
  s.advance();
  await assert.rejects(s.refresh(),noPublication);
  assert.equal(s.b.last,last);
  assert.equal(s.api.publicationStamp,stamp);
  assert.deepEqual(await s.list(),['old']);
  assert.deepEqual(s.loads,[['ews:old']]);
  s.next(()=>snapshot('new'));
  assert.equal(await s.refresh(),stamp+1);
});

test('Ошибка публикации не увеличивает номер снимка',async()=>{
  const s=setup();
  const stamp=await s.refresh(),end=s.b.c.endBatch;
  s.next(()=>snapshot('new'));
  s.b.c.endBatch=()=>{throw Error('endBatch');};
  await assert.rejects(s.refresh(),noPublication);
  assert.equal(s.api.publicationStamp,stamp);
  assert.deepEqual(await s.list(),['old']);
  assert.deepEqual(Object.keys(s.b.c.mItems),['ews:old']);
  s.b.c.endBatch=end;
  assert.equal(await s.refresh(),stamp+1);
  assert.deepEqual(await s.list(),['new']);
});

test('outcome: публикация и совпадение различаются; время проверки не меняет last',async()=>{
  const s=setup();
  assert.equal((await s.inspect()).lastCheckedAt,0);
  const [stamp,published]=await Promise.all([s.refresh(),s.refresh('outcome')]);
  assert.equal(stamp,1);
  assert.deepEqual({...published},{outcome:'published',at:initial});
  s.advance();
  const [unchanged]=await Promise.all([s.refresh('outcome'),assert.rejects(s.refresh(),noPublication)]);
  assert.deepEqual({...unchanged},{outcome:'unchanged',at:initial+1000});
  const {last,lastCheckedAt,count}=await s.inspect();
  assert.deepEqual({last,lastCheckedAt,count},{last:initial,lastCheckedAt:initial+1000,count:1});
  assert.equal(s.reads.length,2);
  assert.deepEqual(s.loads,[['ews:old']]);
});

test('outcome: отказ уже начатого снимка возвращает код Fault и время завершения',async()=>{
  const s=setup(),reading=deferred();
  assert.equal(await s.refresh(),1);
  s.advance();
  s.next(async()=>{await reading.promise;throw new Fault('Timeout');});
  const background=s.api.syncFor(s.b.key);
  await tick();
  assert.equal(s.reads.length,2);
  const typed=s.refresh('outcome'),legacy=assert.rejects(s.refresh(),noPublication);
  await tick();
  assert.equal((await s.inspect()).lastCheckedAt,initial);
  s.advance();
  reading.resolve();
  const [result]=await Promise.all([typed,legacy,background]);
  assert.deepEqual({...result},{outcome:'error',at:initial+2000,reason:'Timeout'});
  const {last,lastCheckedAt,count,status}=await s.inspect();
  assert.deepEqual({last,lastCheckedAt,count,status},{last:initial,lastCheckedAt:initial+2000,count:1,status:'Сервер не ответил вовремя'});
  assert.equal(s.api.publicationStamp,1);
  assert.equal(s.reads.length,2);
  assert.deepEqual(await s.list(),['old']);
});

test('Два перекрывающихся обновления получают номер одной публикации',{timeout:2000},async()=>{
  const s=setup(),reading=deferred();
  s.next(()=>reading.promise);
  const first=s.refresh();
  await tick();
  const second=s.refresh();
  await tick();
  assert.equal(s.reads.length,1);
  reading.resolve(snapshot('new'));
  assert.deepEqual(await Promise.all([first,second]),[1,1]);
  assert.deepEqual(s.loads,[['ews:new']]);
});

test('Восстановление копии без сети не считается новой публикацией',async()=>{
  const s=setup();
  s.io.offline=true;
  const starting=s.api.restore(s.b);
  s.api.ensure=()=>starting;
  await assert.rejects(s.refresh(),error=>error instanceof ExtensionError&&/не опубликован/.test(error.message)&&
    error.code==='RefreshDeferred'&&error.reason==='offline');
  assert.equal((await s.inspect()).lastCheckedAt,0);
  assert.deepEqual(await s.list(),['old']);
  assert.deepEqual(s.loads,[['ews:old']]);
  assert.equal(s.reads.length,0);
  s.api.ensure=async()=>{};
  s.io.offline=false;
  s.next(()=>snapshot('new'));
  assert.equal(await s.refresh(),1);
});

test('Обновление из наблюдателя не принимает уже начатую публикацию',async()=>{
  const s=setup(),notify=s.b.c.observers.notify;
  let during;
  s.b.c.observers.notify=name=>{notify(name);if(name==='onLoad'&&!during)during=s.refresh().then(()=>null,error=>error);};
  const stamp=await s.refresh();
  assert.ok(during);
  assert.ok(noPublication(await during));
  assert.equal(stamp,1);
  assert.deepEqual(s.loads,[['ews:old']]);
});

test('Обновление принимает публикацию, завершившуюся во время инициализации',{timeout:2000},async()=>{
  const s=setup(),starting=deferred();
  s.api.ensure=()=>starting.promise;
  const refreshing=s.refresh();
  await s.api.syncFor(s.b.key);
  starting.resolve();
  assert.equal(await refreshing,1);
  assert.equal(s.reads.length,1);
  assert.deepEqual(s.loads,[['ews:old']]);
});
