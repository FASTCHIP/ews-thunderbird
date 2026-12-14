'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const ctx=createContext();
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {Ews,MeetingWire}=ctx;
const node=namespaceURI=>(localName,children=[],textContent='',attrs={})=>({
  namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
});
const S=node(Ews.soap),M=node(Ews.m),T=node(Ews.t);
const field=(tag,value)=>T(tag,[],value);
const key=(id,ck)=>T('ItemId',[],'',{Id:id,ChangeKey:ck});
const folder='calendar',saved='saved==',next='next==',probed='probed==';
const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const inside={a:'2030-10-25T09:00:00.000Z',b:'2030-10-25T10:00:00.000Z'};
const outside={a:'2030-10-26T00:00:00.000Z',b:'2030-10-26T01:00:00.000Z'};
const old={id:'A',ck:'ck1',title:'Старая тема',itemType:'Single',...inside};
const changed={...old,ck:'ck2',title:'Тема из дельты'};
const full={...changed,title:'Тема из GetItem'};
const removed={...old,id:'D',title:'Удалённая встреча'};
const other={...full,id:'B',title:'Другая встреча'};
const beyond={...other,...outside};

function item(row,types=[row.itemType]){
  return T('CalendarItem',[key(row.id,row.ck),field('Start',row.a),field('End',row.b),
    field('Subject',row.title),field('IsAllDayEvent','false'),field('IsCancelled','false'),
    ...types.map(type=>field('CalendarItemType',type))]);
}
const update=(row,types)=>T('Update',[item(row,types)]);
const remove=row=>T('Delete',[key(row.id)]);
const page=(state,changes)=>[M('SyncState',[],state),M('IncludesLastItemInRange',[],'true'),M('Changes',changes)];
const response=(op,children)=>{
  const msg=M(op+'ResponseMessage',[M('ResponseCode',[],'NoError'),...children],'',{ResponseClass:'Success'});
  return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
};

function fixture({changes,deltaState=next,probeChanges,read=[full]}){
  // Подменяем только транспорт и XML DOM, а не разбор или проверки снимка.
  const docs={
    GetFolder:response('GetFolder',[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:folder})])])]),
    FindItem:response('FindItem',[M('RootFolder',[T('Items',read.map(({id,ck})=>T('CalendarItem',[key(id,ck)])))],
      '',{IncludesLastItemInRange:'true'})]),
    GetItem:response('GetItem',[M('Items',read.map(row=>item(row)))])
  };
  if(changes)docs.delta=response('SyncFolderItems',page(deltaState,changes));
  if(probeChanges)docs.probe=response('SyncFolderItems',page(probed,probeChanges));
  const requests=[];
  const parser={parseFromString(reply){
    assert.ok(Object.hasOwn(docs,reply),`Нет ответа для ${reply}`);
    return docs[reply];
  }};
  const call=async (op,body)=>{
    const state=/<m:SyncState>([^<]*)<\/m:SyncState>/.exec(body)?.[1];
    requests.push([op,state]);
    return op==='SyncFolderItems'?(state===undefined?'probe':'delta'):op;
  };
  const snapshot=(previous,options)=>Ews.snapshot({call,parser,email:'owner@example.invalid',from,to,maxCalls:2,
    previous,previousSync:previous&&{folder,start:from,end:to,syncState:saved},...options});
  return {requests,parser,snapshot};
}

const deltaOps=[['GetFolder',undefined],['SyncFolderItems',saved]];
const fullOps=[['FindItem',undefined],['GetItem',undefined]];
const probeOp=['SyncFolderItems',undefined];
function assertSnapshot(result,rows,syncState,calls){
  assert.deepEqual(Array.from(result.rows,({id,ck,title,itemType,a,b})=>({id,ck,title,itemType,a,b})),rows);
  assert.deepEqual(JSON.parse(JSON.stringify(result.coverage)),{from,to,covered:[{from,to}],complete:true,calls});
  assert.equal(result.syncState,syncState);
  assert.equal(Object.hasOwn(result,'syncState'),syncState!==undefined);
}

for(const [label,types,itemType] of [
  ['без CalendarItemType',[],''],
  ['с пустым CalendarItemType',[''],''],
  ['с дублированным CalendarItemType',['Single','Occurrence'],'Single'],
  ['с неизвестным CalendarItemType',['unknown'],'unknown']
]){
  test(`UpdateItem в дельте ${label} применяется без полного чтения`,async()=>{
    const f=fixture({changes:[update(changed,types)]});
    assertSnapshot(await f.snapshot([old]),[{...changed,itemType}],next,1);
    assert.deepEqual(f.requests,deltaOps);
  });
}

test('Delete и Update с известным типом внутри окна применяются при неизменном курсоре',async()=>{
  const f=fixture({changes:[remove(removed),update(changed,['Occurrence'])],deltaState:saved});
  assertSnapshot(await f.snapshot([removed,old]),[{...changed,itemType:'Occurrence'}],saved,1);
  assert.deepEqual(f.requests,deltaOps);
});

test('Согласованный Single обновляет снимок и продвигает курсор без полного чтения',async()=>{
  const f=fixture({changes:[update(changed)]});
  assertSnapshot(await f.snapshot([old]),[changed],next,1);
  assert.deepEqual(f.requests,deltaOps);
});

test('RecurringMaster за окном отклоняется item(): дельта отброшена, окно перечитано',async()=>{
  const master=update(beyond,['RecurringMaster']);
  const f=fixture({changes:[update(changed),master]});
  // Формат страницы допустим: отказ возникает не в parseSync.
  const parsed=MeetingWire.parseSync(f.parser,'delta');
  assert.deepEqual(Array.from(parsed.updates,({itemId,itemType})=>[itemId,itemType]),
    [['A','Single'],['B','RecurringMaster']]);
  assertSnapshot(await f.snapshot([old]),[full],undefined,1);
  assert.deepEqual(f.requests,[...deltaOps,...fullOps]);

  const control=fixture({changes:[update(changed),update(beyond)]});
  assertSnapshot(await control.snapshot([old]),[changed],next,1);
  assert.deepEqual(control.requests,deltaOps);
});

test('probeCoherent отклоняет любого RecurringMaster: за окном с непрочитанным Id диапазон серии не доказан',async()=>{
  const probeChanges=[update(changed),update(beyond,['RecurringMaster'])];
  const expectedOps=[deltaOps[0],...fullOps,probeOp];
  const unread=fixture({probeChanges});
  // Правило v2: проба не запрашивает данных о экземплярах серии, поэтому любой
  // мастер блокирует курсор, даже если даты мастера за окном, а Id непрочитан.
  assertSnapshot(await unread.snapshot(undefined,{cursor:true}),[full],undefined,2);
  assert.deepEqual(unread.requests,expectedOps);

  // Контроль: тот же объект за окном с явным Single не блокирует пробу — курсор выдаётся.
  const control=fixture({probeChanges:[update(changed),update(beyond,['Single'])]});
  assertSnapshot(await control.snapshot(undefined,{cursor:true}),[full],probed,2);
  assert.deepEqual(control.requests,expectedOps);
});
