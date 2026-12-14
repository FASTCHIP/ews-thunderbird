'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['zones','core','recurrence','meeting-wire','roster-wire','organizer-wire','meeting-controller','organizer-controller','api']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const [owner,anna,ben,carl,eve,room,extra]=['owner','anna','ben','carl','eve','room','extra'].map(n=>`${n}@dept.invalid`);
const id='series-master',folder='owned-calendar',key='binding',ck='master-v1',nextCk='master-v2';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`;
const before={required:[anna,carl],optional:[ben],resources:[room]};
const changed={required:[anna,eve],optional:[ben],resources:[room]};
const moved={required:[anna,ben,eve],optional:[],resources:[room]};
const changedOnly='SendToChangedAndSaveCopy',notifyAll='SendToAllAndSaveCopy';
const changedAudience={mode:changedOnly,added:[eve],removed:[carl],updates:[],silent:[anna,ben,room],moved:[]};
const movedAudience={mode:notifyAll,added:[eve],removed:[carl],updates:[anna,ben,room],silent:[],
 moved:[{email:ben,from:'Optional',to:'Required'}]};
const kind='masterRosterChange',plain=x=>JSON.parse(JSON.stringify(x));
const expired=/Подтверждение уже использовано или истекло/u;
const uncertain=/Результат операции пока не подтверждён.*Проверить без повторной отправки/u;
const groups={required:'RequiredAttendees',optional:'OptionalAttendees',resources:'Resources'};
const writeOps=new Set(['CreateItem','UpdateItem','DeleteItem','SendItem']);

const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
function reply(op,fields,code='NoError'){
 const msg=M(`${op}ResponseMessage`,[M('ResponseCode',code),...fields],{ResponseClass:code==='NoError'?'Success':'Error'});
 return {documentElement:S('Envelope',[S('Body',[M(`${op}Response`,[M('ResponseMessages',[msg])])])])};
}
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
function master(version,members){
 const fields={Subject:'Тема серии',Location:'Зал',Start:start,End:end,UID:'series-uid',
  CalendarItemType:'RecurringMaster',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',
  IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:version}),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),T('Organizer',[mailbox(owner)]),
  ...Object.entries(groups).filter(([k])=>members[k].length).map(([k,tag])=>
   T(tag,members[k].map(email=>T('Attendee',[mailbox(email)])))),
  T('EffectiveRights',[T('Modify','true')]),T('StartTimeZone',[],{Id:'UTC'}),
  T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate',date)])])]);
}

// Заглушка применяет поля из отправленного SOAP, а не из формы или токена.
function applyRoster(xml,members){
 const next=structuredClone(members);
 for(const [,method,tag,body] of xml.matchAll(/<t:(AppendToItemField|SetItemField|DeleteItemField)><t:FieldURI FieldURI="calendar:(RequiredAttendees|OptionalAttendees|Resources)"\s*\/>(.*?)<\/t:\1>/gs)){
  const role=Object.keys(groups).find(k=>groups[k]===tag);
  const emails=[...body.matchAll(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/g)].map(([,email])=>email);
  next[role]=method==='DeleteItemField'?[]:method==='SetItemField'?emails:[...next[role],...emails];
 }
 return next;
}

function setup(transport={}){
 class ExtensionError extends Error{}
 const env=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
  ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
  Services:{appinfo:{version:'140.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}}});
 for(const [source,options] of scripts)vm.runInContext(source,env,options);
 const b={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id,itemType:'RecurringMaster',title:'Тема серии',a:start,organizer:{address:owner},guests:[{address:anna}]}]};
 const calls=[],journalWrites=[],responses=new Map();
 let entries={},tokens=0,version=ck,members=structuredClone(before);
 const ctl=new env.OrganizerController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,hash:x=>createHash('sha256').update(x).digest('hex'),
  uuid:()=>`00000000-0000-4000-8000-${String(++tokens).padStart(12,'0')}`,refresh:()=>{},
  readJournal:async()=>structuredClone(entries),
  saveJournal:async(_b,value)=>{entries=structuredClone(value);journalWrites.push(entries);},
  parser:()=>({parseFromString:token=>responses.get(token)}),
  async call(binding,_auth,op,xml){
   assert.equal(binding,b);
   const call={op,xml},token=String(calls.push(call));
   let response;
   if(op==='GetFolder'){
    response=reply(op,[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])]);
   }else if(op==='GetItem'){
    assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
    call.version=version;
    const roster=structuredClone(members);
    if(version===nextCk)transport.mutateRead?.(roster);
    response=reply(op,[M('Items',[master(version,roster)])]);
   }else if(op==='UpdateItem'){
    members=applyRoster(xml,members);version=nextCk;
    response=transport.failAfterWrite?reply(op,[],'ErrorInternalServerError'):
     reply(op,[M('Items',[T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:version})])]),
      M('ConflictResults',[T('Count','0')])]);
   }else assert.fail(`Неожиданная операция EWS: ${op}`);
   responses.set(token,response);
   return token;
  }});
 const api=Object.assign(new env.ewsReader(),{meet:ctl,initPromise:Promise.resolve()}).getAPI({}).ewsReader;
 return {api,calls,journalWrites,entries:()=>Object.values(entries),
  writes:()=>calls.filter(({op})=>writeOps.has(op)),members:()=>structuredClone(members),
  preview:(stamp,input)=>api.orgMasterRosterPreview(key,id,stamp,input),inspect:()=>api.orgInspect(key,id),
  pending:()=>ctl.orgList(key).then(result=>plain(result.pending)),recover:()=>ctl.orgRecover(key,id)};
}

function assertPreview(h,view,audience,after){
 assert.deepEqual(h.writes(),[]);
 assert.deepEqual(h.journalWrites,[]);
 assert.equal(typeof view.token,'string');
 assert.deepEqual(plain({kind:view.kind,id:view.id,series:view.series,before:view.before,after:view.after}),
  {kind,id,series:true,before,after});
 // Точные списки, без удаления дублей или проверки только по вхождению адреса.
 assert.deepEqual(plain(view.audience),audience);
 assert.deepEqual(plain(view.recipients),[...audience.added,...audience.removed,...audience.updates]);
 assert.deepEqual(plain(view.resources),after.resources);
}
function assertUpdate(h,mode,after){
 assert.deepEqual(h.writes().map(({op})=>op),['UpdateItem']);
 const [{xml}]=h.writes();
 const [tag]=xml.match(/<m:UpdateItem\b[^>]*>/g)??[];
 assert.equal((xml.match(/<m:UpdateItem\b/g)??[]).length,1);
 assert.match(tag,/\sConflictResolution="NeverOverwrite"/);
 assert.ok(tag.includes(` SendMeetingInvitationsOrCancellations="${mode}"`));
 assert.equal((xml.match(/<t:ItemChange>/g)??[]).length,1);
 assert.deepEqual(xml.match(/<t:(?:ItemId|OccurrenceItemId|RecurringMasterItemId)\b[^>]*>/g),
  [`<t:ItemId Id="${id}" ChangeKey="${ck}"/>`]);
 assert.deepEqual(h.members(),after);
}

for(const [name,after,audience] of [
 ['изменение состава по умолчанию',changed,changedAudience],['смена роли с notifyAll',moved,movedAudience],
])test(`подтверждение состава всей серии: ${name}`,async()=>{
 const h=setup(),{stamp}=await h.inspect();
 if(after===moved){
  for(const input of [{members:after},{members:after,notifyAll:false}]){
   await assert.rejects(h.preview(stamp,input),{code:'RosterNotifyAllRequired'});
   assert.deepEqual(h.writes(),[]);
   assert.deepEqual(h.journalWrites,[]);
  }
 }
 const view=await h.preview(stamp,after===moved?{members:after,notifyAll:true}:{members:after});
 assertPreview(h,view,audience,after);
 const from=h.calls.length;
 assert.deepEqual(plain(await h.api.orgMasterConfirm(view.token)),{accepted:true,verified:true,duplicate:false});
 assertUpdate(h,audience.mode,after);
 assert.deepEqual(h.calls.slice(from).filter(({op})=>op==='GetItem'||op==='UpdateItem')
  .map(({op,version})=>version??op),[ck,'UpdateItem',nextCk]);
 const count=h.calls.length;
 await assert.rejects(h.api.orgMasterConfirm(view.token),expired);
 assert.equal(h.calls.length,count);
 assertUpdate(h,audience.mode,after);
});

test('ошибка сервера после применения: ожидание сохраняется, восстановление только читает',async()=>{
 const h=setup({failAfterWrite:true}),{stamp}=await h.inspect();
 const first=await h.preview(stamp,{members:changed}),queued=await h.preview(stamp,{members:changed});
 assertPreview(h,first,changedAudience,changed);
 assertPreview(h,queued,changedAudience,changed);
 await assert.rejects(h.api.orgMasterConfirm(first.token),uncertain);
 assertUpdate(h,changedOnly,changed);
 assert.equal(h.entries().length,1);
 const [record]=h.entries();
 assert.equal(record.state,'pending');
 assert.equal(record.ack,false);
 assert.notEqual(record.verified,true);
 assert.deepEqual((await h.pending()).map(({id,kind,ack})=>({id,kind,ack})),[{id,kind,ack:false}]);
 await assert.rejects(h.api.orgMasterConfirm(first.token),expired);
 await assert.rejects(h.api.orgMasterConfirm(queued.token),uncertain);
 const from=h.calls.length;
 await assert.rejects(h.recover(),{code:'OrganizerUncertain'});
 assert.deepEqual(h.calls.slice(from).map(({op,version})=>[op,version]),
  [['GetFolder',undefined],['GetFolder',undefined],['GetItem',nextCk]]);
 assert.deepEqual(h.entries(),[record]);
 assertUpdate(h,changedOnly,changed);
});

for(const [name,email] of [['лишний адрес',extra],['повторённый адрес',eve]]){
 test(`негативный контроль чтения после ACK: ${name}`,async()=>{
  const transport={mutateRead:roster=>roster.required.push(email)};
  const h=setup(transport),{stamp}=await h.inspect();
  const view=await h.preview(stamp,{members:changed});
  assertPreview(h,view,changedAudience,changed);
  await assert.rejects(h.api.orgMasterConfirm(view.token),uncertain);
  assertUpdate(h,changedOnly,changed);
  assert.deepEqual((await h.pending()).map(({id,kind,ack})=>({id,kind,ack})),[{id,kind,ack:true}]);
  await assert.rejects(h.recover(),{code:'OrganizerUncertain'});
  delete transport.mutateRead;
  assert.deepEqual(plain(await h.recover()),{verified:true,kind});
  assertUpdate(h,changedOnly,changed);
 });
}
