'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const [start,mid,end]=['2030-10-25','2030-10-26','2030-10-27'].map(Date.parse);
const day=mid-start;
const folder='calendar-id',nextState='next==';
const previousSync={folder,start,end,syncState:'saved==',rows:[]};
const whole={from:start,to:end};
const halves=[{from:start,to:mid},{from:mid,to:end}];
const split=[whole,...halves];

function server(source,wide,ctx=createContext()){
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {soap,m,t}=ctx.Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,
      getElementsByTagNameNS:(ns,tag)=>children.flatMap(child=>[
        ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),
        ...child.getElementsByTagNameNS(ns,tag)])});
  const S=node(soap),M=node(m),T=node(t);
  const journal=[],responses=[];
  const calls=op=>journal.filter(entry=>entry.op===op);
  async function call(op,xml){
    const entry={op,xml};
    journal.push(entry);
    let payload,code='NoError';
    if(op==='GetFolder'){
      payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])];
    }else if(op==='FindItem'){
      const views=[...xml.matchAll(/<m:CalendarView\b[^>]*\bStartDate="([^"]+)"[^>]*\bEndDate="([^"]+)"[^>]*\/>/g)];
      assert.equal(views.length,1,'В FindItem должен быть ровно один CalendarView');
      const [,from,to]=views[0];
      entry.range={from:Date.parse(from),to:Date.parse(to)};
      const firstWide=calls('FindItem').length===1&&entry.range.from===start&&entry.range.to===end;
      if(wide==='denied'||firstWide&&wide==='rangeError'){
        code=wide==='denied'?'ErrorAccessDenied':'ErrorCalendarViewRangeTooBig';
        payload=[];
      }else{
        const incomplete=firstWide&&wide==='incomplete';
        payload=[M('RootFolder',[T('Items')],{
          IncludesLastItemInRange:String(!incomplete),TotalItemsInView:incomplete?'2':'0'
        })];
      }
    }else if(op==='SyncFolderItems'){
      payload=[M('SyncState',[],{},nextState),M('IncludesLastItemInRange',[],{},'true'),M('Changes')];
    }else{
      assert.fail('Неожиданный SOAP-вызов: '+op);
    }
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},code),...payload],
      {ResponseClass:code==='NoError'?'Success':'Error'});
    responses.push({documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return String(responses.length-1);
  }
  const parser={parseFromString:token=>responses[Number(token)]};
  return {call,parser,calls,findRanges:()=>calls('FindItem').map(entry=>entry.range),
    snapshot:options=>ctx.Ews.snapshot({call,parser,email:'a@example.invalid',
      from:start,to:end,restricted:true,...options})};
}

const coverageIntervals=coverage=>structuredClone(coverage.covered);
function assertRestrictedCalls(s,coverage){
  assert.equal(s.calls('SyncFolderItems').length,0);
  assert.equal(coverage.calls,s.calls('FindItem').length);
}

const scenarios=[];
function scenario(name,run){
  scenarios.push({name,run});
  test(name,t=>run(core,message=>t.diagnostic(message)));
}

const splitName='restricted:true — ошибка широкого вида и неполная страница не оставляют дыр';
scenario(splitName,async(source,diagnostic)=>{
  const results=[];
  for(const wide of ['rangeError','incomplete']){
    const s=server(source,wide);
    const {coverage}=await s.snapshot({previousSync,cursor:true});
    assert.deepEqual(s.findRanges(),split,wide);
    // Два завершённых подокна видны в запросах, но в coverage смежные половины уже слиты.
    assert.ok(s.findRanges().slice(1).length>1,wide);
    assertRestrictedCalls(s,coverage);
    results.push({wide,coverage});
  }
  for(const {wide,coverage} of results){
    assert.equal(coverage.complete,true,`${wide}: окно покрыто целиком`);
    assert.deepEqual({from:coverage.from,to:coverage.to},whole,wide);
    assert.deepEqual(coverageIntervals(coverage),[whole],wide);
    diagnostic(`${wide}: calls=${coverage.calls}`);
  }
});

