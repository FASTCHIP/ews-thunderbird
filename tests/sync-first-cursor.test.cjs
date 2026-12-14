'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const now=Date.parse('2026-12-12T12:00:00Z');
const folder='calendar',id='event',cursor='first==';

function setup(version='140.15.0'){
  const requests=[],copies=[];
  const window={TextEncoder,TextDecoder,AbortController};
  const ctx=vm.createContext({
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},
      cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{setProperty(){} makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>window},io:{offline:false},appinfo:{version},
      vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{write:async(_file,bytes)=>copies.push(JSON.parse(new TextDecoder().decode(bytes)))}
  });
  for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/api.js'])
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  const {Ews:E,MeetingWire:wire,ewsReader:Api}=ctx;
  const {soap,m,t}=E;
  const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const msg=(tag,children)=>node(m,tag,children);
  const field=(tag,value)=>node(t,tag,[],value);
  const itemId=node(t,'ItemId',[],'',{Id:id,ChangeKey:'key'});
  const item=node(t,'CalendarItem',[itemId,field('Subject','Встреча'),field('CalendarItemType','Single'),
    field('Start','2026-12-15T10:00:00Z'),field('End','2026-12-15T11:00:00Z'),
    field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const replies={
    GetFolder:[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:folder})])])],
    FindItem:[node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[itemId])])],'',{
      IncludesLastItemInRange:'true',TotalItemsInView:'1'
    })],
    GetItem:[msg('Items',[item])],
    SyncFolderItems:[node(m,'SyncState',[],cursor),node(m,'IncludesLastItemInRange',[],'true'),
      msg('Changes',[node(t,'Create',[item])])]
  };
  // Транспорт возвращает метку ответа; DOMParser подставляет соответствующее SOAP-дерево.
  window.fetch=async(_url,{headers,body})=>{
    const action=headers.SOAPAction;
    const op=action.slice(m.length+2,-1);
    requests.push({op,body,action});
    assert.equal(action,`"${m}/${op}"`);
    const value=new TextEncoder().encode(op);
    let sent=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(sent)return {done:true};
      sent=true;
      return {done:false,value};
    }})}};
  };
  window.DOMParser=class{
    parseFromString(op,mime){
      assert.equal(mime,'application/xml');
      assert.ok(Object.hasOwn(replies,op),`Неожиданная операция: ${op}`);
      const response=node(m,op+'ResponseMessage',[
        node(m,'ResponseCode',[],'NoError'),...replies[op]
      ],'',{ResponseClass:'Success'});
      return {documentElement:node(soap,'Envelope',[
        node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[response])])])
      ])};
    }
  };
  const b={key:'binding',hash:'a'.repeat(64),email:'owner@example.invalid',url:'https://ews.example.invalid/',
    auth:'system',rows:[],last:0,ready:true,backoff:0,
    c:{mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(Object.create(Api.prototype),{
    E,closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache'
  });
  return {api,b,E,wire,parser:new window.DOMParser(),requests,copies,ops:()=>requests.map(r=>r.op)};
}

test('Штатный syncFor читает полное окно через FindItem и получает первый курсор одним запросом',async()=>{
  const {api,b,copies,ops,requests}=setup();
  const publication=await api.syncFor(b.key);
  assert.ok(publication?.stamp,'Снимок должен быть опубликован');
  assert.deepEqual(ops(),['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assert.doesNotMatch(requests[3].body,/<m:SyncState/);
  assert.equal(copies.length,1);
  const [copy]=copies;
  const {from,to,covered,complete}=copy.coverage;
  assert.equal(complete,true);
  assert.deepEqual(covered,[{from,to}]);
  assert.deepEqual(copy.rows.map(row=>row.id),[id]);
  assert.equal(b.c.mItems['ews:'+id].title,'Встреча');
  assert.equal(typeof copy.sync?.syncState,'string');
  assert.equal(b.sync.syncState,copy.sync.syncState);
  assert.equal(b.sync.folder,copy.sync.folder);
});

test('Явный initialSync:true получает пригодный первый курсор на том же транспорте',async()=>{
  const {api,b,E,wire,parser,requests,ops}=setup();
  const result=await E.snapshot({call:(op,body)=>api.call(b,null,op,body),parser,email:b.email,now,initialSync:true});
  assert.deepEqual(ops(),['GetFolder','SyncFolderItems']);
  assert.doesNotMatch(requests[1].body,/<m:SyncState\b/);
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(Array.from(result.rows,row=>row.id),[id]);
  assert.equal(result.folder,folder);
  assert.equal(result.syncState,cursor);
  assert.match(wire.syncRequest(result.folder,result.syncState),/<m:SyncState>first==<\/m:SyncState>/);
});

test('TB163: SyncFolderItems и операции записи отклоняются до fetch',async()=>{
  const {api,b,E,wire,ops}=setup('163.0');
  const unavailable=error=>error instanceof E.Fault&&error.code==='Unavailable';
  for(const op of ['SyncFolderItems','CreateItem','UpdateItem','DeleteItem']){
    const body=op==='SyncFolderItems'?wire.syncRequest(folder):'';
    await assert.rejects(api.call(b,null,op,body),unavailable,op);
    assert.deepEqual(ops(),[],op);
  }
});

test('TB163: разрешённые операции доходят до fetch с ожидаемым SOAPAction',async()=>{
  const {api,b,E,requests}=setup('163.0');
  const allowed=['GetFolder','FindItem','GetItem','GetAttachment','ResolveNames',
    'GetRoomLists','GetRooms','GetUserAvailability'];
  for(const op of allowed)
    await api.call(b,null,op,op==='GetFolder'?E.folderRequest(b.email):'');
  assert.deepEqual(requests.map(r=>r.action),allowed.map(op=>`"${E.m}/${op}"`));
});

test('TB140.15.0: тот же SyncFolderItems доходит до fetch с ожидаемым SOAPAction',async()=>{
  const {api,b,E,wire,requests}=setup('140.15.0');
  await api.call(b,null,'SyncFolderItems',wire.syncRequest(folder));
  assert.deepEqual(requests.map(r=>r.action),[`"${E.m}/SyncFolderItems"`]);
});
