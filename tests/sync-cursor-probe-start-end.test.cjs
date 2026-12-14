'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00Z',end='2030-10-25T10:00:00Z';
const outsideStart='2030-10-26T00:00:00Z';
const core=readFileSync('xpi/core.js','utf8'),wire=readFileSync('xpi/meeting-wire.js','utf8');
const update=(id,ck,a,b)=>['Update',id,ck,a,b];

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
  const page=changes.map(([kind,id,ck,a,b])=>T(kind,[T('CalendarItem',[
    key(id,ck),...(a===null?[]:[field('Start',a)]),...(b===null?[]:[field('End',b)]),field('CalendarItemType','Single')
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
  assert.equal(result.syncState,wantCursor?'next==':undefined,'Состояние курсора');
  assert.equal(Object.hasOwn(result,'syncState'),wantCursor);
}

// Для непрочитанного B подстановка NaN обходит разбор только отсутствующей даты.
// Другая дата по-прежнему разбирается строго; NaN не образует интервал внутри окна.
// v2: проба обязана покрыть все строки полного чтения, поэтому входы содержат
// согласованную запись A; без неё R≠P при любой дате и мутация не изолирует причину.
for(const [name,changes,wantCursor,before,after] of [
  ['Нет Start при валидном End',[update('B','ck',null,end),update('A','ck2',start,end)],false,
    "a=instant(txt(node,'Start'))","a=txt(node,'Start')===''?NaN:instant(txt(node,'Start'))"],
  ['Нет End при валидном Start на правой границе',[update('B','ck',outsideStart,null),update('A','ck2',start,end)],false,
    "b=instant(txt(node,'End'))","b=txt(node,'End')===''?NaN:instant(txt(node,'End'))"],
  ['Перевёрнутый интервал при валидных датах',[update('A','ck2',end,start)],false,
    'if(b<a)return false;',''],
  ['Согласованная запись внутри окна',[update('A','ck2',start,end)],true,
    'const inside=a<end&&b>start;','const inside=a>=end&&b>start;']
]){
  test(name,async()=>{
    await check(changes,wantCursor);
    const at=core.indexOf(before);
    assert.notEqual(at,-1,'Фрагмент для мутации не найден');
    assert.equal(at,core.lastIndexOf(before),'Фрагмент для мутации не уникален');
    const mutated=core.replace(before,()=>after);
    await assert.rejects(check(changes,wantCursor,mutated),{
      code:'ERR_ASSERTION',message:/^Состояние курсора(?:\r?\n|$)/,
      actual:wantCursor?undefined:'next==',expected:wantCursor?'next==':undefined
    });
  });
}
