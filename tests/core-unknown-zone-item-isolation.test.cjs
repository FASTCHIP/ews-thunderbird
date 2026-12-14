'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const core=readFileSync('xpi/core.js','utf8');
const wire=readFileSync('xpi/meeting-wire.js','utf8');
const folder='calendar-id',email='owner@example.invalid';
const view=['2030-10-24T00:00:00.000Z','2030-10-30T00:00:00.000Z'];
const [from,to]=view.map(Date.parse);
const before={id:'before',start:'2030-10-25T21:00:00Z',end:'2030-10-26T21:00:00Z',zone:'Europe/Moscow'};
const bad={id:'middle',start:'2030-10-26T00:00:00Z',end:'2030-10-27T00:00:00Z',zone:'Custom Zone'};
const after={id:'after',start:'2030-10-28T04:00:00Z',end:'2030-10-29T04:00:00Z',zone:'America/New_York'};
const fixed={...bad,zone:'UTC'};
const beforeDates=['before','2030-10-26','2030-10-27',true];
const afterDates=['after','2030-10-28','2030-10-29',true];

function server(events,{last='true',details=events,source=core}={}){
  const {Ews}=runInNewContext(source+'\n'+wire+'\n;({Ews})',{EwsZones:{}});
  const {soap,m,t}=Ews;
  const node=(ns,localName,value=[],attrs={})=>({namespaceURI:ns,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',
    getAttribute:name=>attrs[name]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const itemId=({id})=>T('ItemId',[],{Id:id,ChangeKey:'v2'});
  const item=(r,full)=>T('CalendarItem',[itemId(r),...(full?[
    T('CalendarItemType','Single'),T('Start',r.start),T('End',r.end),
    T('IsAllDayEvent','true'),T('IsCancelled',r.cancelled??'false'),T('StartTimeZone',[],{Id:r.zone})
  ]:[])]);
  function response(op,payload){
    const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'});
    return {documentElement:node(soap,'Envelope',[node(soap,'Body',[
      M(op+'Response',[M('ResponseMessages',[msg])])
    ])])};
  }
  const trace=[],docs=new Map();
  async function call(op,xml){
    const capture=re=>re.exec(xml)?.[1];
    const folderId=capture(/<t:FolderId Id="([^"]+)"\/>/);
    let payload;
    switch(op){
      case 'GetFolder':
        trace.push([op,capture(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)]);
        payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])];
        break;
      case 'FindItem':
        trace.push([op,folderId,capture(/StartDate="([^"]+)"/),capture(/EndDate="([^"]+)"/)]);
        payload=[M('RootFolder',[T('Items',events.map(r=>item(r,false)))],
          {IncludesLastItemInRange:'true',TotalItemsInView:String(events.length)})];
        break;
      case 'GetItem':
        trace.push([op,[...xml.matchAll(/<t:ItemId Id="([^"]+)"\/>/g)].map(a=>a[1])]);
        payload=[M('Items',details.map(r=>item(r,true)))];
        break;
      case 'SyncFolderItems':
        trace.push([op,folderId,capture(/<m:SyncState>([^<]+)<\/m:SyncState>/)]);
        payload=[M('SyncState','next=='),M('IncludesLastItemInRange',last),
          M('Changes',events.map(r=>T(r.id===bad.id?'Update':'Create',[item(r,true)])))];
        break;
      default: assert.fail('Неожиданный вызов: '+op);
    }
    const token=String(trace.length);
    docs.set(token,response(op,payload));
    return token;
  }
  return {trace,read:options=>Ews.snapshot({call,parser:{parseFromString:token=>docs.get(token)},
    email,from,to,cursor:true,...options})};
}

const previousSync={folder,start:from,end:to,syncState:'saved==',
  rows:[{id:bad.id,ck:'v1',a:'2030-10-26',b:'2030-10-27',dateOnly:true}]};
