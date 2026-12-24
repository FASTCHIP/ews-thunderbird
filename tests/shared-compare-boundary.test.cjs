'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','compare-boundary'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const rows=['x7','p3','__proto__'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const visible=rows.map(({key},i)=>({key,label:`Выбор ${i}`})).reverse();
const args=['__proto__','x7',start,end];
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
function fixture(...options){
 const host=scope.SharedCompareBoundary.create(...options),calls=[],catalog={generation:1,rows:structuredClone(rows)};
 const labels=structuredClone(visible),f={host,calls,catalog,labels};
 f.sources=rows.map(({key,...live},i)=>{
  const send=op=>async(...params)=>{
   calls.push([i,op,...params]);await f.pending?.(calls.length);return `<${op}/>`;
  };
  return {binding:()=>live,evidence:()=>({...live,allowed:i!==f.denied}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
 });
 f.open=()=>host.open(catalog,labels,...f.sources);
 return f;
}
test('отмена до начала и на каждой задержке сохраняет каталог до явного нового выбора',async()=>{
 for(const fail of [()=>false,()=>1,()=>{throw Error('private');}])for(let stop=0;stop<=trace.length;stop++){
  let current=stop!==0,release,signal;
  const f=fixture(()=>current||fail());f.open();const {load}=f.host.view();
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.pending=n=>{if(n===stop)return new Promise(resolve=>{release=resolve;signal(true);});};
  const old=load(...args),prefix=trace.slice(0,stop);
  if(stop){
   assert.equal(await Promise.race([waiting,old.then(()=>false)]),true);
   assert.deepEqual(f.calls,prefix);current=false;release();
  }
  assert.equal(await old,null);
  assert.deepEqual(structuredClone(f.host.view().rows),visible);
  current=true;f.pending=null;await Promise.resolve();assert.deepEqual(f.calls,prefix);
  assert.deepEqual(Array.from(await f.host.view().load(...args),row=>row.key),args.slice(0,2));
  assert.deepEqual(f.calls,prefix.concat(trace));
 }
});
test('после отмены view по-прежнему замечает необратимую потерю доступа',async()=>{
 for(const i of [0,2]){
  let current=false;
  const f=fixture(()=>current);f.open();const {load}=f.host.view();
  assert.equal(await load(...args),null);assert.ok(f.host.view());
  f.denied=i;assert.equal(f.host.view(),null);f.denied=undefined;current=true;
  assert.equal(f.host.view(),null);assert.equal(await load(...args),null);assert.deepEqual(f.calls,[]);
 }
});
test('вложенные close/open при сверке актуальности сохраняют новый выбор тех же ключей',async()=>{
 for(const stop of [0,1,6]){
  let fresh;
  const f=fixture(()=>{
   if(f.calls.length===stop&&!fresh){
    fresh=true;f.host.close();f.open();fresh=f.host.view().load(...args);
   }
   return true;
  });
  f.open();const {load}=f.host.view();
  assert.equal(await load(...args),null);
  assert.deepEqual(Array.from(await fresh,row=>row.key),args.slice(0,2));
  assert.equal(await load(...args),null);assert.ok(f.host.view());
  assert.deepEqual(f.calls,trace.slice(0,stop).concat(trace));
  f.denied=0;assert.equal(f.host.view(),null);
 }
});
test('отказ старой привязки не закрывает вложенный выбор в том же открытии',async()=>{
 const f=fixture(),read=f.sources[2].binding;let fresh,replace=true;
 f.sources[2].binding=()=>{
  if(!replace)return read();
  replace=false;fresh=load(...args);throw Error('private');
 };
 f.open();const {load}=f.host.view();
 assert.equal(await load(...args),null);assert.ok(await fresh);assert.ok(f.host.view());
 assert.deepEqual(f.calls,trace);
});
test('закрыто до открытия; неверные параметры и отказ второй стороны без запросов',async()=>{
 const f=fixture();assert.equal(f.host.view(),null);f.open();const {load}=f.host.view();
 for(const bad of [['x7','x7',start,end],['x7','?',start,end],[...args,true],args.slice(0,3),
  ['x7','p3',day,end],['x7','p3',start,start]])assert.equal(await load(...bad),null);
 f.denied=0;assert.equal(await load(...args),null);
 f.labels[0].key='x7';f.open();assert.equal(f.host.view(),null);assert.deepEqual(f.calls,[]);
});
test('временный отказ в view останавливает чтение на любом шаге первой и новой загрузки',async()=>{
 for(const reload of [false,true])for(const i of [0,2])for(let stop=1;stop<=trace.length;stop++){
  const f=fixture();f.open();const {load}=f.host.view();
  if(reload)assert.ok(await load('x7','p3',start,end));
  const expected=f.calls.concat(trace.slice(0,stop));
  let release,signal;
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.pending=n=>{if(n===expected.length)return new Promise(resolve=>{release=resolve;signal(true);});};
  const pending=load(...args);
  assert.equal(await Promise.race([waiting,pending.then(()=>false)]),true);
  f.denied=1;assert.ok(f.host.view());
  f.denied=i;const denied=f.host.view();f.denied=undefined;
  assert.deepEqual(f.calls,expected);
  release();const result=await pending;
  assert.equal(denied,null);assert.equal(result,null);assert.equal(f.host.view(),null);
  assert.equal(await load(...args),null);assert.deepEqual(f.calls,expected);
  f.open();assert.equal(await load(...args),null);assert.deepEqual(f.calls,expected);
  assert.ok(await f.host.view().load(...args));assert.deepEqual(f.calls,expected.concat(trace));
 }
});
test('после выдачи view замечает временный отказ и не оживляет действие',async()=>{
 const f=fixture();f.open();const v=f.host.view();assert.ok(await v.load(...args));
 f.denied=0;const denied=f.host.view();f.denied=undefined;
 assert.equal(await v.load(...args),null);assert.equal(denied,null);assert.equal(f.host.view(),null);
 assert.deepEqual(f.calls,trace);
});
test('view не проверяет стороны до выбора и проверяет привязку и подтверждение после выдачи',async()=>{
 for(const i of [2,0])for(const field of ['binding','evidence']){
  const f=fixture(),read=f.sources[i][field];let lost=true,checks=0;
  f.sources[i][field]=()=>{checks++;return lost?{...read(),gen:-1}:read();};
  f.open();const v=f.host.view();assert.ok(v);assert.equal(checks,0);
  lost=false;assert.ok(await v.load(...args));lost=true;
  assert.equal(f.host.view(),null);lost=false;assert.equal(await v.load(...args),null);
  assert.deepEqual(f.calls,trace);
 }
});
test('view следит только за последней выданной парой, включая обратный выбор',async()=>{
 const f=fixture();f.open();const v=f.host.view();
 const expected=[];
 for(const [a,b,other] of [[2,0,1],[0,1,2],[1,0,2],[2,0,1]]){
  const keys=[rows[a].key,rows[b].key];
  const pair=await v.load(...keys,start,end);
  assert.deepEqual(Array.from(pair,row=>row.key),keys);
  for(const i of [a,b])expected.push([i,'GetFolder'],[i,'FindItem'],[i,'GetFolder']);
  f.denied=other;const next=f.host.view();f.denied=undefined;
  assert.deepEqual(Reflect.ownKeys(next).sort(),['load','rows']);
  assert.deepEqual(structuredClone(next.rows),visible);
  assert.deepEqual(f.calls.map(call=>call.slice(0,2)),expected);
 }
 f.denied=2;assert.equal(f.host.view(),null);assert.equal(f.calls.length,expected.length);
});
test('поздний ответ не подменяет новую пару и не продолжает её предыдущее чтение',async()=>{
 for(let stop=1;stop<=trace.length;stop++){
  const f=fixture();f.open();const v=f.host.view();let release,signal;
  const waiting=new Promise(resolve=>{signal=resolve;});
  f.pending=n=>{if(n===stop)return new Promise(resolve=>{release=resolve;signal(true);});};
  const old=v.load(...args);
  assert.equal(await Promise.race([waiting,old.then(()=>false)]),true);
  const fresh=await v.load('x7','p3',start,end);
  release();const late=await old;
  assert.deepEqual(Array.from(fresh,row=>row.key),['x7','p3']);
  assert.equal(late,null);
  const expected=trace.slice(0,stop).map(c=>c.slice(0,2));
  for(const i of [0,1])expected.push([i,'GetFolder'],[i,'FindItem'],[i,'GetFolder']);
  f.denied=2;assert.ok(f.host.view());
  f.denied=1;assert.equal(f.host.view(),null);
  assert.deepEqual(f.calls.map(c=>c.slice(0,2)),expected);
 }
});
test('вложенное открытие при проверке view переживает отказ старой стороны',async()=>{
 const f=fixture(),read=f.sources[0].binding;let reopen=false;
 f.sources[0].binding=()=>{
  if(!reopen)return read();
  f.sources[0].binding=read;f.open();throw Error('private');
 };
 f.open();const v=f.host.view();assert.ok(await v.load(...args));reopen=true;
 assert.equal(f.host.view(),null);assert.equal(await v.load(...args),null);
 assert.deepEqual(f.calls,trace);assert.ok(await f.host.view().load(...args));
 assert.deepEqual(f.calls,trace.concat(trace));
});
test('возврат прав не оживляет старое действие',async()=>{
 const f=fixture();f.open();const view=f.host.view();
 f.denied=0;assert.equal(await view.load(...args),null);
 f.denied=undefined;assert.equal(await view.load(...args),null);
 assert.equal(f.host.view(),null);assert.deepEqual(f.calls,[]);
});
test('потеря подтверждения или привязки любой стороны закрывает только это открытие',async()=>{
 for(const i of [2,0])for(const field of ['evidence','binding'])for(let stop=0;stop<=trace.length;stop++){
  const f=fixture(),read=f.sources[i][field];let lost=stop===0;
  f.sources[i][field]=()=>lost?{...read(),owner:'other@example.org'}:read();
  f.open();const {load}=f.host.view();
  f.pending=n=>{if(n===stop)queueMicrotask(()=>{lost=true;});};
  assert.equal(await load(...args),null);assert.equal(f.host.view(),null);
  lost=false;f.pending=null;f.open();assert.equal(await load(...args),null);
  assert.deepEqual(f.calls,trace.slice(0,stop));
  assert.ok(await f.host.view().load(...args));assert.deepEqual(f.calls,trace.slice(0,stop).concat(trace));
 }
});
test('отказ старой проверки не закрывает вложенный новый выбор',async()=>{
 const f=fixture(),read=f.sources[0].evidence;let nested;
 f.sources[0].evidence=()=>{
  f.sources[0].evidence=read;f.open();nested=f.host.view().load(...args);throw Error('private');
 };
 f.open();const {load}=f.host.view();
 assert.equal(await load(...args),null);assert.ok(await nested);assert.ok(f.host.view());
 assert.equal(await load(...args),null);assert.deepEqual(f.calls,trace);
});
test('обратный выбор: независимые копии, зафиксированные источники и только данные периода',async()=>{
 const f=fixture();f.open();const view=f.host.view();
 assert.deepEqual(Reflect.ownKeys(view).sort(),['load','rows']);
 for(const row of view.rows)assert.deepEqual(Reflect.ownKeys(row).sort(),['key','label']);
 view.rows[0].key='?';f.labels[0].label='?';f.sources[2].getFolder=null;f.sources.reverse();
 assert.deepEqual(structuredClone(f.host.view().rows),visible);
 const pair=await view.load(...args);
 assert.deepEqual(f.calls,trace);
 assert.deepEqual(Reflect.ownKeys(pair),['0','1','length']);
 for(const row of pair)assert.deepEqual(Reflect.ownKeys(row).sort(),['complete','end','intervals','key','start']);
 assert.deepEqual(structuredClone(pair),args.slice(0,2).map(key=>({key,start,end,complete:true,intervals:[]})));
});
test('отзыв на любом шаге не выдаёт часть; повторное открытие не оживляет действие',async()=>{
 for(const revoke of [f=>{f.catalog.generation++;},f=>f.host.close(),f=>f.open(),f=>{f.catalog.rows.reverse();}]){
  for(let stop=1;stop<=6;stop++){
   const f=fixture();f.open();const {load}=f.host.view();
   f.pending=n=>{if(n===stop)queueMicrotask(()=>revoke(f));};
   assert.equal(await load(...args),null);assert.deepEqual(f.calls,trace.slice(0,stop));
   f.open();assert.ok(f.host.view());assert.equal(await load(...args),null);
   assert.deepEqual(f.calls,trace.slice(0,stop));
  }
 }
});
test('смена до выбора необратима; ошибка источника не выходит наружу',async()=>{
 const f=fixture();f.open();const {load}=f.host.view();f.catalog.generation++;
 assert.equal(await load(...args),null);f.catalog.generation--;assert.equal(f.host.view(),null);
 assert.deepEqual(f.calls,[]);f.open();f.pending=n=>{if(n===4)throw Error('private');};
 assert.equal(await f.host.view().load(...args),null);assert.deepEqual(f.calls,trace.slice(0,4));
 assert.ok(await f.host.view().load(...args));assert.deepEqual(f.calls,trace.slice(0,4).concat(trace));
});
