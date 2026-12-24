'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const key='binding-key',owner='owner@dept.invalid',other='other@dept.invalid',guest='guest@dept.invalid';
const master='series-master',selected='series-exception',single='single-meeting',folder='calendar-1';
const start='2030-07-02T03:30:00Z',end='2030-07-02T04:30:00Z',zone='Eastern Standard Time';
const day='2030-07-01',last='2030-08-26';
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/types',...args);
const m=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/messages',...args);
const s=(...args)=>node('http://schemas.xmlsoap.org/soap/envelope/',...args);
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=(email,route='SMTP')=>t('Mailbox',[field('RoutingType',route),field('EmailAddress',email)]);
const json=value=>JSON.parse(JSON.stringify(value));
function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function item(id,over={}){
 const type=id===master?'RecurringMaster':id===selected?'Exception':'Single',uid=id===single?'single-uid':'series-uid';
 const v={id,type,uid,folder,owner,mine:'Organizer',ck:'ck-'+id,start,end,zone,allDay:false,meeting:true,sent:true,cancelled:false,modify:id===single,
  title:id===master?'Мастер серии':id===single?'Разовая встреча':'Перенесённый экземпляр',seriesId:master,rid:start,bounds:'date',...over};
 const fields={CalendarItemType:v.type,UID:v.uid,Subject:v.title,Location:'Переговорная',Start:v.start,End:v.end,IsAllDayEvent:v.allDay,
  IsMeeting:v.meeting,MeetingRequestWasSent:v.sent,IsCancelled:v.cancelled,IsRecurring:v.type!=='Single',MyResponseType:v.mine};
 const children=[t('ItemId',[],v.ck?{Id:v.id,ChangeKey:v.ck}:{Id:v.id}),t('ParentFolderId',[],{Id:v.folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(v.owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)]),...(id===master?[t('Attendee',[mailbox('/o=Exchange','EX')])]:[])]),
  t('EffectiveRights',[field('Modify',v.modify),field('Delete',true)]),t('ResponseObjects',[t('CancelCalendarItem')]),t('StartTimeZone',[],{Id:v.zone})];
 if(v.type==='RecurringMaster'){
  const bounds=v.bounds==='count'?t('NumberedRecurrence',[field('StartDate',day),field('NumberOfOccurrences',5)]):
   v.bounds==='none'?t('NoEndRecurrence',[field('StartDate',day)]):t('EndDateRecurrence',[field('StartDate',day),field('EndDate',last)]);
  children.push(t('Recurrence',[t('WeeklyRecurrence',[field('Interval',2),field('DaysOfWeek','Monday Wednesday'),field('FirstDayOfWeek','Monday')]),bounds]));
  if(!v.noExceptions)children.push(t('ModifiedOccurrences',[t('Occurrence')]),t('DeletedOccurrences',[t('DeletedOccurrence')]));
 }
 if(v.type==='Exception'||v.type==='Occurrence'){
  if(v.seriesId!==null)children.push(t('SeriesId',[],{Id:v.seriesId}));
  if(v.rid!==null)children.push(field('RecurrenceId',v.rid));
 }
 return t('CalendarItem',children);
}
function fixture(over={}){
 const nodes=new Map(),calls=[],writes=[],saves=[],previewCalls=[];
 const el=()=>({value:'',textContent:'',hidden:true,open:false,dataset:{},children:[],append(n){this.children.push(n);},replaceChildren(){this.children=[];},addEventListener(){},setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},getAttribute(name){return this.attrs?.get(String(name))??null;},removeAttribute(name){this.attrs?.delete(String(name));}});
 function $(id){if(!nodes.has(id)){const n=el();if(id==='orgRoster')n.tBodies=[el()];nodes.set(id,n);}return nodes.get(id);}
 let roster=null,planner=null;
 const env=vm.createContext({Intl,URL,$,document:{createElement:el},work:fn=>fn(),timedInvitationRange:()=> 'Время одиночной встречи',formatLocal:d=>d.toISOString(),
  RosterUI:{clear:()=>{roster=null;},start:d=>{roster=d;},draft:()=>null},PlannerUI:{setEdit:d=>{planner=d;},guard:()=>null}});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','organizer-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
 const b={key,email:owner,hash:'test-box',ready:true,c:{getProperty:()=>false},rows:[master,selected,single].map(id=>({id,a:start,title:id,organizer:{address:owner},guests:[guest]}))};
 const ctl=new env.OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>({}),saveJournal:async(_b,v)=>saves.push(v),async call(box,_auth,op,body){
   assert.equal(box,b);calls.push(op);
   if(op==='GetFolder')return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:over.foreignMailbox&&body.includes(owner)?'other-calendar':folder})])]));
   if(op!=='GetItem'){writes.push(op);throw Error('Неожиданный SOAP: '+op);}
   const id=/<t:ItemId Id="([^"]+)"/.exec(body)?.[1],series=body.includes('calendar:RecurrenceId');
   assert.ok([master,selected,single].includes(id),`Неожиданный ItemId: ${id}`);
   calls[calls.length-1]=[op,id,series?'series':'detail'];
   if(series&&id===master)await over.waitForMaster?.();
   return response(op,m('Items',[item(id,{...over[id],...(series?over.series?.[id]:{})})]));
  }});
 env.api={orgInspect:(k,id)=>ctl.orgInspect(k,id),orgPreview:(...args)=>{previewCalls.push(args);return ctl.orgPreview(...args);}};
 env.review=()=>assert.fail('Карточка открыла подтверждение');env.OrganizerUI.bind();
 $('owner').value=key;
 return {ctl,$,b,calls,previewCalls,editor:()=>({roster,planner}),inspect:(id=master)=>ctl.orgInspect(key,id),
  open(id=master){$('orgEvent').value=id;return env.OrganizerUI.open();},
  noWrites(){assert.deepEqual(writes,[],'SOAP-записи');assert.deepEqual(saves,[],'записи журнала');assert.equal(ctl.previews.size,0,'токены предпросмотра');}};
}

