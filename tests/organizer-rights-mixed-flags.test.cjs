'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','api','organizer-ui']
 .map(name=>{const filename=`xpi/${name}.js`;return new vm.Script(readFileSync(filename,'utf8'),{filename});});
const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting-1',folder='calendar-1';
const start='2030-07-01T13:00:00.000Z',end='2030-07-01T14:00:00.000Z';
const original={subject:'Планёрка',location:'Зал',start,end};
const update={...original,subject:'Новая тема'},cancel={reason:'Конфликт расписания'};
const warning='Некоторые операции недоступны для этой встречи или учётной записи.';
const rightsMessage='Нет права на операцию либо Exchange не дал полный проверяемый список получателей.';
const reads=['GetFolder','GetFolder','GetItem'];

function element(){
 return {value:'',textContent:'',disabled:false,hidden:false,open:false,dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children=[];},addEventListener(){}};
}
function fixture(modify,remove){
 const ids='owner status orgEvent orgWarning orgDetail orgAbout orgRoster orgEdit orgCancelBox orgSubject orgLocation orgStart orgEnd orgReason orgLoad orgChange orgCancel review reviewText send controls'.split(' ');
 const nodes=new Map(ids.map(id=>[id,element()])), $=id=>nodes.get(id);
 $('owner').value=owner;$('orgEvent').value=id;$('orgRoster').tBodies=[element()];$('review').hidden=true;
 let card,view;
 const ctx=vm.createContext({URL,Intl,$,document:{createElement:element},work:fn=>fn(),timedInvitationRange:()=> 'Время встречи',
  reviewGeneration:0,pending:null,busy:false,
  zoneName:()=> 'UTC',localInstant:d=>d.toISOString(),externalNote:()=> '\nВнешние адреса: статус неизвестен.',
  formatLocal:d=>d.toISOString(),RosterUI:{clear(){},start(){},draft:()=>null,changed:()=>false},
  PlannerUI:{setEdit(){},guard:()=>null},review:v=>{ctx.pending=v;ctx.OrganizerUI.review(v);view=v;},
  Services:{appinfo:{version:'162.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
   ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
 for(const script of scripts)script.runInContext(ctx);
 const {Ews:E,OrganizerController,ewsReader:API}=ctx;
 const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:name=>attrs[name]??null});
 const M=node(E.m),T=node(E.t),S=node(E.soap);
 const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
  M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])
 ])])])});
 const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
 const b={key:owner,email:owner,hash:'mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id,title:original.subject,a:start,organizer:{address:owner},guests:[{address:guest}]}]};
 const soap=[],calls=[],saves=[],docs=new Map();
 const meeting={subject:original.subject,ck:'ck1',cancelled:false,mark:''};
 const itemId=()=>T('ItemId',[],{Id:id,ChangeKey:meeting.ck});
 const detail=()=>reply('GetItem',M('Items',[T('CalendarItem',[
  itemId(),T('ParentFolderId',[],{Id:folder}),T('UID','single-uid'),T('Subject',meeting.subject),T('Location',original.location),
  T('Start',start),T('End',end),T('CalendarItemType','Single'),T('IsRecurring','false'),T('IsAllDayEvent','false'),
  T('IsMeeting','true'),T('IsCancelled',String(meeting.cancelled)),T('MeetingRequestWasSent','true'),
  T('MyResponseType','Organizer'),T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
  T('EffectiveRights',[T('Modify',String(modify)),T('Delete',String(remove))]),T('ResponseObjects',[T('CancelCalendarItem')]),
  ...(meeting.mark?[T('ExtendedProperty',[T('ExtendedFieldURI',[],{PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',
   PropertyName:'EwsTbOrganizerChange',PropertyType:'String'}),T('Value',meeting.mark)])]:[])
 ])]));
 let entries={},tokens=0;
 const parser={parseFromString:key=>docs.get(key)};
 docs.set('fixture',detail());
 const wire=ctx.OrganizerWire.detail(parser,'fixture',id);
 const ctl=new OrganizerController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser:()=>parser,refresh:()=>{},hash:value=>createHash('sha256').update(value).digest('hex'),
  uuid:()=>`token-${++tokens}`,readJournal:async()=>structuredClone(entries),
  saveJournal:async(_,next)=>{entries=structuredClone(next);saves.push(entries);},
  async call(binding,auth,op,body){
   assert.equal(binding,b);assert.equal(auth,null);
   const key=String(soap.push(op));
   let doc;
   if(op==='GetFolder')doc=reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
   else if(op==='GetItem')doc=detail();
   else if(op==='UpdateItem'){
    meeting.subject=body.match(/<t:Subject>([^<]+)<\/t:Subject>/u)[1];
    meeting.mark=body.match(/<t:Value>([a-f0-9]{64})<\/t:Value>/u)[1];meeting.ck='ck2';
    doc=reply(op,M('Items',[T('CalendarItem',[itemId()])]));
   }else if(op==='CreateItem'){
    meeting.cancelled=true;meeting.ck='ck2';doc=reply(op,M('Items',[T('CancelCalendarItem',[itemId()])]));
   }else assert.fail(`Неожиданный SOAP: ${op}`);
   docs.set(key,doc);return key;
  }});
 const api=Object.assign(new API(),{meet:ctl,initPromise:Promise.resolve()}).getAPI({}).ewsReader;
 ctx.api={inspect:async()=>({}),orgInspect:async(...args)=>(card=await api.orgInspect(...args)),
  orgPreview:(...args)=>{calls.push(args[3]);return api.orgPreview(...args);}};
 ctx.OrganizerUI.bind();
 return {$,ctl,api,wire,soap,calls,saves,tokens:()=>tokens,view:()=>view,
  writes:()=>soap.filter(op=>!['GetFolder','GetItem'].includes(op)),
  async open(){await $('orgLoad').onclick();return card;}};
}

