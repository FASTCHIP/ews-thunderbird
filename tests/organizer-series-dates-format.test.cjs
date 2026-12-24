'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

// Задаём зону машины только для процесса теста; форматирование Date/Intl остаётся нативным.
const resolvedZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const previousTz=process.env.TZ,originalZone=resolvedZone();
before(()=>{process.env.TZ='Europe/Moscow';assert.equal(resolvedZone(),'Europe/Moscow');});
after(()=>{
 process.env.TZ=previousTz??originalZone;
 if(previousTz===undefined)delete process.env.TZ;
 assert.equal(resolvedZone(),originalZone);
});

const key='binding-key',id='series-master',folder='calendar-1';
const owner='owner@dept.invalid',guest='guest@dept.invalid';
const start='2030-07-01T00:00:00Z',end='2030-07-01T01:00:00Z',startTz='Eastern Standard Time';
const ns=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({
 namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
});
const t=ns('http://schemas.microsoft.com/exchange/services/2006/types');
const m=ns('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=ns('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('RoutingType','SMTP'),field('EmailAddress',email)]);
const modified=(...fields)=>t('Occurrence',fields);
const deleted=(...fields)=>t('DeletedOccurrence',fields);
const changedBlock=entries=>t('ModifiedOccurrences',entries);
const cancelledBlock=entries=>t('DeletedOccurrences',entries);
const plain=value=>JSON.parse(JSON.stringify(value));

function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function master(blocks){
 const fields={CalendarItemType:'RecurringMaster',UID:'series-uid',Subject:'Мастер серии',Start:start,End:end,
  IsAllDayEvent:false,IsMeeting:true,MeetingRequestWasSent:true,IsCancelled:false,IsRecurring:true,MyResponseType:'Organizer'};
 return response('GetItem',m('Items',[t('CalendarItem',[
  t('ItemId',[],{Id:id,ChangeKey:'ck-master'}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('StartTimeZone',[],{Id:startTz}),
  t('Organizer',[mailbox(owner)]),t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),
  t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2030-06-30')])]),
  ...blocks
 ])]));
}

function fixture(blocks,{dateLists='wire',omitLines=false,noZone=false}={}){
 const nodes=new Map();
 const element=()=>({value:'',textContent:'',hidden:true,dataset:{},addEventListener(){}});
 function $(name){if(!nodes.has(name))nodes.set(name,element());return nodes.get(name);}
 const env=vm.createContext({$,document:{createElement:element},work:fn=>fn(),
  RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui']){
  const path=`xpi/${name}.js`;
  vm.runInContext(fs.readFileSync(path,'utf8'),env,{filename:path});
 }
 const binding={key,email:owner,ready:true,c:{getProperty:()=>false},
  rows:[{id,a:start,title:id,organizer:{address:owner},guests:[guest]}]};
 const parser=()=>({parseFromString:doc=>doc});
 const detail=master([]),series=master(blocks);
 const ctl=new env.OrganizerController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser,hash:v=>createHash('sha256').update(v).digest('hex'),readJournal:async()=>({}),
  async call(box,_auth,op,body){
   assert.equal(box,binding);
   if(op==='GetFolder')return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
   assert.equal(op,'GetItem');
   return body.includes('calendar:ModifiedOccurrences')?series:detail;
  }});
 if(dateLists!=='wire'){
  // Реальный парсер всегда выдаёт массивы. Моделируем необязательные поля на входе контроллера.
  const wire=ctl.W;
  ctl.W={...wire,series(...args){
   const parsed=wire.series(...args);
   for(const name of ['modifiedDates','deletedDates']){
    if(dateLists==='omit')delete parsed[name];else parsed[name]=null;
   }
   return parsed;
  }};
 }
 let card,summaryUtc;
 env.api={async orgInspect(...args){
  card=await ctl.orgInspect(...args);
  // Моделируем только поле ответа родителя на границе формы.
  if(summaryUtc!==undefined)card={...card,exceptionSummaryUtc:summaryUtc};
  if(noZone)vm.runInContext('Intl.DateTimeFormat.prototype.resolvedOptions=()=>({})',env);
  if(!omitLines)return card;
  const view={...card};
  delete view.exceptionLines;
  return view;
 }};
 $('owner').value=key;
 $('orgEvent').value=id;
 return {wire:()=>plain(env.MeetingWire.series(parser(),series)),async open(summary){
  summaryUtc=summary;
  await env.OrganizerUI.open();
  assert.equal($('orgDetail').hidden,false);
  return {card:plain(card),lines:$('orgAbout').textContent.split('\n')};
 }};
}

function cardLines(summary,...dates){
 return ['Мастер серии — только чтение','Тема: Мастер серии','Организатор: owner@dept.invalid',
  '2030-06-30 20:00:00 — 2030-06-30 21:00:00 (Eastern Standard Time)',
  'Место: не указано','Повтор: интервал 1 дн.','Границы: с 2030-06-30; без даты окончания',
  summary,...(dates.length?['Даты исключений — часовой пояс компьютера: Europe/Moscow']:[]),
  ...dates,'Известные адреса: guest@dept.invalid'];
}
const noon=day=>`2030-07-${day}T12:00:00Z`;
const normalized=days=>days.map(day=>`2030-07-${day}T12:00:00.000Z`);

