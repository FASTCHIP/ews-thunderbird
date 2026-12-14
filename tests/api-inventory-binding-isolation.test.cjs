const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const core=readFileSync('xpi/core.js','utf8');
const DIR='/profile/ews-calendar-reader', NOW=60000;
const denied=()=>Object.assign(new Error('отказано в доступе'),{name:'NotAllowedError'});
const missing=()=>Object.assign(new Error('файл отсутствует'),{name:'NotFoundError'});

function fixture(letter,cache,records,pending,unverified){
  const hash=letter.repeat(64),key='ews-reader://mailbox/'+hash,email=letter+'@dept.invalid';
  const entries=Object.fromEntries(records.map((record,i)=>[(i+1).toString(16).repeat(64),{at:i,...record}]));
  const log=JSON.stringify({version:1,owner:hash,entries});
  return {binding:{key,hash,email},cachePath:`${DIR}/${hash}.json`,logPath:`${DIR}/${hash}.sendlog`,cache,log,
    row:{key,email,cacheBytes:Buffer.byteLength(cache),cacheAgeMs:1000,journalBytes:Buffer.byteLength(log),
      pending,unverified,journalError:false}};
}
const pending={state:'pending'}, unverified={state:'sent',verified:false}, verified={state:'sent',verified:true};
const first=fixture('a','{}',[pending,unverified],1,1);
const second=fixture('b','{"rows":[]}',[pending,pending,unverified,unverified,verified],2,2);
const failedJournal={pending:0,unverified:0,journalError:true,journalErrorKind:'read'};

function load({readError=false,statusError,statError=false,removeError,listError=false,absent=false}={}){
  const files=new Map([first,second].flatMap(f=>[[f.cachePath,f.cache],[f.logPath,f.log]]));
  if(absent)files.delete(first.logPath);
  const binding={...first.binding};
  // Ошибки ввода-вывода ловит journalState; доступ к кэшу статуса лежит вне его try.
  if(statusError==='get')Object.defineProperty(binding,'js',{get(){throw denied();}});
  if(statusError==='set')Object.defineProperty(binding,'js',{set(){throw denied();}});
  const ctx=createContext({
    Date:{now:()=>NOW},PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    IOUtils:{
      async getChildren(path){assert.equal(path,DIR);if(listError)throw denied();return [...files.keys()];},
      async exists(path){return files.has(path);},
      async stat(path){
        if(statError&&path===first.cachePath)throw denied();
        if(!files.has(path))throw missing();
        return {size:Buffer.byteLength(files.get(path)),lastModified:NOW-1000};
      },
      async readJSON(path){if(readError&&path===first.logPath)throw denied();return JSON.parse(files.get(path));},
      async remove(path){if(path===first.cachePath&&removeError)throw removeError;files.delete(path);},
    },
  });
  runInContext(core,ctx);
  runInContext(source,ctx);
  const api=new ctx.ewsReader();
  Object.assign(api,{E:ctx.Ews,cacheDir:DIR,cacheQueues:new Map(),ensure:async()=>{},
    bindings:new Map([[binding.key,binding],[second.binding.key,{...second.binding}]])});
  return api.getAPI({}).ewsReader;
}

async function check(api,fields={},extra={}){
  let result;
  await assert.doesNotReject(async()=>{result=await api.localInventory();},'сбой одного ящика не должен прерывать список');
  assert.deepEqual(structuredClone(result),{mailboxes:[{...first.row,...fields},second.row],orphans:[],cacheDir:DIR,...extra});
}

test('ошибка чтения журнала первого ящика не скрывает второй',async()=>{
  await check(load({readError:true}),failedJournal);
});

test('исключение при чтении статуса первого ящика не скрывает второй',async()=>{
  await check(load({statusError:'get'}),failedJournal);
});

test('ошибка чтения журнала и сохранения статуса первого ящика не скрывает второй',async()=>{
  await check(load({readError:true,statusError:'set'}),failedJournal);
});

test('ошибка stat снимка первого ящика сохраняет счётчики обоих журналов',async()=>{
  await check(load({statError:true}),{cacheBytes:null,cacheAgeMs:null,inventoryError:'stat-failed'});
});

test('ошибка remove первого ящика не мешает последующей инвентаризации',async()=>{
  const removeError=denied(),api=load({removeError});
  await assert.rejects(api.forgetLocal(first.binding.key,{force:true}),err=>err===removeError);
  await check(api);
});

test('ошибка перечисления каталога оставляет оба ящика, но скрывает сирот',async()=>{
  await check(load({listError:true}),{},{orphans:null,inventoryError:'list-failed'});
});

test('отсутствие журнала первого ящика не является ошибкой',async()=>{
  await check(load({absent:true}),{journalBytes:0,pending:0,unverified:0});
});

test('оба здоровых ящика возвращают свои размеры и счётчики',async()=>{
  await check(load());
});
