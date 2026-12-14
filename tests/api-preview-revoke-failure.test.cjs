'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const controllerSource=readFileSync('xpi/meeting-controller.js','utf8');
const expired='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.';
class ExtensionError extends Error{}
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function mailbox(label,entries={}){
  const hash=label.repeat(64);
  return {
    binding:{hash,key:'ews-reader://mailbox/'+hash,email:label+'@example.invalid',ready:true,rows:[],
      c:{mItems:{},getProperty:()=>false,startBatch(){},endBatch(){},observers:{notify(){}}}},
    snapshot:'cache/'+hash+'.json',journal:'cache/'+hash+'.sendlog',
    snapshotData:JSON.stringify({schema:2,owner:hash,at:1,rows:[]}),
    journalData:JSON.stringify({version:1,owner:hash,entries}),
  };
}

async function setup({entries,failRemove}={}){
  const a=mailbox('a',entries),b=mailbox('b');
  const files=new Map([a,b].flatMap(box=>[[box.snapshot,box.snapshotData],[box.journal,box.journalData]]));
  const reads=[],removes=[],writes=[],soap=[];
  const removeError=new Error('IOUtils.remove: отказ');
  const failOwnWrite=Boolean(failRemove);
  const {ewsReader:Api}=runInNewContext(apiSource+'\nthis',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{
      ExtensionAPI:class{},EventManager:class{api(){}}
    }})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    IOUtils:{
      async exists(path){reads.push(['exists',path]);return files.has(path);},
      async stat(path){reads.push(['stat',path]);return {size:Buffer.byteLength(files.get(path))};},
      async readJSON(path){reads.push(['readJSON',path]);return JSON.parse(files.get(path));},
      async remove(path){
        removes.push(path);
        if(failRemove&&path===a[failRemove]){failRemove=undefined;throw removeError;}
        files.delete(path);
      },
      async write(path,bytes){
        writes.push(path);
        // В сценариях сбоя запись тоже запрещена, но до IOUtils.write дело не доходит.
        if(failOwnWrite&&(path===a.snapshot||path===a.journal))throw new Error('IOUtils.write: отказ');
        files.set(path,Buffer.from(bytes).toString());
      },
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
    cacheDir:'cache',cacheQueues:new Map(),bindings:new Map([a,b].map(({binding})=>[binding.key,binding])),
    E:{Fault},ensure:async()=>{},
  });
  let nextToken=0;
  api.meet=new MeetingController({
    binding:key=>api.bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>createHash('sha256').update(value).digest('hex'),refresh:()=>{},
    call:async(box,auth,op)=>{soap.push([box.key,op]);},
    readJournal:box=>api.readJournal(box),saveJournal:(box,value)=>api.saveJournal(box,value),
  });
  const reader=api.getAPI({}).ewsReader;
  const draft={subject:'Встреча',required:['guest@example.invalid'],optional:[]};
  const own=(await reader.meetCreate(a.binding.key,draft)).token;
  const other=(await reader.meetCreate(b.binding.key,draft)).token;
  soap.length=0; // Проверяем вызовы после подготовки настоящих превью.
  return {a,b,files,reads,removes,writes,soap,removeError,reader,own,other};
}

function assertFiles(h,{snapshot=true}={}){
  assert.equal(h.files.get(h.a.snapshot),snapshot?h.a.snapshotData:undefined);
  assert.equal(h.files.get(h.a.journal),h.a.journalData);
  assert.equal(h.files.get(h.b.snapshot),h.b.snapshotData);
  assert.equal(h.files.get(h.b.journal),h.b.journalData);
}

async function assertExpired(h){
  // Публичный API преобразует код PreviewExpired в это сообщение.
  await assert.rejects(h.reader.meetConfirm(h.own),{message:expired});
}

function assertEffects(h,removes){
  assert.deepEqual(h.removes,removes);
  assert.deepEqual(h.writes,[]);
  assert.deepEqual(h.soap,[]);
}

async function assertConfirmed(h,box,token){
  const soapStart=h.soap.length,writeStart=h.writes.length;
  const result=await h.reader.meetConfirm(token);
  assert.equal(result.accepted,true);
  assert.equal(result.duplicate,false);
  assert.deepEqual(h.soap.slice(soapStart),['GetFolder','GetFolder','CreateItem','GetItem'].map(op=>[box.binding.key,op]));
  assert.deepEqual(h.writes.slice(writeStart),[box.journal,box.journal]);
}

// Характеризация текущего поведения: сбой удаления не откатывает отзыв.
for(const [kind,label] of [['snapshot','снимка'],['journal','журнала']]){
  test(`forgetLocal: сбой удаления ${label} отклоняет вызов, но не возвращает старое превью`,async()=>{
    const h=await setup({failRemove:kind});
    const expected=kind==='snapshot'?[h.a.snapshot]:[h.a.snapshot,h.a.journal];
    await assert.rejects(h.reader.forgetLocal(h.a.binding.key),error=>error===h.removeError);
    assertEffects(h,expected);
    assertFiles(h,{snapshot:kind==='snapshot'});
    await assertExpired(h);
    assertEffects(h,expected);
    await assertConfirmed(h,h.b,h.other);
  });
}

test('clearCache: сбой удаления отзывает превью, не затрагивает журнал и не блокирует повторную очистку',async()=>{
  const h=await setup({entries:{['1'.repeat(64)]:{state:'pending',at:1}},failRemove:'snapshot'});
  const key=h.a.binding.key,path=h.a.snapshot;
  await assert.rejects(h.reader.clearCache(key),error=>error===h.removeError);
  assertEffects(h,[path]);
  assert.deepEqual(h.reads,[]);
  assertFiles(h);
  await assertExpired(h);
  assertEffects(h,[path]);
  assert.equal(await h.reader.clearCache(key),undefined);
  assertEffects(h,[path,path]);
  assert.deepEqual(h.reads,[]);
  assertFiles(h,{snapshot:false});
  await assertConfirmed(h,h.b,h.other);
});

test('forgetLocal без force: незавершённая операция блокирует удаление до отзыва превью',async()=>{
  const h=await setup({entries:{['1'.repeat(64)]:{state:'pending',at:1}}});
  await assert.rejects(h.reader.forgetLocal(h.a.binding.key),{
    message:'Журнал содержит незавершённые операции: 1. Повтор без подтверждения запрещён.',
  });
  assertEffects(h,[]);
  assertFiles(h);
  await assertConfirmed(h,h.a,h.own);
  await assertConfirmed(h,h.b,h.other);
});
