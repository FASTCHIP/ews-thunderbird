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
function fixture({allDay=false,master=false,modify=true,start=allDay?midnight:morning,end=allDay?exclusive:later,mapCard=d=>d}={}){
 const calls=[],previewCalls=[],saves=[],rosterStarts=[];
 const fields={Subject:subject,Location:location,UID:'uid-1',Start:start,End:end,IsAllDayEvent:allDay,IsMeeting:true,
  IsCancelled:false,IsRecurring:master,CalendarItemType:master?'RecurringMaster':'Single',MeetingRequestWasSent:true,MyResponseType:'Organizer'};
 const item=t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:'version-1'}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',modify),field('Delete',true)]),
  t('ResponseObjects',[t('CancelCalendarItem')]),t('StartTimeZone',[],{Id:'UTC'})]);
 if(master)item.children.push(t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2026-12-15')])]));
 const replies={GetItem:response('GetItem',m('Items',[item])),
  GetFolder:response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]))};
 const el=()=>({value:'',textContent:'',hidden:false,children:[],dataset:{},append(...nodes){this.children.push(...nodes);},
  replaceChildren(){this.children=[];},addEventListener(){},setAttribute(){}});
 const nodes=new Map();
 const $=key=>{if(!nodes.has(key))nodes.set(key,el());return nodes.get(key);};
 $('owner').value=owner;$('orgEvent').value=id;$('orgRoster').tBodies=[el()];
 const time=value=>value.slice(11,16);
 const dates=(a,b)=>`${a.slice(8,10)}.${a.slice(5,7)}.${a.slice(0,4)}, ${time(a)} — ${b.slice(8,10)}.${b.slice(5,7)}.${b.slice(0,4)}, ${time(b)}`;
 const env=vm.createContext({URL,Intl,$,document:{createElement:el},dates,formatLocal:d=>d.toISOString().slice(0,16),
  RosterUI:{clear(){},start:d=>rosterStarts.push(d.id),draft:()=>null},PlannerUI:{setEdit(){},guard:()=>null},work:fn=>fn()});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui'])
  vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
 const b={key:owner,email:owner,hash:'box',ready:true,c:{getProperty:()=>false},rows:[{id,a:start,title:subject,organizer:{address:owner},guests:[guest]}]};
 const ctl=new env.OrganizerController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
  credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>({}),saveJournal:async(...args)=>saves.push(args),async call(_box,_auth,op){
   calls.push(op);assert.ok(Object.hasOwn(replies,op),`Неожиданный запрос EWS: ${op}`);return replies[op];
  }});
 let card;
 const inspect=()=>ctl.orgInspect(owner,id);
 env.api={orgInspect:async()=>{card=await inspect();return mapCard(card);},orgPreview:(...args)=>{previewCalls.push(args);assert.fail('Неожиданный предпросмотр');}};
 env.OrganizerUI.bind();
 return {$,calls,ctl,inspect,rosterStarts,open:async()=>{await $('orgLoad').onclick();return card;},
  async tryActions(){await $('orgChange').onclick();await $('orgCancel').onclick();},
  noWrites(){assert.equal(previewCalls.length,0);assert.equal(calls.filter(op=>!['GetFolder','GetItem'].includes(op)).length,0);
   assert.equal(saves.length,0);assert.equal(ctl.previews.size,0);}};
}

test('встреча на весь день: карточка с включительным концом, без правки и отмены',async()=>{
 const h=fixture({allDay:true}),d=await h.open(),$=h.$;
 assert.deepEqual([d.allDay,d.canChange,d.canCancel,d.reason],[true,false,false,'OrganizerAllDay']);
 assert.deepEqual([d.start,d.end],[midnight,exclusive]);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgRoster').tBodies[0].children.length,1);
 assert.equal($('orgEdit').hidden,true);
 assert.equal($('orgCancelBox').hidden,true);
 assert.equal($('orgWarning').textContent,'Встреча на весь день: изменение и отмена из этого окна недоступны');
 assert.equal($('orgAbout').textContent,`Встреча\nОрганизатор: ${owner}\nВесь день: 15.12.2026 — 17.12.2026\nМесто: Переговорная`);
 await h.tryActions();
 assert.deepEqual(h.calls,reads);assert.deepEqual(h.rosterStarts,[]);h.noWrites();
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
});

for(const modify of [true,false])test(`часовая встреча сохраняет прежний вид (Modify=${modify})`,async()=>{
 const h=fixture({modify}),d=await h.open(),$=h.$;
 assert.deepEqual([d.canChange,d.canCancel,d.reason],[modify,modify,undefined]);
 assert.equal($('orgEdit').hidden,!modify);assert.equal($('orgCancelBox').hidden,!modify);
 assert.equal($('orgWarning').textContent,modify?'':'Некоторые операции недоступны для этой встречи или учётной записи.');
 assert.equal($('orgAbout').textContent,`Встреча\nОрганизатор: ${owner}\n15.12.2026, 09:00 — 15.12.2026, 10:00\nМесто: Переговорная`);
 assert.deepEqual([$('orgStart').value,$('orgEnd').value],['2026-12-15T09:00','2026-12-15T10:00']);
 assert.deepEqual(h.calls,reads);h.noWrites();
});

test('RecurringMaster сохраняет прежнюю карточку и отдельное чтение серии',async()=>{
 const h=fixture({master:true}),d=await h.open(),$=h.$;
 assert.deepEqual([d.kind,d.canChange,d.canCancel,d.allDay],['seriesReadOnly',true,true,undefined]);
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($('orgEdit').hidden,true);assert.equal($('orgCancelBox').hidden,true);
 assert.equal($('orgWarning').textContent,'Состав серии может быть неполным. Это не список рассылки.');
 assert.equal($('orgAbout').textContent,[
  'Мастер серии — изменение темы и места','Тема: Встреча',`Организатор: ${owner}`,
  '2026-12-15 09:00:00 — 2026-12-15 10:00:00 (UTC)','Место: Переговорная','Повтор: интервал 1 дн.',
  'Границы: с 2026-12-15; без даты окончания','Исключений нет',`Известные адреса: ${guest}`,
 ].join('\n'));
 assert.deepEqual(h.calls,[...reads,'GetItem']);h.noWrites();
});
