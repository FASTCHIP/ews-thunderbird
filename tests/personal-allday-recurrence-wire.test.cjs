'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// Только в процессе теста: местная дата в момент UTC-полуночи — предыдущий день.
process.env.TZ='Etc/GMT+8';
const ctx=vm.createContext({});
for(const name of ['core','recurrence','meeting-wire','meeting-controller']){
  const file=`xpi/${name}.js`;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const W=ctx.MeetingWire;
const folder='cal', signature='b'.repeat(64), owner='owner@example.invalid';
const base={subject:'Подготовка',body:'Тезисы',location:'Кабинет 12'};
const allDay={...base,allDay:true,start:'2026-12-15T00:00:00.000Z',end:'2026-12-17T00:00:00.000Z'};
const timed={...base,start:'2026-12-15T23:00:00.000Z',end:'2026-12-16T00:00:00.000Z'};
const dailyTo=end=>({type:'Daily',interval:2,range:{kind:'date',end}});
const daily=dailyTo('2026-12-19');
const wire=input=>W.personal(folder,W.personalDraft(input),signature);

// Дословные части SOAP; не используем ни Ews.wrap, ни Recurrence.build для эталона.
const prefix='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>Подготовка</t:Subject><t:Body BodyType="Text">Тезисы</t:Body><t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  '<t:Value>bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</t:Value></t:ExtendedProperty>';
const properties='<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Кабинет 12</t:Location><t:ReminderIsSet>false</t:ReminderIsSet><t:Sensitivity>Normal</t:Sensitivity>';
const suffix='<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';

test('Одиночное событие на весь день: точный SOAP с UTC-полуночью и исключающим концом',()=>{
  assert.equal(new Date(allDay.start).getDate(),14);
  assert.equal(wire(allDay),prefix+
    '<t:Start>2026-12-15T00:00:00.000Z</t:Start><t:End>2026-12-17T00:00:00.000Z</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent>'+
    properties+suffix);
});

test('Часовое событие с дневным повтором: прежний SOAP байт-в-байт',()=>{
  const expected=prefix+
    '<t:Start>2026-12-15T23:00:00.000Z</t:Start><t:End>2026-12-16T00:00:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent>'+
    properties+'<t:Recurrence><t:DailyRecurrence><t:Interval>2</t:Interval></t:DailyRecurrence>'+
    '<t:EndDateRecurrence><t:StartDate>2026-12-15</t:StartDate><t:EndDate>2026-12-19</t:EndDate></t:EndDateRecurrence></t:Recurrence>'+suffix;
  assert.deepEqual(Buffer.from(wire({...timed,recurrence:daily})),Buffer.from(expected));
});

function previewHarness(){
  const requests=[];
  const binding={key:owner,email:owner,ready:true,c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({
    binding:key=>key===owner?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,
    call:async(_binding,_auth,op,request)=>{
      requests.push({op,request});
      assert.fail(`Неожиданный запрос: ${op}`);
    }
  });
  return {ctl,requests};
}

// Для all-day с повтором точный результат — отказ, а не SOAP без Recurrence.
for(const [name,overrides,code] of [
  ['конец серии после конца события',{},'InvalidRecurrence'],
  ['конец серии равен исключающему концу события',{recurrence:dailyTo('2026-12-17')},'InvalidRecurrence'],
  ['конец серии с временем',{recurrence:dailyTo('2026-12-19T00:00:00.000Z')},'InvalidRecurrence'],
  ['начало серии с временем',{recurrence:{...daily,range:{...daily.range,start:allDay.start}}},'InvalidRecurrence'],
  ['повтор по количеству',{recurrence:{...daily,range:{kind:'count',count:3}}},'InvalidRecurrence'],
  ['повтор без даты окончания',{recurrence:{...daily,range:{kind:'none'}}},'InvalidRecurrence'],
  ['границы без UTC-времени',{start:'2026-12-15',end:'2026-12-17'},'InvalidDate'],
  ['начало не в полночь UTC',{start:'2026-12-15T12:00:00.000Z'},'InvalidRecurrence'],
  ['конец не в полночь UTC',{end:'2026-12-17T12:00:00.000Z'},'InvalidRecurrence'],
  ['полночь с местным смещением',{start:'2026-12-15T00:00:00.000-08:00'},'InvalidDate'],
  ['равные границы',{end:allDay.start},'InvalidDate'],
  ['обратные границы',{end:'2026-12-14T00:00:00.000Z'},'InvalidDate']
]){
  test(`Весь день с повтором: ${name} — ${code}, без запросов`,async()=>{
    const input={...allDay,recurrence:daily,...overrides};
    const {ctl,requests}=previewHarness();
    assert.throws(()=>wire(input),{code});
    await assert.rejects(ctl.previewPersonal(owner,input),{code});
    assert.equal(ctl.previews.size,0);
    assert.deepEqual(requests,[]);
  });
}

for(const end of ['2026-12-19','2026-12-17']){
  test(`Сериализатор отклоняет all-day даже с нормализованным правилом до ${end}`,()=>{
    const {recurrence}=W.personalDraft({...timed,recurrence:dailyTo(end)});
    const draft=W.personalDraft(allDay);
    assert.throws(()=>W.personal(folder,{...draft,recurrence},signature),{code:'InvalidRecurrence'});
  });
}
