'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const hash='c'.repeat(64),key='ews-reader://mailbox/'+hash;
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function setup(){
  const added=[],removed=[],syncs=[];
  const snapshotError=new Error('Не удалось удалить снимок');
  const removeError=new Error('Не удалось снять наблюдателя');
  const addError=new Error('Не удалось установить наблюдателя');
  const faults={};
  function wrapper(){
    const observers=[],properties=new Map();
    return {type:'ews-client-reader',uri:{spec:key},observers,
      getProperty:name=>properties.get(name),setProperty:(name,value)=>properties.set(name,value),
      addObserver(o){
        added.push([this,o]);
        const fault=faults.add;delete faults.add;
        if(fault==='before')throw addError;
        observers.push(o.QueryInterface());
        if(fault==='after')throw addError;
      },
      removeObserver(o){
        removed.push([this,o]);
        faults.onRemove?.();
        const fault=faults.remove;delete faults.remove;
        if(fault==='before')throw removeError;
        const index=observers.indexOf(o.QueryInterface());
        if(index!==-1)observers.splice(index,1);
        if(fault==='after')throw removeError;
      }};
  }
  const co=wrapper(),c={mItems:Object.create(null),startBatch(){},endBatch(){},observers:{notify(){}}};
  const b={key,hash,c,co,auth:'system',account:'account1',identity:'id1',ready:true,rows:[]};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async remove(){if(faults.snapshot)throw snapshotError;}},
    Services:{wm:{getMostRecentWindow:()=>({})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[{key:b.account}]}},cal:{manager:{getCalendars:()=>[b.co]}}})}
  },{filename:'xpi/api.js'});
  const api=Object.assign(Object.create(Api.prototype),{
    bindings:new Map([[key,b]]),cacheDir:'cache',cacheQueues:new Map(),
    getConfig:()=>({}),target:()=>({key,hash,auth:b.auth,account:b.account,identity:b.identity}),
    async syncFor(k){syncs.push(k);}
  });
  api.observeRefresh(b);
  assert.equal(co.observers.length,1);
  return {api,b,co,wrapper,added,removed,syncs,faults,snapshotError,removeError,addError};
}

// Снятие до/после побочного эффекта неотличимо по исключению: нельзя ни
// считать подписку живой, ни добавлять новую, не завершив снятие старой.
for(const [fault,label] of [['before','до снятия'],['after','после снятия']]){
  test(`Ошибка ${label} не подменяет ошибку снимка; observeRefresh восстанавливает подписку`,async()=>{
    const {api,b,co,added,removed,syncs,faults,snapshotError}=setup();
    const [old]=co.observers;
    faults.remove=fault;faults.snapshot=true;
    let duringRemoval;
    faults.onRemove=()=>{duringRemoval=b.refreshObserver;};
    await assert.rejects(api.clearCache(key),err=>err===snapshotError);
    assert.equal(duringRemoval,undefined,'активная ссылка сброшена до вызова календаря');
    assert.deepEqual(removed,[[co,old]]);
    assert.equal(b.refreshObserver,undefined);
    assert.equal(co.observers.length,fault==='before'?1:0);
    assert.equal(added.length,1);

    b.pendingRefresh=true;
    old.onPropertyChanged(co,'disabled');
    await tick();
    assert.deepEqual(syncs,[]);

    api.observeRefresh(b);
    api.observeRefresh(b);
    assert.deepEqual(removed,[[co,old],[co,old]]);
    assert.equal(added.length,2);
    assert.equal(co.observers.length,1);
    assert.notEqual(co.observers[0],old);
    co.observers[0].onPropertyChanged(co,'disabled');
    await tick();
    assert.deepEqual(syncs,[key]);
  });
}

for(const [fault,label] of [['before','до добавления'],['after','после добавления']]){
  test(`Ошибка ${label} при повторной регистрации: reconcile восстанавливает ровно одну подписку`,async()=>{
    const {api,b,co,added,removed,faults,addError}=setup();
    const [old]=co.observers;
    faults.add=fault;
    await assert.rejects(api.clearCache(key),err=>err===addError);
    assert.equal(b.refreshObserver,undefined);
    assert.deepEqual(removed,[[co,old]]);
    assert.equal(co.observers.includes(old),false);

    api.reconcile();
    api.reconcile();
    assert.equal(added.length,3);
    assert.deepEqual(co.observers,[added[2][1]]);
  });
}

test('Очистка повторяет регистрацию после отказа и снимает наблюдателя с исходной обёртки',async()=>{
  const {api,b,co,wrapper,added,removed,faults,addError}=setup();
  const [old]=co.observers;
  const replacement=b.co=wrapper();
  faults.add='before';
  await assert.rejects(api.clearCache(key),err=>err===addError);
  assert.deepEqual(removed,[[co,old]]);
  assert.deepEqual(co.observers,[]);
  assert.deepEqual(replacement.observers,[]);

  await api.clearCache(key);
  assert.deepEqual(co.observers,[]);
  assert.equal(added.length,3);
  assert.equal(added[2][0],replacement);
  assert.deepEqual(replacement.observers,[added[2][1]]);
});
