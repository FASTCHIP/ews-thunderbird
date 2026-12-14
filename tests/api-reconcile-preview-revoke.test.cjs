'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const controllerSource=readFileSync('xpi/meeting-controller.js','utf8');
const draft={subject:'Встреча',required:['guest@example.invalid'],optional:[]};
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function setup({legacy=false}={}){
  const accounts=[],calendars=new Set(),unregistered=[],queued=[],removed=[],soap=[],writes=[],files=new Map();
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({
      ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      MailServices:{accounts:{accounts}},
      cal:{manager:{getCalendars:()=>[...calendars],unregisterCalendar(c){unregistered.push(c);calendars.delete(c);}}},
    })},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{
      exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),
      readJSON:async path=>JSON.parse(files.get(path)),
      remove:async(path,{ignoreAbsent})=>{removed.push([path,ignoreAbsent]);files.delete(path);},
      write:async(path,bytes)=>{writes.push(path);files.set(path,Buffer.from(bytes).toString());},
    },
  },{filename:'xpi/api.js'});
  const MeetingController=runInNewContext(controllerSource+'\nMeetingController',{
    Ews:{Fault},MeetingWire:{
      draft:d=>d,folderRequest:()=>'',parseFolder:()=> 'calendar',
      create:()=>'',parseWrite:()=>({id:'item'}),detailsRequest:id=>id,
      details:()=>({id:'item',folder:'calendar'}),
    },
  },{filename:'xpi/meeting-controller.js'});
  const api=Object.assign(new Api(),{
    bindings:new Map(),secrets:new Map(),cacheQueues:new Map(),cacheDir:'cache',E:{Fault},
    ensure:async()=>{},getConfig:()=>({}),target:account=>account.target,
  });
  function mailbox(label){
    const hash=label.repeat(64),key='ews-reader://mailbox/'+hash,account='account-'+label,identity='id-'+label;
    const target={hash,key,account,identity,email:label+'@example.invalid',auth:'system'};
    const c={type:'ews-client-reader',uri:{spec:key},
      getProperty:name=>({'ews.reader.accounts':account,'imip.identity.key':identity})[name]};
    const binding={...target,c,ready:true};
    accounts.push({key:account,target});
    calendars.add(c);
    api.bindings.set(key,binding);
    const cache=api.cacheFile(binding),journal=api.journalFile(binding);
    files.set(cache,'{}');
    return {hash,key,c,binding,cache,journal};
  }
  const a=mailbox('a'),b=mailbox('b');
  let nextToken=0;
  const ctl=new MeetingController({
    binding:key=>api.bindings.get(key),offline:()=>false,
    ownerStillMatches:box=>accounts.some(account=>account.target?.key===box.key),
    credentials:async()=>null,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>createHash('sha256').update(value).digest('hex'),refresh:()=>{},
    call:async(box,auth,op)=>{soap.push([box.key,op]);},
    readJournal:box=>api.readJournal(box),saveJournal:(box,value)=>api.saveJournal(box,value),
  });
  api.meet=legacy?{
    previewCreate:ctl.previewCreate.bind(ctl),confirm:ctl.confirm.bind(ctl),
  }:ctl;
  api.queueCache=(hash,op)=>{
    queued.push([hash,[...ctl.previews.keys()]]);
    return Api.prototype.queueCache.call(api,hash,op);
  };
  const reader=api.getAPI({}).ewsReader;
  return {api,a,b,ctl,reader,accounts,unregistered,queued,removed,soap,writes,files,
    preview:async key=>(await reader.meetCreate(key,draft)).token};
}

async function finishRemoval({api,a}){
  const task=api.cacheQueues.get(a.hash);
  assert.ok(task,'удаление снимка поставлено в очередь');
  await task;
}

test('reconcile: токен снятого календаря истекает без SOAP и журнала, чужой работает',async()=>{
  const h=setup(),token=await h.preview(h.a.key),other=await h.preview(h.b.key);
  h.soap.length=0;
  h.accounts.shift();
  h.api.reconcile();
  await finishRemoval(h);
  assert.deepEqual(h.unregistered,[h.a.c]);
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.deepEqual(h.removed,[[h.a.cache,true]]);
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.has(h.b.cache),true);
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.queued,[[h.a.hash,[other]]],'токен отозван до постановки удаления в очередь');
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.files.has(h.a.journal),false);
  assert.equal((await h.reader.meetConfirm(other)).accepted,true);
  assert.deepEqual(h.soap.filter(([,op])=>op==='CreateItem'),[[h.b.key,'CreateItem']]);
});

test('reconcile: без метода отзыва календарь и снимок удаляются без исключений',async()=>{
  const h=setup({legacy:true}),token=await h.preview(h.a.key);
  const journal=JSON.stringify({version:1,owner:h.a.hash,entries:{}});
  h.files.set(h.a.journal,journal);
  h.soap.length=0;
  h.accounts.shift();
  assert.doesNotThrow(()=>h.api.reconcile());
  await finishRemoval(h);
  assert.deepEqual(h.unregistered,[h.a.c]);
  assert.deepEqual(h.queued,[[h.a.hash,[token]]]);
  assert.deepEqual(h.removed,[[h.a.cache,true]]);
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.get(h.a.journal),journal);
  await assert.rejects(h.ctl.confirm(token),{code:'Unavailable'});
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
});

test('reconcile: если прежняя учётная запись осталась, снимок не ставится в очередь удаления',async()=>{
  const h=setup(),token=await h.preview(h.a.key);
  h.soap.length=0;
  h.accounts[0].target=null;
  h.api.reconcile();
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.deepEqual(h.unregistered,[]);
  assert.deepEqual(h.queued,[]);
  assert.equal(h.files.has(h.a.cache),true);
  assert.equal(h.ctl.previews.has(token),false,'detach отзывает превью своего ящика');
  // Токен уже отозван detach, поэтому подтверждение обязано падать до сети как истёкшее, а не как недоступный ящик.
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.soap,[]);
});

test('reconcile: новая живая привязка защищает снимок до выполнения очереди',async()=>{
  const h=setup();
  h.accounts.shift();
  h.api.reconcile();
  assert.deepEqual(h.unregistered,[h.a.c]);
  assert.equal(h.api.bindings.has(h.a.key),false);
  h.api.bindings.set(h.a.key,{...h.a.binding,dead:false});
  await finishRemoval(h);
  assert.deepEqual(h.removed,[]);
  assert.equal(h.files.has(h.a.cache),true);
});
