'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const read=name=>readFileSync('xpi/'+name,'utf8');
const source=read('api.js').replace('/* @ews:static-helpers */',()=>[read('core.js'),read('meeting-wire.js')].join('\n'));
const DAY=86400000,NOW=Date.parse('2026-12-12T12:00:00Z'),edge=Math.floor(NOW/DAY)*DAY;
const start=edge-30*DAY,end=edge+366*DAY,folder='calendar',otherFolder='other-calendar';
const key='binding',hash='a'.repeat(64),file='cache/'+hash+'.json';
const journalFile='cache/'+hash+'.sendlog',journal=JSON.stringify({version:1,owner:hash,entries:{}});
const cursor={folder,start,end,syncState:'saved=='};
const nextCursor={...cursor,syncState:'next=='};
const dates={a:'2026-12-12T12:00:00.000Z',b:'2026-12-12T13:00:00.000Z'};
const deleted={id:'deleted',ck:'deleted-1',title:'Удалено на сервере',...dates};
const oldRow={id:'changed',ck:'changed-1',title:'Старая тема',...dates};
const newRow={...oldRow,ck:'changed-2',title:'Новая тема'};
const saved={schema:2,owner:hash,at:NOW-3600000,rows:[deleted,oldRow],sync:cursor,
  coverage:{from:start,to:end,covered:[{from:start,to:end}],complete:true,calls:1}};
const plain=value=>JSON.parse(JSON.stringify(value));
const rowFields=({id,ck,title,a,b})=>({id,ck,title,a,b});
const eventFields=({id,title})=>[id,title];
const oldEvents=[['ews:deleted',deleted.title],['ews:changed',oldRow.title]];
const newEvents=[['ews:changed',newRow.title]];

