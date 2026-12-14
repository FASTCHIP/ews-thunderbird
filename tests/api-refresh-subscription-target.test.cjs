'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const hash='d'.repeat(64),key='ews-reader://mailbox/'+hash;
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function setup(){
  const removals=[],syncs=[],targets=[],faults={remove:[]};
  const removeError=new Error('Отказ снятия'),addError=new Error('Отказ регистрации');
  const snapshotError=new Error('Отказ удаления снимка');
  const calendar={mItems:Object.create(null),startBatch(){},endBatch(){},observers:{notify(){}}};
  function wrapper(){
    const observers=[];
    const target={wrappedJSObject:calendar,observers,
      addObserver(o){
        const fault=faults.add;delete faults.add;
        if(fault==='before')throw addError;
        observers.push(o.QueryInterface());
        if(fault==='after')throw addError;
      },
      removeObserver(o){
        removals.push({target:this,observer:o});
        const fault=faults.remove.shift();
        if(fault==='before')throw removeError;
        const i=observers.indexOf(o.QueryInterface());
        if(i!==-1)observers.splice(i,1);
        if(fault==='after')throw removeError;
      }};
    targets.push(target);
    return target;
  }
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async remove(){if(faults.snapshot)throw snapshotError;}}
  },{filename:'xpi/api.js'});
  const original=wrapper(),replacement=wrapper();
  const binding=co=>({key,hash,co,c:calendar,ready:true});
  const b=binding(original);
  const api=Object.assign(Object.create(Api.prototype),{
    bindings:new Map([[key,b]]),secrets:new Map(),cacheDir:'cache',cacheQueues:new Map(),
    async syncFor(k){syncs.push(k);}
  });
  api.observeRefresh(b);
  assert.equal(original.observers.length,1);
  const old=original.observers[0];
  const active=()=>targets.flatMap(target=>target.observers);
  async function checkWorking(live,target){
    const observer=live.refreshObserver;
    assert.ok(observer,'предыдущий вызов уже восстановил подписку');
    api.observeRefresh(live);
    assert.equal(active().length,1,'ровно одна физическая регистрация');
    assert.equal(target.observers[0],observer);
    assert.equal(live.refreshObserver,observer);
    assert.notEqual(observer,old,'подписка восстановлена новым наблюдателем');
    live.pendingRefresh=true;
    old.onPropertyChanged(original,'disabled');
    await tick();
    assert.deepEqual(syncs,[],'поздний колбэк старого наблюдателя игнорируется');
    target.observers[0].onPropertyChanged(target,'disabled');
    await tick();
    assert.deepEqual(syncs,[key],'новый наблюдатель запускает обновление');
  }
  return {api,b,original,replacement,binding,old,active,checkWorking,faults,removals,removeError,snapshotError};
}

test('observeRefresh переносит подписку при замене обёртки на месте',async()=>{
  const {api,b,original,replacement,old,removals,checkWorking}=setup();
  b.co=replacement;
  api.observeRefresh(b);
  assert.deepEqual(removals,[{target:original,observer:old}],'снимается сохранённая пара');
  assert.deepEqual(original.observers,[]);
  await checkWorking(b,replacement);
});

for(const [fault,label] of [['before','до снятия'],['after','после снятия']]){
  test(`stopRefresh: отказ ${label}, новая привязка восстанавливает подписку`,async()=>{
    const {api,b,original,replacement,binding,old,active,checkWorking,faults,removals,removeError}=setup();
    b.co=replacement;
    faults.remove.push(fault,'before');
    assert.doesNotThrow(()=>api.detach(key,replacement),'отказ снятия не прерывает остановку');
    assert.equal(b.dead,true);
    assert.equal(api.bindings.has(key),false);
    assert.equal(b.sub.state,'uncertain');
    assert.equal(b.refreshObserver,undefined);
    assert.equal(active().length,fault==='before'?1:0);

    const live=binding(replacement);
    api.bindings.set(key,live);
    assert.throws(()=>api.observeRefresh(live),err=>err===removeError,'повторное снятие должно быть подтверждено');
    assert.equal(replacement.observers.length,0,'не добавляем до подтверждения снятия');
    await api.clearCache(key);
    assert.deepEqual(removals,Array.from({length:3},()=>({target:original,observer:old})));
    await checkWorking(live,replacement);
  });
}

test('clearCache сохраняет ошибку снимка при отказе повторной регистрации',async()=>{
  const {api,b,original,replacement,old,active,checkWorking,faults,removals,snapshotError}=setup();
  b.co=replacement;
  faults.snapshot=true;
  faults.add='after';
  await assert.rejects(api.clearCache(key),err=>err===snapshotError);
  assert.deepEqual(removals,[{target:original,observer:old}]);
  assert.equal(b.sub.state,'uncertain');
  const [uncertain]=replacement.observers;
  assert.ok(uncertain,'регистрация успела произойти до отказа');
  assert.deepEqual(active(),[uncertain]);
  delete faults.snapshot;
  await api.clearCache(key);
  assert.deepEqual(removals,[{target:original,observer:old},{target:replacement,observer:uncertain}]);
  assert.equal(active().includes(uncertain),false);
  await checkWorking(b,replacement);
});
