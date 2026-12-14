'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const key='ews-reader://mailbox/'+'e'.repeat(64);

function setup(){
  const added=[],removed=[],observers=new Set();
  const faults={remove:true};
  const co={type:'ews-client-reader',uri:{spec:key},mItems:new Map(),
    getProperty:()=>null,
    addObserver(o){added.push(o);observers.add(o.QueryInterface());},
    removeObserver(o){
      removed.push(o);
      if(faults.remove)throw Error('Отказ снятия');
      observers.delete(o.QueryInterface());
    }};
  const manager={calendars:[co],getCalendars(){return this.calendars;}};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Services:{wm:{getMostRecentWindow:()=>({})}},
    ChromeUtils:{importESModule:()=>({clearTimeout,ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[]}},cal:{manager}})}
  },{filename:'xpi/api.js'});
  const b={key,co,c:co,ready:true};
  const api=Object.assign(new Api(),{bindings:new Map([[key,b]]),secrets:new Map(),getConfig:()=>({})});
  api.observeRefresh(b);
  const old=b.refreshObserver;
  return {api,b,co,old,added,removed,observers,faults,manager};
}

test('detach сохраняет неподтверждённое снятие, даже если ключ исчезает из менеджера',()=>{
  const {api,b,old,removed,observers,manager}=setup();
  api.reconcile(); // Менеджер ещё видит календарь, но учётной записи уже нет.
  manager.calendars=[];
  assert.equal(api.bindings.has(key),false,'detach удаляет ключ из bindings');
  assert.equal(api.stoppedRefresh?.get(key),b,'detach сохраняет запись после отказа');
  assert.equal(b.sub.state,'uncertain');
  assert.equal(observers.has(old),true);
  api.reconcile();
  assert.equal(removed.length,2,'reconcile повторяет снятие без возврата ключа');
  assert.equal(removed[1],old,'повторно снимается исходная пара');
  assert.equal(api.stoppedRefresh?.get(key),b,'повторный отказ не теряет запись');
  assert.equal(api.bindings.has(key),false);
});

test('reconcile удаляет подтверждённую запись, не оживляя привязку',()=>{
  const {api,b,co,old,added,removed,observers,faults,manager}=setup();
  api.detach(key,co);
  manager.calendars=[];
  faults.remove=false;
  api.reconcile();
  assert.equal(removed.length,2,'reconcile повторяет снятие');
  assert.equal(removed[1],old);
  assert.equal(api.stoppedRefresh?.has(key),false,'подтверждение удаляет запись');
  assert.equal(added.length,1,'мёртвая привязка не регистрируется повторно');
  assert.equal(api.bindings.has(key),false,'очистка не возвращает ключ в bindings');
  assert.equal(b.dead,true);
  assert.equal(observers.size,0);
  api.reconcile();
  assert.equal(removed.length,2,'подтверждённое снятие не повторяется');
});

for(const fails of [false,true]){
  test(`onShutdown ${fails?'сохраняет запись при повторном отказе':'очищает карту после подтверждения'}`,()=>{
    const {api,b,co,old,added,removed,observers,faults,manager}=setup();
    api.detach(key,co);
    manager.calendars=[];
    faults.remove=fails;
    api.onShutdown(false);
    assert.equal(removed.length,2,'onShutdown повторяет снятие отвязанной пары');
    assert.equal(removed[1],old);
    if(fails)assert.equal(api.stoppedRefresh?.get(key),b,'отказ при выгрузке не теряет запись');
    else assert.equal(api.stoppedRefresh?.size,0,'onShutdown очищает карту');
    assert.equal(observers.has(old),fails);
    assert.equal(added.length,1);
    assert.equal(api.bindings.has(key),false);
  });
}
