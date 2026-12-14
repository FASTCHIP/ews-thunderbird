'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const vm=require('node:vm');

const source=name=>readFileSync(`xpi/${name}`,'utf8');
const owner='organizer@dept.invalid',guest='guest@dept.invalid',key='binding',folder='calendar';
const masterId='series-master',rowId='series-occurrence',ck='master-v1';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`;
const subject='Тема серии',oldLocation='Старый зал',audience='SendToNone';
const previewBtn='orgMasterPreviewBtn',confirmBtn='orgMasterConfirmBtn';

function page(){
 const nodes=new Map();
 const element=(attrs={})=>({value:attrs.value??'',textContent:'',hidden:Object.hasOwn(attrs,'hidden'),
  disabled:Object.hasOwn(attrs,'disabled'),dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},
  getAttribute(name){return attrs[name]??null;},setAttribute(name,value){attrs[name]=value;},
  removeAttribute(name){delete attrs[name];},addEventListener(){}});
 for(const [,raw] of source('meetings.html').matchAll(/<[a-z][\w-]*\b([^<>]*)>/gi)){
  const attrs=Object.fromEntries([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.id)nodes.set(attrs.id,element(attrs));
 }
 return {$:id=>nodes.get(id)??null,document:{createElement:()=>element()}};
}

const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
 getAttribute:name=>attrs[name]??null});
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
function reply(op,...children){
 const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),...children],{ResponseClass:'Success'});
 return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
}
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
const itemId=(id,version)=>T('ItemId',[],{Id:id,ChangeKey:version});
function calendarItem(id,version,location){
 const master=id===masterId;
 const fields={Subject:subject,Location:location,Start:start,End:end,UID:'series-uid',
  CalendarItemType:master?'RecurringMaster':'Occurrence',IsMeeting:'true',IsCancelled:'false',
  IsRecurring:'true',IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 const series=master?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
  T('NoEndRecurrence',[T('StartDate',date)])])]:[T('SeriesId',[],{Id:masterId}),T('RecurrenceId',start)];
 return T('CalendarItem',[itemId(id,version),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>T(name,value)),...series,T('StartTimeZone',[],{Id:'UTC'}),
  T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
  T('EffectiveRights',[T('Modify','true')])]);
}

const locationSet=/<t:SetItemField><t:FieldURI FieldURI="calendar:Location"\/><t:CalendarItem><t:Location>([^<]*)<\/t:Location><\/t:CalendarItem><\/t:SetItemField>/;
const locationDelete='<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';
const writes=soap=>soap.filter(({op})=>!['GetFolder','GetItem'].includes(op));
async function harness(){
 const {$,document}=page(),soap=[],calls=[],responses=new Map(),results={},tokens=[],journalWrites=[];
 let journal={},version=ck,location=oldLocation;
 const binding={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id:rowId,itemType:'Occurrence',startTz:'UTC',a:start,title:subject,
   organizer:{address:owner},guests:[{address:guest}]}]};
 function exchange(op,xml){
  switch(op){
   case 'GetFolder':
    return reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
   case 'GetItem': {
    const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(xml)?.[1];
    assert.ok(id===rowId||id===masterId,`Неожиданный ItemId: ${id}`);
    return reply(op,M('Items',[id===masterId?calendarItem(id,version,location):calendarItem(id,'occ-v1',oldLocation)]));
   }
   case 'UpdateItem': {
    assert.ok(xml.includes(`<t:ItemId Id="${masterId}" ChangeKey="${version}"/>`));
    if(xml.includes(`<t:Updates>${locationDelete}</t:Updates>`))location='';
    else {
     const match=locationSet.exec(xml);
     assert.ok(match,'В UpdateItem нет нового места');
     location=match[1];
    }
    version='master-v2';
    return reply(op,M('Items',[T('CalendarItem',[itemId(masterId,version)])]),M('ConflictResults',[T('Count','0')]));
   }
   default: assert.fail(`Неожиданная операция SOAP: ${op}`);
  }
 }
 const host={binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
  hash:value=>createHash('sha256').update(value).digest('hex'),uuid(){const token=randomUUID();tokens.push(token);return token;},refresh(){},
  readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{journal=structuredClone(entries);journalWrites.push(journal);},
  parser:()=>({parseFromString(token,mime){
   assert.equal(mime,'application/xml');assert.ok(responses.has(token));return responses.get(token);
  }}),
  async call(b,_auth,op,xml){
   assert.equal(b,binding);const token=String(soap.push({op,xml}));
   responses.set(token,exchange(op,xml));return token;
  }};
 const context=vm.createContext({$,document,work:fn=>fn(),localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 const note=/^function externalNote\(v\)\{[\s\S]*?^\}$/m.exec(source('meetings.js'));
 assert.ok(note,'В meetings.js не найдена функция externalNote');
 context.knownDomains=new Set(['dept.invalid']);
 vm.runInContext(note[0],context,{filename:'xpi/meetings.js'});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui']){
  vm.runInContext(source(name+'.js'),context,{filename:`xpi/${name}.js`});
 }
 const ctl=new context.OrganizerController(host);
 const methods={orgList:ctl.orgList.bind(ctl),orgInspect:ctl.orgInspect.bind(ctl),occPending:()=>[],
  orgMasterPreview:ctl.orgMasterPreview.bind(ctl),orgMasterConfirm:ctl.confirm.bind(ctl)};
 context.api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  return results[name]=await fn(...args);
 }]));
 $('owner').value=key;$('orgPanel').hidden=false;
 const ui=context.OrganizerUI;ui.bind();await ui.list();
 const select=$('orgEvent');
 assert.deepEqual(select.children.map(n=>n.value),[rowId]);
 select.value=rowId;await select.onchange();await $('orgLoad').onclick();
 assert.equal(results.orgInspect.canChange,true);
 assert.equal(results.orgInspect.location,oldLocation);
 assert.match(results.orgInspect.stamp,/^[a-f0-9]{64}$/);
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($('orgMasterSubject').value,'');
 assert.equal($(previewBtn).disabled,false);
 const draft=location=>{$('orgMasterLocation').value=location;$('orgMasterAudience').value=audience;};
 return {$,soap,calls,results,tokens,journalWrites,api:context.api,draft,click:id=>$(id).onclick()};
}

const named=(calls,name)=>calls.filter(([method])=>method===name);

for(const [label,location] of [['Пустое место',''],['Место из одних пробелов','   ']]){
 test(`${label}: форма не отправляет черновик, а явное значение очищает место мастера`,async()=>{
  const {$,soap,calls,results,tokens,journalWrites,api,draft,click}=await harness();
  const before=soap.length;
  draft(location);await click(previewBtn);
  assert.equal($('orgMasterMessage').textContent,'Укажите новую тему или место.');
  assert.deepEqual(named(calls,'orgMasterPreview'),[]);
  assert.equal($(confirmBtn).hidden,true);
  assert.equal($(confirmBtn).disabled,true);
  await click(confirmBtn);
  assert.deepEqual(named(calls,'orgMasterConfirm'),[]);
  assert.equal(soap.length,before);
  assert.deepEqual(tokens,[]);

  const {stamp}=results.orgInspect;
  await assert.rejects(api.orgMasterPreview(key,masterId,stamp,{audience,subject:location}),{code:'InvalidDraft'});
  assert.equal(results.orgMasterPreview,undefined);
  assert.deepEqual(tokens,[]);
  assert.deepEqual(writes(soap),[]);
  assert.deepEqual(journalWrites,[]);

  // Форма отфильтровала поле; отдельно передаём его явно через тот же мост к контроллеру.
  const {token,old,values}=await api.orgMasterPreview(key,masterId,stamp,{audience,location});
  assert.deepEqual({...old},{subject,location:oldLocation});
  assert.deepEqual({...values},{subject,location:''});
  assert.ok(token);
  assert.deepEqual(tokens,[token]);
  assert.deepEqual(writes(soap),[]);
  assert.deepEqual(journalWrites,[]);

  const confirmed=await api.orgMasterConfirm(token);
  const updates=writes(soap);
  assert.deepEqual(updates.map(({op})=>op),['UpdateItem']);
  assert.equal(/<t:Updates>([\s\S]*?)<\/t:Updates>/.exec(updates[0].xml)?.[1],locationDelete);
  assert.equal(confirmed.verified,true);
 });
}

test('Пробелы по краям прежнего места сохраняются в предпросмотре и UpdateItem',async()=>{
 const {$,soap,calls,results,tokens,journalWrites,draft,click}=await harness();
 const location=`  ${oldLocation}  `;
 // masterFields нормализует только пустое место, сохраняя края непустого значения.
 draft(location);await click(previewBtn);
 assert.deepEqual(named(calls,'orgMasterPreview'),[['orgMasterPreview',key,masterId,results.orgInspect.stamp,{audience,location}]]);
 const {token,old,values}=results.orgMasterPreview;
 assert.equal(old.location,oldLocation);
 assert.equal(values.location,location);
 assert.ok(token);
 assert.deepEqual(tokens,[token]);
 assert.equal($(confirmBtn).hidden,false);
 assert.equal($(confirmBtn).disabled,false);
 assert.deepEqual(writes(soap),[]);
 assert.deepEqual(journalWrites,[]);
 const lines=$('orgMasterMessage').textContent.split('\n');
 assert.deepEqual(lines.filter(line=>line.startsWith('Внешн')),['Внешние адреса: получателей нет.']);

 await click(confirmBtn);
 assert.deepEqual(named(calls,'orgMasterConfirm'),[['orgMasterConfirm',token]]);
 const updates=writes(soap);
 assert.deepEqual(updates.map(({op})=>op),['UpdateItem']);
 const [{xml}]=updates;
 const updatesXml=/<t:Updates>([\s\S]*?)<\/t:Updates>/.exec(xml)?.[1];
 assert.equal(updatesXml,`<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>${location}</t:Location></t:CalendarItem></t:SetItemField>`);
 assert.equal(results.orgMasterConfirm.verified,true);
});
