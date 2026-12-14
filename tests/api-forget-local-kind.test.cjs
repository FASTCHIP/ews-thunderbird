const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), OTHER='b'.repeat(64);
const INVALID='Журнал отправки повреждён: удаление требует подтверждения.';
const UNREADABLE='Журнал отправки не удалось прочитать: удаление требует подтверждения.';
const UNAVAILABLE='Календарь недоступен или ящик отключён.';
class ExtensionError extends Error{}

function setup({version=1,owner=HASH,entries={},failure,dead=false,absent=false}={}){
  const PathUtils={profileDir:'/profile',join:(...parts)=>parts.join('/')};
  const cacheDir=PathUtils.join(PathUtils.profileDir,'ews-calendar-reader');
  const cache=PathUtils.join(cacheDir,HASH+'.json');
  const journal=PathUtils.join(cacheDir,HASH+'.sendlog');
  const files=new Map([
    [cache,JSON.stringify({schema:2,owner:HASH,rows:[],at:1})],
    [journal,JSON.stringify({version,owner,entries})],
  ]);
  const removes=[];
  const read=(method,path)=>{
    if(method===failure&&path===journal)throw new Error('I/O: '+method);
    assert.ok(files.has(path),'Нет файла: '+path);
    return files.get(path);
  };
  const IOUtils={
    exists:async path=>files.has(path),
    stat:async path=>({size:Buffer.byteLength(read('stat',path))}),
    readJSON:async path=>JSON.parse(read('readJSON',path)),
    remove:async path=>{removes.push(path);files.delete(path);},
  };
  const Api=runInNewContext(source+'\n;this.ewsReader',{IOUtils,PathUtils,
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}}})},
  },{filename:'xpi/api.js'});
  const b={hash:HASH,key:'ews-reader://mailbox/'+HASH,dead,status:'Последняя копия',
    c:{mItems:Object.create(null),startBatch(){},endBatch(){},observers:{notify(){}}},
  };
  const api=Object.assign(new Api(),{cacheDir,cacheQueues:new Map(),closed:false,
    bindings:new Map(absent?[]:[[b.key,b]]),
    E:{Fault:class Fault extends Error{constructor(code){super(code);this.code=code;}}},
  });
  return {api,b,cache,journal,files,removes};
}

const cases=[
  {name:'журнал с записью pending',
    entries:{['c'.repeat(64)]:{state:'pending',at:1}},pending:1,
    message:'Журнал содержит незавершённые операции: 1. Повтор без подтверждения запрещён.'},
  {name:'неверная версия журнала',version:2,message:INVALID},
  {name:'чужой владелец журнала',owner:OTHER,message:INVALID},
  {name:'сбой readJSON журнала',failure:'readJSON',message:UNREADABLE},
  {name:'сбой stat журнала',failure:'stat',message:UNREADABLE},
];

async function assertRefused({api,b,files,removes},message,opts){
  const before=new Map(files);
  await assert.rejects(()=>api.forgetLocal(b.key,opts),{message});
  assert.deepEqual(removes,[],'IOUtils.remove не должен вызываться');
  assert.deepEqual(files,before,'снимок и журнал должны остаться без изменений');
}

for(const scenario of cases){
  test('forgetLocal без force: '+scenario.name,async()=>{
    await assertRefused(setup(scenario),scenario.message);
  });

  test('forgetLocal с force: '+scenario.name,async()=>{
    const {api,b,cache,journal,files,removes}=setup(scenario);
    const result=await api.forgetLocal(b.key,{force:true});
    assert.deepEqual(removes,[cache,journal],'отдельный вызов IOUtils.remove для каждого файла');
    assert.equal(files.size,0);
    assert.deepEqual(structuredClone(result),{
      removed:[cache,journal],kept:[],pending:scenario.pending??0,unverified:0,
    });
    assert.equal(b.status,'Локальные данные удалены');
  });
}

for(const [name,opts] of [['отключённая привязка',{dead:true}],['отсутствующая привязка',{absent:true}]]){
  test('forgetLocal: '+name,async()=>{
    await assertRefused(setup(opts),UNAVAILABLE);
    await assertRefused(setup(opts),UNAVAILABLE,{force:true});
  });
}
