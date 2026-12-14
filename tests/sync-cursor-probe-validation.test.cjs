'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00Z',end='2030-10-25T10:00:00Z';
const outsideStart='2030-10-26T00:00:00Z',outsideEnd='2030-10-26T01:00:00Z';
const core=readFileSync('xpi/core.js','utf8'),wire=readFileSync('xpi/meeting-wire.js','utf8');
const update=(ck='ck2',id='A',a=start,b=end,fields)=>['Update',id,ck,a,b,fields],single={itemType:'Single'};
const create=(id='A',ck='ck2')=>['Create',id,ck,start,end,single];
const remove=id=>['Delete',id];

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
  const page=changes.map(([kind,id,ck,a,b,{parents=[],itemType='Single'}={}])=>T(kind,[kind==='Delete'?key(id):T('CalendarItem',[
    key(id,ck),...(a===null?[]:[field('Start',a)]),...(b===null?[]:[field('End',b)]),
    ...parents.map(Id=>T('ParentFolderId',[],'',{Id})),...(itemType?[field('CalendarItemType',itemType)]:[])
  ])]));
  const payloads={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:'calendar'})])])],
    FindItem:[M('RootFolder',[T('Items',[T('CalendarItem',[current])])],'',{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[T('CalendarItem',[current,field('Start',start),field('End',end),
      field('Subject','Полное чтение'),field('IsAllDayEvent','false'),field('IsCancelled','false')])])],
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

const missingEnd=[update(),update('ck','B',outsideStart,null)];
for(const [name,changes,wantCursor] of [
  ['Id и ChangeKey совпадают внутри окна',[update()],true],
  ['Элемент за окном отсутствует в наборе',[update(),update('ck','B',outsideStart,outsideEnd)],true],
  ['Последний Update совпадает с набором',[update('ck1'),update()],true],
  ['Create перед Delete отсутствующего элемента',[create('B','ck'),remove('B'),update()],true],
  ['Удаление чужого Id',[remove('B')],false],
  ['Delete перед согласованным Update',[remove('A'),update()],false],
  ['Delete перед Create с теми же Id и ChangeKey',[remove('A'),create()],false],
  ['Согласованный Create без Delete',[create()],true],
  ['Start на правой границе без End',missingEnd,false],
  ['Start за окном с битым End',[update('ck','B',outsideEnd,'битая дата')],false],
  ['End без Start',[update('ck','B',null,end)],false],
  ['Перевёрнутый интервал за окном',[update('ck','B',outsideEnd,outsideStart)],false],
  ['Update с другим ChangeKey',[update('ck1')],false],
  ['Delete прочитанной строки',[remove('A')],false],
  ['Последний Update не совпадает с набором',[update(),update('ck1')],false],
  ['Итоговый Delete прочитанной строки',[update(),remove('A')],false]
]){
  test(name,()=>check(changes,wantCursor));
}

// Негативный контроль: в отдельной временной копии core.js (только в vm) пропускаем
// разбор End при Start >= end. Та же проверка должна поймать ошибочно выданный курсор.
test('Негативный контроль: пропуск проверки End выдаёт курсор',async()=>{
  const mutated=core.replace("a=instant(txt(node,'Start')),b=instant(txt(node,'End'))",
    "a=instant(txt(node,'Start')),b=a<end?instant(txt(node,'End')):a");
  assert.notEqual(mutated,core);
  await assert.rejects(check(missingEnd,false,mutated),{
    code:'ERR_ASSERTION',message:/^Состояние курсора/,actual:'next==',expected:undefined
  });
});

const forwardCheck='for(const [id,ck] of probe)if(rows.get(id)?.ck!==ck)return false;';
const parentCheck="if(parent.length&&(parent.length!==1||parent[0].getAttribute('Id')!==folder))return false;";
const master={itemType:'RecurringMaster'};
const captureMaster="if(type==='RecurringMaster'){masters.push({id,inside});continue;}";
const masterCheck='if(masters.length)return false;';
const deleteCheck='if(rows.has(id)||!nonMaster)return false;';
for(const [name,changes,wantCursor,[before,after]] of [
  ['Create внутри окна с непрочитанным Id',[update(),create('B','ck')],false,[
    forwardCheck,'for(const [id,ck] of probe)if(rows.has(id)&&rows.get(id).ck!==ck)return false;'
  ]],
  ['Перевёрнутый Update внутри окна с совпадающими Id и ChangeKey',[update('ck2','A',end,start)],false,[
    'if(b<a)return false;',''
  ]],
  ['Нет ни Start, ни End у непрочитанного Id',[update(),update('ck','B',null,null)],false,[
    // Строгий разбор Start отверг бы пустое значение раньше ленивой проверки End.
    "a=instant(txt(node,'Start')),b=instant(txt(node,'End'))",
    "a=txt(node,'Start')===''?NaN:instant(txt(node,'Start')),b=a<end?instant(txt(node,'End')):a"
  ]],
  ['ParentFolderId указывает на другую папку',[update('ck2','A',start,end,{parents:['other']})],false,[
    parentCheck,'if(parent.length>1)return false;'
  ]],
  ['Два ParentFolderId указывают на нужную папку',[update('ck2','A',start,end,{parents:['calendar','calendar']})],false,[
    parentCheck,"if(parent.length&&parent[0].getAttribute('Id')!==folder)return false;"
  ]],
  ['RecurringMaster внутри окна с совпадающими Id и ChangeKey',[update('ck2','A',start,end,master)],false,[
    captureMaster,''
  ]],
  ['RecurringMaster вне окна с непрочитанным Id',[update('ck','B',outsideStart,outsideEnd,master),update()],false,[
    masterCheck,'if(masters.some(({inside})=>inside))return false;'
  ]],
  ['RecurringMaster вне окна с прочитанным Id',[update('ck2','A',outsideStart,outsideEnd,master),update()],false,[
    masterCheck,'if(masters.some(({id})=>!latest.has(id)))return false;'
  ]],
  ['Delete непрочитанного Id вместе с согласованным Update',[remove('B'),update()],false,[
    deleteCheck,'if(rows.has(id))return false;'
  ]]
]){
  test(name,async()=>{
    await check(changes,wantCursor);
    // Каждая мутация выполняется отдельно: меняется только временная строка исходника для vm.
    const at=core.indexOf(before);
    assert.notEqual(at,-1,'Фрагмент для мутации не найден');
    assert.equal(at,core.lastIndexOf(before),'Фрагмент для мутации не уникален');
    await assert.rejects(check(changes,wantCursor,core.replace(before,()=>after)),{
      code:'ERR_ASSERTION',message:/^Состояние курсора/,
      actual:wantCursor?undefined:'next==',expected:wantCursor?'next==':undefined
    });
  });
}
