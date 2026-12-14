'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const read=name=>readFileSync('xpi/'+name,'utf8');
const source=read('api.js').replace('/* @ews:static-helpers */',()=>[read('core.js'),read('meeting-wire.js')].join('\n'));
const DAY=86400000,NOW=Date.parse('2026-12-12T12:00:00Z'),edge=Math.floor(NOW/DAY)*DAY;
const start=edge-30*DAY,end=edge+366*DAY,folder='calendar',hash='a'.repeat(64),key='binding';
const cursor={folder,start,end,syncState:'saved=='};
const saved={schema:2,owner:hash,at:NOW-3600000,
  rows:[{id:'saved',title:'Из локальной копии',a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'}],
  coverage:{from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1}};
const plain=v=>JSON.parse(JSON.stringify(v));

function setup(snapshot,{actualFolder=folder,syncError=false}={}){
  const file='cache/'+hash+'.json',files=new Map([[file,JSON.stringify(snapshot)]]),calls=[];
  const io={
    async stat(path){assert.equal(path,file);if(!files.has(path))throw Error('NotFound');return {size:Buffer.byteLength(files.get(path))};},
    async readJSON(path){assert.equal(path,file);return JSON.parse(files.get(path));},
    async write(path,bytes,options){assert.equal(path,file);assert.deepEqual(plain(options),{tmpPath:file+'.tmp',permissions:0o600});files.set(path,Buffer.from(bytes).toString('utf8'));},
    async remove(path){assert.equal(path,file);files.delete(path);}
  };
  const win={TextEncoder,DOMParser:class{parseFromString(op){return docs[op];}}};
  const {Api,Ews,cacheSync}=runInNewContext(source+'\n;({Api:this.ewsReader,...makeEwsRuntime(URL)})',{
    URL,OrganizerController:class{},OccurrenceController:class{},Date:class extends Date{static now(){return NOW;}},
    IOUtils:io,PathUtils:{join:(...parts)=>parts.join('/')},Services:{io:{offline:false},wm:{getMostRecentWindow:()=>win},
      appinfo:{version:'140.15.0'},vc:{compare:()=>-1}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout,
      CalEvent:class{setProperty(){}makeImmutable(){}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  // Готовые DOM-ответы вместо XML-парсера Thunderbird; выбор ветки и запросы — реальные из core.js.
  const el=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,
    getAttribute:name=>attrs[name]??null,getElementsByTagNameNS:()=>[]});
  const m=(name,children,text)=>el(Ews.m,name,children,{},text);
  const t=(name,children,attrs)=>el(Ews.t,name,children,attrs);
  function response(op,children,code='NoError'){
    const message=el(Ews.m,op+'ResponseMessage',[m('ResponseCode',[],code),...children],{ResponseClass:code==='NoError'?'Success':'Error'});
    const body=el(Ews.soap,'Body',[m(op+'Response',[m('ResponseMessages',[message])])]);
    return {documentElement:el(Ews.soap,'Envelope',[body])};
  }
  const docs={
    GetFolder:response('GetFolder',[m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:actualFolder})])])]),
    SyncFolderItems:syncError?response('SyncFolderItems',[],'ErrorInvalidSyncStateData'):
      response('SyncFolderItems',[m('SyncState',[],'next=='),m('IncludesLastItemInRange',[],'true')]),
    probe:response('SyncFolderItems',[m('SyncState',[],'partial=='),m('IncludesLastItemInRange',[],'false')]),
    FindItem:response('FindItem',[el(Ews.m,'RootFolder',[],{TotalItemsInView:'0',IncludesLastItemInRange:'true'})])
  };
  function open(){
    const c={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}};
    const b={key,hash,email:'alice@example.invalid',auth:'system',rows:[],last:0,backoff:0,ready:true,c};
    const api=Object.assign(Object.create(Api.prototype),{E:Ews,cacheSync,closed:false,bindings:new Map([[key,b]]),cacheQueues:new Map(),cacheDir:'cache',
      async call(_binding,_auth,op,body){calls.push({op,body});return op==='SyncFolderItems'&&!body.includes('<m:SyncState>')?'probe':op;}});
    return {api,b,async restore(){const count=calls.length;await api.restore(b);assert.equal(calls.length,count,'восстановление не обращается к SOAP');},
      async refresh(){await api.syncFor(key,true);assert.equal(b.status,'Синхронизировано');}};
  }
  return {open,calls,ops:()=>calls.map(({op})=>op),files,file,read:()=>JSON.parse(files.get(file))};
}

