'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {MeetingWire:{personalReminderUpdate:update},Ews:{wrap}}=ctx;
const id=`Id&<>"'📌`,ck=`Key&<>"'+/=`;
const nonStrings=[undefined,null,0,15,false,['0'],new String('off'),Symbol(),{toString(){assert.fail('Вызван toString');}}];
const expected=fields=>wrap(
  '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/>'+
  `<t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);

test('off отключает напоминание, не меняя минуты',()=>{
  assert.equal(update(id,ck,'off'),expected(
    '<t:SetItemField><t:FieldURI FieldURI="item:ReminderIsSet"/>'+
    '<t:CalendarItem><t:ReminderIsSet>false</t:ReminderIsSet></t:CalendarItem></t:SetItemField>'));
});

test('От 0 до 20100 минут: только включение напоминания и заданные минуты',()=>{
  for(const minutes of ['0','1','15','999','9999','10000','20099','20100']){
    assert.equal(update(id,ck,minutes),expected(
      '<t:SetItemField><t:FieldURI FieldURI="item:ReminderIsSet"/>'+
      '<t:CalendarItem><t:ReminderIsSet>true</t:ReminderIsSet></t:CalendarItem></t:SetItemField>'+
      '<t:SetItemField><t:FieldURI FieldURI="item:ReminderMinutesBeforeStart"/>'+
      `<t:CalendarItem><t:ReminderMinutesBeforeStart>${minutes}</t:ReminderMinutesBeforeStart></t:CalendarItem></t:SetItemField>`));
  }
});

test('Требуются ровно три аргумента',()=>{
  for(const args of [[],[id],[id,ck],[id,ck,'off',undefined],[id,ck,'0','SendToAll']]){
    assert.throws(()=>update(...args),{code:'InvalidDraft'});
  }
});

test('Напоминание не допускает приведения типа, нормализации и выхода за границы',()=>{
  for(const value of [...nonStrings,'','OFF',' off','off\n','00','01','020100','-0','-1','+1','1.0','1e2','0x10',
    ' 0','0 ','5\n','5\0','０','20101','20160','999999','<off/>']){
    assert.throws(()=>update(id,ck,value),{code:'InvalidReminder'});
  }
});

test('Id и ChangeKey — непустые токены длиной до 4096 единиц UTF-16',()=>{
  const max='a'.repeat(4096);
  assert.ok(update(max,max,'0').includes(`<t:ItemId Id="${max}" ChangeKey="${max}"/>`));
  for(const v of [...nonStrings,'','a b','a\u00a0','\tx','x\0','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff',max+'a']){
    assert.throws(()=>update(v,ck,'off'),{code:'InvalidId'});
    assert.throws(()=>update(id,v,'0'),{code:'InvalidId'});
  }
});
