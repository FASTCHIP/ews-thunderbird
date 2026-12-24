'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const xpiDir=process.env.EWS_SERIES_XPI_DIR;
if(xpiDir!==undefined)assert.ok(xpiDir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const files=xpiDir?[require('node:path').join(xpiDir,'api.js')]:
 ['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api'].map(name=>`xpi/${name}.js`);
const scripts=files.map(filename=>[readFileSync(filename,'utf8'),{filename}]);
const {EWS_OLD_DIR:oldDir,EWS_NEW_DIR:newDir}=process.env;
const local=oldDir===undefined&&newDir===undefined;
assert.ok(local||(oldDir?.trim()&&newDir?.trim()),'Нужны оба каталога: EWS_OLD_DIR и EWS_NEW_DIR');

function upgradeScripts(dir){
 const filename=require('node:path').join(dir??xpiDir??'xpi','api.js');
 const source=readFileSync(filename,'utf8');
 // Только в локальном прогоне встраиваем помощники из исходников.
 if(!local||xpiDir!==undefined)assert.ok(!source.includes('/* @ews:static-helpers */'),'В XPI ожидается собранный api.js');
 return [[local&&xpiDir===undefined?source.replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
 ].map(name=>readFileSync(`xpi/${name}.js`,'utf8')).join('\n;\n')):source,{filename}]];
}

