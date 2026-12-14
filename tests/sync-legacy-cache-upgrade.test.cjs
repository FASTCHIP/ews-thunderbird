'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const DAY=86400000, NOW=Date.parse('2026-12-12T12:00:00Z');
const edge=Date.parse('2026-12-12T00:00:00Z'),start=edge-30*DAY,end=edge+366*DAY;
const hash='a'.repeat(64),key='ews-reader://mailbox/'+hash,file='cache/'+hash+'.json';
const folder='calendar',id='event',email='owner@example.invalid';
const old={id,ck:'legacy-key',title:'Из старой копии',a:'2026-12-15T10:00:00.000Z',b:'2026-12-15T11:00:00.000Z'};
const first={...old,ck:'full-key',title:'Полный снимок'};
const delta={...first,ck:'delta-key',title:'Изменено дельтой'};
const coverage={from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1};
const legacy={schema:2,owner:hash,at:NOW-3600000,rows:[old],coverage};
const cursor={folder,start,end,syncState:'first=='};
const nextCursor={...cursor,syncState:'next=='};
const plain=value=>value&&JSON.parse(JSON.stringify(value));
const iso=value=>new Date(value).toISOString();
const fullRead=(folderId=folder,from=start,to=end)=>[
  ['GetFolder',email],['FindItem',folderId,iso(from),iso(to)],['GetItem',id]
];
const probe=(folderId=folder)=>['SyncFolderItems',folderId,[]];
const deltaRead=[['GetFolder',email],['SyncFolderItems',folder,[cursor.syncState]]];
const sources=['core.js','meeting-wire.js','api.js'].map(name=>{
  const path='xpi/'+name;
  return [path,readFileSync(path,'utf8')];
});

function setup({version='140.15.0',saved=legacy,cursorFromSnapshot,completeProbe=false}={}){
  let cache=JSON.stringify(saved),now=NOW,folderId=folder,row=first;
  const attempts=[],requests=[],writes=[],notifications=[];
  const account={key:'account1'},target={key,hash,email,url:'https://ews.example.invalid/',
    auth:'system',account:account.key,identity:'id1'};
  const c={type:'ews-client-reader',uri:{spec:key},mItems:Object.create(null),getProperty:()=>null,setProperty(){},
    addObserver(){},startBatch(){},endBatch(){},observers:{notify:name=>notifications.push(name)}};
  const w={TextEncoder,TextDecoder,AbortController};
  const io={offline:true};
  const ctx=createContext({URL,OrganizerController:class{},OccurrenceController:class{},
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError:class extends Error{}},
      MailServices:{accounts:{accounts:[account]}},cal:{manager:{getCalendars:()=>[c]},
        createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{get icalString(){return this.title;}setProperty(){}makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},io,appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async stat(path){assert.equal(path,file);return {size:Buffer.byteLength(cache)};},
      async readJSON(path){assert.equal(path,file);return JSON.parse(cache);},
      async write(path,bytes){assert.equal(path,file);cache=new TextDecoder().decode(bytes);writes.push(JSON.parse(cache));}}
  });
  for(const [filename,source] of sources)runInContext(source,ctx,{filename});
  const {Ews:E,cacheSync}=runInContext('makeEwsRuntime(URL)',ctx);
  const {ewsReader:Api}=ctx,{soap,m,t}=E;
  const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const msg=(tag,children)=>node(m,tag,children);
  const field=(tag,value)=>node(t,tag,[],value);
  const itemId=r=>node(t,'ItemId',[],'',{Id:r.id,ChangeKey:r.ck});
  const item=r=>node(t,'CalendarItem',[itemId(r),field('Subject',r.title),field('CalendarItemType','Single'),
    field('Start',r.a),field('End',r.b),field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const replies={
    GetFolder:()=>[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:folderId})])])],
    FindItem:()=>[node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[itemId(row)])])],'',{
      IncludesLastItemInRange:'true',TotalItemsInView:'1'
    })],
    GetItem:()=>[msg('Items',[item(row)])],
    SyncFolderItems:body=>body.includes('<m:SyncState>')
      ? [node(m,'SyncState',[],nextCursor.syncState),node(m,'IncludesLastItemInRange',[],'true'),
        msg('Changes',[node(t,'Update',[item(delta)])])]
      : [node(m,'SyncState',[],cursor.syncState),node(m,'IncludesLastItemInRange',[],String(completeProbe)),
        ...(completeProbe?[msg('Changes',[node(t,'Create',[item(row)])])]:[])]
  };
  w.fetch=async(url,{headers,body})=>{
    assert.equal(url,target.url);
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
    // В отдельных тестах подставляем курсор на границе snapshot один раз,
    // чтобы проверять его приём независимо от ответа сервера.
    E:cursorFromSnapshot?{...E,async snapshot(args){
      const snapshot=await E.snapshot(args);
      if(!cursorFromSnapshot)return snapshot;
      const syncState=cursorFromSnapshot;
      cursorFromSnapshot=undefined;
      return {...snapshot,syncState};
    }}:E,cacheSync,closed:false,bindings:new Map(),cacheQueues:new Map(),cacheDir:'cache',
    getConfig:()=>({}),target:()=>target,async ensure(){},
    call(b,auth,op,body){attempts.push({op,body});return Api.prototype.call.call(this,b,auth,op,body);}
  });
  api.reconcile();
  const b=api.bindings.get(key);
  return {api,b,attempts,requests,writes,notifications,title:()=>c.mItems['ews:'+id]?.title,
    refresh:()=>api.refresh(key),async restore(){await b.starting;io.offline=false;},
    changeFolder(){folderId='other-calendar';},advance(){now+=DAY;},setRow(value){row=value;}};
}