test('Курсор и строки восстанавливаются вместе; первое обновление инкрементальное',async()=>{
  const s=setup({...saved,sync:cursor}),first=s.open();
  await first.restore();
  assert.deepEqual(plain(first.b.sync),cursor);
  assert.deepEqual(plain(first.b.rows),saved.rows);
  await first.refresh();
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
  assert.match(s.calls[1].body,/<m:SyncState>saved==<\/m:SyncState>/);
  assert.deepEqual(s.read(),{...saved,sync:{...cursor,syncState:'next=='}});
  first.api.onShutdown(true);
  assert.equal(first.b.sync,undefined);
  const restarted=s.open();
  await restarted.restore();
  await restarted.refresh();
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems','GetFolder','SyncFolderItems']);
  assert.match(s.calls[3].body,/<m:SyncState>next==<\/m:SyncState>/);
});

for(const [label,snapshot,options] of [
  ['другая папка',{...saved,sync:cursor},{actualFolder:'new-calendar'}],
  ['другое начало окна',{...saved,sync:{...cursor,start:start-DAY}}],
  ['другой конец окна',{...saved,sync:{...cursor,end:end+DAY}}],
  ['курсор не строка',{...saved,sync:{...cursor,syncState:{}}}],
  ['курсор с пробелом',{...saved,sync:{...cursor,syncState:'bad token'}}],
  ['старый снимок без курсора',saved]
]){
  test(`${label}: строки восстанавливаются, обновление полное`,async()=>{
    const s=setup(snapshot,options),r=s.open();
    await r.restore();
    assert.deepEqual(plain(r.b.rows),saved.rows);
    assert.deepEqual(plain(r.b.coverage),saved.coverage);
    assert.equal(r.b.status,'Последняя копия');
    if(!options)assert.equal(r.b.sync,undefined);
    await r.refresh();
    assert.deepEqual(s.ops(),['GetFolder','FindItem','SyncFolderItems']);
    assert.doesNotMatch(s.calls[2].body,/<m:SyncState>/);
    assert.equal(Object.hasOwn(s.read(),'sync'),false);
    assert.equal(r.b.rows.length,0);
  });
}

test('Сервер отвергает непрозрачный курсор: обычное полное чтение без исключения',async()=>{
  const s=setup({...saved,sync:cursor},{syncError:true}),r=s.open();
  await r.restore();
  await r.refresh();
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems','FindItem','SyncFolderItems']);
  assert.doesNotMatch(s.calls[3].body,/<m:SyncState>/);
  assert.equal(Object.hasOwn(s.read(),'sync'),false);
});

test('clearCache удаляет курсор в памяти и на диске; в обеих привязках чтение полное',async()=>{
  const s=setup({...saved,sync:cursor}),r=s.open();
  await r.restore();
  assert.deepEqual(plain(r.b.sync),cursor);
  await r.api.clearCache(key);
  assert.equal(r.b.sync,undefined);
  assert.equal(s.files.has(s.file),false);
  assert.deepEqual(s.ops(),[]);
  const restarted=s.open();
  await restarted.restore();
  assert.equal(restarted.b.sync,undefined);
  await r.refresh();
  await restarted.refresh();
  assert.deepEqual(s.ops(),['GetFolder','FindItem','SyncFolderItems','GetFolder','FindItem','SyncFolderItems']);
  for(const i of [2,5])assert.doesNotMatch(s.calls[i].body,/<m:SyncState>/);
  assert.equal(Object.hasOwn(s.read(),'sync'),false);
});
