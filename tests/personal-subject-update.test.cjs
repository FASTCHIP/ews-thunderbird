'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {personalSubjectUpdate:update}=ctx.MeetingWire;

test('Личное событие: один UpdateItem меняет только тему с исходным ChangeKey',()=>{
  assert.equal(typeof update,'function');
  const special=`&<>"'`,escaped='&amp;&lt;&gt;&quot;&apos;';
  const xml=update(`Id${special}📌`,`Key${special}+/=`,`  Тема  ${special} </t:Subject> 📌  `);
  assert.equal(xml,ctx.Ews.wrap(
    '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
    '<m:ItemChanges><t:ItemChange>'+
    `<t:ItemId Id="Id${escaped}📌" ChangeKey="Key${escaped}+/="/>`+
    '<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Subject"/>'+
    `<t:CalendarItem><t:Subject>Тема  ${escaped} &lt;/t:Subject&gt; 📌</t:Subject></t:CalendarItem>`+
    '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>'));
});

test('Граничные длины проходят без усечения',()=>{
  const id='a'.repeat(4096),ck='b'.repeat(4096),subject='я'.repeat(255);
  const xml=update(id,ck,subject);
  assert.ok(xml.includes(`<t:ItemId Id="${id}" ChangeKey="${ck}"/>`));
  assert.ok(xml.includes(`<t:Subject>${subject}</t:Subject>`));
  assert.match(update('i','k','я'),/<t:Subject>я<\/t:Subject>/);
});

const invalid=['','   ','x\0','\u001f','x\ufffe','x\uffff','x\ud800','\udfff'];
test('Id и ChangeKey обязательны, без пробелов и управляющих символов',()=>{
  for(const v of [...invalid,'x'.repeat(4097),' a','b ','a b','a\u00a0b','a\tb','a\r','\nb','a\x7f','a\x85','a\x9f']){
    assert.throws(()=>update(v,'k','я'),{code:'InvalidId'});
    assert.throws(()=>update('i',v,'я'),{code:'InvalidId'});
  }
});

test('Тема проверяется до обрезки пробелов, включая CR, LF и TAB по краям',()=>{
  for(const v of [...invalid,'x'.repeat(256),' '+'x'.repeat(255),'\rx','x\n','\tx','x\ry','x\ny','x\ty','a\u2028b','a\u2029b','a\x85b']){
    assert.throws(()=>update('i','k',v),{code:'InvalidDraft'});
  }
});

test('Аргументы не приводятся к строкам',()=>{
  const trap={toString(){assert.fail('Вызван toString');}};
  for(const v of [undefined,null,1,true,['x'],new String('x'),Symbol('x'),trap]){
    assert.throws(()=>update(v,'k','я'),{code:'InvalidId'});
    assert.throws(()=>update('i',v,'я'),{code:'InvalidId'});
    assert.throws(()=>update('i','k',v),{code:'InvalidDraft'});
  }
});
