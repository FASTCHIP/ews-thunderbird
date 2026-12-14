'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const hash='b'.repeat(64),key='ews-reader://mailbox/'+hash;
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// Мутации: убрать QueryInterface или проверку повторной регистрации; снять другой
// объект, пропустить снятие или не сбросить ссылку при stopRefresh; разрешить старому
// колбэку брать новое намерение по ключу; не снять наблюдателя при очистке или не
// проверять его актуальность в колбэке; пропустить или удвоить повтор для disabled.
function setup(){
  const observers=[],added=[],removed=[],retries=[],syncs=[];
  const files=new Set(['cache/'+hash+'.json']);
  function queryObserver(o){
    if(typeof o?.QueryInterface!=='function')throw new TypeError('item.QueryInterface is not a function');
    return o.QueryInterface();
  }
  const c={type:'ews-client-reader',mItems:Object.create(null),
    getProperty(){return undefined;},startBatch(){},endBatch(){},observers:{notify(){}},
    addObserver(o){observers.push(queryObserver(o));added.push(o);},
    removeObserver(o){
      const index=observers.indexOf(queryObserver(o));
      assert.notEqual(index,-1,'снимается зарегистрированный объект');
      observers.splice(index,1);removed.push(o);
    }};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date, PathUtils:{join:(...parts)=>parts.join('/')}, IOUtils:{remove:async path=>{files.delete(path);}},
    Services:{io:{offline:false},wm:{getMostRecentWindow:()=>null}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[]}},cal:{manager:{getCalendars:()=>[]}}})}
  },{filename:'xpi/api.js'});
  const api=Object.create(Api.prototype);
  const newBinding=()=>({key,hash,email:'alice@example.invalid',auth:'system',account:'account1',
    c,ready:true,dead:false,backoff:0,rows:[],last:0});
  const b=newBinding();
  Object.assign(api,{closed:false,bindings:new Map([[key,b]]),cacheQueues:new Map(),cacheDir:'cache',
    async syncFor(k){syncs.push(this.bindings.get(k));},
    retryRefresh(k,binding){retries.push({key:k,binding});return Api.prototype.retryRefresh.call(this,k,binding);}});
  return {api,b,c,newBinding,observers,added,removed,retries,syncs,files};
}

test('Повторный observeRefresh не регистрирует второй объект',()=>{
  const {api,b,observers,added}=setup();
  api.observeRefresh(b);
  assert.equal(added.length,1);
  const observer=observers[0];
  assert.equal(observer,b.refreshObserver);
  api.observeRefresh(b);
  assert.equal(added.length,1);
  assert.equal(observers.length,1);
  assert.equal(observers[0],observer);
  assert.equal(b.refreshObserver,observer);
});

test('Повторный stopRefresh безопасен и снимает ровно тот же объект',()=>{
  const {api,b,observers,added,removed}=setup();
  api.observeRefresh(b);
  const observer=observers[0];
  api.stopRefresh(b);
  assert.equal(observers.length,0);
  assert.equal(b.refreshObserver,undefined);
  assert.equal(removed.length,1);
  assert.equal(removed[0],observer);
  assert.equal(removed[0],added[0]);
  api.stopRefresh(b);
  assert.equal(removed.length,1);
  assert.equal(observers.length,0);
});

test('Поздние события после stopRefresh не повторяют обновление новой привязки с тем же ключом',async()=>{
  const {api,b,c,newBinding,observers,retries,syncs}=setup();
  api.observeRefresh(b);
  const old=observers[0];
  // Этот колбэк уже поставил работу в микрозадачу к моменту замены.
  b.pendingRefresh=true;
  old.onPropertyChanged(c,'disabled');
  api.stopRefresh(b);
  const replacement=newBinding();
  assert.notEqual(replacement,b);
  assert.equal(replacement.key,b.key);
  replacement.pendingRefresh=true;
  api.bindings.set(key,replacement);
  api.observeRefresh(replacement);
  assert.equal(observers.length,1);
  assert.equal(observers[0],replacement.refreshObserver);
  assert.notEqual(observers[0],old);
  old.onEndBatch(c);
  old.onPropertyChanged(c,'disabled');
  await tick();
  assert.equal(retries.filter(call=>call.binding===replacement).length,0);
  assert.equal(syncs.length,0);
  assert.equal(replacement.pendingRefresh,true);
});

test('clearCache снимает наблюдателя: его поздние колбэки не планируют повтор',async()=>{
  const {api,b,c,observers,removed,retries,syncs,files}=setup();
  api.observeRefresh(b);
  const old=observers[0];
  await api.clearCache(key);
  assert.equal(files.has(api.cacheFile(b)),false);
  assert.equal(removed.length,1);
  assert.equal(removed[0],old);
  assert.equal(observers.includes(old),false);
  assert.equal(api.bindings.get(key),b);
  assert.equal(b.dead,false);
  // Новое намерение той же живой привязки не должно оживлять снятый объект.
  b.pendingRefresh=true;
  old.onEndBatch(c);
  old.onPropertyChanged(c,'disabled');
  await tick();
  assert.equal(retries.length,0);
  assert.equal(syncs.length,0);
  assert.equal(observers.length,1,'живая привязка сохраняет подписку');
  observers[0].onPropertyChanged(c,'disabled');
  await tick();
  assert.equal(retries.length,1);
  assert.equal(retries[0].binding,b);
  assert.equal(syncs.length,1);
});

test('Живой наблюдатель повторяет обновление ровно один раз после disabled',async()=>{
  const {api,b,c,observers,retries,syncs}=setup();
  api.observeRefresh(b);
  b.pendingRefresh=true;
  observers[0].onPropertyChanged(c,'disabled');
  await tick();
  assert.equal(retries.length,1);
  assert.equal(retries[0].key,key);
  assert.equal(retries[0].binding,b);
  assert.equal(syncs.length,1);
  assert.equal(syncs[0],b);
});
