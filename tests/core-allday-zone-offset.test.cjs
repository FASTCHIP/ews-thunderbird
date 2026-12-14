'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({Intl,EwsZones:{'Russian Standard Time':'Europe/Moscow'}});
for(const name of ['core','meeting-wire']){
  const filename=`xpi/${name}.js`;
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {Ews}=ctx,{soap,m,t}=Ews;
const folder='calendar';
const node=(namespaceURI,localName,value=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',
  getAttribute:k=>attrs[k]??null});
const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
function response(op,...payload){
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[
    M(op+'Response',[M('ResponseMessages',[
      M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})
    ])])
  ])])};
}
const itemId=id=>T('ItemId',[],{Id:id,ChangeKey:'ck'});
function calendar({id='one',start,end,zone='Custom Zone',endZone,allDay=true}){
  return T('CalendarItem',[
    itemId(id),T('CalendarItemType','Single'),T('Start',start),T('End',end),
    T('IsAllDayEvent',String(allDay)),T('IsCancelled','false'),
    ...(zone?[T('StartTimeZone',[],{Id:zone})]:[]),
    ...(endZone?[T('EndTimeZone',[],{Id:endZone})]:[])
  ]);
}
const midnight=offset=>({start:`2026-12-14T00:00:00${offset}`,end:`2026-12-15T00:00:00${offset}`});
const evening={start:'2026-12-14T20:00:00-05:00',end:'2026-12-15T20:00:00-05:00'};

async function snapshot(events,{sync=false,localZone='UTC'}={}){
  const documents={GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]))};
  if(sync){
    documents.SyncFolderItems=response('SyncFolderItems',M('SyncState','next'),M('IncludesLastItemInRange','true'),
      M('Changes',events.map(event=>T('Create',[calendar(event)]))));
  }else{
    documents.FindItem=response('FindItem',M('RootFolder',[
      T('Items',events.map(({id='one'})=>T('CalendarItem',[itemId(id)])))
    ],{IncludesLastItemInRange:'true',TotalItemsInView:String(events.length)}));
    documents.GetItem=response('GetItem',M('Items',events.map(calendar)));
  }
  const calls=[];
  const result=await Ews.snapshot({email:'calendar@example.invalid',localZone,initialSync:sync,
    from:Date.parse('2026-12-12T00:00:00Z'),to:Date.parse('2026-12-17T00:00:00Z'),
    call:async op=>{calls.push(op);assert.ok(Object.hasOwn(documents,op),`Неожиданный запрос: ${op}`);return op;},
    parser:{parseFromString:op=>documents[op]}});
  assert.deepEqual(calls,sync?['GetFolder','SyncFolderItems']:['GetFolder','FindItem','GetItem']);
  return result;
}
const dates=row=>[row.a,row.b];
const localDates=['2026-12-14','2026-12-15'],nextDates=['2026-12-15','2026-12-16'];

for(const offset of ['+03:00','-05:00']){
  test(`Custom Zone, Start=2026-12-14T00:00:00${offset}: точные даты`,async()=>{
    const {rows:[row]}=await snapshot([midnight(offset)]);
    assert.equal(row.dateOnly,true);
    assert.deepEqual(dates(row),localDates);
  });
}

test('Неизвестные зоны и -05:00: обе даты на сутки раньше дат UTC',async()=>{
  const {rows:[row]}=await snapshot([{...evening,zone:'tzone://Microsoft/Custom',endZone:'Custom Zone'}]);
  assert.deepEqual(dates(row),localDates);
});

test('Custom Zone, Start=2026-12-14T00:00:00Z: строка пропускается с причиной, а не роняет снимок',async()=>{
  // Правка координатора после grid178/R1: снимок больше не отклоняется целиком из-за строки с `Z`
  // и неизвестной зоной — строка пропускается, соседние сохраняются, полнота не выдаётся за факт.
  const {rows,skipped,coverage,syncState}=await snapshot([midnight('Z')],{localZone:'Europe/Moscow'});
  assert.equal(rows.length,0);
  assert.deepEqual(structuredClone(skipped),{count:1,reason:'UnknownTimeZone'});
  assert.equal(coverage.complete,false);
  assert.equal(syncState,undefined);
});

for(const [zone,localZone] of [['Europe/Moscow','UTC'],['Russian Standard Time','UTC'],['','Europe/Moscow']]){
  test(`${zone||'Зона профиля'}: известная зона важнее смещения в значении`,async()=>{
    const {rows:[row]}=await snapshot([{...evening,zone}],{localZone});
    assert.deepEqual(dates(row),nextDates);
  });
}

test('Отсутствующая зона события и неизвестная зона профиля: UnknownTimeZone даже со смещением',async()=>{
  await assert.rejects(snapshot([{...evening,zone:''}],{localZone:'Custom Zone'}),{code:'UnknownTimeZone'});
});

test('Обычное событие с неизвестной зоной сохраняет моменты UTC',async()=>{
  const {rows:[row]}=await snapshot([{...evening,allDay:false}]);
  assert.equal(row.dateOnly,false);
  assert.deepEqual(dates(row),['2026-12-15T01:00:00.000Z','2026-12-16T01:00:00.000Z']);
});

test('SyncFolderItems: после события с неизвестной зоной применяется и следующее',async()=>{
  const {rows,syncState}=await snapshot([midnight('+03:00'),{...evening,id:'two',zone:'UTC'}],{sync:true});
  assert.equal(syncState,'next');
  assert.deepEqual(Array.from(rows,row=>[row.id,...dates(row)]),[
    ['one',...localDates],['two',...nextDates]
  ]);
});
