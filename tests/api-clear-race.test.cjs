'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const DAY=86400000, TODAY=Date.parse('2026-12-12T12:00:00Z'), EDGE=Math.floor(TODAY/DAY)*DAY;
const start=EDGE-30*DAY,end=EDGE+366*DAY;
const cursor=syncState=>({folder:'calendar',start,end,syncState});
const result=(syncState,id=syncState)=>({...cursor(syncState),rows:[{id,title:id,a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'}],
  coverage:{from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1}});
function deferred(){let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
class ExtensionError extends Error{}
function setup(){
  const files=new Map(),writes=[],calls=[];
  const io={exists:async file=>files.has(file),remove:async file=>{files.delete(file);},
    stat:async file=>({size:Buffer.byteLength(JSON.stringify(files.get(file)))}),
    readJSON:async file=>JSON.parse(JSON.stringify(files.get(file))),
    write:async(file,bytes)=>{writes.push(file);files.set(file,JSON.parse(Buffer.from(bytes).toString('utf8')));}};
  const {ewsReader:Api,publish}=runInNewContext(readFileSync('xpi/api.js','utf8')+'\n;this',{
    Date:class extends Date{static now(){return TODAY;}},IOUtils:io,PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout,CalEvent:class{setProperty(){}makeImmutable(){}},
      cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder,DOMParser:class{}})},io:{offline:false}}
  });
  const api=Object.create(Api.prototype);
  const b={key:'binding',hash:'a'.repeat(64),email:'alice@example.invalid',auth:'system',rows:[],last:0,ready:true,backoff:0,
    c:{mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  let reply=()=>result('first==');
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),secrets:new Map(),cacheQueues:new Map(),cacheDir:'cache',
    E:{MAX:100,snapshot:args=>{calls.push(args);return reply(args);}}});
  return {api,b,io,files,writes,calls,publish,file:api.cacheFile(b),next:fn=>{reply=fn;},refresh:()=>api.syncFor(b.key,true)};
}
function assertCleared(s){
  assert.equal(s.b.rows.length,0);
  assert.deepEqual(Object.keys(s.b.c.mItems),[]);
  assert.equal(s.b.coverage,null);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.b.last,0);
  assert.equal(s.files.has(s.file),false);
}

for(const method of ['clearCache','forgetLocal']){
  test(method+': отложенный снимок не восстанавливает очищенные данные',{timeout:2000},async()=>{
    const s=setup();
    await s.refresh();
    const pending=deferred(),started=deferred();
    s.next(args=>{started.resolve(args);return pending.promise;});
    const running=s.refresh();
    assert.equal((await started.promise).previousSync.syncState,'first==');
    await s.api[method](s.b.key);
    assertCleared(s);
    pending.resolve(result('stale=='));
    await running;
    await tick();
    assertCleared(s);
    assert.deepEqual(s.writes,[s.file]);
  });
}

for(const [code,delay,current,expected] of [
  ['HTTP429',1000,0,15000],['HTTP503',2*DAY,0,DAY],
  ['ErrorServerBusy',30000,0,30000],['ErrorServerBusy',30000,120000,120000]
]){
  test(code+(current?': поздняя перегрузка не сокращает задержку':': поздняя перегрузка учитывается после очистки'),{timeout:2000},async()=>{
    const s=setup();
    await s.refresh();
    const pending=deferred(),started=deferred();
    s.next(()=>{started.resolve();return pending.promise;});
    const running=s.refresh();
    await started.promise;
    await s.api.clearCache(s.b.key);
    await running;
    const status=s.b.status;
    if(current)s.b.backoff=TODAY+current;
    pending.reject({code,delay});
    await tick();
    assert.equal(s.b.backoff,TODAY+expected);
    assert.equal(s.b.status,status);
    assertCleared(s);
    assert.deepEqual(s.writes,[s.file]);
  });
}

