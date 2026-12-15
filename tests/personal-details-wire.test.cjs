'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js'])vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
const {MeetingWire:{personalDetailsUpdate:update},Ews:{wrap}}=ctx;
const id=`Id&<>"'📌`,ck=`Key&<>"'+/=`,subject=`Тема  &<>"'`,location=`Зал&<>"'`;
const expected=field=>wrap('<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/><t:Updates>'+
  '<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>Тема  &amp;&lt;&gt;&quot;&apos;</t:Subject></t:CalendarItem></t:SetItemField>'+
  field+'</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>');
test('Один UpdateItem: сначала тема, затем место или удаление места',()=>{
  a.equal(update.length,4);
  a.equal(update(id,ck,subject,location),expected('<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>Зал&amp;&lt;&gt;&quot;&apos;</t:Location></t:CalendarItem></t:SetItemField>'));
  a.equal(update(id,ck,subject,''),expected('<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>'));
});
test('Строгие аргументы, идентификаторы и тексты без приведения типов',()=>{
  const args=[id,ck,subject,location],max='😀'.repeat(127)+'а',key='x'.repeat(4096);
  for(const v of [[],args.slice(0,3),[...args,undefined],[...args,'SendToAll']])a.throws(()=>update(...v),{code:'InvalidDraft'});
  const xml=update(key,key,max,max);
  a.ok(xml.includes(`<t:Subject>${max}</t:Subject>`)&&xml.includes(`<t:Location>${max}</t:Location>`));
  for(const i of [0,1,2,3]){
    const bad=[undefined,null,0,false,[],new String('а'),{toString(){a.fail();}}];
    if(i!==3)bad.push('');
    if(i<2)bad.push('a b',key+'x');
    else bad.push(' а','а\u00a0',max+'б','а\u061cб','а\u200fб','а\u202eб','а\u2066б');
    for(const c of '\0\t\n\x7f\x85\u2028\u2029\ufffe\uffff\udfff\ud800')bad.push('а'+c+'б');
    for(const x of bad)a.throws(()=>update(...args.with(i,x)),{code:i<2?'InvalidId':'InvalidDraft'});
  }
});