function setup(actualFolder=folder){
  let now=NOW,id=0,transport,failWrite=false;
  const files=new Map([[file,JSON.stringify(saved)],[journalFile,journal]]),writes=[],requests=[],snapshots=[],fileOps=[],timers=new Map();
  const setTimeout=(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;};
  const clearTimeout=id=>timers.delete(id);
  async function advanceTime(ms){now+=ms;for(const [id,timer] of timers)if(timer.at<=now&&timers.delete(id))timer.fn();await new Promise(resolve=>setImmediate(resolve));}
  const io={
    async stat(path){fileOps.push(['stat',path]);if(!files.has(path))throw Error('NotFound');return {size:Buffer.byteLength(files.get(path))};},
    async readJSON(path){fileOps.push(['read',path]);return JSON.parse(files.get(path));},
    async write(path,bytes){fileOps.push(['write',path]);if(failWrite)throw Error('Ошибка записи');const json=Buffer.from(bytes).toString('utf8');files.set(path,json);writes.push(path);},
    async remove(path){fileOps.push(['remove',path]);files.delete(path);}
  };
  const win={TextEncoder,DOMParser:class{parseFromString(reply){return docs[reply];}}};
  const {Api,Ews,cacheSync}=runInNewContext(source+'\n;({Api:this.ewsReader,...makeEwsRuntime(URL)})',{
    URL,OrganizerController:class{},OccurrenceController:class{},Date:class extends Date{static now(){return now;}},
    IOUtils:io,PathUtils:{join:(...parts)=>parts.join('/')},Services:{io:{offline:false},wm:{getMostRecentWindow:()=>win},
      appinfo:{version:'140.15.0'},vc:{compare:()=>-1}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout,
      CalEvent:class{get icalString(){return JSON.stringify([this.id,this.title]);}setProperty(){}makeImmutable(){}},
      cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  // Подменяем транспорт и XML DOM; разбор изменений, снимок и публикация — реальные.
  const el=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,
    getAttribute:name=>attrs[name]??null,getElementsByTagNameNS:()=>[]});
  const m=(name,children,text)=>el(Ews.m,name,children,{},text);
  const t=(name,children,attrs,text)=>el(Ews.t,name,children,attrs,text);
  const text=(name,value)=>t(name,[],{},value);
  const responseWithCode=(op,code,children)=>{
    const msg=el(Ews.m,op+'ResponseMessage',[m('ResponseCode',[],code),...children],{ResponseClass:code==='NoError'?'Success':'Error'});
    return {documentElement:el(Ews.soap,'Envelope',[el(Ews.soap,'Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
  };
  const response=(op,...children)=>responseWithCode(op,'NoError',children);
  const itemId=()=>t('ItemId',[],{Id:newRow.id,ChangeKey:newRow.ck});
  const item=t('CalendarItem',[itemId(),text('Subject',newRow.title),text('Start',newRow.a),text('End',newRow.b),
    text('CalendarItemType','Single'),text('IsAllDayEvent','false'),text('IsCancelled','false')]);
  const syncPage=(state,changes)=>response('SyncFolderItems',m('SyncState',[],state),
    m('IncludesLastItemInRange',[],'true'),m('Changes',changes));
  const docs={
    GetFolder:response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:actualFolder})])])),
    SyncFolderItems:syncPage('next==',[t('Delete',[t('ItemId',[],{Id:deleted.id})]),t('Update',[item])]),
    probe:response('SyncFolderItems',m('SyncState',[],'partial=='),m('IncludesLastItemInRange',[],'false')),
    coherent:syncPage('next==',[t('Create',[item])]),
    invalid:responseWithCode('SyncFolderItems','ErrorInvalidSyncStateData',[]),
    noChanges:syncPage('final==',[]),
    FindItem:response('FindItem',el(Ews.m,'RootFolder',[t('Items',[t('CalendarItem',[itemId()])])],
      {TotalItemsInView:'1',IncludesLastItemInRange:'true'})),
    GetItem:response('GetItem',m('Items',[item]))
  };
  function open(knownFolder){
    const notifications=[];
    const c={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(name,args){
      notifications.push(name==='onLoad'?[name,events()]:[name,...args.map(eventFields)]);
    }}};
    const events=()=>Object.values(c.mItems).map(eventFields);
    const b={key,hash,folder:knownFolder,email:'alice@example.invalid',auth:'system',rows:[],last:0,backoff:0,ready:true,c};
    const api=Object.assign(Object.create(Api.prototype),{cacheSync,closed:false,bindings:new Map([[key,b]]),cacheQueues:new Map(),cacheDir:'cache',
      E:{...Ews,snapshot(args){snapshots.push(args);return Ews.snapshot(args);}},
      async call(_binding,_auth,op,body){
        requests.push({op,body});
        const reply=await transport?.(op,/<m:SyncState>([^<]+)<\/m:SyncState>/.exec(body)?.[1]);
        if(reply!==undefined)return reply;
        if(op==='SyncFolderItems'&&!body.includes('<m:SyncState>'))return 'probe';
        return op==='SyncFolderItems'&&body.includes('<m:SyncState>next==</m:SyncState>')?'noChanges':op;
      }});
    return {api,b,events,notifications,async restore(){
      const count=requests.length;
      await api.restore(b);
      assert.equal(requests.length,count,'восстановление не обращается к SOAP');
    },async refresh(){
      await api.syncFor(key,true);
      assert.equal(b.status,'Синхронизировано');
    }};
  }
  return {open,files,writes,requests,snapshots,fileOps,timers,advanceTime,readCache:()=>JSON.parse(files.get(file)),advance:()=>{now+=DAY;},
    ops:()=>requests.map(({op})=>op),transport:fn=>{transport=fn;},failWrite:value=>{failWrite=value;},fault:(code,delay)=>new Ews.Fault(code,delay)};
}

async function restoreSaved(r,expectedCursor){
  await r.restore();
  assert.equal(r.b.status,'Последняя копия');
  assert.deepEqual(plain(r.b.rows),saved.rows);
  assert.deepEqual(r.b.sync&&plain(r.b.sync),expectedCursor);
  assert.deepEqual(r.events(),oldEvents);
  assert.deepEqual(r.notifications,[['onAddItem',oldEvents[0]],['onAddItem',oldEvents[1]],['onLoad',oldEvents]]);
  r.notifications.length=0;
}

function assertPublished(r){
  assert.deepEqual(Array.from(r.b.rows,rowFields),[newRow],'в строках осталась только обновлённая встреча');
  assert.deepEqual(r.events(),newEvents);
  assert.deepEqual(r.notifications,[['onDeleteItem',oldEvents[0]],['onModifyItem',newEvents[0],oldEvents[1]],['onLoad',newEvents]]);
}

test('Первый проход после перезапуска: курсор и строки переданы, удаление и изменение опубликованы',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  const previous=r.b.rows;
  await r.refresh();
  assert.equal(s.snapshots.length,1);
  assert.equal(s.snapshots[0].previous,previous);
  assert.deepEqual(plain(s.snapshots[0].previousSync),cursor);
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
  assert.match(s.requests[1].body,/<m:SyncState>saved==<\/m:SyncState>/);
  assertPublished(r);
});

