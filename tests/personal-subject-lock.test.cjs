'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
const hash=s=>createHash('sha256').update(s).digest('hex');
const b={hash:hash('A')},id='item+/=',ck='key1',after='Личная  тема 📌',check=()=>{};
const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
function fixture(entries={}){
  const data=new Map([[b.hash,entries]]);
  const host={hash,reads:0,writes:0,
    async readJournal(box){this.reads++;await this.reading?.();return data.get(box.hash)||{};},
    async saveJournal(box,next){this.writes++;this.before?.();data.set(box.hash,structuredClone(next));this.after?.();}
  };
  const c=new ctx.MeetingController(host);
  return {c,host,data,reserve:()=>c.personalSubjectReserve(b,id,ck,after,check),
    unlocked:()=>c.personalSubjectUnlocked(b,id,check)};
}
const occupied={code:'Uncertain'};

test('Очередь ящика: единственная блокировка, без открытой темы и потери соседей',async()=>{
  const old={[hash('old')]:{state:'sent',at:1},[hash('pending')]:{state:'pending',at:2}};
  const {c,host,data,reserve,unlocked}=fixture(structuredClone(old));
  assert.equal(await unlocked(),undefined);
  assert.equal(host.writes,0);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const barrier=c.withJournalQueue(b.hash,()=>gate),start=Date.now();
  const first=reserve(),second=assert.rejects(reserve(),occupied),probe=assert.rejects(unlocked(),occupied);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(host.reads,1);
  release();await barrier;
  assert.equal(await first,undefined);await Promise.all([second,probe]);
  const saved=data.get(b.hash),at=saved[alias].at;
  assert.ok(at>=start&&at<=Date.now());
  assert.deepEqual(saved,{...old,[alias]:{state:'pending',at,personalOp:'subject',item:id,ck,target:hash(after)}});
  assert.ok(!JSON.stringify(saved).includes(after));
  await assert.rejects(c.personalSubjectReserve(b,id,'key2',after,check),occupied);
  await assert.rejects(c.personalSubjectReserve(b,id,ck,'Другая тема',check),occupied);
  assert.equal(host.writes,1);
  assert.equal(await c.personalSubjectReserve(b,'other',ck,after,check),undefined);
  const other={hash:hash('B')};
  assert.equal(await c.personalSubjectReserve(other,id,ck,after,check),undefined);
  assert.equal(Object.keys(data.get(b.hash)).length,4);
  assert.ok(data.get(other.hash)[hash(JSON.stringify(['personal-edit-lock-v1',other.hash,id]))]);
});

test('Лимит учитывает старые квитанции, занятый ключ важнее лимита',async()=>{
  const entries=Object.fromEntries(Array.from({length:4095},(_,i)=>[hash(String(i)),{state:'sent',at:1}]));
  const {host,reserve,unlocked}=fixture(entries);
  entries[alias]={state:'sent',at:1};
  await assert.rejects(reserve(),occupied);await assert.rejects(unlocked(),occupied);
  assert.deepEqual(entries[alias],{state:'sent',at:1});
  delete entries[alias];entries[hash('extra')]={state:'sent',at:1};
  assert.equal(await unlocked(),undefined);
  await assert.rejects(reserve(),{code:'JournalFull'});assert.equal(host.writes,0);
  delete entries[hash('extra')];await reserve();assert.equal(host.writes,1);
});

test('Потеря актуальности при чтении и после фиксации',async()=>{
  for(const phase of ['probe','reserve','saved']){
    const {host,c,unlocked}=fixture();let stale=false;
    host[phase==='saved'?'after':'reading']=()=>{stale=true;};
    const guard=()=>{if(stale)throw new Error('stale');};
    await assert.rejects(phase==='probe'?c.personalSubjectUnlocked(b,id,guard):
      c.personalSubjectReserve(b,id,ck,after,guard),/stale/);
    assert.equal(host.writes,phase==='saved'?1:0);
    if(phase==='saved')await assert.rejects(unlocked(),occupied);
  }
});

test('Ошибка записи до и после фиксации: нет отката или повторной записи',async()=>{
  for(const phase of ['before','after']){
    const {host,reserve,unlocked}=fixture();host[phase]=()=>{throw new Error('disk');};
    await assert.rejects(reserve());
    if(phase==='before')assert.equal(await unlocked(),undefined);
    else {await assert.rejects(unlocked(),occupied);await assert.rejects(reserve(),occupied);}
    assert.equal(host.writes,1);
  }
});

test('Неверные данные и асинхронная проверка не допускаются к журналу',async()=>{
  const {c,host}=fixture();
  for(const bad of [undefined,null,42,'','x y','\ud800','a'.repeat(4097)]){
    await assert.rejects(c.personalSubjectUnlocked(b,bad,check));
    await assert.rejects(c.personalSubjectReserve(b,bad,ck,after,check));
    await assert.rejects(c.personalSubjectReserve(b,id,bad,after,check));
  }
  for(const bad of [undefined,null,42,'',' x','x ','a\nb','x\u2028y','\udfff','x'.repeat(256)])
    await assert.rejects(c.personalSubjectReserve(b,id,ck,bad,check));
  for(const bad of [null,{}, {hash:'A'.repeat(64)},{hash:'a'.repeat(63)}]){
    await assert.rejects(c.personalSubjectUnlocked(bad,id,check));
    await assert.rejects(c.personalSubjectReserve(bad,id,ck,after,check));
  }
  for(const bad of [undefined,true,async()=>{},()=>Promise.resolve()]){
    await assert.rejects(c.personalSubjectUnlocked(b,id,bad));
    await assert.rejects(c.personalSubjectReserve(b,id,ck,after,bad));
  }
  assert.equal(host.reads,0);assert.equal(host.writes,0);
});

test('Неверный или асинхронный хеш ключа и цели не сохраняется',async()=>{
  for(const bad of ['A'.repeat(64),'x',null,Promise.resolve(hash(after))]){
    const {host,reserve,unlocked}=fixture();host.hash=()=>bad;
    await assert.rejects(unlocked());await assert.rejects(reserve());
    host.hash=s=>s===after?bad:hash(s);await assert.rejects(reserve());
    assert.equal(host.writes,0);
  }
});
