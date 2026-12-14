'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const coreSource=readFileSync('xpi/core.js','utf8');
const items=[{name:'Alice',email:'alice@example.invalid'}];

function setup(version='140.15.0',{cold=false}={}){
  const b={key:'binding',hash:'a'.repeat(64),url:'https://ews.example.invalid/',dead:false,controllers:new Set()};
  const id='ews-gal-'+b.hash,q='ali',row={dataset:{uid:id}};
  const tree={selectedIndex:0,getRowAtIndex:()=>row},term={value:q};
  const browser={currentURI:{spec:'about:addressbook'},contentDocument:{getElementById:name=>({books:tree,searchInput:term})[name]}};
  const controller=[],soap=[],journal=[],log=[];
  let ensures=0,credentials=0;
  const w={document:{getElementById:name=>name==='tabmail'?{currentTabInfo:{browser}}:null},AbortController,TextDecoder,
    fetch:async(_url,{headers,body})=>{
      soap.push([headers.SOAPAction,body]);
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>({done:true})})}};
    }};
  const {ewsReader:Api,Ews:E}=runInNewContext(coreSource+'\n'+apiSource+'\n;this',{
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      console:{logStringMessage:msg=>log.push(msg)}},
    OrganizerController:class{},OccurrenceController:class{}
  });
  const api=Object.assign(Object.create(Api.prototype),{
    ...(cold?{}:{E}),closed:false,bindings:new Map([[b.key,b]]),
    ensure:async()=>{ensures++;api.E??=E;},
    saved:async()=>{credentials++;return null;},
    readJournal:async()=>({}),saveJournal:async(...args)=>{journal.push(args);}
  });
  const before=Object.getOwnPropertyDescriptors(b);
  api.meet={
    // Контракт контроллера задан отдельно; meetCall и транспорт API настоящие.
    async directory(...args){
      controller.push(args);
      const [key,query,source='directory']=args;
      const auth=await api.saved(api.bindings.get(key));
      const scope=source==='contacts'?'Contacts':'ActiveDirectory';
      await api.call(b,auth,'ResolveNames',`<m:ResolveNames SearchScope="${scope}">${query}</m:ResolveNames>`);
      return {items,complete:true,scope:source};
    }
  };
  const reader=api.getAPI({}).ewsReader;
  return {api,b,id,q,row,reader,controller,soap,journal,log,before,
    effects:()=>({ensures,credentials}),fault:code=>error=>error instanceof E.Fault&&error.code===code,
    request:scope=>[`"${E.m}/ResolveNames"`,`<m:ResolveNames SearchScope="${scope}">${q}</m:ResolveNames>`]};
}

function assertUnchanged(s){
  assert.deepEqual(s.journal,[]);
  assert.deepEqual(s.log,[]);
  assert.equal(s.api.bindings.get(s.b.key),s.b);
  assert.deepEqual(Object.getOwnPropertyDescriptors(s.b),s.before);
  assert.equal(s.b.controllers.size,0);
}

test('API: оба явных источника передаются третьим аргументом, один ResolveNames на поиск',async()=>{
  const s=setup();
  for(const [source,scope] of [['contacts','Contacts'],['directory','ActiveDirectory']]){
    const n=s.soap.length;
    assert.equal((await s.reader.directorySearch(s.b.key,s.q,source)).scope,source);
    assert.deepEqual(s.soap.slice(n),[s.request(scope)]);
  }
  assert.deepEqual(s.controller,[['binding','ali','contacts'],['binding','ali','directory']]);
  assertUnchanged(s);
});

test('API: недопустимый источник — Fault/DirectoryScope до ensure, credentials и SOAP',async()=>{
  const s=setup('140.15.0',{cold:true});
  for(const source of [null,1,'','Contacts',' contacts','ActiveDirectory']){
    await assert.rejects(async()=>s.reader.directorySearch(s.b.key,s.q,source),s.fault('DirectoryScope'),JSON.stringify(source));
  }
  assert.deepEqual(s.effects(),{ensures:0,credentials:0});
  assert.deepEqual(s.controller,[]);
  assert.deepEqual(s.soap,[]);
  assertUnchanged(s);
});

test('API: без source остаётся GAL; nativeDirectorySearch передаёт только key и query',async()=>{
  const s=setup();
  assert.equal((await s.reader.directorySearch(s.b.key,s.q)).scope,'directory');
  assert.deepEqual(await s.reader.nativeDirectorySearch(s.b.key,s.id,s.q),{items,complete:true,scope:'directory'});
  assert.deepEqual(s.controller,[[s.b.key,s.q,undefined],[s.b.key,s.q]]);
  assert.deepEqual(s.soap,[s.request('ActiveDirectory'),s.request('ActiveDirectory')]);

  s.row.dataset.uid='other-book';
  const empty=await s.reader.nativeDirectorySearch(s.b.key,s.id,s.q);
  assert.deepEqual(Array.from(empty.items),[]);
  assert.equal(empty.complete,false);
  assert.equal(s.controller.length,2);
  assert.equal(s.soap.length,2);

  s.row.dataset.uid=s.id;
  const directory=s.api.meet.directory;
  s.api.meet.directory=async(...args)=>{
    const result=await directory(...args);
    s.row.dataset.uid='other-book';
    return result;
  };
  const stale=await s.reader.nativeDirectorySearch(s.b.key,s.id,s.q);
  assert.deepEqual(Array.from(stale.items),[]);
  assert.equal(stale.complete,false);
  assert.deepEqual(s.controller.slice(2),[[s.b.key,s.q]]);
  assert.deepEqual(s.soap.slice(2),[s.request('ActiveDirectory')]);
  assertUnchanged(s);
});

test('API TB163: ResolveNames разрешён, запись и SyncFolderItems по-прежнему запрещены',async()=>{
  const s=setup('163.0');
  assert.equal((await s.reader.directorySearch(s.b.key,s.q,'contacts')).scope,'contacts');
  for(const op of ['CreateItem','UpdateItem','DeleteItem','SyncFolderItems']){
    await assert.rejects(s.api.call(s.b,null,op,''),s.fault('Unavailable'));
  }
  assert.deepEqual(s.soap,[s.request('Contacts')]);
  assertUnchanged(s);
});

test('Схема API: source — третий необязательный строковый параметр',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  const {async,parameters}=schema.find(entry=>entry.namespace==='ewsReader').functions.find(fn=>fn.name==='directorySearch');
  assert.equal(async,true);
  assert.deepEqual(parameters,[{name:'key',type:'string'},{name:'query',type:'string'},{name:'source',type:'string',optional:true}]);
});
