'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
function load(path){vm.runInContext(readFileSync(path,'utf8'),ctx,{filename:path});}
load('xpi/core.js');
const requests=[];
const wrap=ctx.Ews.wrap;
ctx.Ews.wrap=body=>{
  const xml=wrap(body);
  requests.push(xml);
  return xml;
};
load('xpi/meeting-wire.js');
const {personalDraft,personal}=ctx.MeetingWire;
const folder='cal',signature='0123456789abcdef'.repeat(4);
const timed={subject:'Подготовка',body:'Тезисы',location:'Кабинет 12',
  start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T09:30:00.000Z'};
const allDay={subject:'Отпуск',allDay:true,start:'2026-12-15T00:00:00.000Z',
  end:'2026-12-17T00:00:00.000Z',busy:'OOF',sensitivity:'Private',categories:['Личное'],reminder:15};

// Полные строки SOAP, снятые до добавления timeZone.
const TIMED_XML='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body><m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>Подготовка</t:Subject><t:Body BodyType="Text">Тезисы</t:Body><t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/><t:Value>0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef</t:Value></t:ExtendedProperty><t:Start>2026-12-15T09:00:00.000Z</t:Start><t:End>2026-12-15T09:30:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Кабинет 12</t:Location><t:ReminderIsSet>false</t:ReminderIsSet><t:Sensitivity>Normal</t:Sensitivity><t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const ALL_DAY_XML='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body><m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>Отпуск</t:Subject><t:Body BodyType="Text"></t:Body><t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/><t:Value>0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef</t:Value></t:ExtendedProperty><t:Start>2026-12-15T00:00:00.000Z</t:Start><t:End>2026-12-17T00:00:00.000Z</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent><t:LegacyFreeBusyStatus>OOF</t:LegacyFreeBusyStatus><t:Location></t:Location><t:Categories><t:String>Личное</t:String></t:Categories><t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>15</t:ReminderMinutesBeforeStart><t:Sensitivity>Private</t:Sensitivity><t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const withZone=(xml,id)=>xml.replace(/<t:(Start|End)TimeZone Id="UTC"\/>/g,
  (_,edge)=>`<t:${edge}TimeZone Id="${id}"/>`);

for(const [name,input,expected] of [['со временем',timed,TIMED_XML],['на весь день',allDay,ALL_DAY_XML]]){
  test(`Личное событие ${name}: без зоны XML не меняется`,()=>{
    const draft=personalDraft(input);
    assert.equal(Object.hasOwn(draft,'timeZone'),false);
    assert.equal(personal(folder,draft,signature),expected);
  });
  test(`Личное событие ${name}: зона меняет только два Id`,()=>{
    const timeZone='FLE Standard Time';
    const draft=personalDraft({...input,timeZone});
    assert.equal(draft.timeZone,timeZone);
    assert.equal(personal(folder,draft,signature),withZone(expected,timeZone));
  });
}

for(const [name,timeZone] of [
  ['пустая строка',''],['только пробелы','   '],['управляющий символ','a\x1fb'],
  ['одиночный старший суррогат','\ud800'],['одиночный младший суррогат','\udc00'],
  ['U+FFFE','\ufffe'],['U+FFFF','\uffff'],['число',42]
])test(`Недопустимая зона: ${name}`,()=>{
  requests.length=0;
  assert.throws(()=>personalDraft({...timed,timeZone}),{code:'InvalidTimeZone'});
  assert.throws(()=>personal(folder,{...personalDraft(timed),timeZone},signature),{code:'InvalidTimeZone'});
  assert.equal(requests.length,0);
});

test('Оба атрибута зоны экранируют пять символов XML',()=>{
  const draft=personalDraft({...timed,timeZone:`A & < > " ' B`});
  assert.equal(personal(folder,draft,signature),withZone(TIMED_XML,'A &amp; &lt; &gt; &quot; &apos; B'));
});
