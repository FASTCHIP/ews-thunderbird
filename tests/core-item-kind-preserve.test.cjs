'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({EwsZones:{'Pacific Standard Time':'America/Los_Angeles'}});
vm.runInContext(fs.readFileSync('xpi/core.js','utf8'),ctx,{filename:'xpi/core.js'});
const Ews=ctx.Ews;
const {soap,m,t}=Ews;

const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({
  namespaceURI,localName,children,textContent,getAttribute:key=>attrs[key]??null
});
const field=(name,value)=>node(t,name,[],{},value);
const envelope=(op,body)=>node(soap,'Envelope',[node(soap,'Body',[
  node(m,op+'Response',[node(m,'ResponseMessages',[
    node(m,op+'ResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),body],{ResponseClass:'Success'})
  ])])
])]);

function snapshot({itemType,startTz,allDay=false}={}){
  const id=()=>node(t,'ItemId',[],{Id:'item',ChangeKey:'ck'});
  const mailbox=(name,address)=>node(t,'Mailbox',[field('Name',name),field('EmailAddress',address)]);
  const details=node(t,'CalendarItem',[
    id(),field('Start','2026-12-15T07:30:00Z'),field('End','2026-12-16T07:30:00Z'),
    field('IsAllDayEvent',String(allDay)),field('IsCancelled','false'),
    field('Subject','Встреча'),field('Location','Комната'),field('Body','Описание'),
    field('Sensitivity','Private'),field('LegacyFreeBusyStatus','Busy'),
    node(t,'Organizer',[mailbox('Организатор','owner@example.invalid')]),
    node(t,'RequiredAttendees',[node(t,'Attendee',[
      mailbox('Участник','guest@example.invalid'),field('ResponseType','Accept')
    ])]),
    ...(itemType===undefined?[]:[field('CalendarItemType',itemType)]),
    ...(startTz===undefined?[]:[node(t,'StartTimeZone',[],{Id:startTz})])
  ]);
  const replies={
    GetFolder:node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:'cal'})])]),
    FindItem:node(m,'RootFolder',[node(t,'Items',[node(t,'CalendarItem',[id()])])],{IncludesLastItemInRange:'true'}),
    GetItem:node(m,'Items',[details])
  };
  const ops=[];
  const parser={parseFromString:op=>({documentElement:envelope(op,replies[op])})};
  return Ews.snapshot({parser,email:'owner@example.invalid',now:Date.parse('2026-12-15T00:00:00Z'),
    call:async(op,body)=>{
      ops.push(op);
      assert.ok(Object.hasOwn(replies,op));
      if(op==='GetItem'){
        assert.match(body,/FieldURI="calendar:CalendarItemType"/);
        assert.match(body,/FieldURI="calendar:StartTimeZone"/);
      }
      return op;
    }}).finally(()=>assert.deepEqual(ops,['GetFolder','FindItem','GetItem']));
}

test('Single сохраняет тип и исходный Id часового пояса, не меняя остальные поля строки',async()=>{
  const result=await snapshot({itemType:'Single',startTz:'Pacific Standard Time',allDay:true});
  assert.deepEqual(JSON.parse(JSON.stringify(result.rows)),[{
    id:'item',ck:'ck',a:'2026-12-14',b:'2026-12-15',dateOnly:true,
    title:'Встреча',location:'Комната',description:'Описание',privacy:'Private',busy:'Busy',cancelled:false,
    organizer:{address:'owner@example.invalid',name:'Организатор'},
    guests:[{address:'guest@example.invalid',name:'Участник',role:'REQ-PARTICIPANT',resource:false,part:'ACCEPTED'}],
    itemType:'Single',startTz:'Pacific Standard Time'
  }]);
});

test('Occurrence и Exception сохраняются как есть, отсутствующий StartTimeZone даёт пустую строку',async()=>{
  for(const itemType of ['Occurrence','Exception']){
    const {rows:[row]}=await snapshot({itemType});
    assert.equal(row.itemType,itemType);
    assert.equal(row.startTz,'');
  }
});

test('Отсутствующий и невалидный CalendarItemType не подменяются на Single',async()=>{
  const {rows:[missing]}=await snapshot();
  assert.equal(missing.itemType,'');
  const itemType=' single ';
  const {rows:[invalid]}=await snapshot({itemType});
  assert.equal(invalid.itemType,itemType);
});

test('RecurringMaster по-прежнему отклоняется с InvalidCalendarView',async()=>{
  await assert.rejects(snapshot({itemType:'RecurringMaster'}),{code:'InvalidCalendarView'});
});
