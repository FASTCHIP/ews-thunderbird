'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const ctx = vm.createContext({URL, Intl});
for(const name of ['core.js','meeting-wire.js','recurrence.js','meeting-controller.js']) {
  const file = 'xpi/' + name;
  vm.runInContext(readFileSync(file, 'utf8'), ctx, {filename:file});
}
const W = ctx.MeetingWire, R = ctx.Recurrence;
const owner = 'owner@example.invalid', sig = '0123456789abcdef'.repeat(4);
const input = {
  subject:'План & этапы', body:'<план>', location:'Комната',
  start:'2026-12-15T23:45:00.000Z', end:'2026-12-16T00:15:00.000Z',
  required:['a@example.invalid'], optional:['b@example.invalid'], resources:['room@example.invalid'],
  categories:['А & Б'], reminder:0, sensitivity:'Private', busy:'Tentative'
};
const legacy = '<?xml version="1.0" encoding="utf-8"?>' +
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">' +
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>' +
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="f&lt;&amp;"/></m:SavedItemFolderId><m:Items><t:CalendarItem>' +
  '<t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;план&gt;</t:Body><t:ExtendedProperty>' +
  '<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>' +
  '<t:Value>0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef</t:Value></t:ExtendedProperty>' +
  '<t:Start>2026-12-15T23:45:00.000Z</t:Start><t:End>2026-12-16T00:15:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent>' +
  '<t:LegacyFreeBusyStatus>Tentative</t:LegacyFreeBusyStatus><t:Location>Комната</t:Location>' +
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>a@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>' +
  '<t:OptionalAttendees><t:Attendee><t:Mailbox><t:EmailAddress>b@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:OptionalAttendees>' +
  '<t:Resources><t:Attendee><t:Mailbox><t:EmailAddress>room@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:Resources>' +
  '<t:Categories><t:String>А &amp; Б</t:String></t:Categories><t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>0</t:ReminderMinutesBeforeStart><t:Sensitivity>Private</t:Sensitivity>' +
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';

test('CreateItem без повтора совпадает с исходным запросом побайтно', () => {
  const v = W.draft(input, owner);
  assert.equal(Object.hasOwn(v, 'recurrence'), false);
  assert.deepEqual(Buffer.from(W.create('f<&', v, sig)), Buffer.from(legacy));
});

const daily = {type:'Daily',interval:3,range:{kind:'none'}};
const weekly = {type:'Weekly',interval:1,days:['Monday','Thursday'],range:{kind:'count',count:5}};
const monthly = {type:'AbsoluteMonthly',interval:1,dayOfMonth:31,range:{kind:'date',end:'2027-03-31'}};
const start = '2026-12-15';
const normalize = recurrence => W.draft({...input,recurrence}, owner);
const json = v => JSON.parse(JSON.stringify(v));
const cases = [
  [daily, {...daily,range:{kind:'none',start}},
    '<t:Recurrence><t:DailyRecurrence><t:Interval>3</t:Interval></t:DailyRecurrence><t:NoEndRecurrence><t:StartDate>2026-12-15</t:StartDate></t:NoEndRecurrence></t:Recurrence>',
    'Повтор: каждые 3 дня; без окончания'],
  [weekly, {...weekly,firstDay:'Monday',range:{kind:'count',start,count:5}},
    '<t:Recurrence><t:WeeklyRecurrence><t:Interval>1</t:Interval><t:DaysOfWeek>Monday Thursday</t:DaysOfWeek><t:FirstDayOfWeek>Monday</t:FirstDayOfWeek></t:WeeklyRecurrence><t:NumberedRecurrence><t:StartDate>2026-12-15</t:StartDate><t:NumberOfOccurrences>5</t:NumberOfOccurrences></t:NumberedRecurrence></t:Recurrence>',
    'Повтор: еженедельно, дни: понедельник, четверг; 5 раз'],
  [monthly, {...monthly,range:{kind:'date',start,end:'2027-03-31'}},
    '<t:Recurrence><t:AbsoluteMonthlyRecurrence><t:Interval>1</t:Interval><t:DayOfMonth>31</t:DayOfMonth></t:AbsoluteMonthlyRecurrence><t:EndDateRecurrence><t:StartDate>2026-12-15</t:StartDate><t:EndDate>2027-03-31</t:EndDate></t:EndDateRecurrence></t:Recurrence>',
    'Повтор: ежемесячно 31-го числа; до 2027-03-31']
];
for(const [raw,expected,xml] of cases) test(`${raw.type}: нормализация и точный XML`, () => {
  const v = normalize(raw);
  assert.deepEqual(json(v.recurrence), expected);
  assert.equal(R.check(v.recurrence), v.recurrence.range);
  assert.deepEqual(Buffer.from(R.build(v.recurrence)), Buffer.from(xml));
  assert.deepEqual(Buffer.from(W.create('f<&', v, sig)), Buffer.from(legacy.replace('<t:StartTimeZone', xml+'<t:StartTimeZone')));
  assert.deepEqual(json(normalize({...raw,range:{...raw.range,start}}).recurrence), expected);
  assert.notEqual(v.recurrence.range, raw.range);
  if(raw.days) assert.notEqual(v.recurrence.days, raw.days);
});

