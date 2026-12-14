'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {AsyncLocalStorage}=require('node:async_hooks');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(){
  const box=key=>({key,hash:key,ready:true,c:{getProperty:()=>false}});
  const a=box('a'),b=box('b'),entries=new Map(),reads=[],soap=[];
  const queueScope=new AsyncLocalStorage(),tasks=new Map(),counts=new Map();
  let order=0;
  function taskAt(hash,index){
    if(!tasks.has(hash))tasks.set(hash,[]);
    const slots=tasks.get(hash);
    return slots[index]??={hash,active:false,queued:deferred(),entered:deferred()};
  }
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const ctx=createContext({MeetingWire:{},Ews:{Fault}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===a.key?a:key===b.key?b:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,
    session:()=>'current',hash:value=>value,
    async readJournal(box){
      const marker=queueScope.getStore();
      reads.push({hash:box.hash,marker:marker?.active?marker:undefined,order:++order});
      return structuredClone(entries.get(box.hash)||{});
    },
    async saveJournal(box,value){entries.set(box.hash,structuredClone(value));},
    async call(_box,_auth,op){soap.push(op);assert.fail('Неожиданный вызов SOAP: '+op);},
  });
  const withJournalQueue=ctl.withJournalQueue.bind(ctl);
  ctl.withJournalQueue=(hash,op)=>{
    const index=counts.get(hash)||0,marker=taskAt(hash,index);
    counts.set(hash,index+1);
    const job=withJournalQueue(hash,async()=>{
      marker.active=true;
      marker.start=++order;
      marker.entered.resolve();
      try{return await queueScope.run(marker,op);}
      finally{marker.active=false;marker.end=++order;}
    });
    marker.queued.resolve();
    return job;
  };
  const p={key:a.key,binding:a,kind:'occurrence',id:'master',ck:'mk',index:1,folder:'calendar',
    occId:'occ',occCk:'ok',recurrenceId:'2030-10-25T09:00:00.000Z',audience:'SendToNone',
    change:{start:'2030-10-25T10:00:00.000Z',end:'2030-10-25T10:30:00.000Z'}};
  const alias=ctl.guard(a,p.id,p.index),sig=ctl.sig(a,p.id,p.ck,p.index,p.change,p.audience);
  const pending={[alias]:{state:'pending',sig,occId:p.occId,occCk:p.occCk,
    recurrenceId:p.recurrenceId,folder:p.folder,session:'previous'}};
  return {ctl,a,b,p,sig,pending,reads,soap,taskAt};
}

function barrier(t,ctl,box,value){
  const release=deferred();
  t.after(release.resolve);
  return {release:release.resolve,start:()=>ctl.withJournalQueue(box.hash,async()=>{
    await release.promise;
    await ctl.h.saveJournal(box,value);
  })};
}

function assertAliasRead(read,task){
  assert.equal(read.hash,task.hash,'alias читается для своего hash');
  assert.equal(read.marker,task,'alias читается с маркером своей активной задачи');
  assert.ok(task.start<read.order&&read.order<task.end,'чтение alias между входом и выходом задачи');
}

// Мутации для отдельной копии occurrence-controller.js:
// 1. Оставить await пустой задачи withJournalQueue, а readJournal(alias) вынести после него.
//    assert.equal(read.marker,task) падает: чтение уже вне активной задачи.
// 2. Отложить постановку задачи чтения alias (добавить await setImmediate из
//    node:timers/promises перед withJournalQueue в VM). Здесь ни один assert не
//    ломается: следующая задача ждёт сигнала постановки alias. В старом тесте
//    она может обогнать alias и сломать финальный assert.deepEqual(events,...).

test('alias читается в своей задаче до следующей; прямое чтение не ждёт',{timeout:2000},async t=>{
  const {ctl,a,p,sig,pending,reads,soap,taskAt}=setup();
  const [receipt,writer,alias,following]=[0,1,2,3].map(i=>taskAt(a.hash,i));
  const gate=barrier(t,ctl,a,pending),get=ctl.get.bind(ctl);
  let blocked,next;
  ctl.get=(box,key,check)=>{
    assert.equal(box,a);
    assert.equal(key,sig);
    const result=get(box,key,check);
    // get(sig) занимает очередь. Запись должна вклиниться между ним и alias.
    blocked=gate.start();
    return result;
  };
  const outcome=assert.rejects(ctl.occSubmit(p),{code:'OccurrenceUncertain'});
  const premature=outcome.then(()=>assert.fail('occSubmit завершился до входа задачи alias'));
  try{
    await Promise.race([writer.entered.promise,premature]);
    assert.deepEqual(await ctl.h.readJournal(a),{},'прямое чтение видит снимок до записи');
    await Promise.race([alias.queued.promise,premature]);
    assert.equal(alias.start,undefined,'задача alias ждёт запись своего hash');
    assert.equal(reads.length,2,'до записи прочитаны только квитанция и прямой снимок');
    assert.equal(reads[0].marker,receipt);
    assert.equal(reads[1].marker,undefined,'прямое чтение вне очереди');
    next=ctl.withJournalQueue(a.hash,()=>{});
  }finally{gate.release();}
  await Promise.race([alias.entered.promise,premature]);
  await Promise.all([blocked,outcome,next]);
  assert.equal(reads.length,3);
  assert.ok(reads[1].order<writer.end&&writer.end<alias.start);
  assertAliasRead(reads[2],alias);
  assert.ok(reads[2].order<following.start,'следующая задача не обгоняет чтение alias');
  assert.deepEqual(soap,[]);
});

test('задача чужого hash не блокирует чтение alias',{timeout:2000},async t=>{
  const {ctl,a,b,p,pending,reads,soap,taskAt}=setup();
  const writer=taskAt(b.hash,0),receipt=taskAt(a.hash,0),alias=taskAt(a.hash,1);
  await ctl.h.saveJournal(a,pending);
  const gate=barrier(t,ctl,b,{}),blocked=gate.start();
  try{
    await writer.entered.promise;
    await assert.rejects(ctl.occSubmit(p),{code:'OccurrenceUncertain'});
    assert.equal(writer.end,undefined,'чужая задача всё ещё удерживает очередь');
    assert.equal(reads.length,2);
    assert.equal(reads[0].marker,receipt);
    assertAliasRead(reads[1],alias);
    assert.deepEqual(soap,[]);
  }finally{gate.release();}
  await blocked;
});
