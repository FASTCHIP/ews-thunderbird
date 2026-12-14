'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8'),wire=readFileSync('xpi/meeting-wire.js','utf8');
const folder='calendar',email='owner@example.invalid',saved='saved==',next='next==';
const start='2030-10-25T00:00:00.000Z',end='2030-10-26T00:00:00.000Z';
const from=Date.parse(start),to=Date.parse(end);
const occurrence={id:'O',ck:'occ-1',title:'Экземпляр серии',itemType:'Occurrence',
  a:'2030-10-25T09:00:00.000Z',b:'2030-10-25T10:00:00.000Z'};
const master={...occurrence,id:'M',ck:'master-1',title:'Мастер серии',itemType:'RecurringMaster',
  a:end,b:'2030-10-26T01:00:00.000Z'};
const old={...occurrence,id:'A',ck:'old-1',title:'Старая тема',itemType:'Single'};
const changed={...old,ck:'delta-1',title:'Тема из дельты'};
const full={...old,ck:'full-1',title:'Тема из полного чтения'};
const outside={...occurrence,id:'X',a:master.a,b:master.b};

function fixture({changes,read=[full],source=core}){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {Ews,MeetingWire}=ctx;
  const node=namespaceURI=>(localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const S=node(Ews.soap),M=node(Ews.m),T=node(Ews.t);
  const field=(tag,value)=>T(tag,[],value);
  const key=(id,ck)=>T('ItemId',[],'',{Id:id,ChangeKey:ck});
  const item=(row,types=[row.itemType])=>T('CalendarItem',[key(row.id,row.ck),field('Start',row.a),field('End',row.b),
    field('Subject',row.title),field('IsAllDayEvent','false'),field('IsCancelled','false'),
    ...types.map(type=>field('CalendarItemType',type))]);
  const change=(kind,row,types)=>T(kind,[kind==='Delete'?key(row.id):item(row,types)]);
  const response=(op,children)=>{
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],'NoError'),...children],'',{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  };
  const page=(state,entries)=>response('SyncFolderItems',[M('SyncState',[],state),
    M('IncludesLastItemInRange',[],'true'),M('Changes',entries)]);
  // Подменяем только транспорт и XML DOM; проба была бы согласованной, если бы её вызвали.
  const docs={
    GetFolder:response('GetFolder',[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:folder})])])]),
    FindItem:response('FindItem',[M('RootFolder',[T('Items',read.map(({id,ck})=>T('CalendarItem',[key(id,ck)])))],
      '',{IncludesLastItemInRange:'true'})]),
    GetItem:response('GetItem',[M('Items',read.map(row=>item(row)))]),
    delta:page(next,changes.map(args=>change(...args))),
    probe:page('probed==',read.map(row=>change('Create',row)))
  };
  const parser={parseFromString(reply,mime){
    assert.equal(mime,'application/xml');
    assert.ok(Object.hasOwn(docs,reply),`Нет ответа для ${reply}`);
    return docs[reply];
  }};
  const requests=[];
  const call=async(op,body)=>{
    requests.push([op,body]);
    return op==='SyncFolderItems'?(body.includes('<m:SyncState>')?'delta':'probe'):op;
  };
  const deltaOps=[['GetFolder',Ews.folderRequest(email)],['SyncFolderItems',MeetingWire.syncRequest(folder,saved)]];
  const fullOps=[['FindItem',Ews.findRequest(folder,from,to)],['GetItem',Ews.itemRequest(read.map(row=>row.id))]];
  const snapshot=(rows,cursor=false)=>Ews.snapshot({call,parser,email,from,to,maxCalls:2,cursor,
    previousSync:Object.freeze({folder,start:from,end:to,syncState:saved,
      rows:Object.freeze(rows.map(row=>Object.freeze({...row})))}),
    previousCoverage:{covered:[{from:from-1,to:from}],complete:false}});
  return {requests,deltaOps,fullOps,snapshot,parseDelta:()=>MeetingWire.parseSync(parser,'delta')};
}

