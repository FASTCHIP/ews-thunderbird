'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const key='binding-key',id='series-master',owner='owner@dept.invalid',guest='guest@dept.invalid',folder='calendar-1';
const start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const ns=(namespaceURI)=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=ns('http://schemas.microsoft.com/exchange/services/2006/types');
const m=ns('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=ns('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('RoutingType','SMTP'),field('EmailAddress',email)]);
const modified=(original,moved)=>t('Occurrence',[
 ...(original===undefined?[]:[field('OriginalStart',original)]),...(moved===undefined?[]:[field('Start',moved)])]);
const deleted=date=>t('DeletedOccurrence',[field('Start',date)]);
const localIso=day=>new Date(2030,6,day,23,30).toISOString();
const json=value=>JSON.parse(JSON.stringify(value));

function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function master(blocks){
 const fields={CalendarItemType:'RecurringMaster',UID:'series-uid',Subject:'Мастер серии',Start:start,End:end,
  IsAllDayEvent:false,IsMeeting:true,MeetingRequestWasSent:true,IsCancelled:false,IsRecurring:true,MyResponseType:'Organizer'};
 return t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:'ck-master'}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',true),field('Delete',true)]),
  t('ResponseObjects',[t('CancelCalendarItem')]),t('Recurrence',[
   t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2030-07-01')])]),...blocks]);
}
function fixture(changed=[],cancelled=[]){
 const calls=[],writes=[],saves=[],nodes=new Map();
 const el=()=>({value:'',textContent:'',hidden:true,open:false,dataset:{},children:[],append(n){this.children.push(n);},replaceChildren(){this.children=[];},addEventListener(){},setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},getAttribute(name){return this.attrs?.get(String(name))??null;},removeAttribute(name){this.attrs?.delete(String(name));}});
 function $(name){if(!nodes.has(name)){const n=el();if(name==='orgRoster')n.tBodies=[el()];nodes.set(name,n);}return nodes.get(name);}
 const env=vm.createContext({Intl,URL,$,document:{createElement:el},work:fn=>fn(),
  RosterUI:{clear(){}},PlannerUI:{setEdit(){}},review:()=>assert.fail('Карточка открыла подтверждение')});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','organizer-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
 const b={key,email:owner,ready:true,c:{getProperty:()=>false},rows:[{id,a:start,title:id,organizer:{address:owner},guests:[guest]}]};
 const blocks=[...(changed.length?[t('ModifiedOccurrences',changed)]:[]),...(cancelled.length?[t('DeletedOccurrences',cancelled)]:[])];
 const seriesResponse=response('GetItem',m('Items',[master(blocks)]));
 const parser=()=>({parseFromString:doc=>doc});
 const ctl=new env.OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser,hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>({}),saveJournal:async(_b,v)=>saves.push(v),
  async call(box,_auth,op,body){
   assert.equal(box,b);
   if(op==='GetFolder'){calls.push(op);return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));}
   if(op!=='GetItem'){writes.push(op);assert.fail(`Неожиданный SOAP: ${op}`);}
   assert.ok(body.includes(`<t:ItemId Id="${id}"`));
   const series=body.includes('calendar:RecurrenceId');
   calls.push(series?'series':'detail');
   return series?seriesResponse:response(op,m('Items',[master([])]));
  }});
 env.api={orgInspect:(...args)=>ctl.orgInspect(...args),orgPreview:()=>assert.fail('Карточка запросила предпросмотр')};
 env.OrganizerUI.bind();$('owner').value=key;$('orgEvent').value=id;
 return {$,calls,inspect:()=>ctl.orgInspect(key,id),open:()=>env.OrganizerUI.open(),
  wire:()=>env.MeetingWire.series(parser(),seriesResponse),
  noWrites(){assert.deepEqual(writes,[]);assert.deepEqual(saves,[]);assert.equal(ctl.previews.size,0);}};
}

