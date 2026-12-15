'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {MeetingWire:{personalCategoriesUpdate:update},Ews:{wrap}}=ctx;
const id=`Id&<>"'📌`,ck=`Key&<>"'+/=`;
const nonStrings=[undefined,null,0,false,[],['А'],new String('[]'),Symbol(),{toString(){assert.fail('Вызван toString');}}];
const expected=field=>wrap(
  '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/>'+
  `<t:Updates>${field}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);

test('Один SetItemField сохраняет порядок, регистр, пробелы, разделители и Unicode',()=>{
  const names=[`Я,  Б; В&<>"'📌`,'а','А','é','e\u0301'];
  assert.equal(update(id,ck,JSON.stringify(names)),expected(
    '<t:SetItemField><t:FieldURI FieldURI="item:Categories"/><t:CalendarItem><t:Categories>'+
    '<t:String>Я,  Б; В&amp;&lt;&gt;&quot;&apos;📌</t:String><t:String>а</t:String><t:String>А</t:String>'+
    '<t:String>é</t:String><t:String>e\u0301</t:String></t:Categories></t:CalendarItem></t:SetItemField>'));
});

test('Пустой список удаляет только поле категорий без значения',()=>{
  assert.equal(update(id,ck,'[]'),expected('<t:DeleteItemField><t:FieldURI FieldURI="item:Categories"/></t:DeleteItemField>'));
});

test('Ровно три аргумента и два валидных токена',()=>{
  for(const args of [[],[id],[id,ck],[id,ck,'[]',undefined],[id,ck,'["А"]','SendToAll']]){
    assert.throws(()=>update(...args),{code:'InvalidDraft'});
  }
  const max='a'.repeat(4096);
  assert.ok(update(max,max,'[]').includes(`<t:ItemId Id="${max}" ChangeKey="${max}"/>`));
  for(const v of [...nonStrings,'','a b','a\u00a0','\tx','x\0','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff',max+'a']){
    assert.throws(()=>update(v,ck,'[]'),{code:'InvalidId'});
    assert.throws(()=>update(id,v,'["А"]'),{code:'InvalidId'});
  }
});

test('Только каноническая строка JSON со списком уникальных допустимых имён',()=>{
  const invalid=['',' ',' А','А\u00a0','📌'.repeat(128),...Array.from('\0\t\n\r\x7f\x85\u061c\u202e\u2066\u2028\u2029\ufffe\uffff\udfff\ud800',c=>`а${c}б`)];
  for(const raw of [...nonStrings,'','А,Б','А;Б','[','null','{}','"[]"','[ ]','[]\n',' ["А"]','["\\u0410"]',
    '[null]','[1]','[false]','[{}]','[[]]','["А","Б","А"]',...invalid.map(v=>JSON.stringify([v]))]){
    assert.throws(()=>update(id,ck,raw),{code:'InvalidCategories'});
  }
});

test('До 20 имён по 255 единиц UTF-16 даже при удвоении длины в JSON',()=>{
  const names=Array.from({length:20},(_,i)=>'"'.repeat(i)+'\\'.repeat(255-i));
  const raw=JSON.stringify(names);
  assert.equal(raw.length,20*(255*2+3)+1);
  assert.ok(update(id,ck,raw).includes('<t:Categories>'));
  for(const value of [raw+' ',JSON.stringify(Array.from({length:21},(_,i)=>String(i)))]){
    assert.throws(()=>update(id,ck,value),{code:'InvalidCategories'});
  }
});