test('После удаления кэш содержит новые строки и курсор; следующий запуск не использует старый курсор',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  await r.refresh();
  assert.deepEqual(s.writes,[file]);
  const cached=s.readCache();
  assert.deepEqual(cached.rows.map(rowFields),[newRow],'удалённой встречи нет в записанном кэше');
  assert.deepEqual(cached.sync,nextCursor);
  assert.deepEqual(plain(r.b.sync),nextCursor);
  r.api.onShutdown(true);

  const restarted=s.open();
  await restarted.restore();
  assert.deepEqual(plain(restarted.b.rows),cached.rows);
  assert.deepEqual(plain(restarted.b.sync),nextCursor);
  assert.deepEqual(restarted.events(),newEvents);
  const previous=restarted.b.rows;
  await restarted.refresh();
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems','GetFolder','SyncFolderItems']);
  assert.equal(s.snapshots[1].previous,previous);
  assert.deepEqual(plain(s.snapshots[1].previousSync),nextCursor);
  assert.match(s.requests[3].body,/<m:SyncState>next==<\/m:SyncState>/);
  assert.doesNotMatch(s.requests[3].body,/saved==/);
  assert.equal(s.readCache().sync.syncState,'final==');
});

for(const [label,actualFolder,knownFolder,shift,candidate] of [
  ['Окно сдвинулось после восстановления',folder,undefined,true,undefined],
  ['Уже известна другая папка',otherFolder,otherFolder,false,undefined],
  ['Другую папку обнаружил GetFolder',otherFolder,undefined,false,cursor]
]){
  test(`${label}: полное чтение отражает удаление, старый курсор не сохраняется`,async()=>{
    const s=setup(actualFolder),r=s.open(knownFolder);
    await restoreSaved(r,knownFolder===otherFolder?undefined:cursor);
    if(shift)s.advance();
    await r.refresh();
    const {previousSync}=s.snapshots[0];
    assert.deepEqual(previousSync&&plain(previousSync),candidate);
    assert.deepEqual(s.ops(),['GetFolder','FindItem','GetItem','SyncFolderItems']);
    for(const {body} of s.requests)assert.doesNotMatch(body,/<m:SyncState>/);
    assertPublished(r);
    assert.equal(r.b.folder,actualFolder);
    assert.equal(r.b.sync,undefined);
    assert.equal(Object.hasOwn(s.readCache(),'sync'),false);
    assert.deepEqual(s.readCache().rows.map(rowFields),[newRow]);
    await r.refresh();
    assert.equal(s.snapshots[1].previousSync,undefined);
    assert.deepEqual(s.ops().slice(4),['GetFolder','FindItem','SyncFolderItems']);
    assert.doesNotMatch(s.requests[6].body,/<m:SyncState>/);
  });
}

