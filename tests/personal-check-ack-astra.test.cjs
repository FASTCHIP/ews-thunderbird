'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const vm=require('node:vm'),ctx=vm.createContext({});
for(const name of ['core','meeting-wire','meeting-controller'])
  vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),ctx);
vm.runInContext('Date.now=()=>1800000000000',ctx);
const {MeetingController,MeetingWire:W,Ews:{soap,m,t}}=ctx;
const draft=W.personalDraft({subject:'План',start:'2028-02-29T09:00:00.000Z',end:'2028-02-29T10:00:00.000Z'});
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
const msg=(tag,value,attrs)=>n(tag,value,attrs,m);
const single=n('IsMeeting','false');
const participant=(group,route,email)=>n(group,[n('Attendee',[n('Mailbox',[n('RoutingType',route),n('EmailAddress',email)])])]);
function response(op,fields,overrides){
  const flag=tag=>n(tag,overrides[tag]??'false');
  const id=n('ItemId',[],{Id:'i',ChangeKey:'c'}),item=n('CalendarItem',[id]);
  const data={
    GetFolder:msg('Folders',[n('CalendarFolder',[n('FolderId',[],{Id:'f'})])]),
    FindItem:msg('RootFolder',[n('Items',[item])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'}),
    CreateItem:msg('Items',[item]),
    GetItem:msg('Items',[n('CalendarItem',[n('ItemId',[],{Id:overrides.id??'i',ChangeKey:'c'}),
      n('ParentFolderId',[],{Id:overrides.folder??'f'}),n('CalendarItemType','Single'),
      n('Subject',overrides.subject??draft.subject),n('Start',draft.start),n('End',draft.end),flag('IsCancelled'),
      flag('IsAllDayEvent'),n('LegacyFreeBusyStatus',overrides.busy??draft.busy),n('Sensitivity',draft.sensitivity),...fields])])
  }[op];
  const result=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),data],{ResponseClass:'Success'});
  const body=msg(op+'Response',[msg('ResponseMessages',[result])]);
  return {documentElement:n('Envelope',[n('Body',[body],{},soap)],{},soap)};
}
const key='owner@example.invalid',sig='a'.repeat(64),at=1800000000000;
const pending={at,state:'pending',sig},sent=verified=>({at,state:'sent',verified});
const folders=['GetFolder','GetFolder'];
const room='Зал А',here=n('Location',room),elsewhere=n('Location','Зал Б');
const creates=({trace})=>trace.filter(op=>op==='CreateItem').length;
function run(fields,initial={},overrides={},location='',expected=draft){
  const draftWithLocation={...expected,location};
  const b={key,email:key,hash:'box',ready:true,c:{getProperty:()=>false}};
  const trace=[];
  let journal=structuredClone(initial);
  const ctl=new MeetingController({binding:()=>b,offline:()=>false,ownerStillMatches:()=>true,credentials:()=>({}),
    hash:()=>sig,parser:()=>({parseFromString:op=>response(op,fields,overrides)}),refresh:()=>trace.push('refresh'),
    readJournal:()=>structuredClone(journal),saveJournal:(_,entries)=>{journal=structuredClone(entries);trace.push(journal);},
    call:(_,auth,op,xml)=>{trace.push(op==='FindItem'?{op,marker:xml.includes(`Value="${sig}"`)}:op);return op;}});
  return {submit:()=>ctl.submitPersonal({key,draft:draftWithLocation}),snapshot:()=>({trace:[...trace],journal})};
}

const tagged=reminder=>W.personalDraft({subject:draft.subject,start:draft.start,end:draft.end,
  categories:['Работа','План'],reminder});
const enabled=n('ReminderIsSet','true'),minutes=value=>n('ReminderMinutesBeforeStart',value);
const plan=n('String','План'),work=n('String','Работа');
const cats=n('Categories',[plan,work]),other=n('Categories',[plan,n('String','Дом')]);
const nested=el=>({...el,children:[n('Value',el.textContent)]});
const ten=minutes('10'),usual=tagged(10),zero=tagged(0);
// Для повреждённого XML допустим отказ парсера до сравнения с черновиком.
const checks=[
  ['нет Categories',[enabled,ten],false,usual,false,'PersonalCategoriesMismatch'],
  ['другая категория',[other,enabled,ten],false,usual,false,'PersonalCategoriesMismatch'],
  ['переставлены категории',[cats,enabled,ten],true],
  ['напоминание в момент начала',[cats,enabled,minutes('0')],true,zero],
  ['повтор Categories, первый совпадает',[cats,other,enabled,ten],false,usual,true],
  ['вложенный элемент в String',[n('Categories',[plan,nested(work)]),enabled,ten],false,usual,true],
  ['нет напоминания',[cats],false,usual,false,'PersonalReminderMismatch'],
  ['нет ReminderIsSet',[cats,ten],false,usual,true,'PersonalReminderMismatch'],
  ['напоминание выключено',[cats,n('ReminderIsSet','false')],false,usual,false,'PersonalReminderMismatch'],
  ['повтор ReminderIsSet',[cats,enabled,n('ReminderIsSet','false'),ten],false,usual,true],
  ['вложенный элемент в ReminderIsSet',[cats,nested(enabled),ten],false,usual,true],
  ['нет минут',[cats,enabled],false,zero,true,'PersonalReminderMismatch'],
  ['другие минуты',[cats,enabled,minutes('15')],false,usual,false,'PersonalReminderMismatch'],
  ['пустые минуты',[cats,enabled,minutes('')],false,zero,true],
  ['минуты с экспонентой',[cats,enabled,minutes('1e1')],false,usual,true],
  ['шестнадцатеричные минуты',[cats,enabled,minutes('0xA')],false,usual,true],
  ['вложенный элемент в минутах',[cats,enabled,nested(ten)],false,usual,true],
  ['повтор минут, первые совпадают',[cats,enabled,ten,minutes('15')],false,usual,true]
];

