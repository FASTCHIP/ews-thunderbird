const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), SIG='b'.repeat(64);
const PENDING='Журнал содержит незавершённые операции: 1. Повтор без подтверждения запрещён.';
const pending={[SIG]:{state:'pending',at:1}};
class ExtensionError extends Error{}
class Fault extends Error{constructor(code){super(code);this.code=code;}}
const MeetingController=runInNewContext(readFileSync('xpi/meeting-controller.js','utf8')+'\nMeetingController',
  {MeetingWire:{},Ews:{Fault}},{filename:'xpi/meeting-controller.js'});

function deferred(){let release;const promise=new Promise(resolve=>{release=resolve;});return {promise,release};}

function setup({entries=pending,version=1,readError,removeError}={}){
  const cacheDir='/profile/ews-calendar-reader';
  const cache=cacheDir+'/'+HASH+'.json',journal=cacheDir+'/'+HASH+'.sendlog';
  const files=new Map([[cache,'{}'],[journal,JSON.stringify({version,owner:HASH,entries})]]);
  const removes=[];
  const IOUtils={
    exists:async path=>files.has(path),
    stat:async path=>({size:Buffer.byteLength(files.get(path))}),
    readJSON:async path=>{if(path===journal&&readError)throw readError;return JSON.parse(files.get(path));},
    remove:async path=>{removes.push(path);if(path===journal&&removeError)throw removeError;files.delete(path);},
  };
  const Api=runInNewContext(apiSource+'\nthis.ewsReader',{
    IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}}})},
  },{filename:'xpi/api.js'});
  const b={hash:HASH,key:'ews-reader://mailbox/'+HASH,
    c:{mItems:Object.create(null),startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(new Api(),{cacheDir,cacheQueues:new Map(),closed:false,
    bindings:new Map([[b.key,b]]),E:{Fault},meet:{}});
  return {api,b,cache,journal,files,removes};
}

test('forgetLocal ждёт очередь журнала и отказывает внутри неё без force',async()=>{
  const {api,b,files,removes}=setup();
  const before=new Map(files),gate=deferred(),calls=[];
  const readJournal=api.readJournal.bind(api);
  api.readJournal=(...args)=>{calls.push('read');return readJournal(...args);};
  let refused;
  api.meet.withJournalQueue=async(hash,op)=>{
    calls.push(['queue',hash]);
    await gate.promise;
    try{return await op();}catch(e){refused=e;throw e;}
  };
  let error;
  const forgetting=api.forgetLocal(b.key).catch(e=>{error=e;});
  await nextTurn();
  const waiting=[...calls];
  gate.release();
  await forgetting;
  assert.deepEqual(waiting,[['queue',b.hash]]);
  assert.deepEqual(calls,[['queue',b.hash],'read']);
  assert.ok(error instanceof ExtensionError);
  assert.equal(error.message,PENDING);
  assert.equal(refused,error);
  assert.deepEqual(removes,[]);
  assert.deepEqual(files,before);
});

for(const [name,opts,message,counts] of [
  ['незавершённая операция',{},PENDING,[1,0]],
  ['непроверенная отправка',{entries:{[SIG]:{state:'sent',at:1}}},PENDING,[0,1]],
  ['повреждённый журнал',{version:2},'Журнал отправки повреждён: удаление требует подтверждения.',[0,0]],
  ['сбой чтения',{readError:new Error('I/O')},'Журнал отправки не удалось прочитать: удаление требует подтверждения.',[0,0]],
]){
  test('forgetLocal без метода очереди: '+name,async()=>{
    const {api,b,cache,journal,files,removes}=setup(opts);
    const before=new Map(files);
    await assert.rejects(api.forgetLocal(b.key),{message});
    assert.deepEqual(removes,[]);
    assert.deepEqual(files,before);
    const result=await api.forgetLocal(b.key,{force:true});
    assert.deepEqual(structuredClone(result),{removed:[cache,journal],kept:[],pending:counts[0],unverified:counts[1]});
    assert.deepEqual(removes,[cache,journal]);
    assert.equal(files.size,0);
  });
}

test('MeetingController: внешняя операция и journal ждут друг друга по хешу',async()=>{
  const b={hash:HASH},outerGate=deferred(),writeGate=deferred(),calls=[];
  const ctl=new MeetingController({
    readJournal:async box=>{
      assert.equal(box,b);calls.push('read');
      return {unfinished:{state:'pending',at:1},old:{state:'sent',at:1}};
    },
    saveJournal:async(box,entries)=>{
      assert.equal(box,b);assert.deepEqual(Object.keys(entries),['unfinished']);
      calls.push('write');await writeGate.promise;calls.push('written');
    },
  });
  const first=ctl.withJournalQueue(b.hash,async()=>{
    calls.push('first');await outerGate.promise;calls.push('first done');
  });
  const middle=ctl.journal(b,()=>{calls.push('journal');return {write:true,value:'saved'};});
  const last=ctl.withJournalQueue(b.hash,()=>calls.push('last'));
  const results=Promise.all([first,middle,last]);
  await nextTurn();
  const beforeRead=[...calls];
  outerGate.release();
  await nextTurn();
  const beforeWrite=[...calls];
  writeGate.release();
  assert.equal((await results)[1],'saved');
  assert.deepEqual(beforeRead,['first']);
  assert.deepEqual(beforeWrite,['first','first done','read','journal','write']);
  assert.deepEqual(calls,[...beforeWrite,'written','last']);
});

test('forgetLocal: сбой удаления журнала пробрасывается и освобождает очередь',async()=>{
  const failure=new Error('I/O: remove');
  const {api,b,cache,journal,files,removes}=setup({removeError:failure});
  const ctl=api.meet=new MeetingController({readJournal:box=>api.readJournal(box)});
  const rejected=assert.rejects(api.forgetLocal(b.key,{force:true}),e=>e===failure);
  const next=ctl.journal(b,entries=>{
    assert.deepEqual(removes,[cache,journal]);
    assert.equal(files.has(cache),false);
    return {value:entries[SIG]};
  });
  const [,entry]=await Promise.all([rejected,next]);
  assert.deepEqual(structuredClone(entry),pending[SIG]);
  assert.equal(ctl.journalQueues.has(b.hash),false);
});
