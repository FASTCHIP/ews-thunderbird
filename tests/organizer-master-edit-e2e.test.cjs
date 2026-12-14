'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const vm=require('node:vm');

const source=name=>readFileSync(`xpi/${name}`,'utf8');
const owner='organizer@dept.invalid',guest='guest@dept.invalid',key='binding',folder='calendar';
const masterId='series-master',rowId='series-occurrence',ck='master-v1';
const person='person@outside.invalid',room='room@outside.invalid';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`;
const oldSubject='Старая тема',subject='Новая тема',location='Переговорная',audience='SendToNone';
const previewBtn='orgMasterPreviewBtn',confirmBtn='orgMasterConfirmBtn',resultId='orgMasterConfirmMessage';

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

// Подменяется только платформенный DOMParser: деревья SOAP разбирают реальные провода.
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
function calendarItem(id,version,title){
 const master=id===masterId;
 const fields={Subject:title,Location:location,Start:start,End:end,UID:'series-uid',
  CalendarItemType:master?'RecurringMaster':'Occurrence',IsMeeting:'true',IsCancelled:'false',
  IsRecurring:'true',IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 const series=master?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
  T('NoEndRecurrence',[T('StartDate',date)])])]:[T('SeriesId',[],{Id:masterId}),T('RecurrenceId',start)];
 return T('CalendarItem',[itemId(id,version),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>T(name,value)),...series,T('StartTimeZone',[],{Id:'UTC'}),
  T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[guest,person].map(email=>T('Attendee',[mailbox(email)]))),
  T('Resources',[T('Attendee',[mailbox(room)])]),
  T('EffectiveRights',[T('Modify','true')])]);
}

async function harness(warning=''){
 const {$,document}=page(),soap=[],calls=[],journalWrites=[],responses=new Map(),results={};
 let journal={},version=ck,title=oldSubject;
 const binding={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id:rowId,itemType:'Occurrence',startTz:'UTC',a:start,title:oldSubject,
   organizer:{address:owner},guests:[{address:guest}]}]};
 function exchange(op,xml){
  switch(op){
   case 'GetFolder':
    return reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
   case 'GetItem': {
    const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(xml)?.[1];
    assert.ok(id===rowId||id===masterId,`Неожиданный ItemId: ${id}`);
    return reply(op,M('Items',[id===masterId?calendarItem(id,version,title):calendarItem(id,'occ-v1',oldSubject)]));
   }
   case 'UpdateItem': {
    assert.ok(xml.includes(`<t:ItemId Id="${masterId}" ChangeKey="${version}"/>`));
    // Повторное чтение возвращает тему из отправленного SOAP, а не из черновика формы.
    const match=/<t:Subject>([^<]+)<\/t:Subject>/.exec(xml);
    assert.ok(match,'В UpdateItem нет темы');
    title=match[1];version='master-v2';
    return reply(op,M('Items',[T('CalendarItem',[itemId(masterId,version)])]),M('ConflictResults',[T('Count','0')]));
   }
   default: assert.fail(`Неожиданная операция SOAP: ${op}`);
  }
 }
 const host={binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
  hash:value=>createHash('sha256').update(value).digest('hex'),uuid:randomUUID,refresh(){},
  readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{
   journal=structuredClone(entries);journalWrites.push(journal);
  },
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
  orgMasterPreview:ctl.orgMasterPreview.bind(ctl),async orgMasterConfirm(...args){
   const first=soap.length,result=await ctl.confirm(...args);
   results.confirmSoap=soap.slice(first);
   return result;
  }};
 context.api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  return results[name]=await fn(...args);
 }]));
 $('owner').value=key;$('orgPanel').hidden=false;$('writeWarning').textContent=warning;
 const ui=context.OrganizerUI;ui.bind();await ui.list();
 const select=$('orgEvent');
 assert.deepEqual(select.children.map(n=>n.value),[rowId]);
 select.value=rowId;await select.onchange();await ui.open();
 assert.equal(results.orgInspect.canChange,true);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($(confirmBtn).hidden,true);
 function draft(){
  $('orgMasterSubject').value=subject;$('orgMasterAudience').value=audience;
 }
 return {$,soap,calls,journalWrites,results,draft,click:id=>$(id).onclick()};
}

const named=(calls,name)=>calls.filter(([method])=>method===name);
const updates=soap=>soap.filter(({op})=>op==='UpdateItem');
const caption=$=>$('orgAbout').textContent.split('\n')[0];

test('Из строки серии можно изменить только тему мастера и подтвердить результат чтением',async()=>{
 const {$,soap,calls,journalWrites,results,draft,click}=await harness();
 assert.equal(caption($),'Мастер серии — изменение темы и места');
 assert.equal($(previewBtn).disabled,false);
 const stamp=results.orgInspect.stamp;
 assert.match(stamp,/^[a-f0-9]{64}$/);
 draft();await click(previewBtn);
 assert.deepEqual(named(calls,'orgMasterPreview'),[['orgMasterPreview',key,masterId,stamp,{audience,subject}]]);
 const {token}=results.orgMasterPreview;
 assert.ok(token);
 const message=$('orgMasterMessage').textContent;
 assert.ok(message.includes(`Тема: ${oldSubject} → ${subject}`),message);
 assert.ok(message.includes(`Место: ${location} → ${location}`),message);
 assert.equal($(confirmBtn).hidden,false);
 assert.equal($(confirmBtn).disabled,false);
 assert.deepEqual(named(calls,'orgMasterConfirm'),[]);
 assert.deepEqual(updates(soap),[]);
 assert.deepEqual(journalWrites,[]);
 assert.deepEqual(structuredClone(results.orgMasterPreview.audienceGroups),{notified:[],silent:[guest,person,room]});
 assert.deepEqual(message.split('\n').filter(line=>line.startsWith('Внешн')),['Внешние адреса: получателей нет.']);

 const firstCall=calls.length,firstSoap=soap.length;
 await click(confirmBtn);
 assert.deepEqual(named(calls.slice(firstCall),'orgMasterConfirm'),[['orgMasterConfirm',token]]);
 const [update,...extra]=updates(soap.slice(firstSoap));
 assert.ok(update,'Подтверждение не отправило UpdateItem');
 assert.deepEqual(extra,[]);
 assert.match(update.xml,/<m:UpdateItem\b[^>]*\bConflictResolution="NeverOverwrite"/);
 assert.match(update.xml,/\bSendMeetingInvitationsOrCancellations="SendToNone"/);
 assert.deepEqual([...update.xml.matchAll(/<t:Updates>([\s\S]*?)<\/t:Updates>/g)].map(([,fields])=>fields),[
  `<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>${subject}</t:Subject></t:CalendarItem></t:SetItemField>`,
 ]);
 const confirmSoap=results.confirmSoap,updateIndex=confirmSoap.indexOf(update);
 assert.ok(updateIndex>=0&&confirmSoap.slice(updateIndex+1).some(({op,xml})=>
  op==='GetItem'&&xml.includes(`<t:ItemId Id="${masterId}"/>`)),
 'Контроллер не перечитал мастер между UpdateItem и ответом UI');
 assert.equal(results.orgMasterConfirm.verified,true);
 assert.equal($(resultId).hidden,false);
 assert.equal($(resultId).textContent,'Изменение серии подтверждено чтением Exchange.');

 // Обновление карточки может добавлять чтения; повторный клик не должен писать.
 const retryCall=calls.length,retrySoap=soap.length;
 await click(confirmBtn);
 assert.deepEqual(named(calls.slice(retryCall),'orgMasterConfirm'),[]);
 assert.deepEqual(updates(soap.slice(retrySoap)),[]);
});

test('Предпросмотр уведомления всей серии показывает внешнего участника и зал без записи',async()=>{
 const {$,soap,calls,journalWrites,results,draft,click}=await harness();
 draft();$('orgMasterAudience').value='SendToAllAndSaveCopy';await click(previewBtn);
 const view=results.orgMasterPreview;
 assert.ok(view.token);
 assert.equal(view.audience,'SendToAllAndSaveCopy');
 assert.deepEqual(structuredClone(view.audienceGroups),{notified:[guest,person,room],silent:[]});
 assert.deepEqual([...view.resources],[room]);
 assert.deepEqual(named(calls,'orgMasterConfirm'),[]);
 assert.ok(soap.every(({op})=>['GetFolder','GetItem'].includes(op)));
 assert.deepEqual(journalWrites,[]);
 const message=$('orgMasterMessage').textContent;
 assert.deepEqual(message.split('\n').filter(line=>line.startsWith('Внешн')),
  [`Внешние адреса (вне доменов организации): ${person}, ${room}`]);
});

test('Thunderbird 163: карточка читается, а обработчики правки не вызывают API или SOAP',async()=>{
 const warning='В Thunderbird 163 запись в Exchange отключена.';
 const {$,soap,calls,journalWrites,draft,click}=await harness(warning);
 assert.equal(caption($),'Мастер серии — только чтение');
 assert.ok($('orgWarning').textContent.includes(warning));
 assert.equal($(previewBtn).disabled,true);
 const firstCall=calls.length,firstSoap=soap.length;
 draft();
 // Даже прямой вызов обработчиков скрытой или заблокированной кнопки безопасен.
 await click(previewBtn);await click(confirmBtn);
 assert.equal($(confirmBtn).hidden,true);
 assert.deepEqual(calls.slice(firstCall),[]);
 assert.deepEqual(soap.slice(firstSoap),[]);
 assert.deepEqual(journalWrites,[]);
});
