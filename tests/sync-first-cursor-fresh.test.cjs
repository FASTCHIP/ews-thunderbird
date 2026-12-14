'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const TODAY=Date.parse('2026-12-12T12:00:00Z');
const id='event',title='Встреча',cursor='first==',nextCursor='second==',hash='a'.repeat(64);
const fullRead=['GetFolder','FindItem','GetItem'];

function setup({version='140.15.0',cached}={}){
  const requests=[],attempts=[],writes=[],notifications=[];
  const account={key:'account1'},key='ews-reader://mailbox/binding';
  const target={key,hash,email:'owner@example.invalid',url:'https://ews.example.invalid/',
    auth:'system',account:account.key,identity:'id1'};
  const c={type:'ews-client-reader',uri:{spec:key},mItems:Object.create(null),getProperty:()=>null,setProperty(){},
    addObserver(){},startBatch(){},endBatch(){},observers:{notify:name=>notifications.push(name)}};
  const w={TextEncoder,TextDecoder,AbortController};
  let cache=cached,now=TODAY,folder='calendar';
  const ctx=createContext({
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      MailServices:{accounts:{accounts:[account]}},cal:{manager:{getCalendars:()=>[c]},
        createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{setProperty(){} makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version},
      vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{stat:async()=>{if(!cache)throw Error('Нет кэша');return {size:1};},readJSON:async()=>cache,
      write:async(_file,bytes)=>{cache=JSON.parse(new TextDecoder().decode(bytes));writes.push(cache);},
      remove:async()=>{cache=undefined;}}
  });
  for(const name of ['core.js','meeting-wire.js','api.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const {Ews:E,ewsReader:Api}=ctx;
  const {soap,m,t}=E;
  const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const msg=(tag,children)=>node(m,tag,children);
  const field=(tag,value)=>node(t,tag,[],value);
  const itemId=node(t,'ItemId',[],'',{Id:id,ChangeKey:'key'});
  const item=node(t,'CalendarItem',[itemId,field('Subject',title),field('CalendarItemType','Single'),
    field('Start','2026-12-15T10:00:00Z'),field('End','2026-12-15T11:00:00Z'),
    field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const replies={
    GetFolder:()=>[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:folder})])])],
    FindItem:()=>[node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[itemId])])],'',{
      IncludesLastItemInRange:'true',TotalItemsInView:'1'
    })],
    GetItem:()=>[msg('Items',[item])],
    SyncFolderItems:body=>{
      const continuation=body.includes('<m:SyncState>');
      return [node(m,'SyncState',[],continuation?nextCursor:cursor),node(m,'IncludesLastItemInRange',[],'true'),
        msg('Changes',continuation?[]:[node(t,'Create',[item])])];
    }
  };
  w.fetch=async(_url,{headers,body})=>{
    const op=headers.SOAPAction.slice(m.length+2,-1);
    requests.push({op,body});
    return new Response(String(requests.length-1));
  };
  w.DOMParser=class{
    parseFromString(index,mime){
      assert.equal(mime,'application/xml');
      const {op,body}=requests[Number(index)];
      assert.ok(Object.hasOwn(replies,op),`Неожиданная операция: ${op}`);
      const response=node(m,op+'ResponseMessage',[
        node(m,'ResponseCode',[],'NoError'),...replies[op](body)
      ],'',{ResponseClass:'Success'});
      return {documentElement:node(soap,'Envelope',[
        node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[response])])])
      ])};
    }
  };
  const api=Object.assign(Object.create(Api.prototype),{
    E,closed:false,bindings:new Map(),cacheQueues:new Map(),cacheDir:'cache',getConfig:()=>({}),target:()=>target,
    call(b,auth,op,body){attempts.push(op);return Api.prototype.call.call(this,b,auth,op,body);}
  });
  api.reconcile();
  const b=api.bindings.get(key);
  return {api,b,requests,attempts,writes,notifications,ops:()=>requests.map(r=>r.op),
    advance:()=>{now+=86400000;},changeFolder:()=>{folder='other';},
    async first(){await b.starting;return b.running;}};
}

