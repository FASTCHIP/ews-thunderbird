'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const key='ews-reader://mailbox/'+'d'.repeat(64);
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function setup({ready=true}={}){
  const added=[],removed=[],timers=[];
  function calendar(){
    return {type:'ews-client-reader',uri:{spec:key},mItems:new Map(),observers:new Set(),failRemoval:false,
      getProperty:()=>null,
      addObserver(o){added.push(o);this.observers.add(o.QueryInterface());},
      removeObserver(o){
        removed.push({target:this,observer:o});
        if(this.failRemoval)throw Error('Отказ снятия');
        this.observers.delete(o.QueryInterface());
      }};
  }
  const co=calendar();
  const manager={calendars:[co],getCalendars(){return this.calendars;}};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Services:{wm:{getMostRecentWindow:()=>({})}},
    IOUtils:{remove:async()=>{}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[]}},cal:{manager},
      setTimeout(fn){timers.push(fn);return fn;},clearTimeout(){}})}
  },{filename:'xpi/api.js'});
  const b={key,co,c:co,ready,dead:false};
  const api=Object.assign(new Api(),{bindings:new Map([[key,b]]),secrets:new Map(),getConfig:()=>({})});
  api.observeRefresh(b);
  const old=b.refreshObserver;
  assert.ok(old);
  function detachWithFailure(){
    co.failRemoval=true;
    api.detach(key,co); // detach вызывает stopRefresh и убирает привязку из bindings.
    manager.calendars=[];
  }
  function assertRemovals(count){
    assert.equal(removed.length,count,'ровно одна попытка на каждый вызов очистки');
    for(const {target,observer} of removed){
      assert.equal(target,co,'снимается пара с исходного календаря');
      assert.equal(observer,old,'снимается исходный наблюдатель');
    }
  }
  return {api,b,co,old,added,timers,calendar,detachWithFailure,assertRemovals};
}

test('Первый отказ stopRefresh сохраняет пару без возврата привязки в bindings',async()=>{
  const {api,b,co,old,added,timers,detachWithFailure,assertRemovals}=setup();
  detachWithFailure();
  await tick();
  assertRemovals(1);
  assert.equal(timers.length,0,'отказ не планирует таймер снятия');
  assert.equal(api.stoppedRefresh?.size,1);
  assert.equal(api.stoppedRefresh.get(key),b);
  assert.equal(b.sub.state,'uncertain');
  assert.equal(b.sub.target,co);
  assert.equal(b.sub.observer,old);
  assert.equal(b.refreshObserver,undefined);
  assert.equal(api.bindings.has(key),false);
  assert.equal(b.dead,true);
  assert.deepEqual([...co.observers],[old]);
  assert.deepEqual(added,[old]);
});

test('Повторный отказ ждёт следующего reconcile; подтверждение удаляет запись',async()=>{
  const {api,b,co,old,added,timers,detachWithFailure,assertRemovals}=setup({ready:false});
  detachWithFailure();
  assertRemovals(1);
  api.reconcile();
  await tick();
  assertRemovals(2);
  assert.equal(timers.length,0,'повторный отказ не планирует таймер снятия');
  assert.equal(api.stoppedRefresh?.size,1,'повторный отказ не дублирует запись');
  assert.equal(api.stoppedRefresh.get(key),b);
  assert.equal(b.sub.state,'uncertain');
  assert.deepEqual([...co.observers],[old]);
  assert.equal(api.bindings.has(key),false);

  co.failRemoval=false;
  await tick();
  assertRemovals(2); // Возможность снять наблюдателя сама по себе не запускает повтор.
  api.reconcile();
  await tick();
  assertRemovals(3);
  assert.equal(b.sub,undefined);
  assert.equal(b.refreshObserver,undefined);
  assert.equal(co.observers.size,0);
  assert.deepEqual(added,[old],'мёртвый наблюдатель не регистрируется повторно');
  assert.equal(api.bindings.has(key),false);
  assert.equal(b.ready,false);
  assert.equal(b.dead,true);
  api.reconcile();
  assertRemovals(3);
  assert.equal(api.stoppedRefresh?.size,0,'reconcile удаляет подтверждённую запись');
});

for(const fails of [true,false]){
  test(`onShutdown ${fails?'сохраняет только исходную запись при отказе':'удаляет подтверждённую запись'}`,()=>{
    const {api,b,co,old,added,timers,detachWithFailure,assertRemovals}=setup();
    detachWithFailure();
    co.failRemoval=fails;
    api.onShutdown(false);
    assertRemovals(2);
    assert.equal(api.closed,true);
    assert.equal(api.bindings.size,0);
    assert.equal(timers.length,0);
    assert.deepEqual(added,[old]);
    assert.equal(co.observers.size,fails?1:0);
    assert.equal(co.observers.has(old),fails);
    if(fails){
      assert.equal(b.sub.state,'uncertain');
      assert.equal(api.stoppedRefresh?.size,1);
      assert.equal(api.stoppedRefresh.get(key),b);
    }else{
      assert.equal(b.sub,undefined);
      assert.equal(api.stoppedRefresh?.size,0,'onShutdown удаляет подтверждённую запись');
    }
  });
}

test('Снятие сохранённой пары не трогает живую подписку с тем же ключом',()=>{
  const {api,b,co,old,added,calendar,assertRemovals}=setup();
  // Новая привязка уже наблюдает другой календарь, когда останавливается старая.
  const next=calendar(),live={key,co:next,c:next,ready:true,dead:false};
  api.bindings.set(key,live);
  api.observeRefresh(live);
  const current=live.refreshObserver;
  assert.ok(current);
  assert.notEqual(current,old);
  co.failRemoval=true;
  api.stopRefresh(b);
  assertRemovals(1);
  const stopped=api.stoppedRefresh?.get(key);
  assert.equal(stopped,b);
  co.failRemoval=false;
  api.removeRefreshObserver(stopped);
  assertRemovals(2);
  assert.equal(co.observers.size,0);
  assert.equal(b.sub,undefined);
  assert.equal(api.bindings.get(key),live);
  assert.equal(live.refreshObserver,current);
  assert.equal(live.sub.state,'registered');
  assert.equal(live.ready,true);
  assert.equal(live.dead,false);
  assert.deepEqual([...next.observers],[current]);
  assert.deepEqual(added,[old,current]);
  assert.equal(api.stoppedRefresh?.size,0,'снятие старой пары удаляет только её запись');
});
