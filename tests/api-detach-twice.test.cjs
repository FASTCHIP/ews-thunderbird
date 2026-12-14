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

function setup(){
  const accounts=[],calendars=new Set(),unregistered=[],revoked=[],removed=[],soap=[],writes=[],files=new Map();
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
    const owner={key:account,target};
    accounts.push(owner);
    calendars.add(c);
    api.bindings.set(key,binding);
    const cache=api.cacheFile(binding),journal=api.journalFile(binding);
    files.set(cache,'{}');
    return {hash,key,c,owner,cache,journal};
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
  const revokePreviews=ctl.revokePreviews.bind(ctl);
  ctl.revokePreviews=key=>{revoked.push(key);return revokePreviews(key);};
  api.meet=ctl;
  const reader=api.getAPI({}).ewsReader;
  return {api,a,b,ctl,reader,accounts,calendars,unregistered,revoked,removed,soap,writes,files,
    async preparePreviews(...boxes){
      const tokens=[];
      for(const {key} of boxes)tokens.push((await reader.meetCreate(key,draft)).token);
      assert.deepEqual(soap,boxes.flatMap(({key})=>[[key,'GetFolder'],[key,'GetFolder']]));
      soap.length=0;
      return tokens;
    }};
}

async function finishRemoval({api,a}){
  const task=api.cacheQueues.get(a.hash);
  assert.ok(task,'удаление снимка поставлено в очередь');
  await task;
}

test('detach дважды: привязка и секрет удалены, отзыв вызван только один раз',async()=>{
  const h=setup(),[token]=await h.preparePreviews(h.a);
  h.api.secrets.set(h.a.key,{password:'synthetic'});
  for(let call=0;call<2;call++){
    assert.doesNotThrow(()=>h.api.detach(h.a.key,h.a.c));
    assert.equal(h.api.bindings.has(h.a.key),false);
    assert.equal(h.api.secrets.has(h.a.key),false);
    assert.deepEqual(h.revoked,[h.a.key]);
  }
  assert.equal(h.ctl.previews.has(token),false);
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
});

test('detach зарегистрированного календаря без привязки не отзывает превью',async()=>{
  const h=setup(),[token]=await h.preparePreviews(h.a);
  assert.equal(h.api.bindings.delete(h.a.key),true);
  assert.ok(h.calendars.has(h.a.c));
  assert.doesNotThrow(()=>h.api.detach(h.a.key,h.a.c));
  assert.deepEqual(h.revoked,[]);
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.ok(h.calendars.has(h.a.c));
  assert.ok(h.ctl.previews.has(token));
  assert.deepEqual(h.soap,[]);
});

test('reconcile при снятии регистрации без привязки отзывает свой токен и сохраняет журнал',async()=>{
  const h=setup(),[token,other]=await h.preparePreviews(h.a,h.b);
  const journal=JSON.stringify({version:1,owner:h.a.hash,entries:{['1'.repeat(64)]:{state:'pending',at:1}}});
  h.files.set(h.a.journal,journal);
  assert.equal(h.api.bindings.delete(h.a.key),true);
  assert.equal(h.accounts.shift(),h.a.owner);
  h.api.reconcile();
  await finishRemoval(h);
  assert.deepEqual(h.unregistered,[h.a.c]);
  assert.deepEqual([...h.calendars],[h.b.c]);
  assert.deepEqual(h.revoked,[h.a.key]);
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.deepEqual(h.removed,[[h.a.cache,true]]);
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.get(h.a.journal),journal);
  assert.deepEqual([...h.ctl.previews.keys()],[other]);
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
});

test('reconcile при сохранении регистрации без привязки не отзывает чужой токен',async()=>{
  const h=setup(),[other]=await h.preparePreviews(h.b);
  assert.equal(h.api.bindings.delete(h.a.key),true);
  h.a.owner.target=null;
  assert.doesNotThrow(()=>h.api.reconcile());
  assert.deepEqual(h.unregistered,[]);
  assert.ok(h.calendars.has(h.a.c));
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.deepEqual(h.revoked,[]);
  assert.ok(h.ctl.previews.has(other));
  assert.deepEqual(h.soap,[]);
});

test('чужое превью подтверждается после двух detach и снятия регистрации',async()=>{
  const h=setup(),[other]=await h.preparePreviews(h.b);
  h.api.detach(h.a.key,h.a.c);
  h.api.detach(h.a.key,h.a.c);
  assert.equal(h.accounts.shift(),h.a.owner);
  h.api.reconcile();
  await finishRemoval(h);
  assert.deepEqual(h.unregistered,[h.a.c]);
  assert.deepEqual(h.soap,[]);
  assert.equal((await h.reader.meetConfirm(other)).accepted,true);
  assert.deepEqual(h.soap.filter(([,op])=>op==='CreateItem'),[[h.b.key,'CreateItem']]);
  assert.ok(h.soap.every(([key])=>key===h.b.key));
});
