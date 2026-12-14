'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const folderId='actual-calendar-id';
const fullWindow=['2030-10-25T00:00:00.000Z','2030-10-26T00:00:00.000Z'];
const leftWindow=[fullWindow[0],'2030-10-25T12:00:00.000Z'];
const rightWindow=[leftWindow[1],fullWindow[1]];
const splitWindows=[fullWindow,leftWindow,rightWindow];
const event={id:'event',ck:'ck',a:start,b:end};
const crossing={id:'crossing',ck:'mid',a:'2030-10-25T11:59:59.999Z',b:'2030-10-25T12:00:00.001Z'};
const title='Встреча';

function server({source=core,split=false,probeError=false,coherentProbe=false,nextState='next==',
  findRows=split?[event,crossing]:[event],changes=coherentProbe?findRows:[],syncLast='true'}={}){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {soap,m,t}=ctx.Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),text=(name,value)=>T(name,[],{},value);
  const key=({id,ck})=>T('ItemId',[],{Id:id,ChangeKey:ck});
  const details=(row,sync)=>T('CalendarItem',[key(row),text('Start',row.a),text('End',row.b),
    ...(sync?[text('CalendarItemType','Single')]:[]),text('Subject',title),
    text('IsAllDayEvent','false'),text('IsCancelled','false')]);
  const page=(last,rows)=>[M('RootFolder',[T('Items',rows.map(row=>T('CalendarItem',[key(row)])))],{IncludesLastItemInRange:last})];
  const pages=split?[page('false',[]),page('true',findRows),page('true',[crossing])]:[page('true',findRows)];
  const responses=new Map();
  const ops=[],requests=[];
  async function call(op,xml){
    ops.push(op);
    requests.push({op,xml});
    let payload;
    switch(op){
      case 'GetFolder': payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folderId})])])]; break;
      case 'FindItem':
        payload=pages.shift();
        assert.ok(payload,'Лишний FindItem');
        break;
      case 'GetItem': payload=[M('Items',findRows.map(row=>details(row,false)))]; break;
      case 'SyncFolderItems':
        if(probeError)throw new ctx.Ews.Fault('Network');
        payload=[M('SyncState',[],{},nextState),M('IncludesLastItemInRange',[],{},syncLast),
          M('Changes',changes.map(row=>T('Create',[details(row,true)])))];
        break;
      default: assert.fail('Неожиданный SOAP-вызов: '+op);
    }
    const message=M(op+'ResponseMessage',[M('ResponseCode',[],{},'NoError'),...payload],{ResponseClass:'Success'});
    const key=String(ops.length);
    responses.set(key,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[message])])])])});
    return key;
  }
  const parser={parseFromString:key=>responses.get(key)};
  return {ops,requests,snapshot:(maxCalls,previousSync,range={from,to})=>
    ctx.Ews.snapshot({call,parser,email:'a@example.invalid',...range,maxCalls,cursor:true,previousSync})};
}

function requestBody(xml){
  assert.equal(typeof xml,'string');
  const match=xml.match(/<s:Body>([^]*?)<\/s:Body><\/s:Envelope>$/);
  assert.ok(match,'Нет SOAP Body');
  return match[1];
}

function assertFindWindows(s,windows){
  const actual=s.requests.filter(({op})=>op==='FindItem').map(({xml})=>{
    const body=requestBody(xml);
    const views=[...body.matchAll(/<m:CalendarView\b[^>]*>/g)];
    assert.match(body,/^<m:FindItem\b[^>]*>[^]*<\/m:FindItem>$/);
    assert.equal(views.length,1,'В FindItem должен быть ровно один CalendarView');
    const view=views[0][0].match(/^<m:CalendarView MaxEntriesReturned="([^"]+)" StartDate="([^"]+)" EndDate="([^"]+)"\/>$/);
    assert.ok(view,'Неверный формат CalendarView: '+views[0][0]);
    return [view[2],view[3],view[1]];
  });
  assert.deepEqual(actual,windows.map(([a,b])=>[a,b,'200']),'Окна FindItem в SOAP');
}

