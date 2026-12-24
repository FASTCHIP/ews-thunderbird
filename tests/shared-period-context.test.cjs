'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','period-boundary','compare-boundary',
 'period-port','period-host','period-context'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const {create}=scope.SharedPeriodContext;
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const visible=[{key:'x7',label:'Анна'},{key:'p3',label:'Борис'}];
const single=['x7',start,end],pair=['p3',...single];
const result=key=>({key,start,end,complete:true,intervals:[]});
function reply(id,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  t('FolderClass',[],{},'IPF.Appointment'),t('EffectiveRights',[t('Read',[],{},'true')])])]):
  m('RootFolder',[t('Items')],{IncludesLastItemInRange:'true',TotalItemsInView:'0'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const calls=[],boxes=new Map();
 let pause;
 for(const name of ['a','b']){
  const service=`https://${name}.example/EWS/Exchange.asmx`,reader=`${name}@example.org`;
  const rows=visible.map(({key},i)=>({key,service,reader,owner:`o${i}@example.org`,id:`${name}&Cal${i}`,gen:7}));
  const sources=rows.map(({key,...live},i)=>{
   const send=op=>async(...args)=>{calls.push([name,i,op,...args]);await pause?.(calls.length);return `<${op}/>`;};
   return {binding:()=>live,evidence:()=>({...live,allowed:true}),getFolder:send('GetFolder'),
    findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
  });
  boxes.set(name,{service,reader,generation:3,catalog:{generation:1,rows},visible,sources});
 }
 function trace(name,i){
  const {service,reader,gen,id}=boxes.get(name).catalog.rows[i];
  const get=[name,i,'GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
  return [get,[name,i,'FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
 }
 function context(){
  const signals=[],lookups=[];
  const c=create((...args)=>{lookups.push(args);return boxes.get(args[0]);},(...args)=>signals.push(args));
  return {...c,signals,lookups,open(key,mode='single'){
   assert.equal(c.page.select(key,mode),true);
   const view=structuredClone(c.page.list());assert.deepEqual(view,{opening:view.opening,rows:visible});return view.opening;
  }};
 }
 async function hold(step,page,...args){
  let notify,release;
  const started=new Promise(resolve=>{notify=resolve;});
  pause=n=>{if(n===step)return new Promise(resolve=>{release=resolve;notify(true);});};
  const pending=page.load(...args);
  assert.equal(await Promise.race([started,pending.then(()=>false)]),true);
  return ()=>{release();return pending;};
 }
 return {calls,boxes,trace,context,hold};
}
const prefix='ews-reader://mailbox/',hex='0123456789abcdef'.repeat(4),mailbox=prefix+hex;
for(const mode of ['single','compare'])test(`штатный ключ ящика: чтение и отзыв (${mode})`,async()=>{
 const f=fixture(),c=f.context(),compare=mode==='compare',args=compare?pair:single;
 f.boxes.set(mailbox,f.boxes.get('a'));
 const opening=c.open(mailbox,mode),before=c.lookups.length;
 assert.ok(Number.isSafeInteger(opening));
 const data=await c.page.load(opening,1,...args);
 assert.deepEqual(structuredClone(data),compare?[result('p3'),result('x7')]:result('x7'));
 assert.ok(c.lookups.length>before);assert.deepEqual(c.signals,[]);
 const trace=compare?[...f.trace('a',1),...f.trace('a',0)]:f.trace('a',0);
 assert.deepEqual(f.calls,trace);
 const finish=await f.hold(trace.length+1,c.page,opening,2,...args);
 f.boxes.delete(mailbox);
 assert.equal(await finish(),null);assert.equal(c.page.list(),null);assert.equal(c.host.check(),false);
 assert.deepEqual(c.signals,[[]]);assert.deepEqual(f.calls,[...trace,trace[0]]);
 for(const args of c.lookups)assert.deepEqual(args,[mailbox]);
});
test('штатный ключ без разрешения не даёт доступа',async()=>{
 const f=fixture(),c=f.context();
 assert.equal(create().page.select(mailbox,'single'),false);
 assert.equal(c.page.select(mailbox,'single'),false);assert.deepEqual(c.lookups,[[mailbox]]);
 assert.equal(c.page.list(),null);assert.equal(await c.page.load(1,1,...single),null);
 assert.deepEqual(f.calls,[]);assert.deepEqual(c.signals,[]);
});
test('посторонние URL и неточные ключи не передаются резолверу',()=>{
 const f=fixture(),c=f.context();
 for(const key of ['https://mailbox/'+hex,'x'+mailbox,'EWS-reader://mailbox/'+hex,'ews-reader://Mailbox/'+hex,
  'ews-reader://other/'+hex,prefix+hex.toUpperCase(),mailbox.slice(0,-1)+'g',mailbox.slice(0,-1),mailbox+'0',
  mailbox+'/',mailbox+'?q',mailbox+'#x',' '+mailbox,mailbox+'\n',mailbox+'\r\n']){
  assert.equal(c.page.select(key,'single'),false);
 }
 assert.deepEqual(c.lookups,[]);assert.deepEqual(f.calls,[]);
});
test('без локального разрешения закрыто; страница передаёт только ключ и режим',async()=>{
 for(const resolve of [undefined,()=>null,()=>{throw Error('private');}]){
  const {page,host}=create(resolve);
  assert.deepEqual(Reflect.ownKeys(page).sort(),['cancel','close','list','load','select']);assert.ok(Object.isFrozen(page));
  assert.equal(page.select('a','single'),false);assert.equal(host.check(),false);assert.equal(page.list(),null);
  assert.equal(await page.load(1,1,...single),null);assert.equal(page.cancel(1,1),false);
 }
 const f=fixture(),c=f.context();c.open('a');
 for(const args of [['a','single',f.boxes.get('a')],['a','bad'],['missing','single'],[{},'single']]){
  assert.equal(c.page.select(...args),false);assert.equal(c.page.list(),null);
 }
 assert.deepEqual(c.signals,[[]]);assert.deepEqual(f.calls,[]);
});
for(const field of ['service','reader'])test(`независимая сверка ${field} даже для второй строки`,()=>{
 const f=fixture(),c=f.context(),a=f.boxes.get('a');
 a[field]=f.boxes.get('b')[field];assert.equal(c.page.select('a','single'),false);
 a[field]=a.catalog.rows[0][field];a.catalog.rows[1][field]=f.boxes.get('b')[field];
 const {key,...live}=a.catalog.rows[1];
 Object.assign(a.sources[1],{binding:()=>live,evidence:()=>({...live,allowed:true})});
 assert.equal(c.page.select('a','single'),false);assert.equal(c.page.list(),null);assert.deepEqual(f.calls,[]);
});
test('две страницы, А → Б → А, запоздалый ответ и точные запросы',async()=>{
 const f=fixture(),c=f.context(),d=f.context(),a=c.open('a'),other=d.open('b');
 const finish=await f.hold(1,c.page,a,1,...single);
 const b=c.open('b'),again=c.open('a','compare');assert.ok(a<b&&b<again);
 assert.equal(await finish(),null);assert.equal(await c.page.load(b,2,...single),null);
 assert.deepEqual(structuredClone(await c.page.load(again,1,...pair)),[result('p3'),result('x7')]);
 c.host.destroy();assert.equal(c.page.select('a','single'),false);assert.equal(c.page.list(),null);
 assert.deepEqual(structuredClone(await d.page.load(other,1,...single)),result('x7'));
 assert.deepEqual(c.signals,[[],[],[]]);assert.deepEqual(d.signals,[]);
 assert.deepEqual(f.calls,[f.trace('a',0)[0],...f.trace('a',1),...f.trace('a',0),...f.trace('b',0)]);
});
for(const step of [1,2,3,4,5,6])test(`смена поколения ящика на шаге ${step}`,async()=>{
 const f=fixture(),c=f.context(),o=c.open('a','compare'),finish=await f.hold(step,c.page,o,1,...pair);
 f.boxes.get('a').generation++;
 assert.equal(await finish(),null);assert.deepEqual(c.signals,[[]]);assert.equal(c.page.list(),null);
 assert.deepEqual(f.calls,[...f.trace('a',1),...f.trace('a',0)].slice(0,step));
});
test('отзыв невыбранного источника и уничтожение во время чтения',async()=>{
 const f=fixture(),c=f.context(),o=c.open('a'),finish=await f.hold(1,c.page,o,1,...single);
 const source=f.boxes.get('a').sources[1],binding=source.binding;
 source.binding=()=>({...binding(),reader:'other@example.org'});
 assert.equal(c.host.check(),false);source.binding=binding;
 assert.equal(await finish(),null);assert.deepEqual(c.signals,[[]]);
 const next=c.open('a'),done=await f.hold(2,c.page,next,1,...single);
 c.host.destroy();c.host.destroy();assert.equal(await done(),null);
 assert.deepEqual(c.signals,[[],[]]);assert.deepEqual(f.calls,[f.trace('a',0)[0],f.trace('a',0)[0]]);
});
test('отмена, закрытие и явная сверка после чтения',async()=>{
 const f=fixture(),c=f.context(),o=c.open('a'),finish=await f.hold(1,c.page,o,1,...single);
 assert.equal(c.page.cancel(o,1),true);assert.equal(await finish(),null);assert.equal(c.host.check(),true);
 c.page.close();c.page.close();const next=c.open('a');
 assert.deepEqual(structuredClone(await c.page.load(next,1,...single)),result('x7'));
 const box=f.boxes.get('a');f.boxes.delete('a');assert.equal(c.host.check(),false);
 f.boxes.set('a',box);assert.equal(c.page.list(),null);assert.deepEqual(c.signals,[[],[]]);
 assert.deepEqual(f.calls,[f.trace('a',0)[0],...f.trace('a',0)]);
});
