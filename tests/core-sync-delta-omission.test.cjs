'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const folder='calendar-id',email='owner@example.invalid';
const savedState='saved==',nextState='next==';
const view=['2030-10-25T00:00:00.000Z','2030-10-26T00:00:00.000Z'];
const [from,to]=view.map(Date.parse);

function row(id,ck,title,itemType='Single'){
  return {id,ck,title,itemType,a:'2030-10-25T09:00:00.000Z',b:'2030-10-25T10:00:00.000Z',
    dateOnly:false,location:'',description:'',privacy:'',busy:'',cancelled:false,organizer:null,guests:[],startTz:''};
}
const old=row('event','v1','До изменения'),current=row('event','v2','После изменения');
const other=row('other','o1','Другая встреча'),updatedOther=row('other','o2','Другая встреча обновлена');
const occurrence=row('occurrence','r1','Экземпляр серии','Occurrence');
const currentRows=[current,updatedOther];
const saved=(...rows)=>({folder,start:from,end:to,syncState:savedState,rows});
const getFolder=['GetFolder','calendar',email];
const find=['FindItem',folder,...view];
const get=(...ids)=>['GetItem',ids];
const sync=state=>['SyncFolderItems',folder,state];

// Транспорт выдаёт токены DOM-ответов; обработку SOAP и страниц выполняет настоящий код.
function server({rows,changes,syncCode='NoError',source=core}){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {Ews}=ctx;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,
    getElementsByTagNameNS:()=>[]
  });
  const S=node(Ews.soap),M=node(Ews.m),T=node(Ews.t);
  const text=(tag,value)=>T(tag,[],{},value);
  const key=(id,ck)=>T('ItemId',[],ck===undefined?{Id:id}:{Id:id,ChangeKey:ck});
  const item=(r,details)=>T('CalendarItem',[key(r.id,r.ck),...(details?[
    T('ParentFolderId',[],{Id:folder}),text('Subject',r.title),text('Start',r.a),text('End',r.b),
    text('CalendarItemType',r.itemType),text('IsAllDayEvent','false'),text('IsCancelled','false')]:[])]);
  const trace=[],responses=new Map();
  const match=(xml,re)=>re.exec(xml)?.[1];
  async function call(op,xml){
    const folderId=match(xml,/<t:FolderId Id="([^"]+)"\/>/);
    let payload,code='NoError';
    switch(op){
      case 'GetFolder':
        trace.push([op,match(xml,/<t:DistinguishedFolderId Id="([^"]+)"/),
          match(xml,/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)]);
        payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])];
        break;
      case 'FindItem': {
        const [,start,end]=/<m:CalendarView MaxEntriesReturned="200" StartDate="([^"]+)" EndDate="([^"]+)"\/>/.exec(xml);
        trace.push([op,folderId,start,end]);
        payload=[M('RootFolder',[T('Items',rows.map(r=>item(r,false)))],
          {IncludesLastItemInRange:'true',TotalItemsInView:String(rows.length)})];
        break;
      }
      case 'GetItem': {
        const ids=Array.from(xml.matchAll(/<t:ItemId Id="([^"]+)"\/>/g),m=>m[1]);
        trace.push([op,ids]);
        payload=[M('Items',ids.map(id=>{
          const r=rows.find(r=>r.id===id);
          assert.ok(r,`Неизвестный Id в GetItem: ${id}`);
          return item(r,true);
        }))];
        break;
      }
      case 'SyncFolderItems':
        trace.push([op,folderId,match(xml,/<m:SyncState>([^<]*)<\/m:SyncState>/)]);
        code=syncCode;
        if(code==='NoError'){
          assert.ok(changes,'Неожиданный SyncFolderItems');
          payload=[M('SyncState',[],{},nextState),M('IncludesLastItemInRange',[],{},'true'),
            M('Changes',changes.map(([kind,value])=>T(kind,[kind==='Delete'?key(value):item(value,true)])))];
        }else payload=[];
        break;
      default: assert.fail(`Неожиданный запрос: ${op}`);
    }
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},code),...payload],
      {ResponseClass:code==='NoError'?'Success':'Error'});
    const token=String(trace.length);
    responses.set(token,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return token;
  }
  const parser={parseFromString(token,mime){
    assert.equal(mime,'application/xml');
    assert.ok(responses.has(token));
    return responses.get(token);
  }};
  return {trace,read:options=>Ews.snapshot({call,parser,email,from,to,...options})};
}