test('допустимы 999, все семь дней и EndDate = StartDate', () => {
  const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
  assert.deepEqual(json(normalize({...weekly,interval:999,days,range:{kind:'count',count:999}}).recurrence),
    {type:'Weekly',interval:999,days,firstDay:'Monday',range:{kind:'count',start,count:999}});
  assert.equal(normalize({...monthly,dayOfMonth:1,range:{kind:'date',end:start}}).recurrence.range.end, start);
});

const ranges = range => ({...daily,range});
const weeklyDays = days => ({...weekly,days});
const counted = count => ranges({kind:'count',count});
const dated = end => ranges({kind:'date',end});
const failures = [
  ['undefined вместо recurrence',undefined], ['null вместо recurrence',null], ['строка вместо recurrence','Daily'], ['массив вместо recurrence',[]],
  ['неизвестный ключ шаблона',{...daily,foo:true}], ['firstDay не задаётся формой',{...weekly,firstDay:'Sunday'}],
  ['нет type',{interval:1,range:daily.range}], ['неверный тип type',{...daily,type:42}], ['неподдерживаемый тип',{...daily,type:'RelativeMonthly'}],
  ['нет interval',{type:'Daily',range:daily.range}], ['строковый interval',{...daily,interval:'1'}],
  ['дробный interval',{...daily,interval:1.5}], ['нулевой interval',{...daily,interval:0}], ['interval > 999',{...daily,interval:1000}],
  ['days у Daily',{...daily,days:['Monday']}], ['days у AbsoluteMonthly',{...monthly,days:['Monday']}],
  ['нет days',{type:'Weekly',interval:1,range:weekly.range}], ['days не массив',weeklyDays('Monday')],
  ['days пуст',weeklyDays([])], ['days длиннее семи',weeklyDays(['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday','Monday'])],
  ['дни повторяются',weeklyDays(['Monday','Monday'])], ['неизвестный день',weeklyDays(['monday'])], ['день не строка',weeklyDays([1])],
  ['пропущенный день в массиве',weeklyDays(Array(1))],
  ['dayOfMonth у Daily',{...daily,dayOfMonth:1}], ['dayOfMonth у Weekly',{...weekly,dayOfMonth:1}],
  ['нет dayOfMonth',{type:'AbsoluteMonthly',interval:1,range:monthly.range}], ['строковый dayOfMonth',{...monthly,dayOfMonth:'1'}],
  ['дробный dayOfMonth',{...monthly,dayOfMonth:1.5}], ['нулевой dayOfMonth',{...monthly,dayOfMonth:0}], ['dayOfMonth > 31',{...monthly,dayOfMonth:32}],
  ['нет range',{type:'Daily',interval:1}], ['range равен null',ranges(null)], ['range не объект',ranges('none')], ['range — массив',ranges([])],
  ['нет kind',ranges({})], ['неизвестный kind',ranges({kind:'forever'})], ['неверный тип kind',ranges({kind:1})],
  ['неизвестный ключ range',ranges({kind:'none',foo:true})], ['лишний count у none',ranges({kind:'none',count:1})],
  ['лишний end у count',ranges({kind:'count',count:1,end:start})], ['лишний count у date',ranges({kind:'date',end:start,count:1})],
  ['start расходится с UTC-датой встречи',ranges({kind:'none',start:'2026-12-16'})],
  ['start явно undefined',ranges({kind:'none',start:undefined})], ['неверный тип start',ranges({kind:'none',start:42})],
  ['нет count',ranges({kind:'count'})], ['строковый count',counted('1')], ['дробный count',counted(1.5)],
  ['нулевой count',counted(0)], ['count > 999',counted(1000)],
  ['нет end',ranges({kind:'date'})], ['неверный тип end',dated(42)], ['неверный формат end',dated('2027-1-1')],
  ['несуществующая дата end',dated('2027-02-29')], ['end раньше UTC-даты встречи',dated('2026-12-14')]
];
for(const [name,value] of failures) test(`InvalidRecurrence: ${name}`, () => {
  assert.throws(() => normalize(value), {code:'InvalidRecurrence'});
});

