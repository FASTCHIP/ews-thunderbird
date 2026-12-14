'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const view=['2030-10-25T00:00:00.000Z','2030-10-26T00:00:00.000Z'];
const [from,to]=view.map(date=>Date.parse(date));
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const folder='calendar-id',id='event',ck='new-key',title='Встреча';
const previousSync=Object.freeze({folder,start:from,end:to,syncState:'saved==',
  rows:Object.freeze([Object.freeze({id,ck:'old-key',title:'Старое название',a:start,b:end})])});
const fullOps=['GetFolder','FindItem','GetItem'];

function server(source){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {soap,m,t}=ctx.Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),text=(name,value)=>T(name,[],{},value);
  const key=T('ItemId',[],{Id:id,ChangeKey:ck});
  const item=T('CalendarItem',[key]);
  const details=T('CalendarItem',[key,text('Start',start),text('End',end),text('Subject',title),
    text('IsAllDayEvent','false'),text('IsCancelled','false')]);
  const payloads={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])],
    FindItem:[M('RootFolder',[T('Items',[item])],{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[details])],
    SyncFolderItems:[M('SyncState',[],{},'next=='),M('IncludesLastItemInRange',[],{},'true'),M('Changes')]
  };
  const ops=[],requests=[],responses=new Map();
  async function call(op,xml){
    ops.push(op);
    requests.push({op,xml});
    assert.ok(Object.hasOwn(payloads,op),'Неожиданный SOAP-вызов: '+op);
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},'NoError'),...payloads[op]],{ResponseClass:'Success'});
    const token=String(ops.length);
    responses.set(token,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return token;
  }
  const parser={parseFromString:token=>responses.get(token)};
  return {ops,requests,snapshot:options=>ctx.Ews.snapshot({call,parser,email:'a@example.invalid',from,to,...options})};
}

function findWindows(s){
  return s.requests.filter(({op})=>op==='FindItem').flatMap(({xml})=>{
    const views=[...xml.matchAll(/<m:CalendarView\b[^>]*\bStartDate="([^"]+)"[^>]*\bEndDate="([^"]+)"[^>]*\/>/g)];
    assert.equal(views.length,1,'В FindItem должен быть ровно один CalendarView');
    return views.map(([,a,b])=>[a,b]);
  });
}

function assertFull(s,result){
  assert.deepEqual(s.ops,fullOps,'Порядок вызовов полного чтения');
  assert.equal(Object.hasOwn(result,'syncState'),false);
  assert.deepEqual(findWindows(s),[view]);
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(structuredClone(result.coverage.covered),[{from,to}]);
  assert.deepEqual(Array.from(result.rows,row=>[row.id,row.ck,row.title,row.a,row.b]),[[id,ck,title,start,end]]);
}

const scenarios=[];
function scenario(name,run){
  scenarios.push({name,run});
  test(name,()=>run(core));
}

const restrictedDelta='restricted:true с сохранённым курсором — только полное чтение окна';
scenario(restrictedDelta,async source=>{
  const s=server(source);
  const result=await s.snapshot({restricted:true,previousSync});
  assertFull(s,result);

  const full=server(source);
  const baseline=await full.snapshot({restricted:false});
  assertFull(full,baseline);
  assert.deepEqual(structuredClone(result.rows),structuredClone(baseline.rows));
  assert.deepEqual(findWindows(s),findWindows(full));
});

scenario('restricted:false с тем же курсором — дельта разрешена',async source=>{
  const s=server(source);
  const result=await s.snapshot({restricted:false,previousSync});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.match(s.requests[1].xml,/<m:SyncState>saved==<\/m:SyncState>/);
  assert.equal(result.syncState,'next==');
});

scenario('restricted:true с initialSync:true — bootstrap не отправляется',async source=>{
  const s=server(source);
  const result=await s.snapshot({restricted:true,initialSync:true});
  assertFull(s,result);
});

scenario('restricted:true с cursor:true — пропущенная проба не расходует бюджет',async source=>{
  // При maxCalls:2 после FindItem остаётся место для пробы, но она запрещена.
  for(const maxCalls of [1,2]){
    const s=server(source);
    const result=await s.snapshot({restricted:true,cursor:true,maxCalls});
    assertFull(s,result);
    assert.equal(result.coverage.calls,1);
  }
});

test('негативный контроль: снятие запрета для дельты ломает только сценарий с сохранённым курсором',async t=>{
  // Отдельная копия в памяти: ограничение записи не позволяет создавать файл в TMPDIR.
  // Снимаем запрет только для дельты, не меняя защиту bootstrap и пробы.
  const guard='restricted!==true&&(matching||initialSync===true)';
  assert.equal(core.split(guard).length,2,'Ожидалось одно условие для мутации');
  const mutant=core.replace(guard,'matching||(restricted!==true&&initialSync===true)');
  const results=await Promise.allSettled(scenarios.map(({run})=>run(mutant)));
  const failures=results.flatMap((result,i)=>result.status==='rejected'?
    [{name:scenarios[i].name,error:result.reason}]:[]);
  assert.deepEqual(failures.map(({name})=>name),[restrictedDelta]);
  const {error}=failures[0];
  assert.equal(error.code,'ERR_ASSERTION');
  assert.match(error.message,/^Порядок вызовов полного чтения/);
  assert.deepEqual(error.actual,['GetFolder','SyncFolderItems']);
  assert.deepEqual(error.expected,fullOps);
  t.diagnostic('На мутанте: 1 ожидаемое падение по журналу вызовов, 3 успешных сценария');
});