const getFolder=['GetFolder',email],find=['FindItem',folder,...view];
const sync=state=>['SyncFolderItems',folder,state];
const get=events=>['GetItem',events.map(r=>r.id)];
const dates=snap=>Array.from(snap.rows,r=>[r.id,r.a,r.b,r.dateOnly]);

async function checkPartial(t,s,events,options,expectedTrace){
  let snap;
  try{snap=await s.read({previousCoverage:{covered:[{from,to}]},...options});}
  catch(e){
    t.diagnostic(`Вызовы: ${JSON.stringify(s.trace)}; не возвращено ни одной строки из ${events.map(r=>r.id).join(', ')} (${e.code??e.message})`);
    throw e;
  }
  assert.deepEqual(s.trace,expectedTrace);
  assert.deepEqual(dates(snap),events.length===1?[]:[beforeDates,afterDates]);
  assert.deepEqual(structuredClone(snap.skipped),{count:1,reason:'UnknownTimeZone'});
  assert.deepEqual(structuredClone(snap.coverage),{from,to,covered:[],complete:false,calls:1});
  assert.equal(Object.hasOwn(snap,'syncState'),false);
}

for(const events of [[before,bad,after],[bad]]){
  const label=events.length===1?'только плохая строка':'плохая строка между двумя корректными';
  test(`Дельта: ${label}`,t=>checkPartial(t,server(events),events,{previousSync},[getFolder,sync('saved==')]));
  test(`Полное чтение: ${label}`,t=>checkPartial(t,server(events),events,{},[getFolder,find,get(events)]));
}

test('Bootstrap: частичная страница не запрашивает следующую по её курсору',t=>{
  const events=[before,bad,after];
  return checkPartial(t,server(events,{last:'false'}),events,{initialSync:true},[getFolder,sync(undefined)]);
});

test('Дельта: непоследняя страница с пропуском тоже возвращает соседние строки',t=>{
  const events=[before,bad,after];
  return checkPartial(t,server(events,{last:'false'}),events,{previousSync},[getFolder,sync('saved==')]);
});

for(const delta of [true,false])test(`${delta?'Дельта':'Полное чтение'}: корректные зоны, без пропуска`,async()=>{
  const events=[before,fixed,after],s=server(events);
  const snap=await s.read(delta?{previousSync}:{});
  assert.deepEqual(s.trace,delta?[getFolder,sync('saved==')]:[getFolder,find,get(events),sync(undefined)]);
  assert.deepEqual(dates(snap).sort(),[afterDates,beforeDates,['middle','2030-10-26','2030-10-27',true]]);
  assert.equal(Object.hasOwn(snap,'skipped'),false);
  assert.deepEqual(structuredClone(snap.coverage),{from,to,covered:[{from,to}],complete:true,calls:delta?1:2});
  assert.equal(snap.syncState,'next==');
});

for(const [label,details,code] of [
  ['пропал ожидаемый Id',[bad],'IncompleteResponse'],
  ['дублирован пропущенный Id',[bad,bad,after],'InvalidResponse'],
  ['у пропущенной строки неверный IsCancelled',[{...bad,cancelled:'no'},after],'InvalidResponse']
])test(`GetItem: ${label}`,async()=>{
  await assert.rejects(server([bad,after],{details}).read(),{code});
});

test('Негативный контроль в памяти: отказ всей страницы ломает проверку частичного чтения',async()=>{
  const guard='if(e instanceof ItemTimeZoneFault)return null;';
  assert.equal(core.split(guard).length,2);
  const source=core.replace(guard,''),events=[before,bad,after];
  for(const delta of [true,false]){
    const s=server(events,{source});
    const expectedTrace=delta?[getFolder,sync('saved==')]:[getFolder,find,get(events)];
    await assert.rejects(checkPartial({diagnostic(){}},s,events,delta?{previousSync}:{},expectedTrace),
      {code:'UnknownTimeZone'});
    assert.deepEqual(s.trace,delta?[...expectedTrace,find,get(events)]:expectedTrace);
  }
});
