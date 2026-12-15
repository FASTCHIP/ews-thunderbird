'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=['core','meeting-wire','meeting-controller'].map(read).join('\n;\n');
const policy=read('api').match(/function writeRestricted\(\)\{[^}]+\}/)[0];
const hash=x=>createHash('sha256').update(x).digest('hex');
const alias=(b,id)=>hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
function add(b,item,at=1){
  return b.entries[alias(b,item)]={state:'pending',at,personalOp:'delete',item,ck:'secret',target:hash('MoveToDeletedItems')};
}
function setup(){
  const appinfo={version:'162.0'},env=vm.createContext({URL,Services:{appinfo,vc:{compare:(x,y)=>parseInt(x)-parseInt(y)}}});
  vm.runInContext(source+'\n'+policy,env);
  const box=key=>({key,hash:hash(key),email:key+'@example.invalid',ready:true,gen:1,c:{getProperty:()=>false},
    entries:Object.create(null),get rows(){a.fail('кэш');}});
  const s={appinfo,b:box('b'),c:box('c'),log:[]};
  const ctl=s.ctl=new env.MeetingController({binding:key=>s[key],offline:()=>false,ownerStillMatches:()=>true,hash,
    readJournal:async b=>{a.ok(ctl.journalQueues.has(b.hash));s.log.push(b.key);await s.hook?.();return b.entries;}});
  s.run=()=>ctl.personalDeletePending('b');return s;
}
test('Только локальные удаления выбранного ящика, порядок по времени и кодовым единицам',async()=>{
  const {ctl,b,c,log}=setup();
  add(b,'a',5);add(b,'Z',5);add(b,'old');add(b,'new',6);
  add(b,'sent').state='sent';add(b,'edit').personalOp='subject';b.entries[hash('other')]={state:'pending',at:2};
  const before=structuredClone(b.entries);
  a.deepEqual(structuredClone(await ctl.personalDeletePending('c')),{owner:c.email,items:[]});
  add(c,'a',9);
  a.deepEqual(structuredClone(await ctl.personalDeletePending('b')),{owner:b.email,items:[
    {id:'new',at:6},{id:'Z',at:5},{id:'a',at:5},{id:'old',at:1}]});
  a.deepEqual(structuredClone(await ctl.personalDeletePending('c')),{owner:c.email,items:[{id:'a',at:9}]});
  a.deepEqual(structuredClone(b.entries),before);a.deepEqual(log,['c','b','c']);a.equal(ctl.activePersonalEdits.size,0);
});
test('Строгий вызов и TB163+ до чтения',async()=>{
  const {ctl,appinfo,log}=setup();
  for(const args of [[],['b',undefined],[null],[1],[''],['a b'],['\ud800'],['x'.repeat(4097)]])
    await a.rejects(ctl.personalDeletePending(...args),{code:'InvalidId'});
  for(const version of ['163.0','171.0']){
    appinfo.version=version;await a.rejects(ctl.personalDeletePending('b'),{code:'BETA_READONLY'});
  }
  a.deepEqual(log,[]);
});
test('Одна чужая или повреждённая запись исключает частичный ответ',async()=>{
  for(const diff of [{at:0},{at:1.5},{at:Date.now()+60000},{ck:'bad key'},{item:'other'},
    {target:hash('HardDelete')},{subject:'лишнее'},{[Symbol()]:true}]){
    const s=setup();add(s.b,'ok');Object.assign(add(s.b,'bad'),diff);
    await a.rejects(s.run(),{code:'JournalInvalid'});
  }
  for(const id of ['','bad id','\ud800','bad\u202e','x'.repeat(4097)]){
    const s=setup();add(s.b,id);await a.rejects(s.run(),{code:'JournalInvalid'});
  }
  const s=setup();add(s.b,'ok');add(s.c,'foreign');Object.assign(s.b.entries,s.c.entries);
  await a.rejects(s.run(),{code:'JournalInvalid'});
});
test('Отзыв и смена привязки в очереди, при чтении и на выходе',async()=>{
  for(const phase of ['queue','read','exit'])for(const change of [s=>s.ctl.revokePreviews('b'),s=>s.b.gen++,
    s=>s.b=Object.create(s.b),s=>s.b.hash=s.c.hash,s=>s.b.email=s.c.email,s=>s.b.clearing=true,s=>s.appinfo.version='163.0']){
    const s=setup(),{ctl,b}=s;add(b,'id');
    const release=Promise.withResolvers();
    if(phase==='queue')ctl.withJournalQueue(b.hash,()=>release.promise);
    if(phase==='read')s.hook=()=>change(s);
    if(phase==='exit'){
      const queue=ctl.withJournalQueue.bind(ctl);
      ctl.withJournalQueue=async(...args)=>{const result=await queue(...args);change(s);return result;};
    }
    const result=s.run();if(phase==='queue')change(s);release.resolve();
    await a.rejects(result);a.deepEqual(s.log,phase==='queue'?[]:['b']);a.equal(ctl.activePersonalEdits.size,0);
  }
});
test('Занятый слот сверки исключает выдачу, но не блокирует другой ящик',async()=>{
  const s=setup(),{ctl,b,c}=s,auth=Promise.withResolvers(),started=Promise.withResolvers();
  add(b,'id');add(c,'id');ctl.h.credentials=()=>{started.resolve();return auth.promise;};
  const first=ctl.personalDeleteReconcile('b','id');await started.promise;
  await a.rejects(s.run(),{code:'Uncertain'});
  a.equal((await ctl.personalDeletePending('c')).items.length,1);
  auth.reject(Error('стоп'));await a.rejects(first,/стоп/);a.equal((await s.run()).items.length,1);
});
