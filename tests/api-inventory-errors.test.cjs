// Инвентаризация реального API с подменой локальных файлов и хоста Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const DIR='/profile/ews-calendar-reader', HASH='a'.repeat(64), FOREIGN='b'.repeat(64);
const KEY='ews-reader://mailbox/'+HASH, EMAIL='alice@dept.invalid';
const CACHE=HASH+'.json', JOURNAL=HASH+'.sendlog';
const NOW=60000;
const ioError=name=>Object.assign(new Error('Синтетическая ошибка IO'),{name});
const journal=owner=>JSON.stringify({version:1,owner,entries:{
  ['c'.repeat(64)]:{state:'pending',at:1},
  ['d'.repeat(64)]:{state:'sent',at:2},
  ['e'.repeat(64)]:{state:'sent',verified:true,at:3},
}});
const mailbox=(fields={})=>({key:KEY,email:EMAIL,cacheBytes:0,cacheAgeMs:null,journalBytes:0,
  pending:0,unverified:0,journalError:false,...fields});
const orphan=(file,fields={})=>({file,bytes:2,ageMs:1000,pending:0,unverified:0,error:false,...fields});

function load({files={},missing=false,cacheDir=DIR,listError,statErrors={}}={}){
  const IOUtils={
    getChildren:async p=>{assert.equal(p,DIR);if(missing||listError)throw ioError(listError||'NotFoundError');return Object.keys(files).map(n=>DIR+'/'+n);},
    stat:async p=>{const n=p.slice(DIR.length+1);if(statErrors[n])throw ioError(statErrors[n]);
      if(!Object.hasOwn(files,n))throw ioError('NotFoundError');return {size:Buffer.byteLength(files[n]),lastModified:NOW-1000};},
    exists:async p=>Object.hasOwn(files,p.slice(DIR.length+1)),
    readJSON:async p=>JSON.parse(files[p.slice(DIR.length+1)]),
  };
  const ctx={IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},Date:{now:()=>NOW},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  runInNewContext(source,ctx);
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir,bindings:new Map([[KEY,{hash:HASH,email:EMAIL}]]),ensure:async()=>{}});
  return async()=>structuredClone(await api.getAPI({}).ewsReader.localInventory());
}

test('Инвентаризация: полный ответ для доступного каталога',async()=>{
  const log=journal(HASH),inventory=load({files:{[CACHE]:'{}',[JOURNAL]:log}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({cacheBytes:2,cacheAgeMs:1000,
    journalBytes:Buffer.byteLength(log),pending:1,unverified:1})],orphans:[],cacheDir:DIR});
});

test('Инвентаризация: отсутствующий каталог не считается ошибкой',async()=>{
  assert.deepEqual(await load({missing:true})(),{mailboxes:[mailbox()],orphans:[],cacheDir:DIR});
});

test('Инвентаризация: незаданный путь к каталогу не считается ошибкой',async()=>{
  assert.deepEqual(await load({cacheDir:null})(),{mailboxes:[mailbox()],orphans:[],cacheDir:'null'});
});

test('Инвентаризация: ошибка перечисления не скрывает доступные данные ящика',async()=>{
  const log=journal(HASH),inventory=load({files:{[CACHE]:'{}',[JOURNAL]:log},listError:'NotAllowedError'});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({cacheBytes:2,cacheAgeMs:1000,
    journalBytes:Buffer.byteLength(log),pending:1,unverified:1})],orphans:null,cacheDir:DIR,inventoryError:'list-failed'});
});

test('Инвентаризация: ошибка stat не удаляет чужой журнал и соседние строки',async()=>{
  const log=FOREIGN+'.sendlog',copy=FOREIGN+'.json';
  const inventory=load({files:{[CACHE]:'{}',[log]:journal(FOREIGN),[copy]:'{}'},statErrors:{[log]:'NotAllowedError'}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({cacheBytes:2,cacheAgeMs:1000})],orphans:[
    orphan(log,{bytes:null,ageMs:null,pending:1,unverified:1,inventoryError:'stat-failed'}),orphan(copy),
  ],cacheDir:DIR});
});

test('Инвентаризация: исчезнувший после перечисления снимок ящика имеет неизвестный размер',async()=>{
  const log=journal(HASH),inventory=load({files:{[CACHE]:'{}',[JOURNAL]:log},statErrors:{[CACHE]:'NotFoundError'}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({cacheBytes:null,journalBytes:Buffer.byteLength(log),
    pending:1,unverified:1,inventoryError:'stat-failed'})],orphans:[],cacheDir:DIR});
});

test('Инвентаризация: ошибка stat журнала ящика не скрывает размер снимка',async()=>{
  const inventory=load({files:{[CACHE]:'{}',[JOURNAL]:journal(HASH)},statErrors:{[JOURNAL]:'NotAllowedError'}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({cacheBytes:2,cacheAgeMs:1000,journalBytes:null,
    journalError:true,journalErrorKind:'read',inventoryError:'stat-failed'})],orphans:[],cacheDir:DIR});
});

test('Инвентаризация: повреждённые журналы сохраняют размер и отдельный признак ошибки',async()=>{
  const log=FOREIGN+'.sendlog',inventory=load({files:{[JOURNAL]:'{!',[log]:'{!'}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox({journalBytes:2,journalError:true,journalErrorKind:'read'})],
    orphans:[orphan(log,{error:true})],cacheDir:DIR});
});

test('Инвентаризация: чужой снимок остаётся в списке лишних файлов',async()=>{
  const copy=FOREIGN+'.json',inventory=load({files:{[copy]:'{}','other.txt':'!'}});
  assert.deepEqual(await inventory(),{mailboxes:[mailbox()],orphans:[orphan(copy)],cacheDir:DIR});
});
