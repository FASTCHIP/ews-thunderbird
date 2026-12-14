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
function calendar({id='one',start,end,zone='Custom Zone',endZone,allDay=true,bounds=[T('Start',start),T('End',end)]}){
  return T('CalendarItem',[
    itemId(id),T('CalendarItemType','Single'),...bounds,
    T('IsAllDayEvent',String(allDay)),T('IsCancelled','false'),
    ...(zone?[T('StartTimeZone',[],{Id:zone})]:[]),
    ...(endZone?[T('EndTimeZone',[],{Id:endZone})]:[])
  ]);
}
const midnight=offset=>({start:`2026-12-14T00:00:00${offset}`,end:`2026-12-15T00:00:00${offset}`});
const evening={start:'2026-12-14T20:00:00-05:00',end:'2026-12-15T20:00:00-05:00'};

async function snapshot(events,{sync=false,cursor=false,full,localZone='UTC'}={}){
  const documents={GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]))};
  if(sync||cursor){
    documents.SyncFolderItems=response('SyncFolderItems',M('SyncState','next'),M('IncludesLastItemInRange','true'),
      M('Changes',events.map(event=>T('Create',[calendar(event)]))));
  }
  if(!sync||full){
    events=full??events;
    documents.FindItem=response('FindItem',M('RootFolder',[
      T('Items',events.map(({id='one'})=>T('CalendarItem',[itemId(id)])))
    ],{IncludesLastItemInRange:'true',TotalItemsInView:String(events.length)}));
    documents.GetItem=response('GetItem',M('Items',events.map(calendar)));
  }
  const calls=[];
  const result=await Ews.snapshot({email:'calendar@example.invalid',localZone,initialSync:sync,cursor,
    from:Date.parse('2026-12-12T00:00:00Z'),to:Date.parse('2026-12-17T00:00:00Z'),
    call:async op=>{calls.push(op);assert.ok(Object.hasOwn(documents,op),`Неожиданный запрос: ${op}`);return op;},
    parser:{parseFromString:op=>documents[op]}});
  assert.deepEqual(calls,['GetFolder',...(sync?['SyncFolderItems']:[]),
    ...(!sync||full?['FindItem','GetItem']:[]),...(cursor?['SyncFolderItems']:[])]);
  return result;
}
const dates=row=>[row.a,row.b];
const localDates=['2026-12-14','2026-12-15'],nextDates=['2026-12-15','2026-12-16'];

for(const tag of ['Start','End']){
  const event={...midnight('Z'),allDay:false},value=event[tag.toLowerCase()];
  const field=T(tag,value),withFields=(...fields)=>({allDay:false,bounds:tag==='Start'
    ?[...fields,T('End',event.end)]:[T('Start',event.start),...fields]});
  const nil=v=>({...field,getAttributeNS:(ns,key)=>ns==='http://www.w3.org/2001/XMLSchema-instance'&&key==='nil'?v:null});
  const long=value.slice(0,-1)+'.'+'0'.repeat(16363)+'Z';
  const expected=['2026-12-14T00:00:00.000Z','2026-12-15T00:00:00.000Z'];
  for(const [name,bad,code='InvalidResponse'] of [
    ['дубликат',withFields(field,T(tag,value))],
    ['вложенный элемент',withFields({...field,children:[T('Value',value)]})],
    ['конфликт пространств имён',withFields(field,M(tag,value))],
    ...[' true ','1','yes',''].map(v=>[`xsi:nil="${v}"`,withFields(nil(v))]),
    ['нет даты',withFields(),'InvalidDate'],
    ['лишний символ после длинной даты',withFields(T(tag,long+'!')),'InvalidDate']
  ]){
    test(`${tag}: ${name}`,async()=>{
      await assert.rejects(snapshot([bad]),{code});
      for(const mode of [{sync:true},{cursor:true}]){
        const result=await snapshot([bad],{...mode,full:[event]});
        assert.equal(result.syncState,undefined);
        assert.deepEqual(Array.from(result.rows,dates),[expected]);
      }
    });
  }
  test(`${tag}: допустимы xsi:nil=false, 0 и длинная дробная часть`,async()=>{
    for(const good of [nil(' false '),nil('0'),T(tag,long.slice(0,-1)+'0Z')]){
      for(const mode of [{sync:true},{cursor:true}]){
        const result=await snapshot([withFields(good)],mode);
        assert.equal(result.syncState,'next');
        assert.deepEqual(Array.from(result.rows,dates),[expected]);
      }
    }
  });
}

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

for(const [bound,value] of [
  ['start','0000-12-14T12:00:00Z'],
  ['start','2026-02-29T00:15:00+03:00'],
  ['start','2026-04-31T12:00:00Z'],
  ['end','2026-12-14T24:00:00Z'],
  ['end','2026-12-14T12:60:00Z'],
  ['end','2026-12-14T12:00:60Z'],
  ['start','2026-12-14T12:00:00+03:60'],
  ['start','2026-12-14T12:00:00+14:01'],
  ['end','2026-12-14T12:00:00-14:01'],
  ['end','2026-12-14T12:00:00-15:00']
]){
  test(`Снимок: неверное значение ${bound}=${value} отклоняется до пересчёта в UTC`,async()=>{
    const event={allDay:false,start:'2026-12-13T00:00:00Z',end:'2026-12-16T00:00:00Z',[bound]:value};
    await assert.rejects(snapshot([event]),{code:'InvalidDate'});
  });
}

test('Снимок: 29 февраля и дробные секунды при переходе через полночь',async()=>{
  const {rows:[row]}=await snapshot([{allDay:false,start:'2024-02-29T00:15:00.1234567+05:30',end:'2024-02-29T01:00:00Z'}]);
  assert.deepEqual(dates(row),['2024-02-28T18:45:00.123Z','2024-02-29T01:00:00.000Z']);
});

test('Снимок: допустимы оба предельных смещения',async()=>{
  const {rows:[row]}=await snapshot([{allDay:false,start:'2026-12-14T12:00:00+14:00',end:'2026-12-14T12:00:00-14:00'}]);
  assert.deepEqual(dates(row),['2026-12-13T22:00:00.000Z','2026-12-15T02:00:00.000Z']);
});

test('SyncFolderItems: после события с неизвестной зоной применяется и следующее',async()=>{
  const {rows,syncState}=await snapshot([midnight('+03:00'),{...evening,id:'two',zone:'UTC'}],{sync:true});
  assert.equal(syncState,'next');
  assert.deepEqual(Array.from(rows,row=>[row.id,...dates(row)]),[
    ['one',...localDates],['two',...nextDates]
  ]);
});