// Наблюдаемая матрица. Независимость флагов в строке false/true пока блокирует контроллер.
for(const [modify,remove,change,cancelAllowed] of [
 [true,true,true,true],[true,false,true,false],[false,true,false,false],[false,false,false,false]
])test(`Modify=${modify}, Delete=${remove}: карточка, предпросмотр и отправка`,async()=>{
 for(const [kind,allowed,button,draft,op] of [
  ['change',change,'orgChange',update,'UpdateItem'],['cancel',cancelAllowed,'orgCancel',cancel,'CreateItem']
 ]){
  const h=fixture(modify,remove),{$}=h;
  assert.deepEqual([h.wire.modify,h.wire.remove],[modify,remove]);
  const card=await h.open();
  assert.deepEqual(h.soap,reads);
  assert.deepEqual([card.canChange,card.canCancel],[change,cancelAllowed]);
  assert.equal(card.reason,undefined);
  assert.equal($('orgWarning').textContent,change&&cancelAllowed?'':warning);
  assert.equal($('orgDetail').hidden,false);
  assert.deepEqual([$('orgEdit').hidden,$('orgCancelBox').hidden],[!change,!cancelAllowed]);
  assert.deepEqual([$('orgChange').disabled,$('orgCancel').disabled],[false,false]);
  assert.equal($('orgCancelBox').open,false);
  // Кнопка отмены доступна только внутри открытого видимого блока details.
  if(cancelAllowed)$('orgCancelBox').open=true;
  assert.deepEqual([
   !$('orgEdit').hidden&&!$('orgChange').hidden&&!$('orgChange').disabled,
   !$('orgCancelBox').hidden&&$('orgCancelBox').open&&!$('orgCancel').hidden&&!$('orgCancel').disabled
  ],[change,cancelAllowed]);
  $('orgSubject').value=update.subject;$('orgReason').value=cancel.reason;
  await $(button).onclick();
  assert.deepEqual(h.writes(),[]);
  assert.deepEqual(h.saves,[]);
  if(allowed){
   assert.deepEqual(h.calls,[kind]);
   assert.deepEqual(h.soap,[...reads,...reads]);
   assert.equal($('review').hidden,false);
   assert.equal($('send').textContent,kind==='change'?'Отправить обновление всем':'Отменить встречу и уведомить всех');
   const lines=$('reviewText').textContent.split('\n');
   assert.equal(lines[kind==='change'?2:5],kind==='change'?`Тема: ${update.subject}`:`Причина: ${cancel.reason}`);
   const zoneIndex=kind==='change'?4:3;
   assert.deepEqual(lines.slice(zoneIndex,zoneIndex+2),['Часовой пояс компьютера: UTC',`${start} — ${end}`]);
   assert.equal(h.view().kind,kind);
   assert.equal(h.view().token,'token-1');
   const result=await h.api.meetConfirm(h.view().token);
   assert.equal(result.accepted,true);
   assert.equal(result.verified,true);
   assert.deepEqual(h.writes(),[op]);
  }else{
   assert.deepEqual(h.calls,[]);
   assert.deepEqual(h.soap,reads);
   assert.equal($('review').hidden,true);
   assert.equal(h.view(),undefined);
   const args=[owner,id,card.stamp,kind,draft];
   await assert.rejects(h.ctl.orgPreview(...args),{code:'OrganizerRights'});
   assert.deepEqual(h.soap,[...reads,...reads]);
   await assert.rejects(h.api.orgPreview(...args),{message:rightsMessage});
   assert.equal(h.tokens(),0);
   assert.equal(h.ctl.previews.size,0);
   await assert.rejects(h.ctl.confirm('token-1'),{code:'PreviewExpired'});
   const offset=h.soap.length;
   await assert.rejects(h.ctl.submit({key:owner,id,kind,stamp:card.stamp}),{code:'OrganizerRights'});
   assert.deepEqual(h.soap.slice(offset),reads);
   assert.deepEqual(h.writes(),[]);
   assert.deepEqual(h.saves,[]);
  }
 }
});
