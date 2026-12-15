'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {personalLocationUpdate:update}=ctx.MeetingWire;
const special=`&<>"'`,escaped='&amp;&lt;&gt;&quot;&apos;';
const id=`Id${special}📌`,ck=`Key${special}+/=`;
const expected=field=>ctx.Ews.wrap(
  '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange>'+
  `<t:ItemId Id="Id${escaped}📌" ChangeKey="Key${escaped}+/="/>`+
  `<t:Updates>${field}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);

test('Личное событие: меняется только место, текст и атрибуты экранируются',()=>{
  assert.equal(update(id,ck,`  Зал  ${special} </t:Location> 📌  `),expected(
    '<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/>'+
    `<t:CalendarItem><t:Location>Зал  ${escaped} &lt;/t:Location&gt; 📌</t:Location></t:CalendarItem></t:SetItemField>`));
});

test('Явная пустая строка удаляет только calendar:Location',()=>{
  assert.equal(update(id,ck,''),expected(
    '<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>'));
});

const nonStrings=[undefined,null,0,false,[],new String(''),Symbol(),{toString(){assert.fail('Вызван toString');}}];
test('Нужны ровно три аргумента; пробелы и нестроковые значения не означают удаление',()=>{
  for(const args of [[],['Зал',undefined],['','лишний'],...nonStrings.map(v=>[v]),['   '],['\u00a0\u3000']]){
    assert.throws(()=>update(id,ck,...args),{code:'InvalidDraft'});
  }
});

test('Id и ChangeKey проверяются и при установке, и при удалении',()=>{
  for(const v of [...nonStrings,'','a b','a\u00a0','\tx','x\0','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff','x'.repeat(4097)]){
    for(const location of ['Зал','']){
      assert.throws(()=>update(v,ck,location),{code:'InvalidId'});
      assert.throws(()=>update(id,v,location),{code:'InvalidId'});
    }
  }
});

test('Длина места после trim — от 1 до 255 единиц UTF-16 без усечения',()=>{
  const i='a'.repeat(4096),k='b'.repeat(4096);
  for(const value of ['Я','я'.repeat(253)+'📌']){
    const xml=update(i,k,`\u00a0 ${value} \u3000`);
    assert.ok(xml.includes(`<t:ItemId Id="${i}" ChangeKey="${k}"/>`));
    assert.ok(xml.includes(`<t:Location>${value}</t:Location>`));
  }
  for(const value of ['я'.repeat(256),'📌'.repeat(128)]){
    assert.throws(()=>update(id,ck,value),{code:'InvalidDraft'});
  }
});

test('Управляющие символы, Bidi_Control и одиночные суррогаты запрещены до trim',()=>{
  const bidi='\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
  for(const c of [...bidi,...'\0\t\r\n\x1f\x7f\x80\x85\x9f\u2028\u2029\ufffe\uffff','\ud800','\udfff']){
    for(const value of [c+'Я','Я'+c,'а'+c+'б']){
      assert.throws(()=>update(id,ck,value),{code:'InvalidDraft'});
    }
  }
});
