'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=['core','meeting-wire','meeting-controller'].map(read).join('\n;\n'),apiSource=read('api');
const policy=apiSource.match(/function writeRestricted\(\)\{[^}]+\}/)[0];
const hash=x=>createHash('sha256').update(x).digest('hex'),name='personalEditPending';
class ExtensionError extends Error{}
function setup(){
  const log=[],appinfo={version:'162.0'},Services={appinfo,vc:{compare:(x,y)=>parseInt(x)-parseInt(y)},console:{logStringMessage:x=>log.push(x)}};
  const env={URL,Services};vm.runInNewContext(source+'\n'+policy,env);
  const b={key:'b',hash:hash('b'),email:'b@example.invalid',ready:true,gen:1,c:{getProperty:()=>false},get rows(){a.fail('кэш');}};
  const entries=Object.create(null),s={b,entries,appinfo,log};
  s.add=(item,personalOp,at=1)=>entries[hash(JSON.stringify(['personal-edit-lock-v1',b.hash,item]))]={
    state:'pending',at,personalOp,item,ck:'secret',target:hash(personalOp==='delete'?'MoveToDeletedItems':'value')};
  const ctl=s.ctl=new env.MeetingController({binding:k=>k==='b'?s.b:null,offline:()=>false,ownerStillMatches:()=>true,hash,
    readJournal:async box=>{a.equal(box,b);a.ok(ctl.journalQueues.has(b.hash));log.push('read');s.hook?.();return entries;}});
  const ext={Services,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(apiSource,ext);const api=s.api=new ext.ewsReader();api.meet=ctl;
  api.ensure=async()=>{log.push('ensure');s.ensure?.();};s.reader=api.getAPI({}).ewsReader;return s;
}
test('После personalDaysReconcile: один обязательный строковый ключ',()=>{
  const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
  for(const list of [functions.map(f=>f.name),Object.keys(setup().reader)])a.equal(list[list.indexOf('personalDaysReconcile')+1],name);
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:[{name:'key',type:'string'}]});
});
test('Только девять видов правок, без кэша, утечек и изменения записей',async()=>{
  const {reader,add,entries,b,log,ctl}=setup();
  add('a','time',3);add('Z','location',3);add('old','subject');add('new','days',4);add('status','busy',5);
  add('gone','delete');add('sent','days').state='sent';
  entries[hash('foreign')]={state:'pending',at:1,personalOp:'unknown',item:'other',ck:'secret',target:hash('value')};
  add('alarm','reminder',3);add('done','reminder').state='sent';
  add('level','sensitivity',4);add('applied','sensitivity').state='sent';
  add('labels','categories',4);add('saved','categories',6).state='sent';
  add('pair','details',4);add('sentPair','details',6).state='sent';
  const before=structuredClone(entries);
  a.deepEqual(structuredClone(await reader[name]('b')),{owner:b.email,items:[
    {id:'status',at:5,field:'busy'},{id:'labels',at:4,field:'categories'},
    {id:'level',at:4,field:'sensitivity'},{id:'new',at:4,field:'days'},
    {id:'pair',at:4,field:'details'},
    {id:'Z',at:3,field:'location'},{id:'a',at:3,field:'time'},
    {id:'alarm',at:3,field:'reminder'},{id:'old',at:1,field:'subject'}]});
  a.deepEqual(log,['ensure','read']);a.deepEqual(structuredClone(entries),before);
  a.deepEqual(structuredClone(await ctl.personalDeletePending('b')),{owner:b.email,items:[{id:'gone',at:1}]});
});
for(const list of [name,'personalDeletePending']){
  test(`${list}: неизвестный вид личного резерва исключает частичный ответ`,async()=>{
    for(const field of ['unknown',undefined,null,42,['delete']]){
      const {ctl,add}=setup();
      add('edit','subject');add('gone','delete');
      const bad=add('other','unknown');
      if(field===undefined)delete bad.personalOp;
      else bad.personalOp=field;
      await a.rejects(ctl[list]('b'),{code:'JournalInvalid'});
    }
  });
}
test('Создание, организатор и sent не мешают отделить правки расписания от удаления',async()=>{
  const {ctl,add,entries,b}=setup();
  const sig=hash('create');entries[sig]={state:'pending',at:1,sig};
  entries[hash('organizer')]={state:'pending',at:1,orgOp:'change',item:'meeting',sig:hash('change')};
  add('done','unknown').state='sent';add('removed','delete').state='sent';
  add('both','schedule',3);add('pair','schedulePair',2);add('gone','delete');
  a.deepEqual(structuredClone(await ctl[name]('b')),{owner:b.email,items:[
    {id:'both',at:3,field:'schedule'},{id:'pair',at:2,field:'schedulePair'}]});
  a.deepEqual(structuredClone(await ctl.personalDeletePending('b')),{owner:b.email,items:[{id:'gone',at:1}]});
});
test('Повреждение записи исключает частичный ответ',async()=>{
  for(const field of ['days','reminder','sensitivity','categories','details'])for(const diff of [{at:0},{item:'other'},{target:'bad'},{ck:'bad key'},{extra:true},{state:'unknown'}]){
    const s=setup();s.add('ok','subject');Object.assign(s.add('bad',field),diff);
    await a.rejects(s.ctl[name]('b'),{code:'JournalInvalid'});
  }
  const s=setup();s.add('bad\u202e','time');await a.rejects(s.ctl[name]('b'),{code:'JournalInvalid'});
});
test('Смена привязки, отзыв и TB163 при чтении исключают выдачу',async()=>{
  for(const change of [s=>s.b=Object.create(s.b),s=>s.b.gen++,s=>s.ctl.revokePreviews('b'),s=>s.appinfo.version='163.0']){
    const s=setup();s.add('id','location');s.hook=()=>change(s);
    await a.rejects(s.ctl[name]('b'));a.deepEqual(s.log,['read']);a.equal(s.ctl.activePersonalEdits.size,0);
  }
});
test('Активная сверка блокирует выдачу до освобождения слота',async()=>{
  const {ctl,add}=setup(),started=Promise.withResolvers(),auth=Promise.withResolvers();add('id','subject');
  ctl.h.credentials=()=>{started.resolve();return auth.promise;};
  const pending=ctl.personalSubjectReconcile('b','id');a.equal(await Promise.race([started.promise.then(()=>true),pending.then(()=>false)]),true);
  await a.rejects(ctl[name]('b'),{code:'Uncertain'});auth.reject(Error('стоп'));await a.rejects(pending,/стоп/);
  a.equal((await ctl[name]('b')).items.length,1);
});
test('Строгий вызов и TB163 до передачи управления',async()=>{
  const {api,reader,ctl,appinfo,log}=setup(),direct=api.meetCall.bind(api,name);api.meetCall=()=>log.push('dispatch');
  for(const run of [reader[name],direct,ctl[name].bind(ctl)]){
    appinfo.version='162.0';
    for(const args of [[],['b',undefined],[null],[1],[''],['a b'],['\ud800'],['x'.repeat(4097)]])await a.rejects(run(...args));
    appinfo.version='163.0';await a.rejects(run('b'));
  }
  a.deepEqual(log,[]);
});
function itemRace(){
  const s=setup(),{ctl,add,entries,b}=s,started=Promise.withResolvers(),auth=Promise.withResolvers();
  add('id','subject');
  const before=structuredClone(entries);
  ctl.h.credentials=async()=>{started.resolve();await auth.promise;throw Error('стоп');};
  const reconcile=()=>ctl.personalSubjectReconcile('b','id');
  const waiting=pending=>Promise.race([started.promise,pending.then(()=>a.fail('Сверка завершилась до credentials'))]);
  const released=async pending=>{
    await a.rejects(pending,/стоп/);
    a.deepEqual(structuredClone(await ctl.personalItemPending('b','id')),{owner:b.email,id:'id',field:'subject'});
    a.equal(ctl.activePersonalEdits.size,0);a.equal(ctl.journalQueues.size,0);a.equal(ctl.locks.size,0);
    a.deepEqual(structuredClone(entries),before);
  };
  return {...s,reconcile,waiting,auth,released};
}
test('personalItemPending: активная сверка блокирует только свой ID до чтения',async()=>{
  const {ctl,log,b,reconcile,waiting,auth,released}=itemRace(),pending=reconcile();
  try{
    await waiting(pending);
    a.deepEqual(log,['read']);
    await a.rejects(ctl.personalItemPending('b','id'),{code:'Uncertain'});
    a.deepEqual(log,['read']);
    a.deepEqual(structuredClone(await ctl.personalItemPending('b','other')),{owner:b.email,id:'other',field:null});
    a.deepEqual(log,['read','read']);
  }finally{auth.resolve();await Promise.allSettled([pending]);}
  await released(pending);
});
for(const absent of [false,true])test(`personalItemPending: сверка началась при чтении снимка ${absent?'без ключа':'с pending'}`,async()=>{
  const {ctl,log,entries,reconcile,waiting,auth,released}=itemRace();
  const reading=Promise.withResolvers(),resume=Promise.withResolvers(),readJournal=ctl.h.readJournal;
  const snapshot=absent?{}:structuredClone(entries),before=structuredClone(snapshot);
  ctl.h.readJournal=async box=>{
    ctl.h.readJournal=readJournal;
    await readJournal(box);reading.resolve();await resume.promise;return snapshot;
  };
  let lookup,pending;
  try{
    lookup=ctl.personalItemPending('b','id');
    await Promise.race([reading.promise,lookup.then(()=>a.fail('Поиск завершился до чтения'))]);
    pending=reconcile();
    resume.resolve();
    await Promise.all([a.rejects(lookup,{code:'Uncertain'}),waiting(pending)]);
    a.deepEqual(log,['read','read']);a.deepEqual(structuredClone(snapshot),before);
  }finally{
    resume.resolve();auth.resolve();await Promise.allSettled([lookup,pending]);
  }
  await released(pending);
});
test('После ensure повторная проверка версии; ошибки без внутренних данных',async()=>{
  const s=setup();s.ensure=()=>s.appinfo.version='163.0';await a.rejects(s.reader[name]('b'),ExtensionError);a.deepEqual(s.log,['ensure']);
  for(const phase of ['ensure','hook']){
    const t=setup();t[phase]=()=>{throw Object.assign(Error('secret'),{code:'secret'});};
    await a.rejects(t.reader[name]('b'),e=>e instanceof ExtensionError&&!String(e).includes('secret')&&!e.code);
    a.deepEqual(t.log,phase==='ensure'?['ensure']:['ensure','read']);
  }
});