// OrganizerWire закрыт внутри фабрики. Только для прямой проверки ACK открываем его
// в отдельной VM; контроллер и транспорт исполняют исходный api.js без изменений.
function ackWire(globals){
 const [[source,options]]=scripts,anchor='return {Ews,OrganizerController,';
 assert.equal(source.split(anchor).length,2);
 const probe=vm.createContext({...globals});
 vm.runInContext(source.replace(anchor,'return {OrganizerWire,Ews,OrganizerController,'),probe,options);
 return probe.makeEwsRuntime(URL).OrganizerWire;
}
const owner='owner@example.invalid',guest='guest@example.invalid',room='room@example.invalid';
const master='master',occ='occ',calendar='calendar',uid='series-uid';
const start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const old={subject:'Старая тема',location:'Старый зал'},next={subject:'Тема & <2>',location:'Зал & 2'};
const silent='SendToNone',uncertain={code:'OrganizerUncertain'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const plain=x=>JSON.parse(JSON.stringify(x));
const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null,
 getElementsByTagNameNS(ns,tag){return this.children.flatMap(n=>[
  ...(n.namespaceURI===ns&&n.localName===tag?[n]:[]),...n.getElementsByTagNameNS(ns,tag)]);}});
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const reply=(op,fields,code='NoError')=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
 M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode',code),...fields],{ResponseClass:code==='NoError'?'Success':'Error'})])
])])])});
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
const attendees=(group,email)=>T(group,[T('Attendee',[mailbox(email)])]);
function item(id,d){
 const extra=id===master?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate','2030-07-01')])])]:
  [T('SeriesId',[],{Id:d.seriesId??master}),T('RecurrenceId',start)];
 const fields={UID:d.uid,Subject:d.subject,Location:d.location,Start:start,End:end,CalendarItemType:d.type,
  IsAllDayEvent:'false',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:d.ck}),T('ParentFolderId',[],{Id:d.folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),...extra,T('Organizer',[mailbox(d.org)]),
  attendees('RequiredAttendees',d.guest),attendees('Resources',room),T('EffectiveRights',[T('Modify',String(d.modify))])]);
}
function ack({id=master,ck='ck2',count='0'}={}){
 return reply('UpdateItem',[M('Items',[T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:ck})])]),
  ...(count===null?[]:[M('ConflictResults',[T('Count',count)])])]);
}
function setup(runtime=scripts,restored){
 const requests=[],trace=[],responses=new Map(),posts=[],attempts=[];
 const sibling={[hash('other-change')]:{state:'pending',orgOp:'change',item:'other',at:Date.now()},
  [hash('other-occurrence')]:{state:'pending',orgOp:'occChange',item:'other-occ',sig:hash('occ-sig'),at:Date.now()}};
 const b={key:'binding',hash:hash('mailbox'),ready:true,gen:1,email:owner,url:'https://ews.example.invalid/EWS/Exchange.asmx',
  c:{getProperty:()=>null},rows:[{id:occ,a:start,title:old.subject,organizer:{address:owner},guests:[{address:guest}]}]};
 let saved={version:1,owner:b.hash,entries:structuredClone(sibling)},tokens=0;
 const d={...old,type:'RecurringMaster',uid,ck:'ck1',folder:calendar,org:owner,guest,modify:true};
 const selected={...d,type:'Occurrence',guest:'occ-guest@example.invalid'};
 const settings={principal:calendar,version:'140.0',update:()=>{Object.assign(d,next,{ck:'ck2'});return ack();}};
 const window={AbortController,TextEncoder,TextDecoder,fetch:async(url,{headers,method,body})=>{
  assert.equal(url,b.url);assert.equal(method,'POST');
  const op=headers.SOAPAction.split('/').at(-1).slice(0,-1),token=String(requests.push(op));
  let response;
  if(op==='GetFolder'){
   const folder=body.includes(owner)?settings.principal:calendar;
   response=reply(op,[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])]);
  }else if(op==='GetItem'){
   const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(body)?.[1];
   assert.ok(id===master||id===occ);trace.push(`read:${id}`);
   response=reply(op,[M('Items',[item(id,id===master?d:selected)])]);
  }else{
   assert.equal(op,'UpdateItem');posts.push(body);trace.push('post');
   attempts.push(structuredClone(saved.entries));response=settings.update();
  }
  responses.set(token,response);let sent=false;
  return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
   if(sent)return {done:true};sent=true;return {done:false,value:new TextEncoder().encode(token)};
  }})}};
 }};
 const services={appinfo:{version:settings.version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},wm:{getMostRecentWindow:()=>window}};
 class ExtensionError extends Error{}
 const globals={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
  Services:services,PathUtils:{join:(...parts)=>parts.join('/')},IOUtils:{exists:async()=>true,stat:async()=>({size:1}),
   readJSON:async()=>structuredClone(saved),write:async(_path,data)=>{saved=JSON.parse(new TextDecoder().decode(data));trace.push('journal');}}};
 const reads=[],writes=[];
 if(restored){
  b.rows=[];Object.assign(d,restored.d);Object.assign(selected,restored.selected);
 }
 return boot(b);
 function boot(b){
 const env=vm.createContext({...globals});
 for(const [source,options] of runtime)vm.runInContext(source,env,options);
 const {Ews,OccurrenceController}=xpiDir||runtime!==scripts?env.makeEwsRuntime(URL):env;
 const api=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'cache',initPromise:Promise.resolve()});
 if(runtime!==scripts){
  const path=api.journalFile(b);
  const disk=restored?new Map([[restored.path,Buffer.from(restored.bytes)]]):new Map([[path,Buffer.from(JSON.stringify(saved))]]);
  if(restored)assert.equal(path,restored.path);
  env.IOUtils={exists:async p=>disk.has(p),stat:async p=>({size:disk.get(p).length}),
   readJSON:async p=>{
    const bytes=disk.get(p);reads.push({path:p,bytes:Buffer.from(bytes)});
    saved=JSON.parse(bytes);return structuredClone(saved);
   },
   write:async(p,data)=>{
    const bytes=Buffer.from(data);writes.push({path:p,bytes});disk.set(p,bytes);
    saved=JSON.parse(disk.get(path));trace.push('journal');
   }};
 }
 const ctl=api.meet=new OccurrenceController({binding:()=>b,offline:()=>false,ownerStillMatches:()=>true,
  uuid:()=>String(++tokens),hash,credentials:async()=>null,parser:()=>({parseFromString:token=>responses.get(token)}),
  call:(...args)=>api.call(...args),refresh:()=>{},readJournal:b=>api.readJournal(b),saveJournal:(...a)=>api.saveJournal(...a)});
 const alias=ctl.guardKey(b,master);
 const stamp=async()=>ctl.versionStamp(b,await ctl.orgDetail(await ctl.io(b.key),master));
 const preview=async(input={...next,audience:silent},id=master)=>ctl.orgMasterPreview(b.key,id,await stamp(),input);
 return {ctl,b,d,selected,alias,settings,requests,trace,posts,attempts,stamp,preview,Ews,api,services,sibling,reads,writes,
  restart(){responses.clear();return boot({...b,rows:[]});},
  get OrganizerWire(){return xpiDir?ackWire(globals):env.OrganizerWire;},
  pending:()=>saved.entries[alias],entries:()=>saved.entries,recover:()=>ctl.orgRecover(b.key,master),
  fill(){for(let i=Object.keys(saved.entries).length;i<4096;i++)saved.entries[hash('filled'+i)]={state:'pending',at:Date.now()};},
  unchangedSiblings(){for(const [k,v] of Object.entries(sibling))assert.deepEqual(saved.entries[k],v);}};
 }
}

