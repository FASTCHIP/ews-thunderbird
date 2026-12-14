/* Восстановление journalState на границе TTL: журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const owner='a'.repeat(64),key='ews-reader://mailbox/'+owner,dir='profile';
const journalPath=dir+'/'+owner+'.sendlog',cachePath=dir+'/'+owner+'.json';
const journal=(pending,verified)=>Buffer.from(JSON.stringify({version:1,owner,entries:{
  ...(pending?{['b'.repeat(64)]:{state:'pending',at:1}}:{}),
  ['c'.repeat(64)]:{state:'sent',at:2,verified},
}}));
const valid=journal(true,false),updated=journal(false,true);
const oversized=Buffer.concat([valid,Buffer.alloc(1024*1024+1-valid.length,32)]);
const success=(pending,unverified)=>({pending,unverified,journalError:false});
const failure={pending:0,unverified:0,journalError:true,journalErrorKind:'read'};
const ioError=name=>Object.assign(new Error(name),{name});
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(t,{initial=valid,fault}={}){
  let bytes=initial,now=10000,writes=0;
  const calls={join:0,exists:0,stat:0,readJSON:0,getChildren:0,cacheStat:0};
  const ctx={ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    PathUtils:{join(...parts){calls.join++;return parts.join('/');}},
    Date:class extends Date{static now(){return now;}},
    IOUtils:{
      async exists(path){assert.equal(path,journalPath);calls.exists++;return bytes!==null;},
      async stat(path){
        if(path===cachePath){calls.cacheStat++;throw ioError('NotFoundError');}
        assert.equal(path,journalPath);
        calls.stat++;
        if(bytes===null)throw ioError('NotFoundError');
        if(fault==='stat')throw ioError('NotAllowedError');
        return {size:bytes.length};
      },
      async readJSON(path){
        assert.equal(path,journalPath);
        calls.readJSON++;
        if(bytes===null)throw ioError('NotFoundError');
        if(fault==='readJSON')throw ioError('NotAllowedError');
        return JSON.parse(bytes.toString('utf8'));
      },
      async getChildren(path){assert.equal(path,dir);calls.getChildren++;return bytes===null?[]:[journalPath];},
      async write(path,data){writes++;bytes=Buffer.from(data);},
    }};
  runInNewContext(source,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader(),b={hash:owner,c:{getProperty:()=>null}};
  Object.assign(api,{cacheDir:dir,E:{Fault},bindings:new Map([[key,b]]),
    describe:()=>({calendars:[{key}]})});
  t.after(()=>assert.equal(writes,0,'без вызовов IOUtils.write'));
  return {calls,state:()=>api.journalState(b),advance:ms=>{now+=ms;},
    replace(value){bytes=value;},restoreIO(){fault=undefined;},
    async inspect(){const {calendars:[item]}=await api.inspectCalendars();assert.equal(item.key,key);return item;},
    async inventory(){const {mailboxes:[item]}=await api.localInventory();assert.equal(item.key,key);return item;},
  };
}

function assertStatus(item,expected){
  const {pending,unverified,journalError}=item;
  assert.deepEqual({pending,unverified,journalError,
    ...(Object.hasOwn(item,'journalErrorKind')?{journalErrorKind:item.journalErrorKind}:{})},expected);
}
function assertCalls(h,{join,exists,stat,readJSON,getChildren=0,cacheStat=0}){
  assert.deepEqual(h.calls,{join,exists,stat,readJSON,getChildren,cacheStat});
}

// Мутации для отдельной копии xpi/api.js:
// 1. Убрать проверку возраста из условия возврата b.js.value: на 3000 мс
//    останутся кэшированные ошибки или старые счётчики; проверки нового статуса упадут.
// 2. Сбрасывать b.js в начале каждого journalState: на 2999 мс вернётся
//    другой объект и изменятся вызовы IO; inspect сразу увидит новые счётчики.
for(const [name,options,initialReads] of [
  ['сбой stat',{fault:'stat'},0],
  ['сбой readJSON',{fault:'readJSON'},1],
  ['JournalFull',{initial:oversized},0],
]){
  test('journalState: '+name+' кэшируется до 3000 мс',async t=>{
    const h=boot(t,options);
    const cached=await h.state();
    assert.deepEqual({...cached},failure);
    const first={join:1,exists:1,stat:1,readJSON:initialReads};
    assertCalls(h,first);

    h.restoreIO();
    h.replace(valid);
    h.advance(2999);
    assert.strictEqual(await h.state(),cached);
    assertCalls(h,first);

    h.advance(1);
    assert.deepEqual({...await h.state()},success(1,1));
    assertCalls(h,{join:2,exists:2,stat:2,readJSON:initialReads+1});
  });
}

test('journalState: исчезнувший журнал становится пустым на границе TTL',async t=>{
  const h=boot(t);
  const cached=await h.state();
  assert.deepEqual({...cached},success(1,1));
  assertCalls(h,{join:1,exists:1,stat:1,readJSON:1});

  h.replace(null);
  h.advance(2999);
  assert.strictEqual(await h.state(),cached);
  assertCalls(h,{join:1,exists:1,stat:1,readJSON:1});
  // stat метаданных уже получает NotFoundError; чтение журнала ещё закэшировано.
  const inventory=await h.inventory();
  assert.equal(inventory.journalBytes,0);
  assert.equal(Object.hasOwn(inventory,'inventoryError'),false);
  assertStatus(inventory,success(1,1));
  assertCalls(h,{join:3,exists:1,stat:2,readJSON:1,getChildren:1,cacheStat:1});

  h.advance(1);
  // После TTL exists сообщает об отсутствии, поэтому stat для чтения не нужен.
  assert.deepEqual({...await h.state()},success(0,0));
  assertCalls(h,{join:4,exists:2,stat:2,readJSON:1,getChildren:1,cacheStat:1});
});

test('inspectCalendars и localInventory используют один TTL на одной привязке',async t=>{
  const h=boot(t);
  assertStatus(await h.inspect(),success(1,1));
  assertCalls(h,{join:1,exists:1,stat:1,readJSON:1});

  h.advance(2999);
  h.replace(updated);
  assertStatus(await h.inspect(),success(1,1));
  assertCalls(h,{join:1,exists:1,stat:1,readJSON:1});
  const inventory=await h.inventory();
  assertStatus(inventory,success(1,1));
  assert.equal(inventory.journalBytes,updated.length);
  assertCalls(h,{join:3,exists:1,stat:2,readJSON:1,getChildren:1,cacheStat:1});

  h.advance(1);
  assertStatus(await h.inspect(),success(0,0));
  assertCalls(h,{join:4,exists:2,stat:3,readJSON:2,getChildren:1,cacheStat:1});
  assertStatus(await h.inventory(),success(0,0));
  // Inventory добавляет только обход и stat метаданных, а не чтение журнала.
  assertCalls(h,{join:6,exists:2,stat:4,readJSON:2,getChildren:2,cacheStat:2});
});
