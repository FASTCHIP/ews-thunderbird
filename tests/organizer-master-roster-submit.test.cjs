'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','roster-wire','organizer-wire','meeting-controller','organizer-controller','api']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const [owner,anna,ben,carl,eve,north,south]=['owner','anna','ben','carl','eve','north','south'].map(n=>`${n}@dept.invalid`);
const id='series-master',calendar='owned-calendar',uid='series-uid';
const before={required:[anna,ben],optional:[carl],resources:[north]};
const changed={required:[eve,ben,anna],optional:[],resources:[south]};
const moved={required:[ben],optional:[carl,anna],resources:[north]};
const old={subject:'Старая тема',location:'Старый зал'},next={subject:'Тема & <2>',location:''};
const kind='masterRosterChange',uncertain={code:'OrganizerUncertain'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const plain=x=>JSON.parse(JSON.stringify(x));
const element=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null,
 getElementsByTagNameNS(ns,tag){return this.children.flatMap(n=>[
  ...(n.namespaceURI===ns&&n.localName===tag?[n]:[]),...n.getElementsByTagNameNS(ns,tag)]);}});
const T=element('http://schemas.microsoft.com/exchange/services/2006/types');
const M=element('http://schemas.microsoft.com/exchange/services/2006/messages');
const S=element('http://schemas.xmlsoap.org/soap/envelope/');
const reply=(op,fields,code='NoError')=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
 M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode',code),...fields],{ResponseClass:code==='NoError'?'Success':'Error'})])
])])])});
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
const groups={required:'RequiredAttendees',optional:'OptionalAttendees',resources:'Resources'};
function item(d){
 const fields={UID:d.uid,Subject:d.subject,Location:d.location,Start:'2030-07-01T13:00:00Z',End:'2030-07-01T14:00:00Z',
  CalendarItemType:'RecurringMaster',IsAllDayEvent:'false',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',
  MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:d.ck}),T('ParentFolderId',[],{Id:d.folder}),
  ...Object.entries(fields).filter(([k,v])=>k!=='Location'||v!=='').map(([k,v])=>T(k,v)),T('Organizer',[mailbox(d.org)]),
  ...Object.entries(groups).filter(([key])=>d.members[key].length).map(([key,tag])=>T(tag,[
   ...d.members[key].map(email=>T('Attendee',[mailbox(email)])),...(d.incomplete&&key==='optional'?[T('Unknown')]:[])])),
  T('EffectiveRights',[T('Modify','true')])]);
}
const ack=()=>reply('UpdateItem',[M('Items',[T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:'ck2'})])]),
 M('ConflictResults',[T('Count','0')])]);

