'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const ctx=vm.createContext({});
for(const name of ['core','recurrence','meeting-wire','meeting-controller']){
  const file=`xpi/${name}.js`;
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
}
const W=ctx.MeetingWire;
const BASE={subject:'Подготовка',body:'Тезисы',location:'Кабинет 12',start:'2026-12-15T23:00:00.000Z',end:'2026-12-16T00:00:00.000Z',reminder:15,sensitivity:'Private',categories:['Работа']};
const SIG='b'.repeat(64), FOLDER='cal', OWNER='owner@example.invalid';
const DAILY={type:'Daily',interval:2,range:{kind:'none'}};
const WEEKLY={type:'Weekly',interval:1,days:['Tuesday','Friday'],range:{kind:'count',count:3}};
const MONTHLY={type:'AbsoluteMonthly',interval:2,dayOfMonth:15,range:{kind:'date',end:'2027-01-15'}};

// Полный SOAP до добавления повтора; не строится через производственный сериализатор.
const SINGLE='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>Подготовка</t:Subject><t:Body BodyType="Text">Тезисы</t:Body><t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  '<t:Value>bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</t:Value></t:ExtendedProperty><t:Start>2026-12-15T23:00:00.000Z</t:Start><t:End>2026-12-16T00:00:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent>'+
  '<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Кабинет 12</t:Location><t:Categories><t:String>Работа</t:String></t:Categories><t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>15</t:ReminderMinutesBeforeStart><t:Sensitivity>Private</t:Sensitivity>'+
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const xml=input=>W.personal(FOLDER,W.personalDraft(input),SIG);
const exact=(actual,expected)=>a.deepEqual(Buffer.from(actual),Buffer.from(expected));

