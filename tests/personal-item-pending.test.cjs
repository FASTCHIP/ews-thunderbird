'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=['core','meeting-wire','meeting-controller'].map(read).join('\n;\n');
const policy=read('api').match(/function writeRestricted\(\)\{[^}]+\}/)[0];
const hash=x=>createHash('sha256').update(x).digest('hex');
function setup(t){
  const appinfo={version:'162.0'},env={URL,Services:{appinfo,vc:{compare:(x,y)=>parseInt(x)-parseInt(y)}}};
  vm.runInNewContext(source+'\n'+policy,env);
  const b={key:'b',hash:hash('b'),email:'b@example.invalid',ready:true,gen:1,c:{getProperty:()=>false},get rows(){a.fail('кэш');}};
  const aliasFor=id=>hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const s={b,appinfo,alias:aliasFor('one'),entries:Object.create(null),reads:0};
  s.add=personalOp=>s.entries[s.alias]={state:'pending',at:1,personalOp,item:'one',ck:'secret',
    target:hash(personalOp==='delete'?'MoveToDeletedItems':'value')};
  const effects=[],blocked=name=>()=>{effects.push(name);a.fail(name);};
  const ctl=s.ctl=new env.MeetingController({binding:k=>k==='b'?s.b:null,offline:()=>false,ownerStillMatches:()=>true,hash,
    credentials:blocked('credentials'),call:blocked('SOAP'),saveJournal:blocked('запись'),uuid:blocked('токен'),
    readJournal:async box=>{a.equal(box,b);a.ok(ctl.journalQueues.has(b.hash));a.equal(ctl.activePersonalEdits.size,1);
      s.reads++;s.hook?.();return s.entries;}});
  s.query=()=>ctl.personalItemPending('b','one');
  t.after(()=>{a.deepEqual(effects,[]);a.equal(ctl.activePersonalEdits.size,0);a.equal(ctl.journalQueues.size,0);
    a.equal(ctl.personalEdits.size,0);a.equal(ctl.previews.size,0);});
  return s;
}
for(const bad of [{state:'pending',at:1},{state:'pending',at:1,item:'other',personalOp:'unknown'}]){
  test(`Оба списка пропускают занятый слот one (item=${bad.item}), точечное чтение отвергает его`,async t=>{
    const s=setup(t);s.entries[s.alias]=bad;
    for(const list of ['personalEditPending','personalDeletePending'])
      a.deepEqual(structuredClone(await s.ctl[list]('b')),{owner:s.b.email,items:[]});
    await a.rejects(s.query(),{code:'JournalInvalid'});
  });
}
test('Один снимок, только собственный точный ключ, без чтения соседей и изменения журнала',async t=>{
  for(const field of [null,'subject','location','time','days','busy','reminder','sensitivity','categories','details','schedule','schedulePair','delete']){
    const s=setup(t);
    if(field)Object.freeze(s.add(field));
    else Object.setPrototypeOf(s.entries,{get [s.alias](){a.fail('унаследованный ключ');}});
    Object.defineProperty(s.entries,hash('other'),{enumerable:true,get(){a.fail('сосед');}});
    s.entries=new Proxy(Object.freeze(s.entries),{
      ownKeys(){a.fail('перечисление');},
      getOwnPropertyDescriptor(obj,k){a.equal(k,s.alias);return Reflect.getOwnPropertyDescriptor(obj,k);},
      get(obj,k){if(k!=='then')a.equal(k,s.alias);return obj[k];}
    });
    a.deepEqual(structuredClone(await s.query()),{owner:s.b.email,id:'one',field});a.equal(s.reads,1);
  }
});
test('Повреждённый снимок или занятый ключ не означают отсутствие',async t=>{
  const s=setup(t),entry=s.add('time');
  for(const bad of [undefined,null,false,0,'',[],{},...['state','at','item','personalOp','ck','target'].map(k=>{
    const copy={...entry};delete copy[k];return copy;
  }),...[{state:'sent'},{state:'unknown'},{item:'One'},{item:'other'},{personalOp:'unknown'},{personalOp:['time']},
    {personalOp:'delete'},{at:0},{at:1.5},{at:Number.MAX_SAFE_INTEGER},{target:'bad'},{ck:'bad key'},{extra:true}].map(diff=>({...entry,...diff}))]){
    s.entries[s.alias]=bad;await a.rejects(s.query(),{code:'JournalInvalid'});
  }
  for(const bad of [null,undefined,[],42,'bad']){
    s.entries=bad;await a.rejects(s.query(),{code:'JournalInvalid'});
  }
});
test('Чтение ждёт предыдущую операцию того же ящика и видит её результат',async t=>{
  const s=setup(t),gate=Promise.withResolvers(),started=Promise.withResolvers();
  const prior=s.ctl.withJournalQueue(s.b.hash,async()=>{started.resolve();await gate.promise;s.add('days');});
  await started.promise;
  const result=s.query();await new Promise(resolve=>setImmediate(resolve));
  a.equal(s.reads,0);a.equal(s.ctl.activePersonalEdits.size,1);
  gate.resolve();await prior;
  a.deepEqual(structuredClone(await result),{owner:s.b.email,id:'one',field:'days'});a.equal(s.reads,1);
});
test('Повторная проверка привязки, отзыва и версии на каждой границе ожидания',async t=>{
  for(const change of [s=>s.b=Object.create(s.b),s=>s.b.gen++,s=>s.b.hash=hash('other'),s=>s.b.email='other@example.invalid',
    s=>s.ctl.revokePreviews('b'),s=>s.appinfo.version='163.0'])for(const phase of ['before','read','after']){
    const s=setup(t),queue=s.ctl.withJournalQueue.bind(s.ctl);
    if(phase==='read')s.hook=()=>change(s);
    if(phase==='after')s.ctl.withJournalQueue=async(...args)=>{const result=await queue(...args);change(s);return result;};
    const result=s.query();
    if(phase==='before')change(s);
    await a.rejects(result,e=>['PreviewExpired','IdentityChanged','BETA_READONLY'].includes(e.code));
    a.equal(s.reads,phase==='before'?0:1);
  }
});
test('Ровно две строгие ссылки без Bidi_Control, запрет TB163+ до очереди',async t=>{
  const s=setup(t),run=s.ctl.personalItemPending.bind(s.ctl);
  s.ctl.withJournalQueue=()=>a.fail('очередь');
  for(const args of [[],['b'],['b','one',undefined]])await a.rejects(run(...args),{code:'InvalidId'});
  for(const v of [undefined,null,1,{},['one'],'','a b','a\x7f','\ud800','\uffff','x'.repeat(4097),'a\u061c','a\u200e','a\u202e','a\u2069']){
    await a.rejects(run(v,'one'),{code:'InvalidId'});await a.rejects(run('b',v),{code:'InvalidId'});
  }
  for(const version of ['163.0','164.0']){s.appinfo.version=version;await a.rejects(s.query(),{code:'BETA_READONLY'});}
  a.equal(s.reads,0);
});