function setup({original=old}={}){
 const calls=[],writes=[],trace=[],posts=[],responses=new Map(),atPost=[];
 const sibling={[hash('other-change')]:{state:'pending',orgOp:'change',item:'other',at:Date.now()},
  [hash('other-occurrence')]:{state:'pending',orgOp:'occChange',item:'occ',sig:hash('occ-sig'),at:Date.now()}};
 const b={key:'binding',hash:hash('mailbox'),ready:true,gen:1,email:owner,url:'https://ews.example.invalid/EWS/Exchange.asmx',
  c:{getProperty:()=>null},rows:[]};
 let saved={version:1,owner:b.hash,entries:structuredClone(sibling)},tokens=0;
 const d={...original,uid,ck:'ck1',folder:calendar,org:owner,members:before};
 const apply=(members=changed,values=original)=>Object.assign(d,values,{members,ck:'ck2'});
 const settings={principal:calendar,update:()=>{apply();return ack();}};
 const window={AbortController,TextEncoder,TextDecoder,fetch:async(url,{headers,method,body})=>{
  assert.equal(url,b.url);assert.equal(method,'POST');
  const op=headers.SOAPAction.split('/').at(-1).slice(0,-1),token=String(calls.push(op));
  let response;
  if(op==='GetFolder'){
   const folder=body.includes(owner)?settings.principal:calendar;
   response=reply(op,[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])]);
  }else if(op==='GetItem'){
   assert.ok(body.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
   trace.push('read:master');response=reply(op,[M('Items',[item(d)])]);
  }else{
   assert.equal(op,'UpdateItem');posts.push(body);trace.push('post');
   atPost.push(structuredClone(saved.entries));response=settings.update();
  }
  responses.set(token,response);let sent=false;
  return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
   if(sent)return {done:true};sent=true;return {done:false,value:new TextEncoder().encode(token)};
  }})}};
 }};
 const services={appinfo:{version:'140.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},wm:{getMostRecentWindow:()=>window}};
 class ExtensionError extends Error{}
 const env=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
  Services:services,PathUtils:{join:(...parts)=>parts.join('/')},IOUtils:{exists:async()=>true,stat:async()=>({size:1}),
   readJSON:async()=>structuredClone(saved),write:async(_path,data)=>{
    saved=JSON.parse(new TextDecoder().decode(data));writes.push(structuredClone(saved.entries));trace.push('journal');
   }}});
 for(const [source,options] of scripts)vm.runInContext(source,env,options);
 const api=Object.assign(new env.ewsReader(),{E:env.Ews,cacheDir:'cache',initPromise:Promise.resolve()});
 const ctl=api.meet=new env.OrganizerController({binding:()=>b,offline:()=>false,ownerStillMatches:()=>true,
  uuid:()=>String(++tokens),hash,credentials:async()=>null,parser:()=>({parseFromString:token=>responses.get(token)}),
  call:(...args)=>api.call(...args),refresh:()=>{},readJournal:b=>api.readJournal(b),saveJournal:(...a)=>api.saveJournal(...a)});
 const alias=hash(JSON.stringify(['org-lock-v1',b.key,id]));
 const prepare=async(input={members:changed})=>{
  const ctx=await ctl.previewIO(b.key),p=ctl.orgMasterRosterPropose(ctx,await ctl.orgDetail(ctx,id),input);
  return ctl.remember({...p,key:b.key,binding:b,bindingGen:ctx.bindingGen},{}).token;
 };
 return {ctl,api,env,services,b,d,apply,alias,settings,calls,writes,trace,posts,atPost,prepare,sibling,
  confirm:token=>ctl.confirm(token),pending:()=>saved.entries[alias],entries:()=>saved.entries,recover:()=>ctl.orgRecover(b.key,id),
  unchangedSiblings(entries=saved.entries){for(const [k,v] of Object.entries(sibling))assert.deepEqual(entries[k],v);}};
}

const envelope='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
const marker='<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbOrganizerChange" PropertyType="String"/>';
const attendeeXml=email=>`<t:Attendee><t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox></t:Attendee>`;
const changedXml='<t:AppendToItemField><t:FieldURI FieldURI="calendar:RequiredAttendees"/><t:CalendarItem><t:RequiredAttendees>'+attendeeXml(eve)+'</t:RequiredAttendees></t:CalendarItem></t:AppendToItemField>'+
 '<t:DeleteItemField><t:FieldURI FieldURI="calendar:OptionalAttendees"/></t:DeleteItemField>'+
 '<t:SetItemField><t:FieldURI FieldURI="calendar:Resources"/><t:CalendarItem><t:Resources>'+attendeeXml(south)+'</t:Resources></t:CalendarItem></t:SetItemField>';
const movedXml='<t:SetItemField><t:FieldURI FieldURI="calendar:RequiredAttendees"/><t:CalendarItem><t:RequiredAttendees>'+attendeeXml(ben)+'</t:RequiredAttendees></t:CalendarItem></t:SetItemField>'+
 '<t:AppendToItemField><t:FieldURI FieldURI="calendar:OptionalAttendees"/><t:CalendarItem><t:OptionalAttendees>'+attendeeXml(anna)+'</t:OptionalAttendees></t:CalendarItem></t:AppendToItemField>';
