'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const controllerSource=readFileSync('xpi/meeting-controller.js','utf8');
const expired='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.';
const draft={subject:'Встреча',required:['guest@example.invalid'],optional:[]};
class ExtensionError extends Error{}
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function setup({legacy=false,entries={}}={}){
  const files=new Map(),removes=[],soap=[],writes=[];
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{
      ExtensionAPI:class{},EventManager:class{api(){}}
    }})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    IOUtils:{
      exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),
      readJSON:async path=>JSON.parse(files.get(path)),
      remove:async path=>{removes.push(path);files.delete(path);},
      write:async(path,bytes)=>{writes.push(path);files.set(path,Buffer.from(bytes).toString());},
    },
  },{filename:'xpi/api.js'});
  const MeetingController=runInNewContext(controllerSource+'\nMeetingController',{
    Ews:{Fault},MeetingWire:{
      draft:d=>d,folderRequest:(folder,owner)=>({folder,owner}),parseFolder:()=> 'calendar',
      create:()=> 'create',parseWrite:()=>({id:'item'}),detailsRequest:id=>id,
      details:()=>({id:'item',folder:'calendar'}),
    },
  },{filename:'xpi/meeting-controller.js'});
  const api=Object.assign(new Api(),{
    cacheDir:'cache',cacheQueues:new Map(),bindings:new Map(),E:{Fault},ensure:async()=>{},
  });
  function mailbox(label,journalEntries){
    const hash=label.repeat(64),key='ews-reader://mailbox/'+hash,email=label+'@example.invalid';
    const b={hash,key,email,ready:true,rows:[],c:{mItems:{},getProperty:()=>false,
      startBatch(){},endBatch(){},observers:{notify(){}}}};
    api.bindings.set(key,b);
    const cache=api.cacheFile(b),journal=api.journalFile(b);
    files.set(cache,'{}');
    files.set(journal,JSON.stringify({version:1,owner:hash,entries:journalEntries}));
    return {key,cache,journal};
  }
  const a=mailbox('a',entries),b=mailbox('b',{});
  let nextToken=0;
  const ctl=new MeetingController({
    binding:key=>api.bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>createHash('sha256').update(value).digest('hex'),refresh:()=>{},
    call:async(box,auth,op)=>{soap.push([box.key,op]);},
    readJournal:box=>api.readJournal(box),saveJournal:(box,value)=>api.saveJournal(box,value),
  });
  api.meet=legacy?{
    previewCreate:ctl.previewCreate.bind(ctl),confirm:ctl.confirm.bind(ctl),
    withJournalQueue:ctl.withJournalQueue.bind(ctl),
  }:ctl;
  const reader=api.getAPI({}).ewsReader;
  return {a,b,ctl,reader,files,removes,soap,writes,
    preview:async key=>(await reader.meetCreate(key,draft)).token};
}

async function rejectsWithoutEffects(h,token){
  const soapBefore=h.soap.length,writesBefore=h.writes.length;
  await assert.rejects(h.reader.meetConfirm(token),{message:expired});
  assert.equal(h.soap.length,soapBefore);
  assert.equal(h.writes.length,writesBefore);
}

test('forgetLocal удаляет снимок и журнал; старый токен отклоняется без SOAP и записи',async()=>{
  const h=setup(),token=await h.preview(h.a.key);
  h.soap.length=0;
  await h.reader.forgetLocal(h.a.key);
  assert.deepEqual(h.removes,[h.a.cache,h.a.journal]);
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.has(h.a.journal),false);
  await rejectsWithoutEffects(h,token);
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.files.has(h.a.journal),false);
});

test('отзыв считает только токены указанного ящика, чужой токен работает',async()=>{
  const h=setup(),first=await h.preview(h.a.key),second=await h.preview(h.a.key);
  const other=await h.preview(h.b.key);
  assert.equal(h.ctl.revokePreviews(h.a.key),2);
  assert.equal(h.ctl.revokePreviews(h.a.key),0);
  await assert.rejects(h.ctl.confirm(first),{code:'PreviewExpired'});
  await rejectsWithoutEffects(h,second);
  h.soap.length=0;
  assert.equal((await h.reader.meetConfirm(other)).accepted,true);
  assert.deepEqual(h.soap.filter(([,op])=>op==='CreateItem'),[[h.b.key,'CreateItem']]);
});

test('forgetLocal без метода отзыва сохраняет прежнее поведение',async()=>{
  const h=setup({legacy:true}),token=await h.preview(h.a.key);
  const result=await h.reader.forgetLocal(h.a.key);
  assert.deepEqual(structuredClone(result),{removed:[h.a.cache,h.a.journal],kept:[],pending:0,unverified:0});
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.has(h.a.journal),false);
  assert.equal((await h.reader.meetConfirm(token)).accepted,true);
});

for(const legacy of [false,true])test(`clearCache ${legacy?'без метода отзыва':'отзывает только свои токены'}`,async()=>{
  const h=setup({legacy}),token=await h.preview(h.a.key),other=await h.preview(h.b.key);
  const journal=h.files.get(h.a.journal);
  assert.equal(await h.reader.clearCache(h.a.key),undefined);
  assert.deepEqual(h.removes,[h.a.cache]);
  assert.equal(h.files.has(h.a.cache),false);
  assert.equal(h.files.get(h.a.journal),journal);
  if(legacy)assert.equal((await h.reader.meetConfirm(token)).accepted,true);
  else await rejectsWithoutEffects(h,token);
  assert.equal((await h.reader.meetConfirm(other)).accepted,true);
});

test('число отозванных не меняет результат forgetLocal; отказ без force не отзывает токены',async()=>{
  const entries={['1'.repeat(64)]:{state:'pending',at:1},['2'.repeat(64)]:{state:'sent',at:2}};
  const h=setup({entries}),first=await h.preview(h.a.key),second=await h.preview(h.a.key);
  await assert.rejects(h.reader.forgetLocal(h.a.key),{
    message:'Журнал содержит незавершённые операции: 2. Повтор без подтверждения запрещён.',
  });
  assert.deepEqual(h.removes,[]);
  assert.ok(h.ctl.previews.has(first)&&h.ctl.previews.has(second));
  const result=await h.reader.forgetLocal(h.a.key,{force:true});
  const baseline=setup({entries});
  assert.deepEqual(structuredClone(result),structuredClone(await baseline.reader.forgetLocal(baseline.a.key,{force:true})));
  assert.deepEqual(structuredClone(result),{removed:[h.a.cache,h.a.journal],kept:[],pending:1,unverified:1});
  await rejectsWithoutEffects(h,first);
  await rejectsWithoutEffects(h,second);
});
