'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',id='item',target='Итоги';
class Fault extends Error{constructor(code){super(code);this.code=code;}}
const steps=['journal','auth','primary','selected','item','recheck'];
function setup(){
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const pending={state:'pending',at:1,personalOp:'subject',item:id,ck:'old',target:hash(target)};
  const s={b,alias,pending,entries:{[alias]:pending},log:[],item:{id,folder:'f',organizer:owner,ck:'new',subject:target}};
  const step=async name=>{s.log.push(name);await s.hook?.(name);};
  let reads=0;
  const auth={},parser={};
  const host={hash,binding:()=>s.b,ownerStillMatches:()=>true,offline:()=>false,parser:()=>parser,
    readJournal:async box=>{a.equal(box,b);a.ok(s.ctl.journalQueues.has(b.hash));await step(++reads===1?'journal':'recheck');return s.entries;},
    credentials:async()=>{await step('auth');return auth;},
    call:async(box,credentials,op,body)=>{
      a.equal(box,b);a.equal(credentials,auth);
      if(op==='GetFolder'){a.equal(body,s.log.at(-1)==='auth'?'':owner);await step(body?'selected':'primary');return body&&s.foreign?'other':'f';}
      a.equal(op,'GetItem');a.equal(body,id);await step('item');return s.item;
    }};
  const W={personalModifyFolderRequest:x=>x,personalModifyRequest:x=>x,
    personalModifyFolder:(p,x)=>{a.equal(p,parser);return x;},personalModifyRead:(p,x)=>{a.equal(p,parser);return x;}};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x===owner?x:''},writeRestricted:()=>!!s.block});
  s.ctl=new C(host);s.run=()=>s.ctl.personalSubjectReconcile('k',id);return s;
}
test('После перезапуска без строки кэша: только чтение, совпадение не доказывает авторство',async()=>{
  for(const [ck,subject,state] of [['old','Планы','unchanged'],['new',target,'target-present'],['new',target+' ','changed']]){
    const s=setup(),snapshot=structuredClone(s.entries);Object.assign(s.item,{ck,subject});
    a.deepEqual({...await s.run()},{owner,state,verified:false});a.deepEqual(s.log,steps);
    a.deepEqual(s.entries,snapshot);a.equal(s.ctl.personalEdits.size,0);a.equal(s.ctl.activePersonalEdits.size,0);
  }
});
test('До авторизации нужен точный собственный pending для этого alias',async()=>{
  for(const diff of [{at:0},{at:1.5},{at:Date.now()+60000},{at:'1'},{state:'sent'},{personalOp:'x'},
    {item:'x'},{ck:'x y'},{ck:1},{target:hash(target).toUpperCase()},{target:'x'},{extra:true}]){
    const s=setup();Object.assign(s.pending,diff);await a.rejects(s.run());a.deepEqual(s.log,['journal']);
  }
  for(const change of [s=>delete s.pending.ck,s=>s.entries={other:s.pending},s=>s.entries=Object.create(s.entries)]){
    const s=setup();change(s);await a.rejects(s.run());a.deepEqual(s.log,['journal']);
  }
});
test('Противоречие версии и темы, чужой календарь или запись, неверные данные',async()=>{
  for(const diff of [{ck:'old'},{ck:''},{subject:null},{organizer:''},{id:'other'},{folder:'other'}]){
    const s=setup();Object.assign(s.item,diff);await a.rejects(s.run());
  }
  const s=setup();s.foreign=true;await a.rejects(s.run());a.ok(!s.log.includes('item'));
});
test('Отзыв, запрет канала и смена привязки после каждого ожидания',async()=>{
  for(const phase of steps)for(const change of [s=>s.ctl.revokePreviews('k'),s=>s.block=true,s=>s.b={...s.b},
    s=>s.b.gen++,s=>s.b.hash=hash('other'),s=>s.b.email='bad',s=>s.b.ready=false,s=>s.b.clearing=true]){
    const s=setup();s.hook=name=>{if(name===phase)change(s);};await a.rejects(s.run());
    a.deepEqual(s.log,steps.slice(0,steps.indexOf(phase)+1));a.equal(s.ctl.activePersonalEdits.size,0);
  }
});
test('Повторная проверка замечает удаление и подмену на месте, включая только at',async()=>{
  for(const diff of [null,{at:2},{ck:'third'},{target:hash('other')},{extra:1}]){
    const s=setup();s.hook=name=>{if(name==='item'){if(diff)Object.assign(s.pending,diff);else delete s.entries[s.alias];}};
    await a.rejects(s.run());a.deepEqual(s.log,steps);
  }
});
test('Невалидные параметры и запрет канала исключают даже первое чтение',async()=>{
  for(const change of [s=>s.b.hash='bad',s=>s.b.key='',s=>s.b.email='bad',s=>s.b.ready=1,
    s=>s.block=true,s=>s.ctl.h.hash=()=>null,s=>s.run=()=>s.ctl.personalSubjectReconcile('k','bad id')]){
    const s=setup();change(s);await a.rejects(s.run());a.deepEqual(s.log,[]);
  }
});
test('Занятость и отзыв действуют ещё до входа в очередь журнала',async()=>{
  const s=setup(),release=Promise.withResolvers();
  const queued=s.ctl.withJournalQueue(s.b.hash,()=>release.promise);
  const first=s.run();
  s.ctl.personalEdits.set('t',{hash:s.b.hash,id});
  await a.rejects(s.ctl.personalSubjectConfirm('t'),{code:'Uncertain'});
  s.ctl.revokePreviews('k');release.resolve();await queued;
  await a.rejects(first,{code:'PreviewExpired'});a.deepEqual(s.log,[]);
});
test('Общая занятость с Confirm от очереди до последнего чтения, освобождение после ошибки',async()=>{
  for(const phase of ['journal','item','recheck']){
    const s=setup();s.hook=async name=>{
      if(name!==phase)return;
      s.ctl.personalEdits.set('t',{hash:s.b.hash,id});
      await a.rejects(s.ctl.personalSubjectConfirm('t'),{code:'Uncertain'});
      await a.rejects(s.run(),{code:'Uncertain'});throw Error('stop');
    };
    await a.rejects(s.run(),/stop/);s.hook=null;a.equal((await s.run()).state,'target-present');
  }
});
