const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), DIR='/profile/ews-calendar-reader';
const NAME=HASH+'.json', FILE=DIR+'/'+NAME;

function load({present=true,existsError,connected=false}={}){
  const files=new Set(present?[FILE]:[]), checks=[], removals=[];
  class ExtensionError extends Error{}
  const ctx={
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{
      async exists(path){checks.push(path);if(existsError)throw existsError;return files.has(path);},
      async remove(path,opts){removals.push([path,structuredClone(opts)]);files.delete(path);},
    },
  };
  runInNewContext(source,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:DIR,cacheQueues:new Map(),
    bindings:new Map(connected?[['mailbox',{hash:HASH,dead:false}]]:[])});
  return {api,files,checks,removals};
}

test('forgetOrphan: недопустимые имена не приводят к удалению',async()=>{
  for(const name of [HASH.slice(1)+'.json',HASH+'.tmp','nested/'+NAME]){
    const {api,checks,removals}=load();
    await assert.rejects(()=>api.forgetOrphan(name),{
      message:'Недопустимое имя файла локальных данных.',
    },name);
    assert.deepEqual(checks,[],name);
    assert.deepEqual(removals,[],name);
  }
});

test('forgetOrphan: отсутствующий .json не требует подтверждения',async()=>{
  for(const opts of [undefined,{force:true}]){
    const {api,checks,removals}=load({present:false});
    const result=await api.forgetOrphan(NAME,opts);
    assert.deepEqual(structuredClone(result),{removed:[],pending:0,unverified:0});
    assert.deepEqual(checks,[FILE]);
    assert.deepEqual(removals,[]);
  }
});

test('forgetOrphan: сбой exists для .json пробрасывается без подмены даже с force',async()=>{
  for(const opts of [undefined,{force:true}]){
    const existsError=Object.assign(new Error('Сбой IOUtils.exists'),{name:'NotAllowedError'});
    const {api,checks,removals}=load({existsError});
    await assert.rejects(()=>api.forgetOrphan(NAME,opts),error=>{
      assert.strictEqual(error,existsError);
      assert.equal(error.message,'Сбой IOUtils.exists');
      return true;
    });
    assert.deepEqual(checks,[FILE]);
    assert.deepEqual(removals,[]);
  }
});

test('forgetOrphan: существующий .json удаляется один раз с ignoreAbsent',async()=>{
  const {api,files,removals}=load();
  const result=await api.forgetOrphan(NAME);
  assert.deepEqual(structuredClone(result),{removed:[FILE],pending:0,unverified:0});
  assert.deepEqual(removals,[[FILE,{ignoreAbsent:true}]]);
  assert.equal(files.has(FILE),false);
});

test('forgetOrphan: .json подключённого ящика нельзя удалить даже с force',async()=>{
  for(const opts of [undefined,{force:true}]){
    const {api,files,removals}=load({connected:true});
    await assert.rejects(()=>api.forgetOrphan(NAME,opts),{
      message:'Файл принадлежит подключённому ящику: удалите данные через строку ящика, чтобы обновить и календарь.',
    });
    assert.deepEqual(removals,[]);
    assert.equal(files.has(FILE),true);
  }
});
