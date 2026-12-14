'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const DAY=86400000,now=Date.parse('2026-12-12T12:00:00Z'),edge=Date.parse('2026-12-12T00:00:00Z');
const start=edge-30*DAY,end=edge+366*DAY,folder='calendar',email='owner@example.invalid';
const hash='a'.repeat(64),key='binding',file='cache/'+hash+'.json';
const cursor={folder,start,end,syncState:'first=='},next={...cursor,syncState:'next=='};
const old={id:'event',ck:'old',title:'Из кэша',a:'2026-12-15T10:00:00.000Z',b:'2026-12-15T11:00:00.000Z'};
const full={...old,ck:'full',title:'Полное чтение'},changed={...full,ck:'changed',title:'Обновление'};
const coverage={from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1};
const legacy={schema:2,owner:hash,at:now-DAY,rows:[old],coverage};
const fullRead=['GetFolder','FindItem','GetItem'],withProbe=[...fullRead,'SyncFolderItems'];
const plain=value=>JSON.parse(JSON.stringify(value));
const rowFields=({id,ck,title,a,b})=>({id,ck,title,a,b});
const sources=['core.js','meeting-wire.js','api.js'].map(name=>{
  const path='xpi/'+name;
  return [path,readFileSync(path,'utf8')];
});

function setup({version='140.15.0',last='true',state=cursor.syncState,refusal,probeDelete=false,probeExtra}={}){
  let cache=JSON.stringify(legacy),row=full;
  const attempts=[],requests=[],notifications=[];
  const w={TextEncoder,TextDecoder,AbortController};
  const ctx=createContext({URL,OrganizerController:class{},OccurrenceController:class{},
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError:class extends Error{}},
      cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      CalEvent:class{get icalString(){return this.title;}setProperty(){}makeImmutable(){}},setTimeout,clearTimeout})},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{async stat(path){assert.equal(path,file);return {size:Buffer.byteLength(cache)};},
      async readJSON(path){assert.equal(path,file);return JSON.parse(cache);},
      async write(path,bytes){assert.equal(path,file);cache=new TextDecoder().decode(bytes);}}
  });
  for(const [filename,source] of sources)runInContext(source,ctx,{filename});
  const {Ews:E,cacheSync}=runInContext('makeEwsRuntime(URL)',ctx);
  const {ewsReader:Api}=ctx,{soap,m,t}=E;
  const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,getElementsByTagNameNS:()=>[]
  });
  const msg=(tag,children)=>node(m,tag,children);
  const field=(tag,value)=>node(t,tag,[],value);
  const itemId=r=>node(t,'ItemId',[],'',{Id:r.id,ChangeKey:r.ck});
  const item=r=>node(t,'CalendarItem',[itemId(r),field('Subject',r.title),field('CalendarItemType','Single'),
    field('Start',r.a),field('End',r.b),field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const page=(token,lastPage,changes)=>[node(m,'SyncState',[],token),
    ...(lastPage===null?[]:[node(m,'IncludesLastItemInRange',[],lastPage)]),msg('Changes',changes)];
  const replies={
    GetFolder:()=>[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:folder})])])],
    FindItem:()=>[node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[itemId(row)])])],'',{
      IncludesLastItemInRange:'true',TotalItemsInView:'1'
    })],
    GetItem:()=>[msg('Items',[item(row)])],
    SyncFolderItems:body=>body.includes('<m:SyncState>')
      ? page(next.syncState,'true',[node(t,'Update',[item(changed)])])
      // Проба без курсора перечисляет уже прочитанную строку с той же версией: курсор согласован.
      // probeDelete моделирует удаление между чтением и пробой — тогда курсор не выдаётся.
      : probeDelete?page(state,last,[node(t,'Delete',[itemId(row)]),node(t,'Create',[item({...full,id:'foreign'})])])
        :page(state,last,[row,...(probeExtra?[probeExtra]:[])].map(r=>node(t,'Create',[item(r)])))
  };
  w.fetch=async(url,{headers,body})=>{
    assert.equal(url,b.url);
    const op=headers.SOAPAction.slice(m.length+2,-1);
    requests.push({op,body});
    if(op==='SyncFolderItems'&&typeof refusal==='number')return new Response(null,{status:refusal});
    return new Response(String(requests.length-1));
  };
  w.DOMParser=class{
    parseFromString(index,mime){
      assert.equal(mime,'application/xml');
      const {op,body}=requests[Number(index)];
      const code=op==='SyncFolderItems'&&typeof refusal==='string'&&refusal.startsWith('Error')?refusal:'NoError';
      const response=node(m,op+'ResponseMessage',[
        node(m,'ResponseCode',[],code),...(code==='NoError'?replies[op](body):[])
      ],'',{ResponseClass:code==='NoError'?'Success':'Error'});
      return {documentElement:node(soap,'Envelope',[
        node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[response])])])
      ])};
    }
  };
  const c={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},
    observers:{notify:name=>notifications.push(name)}};
  const b={key,hash,email,url:'https://ews.example.invalid/',auth:'system',rows:[],last:0,backoff:0,ready:true,c};
  const api=Object.assign(Object.create(Api.prototype),{
    E,cacheSync,closed:false,bindings:new Map([[key,b]]),cacheQueues:new Map(),cacheDir:'cache',async ensure(){},
    async call(binding,auth,op,body){
      attempts.push({op,body});
      if(op==='SyncFolderItems'&&refusal==='Unavailable')throw new E.Fault(refusal);
      return Api.prototype.call.call(this,binding,auth,op,body);
    }
  });
  return {b,attempts,requests,notifications,readCache:()=>JSON.parse(cache),setRow:value=>{row=value;},
    restore:()=>api.restore(b),refresh:()=>api.refresh(key),
    snapshot:options=>E.snapshot({call:(op,body)=>api.call(b,null,op,body),parser:new w.DOMParser(),email,now,...options})};
}

