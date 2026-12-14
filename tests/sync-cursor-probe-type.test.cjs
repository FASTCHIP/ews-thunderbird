'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00Z',end='2030-10-25T10:00:00Z';
const outsideStart='2030-10-26T00:00:00Z',outsideEnd='2030-10-26T01:00:00Z';
const core=readFileSync('xpi/core.js','utf8'),wire=readFileSync('xpi/meeting-wire.js','utf8');
const single=['Single'];
const update=(types=single,id='A',ck='ck2',a=start,b=end)=>['Update',id,ck,a,b,types];
const outside=types=>['Create','B','ck1',outsideStart,outsideEnd,types];

async function check(changes,wantCursor,source=core){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {Ews:E}=ctx,{soap,m,t}=E;
  const node=namespaceURI=>(localName,children=[],textContent='',attrs={})=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
  });
  const S=node(soap),M=node(m),T=node(t),field=(tag,value)=>T(tag,[],value);
  const key=(Id,ChangeKey)=>T('ItemId',[],'',{Id,ChangeKey});
  const current=key('A','ck2');
  const page=changes.map(([kind,id,ck,a,b,types])=>T(kind,[T('CalendarItem',[
    key(id,ck),field('Start',a),field('End',b),...types.map(value=>field('CalendarItemType',value))
  ])]));
  const payloads={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:'calendar'})])])],
    FindItem:[M('RootFolder',[T('Items',[T('CalendarItem',[current])])],'',{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[T('CalendarItem',[current,field('Start',start),field('End',end),
      field('CalendarItemType','Single'),field('Subject','Полное чтение'),
      field('IsAllDayEvent','false'),field('IsCancelled','false')])])],
    SyncFolderItems:[M('SyncState',[],'next=='),M('IncludesLastItemInRange',[],'true'),M('Changes',page)]
  };
  const ops=[];
  const call=async op=>{ops.push(op);return op;};
  const parser={parseFromString(op){
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],'NoError'),...payloads[op]],'',{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const result=await E.snapshot({call,parser,email:'owner@example.invalid',cursor:true,from,to,maxCalls:2});
  assert.deepEqual(ops,['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assert.deepEqual(Array.from(result.rows,({id,ck,title})=>[id,ck,title]),[['A','ck2','Полное чтение']]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.coverage)),{from,to,covered:[{from,to}],complete:true,calls:2});
  assert.equal(result.syncState,wantCursor?'next==':undefined,'Состояние курсора');
  assert.equal(Object.hasOwn(result,'syncState'),wantCursor);
}

// Зона мутации — блок проверки типа в probeCoherent (правило v2,
// docs/design-sync-probe-reverse-v2.md): ровно один явный тип на запись,
// мастер блокирует курсор, курсор зависит от итоговой записи по Id.
const gate=[
  "const types=kids(node,t,'CalendarItemType');",
  "if(types.length!==1||types[0].children.length||/^[\\t\\n\\r ]*(true|1)[\\t\\n\\r ]*$/.test(types[0].getAttributeNS?.(xsi,'nil')??''))return false;",
  "const type=types[0].textContent;",
  "if(!['Single','Exception','Occurrence','RecurringMaster'].includes(type))return false;",
  "if(type==='RecurringMaster'){masters.push({id,inside});continue;}"
].join('\n        ');
// Пустая мутация снимает всю проверку типа; rejectType отвергает один конкретный тип.
const rejectType=value=>`if((kids(node,t,'CalendarItemType')[0]?.textContent||'')==='${value}')return false;`;
const mutate=body=>{
  const at=core.indexOf(gate);
  assert.notEqual(at,-1,'Проверка типа не найдена');
  assert.equal(at,core.lastIndexOf(gate),'Проверка типа не уникальна');
  return core.replace(gate,()=>body);
};

for(const [name,changes,wantCursor,mutant] of [
  ['Все записи Single',[update(single,'A','ck1'),update()],true,rejectType('Single')],
  // Последующий Single с тем же Id сворачивает предыдущий Exception: v2 смотрит на итоговую запись.
  ['Exception перед Single',[update(['Exception'],'A','ck1'),update()],true,rejectType('Single')],
  ['Occurrence',[update(['Occurrence'])],true,rejectType('Occurrence')],
  ['RecurringMaster',[update(['RecurringMaster'])],false,''],
  ['Нет CalendarItemType',[update([])],false,''],
  ['Пустой CalendarItemType',[update([''])],false,''],
  ['Повторённый CalendarItemType',[update(['Single','Single'])],false,''],
  ['Неизвестный тип',[update(['unknown'])],false,''],
  ['Другой регистр Single',[update(['single'])],false,''],
  ['Пробелы вокруг Single',[update([' Single '])],false,''],
  ['Нет CalendarItemType за окном',[update(),outside([])],false,''],
  ['Пустой CalendarItemType за окном',[update(),outside([''])],false,''],
  ['Повторённый CalendarItemType за окном',[update(),outside(['Single','Single'])],false,''],
  ['Неизвестный тип за окном',[update(),outside(['unknown'])],false,''],
  ['Occurrence за правой границей окна',[update(),outside(['Occurrence'])],true,rejectType('Occurrence')]
]){
  test(name,async()=>{
    await check(changes,wantCursor);
    // Мутация только проверки типа в памяти: должны совпасть вызовы, строки и покрытие.
    await assert.rejects(check(changes,wantCursor,mutate(mutant)),{
      code:'ERR_ASSERTION',message:/^Состояние курсора/,
      actual:wantCursor?undefined:'next==',expected:wantCursor?'next==':undefined
    });
  });
}
