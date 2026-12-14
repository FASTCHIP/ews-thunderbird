'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const owner='owner@example.invalid',id='meeting-1',folder='calendar-1';
const subject='Встреча',location='Переговорная';
const utc=['2026-12-15T00:00:00Z','2026-12-16T00:00:00Z'];
const bare=['2026-12-15T00:00:00','2026-12-16T00:00:00'];
const offset=['2026-12-14T21:00:00-03:00','2026-12-15T21:00:00-03:00'];
const [start,end]=['2026-12-15T00:00:00.000Z','2026-12-16T00:00:00.000Z'];
const ns=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=ns('http://schemas.microsoft.com/exchange/services/2006/types');
const m=ns('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=ns('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('EmailAddress',email)]);
const parser={parseFromString:doc=>doc};
function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const env=vm.createContext({URL,Intl});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller'])
  vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
 const O=env.OrganizerWire,calls=[],writes=[],saves=[];
 const row={dates:utc,allDay:true,master:false,ck:'version-1'};
 const guest='guest@example.invalid';
 function itemReply(){
  const fields={Subject:subject,Location:location,UID:'uid-1',Start:row.dates[0],End:row.dates[1],IsAllDayEvent:row.allDay,
   IsMeeting:true,IsCancelled:false,IsRecurring:row.master,CalendarItemType:row.master?'RecurringMaster':'Single',
   MeetingRequestWasSent:true,MyResponseType:'Organizer'};
  const children=[t('ItemId',[],{Id:id,ChangeKey:row.ck}),t('ParentFolderId',[],{Id:folder}),
   ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
   t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',true),field('Delete',true)]),
   t('ResponseObjects',[t('CancelCalendarItem')]),t('StartTimeZone',[],{Id:row.master?'UTC':'Eastern Standard Time'}),
   t('EndTimeZone',[],{Id:'UTC'})];
  if(row.master)children.push(t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2026-12-15')])]));
  return response('GetItem',m('Items',[t('CalendarItem',children)]));
 }
 const b={key:owner,email:owner,hash:'box',ready:true,c:{getProperty:()=>false},rows:[{id,a:start,title:subject,organizer:{address:owner},guests:[guest]}]};
 const ctl=new env.OrganizerController({binding:k=>k===owner?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
  credentials:async()=>null,parser:()=>parser,hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>({}),saveJournal:async(...args)=>saves.push(args),async call(_box,_auth,op,body){
   if(op==='GetFolder'){
    calls.push(op);return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
   }
   if(op==='GetItem'){
    calls.push(body.includes('calendar:RecurrenceId')?'series':'detail');
    assert.match(body,/<t:TimeZoneDefinition Id="UTC"\/>/);
    assert.match(body,/<t:ItemId Id="meeting-1"\/>/);
    return itemReply();
   }
   writes.push(op);assert.fail(`Неожиданный запрос EWS: ${op}`);
  }});
 return {O,ctl,row,calls,detail:()=>O.detail(parser,itemReply(),id),inspect:()=>ctl.orgInspect(owner,id),noWrites(){
  assert.deepEqual(writes,[]);assert.deepEqual(saves,[]);assert.equal(ctl.previews.size,0);
 }};
}

test('all-day: detail и values передают UTC-границы с миллисекундами и исключительным концом',async()=>{
 const h=fixture();h.row.dates=offset;
 const d=h.detail(),v=h.O.values(d),card=await h.inspect();
 assert.equal(d.allDay,true);
 assert.deepEqual({...v},{subject,location,start,end});
 assert.deepEqual([d.start,d.end,card.start,card.end],[start,end,start,end]);
 for(const obj of [d,v,card])for(const zone of ['startTz','endTz'])assert.equal(Object.hasOwn(obj,zone),false);
 assert.deepEqual([card.allDay,card.reason,card.canChange,card.canCancel],[true,'OrganizerAllDay',false,false]);
 h.noWrites();
});

test('повторные чтения all-day: Z, смещение и время без зоны дают одну подпись',async()=>{
 const h=fixture();
 const first=await h.inspect();assert.match(first.stamp,/^[a-f0-9]{64}$/);
 for(const dates of [offset,bare]){
  h.row.dates=dates;
  const card=await h.inspect();
  assert.equal(card.stamp,first.stamp);
  assert.deepEqual([card.start,card.end],[start,end]);
 }
 assert.equal(h.calls.filter(op=>op==='detail').length,3);
 h.row.dates=[bare[0],'2026-12-17T00:00:00'];
 assert.notEqual((await h.inspect()).stamp,first.stamp,'новый конец меняет версию');
 h.row.dates=bare;h.row.ck='version-2';
 assert.notEqual((await h.inspect()).stamp,first.stamp,'новый ChangeKey меняет версию');
 h.noWrites();
});

test('часовая встреча как прежде требует зону и отклоняет старую подпись',async()=>{
 const h=fixture();Object.assign(h.row,{allDay:false,dates:['2026-12-15T06:00:00-03:00','2026-12-15T07:00:00-03:00']});
 const card=await h.inspect();
 assert.deepEqual([card.allDay,card.canChange,card.canCancel,card.reason],[false,true,true,undefined]);
 assert.deepEqual([card.start,card.end],['2026-12-15T09:00:00.000Z','2026-12-15T10:00:00.000Z']);
 h.row.ck='version-2';
 await assert.rejects(h.ctl.orgPreview(owner,id,card.stamp,'cancel',{reason:''}),{code:'Stale'});
 h.row.dates=bare;
 await assert.rejects(h.inspect(),{code:'InvalidDate'});
 h.noWrites();
});

test('RecurringMaster по-прежнему читает карточку серии отдельно',async()=>{
 const h=fixture();Object.assign(h.row,{allDay:false,master:true});
 const card=await h.inspect();
 assert.equal(card.kind,'seriesReadOnly');
 assert.deepEqual([card.start,card.end,card.startTz],[...utc,'UTC']);
 assert.deepEqual(h.calls,['GetFolder','GetFolder','detail','series']);
 h.row.allDay=true;
 await assert.rejects(h.inspect(),{code:'OrganizerAllDay'});
 assert.equal(h.calls.filter(op=>op==='series').length,1);
 h.noWrites();
});

test('предпросмотр и отправка изменения или отмены all-day отклоняются до записи',async()=>{
 const h=fixture(),{stamp}=await h.inspect();
 for(const dates of [offset,bare]){
  h.row.dates=dates;
  for(const [kind,input] of [['change',{subject:'Новая тема',location,start,end}],['cancel',{reason:''}]]){
   await assert.rejects(h.ctl.orgPreview(owner,id,stamp,kind,input),{code:'OrganizerAllDay'});
   await assert.rejects(h.ctl.orgSubmit({key:owner,id,stamp,kind}),{code:'OrganizerAllDay'});
  }
 }
 assert.equal(h.calls.filter(op=>op==='detail').length,9);
 h.noWrites();
});
