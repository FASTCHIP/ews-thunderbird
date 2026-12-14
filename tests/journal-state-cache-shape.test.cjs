/* Кэш journalState и проверка формы квитанции: журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const owner='a'.repeat(64),sig='c'.repeat(64);
const journal=verified=>Buffer.from(JSON.stringify({version:1,owner,entries:{[sig]:{state:'sent',at:1,verified}}}));
const valid=journal(true),invalid=journal('false');
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(initial){
  const b={hash:owner},reads={exists:0,stat:0,readJSON:0};
  let bytes=Buffer.from(initial),now=10000,writes=0;
  const ctx={ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},PathUtils:{join:(...parts)=>parts.join('/')},
    Date:class extends Date{static now(){return now;}},
    IOUtils:{
      async exists(){reads.exists++;return true;},
      async stat(){reads.stat++;return {size:bytes.length};},
      async readJSON(){reads.readJSON++;return JSON.parse(bytes.toString('utf8'));},
      async write(path,data){writes++;bytes=Buffer.from(data);},
    }};
  runInNewContext(source,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:'profile',E:{Fault}});
  return {reads,state:()=>api.journalState(b),advance:ms=>{now+=ms;},replace:value=>{bytes=Buffer.from(value);},
    unchanged(expected){
      assert.equal(writes,0,'без вызовов IOUtils.write');
      assert.deepEqual(bytes,expected,'байты журнала не изменились');
    }};
}

const oneRead={exists:1,stat:1,readJSON:1};

test('journalState до истечения TTL скрывает повреждение квитанции, а на границе TTL обнаруживает его',async()=>{
  const h=boot(valid);
  const before={...await h.state()};
  assert.deepEqual([before.journalError,before.journalErrorKind],[false,undefined]);
  assert.deepEqual(h.reads,oneRead);
  h.unchanged(valid);

  h.replace(invalid);
  h.advance(2999);
  // Фактическое поведение: прежний статус из кэша не означает, что подменённый журнал прошёл проверку.
  assert.deepEqual({...await h.state()},before);
  assert.deepEqual(h.reads,oneRead);
  h.unchanged(invalid);

  h.advance(1);
  const after=await h.state();
  assert.deepEqual([after.journalError,after.journalErrorKind],[true,'content']);
  assert.deepEqual(h.reads,{exists:2,stat:2,readJSON:2});
  h.unchanged(invalid);
});

test('journalState кэширует ошибку формы квитанции без повторного чтения в пределах TTL',async()=>{
  const h=boot(invalid);
  const before={...await h.state()};
  assert.deepEqual([before.journalError,before.journalErrorKind],[true,'content']);
  assert.deepEqual(h.reads,oneRead);
  h.unchanged(invalid);

  h.advance(2999);
  assert.deepEqual({...await h.state()},before);
  assert.deepEqual(h.reads,oneRead);
  h.unchanged(invalid);
});