test('Одиночное личное событие: прежний SOAP байт-в-байт',()=>exact(xml(BASE),SINGLE));
for(const [recurrence,fragment] of [
  [DAILY,'<t:DailyRecurrence><t:Interval>2</t:Interval></t:DailyRecurrence><t:NoEndRecurrence><t:StartDate>2026-12-15</t:StartDate></t:NoEndRecurrence>'],
  [WEEKLY,'<t:WeeklyRecurrence><t:Interval>1</t:Interval><t:DaysOfWeek>Tuesday Friday</t:DaysOfWeek><t:FirstDayOfWeek>Monday</t:FirstDayOfWeek></t:WeeklyRecurrence><t:NumberedRecurrence><t:StartDate>2026-12-15</t:StartDate><t:NumberOfOccurrences>3</t:NumberOfOccurrences></t:NumberedRecurrence>'],
  [MONTHLY,'<t:AbsoluteMonthlyRecurrence><t:Interval>2</t:Interval><t:DayOfMonth>15</t:DayOfMonth></t:AbsoluteMonthlyRecurrence><t:EndDateRecurrence><t:StartDate>2026-12-15</t:StartDate><t:EndDate>2027-01-15</t:EndDate></t:EndDateRecurrence>']
]){
  test(`${recurrence.type}: точный SOAP с повтором в нужном месте и без приглашений`,()=>{
    const request=xml({...BASE,recurrence});
    exact(request,SINGLE.replace('<t:StartTimeZone',`<t:Recurrence>${fragment}</t:Recurrence><t:StartTimeZone`));
    a.deepEqual(request.match(/SendMeetingInvitations="[^"]*"/g),['SendMeetingInvitations="SendToNone"']);
    a.doesNotMatch(request,/Attendees|Resources|Recipients|MeetingRequest/);
  });
}

for(const [name,recurrence] of [
  ['null',null],['undefined',undefined],['массив',[]],['строка','Daily'],
  ['неподдерживаемый тип',{...DAILY,type:'RelativeMonthly'}],
  ['лишний ключ шаблона',{...DAILY,days:['Tuesday']}],
  ['лишний ключ диапазона',{...DAILY,range:{kind:'none',count:3}}],
  ['нет диапазона',{type:'Daily',interval:2}],['неизвестный диапазон',{...DAILY,range:{kind:'forever'}}],
  ['нулевой интервал',{...DAILY,interval:0}],['интервал выше 999',{...DAILY,interval:1000}],
  ['дробный интервал',{...DAILY,interval:1.5}],['строковый интервал',{...DAILY,interval:'2'}],
  ['нет дней',{...WEEKLY,days:undefined}],['пустые дни',{...WEEKLY,days:[]}],
  ['строка вместо дней',{...WEEKLY,days:'Tuesday'}],['неизвестный день',{...WEEKLY,days:['Funday']}],
  ['повтор дня',{...WEEKLY,days:['Friday','Friday']}],['пропуск в массиве дней',{...WEEKLY,days:Array(1)}],
  ['нет числа месяца',{...MONTHLY,dayOfMonth:undefined}],['число месяца выше 31',{...MONTHLY,dayOfMonth:32}],
  ['строковое число месяца',{...MONTHLY,dayOfMonth:'15'}],
  ['нет количества',{...WEEKLY,range:{kind:'count'}}],['нулевое количество',{...WEEKLY,range:{kind:'count',count:0}}],
  ['количество выше 999',{...WEEKLY,range:{kind:'count',count:1000}}],['строковое количество',{...WEEKLY,range:{kind:'count',count:'3'}}],
  ['нет даты окончания',{...MONTHLY,range:{kind:'date'}}],['битая дата окончания',{...MONTHLY,range:{kind:'date',end:'2027-02-29'}}],
  ['окончание раньше начала',{...MONTHLY,range:{kind:'date',end:'2026-12-14'}}],
  ['несовпадающая дата начала',{...DAILY,range:{kind:'none',start:'2026-12-16'}}]
]){
  test(`InvalidRecurrence: ${name}`,()=>a.throws(()=>W.personalDraft({...BASE,recurrence}),{code:'InvalidRecurrence'}));
}

test('Весь день допустим только без повтора',()=>{
  const input={...BASE,start:'2026-12-15T00:00:00.000Z',allDay:true};
  a.equal(W.personalDraft(input).allDay,true);
  a.throws(()=>W.personalDraft({...input,recurrence:DAILY}),{code:'InvalidRecurrence'});
});
for(const key of ['required','optional','resources','attendees','organizer','SendMeetingInvitations']){
  test(`Серия личных событий не принимает поле ${key}`,()=>{
    a.throws(()=>W.personalDraft({...BASE,recurrence:DAILY,[key]:[]}),{code:'InvalidDraft'});
  });
}

const {soap,m,t}=ctx.Ews;
const el=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
const field=(name,value)=>el(t,name,[],{},value);
const response=(op,payload)=>({documentElement:el(soap,'Envelope',[el(soap,'Body',[
  el(m,`${op}Response`,[el(m,'ResponseMessages',[
    el(m,`${op}ResponseMessage`,[el(m,'ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'})
  ])])
])])});
const id=el(t,'ItemId',[],{Id:'id',ChangeKey:'ck'});
const items=(...fields)=>el(m,'Items',[el(t,'CalendarItem',[id,...fields])]);
const dailyBlock=interval=>el(t,'Recurrence',[
  el(t,'DailyRecurrence',[field('Interval',interval)]),el(t,'NoEndRecurrence',[field('StartDate','2026-12-15')])
]);
const master=[el(t,'ParentFolderId',[],{Id:FOLDER}),field('CalendarItemType','RecurringMaster'),
  field('Subject',BASE.subject),field('Start',BASE.start),field('End',BASE.end),field('Location',BASE.location),
  field('IsAllDayEvent','false'),field('IsMeeting','false'),field('IsCancelled','false'),
  field('LegacyFreeBusyStatus','Busy'),field('Sensitivity','Private'),field('ReminderIsSet','true'),
  field('ReminderMinutesBeforeStart','15'),el(t,'Categories',[field('String','Работа')]),dailyBlock('2')];

function boot(fields=master){
  let journal={},serial=0;
  const writes=[];
  const b={key:OWNER,email:OWNER,hash:'test',ready:true,c:{getProperty:()=>false}};
  const documents={
    GetFolder:response('GetFolder',el(m,'Folders',[el(t,'CalendarFolder',[el(t,'FolderId',[],{Id:FOLDER})])])),
    CreateItem:response('CreateItem',items()),GetItem:response('GetItem',items(...fields))
  };
  const parser={parseFromString:op=>documents[op]};
  const ctl=new ctx.MeetingController({
    binding:key=>key===OWNER?b:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    parser:()=>parser,uuid:()=>`token-${++serial}`,hash:s=>createHash('sha256').update(s).digest('hex'),refresh:()=>{},
    readJournal:async()=>journal,saveJournal:async(_,next)=>{journal=next;},
    call:async(_,auth,op,request)=>{if(op==='CreateItem')writes.push(request);return op;}
  });
  return {ctl,writes,parser,preview:input=>ctl.previewPersonal(OWNER,input)};
}

const cats=(...values)=>el(t,'Categories',values.map(v=>field('String',v)));
const minutes=value=>field('ReminderMinutesBeforeStart',value);
for(const extra of [cats('Другое'),minutes('30')]){
  test(`RecurringMaster: повтор ${extra.localName} не подтверждает запись`,async()=>{
    const h=boot([...master,extra]),input={...BASE,recurrence:DAILY};
    const result=await h.ctl.confirm((await h.preview(input)).token);
    a.equal(result.accepted,true);
    a.equal(result.verified,false);
    a.equal(h.writes.length,1);
    a.throws(()=>W.personalCheck(h.parser,'GetItem'),{code:'InvalidResponse'});
  });
}

const checkMaster=(...extra)=>{
  const fields=master.filter(n=>!['Categories','ReminderMinutesBeforeStart'].includes(n.localName));
  return W.personalCheck(boot([...fields,...extra]).parser,'GetItem');
};
test('RecurringMaster: повреждённые категории и минуты отклоняются без обрезки и приведения',()=>{
  const nil=n=>({...n,getAttributeNS:(ns,key)=>ns==='http://www.w3.org/2001/XMLSchema-instance'&&key==='nil'?'true':null});
  const reject=(...fields)=>a.throws(()=>checkMaster(...fields),{code:'InvalidResponse'});
  for(const n of [cats('Работа'),minutes('15')]){
    reject(nil(n));
    reject({...n,namespaceURI:m});
    reject(n,{...n,namespaceURI:m});
  }
  for(const n of [nil(field('String','Работа')),el(m,'String',[],{},'Работа'),field('Value','Работа'),
    el(t,'String',[field('Value','Работа')],{},'Работа')])reject(el(t,'Categories',[n]));
  for(const box of [cats('я'.repeat(256)),cats(...Array.from({length:21},(_,i)=>String(i))),
    cats(' '),cats('А',' А '),cats('\x01'),field('Categories','Работа')])reject(box);
  reject(el(t,'ReminderMinutesBeforeStart',[field('Value','15')],{},'15'));
  for(const value of ['',' 0','-1','+1','1.5','2e1','0x10','9007199254740992'])reject(minutes(value));
});
test('RecurringMaster: порядок категорий не важен, ноль и пустой список не равны пропуску',()=>{
  const {ctl}=boot();
  const draft=categories=>W.personalDraft({...BASE,recurrence:DAILY,reminder:0,categories});
  const read=checkMaster(cats('Работа','Дом'),minutes('0'));
  a.equal(read.reminderMinutes,0);
  a.deepEqual(Array.from(read.categories),['Работа','Дом']);
  a.equal(ctl.matchesPersonal(read,draft(['Дом','Работа'])),true);
  const empty=checkMaster(cats(),minutes('0')),absent=checkMaster();
  a.deepEqual(Array.from(empty.categories),[]);
  a.equal(absent.categories,undefined);
  a.equal(absent.reminderMinutes,undefined);
  a.equal(ctl.matchesPersonal(empty,draft([])),true);
  a.equal(ctl.matchesPersonal(checkMaster(minutes('0')),draft([])),false);
  a.equal(ctl.matchesPersonal(checkMaster(cats()),draft([])),false);
});

for(const [recurrence,summary] of [
  [DAILY,'Повтор: каждые 2 дня; без окончания'],
  [WEEKLY,'Повтор: еженедельно, дни: вторник, пятница; 3 раза'],
  [MONTHLY,'Повтор: раз в 2 месяца 15-го числа; до 2027-01-15']
]){
  test(`${recurrence.type}: личный предпросмотр показывает повтор в формате встречи`,async()=>{
    const h=boot(),input={...BASE,recurrence};
    const v=await h.preview(input);
    const meeting=await h.ctl.previewCreate(OWNER,{...input,required:['guest@example.invalid'],optional:[]});
    a.equal(v.kind,'personal');
    a.equal(v.recurrenceSummary,summary);
    a.equal(v.recurrenceSummary,meeting.recurrenceSummary);
    a.equal(h.writes.length,0);
  });
}

test('Личный предпросмотр без повтора не получает новых полей; null безопасен для представления',async()=>{
  const h=boot(),{token,...view}=await h.preview(BASE);
  a.ok(token);
  a.deepEqual(JSON.parse(JSON.stringify(view)),{kind:'personal',owner:OWNER,...BASE,allDay:false,busy:'Busy',reminder:{set:true,minutes:15},attachments:null});
  a.equal(Object.hasOwn(h.ctl.personalView({...W.personalDraft(BASE),recurrence:null},OWNER),'recurrenceSummary'),false);
});

test('Сверка серии запрашивает правило и подтверждает совпадающий RecurringMaster',async()=>{
  const h=boot(),{token}=await h.preview({...BASE,recurrence:DAILY});
  a.match(W.personalCheckRequest('id'),/<t:FieldURI FieldURI="calendar:Recurrence"\/>/);
  const result=await h.ctl.confirm(token);
  a.equal(result.accepted,true);
  a.equal(result.verified,true);
  a.equal(h.writes.length,1);
  a.match(h.writes[0],/SendMeetingInvitations="SendToNone"/);
});

for(const [name,fields] of [
  ['нет Recurrence',master.filter(el=>el.localName!=='Recurrence')],
  ['нет End',master.filter(el=>el.localName!=='End')],
  ['нет Sensitivity',master.filter(el=>el.localName!=='Sensitivity')],
  ['нет минут напоминания',master.filter(el=>el.localName!=='ReminderMinutesBeforeStart')],
  ['отличается интервал',[...master.slice(0,-1),dailyBlock('3')]],
  ['вместо серии одиночное событие',master.filter(el=>!['CalendarItemType','Recurrence'].includes(el.localName)).concat(field('CalendarItemType','Single'))]
]){
  test(`Сверка не подтверждает серию: ${name}`,async()=>{
    const h=boot(fields),input={...BASE,recurrence:DAILY};
    a.equal(W.personalCheck(h.parser,'GetItem').id,'id');
    const first=await h.ctl.confirm((await h.preview(input)).token);
    a.equal(first.accepted,true);
    a.equal(first.verified,false);
    const again=await h.ctl.confirm((await h.preview(input)).token);
    a.equal(again.duplicate,true);
    a.equal(again.verified,false);
    a.equal(h.writes.length,1);
  });
}
