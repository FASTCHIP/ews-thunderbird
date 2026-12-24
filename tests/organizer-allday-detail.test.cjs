'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting-1',folder='calendar-1';
const subject='Встреча',location='Переговорная';
const midnight='2026-12-15T00:00:00.000Z',exclusive='2026-12-18T00:00:00.000Z';
const morning='2026-12-15T09:00:00.000Z',later='2026-12-15T10:00:00.000Z';
const reads=['GetFolder','GetFolder','GetItem'];
const page=readFileSync('xpi/meetings.js','utf8');
function pageFunction(name,next){
 const anchor=`\nfunction ${name}(`,stop=`\nfunction ${next}(`;
 const start=page.indexOf(anchor),end=page.indexOf(stop);
 assert.ok(start>=0&&end>start,`${name} → ${next}`);
 const source=page.slice(start+1,end);
 assert.doesNotMatch(source,/\n(?:async )?function /);
 return source;
}
const helpers=[pageFunction('recDate','syncMeetingDates').split('\nconst meetingAllDay=')[0],
 pageFunction('dates','localOffset'),pageFunction('localOffset','localInstant'),pageFunction('localInstant','timedInvitationRange'),
 pageFunction('timedInvitationRange','invitationDateSummary'),pageFunction('zoneName','externalNote')].join('\n');
const resolvedZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
function expectedInstant(value){
 const date=new Date(value),offset=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'})
  .formatToParts(date).find(p=>p.type==='timeZoneName').value;
 return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}
const ns=(namespaceURI)=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=ns('http://schemas.microsoft.com/exchange/services/2006/types');
const m=ns('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=ns('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('EmailAddress',email)]);
function response(op,content){
 const message=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[message])])])])};
}
function fixture({allDay=false,master=false,modify=true,start=allDay?midnight:morning,end=allDay?exclusive:later,
 startZone='UTC',endZone=startZone,mapCard=d=>d}={}){
 const calls=[],items=[],previewCalls=[],saves=[],rosterStarts=[];
 const fields={Subject:subject,Location:location,UID:'uid-1',Start:start,End:end,IsAllDayEvent:allDay,IsMeeting:true,
  IsCancelled:false,IsRecurring:master,CalendarItemType:master?'RecurringMaster':'Single',MeetingRequestWasSent:true,MyResponseType:'Organizer'};
 const item=t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:'version-1'}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',modify),field('Delete',true)]),
  t('ResponseObjects',[t('CancelCalendarItem')])]);
 if(startZone)item.children.push(t('StartTimeZone',[],{Id:startZone}));
 if(endZone)item.children.push(t('EndTimeZone',[],{Id:endZone}));
 if(master)item.children.push(t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2026-12-15')])]));
 const replies={GetItem:response('GetItem',m('Items',[item])),
  GetFolder:response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]))};
 const el=()=>({value:'',textContent:'',hidden:false,children:[],dataset:{},append(...nodes){this.children.push(...nodes);},
  replaceChildren(){this.children=[];},addEventListener(){},setAttribute(){}});
 const nodes=new Map();
 const $=key=>{if(!nodes.has(key))nodes.set(key,el());return nodes.get(key);};
 $('owner').value=owner;$('orgEvent').value=id;$('orgRoster').tBodies=[el()];
 const env=vm.createContext({URL,Intl,$,document:{createElement:el},formatLocal:d=>d.toISOString().slice(0,16),
  RosterUI:{clear(){},start:d=>rosterStarts.push(d.id),draft:()=>null},PlannerUI:{setEdit(){},guard:()=>null},work:fn=>fn()});
 vm.runInContext(helpers,env,{filename:'meetings.js'});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui'])
  vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
 const b={key:owner,email:owner,hash:'box',ready:true,c:{getProperty:()=>false},rows:[{id,a:start,title:subject,organizer:{address:owner},guests:[guest]}]};
 const ctl=new env.OrganizerController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
  credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>({}),saveJournal:async(...args)=>saves.push(args),async call(_box,_auth,op,body){
   if(op==='GetItem')items.push(body);
   calls.push(op);assert.ok(Object.hasOwn(replies,op),`Неожиданный запрос EWS: ${op}`);return replies[op];
  }});
 let card;
 const inspect=()=>ctl.orgInspect(owner,id);
 env.api={orgInspect:async()=>{card=await inspect();return mapCard(card);},orgPreview:(...args)=>{previewCalls.push(args);assert.fail('Неожиданный предпросмотр');}};
 env.OrganizerUI.bind();
 return {$,calls,items,ctl,inspect,rosterStarts,open:async()=>{await $('orgLoad').onclick();return card;},
  async tryActions(){await $('orgChange').onclick();await $('orgCancel').onclick();},
  noWrites(){assert.equal(previewCalls.length,0);assert.equal(calls.filter(op=>!['GetFolder','GetItem'].includes(op)).length,0);
   assert.equal(saves.length,0);assert.equal(ctl.previews.size,0);}};
}

