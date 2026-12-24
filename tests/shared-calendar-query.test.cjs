'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {sharedFindItem}=require(require('node:path').resolve('xpi/shared-find-item.js'));

function load(){
 const scope=Object.create(null);
 for(const name of ['range','calendar-query'])runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
 assert.deepEqual(Reflect.ownKeys(scope),['SharedRange','SharedCalendarQuery']);
 assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarQuery),['byId']);
 return scope;
}
const expected=(id,first,end)=>'<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
 '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/>'+
 '<t:FieldURI FieldURI="calendar:End"/><t:FieldURI FieldURI="calendar:IsCancelled"/>'+
 '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${first}T00:00:00.000Z" EndDate="${end}T00:00:00.000Z"/>`+
 `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
const first='2024-01-01',last='2024-01-31';

test('точный XML за 31 день совпадает с лабораторным FindItem',()=>{
 const {byId}=load().SharedCalendarQuery;
 const owner='alice@dept.invalid',id=`A&<>'"`,xml=byId(id,first,last);
 assert.equal(xml,expected('A&amp;&lt;&gt;&apos;&quot;',first,'2024-02-01'));
 assert.equal(xml,sharedFindItem(owner,id,[{ownerSmtp:owner,FolderId:id}],
  [{FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}],
  '2024-01-01T00:00:00.000Z','2024-02-01T00:00:00.000Z'));
});

test('один день, границы FolderId до экранирования',()=>{
 const {byId}=load().SharedCalendarQuery,day='2024-02-29';
 for(const id of ['!','~','Cal+A/01=%2F'])assert.equal(byId(id,day,day),expected(id,day,'2024-03-01'));
 assert.equal(byId('&'.repeat(1024),day,day),expected('&amp;'.repeat(1024),day,'2024-03-01'));
 for(const id of ['','A'.repeat(1025),' a','a b','a\n','\0','\x7f','Я','\ud800'])assert.equal(byId(id,day,day),null);
});

test('включительные даты проверяет SharedRange.periodBounds',()=>{
 const {SharedRange,SharedCalendarQuery:{byId}}=load();
 for(const [a,b] of [[last,first],[first,'2024-02-01'],['2023-02-29','2023-03-01'],[first,'2024-01-01T00:00:00.000Z'],
  ['0000-01-01','0000-01-01'],['9999-12-31','9999-12-31']])assert.equal(byId('A',a,b),null);
 SharedRange.periodBounds=(...args)=>{assert.deepEqual(args,[first,last]);return null;};
 assert.equal(byId('A',first,last),null);
});

test('ровно три строки без приведения типов',()=>{
 const {byId}=load().SharedCalendarQuery;
 assert.equal(byId('A',first),null);
 assert.equal(byId('A',first,last,undefined),null);
 const trap=new Proxy({},{get(){assert.fail('доступ к свойству');}});
 for(const value of [null,undefined,false,1,1n,Symbol(),[first],new String(first),{},trap]){
  assert.equal(byId(value,first,last),null);
  assert.equal(byId('A',value,last),null);
  assert.equal(byId('A',first,value),null);
 }
});