const envelope='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
const subjectXml='<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>Тема &amp; &lt;2&gt;</t:Subject></t:CalendarItem></t:SetItemField>';
const locationXml='<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>Зал &amp; 2</t:Location></t:CalendarItem></t:SetItemField>';
for(const [audience,change,fields] of [
 [silent,{subject:next.subject},subjectXml],
 ['SendToAllAndSaveCopy',{location:next.location},locationXml],
 ['SendToAllAndSaveCopy',next,subjectXml+locationXml],
])test(`мастер: один UpdateItem, точный SOAP и журнал до POST (${audience})`,async()=>{
 const h=setup(),values={...old,...change};
 h.settings.update=()=>{Object.assign(h.d,values,{ck:'ck2'});return ack();};
 const view=await h.preview({...change,audience},occ);
 assert.deepEqual(plain(view.old),old);assert.deepEqual(plain(view.values),values);
 assert.deepEqual(plain(view.att),[{role:'Required',email:guest},{role:'Resource',email:room}]);
 assert.equal(view.kind,'masterChange');assert.equal(view.id,master);assert.equal(view.series,true);assert.equal(view.audience,audience);
 assert.deepEqual(h.posts,[]);assert.deepEqual(h.entries(),h.sibling);
 // Представление не может изменить сохранённое намерение.
 view.values.subject='Подмена';view.audience='SendToNone';
 h.trace.length=0;
 assert.deepEqual(plain(await h.ctl.confirm(view.token)),{accepted:true,verified:true,duplicate:false});
 assert.deepEqual(h.posts,[envelope+`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${audience}"><m:ItemChanges><t:ItemChange><t:ItemId Id="master" ChangeKey="ck1"/><t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>`]);
 const record=h.attempts[0][h.alias];assert.equal(record.orgOp,'masterChange');assert.equal(record.state,'pending');
 assert.equal(record.item,master);assert.equal(record.ack,false);
 assert.deepEqual(h.trace,['read:master','journal','post','journal','read:master','journal']);
 assert.equal(h.pending(),undefined);assert.equal(h.entries()[record.sig].verified,true);
 await assert.rejects(h.ctl.confirm(view.token),{code:'PreviewExpired'});assert.equal(h.posts.length,1);
 h.unchangedSiblings();
});