test('встреча на весь день: карточка с включительным концом, без правки и отмены',async()=>{
 const h=fixture({allDay:true}),d=await h.open(),$=h.$;
 assert.deepEqual([d.allDay,d.canChange,d.canCancel,d.reason],[true,false,false,'OrganizerAllDay']);
 assert.deepEqual([d.start,d.end],[midnight,exclusive]);
 assert.deepEqual({...d.allDayDates},{start:'2026-12-15',end:'2026-12-18'});
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgRoster').tBodies[0].children.length,1);
 assert.equal($('orgEdit').hidden,true);
 assert.equal($('orgCancelBox').hidden,true);
 assert.equal($('orgWarning').textContent,'Встреча на весь день: изменение и отмена из этого окна недоступны');
 assert.equal($('orgAbout').textContent,`Встреча\nОрганизатор: ${owner}\nВесь день: 15.12.2026 — 17.12.2026\nМесто: Переговорная`);
 await h.tryActions();
 assert.deepEqual(h.calls,reads);assert.deepEqual(h.rosterStarts,[]);h.noWrites();
});

async function openDay(options){
 const h=fixture({allDay:true,...options}),d=await h.open();
 await h.tryActions();assert.deepEqual(h.calls,reads);h.noWrites();
 assert.deepEqual([d.canChange,d.canCancel,d.reason],[false,false,'OrganizerAllDay']);
 assert.deepEqual([d.start,d.end],[options.start??midnight,options.end??exclusive].map(v=>new Date(v).toISOString()));
 return {d,line:h.$('orgAbout').textContent.split('\n')[2]};
}
const moscow={start:'2030-07-30T21:00:00Z',end:'2030-07-31T21:00:00Z'};
for(const startZone of ['Russian Standard Time','Europe/Moscow'])test(`orgLoad: 31 июля в Москве (${startZone})`,async()=>{
 const {d,line}=await openDay({...moscow,startZone,endZone:'Europe/Moscow'});
 assert.equal(line,'Весь день: 31.07.2030');
 assert.deepEqual({...d.allDayDates},{start:'2030-07-31',end:'2030-08-01'});
});

test('orgLoad: несколько дней с переходом на летнее время в Берлине',async()=>{
 const {d,line}=await openDay({startZone:'Europe/Berlin',start:'2026-03-27T23:00:00Z',end:'2026-03-30T22:00:00Z'});
 assert.equal(line,'Весь день: 28.03.2026 — 30.03.2026');
 assert.deepEqual({...d.allDayDates},{start:'2026-03-28',end:'2026-03-31'});
});

for(const startZone of [null,'Unknown/Zone'])test(`orgLoad: без достоверной зоны (${startZone}) нет подстановки из UTC или кэша`,async()=>{
 const {d,line}=await openDay({...moscow,startZone,endZone:'Europe/Moscow'});
 assert.equal(d.allDayDates,null);assert.equal(line,'Весь день: —');
});

test('orgLoad: зона отображения не входит в stamp',async()=>{
 const a=await openDay({...moscow,startZone:'Europe/Moscow'}),b=await openDay({...moscow,startZone:null});
 assert.equal(a.d.stamp,b.d.stamp);assert.notEqual(a.line,b.line);
});

test('orgLoad: некорректные даты карточки не заменяются границами UTC',async()=>{
 for(const allDayDates of [undefined,{}, {start:'2026-02-29',end:'2026-03-02'},
  {start:'2026-02-27',end:'2026-02-30'},{start:midnight,end:exclusive},
  {start:'2026-12-15',end:'2026-12-15'},{start:'2026-12-15',end:'2026-12-14'}]){
  const {line}=await openDay({mapCard:d=>({...d,allDayDates})});
  assert.equal(line,'Весь день: —');
 }
});

test('прямые вызовы обработчиков блокируются даже при противоречивых флагах прав',async()=>{
 const h=fixture({allDay:true,mapCard:d=>({...d,canChange:true,canCancel:true})});
 await h.open();await h.tryActions();
 assert.equal(h.$('orgEdit').hidden,true);assert.equal(h.$('orgCancelBox').hidden,true);
 assert.deepEqual(h.calls,reads);h.noWrites();
});

