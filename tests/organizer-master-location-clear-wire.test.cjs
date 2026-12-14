'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const env=vm.createContext({});
for(const name of ['core','meeting-wire']){
 const path=`xpi/${name}.js`;
 vm.runInContext(readFileSync(path,'utf8'),env,{filename:path});
}
const W=env.MeetingWire;
const envelope='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
const expected=(audience,updates)=>envelope+`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${audience}"><m:ItemChanges><t:ItemChange><t:ItemId Id="master" ChangeKey="ck"/><t:Updates>${updates}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>`;
const change=(fields,audience='SendToNone')=>W.masterChange('master','ck',fields,audience);

for(const [label,location] of [['пустая строка',''],['одни пробелы','   ']]){
 test(`мастер: ${label} удаляет только место`,()=>{
  const xml=change({location});
  assert.equal(xml,expected('SendToNone','<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>'));
  assert.doesNotMatch(xml,/item:Subject|<t:Subject\b/);
 });
}

test('мастер: непустое место экранируется, пробелы по краям сохраняются',()=>{
 const audience='SendToChangedAndSaveCopy';
 assert.equal(change({location:'  Зал & <2>  '},audience),expected(audience,
  '<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>  Зал &amp; &lt;2&gt;  </t:Location></t:CalendarItem></t:SetItemField>'));
});

test('мастер: пустая тема недопустима даже при очистке места',()=>{
 for(const subject of ['','   '])assert.throws(()=>change({subject,location:''}),{code:'InvalidDraft'});
});

test('мастер: очистка места не разрешает лишние ключи',()=>{
 for(const fields of [{location:'',body:'лишнее'},{location:'',[Symbol('extra')]:true},
  Object.defineProperty({location:''},'hidden',{value:true})]){
  assert.throws(()=>change(fields),{code:'InvalidDraft'});
 }
});

test('мастер: ограничения длины и символов места сохраняются',()=>{
 assert.doesNotThrow(()=>change({location:'x'.repeat(255)}));
 for(const location of ['x'.repeat(256),' '.repeat(256),'\u0000','\u000b','\ud800','\udfff']){
  assert.throws(()=>change({location}),{code:'InvalidDraft'});
 }
});
