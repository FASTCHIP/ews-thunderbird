'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const folder='calendar-id',email='owner@example.invalid',cursor='saved==';
const view=['2030-10-25T00:00:00.000Z','2030-10-26T00:00:00.000Z'];
const nextView=['2030-10-26T00:00:00.000Z','2030-10-27T00:00:00.000Z'];
const [from,to]=view.map(Date.parse);
const prior={from:Date.parse('2030-10-24T00:00:00.000Z'),to:from};

function row(id,ck,title,day=25){
  return {id,ck,a:`2030-10-${day}T09:00:00.000Z`,b:`2030-10-${day}T10:00:00.000Z`,
    dateOnly:false,title,location:'',description:'',privacy:'',busy:'',cancelled:false,
    organizer:null,guests:[],itemType:'Single',startTz:''};
}
const old=row('event','v1','Старое название');
const current=row('event','v2','Новое название');
const kept=row('kept','v1','Без изменений');
const removed=row('removed','v1','Удалено');
const added=row('added','v1','Добавлено');
const outside=row('next-day','v1','В другом окне',26);
const saved={folder,start:from,end:to,syncState:cursor,rows:[old,kept,removed]};

const getFolder=['GetFolder','calendar',email];
const find=(window=view)=>['FindItem',folder,...window];
const get=(...ids)=>['GetItem',ids];
const sync=state=>['SyncFolderItems',folder,state];

function server(source,rows,{syncCode,fault}={}){
  const ctx=createContext();
  runInContext(source,ctx,{filename:'xpi/core.js'});
  runInContext(wire,ctx,{filename:'xpi/meeting-wire.js'});
  const {Ews}=ctx;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({
    namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,
    getElementsByTagNameNS:(ns,tag)=>children.flatMap(child=>[
      ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),...child.getElementsByTagNameNS(ns,tag)])
  });
  const S=node(Ews.soap),M=node(Ews.m),T=node(Ews.t);
  const text=(tag,value)=>T(tag,[],{},value);
  const key=({id,ck})=>T('ItemId',[],{Id:id,ChangeKey:ck});
  const details=r=>T('CalendarItem',[key(r),text('Start',r.a),text('End',r.b),text('Subject',r.title),
    text('IsAllDayEvent','false'),text('IsCancelled','false'),text('CalendarItemType','Single')]);
  const trace=[],responses=new Map();
  const error=fault&&new Ews.Fault(...fault);
  async function call(op,xml){
    const folderId=/<t:FolderId Id="([^"]+)"\/>/.exec(xml)?.[1];
    let payload,code='NoError';
    switch(op){
      case 'GetFolder':
        trace.push([op,/<t:DistinguishedFolderId Id="([^"]+)"/.exec(xml)?.[1],
          /<t:EmailAddress>([^<]+)<\/t:EmailAddress>/.exec(xml)?.[1]]);
        payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])];
        break;
      case 'FindItem': {
        const [,start,end]=/<m:CalendarView MaxEntriesReturned="200" StartDate="([^"]+)" EndDate="([^"]+)"\/>/.exec(xml);
        trace.push([op,folderId,start,end]);
        payload=[M('RootFolder',[T('Items',rows.map(r=>T('CalendarItem',[key(r)])))],
          {IncludesLastItemInRange:'true',TotalItemsInView:String(rows.length)})];
        break;
      }
      case 'GetItem': {
        const ids=Array.from(xml.matchAll(/<t:ItemId Id="([^"]+)"\/>/g),match=>match[1]);
        trace.push([op,ids]);
        payload=[M('Items',ids.map(id=>details(rows.find(r=>r.id===id))))];
        break;
      }
      case 'SyncFolderItems':
        trace.push([op,folderId,/<m:SyncState>([^<]*)<\/m:SyncState>/.exec(xml)?.[1]]);
        if(error)throw error;
        if(syncCode){
          code=syncCode;
          payload=[];
        }else{
          payload=[M('SyncState',[],{},'next=='),M('IncludesLastItemInRange',[],{},'true'),M('Changes')];
        }
        break;
      default: assert.fail(`Неожиданный вызов: ${op}`);
    }
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},code),...payload],
      {ResponseClass:code==='NoError'?'Success':'Error'});
    const token=String(trace.length);
    responses.set(token,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return token;
  }
  const parser={parseFromString:token=>responses.get(token)};
  return {trace,error,snapshot:options=>Ews.snapshot({call,parser,email,from,to,...options})};
}

function assertFull(s,result,trace,rows,{window=view,coveredFrom,calls=1}={}){
  assert.deepEqual(s.trace,trace);
  const [start,end]=window.map(Date.parse);
  assert.deepEqual(structuredClone(result),{folder,start,end,
    coverage:{from:start,to:end,covered:[{from:coveredFrom??start,to:end}],complete:true,calls},rows});
}

