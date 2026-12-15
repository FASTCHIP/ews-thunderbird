'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {MeetingWire:{personalSensitivityUpdate:update},Ews:{wrap}}=ctx;
const id=`Id&<>"'📌`,ck=`Key&<>"'+/=`;
const nonStrings=[undefined,null,0,false,['Normal'],new String('Private'),Symbol(),{toString(){assert.fail('Вызван toString');}}];

test('Личное событие: один UpdateItem меняет только приватность без рассылки',()=>{
  for(const value of ['Normal','Personal','Private','Confidential']){
    assert.equal(update(id,ck,value),wrap(
      '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
      '<m:ItemChanges><t:ItemChange><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/>'+
      '<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Sensitivity"/>'+
      `<t:CalendarItem><t:Sensitivity>${value}</t:Sensitivity></t:CalendarItem>`+
      '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>'));
  }
});

test('Требуются ровно три аргумента',()=>{
  for(const args of [[],[id],[id,ck],[id,ck,'Normal',undefined],[id,ck,'Private','SendToAll']]){
    assert.throws(()=>update(...args),{code:'InvalidDraft'});
  }
});

test('Неизвестную приватность нельзя нормализовать, приводить к строке или заменять на Normal',()=>{
  for(const value of [...nonStrings,'',' ','Unknown','Public','normal','PRIVATE',' Personal','Private ','Confidential\n','Normal\0','<Private/>']){
    assert.throws(()=>update(id,ck,value),{code:'InvalidSensitivity'});
  }
});

test('Id и ChangeKey — непустые строковые токены до 4096 единиц UTF-16',()=>{
  const max='a'.repeat(4096);
  assert.ok(update(max,max,'Personal').includes(`<t:ItemId Id="${max}" ChangeKey="${max}"/>`));
  for(const v of [...nonStrings,'','a b','a\u00a0','\tx','x\0','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff',max+'a']){
    assert.throws(()=>update(v,ck,'Private'),{code:'InvalidId'});
    assert.throws(()=>update(id,v,'Private'),{code:'InvalidId'});
  }
});
