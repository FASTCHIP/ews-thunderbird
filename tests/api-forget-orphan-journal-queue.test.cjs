const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {createContext,runInContext}=require('node:vm');

const HASH='a'.repeat(64), SIG='b'.repeat(64), NEW_SIG='c'.repeat(64);
const DIR='/profile/ews-calendar-reader', NAME=HASH+'.sendlog', CACHE_NAME=HASH+'.json';
const JOURNAL=DIR+'/'+NAME, CACHE=DIR+'/'+CACHE_NAME;
const PENDING={[SIG]:{state:'pending',at:1}};
const CONNECTED='Файл принадлежит подключённому ящику: удалите данные через строку ящика, чтобы обновить и календарь.';
const sources=['meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js']
  .map(name=>{const filename='xpi/'+name;return [readFileSync(filename,'utf8'),{filename}];});
class ExtensionError extends Error{}

function deferred(){let release;const promise=new Promise(resolve=>{release=resolve;});return {promise,release};}

function setup({entries=PENDING,afterWrite}={}){
  const files=new Map([[JOURNAL,JSON.stringify({version:1,owner:HASH,entries})],[CACHE,'{}']]);
  const calls=[];
  const ctx=createContext({
    MeetingWire:{},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{
      async exists(path){return files.has(path);},
      async stat(path){return {size:Buffer.byteLength(files.get(path))};},
      async readJSON(path){return JSON.parse(files.get(path));},
      async write(path,bytes){
        calls.push(['write',path]);
        files.set(path,Buffer.from(bytes).toString('utf8'));
        await afterWrite?.();
        calls.push(['written',path]);
      },
      async remove(path){calls.push(['remove',path]);files.delete(path);},
    },
  });
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const box={key:'mailbox',hash:HASH};
  const api=Object.assign(new ctx.ewsReader(),{cacheDir:DIR,cacheQueues:new Map(),bindings:new Map()});
  const ctl=api.meet=new ctx.OccurrenceController({
    readJournal:b=>api.readJournal(b),saveJournal:(b,next)=>api.saveJournal(b,next),
  });
  return {api,ctl,box,files,calls};
}

test('forgetOrphan: .sendlog ждёт запись и захватывает кэш после очереди журнала',async()=>{
  const gate=deferred();
  const {api,ctl,box,files,calls}=setup({entries:{},afterWrite:()=>gate.promise});
  const writing=ctl.store(box,SIG,PENDING[SIG]);
  await nextTurn();
  const forgetting=api.forgetOrphan(NAME,{force:true});
  const results=Promise.all([writing,forgetting]);
  await nextTurn();
  const waiting={calls:[...calls],exists:files.has(JOURNAL),cacheQueued:api.cacheQueues.has(HASH)};
  gate.release();
  const [,result]=await results;
  assert.deepEqual(waiting,{calls:[['write',JOURNAL]],exists:true,cacheQueued:false});
  assert.deepEqual(calls,[['write',JOURNAL],['written',JOURNAL],['remove',JOURNAL]]);
  assert.deepEqual(structuredClone(result),{removed:[JOURNAL],pending:1,unverified:0});
  assert.equal(files.has(JOURNAL),false);
});

test('forgetOrphan: после снятия привязки откат occWriteChecked предшествует удалению',async()=>{
  const gate=deferred();
  const {api,ctl,box,files,calls}=setup({afterWrite:()=>gate.promise});
  api.bindings.set(box.key,box);
  const detached=new Error('Привязка снята');
  const rolledBack=assert.rejects(ctl.occWriteChecked(box,entries=>{
    delete entries[SIG];
    entries[NEW_SIG]={state:'pending',at:2};
  },()=>{if(api.bindings.get(box.key)!==box)throw detached;}),error=>error===detached);
  await nextTurn();
  assert.deepEqual(calls,[['write',JOURNAL]]);
  assert.deepEqual(JSON.parse(files.get(JOURNAL)).entries,{[NEW_SIG]:{state:'pending',at:2}});
  api.bindings.delete(box.key);
  const forgetting=api.forgetOrphan(NAME,{force:true});
  const results=Promise.all([rolledBack,forgetting]);
  await nextTurn();
  gate.release();
  const [,result]=await results;
  assert.deepEqual(calls,[
    ['write',JOURNAL],['written',JOURNAL],['write',JOURNAL],['written',JOURNAL],['remove',JOURNAL],
  ]);
  assert.deepEqual([...result.removed],[JOURNAL]);
  assert.equal(files.has(JOURNAL),false);
});

test('forgetOrphan: .json ждёт очередь кэша, но не ждёт очередь журнала',async()=>{
  const journalGate=deferred(),cacheGate=deferred();
  const {api,ctl,files,calls}=setup();
  const journal=ctl.withJournalQueue(HASH,()=>journalGate.promise);
  const cache=api.queueCache(HASH,()=>cacheGate.promise);
  let removed;
  const forgetting=api.forgetOrphan(CACHE_NAME).then(result=>{removed=[...result.removed];});
  const results=Promise.all([journal,cache,forgetting]);
  await nextTurn();
  const duringCache=[...calls];
  cacheGate.release();
  await nextTurn();
  const duringJournal={removed,calls:[...calls],exists:files.has(CACHE)};
  journalGate.release();
  await results;
  assert.deepEqual(duringCache,[]);
  assert.deepEqual(duringJournal,{removed:[CACHE],calls:[['remove',CACHE]],exists:false});
  assert.equal(files.has(JOURNAL),true);
});

test('forgetOrphan: живая привязка даёт прежний отказ даже с force',async()=>{
  const {api,box,files,calls}=setup();
  api.bindings.set(box.key,box);
  await assert.rejects(api.forgetOrphan(NAME,{force:true}),{message:CONNECTED});
  assert.equal(files.has(JOURNAL),true);
  assert.deepEqual(calls,[]);
});

test('forgetOrphan: привязка повторно проверяется внутри очереди кэша',async()=>{
  const gate=deferred();
  const {api,box,files,calls}=setup();
  const cache=api.queueCache(HASH,()=>gate.promise);
  const refused=assert.rejects(api.forgetOrphan(NAME,{force:true}),{message:CONNECTED});
  await nextTurn();
  api.bindings.set(box.key,box);
  gate.release();
  await Promise.all([cache,refused]);
  assert.equal(files.has(JOURNAL),true);
  assert.deepEqual(calls,[]);
});

test('forgetOrphan: незавершённая операция даёт прежний отказ без force',async()=>{
  const {api,files,calls}=setup();
  await assert.rejects(api.forgetOrphan(NAME),{
    message:'Журнал содержит незавершённые операции: 1. Повтор без подтверждения запрещён.',
  });
  assert.deepEqual(JSON.parse(files.get(JOURNAL)).entries,PENDING);
  assert.deepEqual(calls,[]);
});

test('forgetOrphan: отсутствие метода очереди не мешает удалению .sendlog',async()=>{
  const {api,files,calls}=setup();
  api.meet={};
  const result=await api.forgetOrphan(NAME,{force:true});
  assert.deepEqual(structuredClone(result),{removed:[JOURNAL],pending:1,unverified:0});
  assert.deepEqual(calls,[['remove',JOURNAL]]);
  assert.equal(files.has(JOURNAL),false);
});