// Точные следы до ограничения версии и после него исключают лишние вызовы,
// в том числе CreateItem/UpdateItem/DeleteItem и запрещённый на TB163 SyncFolderItems.
function assertReads(s,expected){
  const extract=({op,body})=>{
    const attr=(tag,name)=>body.match(new RegExp(`<${tag}\\s[^>]*\\b${name}="([^"]*)"`))?.[1];
    switch(op){
      case 'GetFolder':return [op,body.match(/<t:EmailAddress>([^<]*)<\/t:EmailAddress>/)?.[1]];
      case 'FindItem':return [op,attr('t:FolderId','Id'),attr('m:CalendarView','StartDate'),attr('m:CalendarView','EndDate')];
      case 'GetItem':return [op,attr('t:ItemId','Id')];
      case 'SyncFolderItems':return [op,attr('t:FolderId','Id'),Array.from(body.matchAll(/<m:SyncState>([^<]*)<\/m:SyncState>/g),m=>m[1])];
      default:return [op];
    }
  };
  assert.deepEqual(s.attempts.map(extract),expected);
  assert.deepEqual(s.requests.map(extract),expected);
}

async function firstRefresh(s,withProbe=true){
  await s.restore();
  assertReads(s,[]);
  assert.deepEqual(plain(s.b.rows),legacy.rows);
  assert.equal(s.title(),old.title);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.b.publication,undefined);
  assert.deepEqual(s.writes,[]);
  assert.equal(await s.refresh(),1);
  assertReads(s,withProbe?[...fullRead(),probe()]:fullRead());
  assert.equal(s.title(),first.title);
  assert.equal(s.writes.length,1);
  assert.deepEqual(s.writes[0].coverage,{...coverage,calls:withProbe?2:1});
}

test('Старый кэш: полный снимок принимает первый курсор, следующее обновление применяет только дельту',async()=>{
  const s=setup({cursorFromSnapshot:cursor.syncState});
  await firstRefresh(s);
  assert.deepEqual(plain(s.b.sync),cursor);
  assert.deepEqual(s.writes[0].sync,cursor);
  assert.equal(await s.refresh(),2);
  assertReads(s,[...fullRead(),probe(),...deltaRead]);
  assert.equal(s.title(),delta.title);
  assert.deepEqual(plain(s.b.sync),nextCursor);
  assert.deepEqual(s.writes.map(copy=>copy.sync),[cursor,nextCursor]);
});

for(const [label,change,expected] of [
  ['папки',s=>s.changeFolder(),fullRead('other-calendar')],
  ['окна',s=>s.advance(),fullRead(folder,start+DAY,end+DAY)]
]){
  test(`Смена ${label} после обновления старой копии не переносит курсор`,async()=>{
    const s=setup({cursorFromSnapshot:cursor.syncState});
    await firstRefresh(s);
    assert.deepEqual(plain(s.b.sync),cursor);
    change(s);
    const changed={...first,ck:'changed-key',title:'Прочитано заново'};
    s.setRow(changed);
    assert.equal(await s.refresh(),2);
    assertReads(s,[...fullRead(),probe(),...expected,probe(expected[1][1])]);
    assert.equal(s.title(),changed.title);
    assert.equal(s.b.sync,undefined);
    assert.equal(s.writes.length,2);
    assert.equal(Object.hasOwn(s.writes[1],'sync'),false);
  });
}

test('Перезапуск с сохранёнными строками, но без курсора: неизменившийся снимок не выдаётся за публикацию',async()=>{
  const s=setup({cursorFromSnapshot:cursor.syncState});
  await firstRefresh(s);
  const {sync,...saved}=s.writes[0];
  assert.deepEqual(sync,cursor);
  const restarted=setup({saved});
  await restarted.restore();
  assertReads(restarted,[]);
  assert.deepEqual(plain(restarted.b.rows),saved.rows);
  assert.equal(restarted.b.sync,undefined);
  assert.equal(restarted.title(),first.title);
  await assert.rejects(restarted.refresh(),{code:'NoPublication'});
  assertReads(restarted,[...fullRead().slice(0,2),probe()]); // GetItem не нужен при неизменном ChangeKey.
  assert.deepEqual(restarted.notifications,['onAddItem','onLoad']);
  assert.equal(restarted.b.publication,undefined);
  assert.equal(restarted.b.sync,undefined);
  assert.equal(restarted.writes.length,1);
  assert.equal(Object.hasOwn(restarted.writes[0],'sync'),false);
});

test('Старый кэш на TB163: оба обновления используют только разрешённое чтение',async()=>{
  const s=setup({version:'163.0'});
  await firstRefresh(s,false);
  s.setRow(delta);
  assert.equal(await s.refresh(),2);
  assertReads(s,[...fullRead(),...fullRead()]);
  assert.equal(s.title(),delta.title);
  assert.equal(s.b.sync,undefined);
  assert.deepEqual(s.writes.map(copy=>Object.hasOwn(copy,'sync')),[false,false]);
});

test('Штатный полный проход старого кэша получает курсор без подстановки snapshot',async()=>{
  const s=setup({completeProbe:true});
  await firstRefresh(s);
  assert.deepEqual(plain(s.b.sync),cursor);
  assert.deepEqual(s.writes[0].sync,cursor);
});
