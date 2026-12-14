'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  new vm.Script(readFileSync(filename,'utf8'),{filename}).runInContext(ctx);
}
const W=ctx.MeetingWire;

const commonFields=[
  'item:ParentFolderId','item:Subject','item:ResponseObjects','calendar:Start','calendar:End',
  'calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:MyResponseType',
  'calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees',
  'calendar:Resources','calendar:Location'
];
const requestFields=[
  'meeting:AssociatedCalendarItemId','meeting:IsOutOfDate','meeting:HasBeenProcessed',
  'meeting:IsDelegated','meetingRequest:MeetingRequestType','message:InternetMessageId'
];
const allDayField='calendar:IsAllDayEvent';

function expectedSoap(id,extra){
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">',
    '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>',
    '<s:Body><m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>',
    ...[...commonFields,...extra,'item:HasAttachments','item:Attachments'].map(uri=>`<t:FieldURI FieldURI="${uri}"/>`),
    `</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds></m:GetItem></s:Body></s:Envelope>`
  ].join('');
}

const letter=expectedSoap('letter',requestFields);
for(const [kind,checkAllDay,id,expected,allDayCount] of [
  ['request',false,'letter',letter,0],
  ['request',true,'letter',letter,0],
  ['calendar',false,'event',expectedSoap('event',[]),0],
  ['calendar',true,'event',expectedSoap('event',[allDayField,'calendar:StartTimeZone','calendar:EndTimeZone']),1]
]){
  test(`GetItem: ${kind}/${checkAllDay} — точный XML и уникальные поля`,()=>{
    const xml=W.detailsRequest(id,kind,checkAllDay);
    const fields=Array.from(xml.matchAll(/<t:FieldURI FieldURI="([^"]+)"\/>/g),match=>match[1]);
    assert.equal(fields.filter(uri=>uri===allDayField).length,allDayCount);
    assert.equal(new Set(fields).size,fields.length);
    assert.equal(xml,expected);
    if(kind==='request')assert.equal(xml,W.detailsRequest(id,kind));
  });
}