test('check и build не пропускают неверную границу нормализованного шаблона', () => {
  const bad = {type:'Daily',interval:1,range:{kind:'date',start,end:'2026-12-14'}};
  assert.throws(() => R.check(bad), {code:'InvalidPattern'});
  assert.throws(() => R.build(bad), {code:'InvalidPattern'});
});

test('personal принимает Daily, Weekly и AbsoluteMonthly, шлёт Recurrence и никого не приглашает', () => {
  const {required,optional,resources,...raw} = input;
  const baseline = W.personalDraft(raw);
  const plain = W.personal('f<&', baseline, sig);
  assert.equal(Object.hasOwn(baseline, 'recurrence'), false);
  assert.match(plain, /SendMeetingInvitations="SendToNone"/);
  assert.doesNotMatch(plain, /Recurrence/);
  for(const [rawRepeat,expected,expectedXml] of cases) {
    const draft = W.personalDraft({...raw, recurrence: rawRepeat});
    assert.deepEqual(json(draft.recurrence), expected);
    const doc = W.personal('f<&', draft, sig);
    assert.match(doc, /SendMeetingInvitations="SendToNone"/);
    assert.doesNotMatch(doc, /RequiredAttendees|OptionalAttendees|<t:Resources>/);
    assert.equal(doc, plain.replace('<t:StartTimeZone', expectedXml + '<t:StartTimeZone'));
  }
  assert.throws(() => W.personalDraft({...raw, recurrence:{...daily,type:'Yearly'}}), {code:'InvalidRecurrence'});
  const allDay = {...raw, allDay:true, start:'2026-12-16T00:00:00.000Z', end:'2026-12-18T00:00:00.000Z'};
  assert.throws(() => W.personalDraft({...allDay, recurrence:daily}), {code:'InvalidRecurrence'});
  assert.throws(() => W.personal('f<&', {...W.personalDraft(allDay), recurrence:W.personalDraft({...raw,recurrence:daily}).recurrence}, sig), {code:'InvalidRecurrence'});
});

test('previewCreate возвращает русскую строку, не меняя предпросмотр без повтора', async () => {
  let token = 0;
  const ctl = new ctx.MeetingController({uuid:() => String(++token)});
  ctl.previewIO = async () => ({b:{email:owner,gen:1},bindingGen:1});
  ctl.owned = async () => 'f';
  for(const [recurrence,expected,,summary] of cases) {
    const view = await ctl.previewCreate('calendar', {...input,recurrence});
    assert.equal(view.recurrenceSummary, summary);
    assert.deepEqual(json(ctl.previews.get(view.token).draft.recurrence), expected);
  }
  const plain = W.draft(input, owner);
  assert.deepEqual(json(ctl.createView({...plain,recurrence:null}, owner)), json(ctl.createView(plain, owner)));
  const view = await ctl.previewCreate('calendar', input);
  assert.equal(Object.hasOwn(view, 'recurrenceSummary'), false);
});
