'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','panel-ui','folder-query','folder-response','folder-guard','calendar-query',
 'calendar-response','calendar-union','calendar-read','period-action'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const {SharedPeriodAction,SharedPanelUI,SharedFolderQuery,SharedCalendarQuery}=scope;
const first='2024-02-28',last='2024-02-29',start=first+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const rows=['x7','p3'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
function requests({service,reader,id,gen}){
 const get=[service,reader,gen,SharedFolderQuery.byId(id)];
 return [get,[service,reader,gen,SharedCalendarQuery.byId(id,first,last)],get];
}
function reply(id,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),
   t('ParentFolderId',[],{Id:id}),text('Start',start),text('End',end),text('IsCancelled','false'),
   text('LegacyFreeBusyStatus','Busy')])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(entries=rows){
 const f={calls:[],catalog:{generation:1,rows:structuredClone(entries)},select(i){
  const {key,...binding}=rows[i];this.live=binding;this.proof={...binding,allowed:true};
 }};
 f.select(0);
 const send=op=>async(...args)=>{f.calls.push(args);f.pending?.(f.calls.length);return `<${op}/>`;};
 const parser={parseFromString(xml){
  f.parsed?.(f.calls.length);
  return reply(f.live.id,xml.slice(1,-2));
 }};
 f.choose=SharedPeriodAction.create(()=>f.catalog,{binding:()=>f.live,evidence:()=>f.proof,
  getFolder:send('GetFolder'),findItem:send('FindItem'),parser});
 return f;
}
function element(tag){
 return {tag,ownerDocument:{createElement:element},children:[],attrs:{},
  setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},
  appendChild(n){this.children.push(n);},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,fn){this[k]=fn;},removeEventListener(k){delete this[k];}};
}
test('mountPeriod: только по клику, две разные папки и исключительный конец UTC',async()=>{
 const f=fixture(),root=element('div'),panel=SharedPanelUI.mountPeriod(root,f.choose);
 panel.setCatalog(rows.map(({key})=>({key,label:'Календарь'})));
 const controls=tag=>root.children.filter(n=>n.tag===tag);
 const [select]=controls('select'),[a,b]=controls('input'),[load]=controls('button'),[out]=controls('ul');
 a.value=first;b.value=last;
 const expected=[];
 for(const i of [0,1]){
  f.select(i);select.selectedIndex=i;select.change();a.input();b.input();
  assert.deepEqual(f.calls,expected);assert.equal(out.children.length,0);
  load.click();await new Promise(setImmediate);
  expected.push(...requests(rows[i]));assert.deepEqual(f.calls,expected);
  assert.deepEqual(out.children.map(n=>n.textContent),[`${start} — ${end}`]);
 }
});
test('только результат панели; неизвестный ключ, лишние права и неточное окно не отправляются',async()=>{
 const f=fixture(),key=rows[0].key;
 for(const args of [[rows[0].id,start,end],[rows[0],start,end],[key,start,end,true],
  [key,start,end.slice(0,19)+'Z'],[key,start,start],[key,start,'2024-04-01T00:00:00.000Z'],
  [key,start.replace('00:','01:'),end],[key,start,'2024-02-30T00:00:00.000Z']])
  assert.equal(await f.choose(...args),null);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(structuredClone(await f.choose(key,start,end)),{key,start,end,complete:true,intervals:[[start,end]]});
});
test('ключ не заменяет независимые binding и evidence',async()=>{
 for(const entries of [[rows[0],{...rows[1],key:rows[0].key}],[{...rows[0],allowed:true}]]){
  const f=fixture(entries);assert.equal(await f.choose(rows[0].key,start,end),null);assert.deepEqual(f.calls,[]);
 }
 for(const field of ['live','proof'])for(const k of Object.keys(rows[0]).filter(k=>k!=='key')){
  const f=fixture();f[field][k]=k==='gen'?9:'bad';
  assert.equal(await f.choose(rows[0].key,start,end),null);assert.deepEqual(f.calls,[]);
 }
 const f=fixture();f.proof.allowed=false;
 assert.equal(await f.choose(rows[0].key,start,end),null);assert.deepEqual(f.calls,[]);
});
test('отзыв, замена и A → B → A: точный обрыв на каждом ожидании',async()=>{
 for(const change of [f=>{f.catalog=null;},f=>{f.catalog.rows[0].id='other';},
  f=>{f.catalog={generation:2,rows:[rows[1]]};f.catalog={generation:3,rows};}]){
  for(const stop of [0,1,2,3]){
   const f=fixture();f.pending=n=>{if(n===stop)change(f);};f.pending(0);
   assert.equal(await f.choose(rows[0].key,start,end),null);
   assert.deepEqual(f.calls,requests(rows[0]).slice(0,stop));
  }
 }
});
test('замена после первого guard навсегда отключает старое действие',async()=>{
 const f=fixture(),original=f.catalog;
 f.parsed=n=>{if(n===1)queueMicrotask(()=>{f.catalog={generation:2,rows};});};
 assert.equal(await f.choose(rows[0].key,start,end),null);
 f.catalog=original;
 assert.equal(await f.choose(rows[0].key,start,end),null);
 assert.deepEqual(f.calls,requests(rows[0]).slice(0,1));
});
test('отзыв между завершением read и возвратом действия',async()=>{
 const f=fixture();f.parsed=n=>{if(n===3)queueMicrotask(()=>queueMicrotask(()=>{f.catalog=null;}));};
 assert.equal(await f.choose(rows[0].key,start,end),null);assert.deepEqual(f.calls,requests(rows[0]));
});