test('предпросмотр: устаревший штамп, нет прав, нет изменений или явной аудитории',async()=>{
 const h=setup(),stamp=await h.stamp();h.d.ck='ck2';
 await assert.rejects(h.ctl.orgMasterPreview(h.b.key,master,stamp,{...next,audience:silent}),{code:'Stale'});
 await assert.rejects(h.preview({...old,audience:silent}),{code:'NoChange'});
 await assert.rejects(h.preview(next),{code:'InvalidAudience'});
 h.d.modify=false;
 await assert.rejects(h.preview(),{code:'OrganizerRights'});
 assert.equal(h.ctl.previews.size,0);assert.deepEqual(h.posts,[]);assert.deepEqual(h.entries(),h.sibling);
});
for(const [name,mutate,code] of [
 ['изменившийся штамп без смены ChangeKey',h=>{h.d.subject='Чужая правка';},'Stale'],
 ['изменившийся ChangeKey',h=>{h.d.ck='stale';},'Stale'],
 ['чужой principal',h=>{h.settings.principal='different-calendar';},'WrongPrincipal'],
 ['чужой организатор',h=>{h.d.org='other@example.invalid';},'NotOrganizer'],
 ['журнал заполнен',h=>h.fill(),'JournalFull'],
])test(`подтверждение: ${name}, без UpdateItem`,async()=>{
 const h=setup(),v=await h.preview();mutate(h);
 await assert.rejects(h.ctl.confirm(v.token),{code});assert.deepEqual(h.posts,[]);
 assert.equal(h.pending(),undefined);h.unchangedSiblings();
});
for(const [code,visible] of [
 ['ErrorIrresolvableConflict','Stale'],['ErrorChangeKeyRequired','Stale'],['ErrorInvalidChangeKey','Stale'],
 ['ErrorItemNotFound','Stale'],['ErrorAccessDenied','OrganizerRights'],['ErrorInvalidPropertyRequest','ErrorInvalidPropertyRequest'],
])test(`${code}: отказ снимает только ожидание команды`,async()=>{
 const h=setup();h.settings.update=()=>reply('UpdateItem',[],code);
 await assert.rejects(h.ctl.confirm((await h.preview()).token),{code:visible});
 assert.equal(h.posts.length,1);assert.deepEqual(h.entries(),h.sibling);
});
for(const [name,bad] of [
 ['чужой Id',{id:'other'}],['без ChangeKey',{ck:null}],['нет Count',{count:null}],['есть конфликт',{count:'1'}],
])test(`некорректный ACK (${name}) оставляет ожидание`,async()=>{
 const h=setup(),response=ack(bad);h.settings.update=()=>response;
 const wire=h.OrganizerWire;
 assert.throws(()=>wire.masterAck({parseFromString:()=>response},'',master),{code:'InvalidResponse'});
 await assert.rejects(h.ctl.confirm((await h.preview()).token),uncertain);
 assert.equal(h.posts.length,1);assert.equal(h.pending().ack,false);h.unchangedSiblings();
});
for(const [name,patch] of [
 ['не тот subject',{subject:old.subject}],['не тот location',{location:old.location}],['тот же ChangeKey',{ck:'ck1'}],
 ['нет ChangeKey',{ck:null}],['чужая папка',{folder:'other'}],['чужой организатор',{org:'other@example.invalid'}],['другой UID',{uid:'other'}],
])test(`сверка после ACK: ${name} не доказывает успех`,async()=>{
 const h=setup();h.settings.update=()=>{Object.assign(h.d,next,{ck:'ck2'},patch);return ack();};
 await assert.rejects(h.ctl.confirm((await h.preview()).token),uncertain);
 assert.equal(h.posts.length,1);assert.equal(h.pending().ack,true);h.unchangedSiblings();
 Object.assign(h.d,next,{ck:'ck2',folder:calendar,org:owner,uid});
 assert.deepEqual(plain(await h.recover()),{verified:true,kind:'masterChange'});
 assert.equal(h.posts.length,1);assert.equal(h.pending(),undefined);h.unchangedSiblings();
});