test('После clearCache новый запуск не восстанавливает курсор и начинает с полного чтения',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  await r.api.clearCache(key);
  assert.equal(r.b.sync,undefined);
  assert.equal(s.files.has(file),false);
  assert.deepEqual(r.events(),[]);
  r.api.onShutdown(true);

  const restarted=s.open();
  await restarted.restore();
  assert.equal(restarted.b.sync,undefined);
  assert.deepEqual(restarted.b.rows,[]);
  assert.deepEqual(restarted.notifications,[]);
  await restarted.refresh();
  assert.equal(s.snapshots[0].previousSync,undefined);
  assert.deepEqual(s.snapshots[0].previous,[]);
  assert.deepEqual(s.ops(),['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assert.doesNotMatch(s.requests[3].body,/<m:SyncState>/);
  assert.deepEqual(Array.from(restarted.b.rows,rowFields),[newRow]);
  assert.deepEqual(restarted.events(),newEvents);
  assert.deepEqual(restarted.notifications,[['onAddItem',newEvents[0]],['onLoad',newEvents]]);
  assert.equal(Object.hasOwn(s.readCache(),'sync'),false);
});

const recoveryOps=['GetFolder','FindItem','GetItem','SyncFolderItems'];
const readOps=[['stat',file],['read',file]],writeOp=['write',file];
function assertLastCopy(s,r,disk){
  assert.equal(r.b.needsFullSync,true);
  assert.equal(r.b.sync,undefined);
  assert.equal(r.b.last,saved.at);
  assert.deepEqual(plain(r.b.rows),saved.rows);
  assert.deepEqual(plain(r.b.coverage),saved.coverage);
  assert.deepEqual(r.events(),oldEvents);
  assert.deepEqual(r.notifications,[]);
  assert.equal(r.b.publication,undefined);
  assert.deepEqual(s.readCache(),disk);
  assert.equal(s.files.get(journalFile),journal);
}
const {sync:rejected,...previousCopy}=saved;
const marked={...previousCopy,needsFullSync:true};

test('Отказ дельты и GetItem: перезапуск сохраняет старый снимок, но не отправляет отвергнутый курсор',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,rejected);
  s.transport((op,state)=>{
    if(op==='SyncFolderItems'&&state===rejected.syncState)return 'invalid';
    if(op==='GetItem')throw s.fault('InvalidResponse');
  });
  assert.equal(await r.api.syncFor(key,true),undefined);
  const failedOps=['GetFolder','SyncFolderItems','FindItem','GetItem'];
  assert.deepEqual(s.ops(),failedOps);
  assert.match(s.requests[1].body,/<m:SyncState>saved==<\/m:SyncState>/);
  assertLastCopy(s,r,marked);
  assert.deepEqual(s.fileOps,[...readOps,writeOp]);
  r.api.onShutdown(true);

  const restarted=s.open();
  await restoreSaved(restarted,undefined);
  assertLastCopy(s,restarted,marked);
  s.transport((op,state)=>{if(op==='SyncFolderItems'&&state===undefined)return 'coherent';});
  s.failWrite(true);
  assert.equal(await restarted.api.syncFor(key,true),undefined);
  assertLastCopy(s,restarted,marked);
  s.failWrite(false);
  const beforeRecovery=s.fileOps.length;
  await restarted.refresh();
  assert.deepEqual(s.fileOps.slice(beforeRecovery),[writeOp,writeOp],
    'восстановление со сменой строк пишет снимок с маркером и снимает маркер после публикации');
  assertPublished(restarted);
  assert.equal(restarted.b.needsFullSync,undefined);
  assert.equal(Object.hasOwn(s.readCache(),'needsFullSync'),false);
  assert.deepEqual(s.readCache().sync,nextCursor);
  await restarted.refresh();
  assert.deepEqual(s.ops(),[...failedOps,...recoveryOps,...recoveryOps,'GetFolder','SyncFolderItems']);
  for(const {body} of s.requests.slice(failedOps.length,-1))assert.doesNotMatch(body,/<m:SyncState>/);
  assert.match(s.requests.at(-1).body,/<m:SyncState>next==<\/m:SyncState>/);
  assert.deepEqual(s.fileOps,[...readOps,writeOp,...readOps,writeOp,writeOp,writeOp,writeOp]);
  assert.equal(s.files.get(journalFile),journal);
});

test('Отказ публикации и повторной записи после отвергнутой дельты не стирает маркер при перезапуске',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,rejected);
  s.transport((op,state)=>{
    if(op==='SyncFolderItems')return state===rejected.syncState?'invalid':'coherent';
  });
  let failedPublication=false;
  r.b.c.endBatch=()=>{
    failedPublication=true;
    s.failWrite(true);
    throw Error('Ошибка публикации');
  };
  assert.equal(await r.api.syncFor(key,true),undefined);
  assert.equal(failedPublication,true);
  assert.equal(r.b.status,'Не удалось сохранить снимок в профиль');
  assert.equal(r.b.needsFullSync,true);
  assert.equal(r.b.publication,undefined);
  assert.deepEqual(r.events(),oldEvents);
  const failedOps=['GetFolder','SyncFolderItems',...recoveryOps.slice(1)];
  assert.deepEqual(s.ops(),failedOps);
  assert.deepEqual(s.fileOps,[...readOps,writeOp,writeOp,writeOp]);
  assert.deepEqual(s.writes,[file,file]);
  r.api.onShutdown(true);

  const restarted=s.open();
  await restarted.restore();
  assert.equal(restarted.b.needsFullSync,true);
  assert.equal(restarted.b.sync,undefined);
  assert.equal(s.readCache().needsFullSync,true);
  assert.equal(Object.hasOwn(s.readCache(),'sync'),false);
  assert.equal(s.files.get(journalFile),journal);
});

