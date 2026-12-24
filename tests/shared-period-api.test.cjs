'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const read=name=>readFileSync('xpi/'+name,'utf8');
const key='ews-reader://mailbox/'+'ab'.repeat(32);
const start='2024-02-29T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const visible=[{key:'x7',label:'Анна'},{key:'p3',label:'Борис'}];
const result=key=>({key,start,end,complete:true,intervals:[]});
const modules=['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','period-boundary','compare-boundary',
 'period-port','period-host','period-context'];
function reply(id,op,interval){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const items=interval?[t('CalendarItem',[t('ItemId',[],{Id:'Item1'}),t('ParentFolderId',[],{Id:id}),
  t('Start',[],{},interval[0]),t('End',[],{},interval[1]),t('IsCancelled',[],{},'false'),
  t('LegacyFreeBusyStatus',[],{},'Busy')])]:[];
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  t('FolderClass',[],{},'IPF.Appointment'),t('EffectiveRights',[t('Read',[],{},'true')])])]):
  m('RootFolder',[t('Items',items)],{IncludesLastItemInRange:'true',TotalItemsInView:String(items.length)});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture({trusted=true,runtime=true,version='158.0'}={}){
 const service='https://a.example/EWS/Exchange.asmx',reader='a@example.org',calls=[],lookups=[];
 const rows=visible.map(({key},i)=>({key,service,reader,owner:`o${i}@example.org`,id:`Cal${i}`,gen:7}));
 let pause;
 const sources=rows.map(({key,...live})=>{
  const send=op=>async()=>{calls.push(op);await pause;return `<${op}/>`;};
  return {binding:()=>live,evidence:()=>({...live,allowed:true}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
 });
 const box={service,reader,generation:3,catalog:{generation:1,rows},visible,sources};
 const boxes=new Map([[key,box]]);
 const ExtensionCommon={ExtensionAPI:class {},EventManager:class {
  constructor({register}){this.register=register;}
  api(){return {addListener:listener=>this.register({async:async(...args)=>listener(...args)})};}
 }};
 const MailServices={accounts:{accounts:[]}},cal={manager:{getCalendars:()=>[]}};
 const scope={URL,ChromeUtils:{importESModule:()=>({ExtensionCommon,clearTimeout,MailServices,cal})},
  Services:{wm:{getMostRecentWindow:()=>({})},appinfo:{version},vc:{compare:(a,b)=>parseFloat(a)-parseFloat(b)}},
  resolveBox:(...args)=>{lookups.push(args);return boxes.get(args[0]);}};
 let src=read('api.js');
 if(runtime&&src.includes('/* @ews:static-helpers */'))src=src.replace('/* @ews:static-helpers */',()=>['const Ews={},OrganizerController={},OccurrenceController=class {};',
  ...modules.map(name=>read(`shared-${name}.js`))].join('\n'));
 if(trusted)src=src.replace('const resolveSharedPeriod=calendarDirectory;', 'const resolveSharedPeriod=resolveBox;');
 runInNewContext(src,scope);
 const parent=new scope.ewsReader();
 parent.ensure=()=>{calls.push('ensure');throw Error();};
 function open(){
  let closer;
  const api=parent.getAPI({callOnClose:c=>{closer=c;}}).ewsReader;
  return {api,destroy:()=>closer.close()};
 }
 return {open,parent,lookups,calls,box,boxes,hold(){let release;pause=new Promise(r=>{release=r;});return release;}};
}
const other='ews-reader://mailbox/'+'cd'.repeat(32);
async function pair(first,second,mode='single'){
 const f=fixture(),{parent,boxes,box}=f,events=[];
 boxes.set(key,first??box);boxes.set(other,second??{...box});
 parent.getConfig=()=>({});parent.bindings=new Map([[key,{}],[other,{}]]);
 parent.reconcile();
 const {api:a,destroy}=f.open(),{api:b}=f.open(),{api:bg}=f.open();
 for(const [name,api] of Object.entries({a,b,bg}))api.onBindingsChanged.addListener((...args)=>events.push([name,...args]));
 assert.ok(await a.sharedSelect(key,mode));assert.ok(await b.sharedSelect(other,mode));
 return {...f,a,b,destroy,events};
}
// Независимые образцы: не подгружать исходные сериализаторы при проверке архива.
function requestXml(id){
 const folder=`<t:FolderId Id="${id.replace('&','&amp;')}"/>`;
 const fields=names=>'<t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  names.map(name=>`<t:FieldURI FieldURI="${name}"/>`).join('')+'</t:AdditionalProperties>';
 const get=fields(['folder:FolderClass','folder:EffectiveRights']);
 const find=fields(['item:ParentFolderId','calendar:Start','calendar:End','calendar:IsCancelled','calendar:LegacyFreeBusyStatus']);
 return [`<m:GetFolder><m:FolderShape>${get}</m:FolderShape><m:FolderIds>${folder}</m:FolderIds></m:GetFolder>`,
  `<m:FindItem Traversal="Shallow"><m:ItemShape>${find}</m:ItemShape>`+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${start}" EndDate="${end}"/>`+
  `<m:ParentFolderIds>${folder}</m:ParentFolderIds></m:FindItem>`];
}
function independent(name,hours,log){
 const service=`https://${name}.example/EWS/Exchange.asmx`,reader=`${name}@example.org`;
 const rights=[true,true],trace=[],expected=[],day=start.slice(0,10);
 const rows=visible.map(({key},i)=>({key,service,reader,owner:`o${i}@example.org`,id:`${name}&Cal${i}`,gen:7}));
 const sources=rows.map(({key,...live},i)=>{
  const interval=['00','30'].map(min=>`${day}T${hours[i]}:${min}:00.000Z`);
  expected.push({...result(key),intervals:[interval]});
  const [folder,find]=requestXml(live.id);
  const get=[name,i,'GetFolder',service,reader,7,folder];
  trace.push(get,[name,i,'FindItem',service,reader,7,find],get);
  const send=op=>async(...args)=>{log.push([name,i,op,...args]);return `<${op}/>`;};
  return {binding:()=>live,evidence:()=>({...live,allowed:rights[i]}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2),interval)}};
 });
 return {box:{service,reader,generation:3,catalog:{generation:1,rows},visible:structuredClone(visible),sources},
  rights,trace,expected};
}
for(const change of ['каталог','право первого календаря'])for(const stage of ['четвёртый запрос','поздний ответ','после показа'])
test(`независимые сравнения А → Б → А: ${change}, ${stage}`,async()=>{
 const log=[],left=independent('a',['08','09'],log),right=independent('b',['14','15'],log);
 const fourth=Promise.withResolvers(),resume=Promise.withResolvers();
 const source=left.box.sources[1],get=source.getFolder;
 source.getFolder=async(...args)=>{
  const response=get(...args);
  if(log.length===4){fourth.resolve(true);await resume.promise;}
  return response;
 };
 const {a,b,parent,events,calls}=await pair(left.box,right.box,'compare');
 const load=(api,opening,action)=>api.sharedLoad(opening,action,'x7','p3',start,end);
 const view=async(api,opening)=>assert.deepEqual(structuredClone(await api.sharedList()),{opening,rows:visible});
 await view(a,1);await view(b,1);
 const pending=load(a,1,1);
 assert.equal(await Promise.race([fourth.promise,pending.then(()=>false)]),true);
 const prefix=left.trace.slice(0,4);
 assert.deepEqual(log,prefix);
 if(stage==='после показа'){
  resume.resolve();assert.deepEqual(structuredClone(await pending),left.expected);
  prefix.push(...left.trace.slice(4));
 }
 const previous=await load(b,1,1);
 assert.deepEqual(structuredClone(previous),right.expected);
 prefix.push(...right.trace);assert.deepEqual(log,prefix);assert.deepEqual(events,[]);
 let closed;
 a.onBindingsChanged.addListener(()=>{closed=a.sharedList();});
 if(change==='каталог')left.box.catalog={...left.box.catalog,generation:2};
 else left.rights[0]=false;
 if(stage==='четвёртый запрос'){
  resume.resolve();assert.equal(await pending,null);
 }else parent.reconcile();
 assert.deepEqual(events,[['a']]);assert.equal(await closed,null);
 parent.reconcile();await view(b,1);
 assert.equal(await a.sharedCancel(1,1),false);assert.equal(await load(a,1,2),null);
 assert.deepEqual(structuredClone(await load(b,1,2)),right.expected);
 prefix.push(...right.trace);assert.deepEqual(log,prefix);
 left.rights[0]=true;parent.reconcile();assert.equal(await a.sharedList(),null);
 assert.equal(await a.sharedSelect(other,'compare'),true);await view(a,2);
 assert.deepEqual(structuredClone(await load(a,2,1)),right.expected);
 assert.equal(await a.sharedSelect(key,'compare'),true);await view(a,3);
 const fresh=load(a,3,1);
 assert.equal(await a.sharedCancel(1,1),false);assert.equal(await load(a,2,2),null);
 assert.equal(await load(a,1,2),null);
 if(stage==='поздний ответ'){resume.resolve();assert.equal(await pending,null);}
 assert.deepEqual(structuredClone(await fresh),left.expected);await view(a,3);
 assert.equal(await load(a,3,1),null);
 assert.deepEqual(structuredClone(previous),right.expected);
 assert.deepEqual(structuredClone(await load(b,1,3)),right.expected);
 assert.deepEqual(log,[...prefix,...right.trace,...left.trace,...right.trace]);
 assert.deepEqual(events,[['a']]);assert.deepEqual(calls,[]);
});
for(const change of ['generation','reader','loss'])test('после показа: точечный отзыв без смены ключей — '+change,async()=>{
 const {a,b,parent,box,boxes,calls,events,lookups}=await pair();
 for(const api of [a,b])assert.deepEqual(structuredClone(await api.sharedLoad(1,1,'x7','',start,end)),result('x7'));
 parent.reconcile();assert.deepEqual(events,[]);
 let view,extra;
 a.onBindingsChanged.addListener(()=>{
  const count=lookups.length;
  view=a.sharedList();extra=lookups.length-count;
 });
 if(change==='loss')boxes.delete(key);
 else boxes.set(key,{...box,[change]:change==='generation'?4:'new@example.org'});
 parent.reconcile();
 assert.deepEqual(events,[['a']]);assert.equal(extra,0);assert.equal(await view,null);
 boxes.set(key,box);parent.reconcile();
 assert.equal(await a.sharedList(),null);assert.equal((await b.sharedList()).opening,1);
 assert.deepEqual(events,[['a']]);assert.deepEqual(calls,['GetFolder','FindItem','GetFolder','GetFolder','FindItem','GetFolder']);
});
test('отзыв во время двух чтений: сосед завершает, поздний ответ не уведомляет повторно',async()=>{
 const {a,b,parent,box,hold,calls,events}=await pair();
 const release=hold(),one=a.sharedLoad(1,1,'x7','',start,end),two=b.sharedLoad(1,1,'p3','',start,end);
 box.generation++;parent.reconcile();
 assert.deepEqual(events,[['a']]);assert.deepEqual(calls,['GetFolder','GetFolder']);
 release();assert.equal(await one,null);assert.deepEqual(structuredClone(await two),result('p3'));
 assert.deepEqual(events,[['a']]);assert.deepEqual(calls,['GetFolder','GetFolder','FindItem','GetFolder']);
});
test('глобальное изменение: порт закрыт до единственной рассылки; штатные закрытия молчат',async()=>{
 const {a,b,parent,boxes,events,destroy,calls}=await pair();
 let view;
 a.onBindingsChanged.addListener(()=>{boxes.set(key,boxes.get(other));view=a.sharedList();});
 boxes.delete(key);parent.bindings.delete(key);parent.reconcile();
 assert.deepEqual(events,[['a'],['b'],['bg']]);assert.equal(await view,null);
 assert.ok(await b.sharedList());events.length=0;
 assert.ok(await a.sharedSelect(key,'single'));assert.ok(await a.sharedSelect(key,'compare'));
 await a.sharedClose();assert.ok(await a.sharedSelect(key,'single'));destroy();parent.onShutdown(true);
 assert.deepEqual(events,[]);assert.deepEqual(calls,[]);
});
test('без резолвера, без рантайма и на ограниченной ветке доступ закрыт',async()=>{
 const options=[{trusted:false},{version:'163.0'}];
 if(read('api.js').includes('/* @ews:static-helpers */'))options.push({runtime:false});
 for(const opts of options){
  const f=fixture(opts),{api}=f.open();
  assert.equal(await api.sharedSelect(key,'single'),false);
  assert.equal(await api.sharedList(),null);
  assert.equal(await api.sharedLoad(1,1,'x7','',start,end),null);
  assert.equal(await api.sharedCancel(1,1),false);
  assert.equal(await api.sharedClose(),undefined);
  assert.deepEqual(f.lookups,[]);assert.deepEqual(f.calls,[]);
 }
});
test('последние пять функций схемы: только обязательные примитивы',()=>{
 const spec={sharedSelect:['key','mode'],sharedList:[],sharedLoad:['opening','action','left','right','start','end'],
  sharedCancel:['opening','action'],sharedClose:[]};
 const functions=JSON.parse(read('schema.json'))[0].functions;
 assert.deepEqual(functions.slice(-5),Object.entries(spec).map(([name,args])=>({name,type:'function',async:true,
  parameters:args.map(name=>({name,type:['opening','action'].includes(name)?'integer':'string'}))})));
});
test('одинаковые номера в двух контекстах: отмена не затрагивает сравнение',async()=>{
 const f=fixture(),{api:a,destroy}=f.open(),{api:b}=f.open();
 assert.equal(await a.sharedSelect(key,'single'),true);
 assert.equal(await b.sharedList(),null);
 assert.equal(await b.sharedSelect(key,'compare'),true);
 for(const api of [a,b])assert.deepEqual(structuredClone(await api.sharedList()),{opening:1,rows:visible});
 const release=f.hold(),one=a.sharedLoad(1,1,'x7','',start,end),two=b.sharedLoad(1,1,'p3','x7',start,end);
 assert.equal(await a.sharedCancel(1,2),false);
 assert.equal(await a.sharedCancel(1,1),true);
 release();assert.equal(await one,null);
 assert.deepEqual(structuredClone(await two),[result('p3'),result('x7')]);
 const trace=['GetFolder','FindItem','GetFolder'];
 assert.deepEqual(f.calls,['GetFolder',...trace,...trace]);
 assert.deepEqual(structuredClone(await a.sharedLoad(1,2,'x7','',start,end)),result('x7'));
 assert.equal(await a.sharedClose(),undefined);assert.equal(await a.sharedList(),null);
 assert.equal(await a.sharedSelect(key,'single'),true);
 assert.equal((await a.sharedList()).opening,2);
 const resume=f.hold(),pending=a.sharedLoad(2,1,'x7','',start,end);
 destroy();resume();assert.equal(await pending,null);assert.equal(await a.sharedSelect(key,'single'),false);
 assert.ok(await b.sharedList());
 const finish=f.hold(),last=b.sharedLoad(1,2,'x7','p3',start,end);
 f.parent.onShutdown(true);finish();assert.equal(await last,null);
 assert.equal(await b.sharedList(),null);assert.equal(await b.sharedSelect(key,'compare'),false);
 assert.equal(await f.open().api.sharedSelect(key,'single'),false);
 for(const args of f.lookups)assert.deepEqual(args,[key]);
 assert.deepEqual(f.calls,['GetFolder',...trace,...trace,...trace,'GetFolder','GetFolder']);
});
test('неверные параметры не доходят до источника, неудачный выбор закрывает старый',async()=>{
 const f=fixture(),{api}=f.open();
 for(const args of [['a','single'],[key+' ','single'],[key,'all'],[key,'single',f.box],[{key},'compare']])
  assert.equal(await api.sharedSelect(...args),false);
 assert.deepEqual(f.lookups,[]);
 for(const mode of ['single','compare']){
  assert.equal(await api.sharedSelect(key,mode),true);
  const {opening}=await api.sharedList(),right=mode==='single'?'':'p3';
  for(const n of [0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]){
   assert.equal(await api.sharedLoad(opening,n,'x7',right,start,end),null);
   assert.equal(await api.sharedCancel(n,1),false);
  }
  assert.equal(await api.sharedLoad(opening,1,'x7',right?'':'p3',start,end),null);
  assert.equal(await api.sharedLoad(opening,1,'x7',right,start,end,f.box),null);
  assert.equal(await api.sharedLoad(opening,1,'x7',null,start,end),null);
  assert.equal(await api.sharedSelect('a',mode),false);assert.equal(await api.sharedList(),null);
 }
 assert.deepEqual(f.calls,[]);
});