function assertOps(s,expected,transport=expected){
  assert.deepEqual(s.attempts.map(({op})=>op),expected);
  assert.deepEqual(s.requests.map(({op})=>op),transport);
}
function assertRows(s,row){
  assert.deepEqual(Array.from(s.b.rows,rowFields),[row]);
  assert.deepEqual(s.readCache().rows.map(rowFields),[row]);
  assert.deepEqual(Object.keys(s.b.c.mItems),['ews:'+row.id]);
  assert.equal(s.b.c.mItems['ews:'+row.id].title,row.title);
}
function assertNoCursor(s){
  assert.equal(s.b.sync,undefined);
  assert.equal(Object.hasOwn(s.readCache(),'sync'),false);
}

test('TB140.15.0: полный проход сохраняет курсор, следующий refresh читает только дельту',async()=>{
  const s=setup();
  await s.restore();
  assertOps(s,[]);
  assertRows(s,old);
  assertNoCursor(s);
  assert.equal(await s.refresh(),1);
  assertOps(s,withProbe);
  assert.match(s.requests[3].body,/<m:SyncFolderId><t:FolderId Id="calendar"\/><\/m:SyncFolderId>/);
  assert.doesNotMatch(s.requests[3].body,/<m:SyncState>/);
  assertRows(s,full);
  assert.deepEqual(s.readCache().coverage,{...coverage,calls:2});
  assert.deepEqual(plain(s.b.sync),cursor);
  assert.deepEqual(s.readCache().sync,cursor);

  assert.equal(await s.refresh(),2);
  assertOps(s,[...withProbe,'GetFolder','SyncFolderItems']);
  assert.match(s.requests[5].body,/<m:SyncState>first==<\/m:SyncState>/);
  assertRows(s,changed);
  assert.deepEqual(plain(s.b.sync),next);
  assert.deepEqual(s.readCache().sync,next);
});

test('Проба с удалением уже прочитанной строки курсора не даёт',async()=>{
  const s=setup({probeDelete:true});
  await s.restore();
  assert.equal(await s.refresh(),1);
  assertOps(s,withProbe);
  assertRows(s,full);
  assertNoCursor(s);
  assert.deepEqual(s.readCache().coverage,{...coverage,calls:2});
  assert.deepEqual(s.notifications,['onAddItem','onLoad','onModifyItem','onLoad']);
});

