'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const now=Date.parse('2030-10-25T12:00:00Z'),folder='calendar';
const fullRead=['GetFolder','FindItem','GetItem','SyncFolderItems'];
const deltaRead=['GetFolder','SyncFolderItems'];
const sources=['xpi/core.js','xpi/meeting-wire.js','xpi/api.js'].map(file=>[file,readFileSync(file,'utf8')]);

function setup({http,retry,soapCode,delay,last='true',parserError,cancel=false}={}){
  const ops=[],notifications=[],journal=[],copies=[];
  const w={TextEncoder,TextDecoder,AbortController};
  const ctx=createContext({
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{setProperty(){} makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version:'140.15.0'},
      vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async write(path,bytes){
      if(path.endsWith('.sendlog'))journal.push(path);
      else copies.push(JSON.parse(new TextDecoder().decode(bytes)));
    },async remove(path){if(path.endsWith('.sendlog'))journal.push(path);}}
  });
  for(const [filename,source] of sources)runInContext(source,ctx,{filename});
  const {Ews:E,ewsReader:Api}=ctx,{soap,m,t}=E;
  const node=namespaceURI=>(localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,
    getElementsByTagNameNS:(ns,tag)=>children.flatMap(child=>[
      ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),...child.getElementsByTagNameNS(ns,tag)])
  });
  const S=node(soap),M=node(m),T=node(t),field=(tag,value)=>T(tag,[],value);
  const id=T('ItemId',[],'',{Id:'event',ChangeKey:'ck'});
  const responses={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:folder})])])],
    FindItem:[M('RootFolder',[T('Items',[T('CalendarItem',[id])])],'',{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[T('CalendarItem',[id,field('Subject','Встреча'),field('Start','2030-10-25T09:00:00Z'),
      field('End','2030-10-25T10:00:00Z'),field('IsAllDayEvent','false'),field('IsCancelled','false')])])],
    SyncFolderItems:[M('SyncState',[],'next=='),M('IncludesLastItemInRange',[],last),M('Changes')]
  };
  let releaseProbe;
  const probeStarted=new Promise(resolve=>{releaseProbe=resolve;});
  w.fetch=async(_url,{headers,signal})=>{
    const op=headers.SOAPAction.slice(m.length+2,-1);
    ops.push(op);
    if(op==='SyncFolderItems'){
      if(cancel)return new Promise((_,reject)=>{
        signal.addEventListener('abort',()=>reject(new E.Fault('Cancelled')),{once:true});
        releaseProbe();
      });
      if(http)return new Response(null,{status:http,headers:retry?{'Retry-After':retry}:{}});
    }
    return new Response(op);
  };
  w.DOMParser=class{
    parseFromString(op){
      const sync=op==='SyncFolderItems';
      if(sync&&parserError)throw parserError;
      const code=sync&&soapCode?soapCode:'NoError';
      const payload=code==='NoError'?responses[op]:delay===undefined?[]:
        [M('MessageXml',[T('Value',[],String(delay),{Name:'BackOffMilliseconds'})])];
      const msg=M(op+'ResponseMessage',[M('ResponseCode',[],code),...payload],'',{
        ResponseClass:code==='NoError'?'Success':'Error'
      });
      return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
    }
  };
  const b={key:'binding',hash:'a'.repeat(64),email:'owner@example.invalid',url:'https://ews.example.invalid/',
    auth:'system',rows:[],last:0,backoff:0,ready:true,
    c:{mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify:name=>notifications.push(name)}}};
  const api=Object.assign(Object.create(Api.prototype),{
    E,closed:false,bindings:new Map([[b.key,b]]),secrets:new Map(),cacheQueues:new Map(),cacheDir:'cache'
  });
  const start=Date.parse('2030-10-25T00:00:00Z')-30*86400000,end=start+396*86400000;
  return {api,b,ops,journal,copies,notifications,probeStarted,
    snapshot:delta=>E.snapshot({call:(op,body)=>api.call(b,null,op,body),parser:new w.DOMParser(),
      email:b.email,now,cursor:true,previousSync:delta?{folder,start,end,syncState:'previous=='}:undefined})};
}

function assertTrace(s,ops){
  assert.deepEqual(s.ops,ops);
  assert.equal(s.journal.length,0);
}