test('Новая привязка публикует снимок с первым курсором и продолжает дельту',async()=>{
  const s=setup();
  assert.ok((await s.first())?.stamp);
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
  assert.doesNotMatch(s.requests[1].body,/<m:SyncState\b/);
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
  assert.deepEqual(s.notifications,['onAddItem','onLoad']);
  assert.equal(s.writes.length,1);
  const {from:start,to:end}=s.writes[0].coverage;
  assert.deepEqual(s.writes[0].sync,{folder:'calendar',start,end,syncState:cursor});
  assert.equal(s.writes[0].rows[0].id,id);
  assert.equal(s.b.sync.syncState,cursor);

  await s.api.syncFor(s.b.key);
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems','GetFolder','SyncFolderItems']);
  assert.match(s.requests[3].body,/<m:SyncState>first==<\/m:SyncState>/);
  assert.equal(s.writes.length,2);
  assert.equal(s.writes[1].sync.syncState,nextCursor);
});

test('Восстановленные из кэша строки читаются полным окном без initialSync и получают курсор',async()=>{
  const cache={schema:2,owner:hash,at:0,rows:[{id,title:'Из кэша',
    a:'2026-12-15T10:00:00Z',b:'2026-12-15T11:00:00Z'}]};
  const restored=setup({cached:cache});
  await restored.b.starting;
  assert.equal(restored.b.c.mItems['ews:'+id].title,'Из кэша');
  await restored.first();
  assert.deepEqual(restored.attempts,[...fullRead,'SyncFolderItems']);
  assert.equal(restored.b.c.mItems['ews:'+id].title,title);
  assert.equal(restored.writes[0].sync?.syncState,cursor);
});

for(const [name,change,kept] of [
  ['пробельный курсор',s=>{s.b.sync.syncState=' ';},cursor],
  ['битый курсор',s=>{s.b.sync.syncState='bad\u0000state';},cursor],
  ['другое окно',s=>s.advance(),cursor],
  // Курсор другой папки не относится к этой привязке: снимок публикуется без него.
  ['другая папка',s=>s.changeFolder(),undefined]
]){
  test(`${name}: только полное чтение окна и один запрос курсора`,async()=>{
    const s=setup();
    await s.first();
    const before=s.attempts.length;
    change(s);
    await s.api.syncFor(s.b.key);
    assert.deepEqual(s.attempts.slice(before),['GetFolder','FindItem','SyncFolderItems']);
    assert.equal(s.b.status,'Синхронизировано');
    assert.equal(s.writes.length,2);
    assert.equal(s.writes[1].sync?.syncState,kept);
    assert.equal(s.b.sync?.syncState,kept);
  });
}

test('После clearCache полное чтение снова получает курсор одним запросом',async()=>{
  const s=setup();
  await s.first();
  await s.api.clearCache(s.b.key);
  const before=s.attempts.length;
  assert.ok((await s.api.syncFor(s.b.key))?.stamp);
  assert.deepEqual(s.attempts.slice(before),[...fullRead,'SyncFolderItems']);
  assert.equal(s.b.sync?.syncState,cursor);
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
});

test('TB163.0: дельта не запрашивается, снимок публикуется после полного чтения окна',async()=>{
  const s=setup({version:'163.0'});
  assert.ok((await s.first())?.stamp);
  const ops=s.ops();
  assert.deepEqual(s.attempts,fullRead);
  assert.deepEqual(ops,fullRead);
  assert.ok(!ops.includes('SyncFolderItems'));
  assert.equal(s.b.status,'Синхронизировано');
  assert.equal(s.b.c.mItems['ews:'+id].title,title);
  assert.equal(s.b.sync?.syncState,undefined);
  assert.equal(s.writes.length,1);
  assert.deepEqual(s.writes[0].rows.map(row=>[row.id,row.title]),[[id,title]]);
  assert.equal(Object.hasOwn(s.writes[0],'sync'),false);
});