function assertSyncRequest(s,previousState){
  const requests=s.requests.filter(({op})=>op==='SyncFolderItems');
  assert.equal(requests.length,1);
  const body=requestBody(requests[0].xml);
  const match=body.match(/^<m:SyncFolderItems><m:ItemShape><t:BaseShape>IdOnly<\/t:BaseShape><t:BodyType>Text<\/t:BodyType><t:AdditionalProperties>(?:<t:FieldURI FieldURI="[^"<>]+"\/>)+<\/t:AdditionalProperties><\/m:ItemShape>([^]*)<\/m:SyncFolderItems>$/);
  assert.ok(match,'Неверный формат SyncFolderItems');
  const state=previousState===undefined?'':`<m:SyncState>${previousState}</m:SyncState>`;
  assert.equal(match[1],`<m:SyncFolderId><t:FolderId Id="${folderId}"/></m:SyncFolderId>${state}<m:MaxChangesReturned>100</m:MaxChangesReturned>`);
}

function assertBudget(result,s){
  assert.equal(result.coverage.calls,s.requests.filter(({op})=>op==='FindItem'||op==='SyncFolderItems').length);
}

const scenarios=[];
function scenario(name,run){
  scenarios.push({name,run});
  test(name,()=>run(core));
}

function assertFull(result,calls,syncState,rows=[event]){
  assert.deepEqual(Array.from(result.rows,row=>[row.id,row.ck,row.title,row.a,row.b]),
    rows.map(row=>[row.id,row.ck,title,row.a,row.b]),'Строки снимка');
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.calls,calls);
  assert.equal(result.syncState,syncState,'Состояние курсора');
  assert.equal(Object.hasOwn(result,'syncState'),syncState!==undefined);
}

function assertGetIds(s,ids){
  const requests=s.requests.filter(({op})=>op==='GetItem');
  assert.equal(requests.length,1);
  const match=requestBody(requests[0].xml).match(/<m:ItemIds>([^]*?)<\/m:ItemIds>/);
  assert.ok(match,'Нет списка ItemIds');
  assert.equal(match[1],ids.map(id=>`<t:ItemId Id="${id}"/>`).join(''),'Id в GetItem');
}

function assertCoverage(result,[a,b]){
  const range=[Date.parse(a),Date.parse(b)];
  assert.deepEqual([result.start,result.end],range);
  assert.deepEqual([result.coverage.from,result.coverage.to],range);
  assert.deepEqual(Array.from(result.coverage.covered,({from,to})=>[from,to]),[range]);
}

function assertSplit(result,s,calls,syncState){
  // Первое окно неполное; только два дочерних окна образуют разбиение без зазора и нахлёста.
  assertFindWindows(s,splitWindows);
  assertCoverage(result,fullWindow);
  assertGetIds(s,['event','crossing']);
  assertFull(result,calls,syncState,[event,crossing]);
  assertBudget(result,s);
}

async function assertSingleWindowAtLimit(s){
  const result=await s.snapshot(1);
  assert.deepEqual(s.ops,['GetFolder','FindItem','GetItem']);
  assertFull(result,1,undefined);
  assertFindWindows(s,[fullWindow]);
  assertBudget(result,s);
}

// Мутации: вызов GetItem расходует maxCalls или условие пробы меняется с < на <=.
scenario('maxCalls:1 — FindItem занимает бюджет, GetItem достаёт строку без пробы',async source=>{
  await assertSingleWindowAtLimit(server({source}));
});

// Мутация: calls < maxCalls → calls <= maxCalls отправляет лишний запрос после трёх окон.
async function assertSplitAtLimit(source){
  const s=server({source,split:true});
  const result=await s.snapshot(3);
  assert.deepEqual(s.ops,['GetFolder','FindItem','FindItem','FindItem','GetItem']);
  assertSplit(result,s,3,undefined);
}
scenario('дробление ровно до лимита — строки сохраняются, проба не отправляется',assertSplitAtLimit);

