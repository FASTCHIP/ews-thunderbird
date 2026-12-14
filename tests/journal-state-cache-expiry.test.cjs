/* Истечение TTL закэшированных ошибок journalState: журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const owner='a'.repeat(64),sig='c'.repeat(64);
const journal=verified=>Buffer.from(JSON.stringify({version:1,owner,entries:{[sig]:{state:'sent',at:1,verified}}}));
const valid=journal(true),invalid=journal('false');
const success={pending:0,unverified:0,journalError:false};
const failure=kind=>({pending:0,unverified:0,journalError:true,journalErrorKind:kind});
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(initial,{failExists=false}={}){
  const b={hash:owner},calls={join:0,exists:0,stat:0,readJSON:0};
  let bytes=Buffer.from(initial),now=10000,writes=0;
  const ctx={ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},
    PathUtils:{join(...parts){calls.join++;return parts.join('/');}},
    Date:class extends Date{static now(){return now;}},
    IOUtils:{
      async exists(){calls.exists++;if(failExists)throw new Error('IOUtils.exists');return true;},
      async stat(){calls.stat++;return {size:bytes.length};},
      async readJSON(){calls.readJSON++;return JSON.parse(bytes.toString('utf8'));},
      async write(path,data){writes++;bytes=Buffer.from(data);},
    }};
  runInNewContext(source,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:'profile',E:{Fault}});
  return {calls,state:()=>api.journalState(b),advance:ms=>{now+=ms;},
    replace(value){bytes=Buffer.from(value);},restoreIO(){failExists=false;},
    unchanged(expected){
      assert.equal(writes,0,'без вызовов IOUtils.write');
      assert.deepEqual(bytes,expected,'байты журнала не изменились');
    }};
}

const oneRead={join:1,exists:1,stat:1,readJSON:1};

// Мутации для отдельной копии xpi/api.js:
// 1. Для b.js.value.journalError возвращать b.js.value без проверки возраста:
//    в обоих сценариях истечения TTL упадёт assert.deepEqual статуса на 3000 мс (success).
// 2. Сбрасывать b.js в начале каждого journalState:
//    на 2999 мс упадёт assert.strictEqual по ссылке, а в отдельном тесте
//    без продвижения часов — assert.deepEqual полного статуса ошибки.

test('journalState: ошибка content истекает ровно через 3000 мс',async()=>{
  const h=boot(invalid);
  const cached=await h.state();
  assert.deepEqual({...cached},failure('content'));
  assert.deepEqual(h.calls,oneRead);
  h.unchanged(invalid);

  h.advance(2999);
  assert.strictEqual(await h.state(),cached);
  assert.deepEqual(h.calls,oneRead);
  h.unchanged(invalid);

  h.advance(1);
  h.replace(valid);
  assert.deepEqual({...await h.state()},success);
  assert.deepEqual(h.calls,{join:2,exists:2,stat:2,readJSON:2});
  h.unchanged(valid);
});

test('journalState: ошибка read истекает через 3000 мс после сбоя exists',async()=>{
  const h=boot(valid,{failExists:true});
  const failedRead={join:1,exists:1,stat:0,readJSON:0};
  const cached=await h.state();
  assert.deepEqual({...cached},failure('read'));
  assert.deepEqual(h.calls,failedRead);
  h.unchanged(valid);

  h.restoreIO();
  h.advance(2999);
  assert.strictEqual(await h.state(),cached);
  assert.deepEqual(h.calls,failedRead);
  h.unchanged(valid);

  h.advance(1);
  assert.deepEqual({...await h.state()},success);
  assert.deepEqual(h.calls,{join:2,exists:2,stat:1,readJSON:1});
  h.unchanged(valid);
});

test('journalState: исправление файла без истечения TTL не заменяет ошибку успехом',async()=>{
  const h=boot(invalid);
  assert.deepEqual({...await h.state()},failure('content'));
  assert.deepEqual(h.calls,oneRead);
  h.unchanged(invalid);

  h.replace(valid);
  assert.deepEqual({...await h.state()},failure('content'));
  assert.deepEqual(h.calls,oneRead);
  h.unchanged(valid);
});