for(const [name,fields,verified,overrides,location,expected,verificationReason] of [
  ...checks.map(([name,fields,match,v=usual,,reason])=>[name,[single,...fields],match,{},'',v,reason]),
  ['Location совпадает',[single,here],true,{},room],
  ['Location отсутствует при пустом месте',[single],true,{},''],
  ['Location отсутствует при заданном месте',[single],false,{},room,draft,'PersonalLocationMismatch'],
  ['Location отличается',[single,elsewhere],false,{},room,draft,'PersonalLocationMismatch'],
  ['повтор Location, первое совпадает',[single,here,elsewhere],false,{},room],
  ['вложенный элемент в Location',[single,{...here,children:[n('Value',room)]}],false,{},room],
  ['Location с xsi:nil',[single,{...here,getAttributeNS:(ns,k)=>
    ns==='http://www.w3.org/2001/XMLSchema-instance'&&k==='nil'?'true':null}],false,{},room],
  ['неожиданное место при пустом Location',[single,elsewhere],false,{},'',draft,'PersonalLocationMismatch'],
  ['место важнее категорий и напоминания',[single],false,{},room,usual,'PersonalLocationMismatch'],
  ['категории важнее напоминания',[single],false,{},'',usual,'PersonalCategoriesMismatch'],
  ['неверный идентификатор',[single],false,{id:'j'},room],
  ['неверная папка',[single],false,{folder:'g'},room],
  ['другая тема и место',[single],false,{subject:'Встреча'},room],
  ['другая занятость и место',[single],false,{busy:draft.busy==='Busy'?'Free':'Busy'},room],
  ['участник и другое место',[single,participant('RequiredAttendees','SMTP','guest@example.invalid')],false,{},room],
  ['корректная запись',[single],true],
  ['явные нули',[n('IsMeeting','0')],true,{IsCancelled:'0',IsAllDayEvent:'0'}],
  ['отмена в числовой форме',[single],false,{IsCancelled:'1'}],
  ['неизвестный признак отмены',[single],false,{IsCancelled:'maybe'}],
  ['иной тип времени',[single],false,{IsAllDayEvent:'1'}],
  ['неверный признак дня',[single],false,{IsAllDayEvent:'?'}],
  ['неверный IsMeeting',[n('IsMeeting','bogus')],false],
  ['повтор IsMeeting',[single,n('IsMeeting','true')],false],
  ['участник EX',[single,participant('RequiredAttendees','EX','guest@example.invalid')],false],
  ['неверный адрес участника',[single,participant('OptionalAttendees','SMTP','bad')],false],
  ['ресурс без почтового ящика',[single,n('Resources',[n('Attendee')])],false]
])test(`Single после ACK: ${name}`,async()=>{
  const h=run(fields,{},overrides,location,expected),first=await h.submit(),before=h.snapshot(),again=await h.submit();
  a.equal(creates(before),1);
  a.equal(creates(h.snapshot()),1);
  a.equal(first.verified,verified);
  const journal={[sig]:sent(verified)};
  const trace=[...folders,{[sig]:pending},'CreateItem',{[sig]:sent(false)},'GetItem',...(verified?[journal]:[]),'refresh'];
  a.deepEqual(structuredClone({first,before,again,after:h.snapshot()}),{
    first:{accepted:true,verified,duplicate:false,...(verificationReason?{verificationReason}:{})},before:{trace,journal},
    again:{accepted:true,verified,duplicate:true},after:{trace:[...trace,...folders],journal}});
});

for(const [name,fields,match,expected,malformed,location] of [
  ...checks.map(([name,fields,match,v=usual,malformed])=>[name,fields,match,v,malformed,'']),
  ['Location отличается',[elsewhere],false,draft,false,room],
  ['Location совпадает',[here],true,draft,false,room]
])test(`Single по маркеру: ${name}`,async()=>{
  const initial={[sig]:{...pending,at:at-1}};
  const h=run([single,...fields],initial,{},location,expected);
  const result=await h.submit().catch(e=>e.code);
  const journal=match?{[sig]:sent(true)}:initial;
  const trace=[...folders,{op:'FindItem',marker:true},'GetItem',...(match?[journal,'refresh']:[])];
  a.equal(creates(h.snapshot()),0);
  a.equal(h.snapshot().journal[sig].state,journal[sig].state);
  a.deepEqual(h.snapshot(),{trace,journal});
  if(malformed&&!match&&result==='InvalidResponse')return;
  a.deepEqual(structuredClone(result),match?{accepted:true,duplicate:true,verified:true}:'Uncertain');
});

test('Single по маркеру: участник EX не позволяет снять pending',async()=>{
  const journal={[sig]:{...pending,at:at-1}};
  const h=run([single,participant('RequiredAttendees','EX','guest@example.invalid')],journal);
  const result=await h.submit().catch(e=>e.code);
  a.deepEqual(h.snapshot(),{trace:[...folders,{op:'FindItem',marker:true},'GetItem'],journal});
  a.ok(['Uncertain','InvalidResponse'].includes(result),String(result));
});
