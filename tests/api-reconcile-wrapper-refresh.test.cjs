'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const key='ews-reader://mailbox/'+'f'.repeat(64);

function setup(){
  const calls=[];
  function wrapper(){
    const props=new Map(),observers=new Set();
    return {type:'ews-client-reader',uri:{spec:key},wrappedJSObject:{},observers,
      getProperty:n=>props.get(n)??null,setProperty:(n,v)=>props.set(n,v),
      addObserver(o){calls.push(['add',this,o]);observers.add(o.QueryInterface());},
      removeObserver(o){calls.push(['remove',this,o]);observers.delete(o.QueryInterface());}};
  }
  const initial=wrapper(),next=wrapper();
  const manager={current:initial,getCalendars(){return [this.current];}};
  const account={key:'account1'};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Services:{wm:{getMostRecentWindow:()=>({})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[account]}},cal:{manager}})}
  },{filename:'xpi/api.js'});
  const b={key,auth:'system',co:initial,c:initial.wrappedJSObject,ready:true};
  const api=Object.assign(new Api(),{bindings:new Map([[key,b]]),getConfig:()=>({}),
    target:a=>({key,account:a.key,identity:'identity1',auth:'system'})});
  api.reconcile();
  const old=b.refreshObserver;
  assert.ok(old);
  assert.deepEqual(calls,[['add',initial,old]]);
  return {api,b,initial,next,manager,calls,old};
}

test('reconcile переносит подписку на новую пару того же ключа',()=>{
  const {api,b,initial,next,manager,calls,old}=setup();
  manager.current=next;
  api.reconcile();
  assert.equal(api.bindings.get(key),b,'привязка сохраняется при той же авторизации');
  assert.equal(calls.filter(([op])=>op==='remove').length,1,'ровно одно снятие старой пары');
  assert.equal(calls.filter(([op])=>op==='add').length,2,'ровно одна новая регистрация');
  const current=b.refreshObserver;
  assert.ok(current);
  assert.notEqual(current,old);
  assert.deepEqual(calls.slice(1),[['remove',initial,old],['add',next,current]]);
  assert.equal(b.co,next,'reconcile обновляет b.co');
  assert.equal(b.c,next.wrappedJSObject,'reconcile обновляет b.c');
  assert.equal(initial.observers.size,0);
  assert.deepEqual([...next.observers],[current]);
  api.reconcile();
  assert.equal(calls.length,3,'перенесённая подписка не регистрируется снова');
});

test('reconcile с той же обёрткой не регистрирует наблюдателя повторно',()=>{
  const {api,b,initial,calls,old}=setup();
  api.reconcile();
  assert.equal(calls.filter(([op])=>op==='add').length,1,'та же обёртка не даёт повторной регистрации');
  assert.deepEqual(calls,[['add',initial,old]]);
  assert.equal(b.refreshObserver,old);
});
