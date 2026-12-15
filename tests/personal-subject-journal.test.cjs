/* Блокировка правки темы: настоящий журнал api.js, в памяти только диск. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const now=Date.UTC(2026,11,13,12),age=401*86400000;
const id='item-1',ck='version-1',after='Личная встреча №1';
const hash=value=>createHash('sha256').update(value).digest('hex');
const account=name=>({hash:hash(name),key:'ews-reader://mailbox/'+hash(name)});
const a=account('a'),b=account('b');
const alias=(box,item=id)=>hash(JSON.stringify(['personal-edit-lock-v1',box.hash,item]));
const lock={state:'pending',at:now,personalOp:'subject',item:id,ck,target:hash(after)};
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function neighbors(){
  const pending={state:'pending',at:now},sent={state:'sent',at:now};
  const reply={...pending,sig:hash('reply'),action:'Accept',uid:'u',org:'o@dept.invalid',ck};
  const entries={
    [hash('create')]:{...pending,sig:hash('create')},
    [reply.sig]:reply,[hash('reply-alias')]:reply,
    [alias(a,'other')]:{...lock,item:'other'},
    [hash('legacy')]:sent,[hash('verified')]:{...sent,verified:true},
    [hash('unverified')]:{...sent,verified:false},[hash('expired')]:{...sent,at:now-age,verified:false}
  };
  for(const orgOp of ['change','cancel','occChange','occCancel'])
    entries[hash(orgOp)]={...pending,orgOp,item:'master',sig:hash('sig-'+orgOp),session:'s1'};
  return entries;
}

function fixture(t){
  const files=new Map(),effects=[];
  const disk={now,writes:0,failAfterWrite:false};
  const IOUtils={exists:async path=>files.has(path),stat:async path=>({size:files.get(path).length}),
    readJSON:async path=>JSON.parse(files.get(path)),
    async write(path,data){
      files.set(path,Buffer.from(data));disk.writes++;
      if(disk.failAfterWrite){disk.failAfterWrite=false;throw new Error('Сбой после записи');}
    }};
  t.after(()=>assert.deepEqual(effects,[],'без SOAP и выдачи токенов'));
  function boot(){
    const ctx=createContext({IOUtils,Date:class extends Date{static now(){return disk.now;}},Ews:{Fault},MeetingWire:{},
      ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
      Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},PathUtils:{join:(...parts)=>parts.join('/')}});
    for(const name of ['api.js','meeting-controller.js'])
      runInContext(readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
    const api=new ctx.ewsReader();
    Object.assign(api,{cacheDir:'profile',E:{Fault}});
    const ctl=new ctx.MeetingController({hash,readJournal:box=>api.readJournal(box),
      saveJournal:(box,entries)=>api.saveJournal(box,entries),
      call:async()=>effects.push('SOAP'),uuid:()=>effects.push('token')});
    t.after(()=>assert.equal(ctl.previews.size,0));
    return {api,ctl,bytes:box=>Buffer.from(files.get(api.journalFile(box))),
      corruptOwner(box){const path=api.journalFile(box),data=JSON.parse(files.get(path));
        data.owner=b.hash;files.set(path,Buffer.from(JSON.stringify(data)));}};
  }
  return {disk,boot};
}

const check=()=>{};
async function blocked(h,disk,code='Uncertain'){
  const before=h.bytes(a),writes=disk.writes;
  await assert.rejects(h.ctl.personalSubjectUnlocked(a,id,check),{code});
  await assert.rejects(h.ctl.personalSubjectReserve(a,id,'version-2','Другая тема',check),{code});
  assert.equal(disk.writes,writes);
  assert.deepEqual(h.bytes(a),before);
}

test('исходный журнал: соседние записи проходят saveJournal и readJournal после рестарта',async t=>{
  const {boot}=fixture(t);
  await boot().api.saveJournal(a,neighbors());
  assert.deepEqual(await boot().api.readJournal(a),neighbors());
});

test('точная запись без очистки соседей; новая версия и тема не обходят блокировку после рестарта и 401 дня',async t=>{
  const {boot,disk}=fixture(t),h=boot();
  await h.api.saveJournal(a,neighbors());
  let checks=0;
  const guard=()=>{checks++;};
  assert.equal(await h.ctl.personalSubjectUnlocked(a,id,guard),undefined);
  assert.ok(checks>0);checks=0;
  assert.equal(disk.writes,1);
  assert.equal(await h.ctl.personalSubjectReserve(a,id,ck,after,guard),undefined);
  assert.ok(checks>0);
  const entries={...neighbors(),[alias(a)]:lock};
  assert.deepEqual(JSON.parse(h.bytes(a)),{version:1,owner:a.hash,entries});
  const restarted=boot();
  assert.deepEqual(await restarted.api.readJournal(a),entries);
  await blocked(restarted,disk);
  disk.now+=age;
  await blocked(boot(),disk);
});

test('одинаковый id в двух учётных записях резервируется независимо',async t=>{
  const {boot}=fixture(t),h=boot();
  for(const box of [a,b]){
    assert.equal(await h.ctl.personalSubjectUnlocked(box,id,check),undefined);
    assert.equal(await h.ctl.personalSubjectReserve(box,id,ck,after,check),undefined);
  }
  const {api}=boot();
  for(const box of [a,b])assert.deepEqual(await api.readJournal(box),{[alias(box)]:lock});
});

for(const kind of ['create','reply','change','cancel','occChange','occCancel','legacy','verified','unverified','expired','subject']){
  const entry=kind==='subject'?{...lock,item:'other'}:neighbors()[hash(kind)];
  test('занятый alias: '+kind+' не заменяется',async t=>{
    const {boot,disk}=fixture(t),h=boot();
    await h.api.saveJournal(a,{[alias(a)]:entry});
    await blocked(h,disk);
  });
}

test('повреждённый owner не позволяет читать или перезаписывать журнал',async t=>{
  const {boot,disk}=fixture(t),h=boot();
  await h.api.saveJournal(a,neighbors());
  h.corruptOwner(a);
  await assert.rejects(h.api.readJournal(a),{code:'JournalInvalid'});
  await blocked(h,disk,'JournalInvalid');
});

test('ошибка IOUtils после фиксации не снимает блокировку',async t=>{
  const {boot,disk}=fixture(t),h=boot();
  await h.api.saveJournal(a,neighbors());
  disk.failAfterWrite=true;
  await assert.rejects(h.ctl.personalSubjectReserve(a,id,ck,after,check));
  assert.equal(disk.failAfterWrite,false);
  const restarted=boot();
  assert.deepEqual(await restarted.api.readJournal(a),{...neighbors(),[alias(a)]:lock});
  await blocked(restarted,disk);
});