// Мутация: calls < maxCalls → calls + 1 < maxCalls пропускает разрешённую пробу.
scenario('последняя свободная единица бюджета уходит на пробу после полного чтения',async source=>{
  const s=server({source,split:true,coherentProbe:true});
  const result=await s.snapshot(4);
  assert.deepEqual(s.ops,['GetFolder','FindItem','FindItem','FindItem','GetItem','SyncFolderItems']);
  assertSplit(result,s,4,'next==');
  assertSyncRequest(s);
});

// Мутация: проброс исключения из catch пробы вместо возврата уже прочитанных строк.
scenario('сбой пробы, исчерпавшей бюджет, не отбрасывает строки',async source=>{
  const s=server({source,probeError:true});
  const result=await s.snapshot(2);
  assert.deepEqual(s.ops,['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assertFull(result,2,undefined);
  assertFindWindows(s,[fullWindow]);
  assertSyncRequest(s);
  assertBudget(result,s);
});

// Мутация: убрать защиту ++calls > maxCalls — третье окно уйдёт за лимит.
scenario('ViewLimit — бюджета не хватило на последнее окно FindItem',async source=>{
  const s=server({source,split:true});
  await assert.rejects(s.snapshot(2),{code:'ViewLimit'});
  assert.deepEqual(s.ops,['GetFolder','FindItem','FindItem']);
  assertFindWindows(s,[fullWindow,leftWindow]);
});

// Мутация: maxCalls < 1 → maxCalls < 0 допускает запрос GetFolder и даёт ViewLimit вместо InvalidRange.
scenario('явный maxCalls:0 — InvalidRange без SOAP, не нулевой остаток после чтения',async source=>{
  const s=server({source});
  await assert.rejects(s.snapshot(0),{code:'InvalidRange'});
  assert.deepEqual(s.ops,[]);
});

scenario('негативный контроль: <= вместо < ломает сценарий на точной границе',async base=>{
  // Временная копия core.js живёт только в отдельном vm, без записи на диск.
  const probeLimit=/\bcalls\s*<\s*maxCalls(?=\s*\)\s*\{\s*try\s*\{\s*const\s+body\s*=\s*MeetingWire\.syncRequest\(folder\);)/g;
  const matches=[...base.matchAll(probeLimit)];
  assert.equal(matches.length,1,'В xpi/core.js условие calls < maxCalls перед пробой SyncFolderItems должно встречаться ровно один раз');
  const source=base.replace(probeLimit,limit=>limit.replace('<','<='));
  assert.notEqual(source,base);
  await assert.rejects(assertSingleWindowAtLimit(server({source,coherentProbe:true})),{
    code:'ERR_ASSERTION',
    stack:/\bat assertSingleWindowAtLimit\b/,
    actual:['GetFolder','FindItem','GetItem','SyncFolderItems'],
    expected:['GetFolder','FindItem','GetItem'],
  });
});

scenario('дельта отправляет прежний SyncState, полученный в пробе',async source=>{
  const probe=server({source,coherentProbe:true});
  const previousSync=await probe.snapshot(2);
  assert.deepEqual(probe.ops,['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assertFull(previousSync,2,'next==');
  assertFindWindows(probe,[fullWindow]);
  assertSyncRequest(probe);
  assertBudget(previousSync,probe);

  const delta=server({source,nextState:'new=='});
  const result=await delta.snapshot(1,previousSync);
  assert.deepEqual(delta.ops,['GetFolder','SyncFolderItems']);
  assertSyncRequest(delta,'next==');
  assertFull(result,1,'new==');
  assertBudget(result,delta);
});

async function assertUtcRollover(source){
  const midnight=Date.parse('2030-10-25T00:00:00.000Z');
  const oldWindow=['2030-09-24T00:00:00.000Z','2031-10-25T00:00:00.000Z'];
  const newWindow=['2030-09-25T00:00:00.000Z','2031-10-26T00:00:00.000Z'];
  const oldRow={id:'old',ck:'old',a:'2030-09-24T12:00:00.000Z',b:'2030-09-24T13:00:00.000Z'};
  // В локальном поясе день не меняется; явные from/to не передаются.
  const localZone='Pacific/Honolulu';
  const first=server({source,findRows:[oldRow],coherentProbe:true});
  const previousSync=await first.snapshot(2,undefined,{now:midnight-1,localZone});
  assert.deepEqual(first.ops,['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assertFindWindows(first,[oldWindow]);
  assertSyncRequest(first);
  assertCoverage(previousSync,oldWindow);
  assertFull(previousSync,2,'next==',[oldRow]);
  assertBudget(previousSync,first);

  const second=server({source});
  const result=await second.snapshot(1,previousSync,{now:midnight,localZone});
  assert.deepEqual(second.ops,['GetFolder','FindItem','GetItem']);
  assertFindWindows(second,[newWindow]);
  assertGetIds(second,['event']);
  assertCoverage(result,newWindow);
  assertFull(result,1,undefined);
  assertBudget(result,second);
}
scenario('полночь UTC: курсор прошлого окна не используется, новое окно читается полностью',assertUtcRollover);

const at=(id,a,b)=>({id,ck:'ck',a:new Date(a).toISOString(),b:new Date(b).toISOString()});
const beforeStart=at('touch-start',from-1000,from);
const withinStart=at('inside-start',from-1000,from+1);
const withinEnd=at('inside-end',to-1,to+1000);
const afterEnd=at('touch-end',to,to+1000);
const insideRows=[withinStart,withinEnd];
const edgeChanges=[beforeStart,...insideRows,afterEnd];

async function assertDeltaEdges(source){
  const seed=server({source,coherentProbe:true});
  const previousSync=await seed.snapshot(2);
  assertFull(previousSync,2,'next==');
  const delta=server({source,changes:edgeChanges,nextState:'new=='});
  const result=await delta.snapshot(1,previousSync);
  assert.deepEqual(delta.ops,['GetFolder','SyncFolderItems']);
  assertSyncRequest(delta,'next==');
  assertFull(result,1,'new==',[event,...insideRows]);
  assertBudget(result,delta);
}

async function assertProbeEdges(source){
  const s=server({source,findRows:insideRows,changes:edgeChanges});
  const result=await s.snapshot(2);
  assert.deepEqual(s.ops,['GetFolder','FindItem','GetItem','SyncFolderItems']);
  assertSyncRequest(s);
  assertFull(result,2,'next==',insideRows);
  assertBudget(result,s);
}

test('дельта исключает касания start/end, но включает пересечения на 1 мс',()=>assertDeltaEdges(core));
test('проба сохраняет курсор при касаниях start/end и совпадении пересечений на 1 мс',()=>assertProbeEdges(core));

function replaceOnce(source,before,after){
  assert.equal(source.split(before).length,2,'Фрагмент мутации должен встретиться ровно один раз: '+before);
  return source.replace(before,()=>after);
}

test('негативный контроль: без дедупликации повторяется Id в GetItem',async()=>{
  // Массив пар сохраняет интерфейс обхода Map, но пропускает повторы Id.
  let source=replaceOnce(core,'const ids=new Map(),covered=[]','const ids=[],covered=[]');
  source=replaceOnce(source,'ids.set(row.id,row);if(ids.size>MAX)','ids.push([row.id,row]);if(ids.length>MAX)');
  await assert.rejects(assertSplitAtLimit(source),{
    code:'ERR_ASSERTION',message:/^Id в GetItem/,
    expected:'<t:ItemId Id="event"/><t:ItemId Id="crossing"/>',
    actual:'<t:ItemId Id="event"/><t:ItemId Id="crossing"/><t:ItemId Id="crossing"/>',
  });
});

for(const [edge,touch,deltaBefore,deltaAfter,probeBefore,probeAfter] of [
  ['start',beforeStart,"instant(txt(node,'End'))>start","instant(txt(node,'End'))>=start",'&&b>start','&&b>=start'],
  ['end',afterEnd,"instant(txt(node,'Start'))<end","instant(txt(node,'Start'))<=end",'const inside=a<end','const inside=a<=end'],
]){
  test(`негативный контроль: нестрогое пересечение на ${edge} добавляет касание в дельту`,async()=>{
    const source=replaceOnce(core,deltaBefore,deltaAfter);
    await assert.rejects(assertDeltaEdges(source),error=>{
      assert.equal(error.code,'ERR_ASSERTION');
      assert.match(error.message,/^Строки снимка/);
      assert.deepEqual(error.actual.map(([id])=>id),
        [event,...edgeChanges.filter(row=>row===touch||insideRows.includes(row))].map(row=>row.id));
      return true;
    });
  });
  test(`негативный контроль: нестрогое пересечение на ${edge} лишает пробу курсора`,async()=>{
    const source=replaceOnce(core,probeBefore,probeAfter);
    await assert.rejects(assertProbeEdges(source),{
      code:'ERR_ASSERTION',message:/^Состояние курсора/,actual:undefined,expected:'next==',
    });
  });
}

test('негативный контроль: StartDate правого окна сдвинута на 1 мс назад',async t=>{
  // Временная копия меняет только XML в отдельном vm, без изменения алгоритма и файлов.
  const source=core.replace('new Date(start).toISOString()',
    `new Date(start-(start===Date.parse('${rightWindow[0]}')?1:0)).toISOString()`);
  assert.notEqual(source,core);
  const results=await Promise.allSettled(scenarios.map(({run})=>run(source)));
  const failed=results.flatMap((result,i)=>result.status==='rejected'?[scenarios[i].name]:[]);
  assert.deepEqual(failed,[
    'дробление ровно до лимита — строки сохраняются, проба не отправляется',
    'последняя свободная единица бюджета уходит на пробу после полного чтения',
  ]);
  for(const {status,reason} of results){
    if(status==='fulfilled')continue;
    assert.equal(reason.code,'ERR_ASSERTION');
    assert.match(reason.message,/^Окна FindItem в SOAP/);
    assert.deepEqual(reason.expected,splitWindows.map(([a,b])=>[a,b,'200']));
    assert.deepEqual(reason.actual,[...reason.expected.slice(0,2),['2030-10-25T11:59:59.999Z',fullWindow[1],'200']]);
  }
  t.diagnostic(`Со сдвигом границы: ${failed.length} падения, ${results.length-failed.length} успешных сценариев`);
});

const coverageDates=({coverage:{from,to,covered,complete}})=>({from,to,covered:structuredClone(covered),complete});
function counts(s){
  const sync=s.requests.filter(({op})=>op==='SyncFolderItems');
  const delta=sync.filter(({xml})=>requestBody(xml).includes('<m:SyncState>')).length;
  return {full:s.ops.filter(op=>op==='FindItem').length,probe:sync.length-delta,delta};
}

async function assertOperationBudgets(source){
  const full=server({source,coherentProbe:true});
  const atLimit=await full.snapshot(1);
  const probe=server({source,coherentProbe:true});
  const seeded=await probe.snapshot(2);
  const delta=server({source,nextState:'new=='});
  const advanced=await delta.snapshot(1,seeded);
  const fallback=server({source,syncLast:'false',changes:[withinStart]});
  const recovered=await fallback.snapshot(1,seeded);

  assert.deepEqual([counts(full),counts(probe),counts(delta),counts(fallback)],[
    {full:1,probe:0,delta:0},{full:1,probe:1,delta:0},
    {full:0,probe:0,delta:1},{full:1,probe:0,delta:1},
  ],'Операции транспорта посчитаны раздельно');
  assertSyncRequest(probe);
  assertSyncRequest(delta,'next==');
  assertSyncRequest(fallback,'next==');
  const exact={from,to,covered:[{from,to}],complete:true};
  for(const snapshot of [atLimit,seeded,advanced,recovered]){
    assert.deepEqual(coverageDates(snapshot),exact,'Покрытие дат не зависит от числа запросов');
  }
  assertFull(atLimit,1,undefined);
  assertFull(seeded,2,'next==');
  assertFull(advanced,1,'new==');
  assertFull(recovered,1,undefined);
}

test('лимит: проба, полный проход и дельта различаются, интервалы покрытия одинаковы',()=>assertOperationBudgets(core));

async function assertSharedBoundary(source){
  const boundary=at('at-midnight',to,to+1000);
  const ranges=[{from,to},{from:to,to:to+(to-from)}];
  const ids=[];
  for(const range of ranges){
    const seed=server({source,findRows:[],coherentProbe:true});
    const previousSync=await seed.snapshot(2,undefined,range);
    assertFull(previousSync,2,'next==',[]);
    const delta=server({source,changes:[boundary]});
    const result=await delta.snapshot(1,previousSync,range);
    assert.deepEqual(delta.ops,['GetFolder','SyncFolderItems']);
    assertSyncRequest(delta,'next==');
    assertCoverage(result,[new Date(range.from).toISOString(),new Date(range.to).toISOString()]);
    ids.push(Array.from(result.rows,row=>row.id));
  }
  assert.deepEqual(ids,[[],[boundary.id]],'Событие в полночь принадлежит только правому окну');
}

test('смежные окна UTC: один и тот же Create в дельтах виден только справа',()=>assertSharedBoundary(core));

test('негативный контроль: неполная дельта не должна тратить бюджет полного прохода',async()=>{
  const mutant=replaceOnce(core,'if(synced&&!ambiguousDelete)',
    'if(body!==undefined&&!synced)calls++;\n      if(synced&&!ambiguousDelete)');
  await assert.rejects(assertOperationBudgets(mutant),{code:'ViewLimit',stack:/\bat (?:async )?assertOperationBudgets\b/});
});

test('негативный контроль: израсходованный пробой бюджет не должен сокращать покрытие',async()=>{
  const mutant=replaceOnce(core,'const full=result(Array.from(next.values()));',
    'if(syncState!==undefined&&calls===maxCalls)covered.length=0;\n    const full=result(Array.from(next.values()));');
  await assert.rejects(assertOperationBudgets(mutant),{
    code:'ERR_ASSERTION',message:/^Покрытие дат не зависит от числа запросов/,
    actual:{from,to,covered:[],complete:false},expected:{from,to,covered:[{from,to}],complete:true},
  });
});

test('негативный контроль: игнорирование границ курсора ломает смену даты UTC',async()=>{
  const mutant=replaceOnce(core,'&&previousSync.start===start&&previousSync.end===end','');
  await assert.rejects(assertUtcRollover(mutant),{
    code:'ERR_ASSERTION',stack:/\bat assertUtcRollover\b/,
    actual:['GetFolder','SyncFolderItems'],expected:['GetFolder','FindItem','GetItem'],
  });
});

test('негативный контроль: включение правой границы дублирует Create в обеих дельтах',async()=>{
  const mutant=replaceOnce(core,"instant(txt(node,'Start'))<end","instant(txt(node,'Start'))<=end");
  await assert.rejects(assertSharedBoundary(mutant),{
    code:'ERR_ASSERTION',message:/^Событие в полночь/,actual:[['at-midnight'],['at-midnight']],expected:[[],['at-midnight']],
  });
});