test('обычная поздняя ошибка не меняет состояние после очистки',{timeout:2000},async()=>{
  const s=setup();
  await s.refresh();
  const pending=deferred(),started=deferred();
  s.next(()=>{started.resolve();return pending.promise;});
  const running=s.refresh();
  await started.promise;
  await s.api.clearCache(s.b.key);
  await running;
  const status=s.b.status,rows=s.b.rows,files=[...s.files];
  pending.reject({code:'Authentication'});
  await tick();
  assert.equal(s.b.status,status);
  assert.equal(s.b.rows,rows);
  assert.equal(s.b.backoff,0);
  assert.equal(s.b.authBlocked,false);
  assertCleared(s);
  assert.deepEqual([...s.files],files);
  assert.deepEqual(s.writes,[s.file]);
});

test('перегрузка без отмены сохраняет прежнюю задержку и статус',async()=>{
  const s=setup();
  await s.refresh();
  const rows=s.b.rows,cache=s.files.get(s.file);
  s.next(async()=>{throw {code:'ErrorServerBusy',delay:0};});
  await s.refresh();
  assert.equal(s.b.backoff,TODAY+60000);
  assert.equal(s.b.status,'Ошибка: ErrorServerBusy');
  assert.equal(s.b.rows,rows);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.files.get(s.file),cache);
  assert.deepEqual(s.writes,[s.file]);
});

for(const duringRemoval of [false,true]){
  const when=duringRemoval?'во время удаления файла':'после завершения очистки';
  test('restore: устаревшая копия не публикуется '+when,{timeout:2000},async()=>{
    const s=setup();
    await s.refresh();
    const snapshot={...s.files.get(s.file),at:TODAY-DAY,rows:result('stale==').rows};
    s.files.set(s.file,snapshot);
    const readStarted=deferred(),readPending=deferred(),removeStarted=deferred(),removePending=deferred();
    s.io.readJSON=async file=>{const data=s.files.get(file);readStarted.resolve();await readPending.promise;return data;};
    const remove=s.io.remove;
    if(duringRemoval)s.io.remove=async file=>{removeStarted.resolve();await removePending.promise;await remove(file);};
    const restoring=s.api.restore(s.b);
    await readStarted.promise;
    const clearing=s.api.clearCache(s.b.key);
    if(duringRemoval)await removeStarted.promise;else await clearing;
    readPending.resolve();
    await restoring;
    if(duringRemoval){
      assert.equal(s.b.rows[0]?.id,'first==');
      assert.deepEqual(Object.keys(s.b.c.mItems),['ews:first==']);
      assert.equal(s.b.sync.syncState,'first==');
      assert.equal(s.files.get(s.file),snapshot);
      removePending.resolve();
      await clearing;
    }
    assertCleared(s);
    assert.deepEqual(s.writes,[s.file]);
  });
}

test('forgetLocal: сбой удаления журнала не отменяет очистку копии',{timeout:2000},async()=>{
  const s=setup();
  await s.refresh();
  const journal=s.api.journalFile(s.b),data={version:1,owner:s.b.hash,entries:{}};
  s.files.set(journal,data);
  const error=new Error('не удалось удалить журнал'),remove=s.io.remove;
  s.io.remove=async file=>{
    if(file===journal){assertCleared(s);throw error;}
    await remove(file);
  };
  await assert.rejects(s.api.forgetLocal(s.b.key),err=>err===error);
  assertCleared(s);
  assert.equal(s.files.get(journal),data);
  assert.deepEqual(s.writes,[s.file]);
});

test('очистка из снимка не ждёт саму себя',{timeout:2000},async()=>{
  const s=setup();
  await s.refresh();
  const cleared=deferred();
  s.next(async()=>{
    await s.api.clearCache(s.b.key);
    cleared.resolve();
    return result('stale==');
  });
  await s.refresh();
  await cleared.promise;
  await tick();
  assertCleared(s);
  assert.deepEqual(s.writes,[s.file]);
});

test('очистка удаляет снимок после уже начатой записи',{timeout:2000},async()=>{
  const s=setup();
  const pending=deferred(),started=deferred(),write=s.io.write;
  s.io.write=async(...args)=>{started.resolve();await pending.promise;await write(...args);};
  const running=s.refresh();
  await started.promise;
  let cleared=false;
  const clear=s.api.clearCache(s.b.key).then(()=>{cleared=true;});
  await tick();
  assert.equal(cleared,false);
  pending.resolve();
  await Promise.all([clear,running]);
  assertCleared(s);
});

