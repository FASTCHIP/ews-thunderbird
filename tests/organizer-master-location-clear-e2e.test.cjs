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
const clearBtn='orgMasterClearLocationBtn',confirmBtn='orgMasterConfirmBtn';
const deleteLocation='<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';
const updateFields=xml=>[...xml.matchAll(/<t:Updates>([\s\S]*?)<\/t:Updates>/g)].map(([,fields])=>fields);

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
 const fields={Subject:subject,...(location===undefined?{}:{Location:location}),Start:start,End:end,UID:'series-uid',
  CalendarItemType:master?'RecurringMaster':'Occurrence',IsMeeting:'true',IsCancelled:'false',
  IsRecurring:'true',IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 const series=master?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
  T('NoEndRecurrence',[T('StartDate',date)])])]:[T('SeriesId',[],{Id:masterId}),T('RecurrenceId',start)];
 return T('CalendarItem',[itemId(id,version),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>T(name,value)),...series,T('StartTimeZone',[],{Id:'UTC'}),
  T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
  T('EffectiveRights',[T('Modify','true')])]);
}

const updateRequests=soap=>soap.filter(({op})=>op==='UpdateItem');
async function harness({warning=''}={}){
 const {$,document}=page(),soap=[],calls=[],responses=new Map(),results={};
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
    assert.deepEqual(updateFields(xml),[deleteLocation]);
    // После удаления мастер возвращается с новым ChangeKey и без элемента Location.
    location=undefined;version='master-v2';
    return reply(op,M('Items',[T('CalendarItem',[itemId(masterId,version)])]),M('ConflictResults',[T('Count','0')]));
   }
   default: assert.fail(`Неожиданная операция SOAP: ${op}`);
  }
 }
 const host={binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
  hash:value=>createHash('sha256').update(value).digest('hex'),uuid:randomUUID,refresh(){},
  readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{journal=structuredClone(entries);},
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
 $('owner').value=key;$('orgPanel').hidden=false;$('writeWarning').textContent=warning;
 const ui=context.OrganizerUI;ui.bind();await ui.list();
 const select=$('orgEvent');
 assert.deepEqual(select.children.map(n=>n.value),[rowId]);
 select.value=rowId;await select.onchange();await $('orgLoad').onclick();
 assert.equal(results.orgInspect.canChange,true);
 assert.equal(results.orgInspect.location,oldLocation);
 assert.equal($('orgMasterEdit').hidden,false);
 return {$,soap,calls,results,click:(id=clearBtn)=>$(id).onclick()};
}

const named=(calls,name)=>calls.filter(([method])=>method===name);

test('Очистка места мастера удаляет только Location и переоткрывает карточку серии',async()=>{
 const {$,soap,calls,results,click}=await harness();
 const {stamp}=results.orgInspect;
 assert.match(stamp,/^[a-f0-9]{64}$/);
 assert.ok($('orgAbout').textContent.includes(`Место: ${oldLocation}`));
 $('orgMasterSubject').value='Новая тема';
 $('orgMasterLocation').value='Другой зал';
 $('orgMasterAudience').value=audience;
 assert.equal($(clearBtn).hidden,false);
 assert.equal($(clearBtn).disabled,false);
 await click();
 const previewCall=['orgMasterPreview',key,masterId,stamp,{audience,location:''}];
 assert.deepEqual(named(calls,'orgMasterPreview'),[previewCall]);
 const {token,old,values}=results.orgMasterPreview;
 assert.ok(token);
 assert.equal(old.location,oldLocation);
 assert.equal(values.location,'');
 assert.equal(values.subject,subject);
 assert.equal($(confirmBtn).hidden,false);
 assert.equal($(confirmBtn).disabled,false);
 assert.deepEqual(updateRequests(soap),[]);
 const lines=$('orgMasterMessage').textContent.split('\n');
 assert.deepEqual(lines.filter(line=>line.startsWith('Внешн')),['Внешние адреса: получателей нет.']);

 const firstCall=calls.length;
 await click(confirmBtn);
 assert.deepEqual(named(calls,'orgMasterPreview'),[previewCall]);
 assert.deepEqual(named(calls,'orgMasterConfirm'),[['orgMasterConfirm',token]]);
 const updates=updateRequests(soap);
 assert.equal(updates.length,1);
 const [{xml}]=updates;
 const [updateTag]=xml.match(/<m:UpdateItem\b[^>]*>/)??[];
 assert.ok(updateTag);
 assert.match(updateTag,/\sConflictResolution="NeverOverwrite"/);
 assert.match(updateTag,/\sSendMeetingInvitationsOrCancellations="SendToNone"/);
 assert.deepEqual(updateFields(xml),[deleteLocation]);
 assert.doesNotMatch(xml,/item:Subject|<t:SetItemField\b/);

 assert.equal(results.orgMasterConfirm.verified,true);
 assert.deepEqual(named(calls.slice(firstCall),'orgInspect'),[['orgInspect',key,rowId]]);
 assert.equal($('orgDetail').hidden,false);
 assert.ok(!$('orgAbout').textContent.includes(oldLocation));
 assert.ok($('orgAbout').textContent.split('\n').includes('Место: не указано'));
 assert.equal(results.orgInspect.subject,subject);
 assert.equal(results.orgInspect.location,'');
 assert.match(results.orgInspect.stamp,/^[a-f0-9]{64}$/);
 assert.notEqual(results.orgInspect.stamp,stamp);
});

test('Без выбора получателей очистка места не вызывает API и SOAP',async()=>{
 const {$,soap,calls,click}=await harness();
 assert.equal($('orgMasterAudience').value,'');
 const firstCall=calls.length,firstRequest=soap.length;
 await click();
 assert.deepEqual(calls.slice(firstCall),[]);
 assert.deepEqual(soap.slice(firstRequest),[]);
 assert.equal($(confirmBtn).hidden,true);
});

test('При writeWarning очистка места отключена и не вызывает API и SOAP',async()=>{
 const {$,soap,calls,click}=await harness({warning:'В Thunderbird 163 запись в Exchange отключена.'});
 $('orgMasterAudience').value=audience;
 assert.equal($(clearBtn).disabled,true);
 assert.equal($(clearBtn).getAttribute('aria-disabled'),'true');
 const firstCall=calls.length,firstRequest=soap.length;
 await click();
 assert.deepEqual(calls.slice(firstCall),[]);
 assert.deepEqual(soap.slice(firstRequest),[]);
});
