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
  add('gone','delete');add('sent','days').state='sent';add('other','unknown');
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
test('После ensure повторная проверка версии; ошибки без внутренних данных',async()=>{
  const s=setup();s.ensure=()=>s.appinfo.version='163.0';await a.rejects(s.reader[name]('b'),ExtensionError);a.deepEqual(s.log,['ensure']);
  for(const phase of ['ensure','hook']){
    const t=setup();t[phase]=()=>{throw Object.assign(Error('secret'),{code:'secret'});};
    await a.rejects(t.reader[name]('b'),e=>e instanceof ExtensionError&&!String(e).includes('secret')&&!e.code);
    a.deepEqual(t.log,phase==='ensure'?['ensure']:['ensure','read']);
  }
});