test('таймаут: повтор заблокирован до свежего чтения неизменённого оригинала',async()=>{
 const h=setup(),first=await h.preview(),queued=await h.preview();
 h.settings.update=()=>{throw new h.Ews.Fault('Timeout');};
 await assert.rejects(h.ctl.confirm(first.token),uncertain);
 const pending=structuredClone(h.pending());assert.equal(pending.ack,false);
 assert.ok((await h.ctl.orgList(h.b.key)).pending.some(p=>p.kind==='masterChange'&&p.id===master));
 await assert.rejects(h.ctl.confirm(queued.token),uncertain);
 await assert.rejects(h.preview(),uncertain);
 assert.equal(h.posts.length,1);assert.deepEqual(h.pending(),pending);
 for(const patch of [{ck:'ck2'}, {...next,ck:'ck2'}, {location:next.location}, {guest:'changed@example.invalid'}]){
  Object.assign(h.d,old,{ck:'ck1',guest},patch);
  await assert.rejects(h.recover(),uncertain);
  assert.equal(h.posts.length,1);assert.deepEqual(h.pending(),pending);
 }
 Object.assign(h.d,old,{ck:'ck1',guest});h.trace.length=0;
 assert.deepEqual(plain(await h.recover()),{applied:false,retry:true});
 assert.deepEqual(h.trace,['read:master','journal']);assert.equal(h.posts.length,1);
 assert.deepEqual(h.entries(),h.sibling);
 h.settings.update=()=>{Object.assign(h.d,next,{ck:'ck2'});return ack();};
 const retry=await h.preview();assert.equal(h.posts.length,1);
 assert.equal((await h.ctl.confirm(retry.token)).verified,true);assert.equal(h.posts.length,2);h.unchangedSiblings();
});

async function lostResponse(h,audience){
 const selected=structuredClone(h.selected),before=structuredClone(h.d);
 const input={...next,audience},stamp=await h.stamp();
 const view=await h.ctl.orgMasterPreview(h.b.key,occ,stamp,input);
 assert.equal(view.id,master);assert.equal(view.audience,audience);
 assert.deepEqual(h.entries(),h.sibling);assert.deepEqual(h.posts,[]);
 h.settings.update=()=>{
  Object.assign(h.d,next,{ck:'ck2'});
  throw new h.Ews.Fault('Timeout');
 };
 h.trace.length=0;
 await assert.rejects(h.ctl.confirm(view.token),uncertain);
 assert.deepEqual(h.trace,['read:master','journal','post']);
 assert.deepEqual(h.posts,[envelope+`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${audience}"><m:ItemChanges><t:ItemChange><t:ItemId Id="master" ChangeKey="ck1"/><t:Updates>${subjectXml}${locationXml}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>`]);
 const record=h.attempts[0][h.alias];
 assert.equal(record.state,'pending');assert.equal(record.orgOp,'masterChange');
 assert.equal(record.item,master);assert.equal(record.ack,false);
 assert.equal(record.ck,'ck1');assert.equal(record.oldStamp,stamp);
 assert.equal(record.expected,hash(JSON.stringify([next.subject,next.location])));
 assert.equal(record.sig,hash(JSON.stringify(['org-master-v1',stamp,next,audience])));
 assert.deepEqual(h.attempts,[{...h.sibling,[h.alias]:record}]);
 assert.deepEqual(h.entries(),h.attempts[0]);
 const applied={...before,...next,ck:'ck2'};
 assert.deepEqual(h.d,applied);assert.deepEqual(h.selected,selected);
 return {view,input,applied,selected};
}