test('остановка сбрасывает курсоры всех привязок',async()=>{
  const s=setup();
  await s.refresh();
  const other={sync:cursor('other==')};
  s.api.bindings.set('other',other);
  s.api.onShutdown(true);
  for(const b of [s.b,other]){
    assert.equal(b.dead,true);
    assert.equal(b.sync,undefined);
  }
});

test('после очистки новое обновление сохраняет только новый курсор',{timeout:2000},async()=>{
  const s=setup();
  await s.refresh();
  const pending=deferred(),started=deferred();
  s.next(()=>{started.resolve();return pending.promise;});
  const running=s.refresh();
  await started.promise;
  await s.api.clearCache(s.b.key);
  s.next(()=>result('new=='));
  await s.refresh();
  pending.resolve(result('stale=='));
  await running;
  await tick();
  assert.equal(s.calls.length,3);
  assert.equal(s.calls[2].previousSync,undefined);
  assert.equal(s.calls[2].previous.length,0);
  assert.deepEqual(Array.from(s.api.bindings.values(),b=>({...b.sync})),[cursor('new==')]);
  assert.deepEqual(Object.keys(s.b.c.mItems),['ews:new==']);
  assert.deepEqual(s.files.get(s.file).rows,result('new==').rows);
  assert.deepEqual(s.writes,[s.file,s.file]);
});

test('наблюдатель отключает привязку при публикации снимка',async()=>{
  const {api,b,refresh}=setup(),rows=b.rows;
  b.c.observers.notify=name=>{if(name==='onAddItem')api.detach(b.key,b.c);};
  await refresh();
  assert.equal(b.dead,true);
  assert.equal(api.bindings.has(b.key),false);
  assert.deepEqual(Object.keys(b.c.mItems),[]);
  assert.equal(b.rows,rows);
  assert.equal(b.last,0);
  assert.equal(b.coverage,undefined);
  assert.equal(b.folder,undefined);
  assert.equal(b.sync,undefined);
});

for(const [when,invalidate] of [
  ['закрытии API',({api})=>{api.closed=true;}],
  ['замене привязки',({api,b})=>{api.bindings.set(b.key,{...b});}]
]){
  test('снимок не сохраняется при '+when+' из наблюдателя',async()=>{
    const s=setup(),rows=s.b.rows;
    s.b.c.observers.notify=name=>{if(name==='onLoad')invalidate(s);};
    await s.refresh();
    assert.equal(s.b.rows,rows);
    assert.equal(s.b.last,0);
    assert.equal(s.b.coverage,undefined);
    assert.equal(s.b.folder,undefined);
    assert.equal(s.b.sync,undefined);
  });
}

test('ошибка startBatch передаётся без вызова endBatch',()=>{
  const {b,publish}=setup(),calls=[],error=new Error('startBatch');
  b.c.startBatch=()=>{calls.push('startBatch');throw error;};
  b.c.endBatch=()=>{calls.push('endBatch');};
  b.c.observers.notify=name=>{calls.push(name);};
  assert.throws(()=>publish(b.c,{item:{}}),err=>err===error);
  assert.deepEqual(calls,['startBatch']);
  assert.deepEqual(Object.keys(b.c.mItems),[]);
});

for(const failBody of [true,false]){
  test(failBody?'ошибка endBatch не скрывает сбой публикации':'ошибка endBatch передаётся после успешной публикации элементов',()=>{
    const {b,publish}=setup(),calls=[],bodyError=new Error('onAddItem'),endError=new Error('endBatch');
    b.c.startBatch=()=>{calls.push('startBatch');};
    b.c.endBatch=()=>{calls.push('endBatch');throw endError;};
    b.c.observers.notify=name=>{calls.push(name);if(failBody)throw bodyError;};
    assert.throws(()=>publish(b.c,{item:{}}),err=>err===(failBody?bodyError:endError));
    assert.deepEqual(calls,['startBatch','onAddItem','endBatch']);
  });
}

