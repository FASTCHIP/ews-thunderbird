'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const DAY=86400000,TODAY=Date.parse('2026-12-12T12:00:00Z'),edge=Math.floor(TODAY/DAY)*DAY;
const cursor={folder:'calendar',start:edge-30*DAY,end:edge+366*DAY,syncState:'old=='};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
function setup(){
  let now=TODAY,id=0;
  const timers=new Map(),calls=[],files=new Map(),observers=new Set(),props=new Map();
  const setTimeout=(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;};
  const clearTimeout=id=>timers.delete(id);
  function advance(ms){
    now+=ms;
    for(const [id,timer] of [...timers])if(timer.at<=now&&timers.delete(id))timer.fn();
  }
  const io={offline:false},key='ews-reader://mailbox/'+'a'.repeat(64);
  const c={type:'ews-client-reader',uri:{spec:key},mItems:Object.create(null),startBatch(){},endBatch(){},
    getProperty:name=>props.get(name),setProperty:(name,value)=>props.set(name,value),
    addObserver:o=>observers.add(o),removeObserver:o=>observers.delete(o),observers:{notify(){}}};
  const w={key,hash:'a'.repeat(64),email:'alice@example.invalid',auth:'system',account:'account1'};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}}, PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{remove:async file=>{files.delete(file);},write:async(file,bytes)=>{files.set(file,JSON.parse(Buffer.from(bytes)));}},
    Services:{io,wm:{getMostRecentWindow:()=>({TextEncoder,DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[{key:w.account}]}},cal:{manager:{getCalendars:()=>[c]},dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  const api=Object.create(Api.prototype),b={...w,c,ready:true,backoff:0,rows:[],last:0};
  Object.assign(api,{closed:false,bindings:new Map([[key,b]]),secrets:new Map(),cacheQueues:new Map(),cacheDir:'cache',
    getConfig:()=>({}),target:()=>w,restore:async()=>{},
    E:{snapshot:args=>{calls.push(args);return {...cursor,syncState:'new==',rows:[],coverage:null};}}});
  api.observeRefresh(b);
  async function duringClear(force=false,block=()=>{}){
    const hold=deferred();api.queueCache(b.hash,()=>hold.promise);
    const clearing=api.clearCache(key);
    await api.syncFor(key,force);
    block();hold.resolve();await clearing;await tick();
  }
  async function online(){io.offline=false;api.schedule(true);advance(350);await tick();}
  return {api,b,c,w,io,calls,timers,files,observers,advance,online,duringClear,
    refresh:(force=true)=>api.syncFor(key,force),disable(){props.set('disabled',true);},
    enable(){for(const o of observers)o.onPropertyDeleting(c,'disabled');props.delete('disabled');}};
}

function assertStartedOnce(s){
  assert.equal(s.calls.length,1);
  assert.equal(s.b.pendingRefresh,undefined);
  assert.equal(s.timers.size,0);
  assert.equal(s.files.get(s.api.cacheFile(s.b)).schema,2);
}

test('Очистка: намерение сохраняется без сети, повторный отклонённый запрос не сбрасывает force',async()=>{
  const s=setup();
  await s.duringClear(true,()=>{s.io.offline=true;s.b.authBlocked=true;});
  assert.equal(s.calls.length,0);
  assert.equal(s.b.pendingRefresh,true);
  await s.refresh(false);
  assert.equal(s.b.pendingRefresh,true);
  assert.equal(s.timers.size,0);
  await s.online();
  assertStartedOnce(s);
});

test('Очистка: обновление ждёт конца задержки, в том числе после её продления',async()=>{
  const s=setup();
  await s.duringClear(false,()=>{s.b.backoff=TODAY+1000;});
  assert.equal(s.calls.length,0);
  assert.equal(s.b.pendingRefresh,false);
  assert.equal(s.timers.size,1);
  s.b.backoff=TODAY+2000;
  s.advance(1000);await tick();
  assert.equal(s.calls.length,0);
  assert.equal(s.timers.size,1);
  s.advance(1000);await tick();
  assertStartedOnce(s);
});

test('Очистка: отложенное обновление ждёт готовности и включения календаря',async()=>{
  const s=setup(),ready=deferred();
  await s.duringClear(true,()=>{s.b.ready=false;s.b.starting=ready.promise;s.disable();});
  assert.equal(s.b.pendingRefresh,true);
  s.api.reconcile();ready.resolve();await tick();
  assert.equal(s.calls.length,0);
  assert.equal(s.b.ready,true);
  assert.equal(s.timers.size,0);
  s.enable();await tick();
  assertStartedOnce(s);
});

test('Очистка: неявное обновление не теряется при блокировке входа',async()=>{
  const s=setup();
  await s.duringClear(false,()=>{s.b.authBlocked=true;});
  assert.equal(s.b.pendingRefresh,false);
  assert.equal(s.calls.length,0);
  assert.equal(s.timers.size,0);
  await s.refresh();
  assertStartedOnce(s);
});

test('Потеря сети при ожидании Basic: курсор и намерение сохраняются до следующего запуска',async()=>{
  const s=setup(),credentials=deferred(),reading=deferred();
  Object.assign(s.b,{auth:'basic',sync:cursor,folder:cursor.folder,status:'Последняя копия'});
  s.w.auth='basic';
  s.api.saved=()=>{reading.resolve();return credentials.promise;};
  const running=s.refresh();await reading.promise;
  s.io.offline=true;credentials.resolve({user:'alice',password:'test'});await running;
  assert.equal(s.calls.length,0);
  assert.equal(s.b.sync,cursor);
  assert.equal(s.b.status,'Последняя копия');
  assert.equal(s.b.pendingRefresh,true);
  await s.online();
  assertStartedOnce(s);
  assert.equal(s.calls[0].previousSync,cursor);
});

for(const [name,stop] of [
  ['Отсоединение',s=>s.api.detach(s.b.key,s.c)],
  ['Остановка',s=>s.api.onShutdown(true)]
]){
  test(name+': удаляет отложенное обновление и таймер',async()=>{
    const s=setup();
    await s.duringClear(true,()=>{s.b.backoff=TODAY+1000;});
    assert.equal(s.b.pendingRefresh,true);
    assert.equal(s.timers.size,1);
    stop(s);
    assert.equal(s.b.pendingRefresh,undefined);
    assert.equal(s.observers.size,0);
    assert.equal(s.timers.size,0);
    s.advance(1000);await tick();
    assert.equal(s.calls.length,0);
  });
  test(name+': прерывает ожидание Basic до запуска снимка',{timeout:2000},async()=>{
    const s=setup(),credentials=deferred(),reading=deferred();
    s.b.auth='basic';s.api.saved=()=>{reading.resolve();return credentials.promise;};
    const running=s.refresh();await reading.promise;
    stop(s);await running;
    assert.equal(s.b.running,null);
    assert.equal(s.b.pendingRefresh,undefined);
    credentials.resolve({user:'alice',password:'test'});await tick();
    assert.equal(s.calls.length,0);
  });
}

test('Замена привязки не переносит отложенное обновление и очищает таймер',async()=>{
  const s=setup();
  await s.duringClear(true,()=>{s.b.backoff=TODAY+1000;});
  assert.equal(s.timers.size,1);
  s.w.auth='basic';s.io.offline=true;s.api.reconcile();await tick();
  const replacement=s.api.bindings.get(s.b.key);
  assert.notEqual(replacement,s.b);
  assert.equal(s.b.pendingRefresh,undefined);
  assert.equal(replacement.pendingRefresh,undefined);
  assert.equal(s.timers.size,0);
  s.advance(1000);await tick();
  assert.equal(s.calls.length,0);
});

test('Обычное принудительное обновление запускает ровно один снимок',async()=>{
  const s=setup();
  await s.refresh();await tick();
  assertStartedOnce(s);
});