const detailsXml='<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>Тема &amp; &lt;2&gt;</t:Subject></t:CalendarItem></t:SetItemField>'+
 '<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';
const location='Зал & 2';
const locationXml='<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>Зал &amp; 2</t:Location></t:CalendarItem></t:SetItemField>';
for(const [audience,original,input,values,fields] of [
 ['SendToChangedAndSaveCopy',{...old,subject:''},{members:changed},{...old,subject:''},changedXml],
 ['SendToAllAndSaveCopy',old,{members:moved,notifyAll:true,...next},next,detailsXml+movedXml],
 ['SendToAllAndSaveCopy',old,{members:before,notifyAll:true,location},{...old,location},locationXml],
])test(`состав мастера: точный SOAP и журнал перед UpdateItem (${audience}, ${input.location===undefined?'только состав':input.location?'новое место':'состав, тема и очистка места'})`,async()=>{
 const h=setup({original}),token=await h.prepare(input);
 h.settings.update=()=>{h.apply(input.members,values);return ack();};
 assert.deepEqual(h.writes,[]);assert.deepEqual(h.posts,[]);assert.deepEqual(h.entries(),h.sibling);
 h.trace.length=0;
 const confirmation=h.confirm(token);
 await assert.rejects(h.confirm(token),{code:'PreviewExpired'});
 assert.deepEqual(plain(await confirmation),{accepted:true,verified:true,duplicate:false});
 const record=h.atPost[0][h.alias];
 assert.deepEqual({state:record.state,item:record.item,op:record.orgOp,ck:record.ck,ack:record.ack},
  {state:'pending',item:id,op:kind,ck:'ck1',ack:false});
 assert.match(record.sig,/^[a-f0-9]{64}$/);assert.notEqual(record.sig,h.alias);
 assert.deepEqual(h.atPost,[{...h.sibling,[h.alias]:record}]);
 const mark=`<t:SetItemField>${marker}<t:CalendarItem><t:ExtendedProperty>${marker}<t:Value>${record.sig}</t:Value></t:ExtendedProperty></t:CalendarItem></t:SetItemField>`;
 assert.deepEqual(h.posts,[envelope+`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${audience}"><m:ItemChanges><t:ItemChange><t:ItemId Id="${id}" ChangeKey="ck1"/><t:Updates>${fields}${mark}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>`]);
 assert.deepEqual(h.trace,['read:master','journal','post','journal','read:master','journal']);
 assert.equal(h.pending(),undefined);assert.equal(h.entries()[record.sig].verified,true);
 h.writes.forEach(entries=>h.unchangedSiblings(entries));
});

for(const [name,mutate,code] of [
 ['изменившийся штамп без смены ChangeKey',h=>{h.d.members=moved;},'Stale'],
 ['изменившийся ChangeKey',h=>{h.d.ck='foreign-version';},'Stale'],
 ['чужой principal',h=>{h.settings.principal='another-calendar';},'WrongPrincipal'],
 ['чужой организатор',h=>{h.d.org='other@dept.invalid';},'NotOrganizer'],
])test(`состав мастера: ${name}, без записи`,async()=>{
 const h=setup(),token=await h.prepare();mutate(h);
 await assert.rejects(h.confirm(token),{code});
 assert.deepEqual(h.posts,[]);assert.deepEqual(h.writes,[]);assert.deepEqual(h.entries(),h.sibling);
});

for(const [code,visible] of [['ErrorIrresolvableConflict','Stale'],['ErrorStaleObject','Stale'],
 ['ErrorAccessDenied','OrganizerRights'],['ErrorSendAsDenied','OrganizerRights'],['ErrorCalendarIsNotOrganizer','OrganizerRights']])
 test(`${code}: снимается только ожидание состава мастера`,async()=>{
  const h=setup();h.settings.update=()=>reply('UpdateItem',[],code);
  await assert.rejects(h.confirm(await h.prepare()),{code:visible});
  assert.equal(h.posts.length,1);assert.deepEqual(h.entries(),h.sibling);
  h.writes.forEach(entries=>h.unchangedSiblings(entries));
 });