function snapshot(rows,{calls=1,syncState}={}){
  return {folder,start:from,end:to,rows,coverage:{from,to,covered:[{from,to}],complete:true,calls},
    ...(syncState===undefined?{}:{syncState})};
}

// grid165 / grid173: полнота страницы не доказывает полноту изменений. Чтобы заметить
// отсутствующий Update, нужно независимое чтение; повторный разбор страницы его не добавит.
test('(а) известное ограничение: пропущенный Update оставляет прежнюю строку, но продвигает курсор',async()=>{
  const s=server({rows:currentRows,changes:[['Update',updatedOther]]});
  const result=await s.read({previousSync:saved(old,other),cursor:true});
  assert.deepEqual(s.trace,[getFolder,sync(savedState)]);
  assert.deepEqual(structuredClone(result),snapshot([old,updatedOther],{syncState:nextState}));
});

test('(б) та же полная дельта с присланным Update обновляет строку и курсор',async()=>{
  const s=server({rows:currentRows,changes:[['Update',updatedOther],['Update',current]]});
  const result=await s.read({previousSync:saved(old,other),cursor:true});
  assert.deepEqual(s.trace,[getFolder,sync(savedState)]);
  assert.deepEqual(structuredClone(result),snapshot(currentRows,{syncState:nextState}));
});

test('(в) Delete известной одиночной встречи применяется без перечитывания окна',async()=>{
  const s=server({rows:[other],changes:[['Delete',old.id]]});
  const result=await s.read({previousSync:saved(old,other),cursor:true});
  assert.deepEqual(s.trace,[getFolder,sync(savedState)]);
  assert.deepEqual(structuredClone(result),snapshot([other],{syncState:nextState}));
});

for(const [label,id,previous] of [
  ['одиночная встреча вне окна, мастера нет','outside',saved(other)],
  ['мастер серии, экземпляр был в окне','series-master',saved(other,occurrence)]
])test(`(в) Delete неизвестного Id (${label}): перечитывание окна без GetItem`,async()=>{
  // В обоих ответах Delete содержит только Id: тип удалённого элемента из дельты не узнать.
  const s=server({rows:[other],changes:[['Delete',id]]});
  const result=await s.read({previousSync:previous,cursor:true});
  assert.deepEqual(s.trace,[getFolder,sync(savedState),find]);
  assert.deepEqual(structuredClone(result),snapshot([other]));
});

for(const [label,options,probeTrace] of [
  ['restricted:true',{previousSync:saved(old,other),restricted:true,initialSync:true},[]],
  ['отказ пробы',{},[sync(undefined)]]
])test(`(г) ${label}: те же строки, что у полного чтения, без курсора`,async()=>{
  const full=server({rows:currentRows});
  const expected=structuredClone(await full.read({previous:[old,other]}));
  assert.deepEqual(full.trace,[getFolder,find,get('event','other')]);
  assert.deepEqual(expected,snapshot(currentRows));

  const s=server({rows:currentRows,syncCode:'ErrorInvalidOperation'});
  const result=await s.read({previous:[old,other],cursor:true,...options});
  assert.deepEqual(s.trace,[...full.trace,...probeTrace]);
  assert.deepEqual(structuredClone(result),{
    ...expected,coverage:{...expected.coverage,calls:expected.coverage.calls+probeTrace.length}
  });
});

test('(д) несогласованная проба получает курсор только при обходе probeCoherent в VM',async()=>{
  const guard='&&probeCoherent(parser,xml,folder,next)';
  assert.equal(core.split(guard).length,2);
  const bypass=core.replace(guard,'');
  const changes=[['Update',old],['Create',updatedOther]];
  async function read(source){
    const s=server({source,rows:currentRows,changes});
    const result=structuredClone(await s.read({cursor:true}));
    assert.deepEqual(s.trace,[getFolder,find,get('event','other'),sync(undefined)]);
    return result;
  }
  const actual=await read(core);
  assert.deepEqual(actual,snapshot(currentRows,{calls:2}));
  const expectPublishedCursor=result=>assert.deepEqual(result,snapshot(currentRows,{calls:2,syncState:nextState}));
  assert.throws(()=>expectPublishedCursor(actual),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.equal(Object.hasOwn(error.actual,'syncState'),false);
    assert.equal(error.expected.syncState,nextState);
    return true;
  });
  expectPublishedCursor(await read(bypass));
});