scenario('restricted:false — дельта с курсором, проба только если остался бюджет',async(source,diagnostic)=>{
  const delta=server(source,'rangeError');
  const synced=await delta.snapshot({restricted:false,previousSync,cursor:true});
  const syncCalls=delta.calls('SyncFolderItems');
  assert.equal(syncCalls.length,1);
  assert.match(syncCalls[0].xml,/<m:SyncState>saved==<\/m:SyncState>/);
  assert.equal(synced.syncState,nextState);
  assert.deepEqual(delta.findRanges(),[]);
  assert.equal(synced.coverage.calls,syncCalls.length);
  diagnostic(`дельта: calls=${synced.coverage.calls}`);

  for(const maxCalls of [split.length,split.length+1]){
    const s=server(source,'rangeError');
    const result=await s.snapshot({restricted:false,cursor:true,maxCalls});
    assert.deepEqual(s.findRanges(),split);
    const find=s.calls('FindItem'),probe=s.calls('SyncFolderItems');
    const hasBudget=find.length<maxCalls;
    assert.equal(probe.length,Number(hasBudget));
    if(hasBudget)assert.doesNotMatch(probe[0].xml,/<m:SyncState>/);
    assert.equal(result.syncState,hasBudget?nextState:undefined);
    assert.equal(result.coverage.calls,find.length+probe.length);
    assert.deepEqual(coverageIntervals(result.coverage),[whole]);
    diagnostic(`проба: maxCalls=${maxCalls}, calls=${result.coverage.calls}, SyncFolderItems=${probe.length}`);
  }
});

const outside={from:end+day,to:end+2*day};
const prior=[{from:start-day,to:mid},outside];
scenario('restricted:true — корректное прежнее покрытие не сужает новое окно',async source=>{
  const s=server(source);
  const {coverage}=await s.snapshot({previousCoverage:{covered:prior}});
  assert.deepEqual(s.findRanges(),[whole]);
  assertRestrictedCalls(s,coverage);
  assert.equal(coverage.complete,true);
  const covered=coverageIntervals(coverage);
  assert.deepEqual(covered,[{from:start-day,to:end},outside]);
  const intersection=covered.map(({from,to})=>({from:Math.max(from,start),to:Math.min(to,end)}))
    .filter(({from,to})=>from<=to);
  assert.deepEqual(intersection,[whole]);
});

scenario('restricted:true — недопустимое прежнее покрытие игнорируется целиком',async source=>{
  const s=server(source);
  const {coverage}=await s.snapshot({previousCoverage:{covered:[...prior,{from:end,to:start}]}});
  assert.deepEqual(s.findRanges(),[whole]);
  assertRestrictedCalls(s,coverage);
  assert.equal(coverage.complete,true);
  assert.deepEqual(coverageIntervals(coverage),[whole]);
});

scenario('restricted:true — исчерпание бюджета дроблением даёт ViewLimit',async(source,diagnostic)=>{
  const s=server(source,'rangeError');
  const maxCalls=2;
  await assert.rejects(s.snapshot({cursor:true,maxCalls}),{code:'ViewLimit'});
  assert.deepEqual(s.findRanges(),[whole,halves[0]]);
  assert.equal(s.calls('FindItem').length,maxCalls);
  assert.equal(s.calls('SyncFolderItems').length,0);
  diagnostic(`ViewLimit: FindItem=${s.calls('FindItem').length}`);
});

test('мутация: потеря подокон в coverage обнаруживается только сценарием дробления',async t=>{
  // Копия исходника в памяти: ограничения задачи не разрешают запись в TMPDIR.
  const push='covered.push({from:a,to:b});';
  assert.equal(core.split(push).length,2);
  const mutant=core.replace(push,`if(restricted!==true||(a===start&&b===end))${push}`);
  const results=await Promise.allSettled(scenarios.map(({run})=>run(mutant,()=>{})));
  const failures=results.flatMap((result,i)=>result.status==='rejected'?
    [{name:scenarios[i].name,error:result.reason}]:[]);
  assert.deepEqual(failures.map(({name})=>name),[splitName]);
  const {error}=failures[0];
  assert.equal(error.code,'ERR_ASSERTION');
  assert.match(error.message,/^rangeError: окно покрыто целиком/);
  assert.equal(error.actual,false);
  assert.equal(error.expected,true);
  t.diagnostic(`На мутанте: ${failures.length} ожидаемое падение, ${results.length-failures.length} успешных сценария`);
});

