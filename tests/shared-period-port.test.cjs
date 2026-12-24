'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','period-boundary','period-port'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const key='x7',day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const selection={service:'https://ews.example/EWS/Exchange.asmx',reader:'r@example.org',owner:'o@example.org',id:'Cal&1',gen:7};
const rows=[{key,label:'Выбор'}],trace=['GetFolder','FindItem','GetFolder'];
const result=intervals=>({key,start,end,complete:true,intervals});
function reply(op,items){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value),folder={Id:selection.id};
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],folder),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',items.map(([from,to],i)=>t('CalendarItem',[
   t('ItemId',[],{Id:`private-${i}`,ChangeKey:'hidden'}),t('ParentFolderId',[],folder),
   text('Start',from),text('End',to),text('IsCancelled','false'),text('LegacyFreeBusyStatus','Busy')
  ])))],{IncludesLastItemInRange:'true',TotalItemsInView:String(items.length)});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const {host,page}=scope.SharedPeriodPort.create();
 assert.deepEqual(Reflect.ownKeys(page).sort(),['cancel','list','load']);
 const catalog={generation:1,rows:[{key,...selection}]};
 const f={calls:[],items:[],catalog,host};
 const send=op=>async()=>{
  f.calls.push(op);await f.pause?.(f.calls.length);return `<${op}/>`;
 };
 const source={binding:()=>selection,evidence:()=>f.denied?null:{...selection,allowed:true},
  getFolder:send('GetFolder'),findItem:send('FindItem'),parser:{parseFromString:xml=>reply(xml.slice(1,-2),f.items)}};
 f.source=source;
 f.list=()=>structuredClone(page.list());
 f.open=()=>{host.open(catalog,rows,source);return f.list().opening;};
 f.load=async(o,n,...args)=>structuredClone(await page.load(...structuredClone([o,n,...(args.length?args:[key,start,end])])));
 f.cancel=(...args)=>structuredClone(page.cancel(...structuredClone(args)));
 f.hold=async(o,n,step=1)=>{
  const stop=f.calls.length+step;
  let signal,release;
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.pause=i=>{if(i===stop)return new Promise(resolve=>{release=resolve;signal(true);});};
  const pending=f.load(o,n);
  assert.equal(await Promise.race([waiting,pending.then(()=>false)]),true);
  return ()=>{release();return pending;};
 };
 return f;
}
test('до открытия закрыто; список, полное и пустое окно передаются только данными',async()=>{
 const f=fixture();assert.equal(f.list(),null);assert.equal(await f.load(1,1),null);assert.equal(f.cancel(1,1),false);
 const opening=f.open();assert.ok(Number.isSafeInteger(opening)&&opening>0);
 const list=f.list();assert.deepEqual(list,{opening,rows});list.rows[0].key='?';
 assert.deepEqual(f.list(),{opening,rows});assert.deepEqual(f.calls,[]);
 f.items=[[start,end]];assert.deepEqual(await f.load(opening,1),result([[start,end]]));
 f.items=[];assert.deepEqual(await f.load(opening,2),result([]));assert.deepEqual(f.calls,trace.concat(trace));
});
test('только возрастающие номера, точный ключ и две границы',async()=>{
 const f=fixture(),o=f.open();
 for(const n of [0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1])assert.equal(await f.load(o,n),null);
 let action=0;
 for(const args of [['?',start,end],[key,start],[key,day,end],[key,start,end,selection]]){
  assert.equal(await f.load(o,++action,...args),null);
 }
 assert.deepEqual(f.calls,[]);assert.deepEqual(await f.load(o,10),result([]));
 for(const n of [10,9,1])assert.equal(await f.load(o,n),null);
 assert.deepEqual(f.calls,trace);
});
for(const step of [1,2,3]){
 test(`отмена на шаге ${step} не отзывает каталог и не разрешает повтор`,async()=>{
  const f=fixture(),o=f.open(),finish=await f.hold(o,1,step);
  assert.equal(f.cancel(o,1),true);assert.equal(f.cancel(o,1),false);
  assert.equal(await f.load(o,1),null);assert.equal(await finish(),null);
  assert.deepEqual(f.calls,trace.slice(0,step));assert.deepEqual(f.list(),{opening:o,rows});
  assert.deepEqual(await f.load(o,2),result([]));
 });
 test(`новое действие на шаге ${step}: запоздалые сообщения не влияют на него`,async()=>{
  const f=fixture(),o=f.open(),old=await f.hold(o,1,step),fresh=await f.hold(o,3);
  assert.equal(f.cancel(o,1),false);assert.equal(await f.load(o,2),null);assert.equal(await f.load(o,3),null);
  assert.equal(await old(),null);assert.deepEqual(await fresh(),result([]));
  assert.deepEqual(f.calls,trace.slice(0,step).concat(trace));
 });
}
for(const reason of ['close','evidence','generation','open']){
 test(`отзыв и повторное открытие тех же ключей: ${reason}`,async()=>{
  const f=fixture(),o=f.open(),old=await f.hold(o,1);
  if(reason!=='open'){
   if(reason==='close')f.host.close();
   if(reason==='evidence')f.denied=true;
   if(reason==='generation')f.catalog.generation++;
   assert.equal(f.list(),null);f.denied=false;f.catalog.generation=1;assert.equal(f.list(),null);
  }
  const next=f.open();assert.ok(next>o);const fresh=await f.hold(next,1);
  assert.equal(f.cancel(o,1),false);assert.equal(await f.load(o,2),null);
  assert.equal(await old(),null);assert.deepEqual(await fresh(),result([]));
  assert.deepEqual(f.calls,['GetFolder',...trace]);
 });
}
for(const field of ['key','label']){
 test(`закрытые данные в ${field} запрещают открытие всего каталога`,async()=>{
  const other={...selection,id:'Private-42',owner:'second@example.org'};
  for(const value of [selection.reader,other.owner,'new@example.net',selection.service,'HtTp://other.example',
   '<t:FolderId/>',selection.id,other.id]){
   const f=fixture(),old=f.open(),bad={key:'z9',label:'Отдел',[field]:`А-${value}-Б`};
   const catalog={generation:2,rows:[...f.catalog.rows,{...other,key:bad.key}]};
   const accepted=f.host.open(catalog,[bad,...rows],f.source,{...f.source});
   const list=f.list(),stale=await f.load(old,1),guess=await f.load(old+1,1);
   assert.deepEqual({accepted,list,stale,guess,calls:f.calls},
    {accepted:false,list:null,stale:null,guess:null,calls:[]},value);
   assert.equal(f.cancel(old+1,1),false);
   assert.ok(f.open()>old+1);
  }
 });
}
test('до завершения проверки снимок недоступен даже из геттера каталога',async()=>{
 const f=fixture(),old=f.open(),seen=[];
 let reads=0,pending;
 const catalog={generation:1,get rows(){
  if(++reads===2){seen.push(f.list());pending=f.load(old+1,1);}
  return f.catalog.rows;
 }};
 assert.equal(f.host.open(catalog,[{key,label:selection.id}],f.source),false);
 assert.deepEqual(seen,[null]);assert.equal(await pending,null);assert.equal(reads,2);
 assert.deepEqual(f.calls,[]);
});
test('геттер вместо ID не вызывается и не открывает каталог',()=>{
 const f=fixture();let reads=0;
 Object.defineProperty(f.catalog.rows[0],'id',{get(){reads++;return selection.id;}});
 assert.equal(f.host.open(f.catalog,rows,f.source),false);
 assert.equal(reads,0);assert.equal(f.list(),null);assert.deepEqual(f.calls,[]);
});
test('русские подписи и непрозрачные ключи передаются без замены и лишних чтений',async()=>{
 const f=fixture(),visible=[{key:'__proto__',label:'Отдел № 2 — встречи'},{key,label:'Анна (общий)'}];
 const data=[...f.catalog.rows,{...selection,key:'__proto__',id:'Private-42'}];
 let reads=0,labels=0;
 const catalog={generation:1,get rows(){reads++;return data;}};
 const shown=visible.map(row=>new Proxy(row,{get(){throw Error('Повторное чтение');},
  getOwnPropertyDescriptor(target,k){if(k==='label')labels++;return Object.getOwnPropertyDescriptor(target,k);}}));
 assert.equal(f.host.open(catalog,shown,f.source,{...f.source}),true);
 assert.equal(reads,2);assert.equal(labels,4);
 assert.deepEqual(f.list(),{opening:1,rows:visible});
 assert.deepEqual(await f.load(1,1),result([]));assert.deepEqual(f.calls,trace);
});
