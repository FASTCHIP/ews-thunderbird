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
  const a=box('a'),b=box('b'),entries=new Map(),events=[],readScopes=[];
  const queueScope=new AsyncLocalStorage(),tasks=new Map(),counts=new Map();
  function taskAt(hash,index){
    if(!tasks.has(hash))tasks.set(hash,[]);
    const slots=tasks.get(hash);
    return slots[index]??={hash,active:false,entered:false,queued:deferred()};
  }
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const ctx=createContext({MeetingWire:{},Ews:{Fault}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===a.key?a:key===b.key?b:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,
    session:()=>'current',hash:value=>value,
    async readJournal(box){
      const task=queueScope.getStore();
      readScopes.push(task?.active?task.hash:undefined);
      events.push('read:'+box.hash);
      return structuredClone(entries.get(box.hash)||{});
    },
    async saveJournal(box,value){entries.set(box.hash,structuredClone(value));},
    async call(_box,_auth,op){assert.fail('Неожиданный вызов SOAP: '+op);},
  });
  const withJournalQueue=ctl.withJournalQueue.bind(ctl);
  ctl.withJournalQueue=(hash,op)=>{
    const index=counts.get(hash)||0,task=taskAt(hash,index);
    counts.set(hash,index+1);
    const job=withJournalQueue(hash,async()=>{
      // Маркер принадлежит именно вызову задачи, а не просто занятому hash.
      task.entered=task.active=true;
      try{return await queueScope.run(task,op);}
      finally{task.active=false;}
    });
    task.queued.resolve();
    return job;
  };
  // Готовая команда предпросмотра: проверяем только участок occSubmit до SOAP.
  const p={key:a.key,binding:a,kind:'occurrence',id:'master',ck:'mk',index:1,folder:'calendar',
    occId:'occ',occCk:'ok',recurrenceId:'2030-10-25T09:00:00.000Z',audience:'SendToNone',
    change:{start:'2030-10-25T10:00:00.000Z',end:'2030-10-25T10:30:00.000Z'}};
  const alias=ctl.guard(a,p.id,p.index),sig=ctl.sig(a,p.id,p.ck,p.index,p.change,p.audience);
  // Совпадающий pending из прошлого сеанса даёт OccurrenceUncertain до любого SOAP.
  const pending={[alias]:{state:'pending',sig,occId:p.occId,occCk:p.occCk,
    recurrenceId:p.recurrenceId,folder:p.folder,session:'previous'}};
  return {ctl,a,b,p,sig,pending,events,readScopes,taskAt};
}

function barrier(t,h,box,value){
  const started=deferred(),release=deferred();
  let job;
  t.after(async()=>{release.resolve();await job;});
  return {started:started.promise,release:release.resolve,
    start(){
      job=h.ctl.withJournalQueue(box.hash,async()=>{
        h.events.push('start:'+box.hash);
        started.resolve();
        await release.promise;
        await h.ctl.h.saveJournal(box,value);
        h.events.push('commit:'+box.hash);
      });
      return job;
    }};
}

// Мутация: дождаться пустой задачи withJournalQueue, а readJournal для alias
// вынести после неё. assert.equal(readScopes[2],a.hash) упадёт: активного
// маркера у чтения уже нет, даже если оно видит записанный pending.
test('сырое чтение alias ждёт очередь своего hash, прямое чтение — нет',{timeout:2000},async t=>{
  const h=setup(),{ctl,a,p,events,readScopes,taskAt}=h;
  // В очереди своего hash перед alias стоят get(sig) и запись из gate.
  const aliasTask=taskAt(a.hash,2);
  const gate=barrier(t,h,a,h.pending);
  const get=ctl.get.bind(ctl);
  let blocked;
  ctl.get=(box,key,check)=>{
    assert.equal(box,a);
    assert.equal(key,h.sig);
    const receipt=get(box,key,check);
    // get(sig) сам занимает очередь. Ставим барьер сразу за ним, иначе
    // ожидание квитанции скрыло бы обход очереди при чтении alias.
    blocked=gate.start();
    return receipt;
  };
  const outcome=assert.rejects(ctl.occSubmit(p),{code:'OccurrenceUncertain'});
  const premature=outcome.then(()=>assert.fail('Чтение завершилось до снятия барьера'));
  let following;
  try{
    await Promise.race([gate.started,premature]);
    await Promise.race([aliasTask.queued.promise,premature]);
    assert.equal(aliasTask.entered,false,'задача alias ждёт запись своего hash');
    assert.deepEqual(events,['read:a','start:a']);
    assert.deepEqual(await ctl.h.readJournal(a),{},'прямое чтение возвращает снимок до записи');
    assert.deepEqual(events,['read:a','start:a','read:a']);
    assert.deepEqual(readScopes,[a.hash,undefined],'прямое чтение не входит в уже активную задачу');
    // Чтение alias уже поставлено; следующая задача того же hash не должна
    // обогнать его после снятия барьера.
    following=ctl.withJournalQueue(a.hash,()=>{events.push('following:a');});
  }finally{gate.release();}
  await Promise.all([blocked,outcome,following]);
  assert.equal(readScopes[2],a.hash,'alias читается внутри активной задачи своего hash');
  assert.deepEqual(events,['read:a','start:a','read:a','commit:a','read:a','following:a']);
});

test('запись с другим hash не блокирует чтение alias',{timeout:2000},async t=>{
  const h=setup(),{ctl,a,b,p,events,readScopes}=h;
  await ctl.h.saveJournal(a,h.pending);
  const gate=barrier(t,h,b,{}),blocked=gate.start();
  try{
    await gate.started;
    await assert.rejects(ctl.occSubmit(p),{code:'OccurrenceUncertain'});
    assert.deepEqual(events,['start:b','read:a','read:a']);
    assert.equal(readScopes[1],a.hash,'alias читается внутри активной задачи своего hash');
  }finally{gate.release();}
  await blocked;
  assert.deepEqual(events,['start:b','read:a','read:a','commit:b']);
});