for(const phase of ['дельты','полного чтения'])test(`Перегрузка на этапе ${phase}: повтор только после backoff и без старого курсора`,async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  const delay=30000,backoff=NOW+delay;
  s.transport((op,state)=>{
    if(op==='SyncFolderItems'&&state===cursor.syncState){if(phase==='дельты')throw s.fault('HTTP429',delay);return 'invalid';}
    if(op==='FindItem')throw s.fault('HTTP503',delay);
  });
  await r.api.syncFor(key);
  const failedOps=phase==='дельты'?['GetFolder','SyncFolderItems']:['GetFolder','SyncFolderItems','FindItem'];
  const markerWrites=phase==='дельты'?[writeOp]:[writeOp,writeOp];
  assert.deepEqual(s.ops(),failedOps);
  assertLastCopy(s,r,{...marked,backoff});
  assert.equal(r.b.backoff,backoff);
  assert.equal(s.timers.size,1);
  r.api.onShutdown(true);
  assert.equal(s.timers.size,0);

  const restarted=s.open();
  await restoreSaved(restarted,undefined);
  s.transport(undefined);
  assert.deepEqual(plain(await restarted.api.syncFor(key,true)),{deferred:'backoff'});
  await s.advanceTime(delay-1);
  assert.deepEqual(s.ops(),failedOps);
  await s.advanceTime(1);
  assert.deepEqual(s.ops(),[...failedOps,...recoveryOps]);
  for(const {body} of s.requests.slice(failedOps.length))assert.doesNotMatch(body,/<m:SyncState>/);
  assertPublished(restarted);
  assert.equal(restarted.b.needsFullSync,undefined);
  assert.equal(Object.hasOwn(s.readCache(),'needsFullSync'),false);
  assert.equal(s.timers.size,0);
  assert.deepEqual(s.fileOps,[...readOps,...markerWrites,...readOps,writeOp,writeOp]);
  assert.equal(s.files.get(journalFile),journal);
});

test('Отказ входа при дельте не запускает FindItem до повторного входа',async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  s.transport((op,state)=>{if(op==='SyncFolderItems'&&state)throw s.fault('Authentication');});
  await r.api.syncFor(key);
  assert.deepEqual(plain(await r.api.syncFor(key)),{deferred:'auth'});
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
  assertLastCopy(s,r,marked);
  s.transport(undefined);
  await r.refresh();
  assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems',...recoveryOps]);
  assertPublished(r);
  assert.equal(r.b.authBlocked,false);
  assert.equal(r.b.needsFullSync,undefined);
  assert.deepEqual(s.fileOps,[...readOps,writeOp,writeOp,writeOp]);
  assert.equal(s.files.get(journalFile),journal);
});

for(const replace of [false,true])test(`Отмена дельты: ${replace?'старая привязка не меняет новый снимок':'полное чтение только следующим запросом'}`,async()=>{
  const s=setup(),r=s.open();
  await restoreSaved(r,cursor);
  let entered,rejectDelta;
  const requested=new Promise(resolve=>{entered=resolve;}),pending=new Promise((_,reject)=>{rejectDelta=reject;});
  s.transport((op,state)=>{if(op==='SyncFolderItems'&&state===cursor.syncState){entered();return pending;}});
  const running=r.api.syncFor(key);
  await requested;
  if(replace){
    const replacement=s.open();
    r.api.bindings.set(key,replacement.b);
    await restoreSaved(replacement,cursor);
    rejectDelta(s.fault('Cancelled'));
    await running;
    assert.equal(r.b.needsFullSync,undefined);
    assert.equal(replacement.b.needsFullSync,undefined);
    assert.deepEqual(plain(replacement.b.sync),cursor);
    assert.deepEqual(s.readCache(),saved);
    assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
    assert.deepEqual(s.fileOps,[...readOps,...readOps]);
  }else{
    rejectDelta(s.fault('Cancelled'));
    await running;
    assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems']);
    assertLastCopy(s,r,marked);
    s.transport(undefined);
    await r.refresh();
    assert.deepEqual(s.ops(),['GetFolder','SyncFolderItems',...recoveryOps]);
    assertPublished(r);
    assert.deepEqual(s.fileOps,[...readOps,writeOp,writeOp,writeOp]);
  }
  assert.equal(s.files.get(journalFile),journal);
});