function assertSnapshot(result,rows,syncState){
  assert.deepEqual(Array.from(result.rows,({id,ck,title,itemType,a,b})=>({id,ck,title,itemType,a,b})),rows);
  assert.deepEqual(JSON.parse(JSON.stringify(result.coverage)),{from,to,covered:[{from:from-1,to}],complete:true,calls:1});
  assert.equal(result.syncState,syncState);
  assert.equal(Object.hasOwn(result,'syncState'),syncState!==undefined);
}

function assertTrace(f,reRead){
  const expected=reRead?[...f.deltaOps,...f.fullOps]:f.deltaOps;
  assert.deepEqual(f.requests.map(([op])=>op),expected.map(([op])=>op),'Порядок SOAP-запросов');
  assert.deepEqual(f.requests,expected);
}

async function assertKnownDelete(source){
  const f=fixture({changes:[['Delete',occurrence],['Update',changed]],source});
  const result=await f.snapshot([occurrence,old]);
  assertTrace(f,false);
  assertSnapshot(result,[changed],next);
}

test('Delete известного экземпляра удаляет строку и продвигает курсор без повторного чтения',()=>assertKnownDelete(core));

async function assertMasterDelete(source){
  const f=fixture({changes:[['Delete',master],['Update',changed]],source});
  const result=await f.snapshot([occurrence,old],true);
  assertTrace(f,true);
  assertSnapshot(result,[full],undefined);
}

test('Delete неизвестного мастер-Id перечитывает окно без публикации курсора',()=>assertMasterDelete(core));

for(const [kind,type] of [['Create','Occurrence'],['Update','Exception'],['Update','Single']]){
  test(`${kind} явно доказывает тип ${type} за окном до Delete: полного чтения нет`,async()=>{
    const f=fixture({changes:[[kind,{...outside,itemType:type}],['Delete',outside],['Update',changed]]});
    const result=await f.snapshot([old]);
    assertTrace(f,false);
    assertSnapshot(result,[changed],next);
  });
}

for(const [label,changes] of [
  ['тип не указан',[['Update',outside,[]],['Delete',outside]]],
  ['тип продублирован',[['Update',outside,['Occurrence','RecurringMaster']],['Delete',outside]]],
  ['тип не указан у добавленной в окно строки',[['Create',{...occurrence,id:outside.id},[]],['Delete',outside]]],
  ['тип указан только после Delete',[['Delete',outside],['Create',outside]]]
]){
  test(`Delete неизвестного Id требует полного чтения: ${label}`,async()=>{
    const f=fixture({changes});
    const result=await f.snapshot([old]);
    assertTrace(f,true);
    assertSnapshot(result,[full],undefined);
  });
}

test('RecurringMaster проходит parseSync, но item() отклоняет его: публикуется только полное чтение',async()=>{
  const f=fixture({changes:[['Update',changed],['Update',master]],read:[full,occurrence]});
  assert.deepEqual(Array.from(f.parseDelta().updates,({itemId,itemType})=>[itemId,itemType]),
    [[changed.id,'Single'],[master.id,'RecurringMaster']]);
  const result=await f.snapshot([old]);
  assertTrace(f,true);
  assertSnapshot(result,[full,occurrence],undefined);
});

test('Негативный контроль: лишнее и пропущенное полные чтения ломают SOAP-трассу',async()=>{
  // Искусственные варианты живут только в отдельных VM, файлы не меняются.
  const guard='if(nonMasters&&!nonMasters.delete(id)){';
  assert.equal(core.split(guard).length,2);
  const delta=['GetFolder','SyncFolderItems'],full=[...delta,'FindItem','GetItem'];
  await assert.rejects(assertKnownDelete(core.replace(guard,'if(nonMasters){')),
    {code:'ERR_ASSERTION',message:/^Порядок SOAP-запросов/,actual:full,expected:delta});
  await assert.rejects(assertMasterDelete(core.replace(guard,'if(false){')),
    {code:'ERR_ASSERTION',message:/^Порядок SOAP-запросов/,actual:delta,expected:full});
});