test('прямые пути записи по-прежнему дают OrganizerAllDay без SOAP-записей',async()=>{
 const h=fixture({allDay:true}),{stamp}=await h.inspect(),fault={code:'OrganizerAllDay'};
 for(const [kind,input] of [['change',{subject:'Новая тема',location,start:midnight,end:exclusive}],['cancel',{reason:''}]]){
  await assert.rejects(h.ctl.orgPreview(owner,id,stamp,kind,input),fault);
  await assert.rejects(h.ctl.orgSubmit({key:owner,id,stamp,kind}),fault);
 }
 assert.deepEqual(h.calls,[...reads,...reads,...reads,...reads,...reads]);h.noWrites();
 assert.equal(h.items.length,5);
 for(const body of h.items.slice(1))assert.doesNotMatch(body,/calendar:(Start|End)TimeZone/);
 assert.match(h.items[0],/calendar:StartTimeZone/);assert.match(h.items[0],/calendar:EndTimeZone/);
});

for(const modify of [true,false])test(`часовая встреча сохраняет прежний вид (Modify=${modify})`,async()=>{
 const h=fixture({modify}),d=await h.open(),$=h.$;
 assert.equal(Object.hasOwn(d,'allDayDates'),false);
 assert.deepEqual([d.canChange,d.canCancel,d.reason],[modify,modify,undefined]);
 assert.equal($('orgEdit').hidden,!modify);assert.equal($('orgCancelBox').hidden,!modify);
 assert.equal($('orgWarning').textContent,modify?'':'Некоторые операции недоступны для этой встречи или учётной записи.');
 assert.equal($('orgAbout').textContent,`Встреча\nОрганизатор: ${owner}\n${expectedInstant(morning)} — ${expectedInstant(later)} (часовой пояс компьютера: ${resolvedZone()})\nМесто: Переговорная`);
 assert.deepEqual([$('orgStart').value,$('orgEnd').value],['2026-12-15T09:00','2026-12-15T10:00']);
 assert.deepEqual(h.calls,reads);h.noWrites();
});

for(const modify of [true,false])test(`orgLoad различает повторный час в Нью-Йорке (Modify=${modify})`,async()=>{
 const previous=process.env.TZ,originalZone=resolvedZone(),zone='America/New_York';
 const start='2026-11-01T05:30:00.000Z',end='2026-11-01T06:30:00.000Z';
 try{
  process.env.TZ=zone;
  assert.equal(resolvedZone(),zone);
  const wall=new Date(start).toLocaleString();
  assert.equal(new Date(end).toLocaleString(),wall);
  const h=fixture({modify,start,end}),d=await h.open(),$=h.$;
  assert.deepEqual([d.start,d.end],[start,end]);
  assert.deepEqual([d.canChange,d.canCancel,d.reason],[modify,modify,undefined]);
  assert.equal($('orgEdit').hidden,!modify);assert.equal($('orgCancelBox').hidden,!modify);
  assert.deepEqual(h.calls,reads);h.noWrites();
  assert.equal($('orgAbout').textContent,`Встреча\nОрганизатор: ${owner}\n${wall} UTC-04:00 — ${wall} UTC-05:00 (часовой пояс компьютера: ${zone})\nМесто: Переговорная`);
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(resolvedZone(),originalZone);
 }
});

test('RecurringMaster сохраняет прежнюю карточку и отдельное чтение серии',async()=>{
 const h=fixture({master:true}),d=await h.open(),$=h.$;
 assert.equal(Object.hasOwn(d,'allDayDates'),false);
 assert.deepEqual([d.kind,d.canChange,d.canCancel,d.allDay],['seriesReadOnly',true,true,undefined]);
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($('orgEdit').hidden,true);assert.equal($('orgCancelBox').hidden,true);
 assert.equal($('orgWarning').textContent,'Состав серии может быть неполным. Это не список рассылки.');
 assert.equal($('orgAbout').textContent,[
  'Мастер серии — изменение темы и места','Тема: Встреча',`Организатор: ${owner}`,
  '2026-12-15 09:00:00 — 2026-12-15 10:00:00 (UTC)','Место: Переговорная','Повтор: интервал 1 дн.',
  'Границы: с 2026-12-15; без даты окончания','Исключения: изменённых: неизвестно, удалённых: неизвестно',`Известные адреса: ${guest}`,
 ].join('\n'));
 assert.deepEqual(h.calls,[...reads,'GetItem']);h.noWrites();
});
