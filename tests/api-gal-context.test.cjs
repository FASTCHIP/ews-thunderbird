'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const items=[{name:'Alice',email:'alice@example.invalid'},{name:'Bob',email:'bob@example.invalid'}];
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
function setup(){
  const b={key:'binding',hash:'a'.repeat(64),dead:false,c:{}},id='ews-gal-'+b.hash,q='ali';
  const row={dataset:{uid:id}},term={value:q},tree={selectedIndex:0,getRowAtIndex:()=>row};
  const browser={currentURI:{spec:'about:addressbook'},contentDocument:{getElementById:name=>({books:tree,searchInput:term})[name]}};
  const w={document:{getElementById:name=>name==='tabmail'?{currentTabInfo:{browser}}:null}};
  const {ewsReader:Api}=runInNewContext(readFileSync('xpi/api.js','utf8')+'\n;this',{
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{wm:{getMostRecentWindow:()=>w}}
  });
  const api=Object.create(Api.prototype),started=deferred(),pending=deferred(),calls=[];
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),secrets:new Map(),ensure:async()=>{},
    meetCall:(...args)=>{calls.push(args);started.resolve();return pending.promise;}});
  const reader=api.getAPI({}).ewsReader,search=()=>reader.nativeDirectorySearch(b.key,id,q);
  return {api,b,row,term,reader,search,started,pending,calls,key:b.key,q};
}
function assertEmpty(result){
  assert.deepEqual(Array.from(result.items),[]);
  assert.equal(result.complete,false);
}

for(const [when,invalidate] of [
  ['отключении привязки',({api,b})=>api.detach(b.key,b.c)],
  ['замене привязки',({api,b})=>api.bindings.set(b.key,{...b})],
  ['пометке привязки как отключённой',({b})=>{b.dead=true;}],
  ['закрытии API',({api})=>{api.closed=true;}],
  ['выборе другой книги',({row})=>{row.dataset.uid='other-book';}],
  ['изменении поискового запроса',({term})=>{term.value='bob';}]
]){
  test('GAL: нет карточек при '+when+' во время запроса',{timeout:2000},async()=>{
    const s=setup(),running=s.search();
    await s.started.promise;
    invalidate(s);
    s.pending.resolve({items,complete:true});
    assertEmpty(await running);
    assert.deepEqual(s.calls,[['directory',s.key,s.q]]);
  });
}

test('GAL: неверная выбранная книга не запускает запрос',{timeout:2000},async()=>{
  const s=setup();
  s.row.dataset.uid='other-book';
  assertEmpty(await s.search());
  assert.deepEqual(s.calls,[]);
});

for(const [label,result,complete] of [
  ['пропущены записи без SMTP',{items,complete:true,omitted:true},false],
  ['нет признака пропуска',{items,complete:true},true],
  ['сервер вернул неполный список',{items,complete:false,omitted:false},false]
]){
  test('GAL: сохраняет все карточки, '+label,{timeout:2000},async()=>{
    const s=setup(),running=s.search();
    await s.started.promise;
    s.pending.resolve(result);
    const actual=await running;
    assert.deepEqual(Array.from(actual.items),items);
    assert.equal(actual.complete,complete);
  });
}

test('планировщик: признак пропуска не меняет полноту результата',{timeout:2000},async()=>{
  const s=setup(),running=s.reader.directorySearch(s.key,s.q),result={items,complete:true,omitted:true};
  await s.started.promise;
  s.pending.resolve(result);
  assert.deepEqual(await running,result);
});
