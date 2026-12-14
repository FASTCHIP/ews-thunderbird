'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const hash='a'.repeat(64),cacheDir='cache';
const snapshotPath=cacheDir+'/'+hash+'.json',journalPath=cacheDir+'/'+hash+'.sendlog';
const journal=JSON.stringify({version:1,owner:hash,entries:{['b'.repeat(64)]:{state:'pending',at:10}}});
const success='Локальная копия очищена';
const unavailable='Календарь недоступен или ящик отключён.';
class ExtensionError extends Error{}

function setup({dead=false,removeError}={}){
  const rows=[{id:'event',title:'Встреча'}],last=20;
  const snapshot=JSON.stringify({schema:2,owner:hash,at:last,rows});
  const files=new Map([[snapshotPath,snapshot],[journalPath,journal]]),events=[];
  const {ewsReader:Api}=runInNewContext(source+'\n;this',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{prompt:{confirm(){events.push(['confirm']);return false;}}},
    IOUtils:{
      async exists(path){events.push(['exists',path]);return files.has(path);},
      async stat(path){events.push(['stat',path]);return {size:Buffer.byteLength(files.get(path))};},
      async readJSON(path){events.push(['readJSON',path]);return JSON.parse(files.get(path));},
      async remove(path){
        events.push(['remove',path]);
        if(path===snapshotPath&&removeError)throw removeError;
        files.delete(path);
      }
    }
  },{filename:'xpi/api.js'});
  const api=Object.create(Api.prototype);
  const b={key:'binding',hash,dead,rows,last,sync:{syncState:'cursor'},coverage:{from:10,to:30},
    status:'Последняя копия',c:{mItems:{'ews:event':{id:'ews:event'}},startBatch(){},endBatch(){},observers:{notify(){}}}};
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir});
  return {api,b,events,files,snapshot};
}

test('clearCache: незавершённая операция не требует чтения журнала или подтверждения',async()=>{
  const {api,b,events,files}=setup();
  await api.clearCache(b.key);
  assert.deepEqual(events,[['remove',snapshotPath]]);
  assert.deepEqual([...files],[[journalPath,journal]]);
});

test('clearCache: сбрасывает состояние привязки и публикует пустой календарь',async()=>{
  const {api,b}=setup();
  await api.clearCache(b.key);
  assert.ok(Array.isArray(b.rows));
  assert.equal(b.rows.length,0);
  assert.equal(b.sync,undefined);
  assert.equal(b.last,0);
  assert.equal(b.coverage,null);
  assert.equal(b.status,success);
  assert.deepEqual(Object.keys(b.c.mItems),[]);
});

for(const [label,dead] of [['мёртвая привязка',true],['отсутствующий ключ',false]]){
  test(`clearCache: ${label} — ошибка без удаления`,async()=>{
    const {api,b,events,files,snapshot}=setup({dead});
    await assert.rejects(api.clearCache(dead?b.key:'missing'),{message:unavailable});
    assert.deepEqual(events,[]);
    assert.deepEqual([...files],[[snapshotPath,snapshot],[journalPath,journal]]);
  });
}

test('clearCache: ошибка удаления снимка пробрасывается, журнал и статус не меняются',async()=>{
  const removeError=new Error('Не удалось удалить снимок');
  const {api,b,events,files,snapshot}=setup({removeError});
  const status=b.status;
  await assert.rejects(api.clearCache(b.key),err=>err===removeError);
  assert.equal(b.status,status);
  assert.deepEqual(events,[['remove',snapshotPath]]);
  assert.deepEqual([...files],[[snapshotPath,snapshot],[journalPath,journal]]);
});

test('clearCache: удаление начинается после завершения активной синхронизации',async()=>{
  const {api,b,events,files}=setup();
  let finishSync;
  b.running=new Promise(resolve=>{finishSync=resolve;}).then(()=>{events.push(['sync:done']);});
  const clearing=api.clearCache(b.key);
  await Promise.all([clearing,(async()=>{
    try{
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(events,[]);
      assert.equal(files.has(snapshotPath),true);
    }finally{finishSync();}
  })()]);
  assert.deepEqual(events,[['sync:done'],['remove',snapshotPath]]);
});
