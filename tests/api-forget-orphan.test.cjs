const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), DIR='/profile/ews-calendar-reader';
const NAME=HASH+'.sendlog', FILE=DIR+'/'+NAME;
const journal=entries=>({version:1,owner:HASH,entries});
const unfinished=journal({
  ['b'.repeat(64)]:{state:'pending',at:1},
  ['c'.repeat(64)]:{state:'sent',verified:false,at:2},
  ['d'.repeat(64)]:{state:'sent',verified:true,at:3},
});
const damaged='Журнал отправки повреждён: удаление требует подтверждения.';
const unreadable='Журнал отправки не удалось прочитать: удаление требует подтверждения.';

function load({data=unfinished,absent=false,failAt,connected=false}={}){
  const files=new Map(absent?[]:[[FILE,JSON.stringify(data)]]), removals=[];
  const fail=operation=>{
    if(failAt===operation)throw Object.assign(new Error(operation),{name:'NotAllowedError'});
  };
  class ExtensionError extends Error{}
  const ctx={
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{
      async exists(path){fail('exists');return files.has(path);},
      async readJSON(path){fail('readJSON');return JSON.parse(files.get(path));},
      async remove(path){removals.push(path);files.delete(path);},
    },
  };
  runInNewContext(source,ctx);
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:DIR,cacheQueues:new Map(),
    bindings:new Map(connected?[['ews-reader://mailbox/'+HASH,{hash:HASH,dead:false}]]:[])});
  return {api,files,removals};
}

for(const [name,options,message,counters] of [
  ['незавершённые операции',{},'Журнал содержит незавершённые операции: 2. Повтор без подтверждения запрещён.',[1,1]],
  ['неверная форма журнала',{data:journal([])},damaged,[0,0]],
  ['неверная запись журнала',{data:journal({['b'.repeat(64)]:{state:'unknown',at:1}})},damaged,[0,0]],
  ['сбой readJSON',{failAt:'readJSON'},unreadable,[0,0]],
  ['сбой exists',{failAt:'exists'},unreadable,[0,0]],
]){
  test('forgetOrphan: '+name,async()=>{
    const {api,files,removals}=load(options);
    await assert.rejects(()=>api.forgetOrphan(NAME),{message});
    assert.equal(files.has(FILE),true);
    assert.deepEqual(removals,[]);

    const result=await api.forgetOrphan(NAME,{force:true});
    assert.deepEqual([...result.removed],[FILE]);
    assert.deepEqual([result.pending,result.unverified],counters);
    assert.deepEqual(removals,[FILE]);
    assert.equal(files.has(FILE),false);
  });
}

test('forgetOrphan: отсутствующий журнал не требует подтверждения',async()=>{
  const {api,removals}=load({absent:true});
  for(const opts of [undefined,{force:true}]){
    const result=await api.forgetOrphan(NAME,opts);
    assert.deepEqual([...result.removed],[]);
    assert.deepEqual([result.pending,result.unverified],[0,0]);
  }
  assert.deepEqual(removals,[]);
});

test('forgetOrphan: журнал подключённого ящика нельзя удалить даже с force',async()=>{
  const {api,files,removals}=load({connected:true});
  for(const opts of [undefined,{force:true}]){
    await assert.rejects(()=>api.forgetOrphan(NAME,opts),{
      message:'Файл принадлежит подключённому ящику: удалите данные через строку ящика, чтобы обновить и календарь.',
    });
  }
  assert.equal(files.has(FILE),true);
  assert.deepEqual(removals,[]);
});