const reads=['GetFolder','GetFolder','detail','series'];
test('мастер без исключений: списки пусты, строк с датами нет',async()=>{
 const h=fixture(),wire=h.wire(),card=await h.inspect();
 assert.deepEqual(json(wire.exceptions),{modified:0,deleted:0});
 assert.deepEqual(json(wire.modifiedDates),[]);assert.deepEqual(json(wire.deletedDates),[]);
 assert.deepEqual(json(card.exceptionLines),[]);
 assert.deepEqual(h.calls,reads);h.noWrites();
});
test('две исходные даты изменений в порядке ответа и одна дата отмены',async()=>{
 const h=fixture([modified(localIso(8),localIso(9)),modified(localIso(1),localIso(2))],[deleted(localIso(15))]);
 const wire=h.wire(),card=await h.inspect();
 assert.deepEqual(json(wire.modifiedDates),[localIso(8),localIso(1)]);
 assert.deepEqual(json(wire.deletedDates),[localIso(15)]);
 assert.deepEqual(json(card.exceptions),{modified:2,deleted:1});
 assert.deepEqual(json(card.exceptionLines),['Изменённые экземпляры: 08.07.2030, 01.07.2030','Отменённые экземпляры: 15.07.2030']);
 assert.deepEqual(h.calls,reads);h.noWrites();
});
test('семь изменений: пять дат и остаток',async()=>{
 const h=fixture(Array.from({length:7},(_,i)=>modified(localIso(i+1))));
 const card=await h.inspect();
 assert.deepEqual(json(card.exceptionLines),['Изменённые экземпляры: 01.07.2030, 02.07.2030, 03.07.2030, 04.07.2030, 05.07.2030 и ещё 2']);
 h.noWrites();
});
test('если OriginalStart отсутствует, берётся Start и нормализуется смещение',()=>{
 const h=fixture([modified(undefined,'2030-07-02T03:30:00+02:00')]);
 assert.deepEqual(json(h.wire().modifiedDates),['2030-07-02T01:30:00.000Z']);
});
test('51-я запись не разбирается; счётчики отражают весь ответ, строки — первые 50 записей',async()=>{
 const dates=Array.from({length:50},(_,i)=>localIso(i+1));
 const h=fixture([...dates.map(date=>modified(date)),modified('не дата')],[...dates.map(deleted),deleted('не дата')]);
 const wire=h.wire(),card=await h.inspect();
 assert.deepEqual(json(wire.exceptions),{modified:51,deleted:51});
 assert.deepEqual(json(wire.modifiedDates),dates);assert.deepEqual(json(wire.deletedDates),dates);
 assert.deepEqual(json(card.exceptionLines),[
  'Изменённые экземпляры: 01.07.2030, 02.07.2030, 03.07.2030, 04.07.2030, 05.07.2030 и ещё 45',
  'Отменённые экземпляры: 01.07.2030, 02.07.2030, 03.07.2030, 04.07.2030, 05.07.2030 и ещё 45']);
 h.noWrites();
});
for(const [label,changed,cancelled] of [
 ['пустой OriginalStart не заменяется валидным Start',[modified('',localIso(1))],[]],
 ['несуществующая календарная дата',[modified('2030-02-30T13:00:00Z')],[]],
 ['битый Start отмены на позиции 50',[],[...Array.from({length:49},(_,i)=>deleted(localIso(i+1))),deleted('2030-08-01T13:00:00')]],
])test(`InvalidResponse до построения карточки: ${label}`,async()=>{
 const h=fixture(changed,cancelled);
 assert.throws(h.wire,{code:'InvalidResponse'});
 await assert.rejects(h.open(),{code:'InvalidResponse'});
 assert.equal(h.$('orgDetail').hidden,true);assert.equal(h.$('orgAbout').textContent,'');
 assert.deepEqual(h.calls,reads);h.noWrites();
});
test('карточка с исключениями остаётся только для чтения',async()=>{
 const h=fixture([modified(localIso(1))],[deleted(localIso(2))]),card=await h.inspect();
 assert.equal(card.kind,'seriesReadOnly');
 assert.match(card.stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual([card.pending,card.canChange,card.canCancel],[false,true,true]);
 for(const prop of ['token','ck'])assert.equal(Object.hasOwn(card,prop),false,prop);
 await h.open();
 assert.equal(h.$('orgDetail').hidden,false);assert.equal(h.$('orgEdit').hidden,true);assert.equal(h.$('orgCancelBox').hidden,true);
 // Даты исключений доходят до самой карточки, а не остаются только в ответе контроллера.
 assert.match(h.$('orgAbout').textContent,/Изменённые экземпляры: \d\d\.\d\d\.\d{4}/);
 assert.match(h.$('orgAbout').textContent,/Отменённые экземпляры: \d\d\.\d\d\.\d{4}/);
 for(const button of ['orgChange','orgCancel'])await assert.rejects(h.$(button).onclick(),{message:'Откройте встречу заново.'});
 assert.deepEqual(h.calls,[...reads,...reads]);h.noWrites();
});
