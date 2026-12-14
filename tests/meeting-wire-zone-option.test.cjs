'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const owner='owner@example.invalid',folder='cal',signature='a'.repeat(64);
const timed={subject:'План & этапы',body:'<повестка>',location:'Зал',
  start:'2026-03-29T10:00:00.000Z',end:'2026-03-29T11:00:00.000Z',
  required:['guest@example.invalid'],optional:[]};
const allDay={...timed,start:'2026-03-29',end:'2026-03-30',allDay:true};

function setup(){
  const ctx=vm.createContext({});
  vm.runInContext(readFileSync('xpi/core.js','utf8'),ctx,{filename:'core.js'});
  let requests=0;
  const wrap=ctx.Ews.wrap;
  ctx.Ews.wrap=body=>{requests++;return wrap(body);};
  vm.runInContext(readFileSync('xpi/meeting-wire.js','utf8'),ctx,{filename:'meeting-wire.js'});
  return {W:ctx.MeetingWire,requests:()=>requests};
}

// Байты CreateItem, снятые до изменения meeting-wire.js.
const prefix='<?xml version="1.0" encoding="utf-8"?>'+
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;повестка&gt;</t:Body>'+
  '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  '<t:Value>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</t:Value></t:ExtendedProperty>';
const tail='<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Зал</t:Location>'+
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>guest@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>';
const utc='<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/>';
const fle='<t:StartTimeZone Id="FLE Standard Time"/><t:EndTimeZone Id="FLE Standard Time"/>';
const close='</t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const timedUtc=prefix+'<t:Start>2026-03-29T10:00:00.000Z</t:Start><t:End>2026-03-29T11:00:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent>'+tail+utc+close;
const allDayUtc=prefix+'<t:Start>2026-03-29T00:00:00.000Z</t:Start><t:End>2026-03-30T00:00:00.000Z</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent>'+tail+utc+close;

for(const [name,input,baseline] of [['со временем',timed,timedUtc],['на весь день',allDay,allDayUtc]]){
  // Для встречи со временем baseline — прежние байты; для встречи на весь день строка обновлена вместе
  // с форматом границ дня (полночь UTC вместо голой даты, см. grid182 S1), смысл проверки тот же.
  test(`Встреча ${name}: без зоны два Id — UTC, остальной XML равен базовой строке`,()=>{
    const {W}=setup(),draft=W.draft(input,owner);
    assert.equal(Object.hasOwn(draft,'timeZone'),false);
    assert.equal(W.create(folder,draft,signature),baseline);
  });
  test(`Встреча ${name}: FLE Standard Time меняет только два Id`,()=>{
    const {W}=setup(),draft=W.draft({...input,timeZone:'FLE Standard Time'},owner);
    assert.equal(draft.timeZone,'FLE Standard Time');
    assert.equal(W.create(folder,draft,signature),baseline.replace(utc,fle));
  });
}

for(const [name,timeZone] of [
  ['пустая строка',''],['только пробелы','  '],['управляющий символ','FLE\t'],
  ['одиночный старший суррогат','FLE\ud800'],['одиночный младший суррогат','\udc00FLE'],
  ['U+FFFE','FLE\ufffe'],['U+FFFF','FLE\uffff'],['не строка',42],['явный undefined',undefined]
]){
  test(`Неверная зона (${name}): InvalidTimeZone без сборки запроса`,()=>{
    const {W,requests}=setup(),input={...allDay,timeZone};
    assert.throws(()=>W.draft(input,owner),{code:'InvalidTimeZone'});
    assert.throws(()=>W.create(folder,input,signature),{code:'InvalidTimeZone'});
    assert.equal(requests(),0);
  });
}

test('Зона экранируется как атрибут, корректная суррогатная пара сохраняется',()=>{
  const {W}=setup(),draft=W.draft({...timed,timeZone:' A<&>"\' 😀 '},owner);
  const escaped=' A&lt;&amp;&gt;&quot;&apos; 😀 ';
  assert.equal(W.create(folder,draft,signature),timedUtc.replace(utc,
    `<t:StartTimeZone Id="${escaped}"/><t:EndTimeZone Id="${escaped}"/>`));
});