test('TB163.0: старый кэш обновляется без запроса курсора',async()=>{
  const s=setup({version:'163.0'});
  await s.restore();
  assert.equal(await s.refresh(),1);
  assertOps(s,fullRead);
  assertRows(s,full);
  assertNoCursor(s);
  assert.deepEqual(s.readCache().coverage,coverage);
});

test('Неизменившиеся строки сохраняются с курсором без новой публикации',async()=>{
  const s=setup();
  s.setRow(old);
  await s.restore();
  await assert.rejects(s.refresh(),{code:'NoPublication'});
  assertOps(s,['GetFolder','FindItem','SyncFolderItems']);
  assertRows(s,old);
  assert.deepEqual(s.notifications,['onAddItem','onLoad']);
  assert.deepEqual(plain(s.b.sync),cursor);
  assert.deepEqual(s.readCache().sync,cursor);
});

for(const refusal of ['Unavailable','ErrorInvalidOperation','ErrorInvalidSyncStateData',429,503]){
  test(`Отказ ${refusal}: снимок опубликован, следующее чтение снова полное`,async()=>{
    const s=setup({refusal}),transport=refusal==='Unavailable'?fullRead:withProbe;
    await s.restore();
    assert.equal(await s.refresh(),1);
    assertOps(s,withProbe,transport);
    assertRows(s,full);
    assertNoCursor(s);
    assert.equal(s.b.backoff,0);
    assert.deepEqual(s.readCache().coverage,{...coverage,calls:2});

    s.setRow(changed);
    assert.equal(await s.refresh(),2);
    assertOps(s,[...withProbe,...withProbe],[...transport,...transport]);
    for(const i of [3,7])assert.doesNotMatch(s.attempts[i].body,/<m:SyncState>/);
    assertRows(s,changed);
    assertNoCursor(s);
    assert.deepEqual(s.notifications,['onAddItem','onLoad','onModifyItem','onLoad','onModifyItem','onLoad']);
  });
}

for(const [label,options] of [
  ['нет IncludesLastItemInRange',{last:null}],['непоследняя страница',{last:'false'}],['пустой SyncState',{state:''}]
]){
  test(`${label}: нет курсора и второго запроса`,async()=>{
    const s=setup(options);
    await s.restore();
    assert.equal(await s.refresh(),1);
    assertOps(s,withProbe);
    assertRows(s,full);
    assertNoCursor(s);
  });
}

test('Исчерпанный maxCalls: полный снимок без попытки получить курсор',async()=>{
  const s=setup();
  const result=await s.snapshot({cursor:true,maxCalls:1});
  assertOps(s,fullRead);
  assert.deepEqual(Array.from(result.rows,rowFields),[full]);
  assert.deepEqual(plain(result.coverage),coverage);
  assert.equal(result.syncState,undefined);
});

test('Проба без Delete с лишней строкой внутри окна не выдаёт курсор',async()=>{
  const s=setup({probeExtra:{...full,id:'foreign',ck:'extra'}});
  await s.restore();
  const before=s.notifications.length;
  assert.equal(await s.refresh(),1);
  assertOps(s,withProbe);
  assert.doesNotMatch(s.requests[3].body,/<m:SyncState>/);
  assertRows(s,full);
  assertNoCursor(s);
  assert.deepEqual(s.notifications.slice(before),['onModifyItem','onLoad']);

  const published=s.notifications.length,cached=s.readCache();
  await assert.rejects(s.refresh(),{code:'NoPublication'});
  assertOps(s,[...withProbe,'GetFolder','FindItem','SyncFolderItems']);
  assert.doesNotMatch(s.requests[6].body,/<m:SyncState>/);
  assertRows(s,full);
  assertNoCursor(s);
  assert.deepEqual(s.readCache(),cached);
  assert.deepEqual(s.notifications.slice(published),[]);
});
