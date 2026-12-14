'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');

// calProviderUtils.addObserver кладёт наблюдателя в ListenerSet, а тот вызывает
// item.QueryInterface(calIObserver). Календарь этого провайдера — обычный JS-объект,
// поэтому XPConnect не оборачивает аргумент: без своего QueryInterface регистрация падает.
function calendarLike(store){
  return {type:'ews-client-reader',mItems:Object.create(null),
    getProperty(){return undefined;},setProperty(){},
    addObserver(o){
      if(typeof o?.QueryInterface!=='function')throw new TypeError('item.QueryInterface is not a function');
      store.push(o.QueryInterface());
    },
    removeObserver(o){
      if(typeof o?.QueryInterface!=='function')throw new TypeError('item.QueryInterface is not a function');
      const index=store.indexOf(o.QueryInterface());
      assert.notEqual(index,-1,'снимается зарегистрированный объект');
      store.splice(index,1);
    },
    observers:{notify(){}}};
}
function setup({withWrapper=false}={}){
  const plain=[],wrapper=[];
  const wrappedJSObject=calendarLike(plain);
  const xpcom=withWrapper?calendarLike(wrapper):undefined;
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date, PathUtils:{join:(...p)=>p.join('/')}, IOUtils:{remove:async()=>{},write:async()=>{}},
    Services:{io:{offline:false},wm:{getMostRecentWindow:()=>null}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[]}},cal:{manager:{getCalendars:()=>[]},dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  const api=Object.create(Api.prototype),key='ews-reader://mailbox/'+'b'.repeat(64);
  const b={key,hash:'b'.repeat(64),email:'alice@example.invalid',auth:'system',account:'account1',
    c:wrappedJSObject,ready:true,dead:false,backoff:0,rows:[],last:0};
  if(xpcom)b.co=xpcom;
  Object.assign(api,{closed:false,bindings:new Map([[key,b]]),secrets:new Map(),cacheQueues:new Map(),
    cacheDir:'cache',syncFor:()=>Promise.resolve(),retryRefresh(){this.retried=(this.retried||0)+1;}});
  return {api,b,key,xpcom,plain,wrapper};
}

test('Наблюдатель проходит проверку QueryInterface у календаря и регистрируется один раз',()=>{
  const s=setup();
  s.api.observeRefresh(s.b);
  assert.equal(s.plain.length,1,'регистрация не должна падать на ListenerSet');
  assert.equal(s.plain[0],s.b.refreshObserver);
  for(const name of ['onPropertyChanged','onPropertyDeleting','onStartBatch','onEndBatch','onLoad',
    'onAddItem','onModifyItem','onDeleteItem','onError'])assert.equal(typeof s.plain[0][name],'function',name);
});

test('Снятие наблюдателя возвращает тот же объект и не оставляет подписки',()=>{
  const s=setup();
  s.api.observeRefresh(s.b);
  s.api.stopRefresh(s.b);
  assert.equal(s.plain.length,0);
  assert.equal(s.b.refreshObserver,undefined);
});

test('При наличии XPCOM-обёртки регистрация идёт на неё',()=>{
  const s=setup({withWrapper:true});
  s.api.observeRefresh(s.b);
  assert.equal(s.plain.length,0);
  assert.equal(s.wrapper.length,1);
  s.api.stopRefresh(s.b);
  assert.equal(s.wrapper.length,0);
});

test('Смена свойства disabled доходит до отложенного повтора',async()=>{
  const s=setup();
  s.api.observeRefresh(s.b);
  s.b.pendingRefresh=true;
  s.plain[0].onPropertyChanged(s.b.c,'disabled');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(s.api.retried,1);
});