test('карточка мастера: +00:00 и Z обозначают один момент; прежняя зона и граница суток сохранены',async()=>{
 const h=fixture({[master]:{start:start.replace('Z','+00:00'),end:end.replace('Z','+00:00')}});
 const d=await h.inspect(selected);
 assert.equal(d.kind,'seriesReadOnly');
 assert.deepEqual([d.startTz,d.startLocal,d.endLocal],[zone,'2030-07-01 23:30:00','2030-07-02 00:30:00']);
 assert.equal(Object.hasOwn(d,'token'),false);h.noWrites();
});
test('карточка мастера не считает локальное время без зоны временем UTC',async()=>{
 const h=fixture({[master]:{start:start.slice(0,-1)}});
 await assert.rejects(h.inspect(selected),{code:'InvalidDate'});h.noWrites();
});
test('мастер при Modify=false: только чтение, время серии, шаблон, границы и состав',async()=>{
 const h=fixture(),d=await h.inspect();
 assert.equal(d.kind,'seriesReadOnly','тип результата мастера');
 assert.deepEqual([d.key,d.id,d.owner,d.subject,d.location],[key,master,owner,'Мастер серии','Переговорная']);
 assert.deepEqual([d.startTz,d.startLocal,d.endLocal],[zone,'2030-07-01 23:30:00','2030-07-02 00:30:00'],'часовой пояс серии, включая переход даты');
 assert.deepEqual(json(d.recurrence),{type:'Weekly',interval:2,days:['Monday','Wednesday'],firstDay:'Monday',range:{kind:'date',start:day,end:last}});
 assert.deepEqual(json(d.roster),{addresses:[guest],resources:[],complete:false});
 assert.deepEqual(json(d.exceptions),{modified:1,deleted:1});
 assert.match(d.stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual([d.pending,d.canChange,d.canCancel],[false,false,false]);
 for(const prop of ['token','ck'])assert.equal(Object.hasOwn(d,prop),false,`карточка не выдаёт ${prop}`);
 assert.deepEqual(h.calls,['GetFolder','GetFolder',['GetItem',master,'detail'],['GetItem',master,'series']]);
 await h.open();
 const about=h.$('orgAbout').textContent;
 for(const fragment of ['Мастер серии','только чтение','Переговорная',zone,'23:30:00','00:30:00','Понедельник','Среда',day,last,'изменённых: 1','удалённых: 1',guest])assert.ok(about.includes(fragment),fragment);
 assert.match(h.$('orgWarning').textContent,/состав.*неполн/i);
 assert.equal(h.$('orgDetail').hidden,false);
 assert.equal(h.$('orgEdit').hidden,true);
 assert.equal(h.$('orgCancelBox').hidden,true);
 for(const button of ['orgChange','orgCancel'])await assert.rejects(h.$(button).onclick(),{message:'Откройте встречу заново.'});
 assert.deepEqual(h.previewCalls,[]);h.noWrites();
});

test('из экземпляра читается связанный мастер, а не перенесённое время строки',async()=>{
 for(const type of ['Occurrence','Exception']){
  const h=fixture({[selected]:{type,start:'2030-07-09T15:00:00Z',end:'2030-07-09T16:00:00Z'}}),d=await h.inspect(selected);
  assert.equal(d.kind,'seriesReadOnly');assert.equal(d.id,master);assert.equal(d.key,key);assert.equal(d.startLocal,'2030-07-01 23:30:00');
  assert.ok(h.calls.some(c=>Array.isArray(c)&&c[1]===master&&c[2]==='series'));
  await assert.rejects(h.ctl.orgPreview(key,selected,undefined,'cancel',{reason:''},{}),{code:'OrganizerSeries'});
  h.noWrites();
 }
});

test('границы по числу повторов и без даты окончания, отсутствие списков исключений',async()=>{
 for(const [bounds,range,label] of [['count',{kind:'count',start:day,count:5},'повторов: 5'],['none',{kind:'none',start:day},'без даты окончания']]){
  const h=fixture({[master]:{bounds,noExceptions:true}}),d=await h.inspect();
  assert.deepEqual(json(d.recurrence.range),range);assert.deepEqual(json(d.exceptions),{modified:0,deleted:0});
  assert.deepEqual(json(d.exceptionLists),{modified:false,deleted:false});
  await h.open();assert.ok(h.$('orgAbout').textContent.includes(label));
  assert.match(h.$('orgAbout').textContent,/^Исключения: изменённых: неизвестно, удалённых: неизвестно$/m);h.noWrites();
 }
});

for(const [label,over,id,code] of [
 ['чужой ящик',{foreignMailbox:true},master,'WrongPrincipal'],
 ['чужой организатор',{[master]:{owner:other}},master,'NotOrganizer'],
 ['чужая папка строки',{[master]:{folder:'foreign'}},master,'WrongFolder'],
 ['чужая папка мастера',{[master]:{folder:'foreign'}},selected,'WrongFolder'],
 ['весь день',{[master]:{allDay:true}},master,'OrganizerAllDay'],
 ['весь день у связанного мастера',{[master]:{allDay:true}},selected,'OrganizerAllDay'],
 ['нет SeriesId',{[selected]:{seriesId:null}},selected,'InvalidResponse'],
 ['SeriesId совпадает с Id экземпляра',{[selected]:{seriesId:selected}},selected,'InvalidResponse'],
 ['RecurrenceId отсутствует',{[selected]:{rid:null}},selected,'InvalidResponse'],
 ['RecurrenceId не момент',{[selected]:{rid:''}},selected,'InvalidResponse'],
 ['UID мастера отличается',{[master]:{uid:'other-uid'}},selected,'InvalidResponse'],
 ['UID изменился между чтениями строки',{series:{[selected]:{uid:'other-uid'}}},selected,'InvalidResponse'],
 ['организатор мастера чужой',{[master]:{owner:other}},selected,'NotOrganizer'],
 ['ответ мастера не на запрошенный Id',{series:{[master]:{id:'other-id'}}},master,'InvalidResponse'],
 ['нет версии у экземпляра',{[selected]:{ck:null}},selected,'InvalidResponse'],
])test(`нет карточки: ${label}`,async()=>{
 const h=fixture(over);
 await assert.rejects(h.inspect(id),{code});h.noWrites();
});

test('только строка из выбранного списка может открыть карточку',async()=>{
 const h=fixture();h.b.rows[0].organizer.address=other;
 await assert.rejects(h.inspect(),{code:'NotOrganizer'});assert.deepEqual(h.calls,[]);h.noWrites();
});

test('разовая встреча сохраняет редактор и stamp; карточка не наследует редактор и не загрязняет его',async()=>{
 const h=fixture();const d=await h.inspect(single);
 assert.equal(Object.hasOwn(d,'kind'),false);assert.equal(d.canChange,true);assert.equal(d.canCancel,true);assert.match(d.stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual(h.calls,['GetFolder','GetFolder',['GetItem',single,'detail']]);
 await h.open(single);
 assert.equal(h.$('orgEdit').hidden,false);assert.equal(h.$('orgCancelBox').hidden,false);assert.equal(h.editor().planner.id,single);
 await h.open(master);
 assert.equal(h.$('orgEdit').hidden,true);assert.equal(h.$('orgCancelBox').hidden,true);assert.deepEqual(h.editor(),{roster:null,planner:null});
 assert.equal(h.$('orgSubject').value,'');
 assert.equal(h.$('orgRoster').tBodies[0].children.length,0);
 await h.open(single);
 assert.equal(h.$('orgEdit').hidden,false);assert.equal(h.$('orgCancelBox').hidden,false);
 assert.equal(h.$('orgAbout').textContent.includes('серии'),false);assert.equal(h.$('orgWarning').textContent,'');
 assert.equal(h.$('orgSubject').value,'Разовая встреча');assert.equal(h.editor().roster.stamp,d.stamp);assert.equal(h.editor().planner.id,single);
 assert.equal(h.$('orgRoster').tBodies[0].children.length,1);
 assert.deepEqual(h.previewCalls,[]);h.noWrites();
 const unversioned=fixture({[single]:{ck:null}}),u=await unversioned.inspect(single);
 assert.equal(u.canChange,false);assert.equal(u.canCancel,false);
 await assert.rejects(unversioned.ctl.orgPreview(key,single,u.stamp,'cancel',{reason:''},{}),{code:'OrganizerRights'});unversioned.noWrites();
});

test('запоздавшая карточка не перерисовывает уже открытый редактор',async()=>{
 let markStarted,release;
 const started=new Promise(resolve=>{markStarted=resolve;}),waiting=new Promise(resolve=>{release=resolve;});
 const h=fixture({waitForMaster:()=>{markStarted();return waiting;}}),late=h.open();
 await started;
 await h.open(single);release();await late;
 assert.match(h.$('orgAbout').textContent,/Разовая встреча/);
 assert.equal(h.$('orgEdit').hidden,false);assert.equal(h.editor().planner.id,single);h.noWrites();
});