test('публикация сохраняет порядок и аргументы уведомлений',()=>{
  const {b,publish}=setup(),calls=[],removed={},previous={icalString:'old'},updated={icalString:'new'},same={icalString:'same'},added={};
  b.c.superCalendar={};
  b.c.mItems=new Map(Object.entries({removed,updated:previous,same}));
  b.c.startBatch=()=>{calls.push(['startBatch']);};
  b.c.endBatch=()=>{calls.push(['endBatch']);};
  b.c.observers.notify=(name,args)=>{calls.push([name,...args]);};
  publish(b.c,{added,updated,same:{...same}});
  assert.deepEqual(calls,[['startBatch'],['onDeleteItem',removed],['onAddItem',added],
    ['onModifyItem',updated,previous],['endBatch'],['onLoad',b.c.superCalendar]]);
});

test('forgetOrphan: подключение ящика в очереди защищает его файл',{timeout:2000},async()=>{
  const s=setup(),pending=deferred(),cache={schema:2,owner:s.b.hash,rows:[]};
  s.api.bindings.clear();
  s.files.set(s.file,cache);
  s.api.queueCache(s.b.hash,()=>pending.promise);
  const forgetting=s.api.forgetOrphan(s.b.hash+'.json');
  await tick();
  s.api.bindings.set('подключённый ящик',{...s.b,key:'подключённый ящик'});
  pending.resolve();
  await assert.rejects(forgetting,ExtensionError);
  assert.equal(s.files.get(s.file),cache);
});

for(const method of ['clearCache','forgetLocal']){
  test(method+': очистка в очереди не удаляет файлы новой привязки',{timeout:2000},async()=>{
    const s=setup(),pending=deferred(),cache={schema:2,owner:s.b.hash,rows:[]};
    const journal=s.api.journalFile(s.b),data={version:1,owner:s.b.hash,entries:{}};
    s.files.set(journal,data);
    s.api.queueCache(s.b.hash,()=>pending.promise);
    const clearing=s.api[method](s.b.key);
    await tick();
    s.api.bindings.set(s.b.key,{...s.b});
    s.files.set(s.file,cache);
    pending.resolve();
    await assert.rejects(clearing,ExtensionError);
    assert.equal(s.files.get(s.file),cache);
    assert.equal(s.files.get(journal),data);
  });
}

test('forgetLocal: смена привязки после удаления копии защищает новый журнал',{timeout:2000},async()=>{
  const s=setup(),remove=s.io.remove;
  const journal=s.api.journalFile(s.b),data={version:1,owner:s.b.hash,entries:{}};
  await s.refresh();
  s.io.remove=async file=>{
    await remove(file);
    if(file===s.file){s.api.bindings.set(s.b.key,{...s.b});s.files.set(journal,data);}
  };
  await assert.rejects(s.api.forgetLocal(s.b.key),ExtensionError);
  assert.equal(s.files.get(journal),data);
});

test('запросы обновления во время очистки объединяются до конца последней очистки',{timeout:2000},async()=>{
  const s=setup(),pending=[deferred(),deferred()],started=[deferred(),deferred()],remove=s.io.remove;
  let index=0;
  s.io.remove=async file=>{const i=index++;started[i].resolve();await pending[i].promise;await remove(file);};
  const first=s.api.clearCache(s.b.key),last=s.api.clearCache(s.b.key);
  await started[0].promise;
  await Promise.all([s.refresh(),s.refresh()]);
  pending[0].resolve();
  await first;
  await started[1].promise;
  assert.equal(s.calls.length,0);
  await s.refresh();
  pending[1].resolve();
  await last;
  await tick();
  assert.equal(s.calls.length,1);
  assert.deepEqual(s.writes,[s.file]);
});

test('очистка из снимка с отложенным обновлением завершается без взаимной блокировки',{timeout:2000},async()=>{
  const s=setup(),cleared=deferred(),remove=s.io.remove;
  s.io.remove=async file=>{await s.api.syncFor(s.b.key);await remove(file);};
  s.next(async()=>{
    s.next(async()=>{await cleared.promise;return result('new==');});
    await s.api.clearCache(s.b.key);
    cleared.resolve();
    return result('stale==');
  });
  await s.refresh();
  await cleared.promise;
  await tick();
  assert.equal(s.calls.length,2);
  assert.equal(s.files.get(s.file)?.rows[0].id,'new==');
  assert.deepEqual(s.writes,[s.file]);
});
