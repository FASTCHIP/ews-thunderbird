'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const view=['2030-10-25T00:00:00.000Z','2030-10-26T00:00:00.000Z'];
const [from,to]=view.map(date=>Date.parse(date));
const a='2030-10-25T09:00:00.000Z',b='2030-10-25T09:30:00.000Z';
const folder='calendar-id',id='event',ck='new-key',title='Встреча';
const saved=Object.freeze({folder,start:from,end:to,syncState:'saved==',
  rows:Object.freeze([Object.freeze({id,ck:'old-key',title:'Старое название',a,b})])});
const fullOps=['GetFolder','FindItem','GetItem'];
const restrictedOptions={restricted:true,cursor:true,maxCalls:2};

function server(source){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {soap,m,t}=ctx.Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),text=(name,value)=>T(name,[],{},value);
  const key=T('ItemId',[],{Id:id,ChangeKey:ck});
  const details=T('CalendarItem',[key,T('ParentFolderId',[],{Id:folder}),text('Start',a),text('End',b),
    text('Subject',title),text('CalendarItemType','Single'),text('IsAllDayEvent','false'),text('IsCancelled','false')]);
  const payloads={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])],
    FindItem:[M('RootFolder',[T('Items',[T('CalendarItem',[key])])],{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[details])]
  };
  const ops=[],requests=[],responses=new Map();
  async function call(op,xml){
    ops.push(op);
    requests.push(xml);
    // Даже ошибочно отправленная проба получает корректную согласованную страницу.
    const payload=op==='SyncFolderItems'?
      [M('SyncState',[],{},'next=='),M('IncludesLastItemInRange',[],{},'true'),
        M('Changes',[T(xml.includes('<m:SyncState>')?'Update':'Create',[details])])]:payloads[op];
    assert.ok(payload,'Неожиданный SOAP-вызов: '+op);
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},'NoError'),...payload],{ResponseClass:'Success'});
    const token=String(ops.length);
    responses.set(token,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return token;
  }
  const parser={parseFromString:token=>responses.get(token)};
  return {ops,requests,snapshot:options=>ctx.Ews.snapshot({call,parser,email:'a@example.invalid',from,to,...options})};
}

function assertRows(result){
  assert.equal(result.folder,folder);
  assert.deepEqual(Array.from(result.rows,row=>[row.id,row.ck,row.title,row.a,row.b]),[[id,ck,title,a,b]]);
}

function assertFull(s,result,ops=fullOps){
  assert.deepEqual(s.ops,ops,'Журнал полного чтения без SyncFolderItems');
  assert.equal('syncState' in result,false);
  const views=[...s.requests[s.ops.indexOf('FindItem')].matchAll(/<m:CalendarView\b[^>]*\bStartDate="([^"]+)"[^>]*\bEndDate="([^"]+)"[^>]*\/>/g)];
  assert.deepEqual(views.map(match=>match.slice(1)),[view]);
  assert.ok(s.requests[1].includes(`<t:FolderId Id="${folder}"/>`));
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.calls,1);
  assert.deepEqual(structuredClone(result.coverage.covered),[{from,to}]);
  assertRows(result);
}

const restrictedScenarios=[
  ['курсор чужой папки', {previousSync:{...saved,folder:'other-calendar-id'}}],
  ['курсор устаревшего окна', {previousSync:{...saved,start:from-1,end:to-1}}],
  ['initialSync:true с сохранённым курсором', {initialSync:true,previousSync:saved}],
  ['initialSync:true без курсора', {initialSync:true}],
  ['совпадающий сохранённый курсор', {previousSync:saved}]
].map(([name,options])=>[`restricted:true — ${name}: только полное чтение`,async source=>{
  const s=server(source);
  assertFull(s,await s.snapshot({...restrictedOptions,...options}));
}]);

restrictedScenarios.push(['restricted:true — после перезапуска снимок не содержит курсора',async source=>{
  const first=server(source);
  const result=await first.snapshot({...restrictedOptions,previousSync:saved});
  assertFull(first,result);

  const previousSync=JSON.parse(JSON.stringify(result));
  assert.equal('syncState' in previousSync,false);
  const restarted=server(source);
  const next=await restarted.snapshot({...restrictedOptions,previousSync});
  // FindItem проверяет всё окно; при том же ChangeKey подробности берутся из кэша.
  assertFull(restarted,next,['GetFolder','FindItem']);
}]);

const deltaControl=['restricted:false — тот же совпадающий курсор отправляется и обновляется',async source=>{
  const s=server(source);
  const result=await s.snapshot({...restrictedOptions,restricted:false,previousSync:saved});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.match(s.requests[1],/<m:SyncState>saved==<\/m:SyncState>/);
  assert.equal(result.syncState,'next==');
  assertRows(result);
}];

for(const [name,run] of [...restrictedScenarios,deltaControl])test(name,()=>run(core));

test('негативный контроль: инверсия запрета пробы ломает только restricted-сценарии',async t=>{
  // Отдельная копия в памяти: ограничения записи запрещают дополнительный файл в TMPDIR.
  const guard='cursor===true&&restricted!==true&&calls<maxCalls';
  assert.equal(core.split(guard).length,2,'Ожидалось одно условие пробы для мутации');
  const mutant=core.replace(guard,guard.replace('restricted!==true','restricted===true'));
  const results=await Promise.allSettled([...restrictedScenarios,deltaControl].map(([,run])=>run(mutant)));
  assert.deepEqual(results.map(({status})=>status),[...restrictedScenarios.map(()=>'rejected'),'fulfilled']);
  for(const {reason} of results.slice(0,-1)){
    assert.equal(reason.code,'ERR_ASSERTION');
    assert.match(reason.message,/^Журнал полного чтения без SyncFolderItems/);
    assert.deepEqual(reason.actual,[...fullOps,'SyncFolderItems']);
    assert.deepEqual(reason.expected,fullOps);
  }
  t.diagnostic(`На мутанте: ${restrictedScenarios.length} ожидаемых падений по журналу вызовов, положительный контроль прошёл`);
});