test('форма без mount: перенос и пропуск в UTC отдельно от местных дат, без следов в следующей карточке',async()=>{
 const h=fixture([
  changedBlock([modified(field('OriginalStart',start),field('Start',end))]),
  cancelledBlock([deleted(field('Start','2030-07-07T22:00:00Z'))])
 ]);
 const pair='Перенос: 01.07.2030 00:00 → 01.07.2030 01:00';
 const skip='Пропуск: 07.07.2030 22:00';
 const legacy=cardLines('Исключения: изменённых: 1, удалённых: 1',
  'Изменённые экземпляры: 01.07.2030','Отменённые экземпляры: 08.07.2030');
 const expected=legacy.slice();
 expected.splice(expected.indexOf('Даты исключений — часовой пояс компьютера: Europe/Moscow'),0,
  'Время исключений (UTC):',pair,skip);
 assert.deepEqual((await h.open(pair+'\n'+skip)).lines,expected);
 assert.deepEqual((await h.open()).lines,legacy);
 for(const empty of ['', '  ', null, [pair]])assert.deepEqual((await h.open(empty)).lines,legacy);
});

test('смешанные исключения: счётчики по записям, остаток по разобранным датам',async()=>{
 const changed=['08','01','05','03','02','06','07'],cancelled=['18','11','15','13','12','16'];
 const h=fixture([
  changedBlock([modified(field('OriginalStart',noon('08')),field('Start',noon('09'))),modified(),
   ...changed.slice(1).map(day=>modified(field('Start',noon(day))))]),
  cancelledBlock([deleted(),...cancelled.map(day=>deleted(field('Start',noon(day)))),deleted()])
 ]);
 // При пропущенных датах общий счётчик больше показанного числа дат даже с учётом «и ещё»:
 // 8 записей каждого вида, а дат 7 и 6. Сводка выводится один раз, отдельно от строк дат.
 const counts={modified:8,deleted:8};
 const wire=h.wire();
 assert.deepEqual(wire.exceptions,counts);
 assert.deepEqual(wire.modifiedDates,normalized(changed));
 assert.deepEqual(wire.deletedDates,normalized(cancelled));
 const {card,lines}=await h.open();
 assert.deepEqual(card.exceptions,counts);
 // Негативный контроль: в отдельной копии исходника в памяти считать остаток от общего
 // счётчика; тогда вместо «и ещё 2» и «и ещё 1» обе строки получат «и ещё 3».
 assert.deepEqual(lines,cardLines('Исключения: изменённых: 8, удалённых: 8',
  'Изменённые экземпляры: 08.07.2030, 01.07.2030, 05.07.2030, 03.07.2030, 02.07.2030 и ещё 2',
  'Отменённые экземпляры: 18.07.2030, 11.07.2030, 15.07.2030, 13.07.2030, 12.07.2030 и ещё 1'));
});

test('интервал в startTz, даты исключений в зоне машины, а не в UTC или startTz',async()=>{
 const h=fixture([
  changedBlock([modified(field('OriginalStart',start))]),
  cancelledBlock([deleted(field('Start','2030-07-07T22:00:00Z'))])
 ]);
 // Полночь 1 июля UTC — ещё 30 июня в Нью-Йорке, но уже 1 июля в Москве.
 // Поздний вечер 7 июля UTC — уже 8 июля в Москве; это отличает зону машины от UTC.
 const {lines}=await h.open();
 assert.deepEqual(lines,cardLines('Исключения: изменённых: 1, удалённых: 1',
  'Изменённые экземпляры: 01.07.2030','Отменённые экземпляры: 08.07.2030'));
});

for(const [label,blocks] of [['пустые списки',[changedBlock([]),cancelledBlock([])]],['нет полей списков',[]]]){
 test(`нет дат исключений: ${label}`,async()=>{
  const h=fixture(blocks),wire=h.wire();
  assert.deepEqual(wire.exceptions,{modified:0,deleted:0});
  assert.deepEqual(wire.modifiedDates,[]);
  assert.deepEqual(wire.deletedDates,[]);
  const {card,lines}=await h.open();
  assert.deepEqual(card.exceptionLines,[]);
  assert.deepEqual(card.exceptionLists,{modified:blocks.length>0,deleted:blocks.length>0});
  assert.deepEqual(lines,cardLines(blocks.length?'Исключений нет':'Исключения: изменённых: неизвестно, удалённых: неизвестно'));
 });
}

test('без идентификатора зоны компьютера нет двоеточия и подстановки зоны серии',async()=>{
 const h=fixture([changedBlock([modified(field('OriginalStart',start))])],{noZone:true});
 const {lines}=await h.open();
 const i=lines.indexOf('Изменённые экземпляры: 01.07.2030');
 assert.equal(lines[i-1],'Даты исключений — часовой пояс компьютера');
});

test('есть счётчики, но без разобранных дат нет подписи часового пояса',async()=>{
 const h=fixture([changedBlock([modified()]),cancelledBlock([deleted()])]);
 const {card,lines}=await h.open();
 assert.deepEqual(card.exceptionLines,[]);
 assert.deepEqual(lines,cardLines('Исключения: изменённых: 1, удалённых: 1'));
});

for(const dateLists of ['omit','null']){
 test(`необязательные списки дат (${dateLists}) и отсутствие строк дат в представлении`,async()=>{
  const h=fixture([changedBlock([modified(field('OriginalStart',start))]),cancelledBlock([deleted()])],
   {dateLists,omitLines:true});
  const {card,lines}=await h.open();
  assert.deepEqual(card.exceptionLines,[]);
  assert.deepEqual(lines,cardLines('Исключения: изменённых: 1, удалённых: 1'));
 });
}