function assertUnpublished(s){
  assert.equal(s.copies.length,0);
  assert.deepEqual(s.notifications,[]);
  assert.deepEqual(s.b.rows,[]);
  assert.deepEqual(Object.keys(s.b.c.mItems),[]);
  assert.equal(s.b.publication,undefined);
}

for(const [code,description,options,delay] of [
  ['ErrorServerBusy','SOAP',{soapCode:'ErrorServerBusy',delay:45000},45000],
  ['HTTP429','HTTP',{http:429,retry:'37'},37000],
  ['HTTP503','HTTP',{http:503},0]
]){
  test(`${code} (${description}): дельта возвращает отказ, необязательная проба не отменяет снимок`,async()=>{
    // Основной путь дельты (есть курсор) на ограничение частоты отказывает как раньше.
    const delta=setup(options);
    await assert.rejects(delta.snapshot(true),{code,delay});
    assertTrace(delta,deltaRead);
    // Проба необязательна: полное чтение уже получено, курсор просто не выдаётся.
    const probe=setup(options),s=setup(options);
    const result=await probe.snapshot(false);
    assert.deepEqual(probe.ops,fullRead);
    assert.equal(Object.hasOwn(result,'syncState'),false);
    assert.deepEqual(Array.from(result.rows,({id})=>id),['event']);
    const published=await s.api.syncFor(s.b.key);
    assert.equal(published?.stamp,1);
    assertTrace(s,fullRead);
    assert.equal(s.copies.length,1);
    assert.equal(Object.hasOwn(s.copies[0],'sync'),false);
    assert.equal(s.b.sync,undefined);
    assert.equal(s.b.backoff,0);
    assert.equal(s.b.status,'Синхронизировано');
    assert.deepEqual(s.notifications,['onAddItem','onLoad']);
  });
}

test('HTTP401 в пробе: Authentication без публикации',async()=>{
  const direct=setup({http:401}),s=setup({http:401});
  await assert.rejects(direct.snapshot(false),{code:'Authentication',delay:0});
  assertTrace(direct,fullRead);
  assert.equal(await s.api.syncFor(s.b.key),undefined);
  assertTrace(s,fullRead);
  assertUnpublished(s);
  assert.equal(s.b.authBlocked,true);
  assert.equal(s.b.backoff,0);
});

test('Detach во время пробы: Cancelled без устаревшей публикации',async()=>{
  const direct=setup({cancel:true}),s=setup({cancel:true});
  const rejected=assert.rejects(direct.snapshot(false),{code:'Cancelled'});
  await direct.probeStarted;
  direct.api.detach(direct.b.key,direct.b.c);
  await rejected;
  assertTrace(direct,fullRead);
  const pending=s.api.syncFor(s.b.key);
  await s.probeStarted;
  s.api.detach(s.b.key,s.b.c);
  assert.equal(await pending,undefined);
  assertTrace(s,fullRead);
  assertUnpublished(s);
  assert.equal(s.api.bindings.has(s.b.key),false);
});

test('Неожиданный сбой парсера не маскируется отсутствием курсора',async()=>{
  const parserError=new TypeError('synthetic parser failure');
  const direct=setup({parserError}),s=setup({parserError});
  await assert.rejects(direct.snapshot(false),err=>err===parserError);
  assertTrace(direct,fullRead);
  assert.equal(await s.api.syncFor(s.b.key),undefined);
  assertTrace(s,fullRead);
  assertUnpublished(s);
});

for(const [label,options] of [
  ['ErrorInvalidOperation',{soapCode:'ErrorInvalidOperation'}],
  ['ErrorInvalidSyncStateData',{soapCode:'ErrorInvalidSyncStateData'}],
  ['Непоследняя страница',{last:'false'}],
  ['Непригодная страница',{last:'invalid'}]
]){
  test(`${label}: полное чтение публикуется без курсора`,async()=>{
    const s=setup(options);
    assert.equal((await s.api.syncFor(s.b.key))?.stamp,1);
    assertTrace(s,fullRead);
    assert.equal(s.copies.length,1);
    assert.equal(Object.hasOwn(s.copies[0],'sync'),false);
    assert.deepEqual(s.copies[0].rows.map(row=>row.id),['event']);
    assert.deepEqual(s.notifications,['onAddItem','onLoad']);
    assert.equal(s.b.sync,undefined);
  });
}