for(const audience of [silent,'SendToAllAndSaveCopy'])test(`потеря ответа после правки мастера: без ACK после перезапуска только чтение (${audience})`,async()=>{
 const h=setup(),{view,input,applied,selected}=await lostResponse(h,audience);
 const cold=h.restart();
 assert.notEqual(cold.api,h.api);assert.notEqual(cold.ctl,h.ctl);
 assert.equal(cold.ctl.previews.size,0);assert.deepEqual(cold.b.rows,[]);
 const offset=cold.requests.length;cold.trace.length=0;
 // Совпадение полей и новый ChangeKey не подтверждают доставку команды.
 await assert.rejects(cold.recover(),uncertain);
 assert.deepEqual(cold.trace,['read:master']);
 assert.deepEqual(cold.entries(),h.attempts[0]);
 await assert.rejects(cold.ctl.confirm(view.token),{code:'PreviewExpired'});
 // Без строки календаря экземпляр недоступен; проверяем блокировку и напрямую по мастеру.
 await assert.rejects(cold.preview(input,occ),{code:'NotOrganizer'});
 await assert.rejects(cold.preview(input,master),uncertain);
 assert.ok(cold.requests.slice(offset).every(op=>op==='GetFolder'||op==='GetItem'));
 assert.equal(cold.requests.filter(op=>op==='UpdateItem').length,1);
 assert.equal(cold.posts.length,1);assert.ok(!cold.trace.includes('journal'));
 assert.deepEqual(cold.entries(),h.attempts[0]);
 assert.deepEqual(cold.d,applied);assert.deepEqual(cold.selected,selected);
});

for(const audience of [silent,'SendToAllAndSaveCopy'])test(`журнал мастера: ${local?(xpiDir?'одна распаковка':'исходники'):'две распаковки'}, потеря ответа после применения (${audience})`,async()=>{
 const h=setup(upgradeScripts(oldDir));
 const {view,input,applied,selected}=await lostResponse(h,audience);
 assert.equal(h.writes.length,1);
 const [{path,bytes}]=h.writes;
 assert.equal(path,h.api.journalFile(h.b));
 assert.deepEqual(JSON.parse(bytes),{version:1,owner:h.b.hash,entries:h.attempts[0]});

 // Переносим только прежнее имя и байты журнала и состояние синтетического сервера.
 const cold=setup(upgradeScripts(newDir),{path,bytes,d:applied,selected});
 assert.equal(cold.api.journalFile(cold.b),path);assert.equal(cold.alias,h.alias);
 assert.deepEqual(cold.b.rows,[]);assert.equal(cold.ctl.previews.size,0);
 const list=await cold.ctl.orgList(cold.b.key);
 assert.deepEqual(cold.reads[0],{path,bytes});assert.deepEqual(cold.requests,[]);
 assert.ok(list.pending.some(p=>p.id===master&&p.kind==='masterChange'&&p.ack===false));
 await assert.rejects(cold.ctl.confirm(view.token),{code:'PreviewExpired'});
 await assert.rejects(cold.recover(),uncertain);
 assert.deepEqual(cold.trace,['read:master']);
 await assert.rejects(cold.preview(input,occ),{code:'NotOrganizer'});
 await assert.rejects(cold.preview(input,master),uncertain);
 assert.ok(cold.requests.every(op=>op==='GetFolder'||op==='GetItem'));
 assert.deepEqual(cold.posts,[]);assert.deepEqual(cold.writes,[]);
 assert.deepEqual(cold.entries(),h.attempts[0]);
 assert.deepEqual(cold.d,applied);assert.deepEqual(cold.selected,selected);
});

test('TB163: подтверждение через API и транспортный барьер дают ноль UpdateItem',async()=>{
 const h=setup(),v=await h.preview(),transportProbe=await h.preview();h.services.appinfo.version='163.0';
 const count=h.requests.length;
 await assert.rejects(h.api.meetCall('confirm',v.token),/^Error: В Thunderbird 163 запись в Exchange отключена:/);
 assert.equal(h.requests.length,count);assert.ok(h.ctl.previews.has(v.token));
 // Даже обход API не обходит штатный запрет в api.call.
 await assert.rejects(h.ctl.confirm(transportProbe.token),{code:'Unavailable'});
 assert.equal(h.requests.filter(op=>op==='UpdateItem').length,0);assert.deepEqual(h.posts,[]);
 assert.deepEqual(h.entries(),h.sibling);
});
