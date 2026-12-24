'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope=Object.create(null);
for(const name of ['range','calendar-response','calendar-union'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
assert.deepEqual(Reflect.ownKeys(scope),['SharedRange','SharedCalendarResponse','SharedCalendarUnion']);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarUnion),['parse']);
const {parse}=scope.SharedCalendarUnion;
const s='http://schemas.xmlsoap.org/soap/envelope/';
const m='http://schemas.microsoft.com/exchange/services/2006/messages';
const t='http://schemas.microsoft.com/exchange/services/2006/types';
const xml='<fixture/>',id='Cal+/=',first='2024-02-28',last='2024-02-29';
function el(namespaceURI,localName,children=[],attrs={},textContent=''){
 return {namespaceURI,localName,children,textContent,getAttribute:key=>attrs[key]??null};
}
function run(rows,complete='true',count=rows.length){
 const items=rows.map(([start,end,parent=id],i)=>el(t,'CalendarItem',[
  el(t,'ItemId',[],{Id:'private'+i,ChangeKey:'ck'}),el(t,'ParentFolderId',[],{Id:parent}),
  el(t,'Start',[],{},start),el(t,'End',[],{},end),el(t,'IsCancelled',[],{},'false'),
  el(t,'LegacyFreeBusyStatus',[],{},i?'Tentative':'OOF')]));
 const folder=el(m,'RootFolder',[el(t,'Items',items)],{IncludesLastItemInRange:complete,TotalItemsInView:String(count)});
 const msg=el(m,'FindItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),folder],{ResponseClass:'Success'});
 const response=el(m,'FindItemResponse',[el(m,'ResponseMessages',[msg])]);
 const calls=[];
 const parser={parseFromString(...args){calls.push(args);return {documentElement:el(s,'Envelope',[el(s,'Body',[response])])};}};
 const result=parse(parser,xml,id,first,last);
 assert.deepEqual(calls,[[xml,'application/xml']]);
 return result;
}
const before='2024-02-27T23:00:00Z',after='2024-03-01T01:00:00Z';
const a=first+'T02:00:00Z',b=first+'T03:00:00Z',c=first+'T04:00:00Z',d=first+'T05:00:00Z';
const end=last+'T12:00:00.1Z',next=last+'T12:00:00.101Z';
test('одинаковый союз без деталей: оба края, вложение, пересечение, касание и зазор 1 мс',()=>{
 const expected=[[first+'T00:00:00.000Z',last+'T12:00:00.100Z'],[next,'2024-03-01T00:00:00.000Z']];
 const rows=[[before,c],[a,b],[first+'T03:30:00Z',d],[d,end],[next,after]];
 for(const source of [rows,rows.slice().reverse(),[[next,after],[before,end]]]){
  const result=run(source);
  assert.deepEqual(structuredClone(result),expected);
  for(const array of [result,...result])assert.deepEqual(Reflect.ownKeys(array),['0','1','length']);
 }
});
test('только подтверждённый ноль даёт пустой массив',()=>{
 assert.deepEqual(structuredClone(run([])),[]);
 assert.equal(run([],'false'),null);
 assert.equal(run([],'true',1),null);
 assert.equal(run([[a,b]],'false'),null);
 assert.equal(run([[a,b],[b,c,'Other']]),null);
 assert.equal(run([[after,'2024-03-02T00:00:00Z']]),null);
 assert.equal(parse({parseFromString(){throw Error();}},xml,id,first,last),null);
});
