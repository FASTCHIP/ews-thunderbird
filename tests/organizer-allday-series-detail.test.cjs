'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const env=vm.createContext({});
for(const name of ['core','meeting-wire','organizer-wire']){
 vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
}
const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=node('http://schemas.microsoft.com/exchange/services/2006/types');
const m=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=node('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const dayStart='2026-12-15T00:00:00',dayEnd='2026-12-16T00:00:00';

function detail({type='RecurringMaster',allDay=true,start=dayStart,end=dayEnd}={}){
 const id='calendar-item';
 const fields={CalendarItemType:type,IsRecurring:type!=='Single',IsAllDayEvent:allDay,UID:'uid-1',Subject:'Встреча',Start:start,End:end};
 const item=t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:'ck-1'}),t('ParentFolderId',[],{Id:'calendar-1'}),
  ...Object.entries(fields).filter(([,value])=>value!==null).map(([name,value])=>field(name,value)),
  t('Organizer',[t('Mailbox',[field('EmailAddress','owner@example.invalid')])])]);
 const message=m('GetItemResponseMessage',[m('ResponseCode',[],{},'NoError'),m('Items',[item])],{ResponseClass:'Success'});
 const documentElement=s('Envelope',[s('Body',[m('GetItemResponse',[m('ResponseMessages',[message])])])]);
 return env.OrganizerWire.detail({parseFromString:()=>({documentElement})},'<fixture/>',id);
}

test('мастер на весь день без смещения: календарные границы',()=>{
 const d=detail();
 assert.deepEqual([d.type,d.recurring,d.allDay,d.start,d.end],['RecurringMaster',true,true,'2026-12-15','2026-12-16']);
});

for(const type of ['Occurrence','Exception'])test(`${type} на весь день без смещения: календарные границы`,()=>{
 const d=detail({type,start:'2026-12-22T00:00:00.000',end:'2026-12-23T00:00:00'});
 assert.deepEqual([d.type,d.recurring,d.allDay,d.start,d.end],[type,true,true,'2026-12-22','2026-12-23']);
});

test('одиночная встреча на весь день сохраняет прежний формат',()=>{
 const d=detail({type:'Single'});
 assert.deepEqual([d.type,d.recurring,d.allDay,d.start,d.end],['Single',false,true,'2026-12-15T00:00:00.000Z','2026-12-16T00:00:00.000Z']);
});

for(const [zone,start,end] of [
 ['Z','2026-12-15T09:30:00Z','2026-12-15T10:45:00Z'],
 ['+03:00','2026-12-15T12:30:00+03:00','2026-12-15T13:45:00+03:00'],
])test(`часовой мастер с ${zone}: прежние UTC-границы`,()=>{
 const d=detail({allDay:false,start,end});
 assert.deepEqual([d.type,d.recurring,d.allDay,d.start,d.end],['RecurringMaster',true,false,'2026-12-15T09:30:00.000Z','2026-12-15T10:45:00.000Z']);
});

test('явное смещение у мастера на весь день по-прежнему нормализуется в UTC',()=>{
 const d=detail({start:'2026-12-15T00:00:00+03:00',end:'2026-12-16T00:00:00+03:00'});
 assert.deepEqual([d.start,d.end],['2026-12-14T21:00:00.000Z','2026-12-15T21:00:00.000Z']);
});

for(const [label,over] of [
 ['часовой мастер без смещения',{allDay:false,end:dayEnd+'Z'}],
 ['мастер без признака вседневности и без смещения',{allDay:null,start:dayStart+'Z'}],
 ['равные календарные границы',{end:dayStart}],
 ['обратные календарные границы',{start:dayEnd,end:dayStart}],
 ['равные границы с разной формой записи',{end:dayStart+'Z'}],
 ['равные моменты с разным смещением',{allDay:false,start:dayStart+'Z',end:'2026-12-15T03:00:00+03:00'}],
 ['пустое начало',{start:''}],
 ['мусорный конец',{end:'not-a-date'}],
 ['несуществующая календарная дата',{start:'2026-02-29T00:00:00'}],
 ['недопустимое время',{end:'2026-12-16T00:60:00'}],
])test(`${label}: InvalidDate`,()=>{
 assert.throws(()=>detail(over),{code:'InvalidDate'});
});
