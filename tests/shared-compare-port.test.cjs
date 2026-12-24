'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','compare-boundary','period-port'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const rows=['x7','p3','__proto__'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const visible=rows.map(({key},i)=>({key,label:`Выбор ${i}`}));
const args=['__proto__','x7',start,end];
const pair=args.slice(0,2).map(key=>({key,start,end,complete:true,intervals:[]}));
const trace=[2,0].flatMap(i=>{
 const {service,reader,id,gen}=rows[i],get=[i,'GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
 return [get,[i,'FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
});
function reply(id,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[])],{IncludesLastItemInRange:'true',TotalItemsInView:'0'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const {host,page}=scope.SharedPeriodPort.createCompare();
 assert.deepEqual(Reflect.ownKeys(host).sort(),['close','open']);
 assert.deepEqual(Reflect.ownKeys(page).sort(),['cancel','list','load']);
 const f={calls:[],host};
 const sources=rows.map(({key,...live},i)=>{
  const send=op=>async(...params)=>{
   f.calls.push([i,op,...params]);await f.pause?.(f.calls.length);return `<${op}/>`;
  };
  return {binding:()=>live,evidence:()=>({...live,allowed:i!==f.denied}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
 });
 f.list=()=>structuredClone(page.list());
 f.open=(labels=visible)=>host.open({generation:1,rows},labels,...sources);
 f.load=async(...params)=>structuredClone(await page.load(...structuredClone(params)));
 f.cancel=(...params)=>structuredClone(page.cancel(...structuredClone(params)));
 f.hold=async(o,n,step)=>{
  let signal,release;
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.pause=i=>{if(i===step)return new Promise(resolve=>{release=resolve;signal(true);});};
  const pending=f.load(o,n,...args);
  assert.equal(await Promise.race([waiting,pending.then(()=>false)]),true);
  assert.deepEqual(f.calls,trace.slice(0,step));
  return ()=>{release();return pending;};
 };
 return f;
}
test('обратный выбор из трёх: только публичные строки и два периода в порядке запроса',async()=>{
 const f=fixture();assert.equal(f.list(),null);assert.equal(f.open(),true);
 const {opening:o,rows:list}=f.list();list[0].key='?';
 assert.deepEqual(f.list(),{opening:o,rows:visible});
 let action=0;
 for(const bad of [args.slice(1),[...args,true],['x7','x7',start,end],['x7','?',start,end]])
  assert.equal(await f.load(o,++action,...bad),null);
 assert.deepEqual(f.calls,[]);assert.deepEqual(await f.load(o,7,...args),pair);
 for(const n of [7,6])assert.equal(await f.load(o,n,...args),null);
 f.host.close();assert.equal(f.list(),null);assert.equal(f.open(),true);
 assert.ok(f.list().opening>o);assert.equal(await f.load(o,8,...args),null);
 assert.deepEqual(f.calls,trace);
});
for(const step of [4,5,6]){
 test(`отмена справа на шаге ${step} сохраняет список, но не номер действия`,async()=>{
  const f=fixture();f.open();const o=f.list().opening,finish=await f.hold(o,3,step);
  assert.equal(f.cancel(o,2),false);assert.equal(f.cancel(o,3),true);assert.equal(f.cancel(o,3),false);
  assert.equal(await finish(),null);assert.equal(await f.load(o,3,...args),null);
  assert.deepEqual(f.calls,trace.slice(0,step));assert.deepEqual(f.list(),{opening:o,rows:visible});
  assert.deepEqual(await f.load(o,4,...args),pair);assert.deepEqual(f.calls,trace.slice(0,step).concat(trace));
 });
 test(`утрата подтверждения слева на шаге ${step} запрещает выдачу и дальнейшие чтения`,async()=>{
  const f=fixture();f.open();const o=f.list().opening,finish=await f.hold(o,1,step);
  f.denied=2;assert.equal(await finish(),null);f.denied=undefined;
  assert.equal(f.list(),null);assert.equal(await f.load(o,2,...args),null);
  assert.deepEqual(f.calls,trace.slice(0,step));
 });
}
test('ID другой строки в подписи закрывает весь каталог',async()=>{
 const f=fixture();f.open();const o=f.list().opening,labels=structuredClone(visible);
 labels[2].label+=` (${rows[1].id})`;
 assert.equal(f.open(labels),false);assert.equal(f.list(),null);
 for(const opening of [o,o+1])assert.equal(await f.load(opening,1,...args),null);
 assert.deepEqual(f.calls,[]);
});