for(const [name,patch] of [
 ['другой состав',{members:before}],['другие роли',{members:{...moved,required:[anna],optional:[ben,carl]}}],
 ['неполный состав',{incomplete:true}],['другая тема',{subject:old.subject}],
 ['другое место',{location:old.location}],['прежний ChangeKey',{ck:'ck1'}],['чужая папка',{folder:'other'}],
 ['чужой организатор',{org:'other@dept.invalid'}],['другой UID',{uid:'other'}],
])test(`состав мастера: ACK и ${name} не подтверждают запись`,async()=>{
 const h=setup(),token=await h.prepare({members:moved,notifyAll:true,...next});
 h.settings.update=()=>{h.apply(moved,next);Object.assign(h.d,patch);return ack();};
 await assert.rejects(h.confirm(token),uncertain);
 assert.equal(h.posts.length,1);assert.equal(h.pending().ack,true);assert.equal(h.entries()[h.pending().sig],undefined);
 h.apply(moved,next);Object.assign(h.d,{folder:calendar,org:owner,uid,incomplete:false});
 assert.deepEqual(plain(await h.recover()),{verified:true,kind});
 assert.equal(h.posts.length,1);assert.equal(h.pending(),undefined);h.unchangedSiblings();
});

for(const failure of ['Network','Timeout'])test(`${failure}: повтор заблокирован до чтения неизменённого оригинала`,async()=>{
 const h=setup(),first=await h.prepare(),queued=await h.prepare();
 h.settings.update=()=>{throw new h.env.Ews.Fault(failure);};
 await assert.rejects(h.confirm(first),uncertain);
 const record=structuredClone(h.pending());assert.equal(record.ack,false);
 assert.ok((await h.ctl.orgList(h.b.key)).pending.some(p=>p.kind===kind&&p.id===id));
 await assert.rejects(h.confirm(first),{code:'PreviewExpired'});
 await assert.rejects(h.confirm(queued),uncertain);
 // Та же блокировка действует и для обычной правки мастера.
 await assert.rejects(h.ctl.orgMasterPreview(h.b.key,id,record.oldStamp,{...next,audience:'SendToAllAndSaveCopy'}),uncertain);
 for(const patch of [{members:moved,ck:'ck1'},{members:before,ck:'ck2'},{members:changed,ck:'ck2'}]){
  Object.assign(h.d,patch);await assert.rejects(h.recover(),uncertain);
  assert.equal(h.posts.length,1);assert.deepEqual(h.pending(),record);
 }
 Object.assign(h.d,{members:before,ck:'ck1'});h.trace.length=0;
 assert.deepEqual(plain(await h.recover()),{applied:false,retry:true});
 assert.deepEqual(h.trace,['read:master','journal']);assert.equal(h.posts.length,1);
 assert.deepEqual(h.entries(),h.sibling);
 h.settings.update=()=>{h.apply();return ack();};
 assert.equal((await h.confirm(await h.prepare())).verified,true);assert.equal(h.posts.length,2);h.unchangedSiblings();
});

test('TB163: подтверждение состава блокируют API и транспорт',async()=>{
 const h=setup(),token=await h.prepare();h.services.appinfo.version='163.0';
 const count=h.calls.length;
 await assert.rejects(h.api.meetCall('confirm',token),/^Error: В Thunderbird 163 запись в Exchange отключена:/);
 assert.equal(h.calls.length,count);assert.deepEqual(h.writes,[]);
 await assert.rejects(h.confirm(token),{code:'Unavailable'});
 assert.deepEqual(h.posts,[]);assert.deepEqual(h.entries(),h.sibling);
});