const cases=new Map();
function scenario(name,run){
  cases.set(name,run);
  test(name,()=>run(core));
}

const noCursor='(а) previousSync без syncState: полное чтение с повторным использованием строк';
scenario(noCursor,async source=>{
  const s=server(source,[old,kept]);
  const previousSync={folder,start:from,end:to,rows:[old,kept]};
  const result=await s.snapshot({previousSync,previousCoverage:{covered:[prior]}});
  assertFull(s,result,[getFolder,find()],[old,kept],{coveredFrom:prior.from});
});

scenario('(б) TB163: ни дельты, ни bootstrap, ни пробы',async source=>{
  const s=server(source,[current,kept]);
  const result=await s.snapshot({previousSync:saved,restricted:true,initialSync:true,cursor:true});
  assertFull(s,result,[getFolder,find(),get('event')],[kept,current]);
});

scenario('(в) отказ пробы: снимок без курсора, следующее чтение сохраняет актуальные элементы',async source=>{
  const first=server(source,[current,kept],{syncCode:'ErrorInvalidOperation'});
  const result=await first.snapshot({previous:saved.rows,cursor:true});
  assertFull(first,result,[getFolder,find(),get('event'),sync(undefined)],[kept,current],{calls:2});

  const newer=row('event','v3','Ещё одно изменение');
  const next=server(source,[newer,kept,added]);
  // Как в вызывающем коде: строки сохраняются отдельно, снимок без курсора не передаётся как previousSync.
  const refreshed=await next.snapshot({previous:result.rows,previousCoverage:result.coverage,
    previousSync:result.syncState===undefined?undefined:result});
  assertFull(next,refreshed,[getFolder,find(),get('event','added')],[kept,newer,added]);
});

const changedWindow='(г) сохранённый курсор той же папки не подходит для нового окна';
scenario(changedWindow,async source=>{
  const s=server(source,[outside]);
  const [from,to]=nextView.map(Date.parse);
  const result=await s.snapshot({previousSync:saved,from,to});
  assertFull(s,result,[getFolder,find(nextView),get('next-day')],[outside],{window:nextView});
});

for(const [code,delay] of [['Cancelled',0],['Authentication',0],['HTTP429',37000],
  ['HTTP503',0],['ErrorServerBusy',45000]]){
  scenario(`(д) дельта пробрасывает ${code} без полного чтения`,async source=>{
    const s=server(source,[current],{fault:[code,delay]});
    await assert.rejects(s.snapshot({previousSync:saved,cursor:true}),error=>{
      assert.equal(error,s.error);
      assert.equal(error.code,code);
      assert.equal(error.delay,delay);
      return true;
    });
    assert.deepEqual(s.trace,[getFolder,sync(cursor)]);
  });
}

for(const code of ['Cancelled','Authentication']){
  scenario(`(д) проба пробрасывает ${code}, даже когда строки уже прочитаны`,async source=>{
    const s=server(source,[current],{fault:[code]});
    await assert.rejects(s.snapshot({cursor:true}),{code,delay:0});
    assert.deepEqual(s.trace,[getFolder,find(),get('event'),sync(undefined)]);
  });
}

test('(е) негативный контроль matching в отдельных копиях VM',async()=>{
  const condition='previousSync?.syncState&&previousSync.folder===folder&&previousSync.start===start&&previousSync.end===end';
  const binding=condition.slice('previousSync?.syncState&&'.length);
  assert.equal(core.split(condition).length,2);
  async function failures(replacement){
    const mutant=core.replace(condition,replacement);
    const runs=await Promise.allSettled(Array.from(cases.values(),run=>run(mutant)));
    return Array.from(cases.keys()).flatMap((name,i)=>runs[i].status==='rejected'?
      [[name,runs[i].reason]]:[]);
  }
  const check=(failure,name,actual,expected)=>{
    const [failed,error]=failure;
    assert.equal(failed,name);
    assert.equal(error.code,'ERR_ASSERTION');
    assert.deepEqual(error.actual,actual);
    assert.deepEqual(error.expected,expected);
  };
  // Изолированная регрессия проверки курсора: привязка и окно по-прежнему проверяются.
  const scoped=await failures('previousSync&&'+binding);
  assert.equal(scoped.length,1);
  check(scoped[0],noCursor,[getFolder,sync(undefined)],[getFolder,find()]);

  // Буквальное «любой previousSync» отключает ещё и проверку окна, поэтому обязано ломать (г).
  const broad=await failures('Boolean(previousSync)');
  assert.equal(broad.length,2);
  check(broad[0],noCursor,[getFolder,sync(undefined)],[getFolder,find()]);
  check(broad[1],changedWindow,[getFolder,sync(cursor)],[getFolder,find(nextView),get('next-day')]);
});
