'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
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
function setup(){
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
 const env=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
  Services:services,PathUtils:{join:(...parts)=>parts.join('/')},IOUtils:{exists:async()=>true,stat:async()=>({size:1}),
   readJSON:async()=>structuredClone(saved),write:async(_path,data)=>{saved=JSON.parse(new TextDecoder().decode(data));trace.push('journal');}}});
 for(const [source,options] of scripts)vm.runInContext(source,env,options);
 const api=Object.assign(new env.ewsReader(),{E:env.Ews,cacheDir:'cache',initPromise:Promise.resolve()});
 const ctl=api.meet=new env.OccurrenceController({binding:()=>b,offline:()=>false,ownerStillMatches:()=>true,
  uuid:()=>String(++tokens),hash,credentials:async()=>null,parser:()=>({parseFromString:token=>responses.get(token)}),
  call:(...args)=>api.call(...args),refresh:()=>{},readJournal:b=>api.readJournal(b),saveJournal:(...a)=>api.saveJournal(...a)});
 const alias=ctl.guardKey(b,master);
 const stamp=async()=>ctl.versionStamp(b,await ctl.orgDetail(await ctl.io(b.key),master));
 const preview=async(input={...next,audience:silent},id=master)=>ctl.orgMasterPreview(b.key,id,await stamp(),input);
 return {ctl,b,d,selected,alias,settings,requests,trace,posts,attempts,stamp,preview,env,api,services,sibling,
  pending:()=>saved.entries[alias],entries:()=>saved.entries,recover:()=>ctl.orgRecover(b.key,master),
  fill(){for(let i=Object.keys(saved.entries).length;i<4096;i++)saved.entries[hash('filled'+i)]={state:'pending',at:Date.now()};},
  unchangedSiblings(){for(const [k,v] of Object.entries(sibling))assert.deepEqual(saved.entries[k],v);}};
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
 assert.throws(()=>h.env.OrganizerWire.masterAck({parseFromString:()=>response},'',master),{code:'InvalidResponse'});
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
 h.settings.update=()=>{throw new h.env.Ews.Fault('Timeout');};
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