const apiSource=readFileSync('xpi/api.js','utf8');
const optionsSource=readFileSync('xpi/options.js','utf8');
const uiWindow={from:start,to:start+396*day};
function uiRefreshFixture(source,version,wide){
  const now=start+30*day;
  const network=[],attempts=[],writes=[];
  const host={ExtensionCommon:{ExtensionAPI:class{}},cal:{dtz:{defaultTimezone:{tzid:'UTC'}}},
    setTimeout,clearTimeout};
  const ctx=createContext({Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>host},Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},
      appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{write:async(_path,bytes)=>writes.push(JSON.parse(new TextDecoder().decode(bytes)))},
  });
  const soap=server(core,wide,ctx);
  const w={AbortController,TextEncoder,TextDecoder,DOMParser:class{
    parseFromString(token){return soap.parser.parseFromString(token);}
  },async fetch(_url,{headers,body}){
    const op=headers.SOAPAction.slice(ctx.Ews.m.length+2,-1);
    network.push(op);
    return new Response(await soap.call(op,body));
  }};
  runInContext(source,ctx,{filename:'xpi/api.js'});
  const b={key:'fixture',hash:'a'.repeat(64),folder,email:'a@example.invalid',url:'https://ews.example.invalid/',
    ready:true,auth:'system',rows:[],last:0,backoff:0,coverage:null,
    sync:{folder,start,end:uiWindow.to,syncState:'saved=='},
    c:{mItems:{},getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(Object.create(ctx.ewsReader.prototype),{
    E:ctx.Ews,bindings:new Map([[b.key,b]]),cacheDir:'fixture',cacheQueues:new Map(),async ensure(){},
    call(...args){attempts.push(args[2]);return ctx.ewsReader.prototype.call.apply(this,args);},
  });
  const ui=createContext({document:{getElementById:()=>null},setInterval:()=>{},browser:{ewsReader:{
    inspect:async()=>({}),refresh:(...args)=>api.refresh(...args),
  }}});
  const refresh=runInContext(optionsSource+'\n;refresh',ui,{filename:'xpi/options.js'});
  return {b,network,attempts,writes,syncCalls:()=>soap.calls('SyncFolderItems'),refresh:()=>refresh(b.key)};
}

async function assertTb163UiRefresh(source){
  const restricted=uiRefreshFixture(source,'163.0','denied');
  const outcome=await restricted.refresh();
  assert.equal(restricted.network.filter(op=>op==='SyncFolderItems').length,0,'SyncFolderItems на транспорте');
  assert.deepEqual(restricted.network,['GetFolder','FindItem']);
  assert.deepEqual(restricted.attempts,restricted.network,'Запроса нет даже до транспортного барьера');
  assert.deepEqual(structuredClone(outcome),{outcome:'error',reason:'ErrorAccessDenied',at:start+30*day});
  assert.equal(restricted.b.coverage,null,'Отказ в чтении не создаёт покрытие');
  assert.equal(restricted.b.publication,undefined);
  assert.deepEqual(restricted.writes.map(({coverage,needsFullSync})=>({coverage,needsFullSync})),
    [{coverage:null,needsFullSync:true}]);

  // Нулевое покрытие — результат отказа, не запрет на покрытие через FindItem.
  const readable=uiRefreshFixture(source,'163.0');
  assert.equal((await readable.refresh()).outcome,'published');
  assert.deepEqual(readable.network,['GetFolder','FindItem']);
  assert.deepEqual(readable.attempts,readable.network);
  assert.deepEqual(coverageIntervals(readable.b.coverage),[uiWindow]);
  assert.equal(readable.b.coverage.complete,true);

  const stable=uiRefreshFixture(source,'158.0','denied');
  assert.equal((await stable.refresh()).outcome,'published');
  assert.deepEqual(stable.network,['GetFolder','SyncFolderItems']);
  assert.match(stable.syncCalls()[0].xml,/<m:SyncState>saved==<\/m:SyncState>/);
  assert.equal(stable.b.coverage.complete,true);
}

test('TB163: обновление из UI при отказе чтения не создаёт покрытие и не посылает SyncFolderItems',()=>assertTb163UiRefresh(apiSource));

test('негативный контроль TB163: сдвиг порога пропускает SyncFolderItems в транспорт',async()=>{
  const gate="Services.vc.compare(Services.appinfo.version,'163.0')>=0";
  assert.equal(apiSource.split(gate).length,2);
  const mutant=apiSource.replace(gate,gate.replace('>=','>'));
  await assert.rejects(assertTb163UiRefresh(mutant),{
    code:'ERR_ASSERTION',message:/^SyncFolderItems на транспорте/,actual:1,expected:0,
  });
});

test('негативный контроль TB163: ошибка чтения не должна выдавать окно за прочитанное',async()=>{
  const failure='b.status=statusText(err);if(err?.code';
  assert.equal(apiSource.split(failure).length,2);
  const mutant=apiSource.replace(failure,
    `if(writeRestricted()){const {start,end}=syncBounds(Date.now());b.coverage={complete:true,covered:[{from:start,to:end}]};}${failure}`);
  await assert.rejects(assertTb163UiRefresh(mutant),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.match(error.message,/^Отказ в чтении не создаёт покрытие/);
    assert.deepEqual(structuredClone(error.actual),{complete:true,covered:[uiWindow]});
    assert.equal(error.expected,null);
    return true;
  });
});
