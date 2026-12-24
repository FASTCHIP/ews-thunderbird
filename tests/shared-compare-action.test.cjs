'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','calendar-intersection','compare-ui','compare-action'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const a=day+'T10:00:00.000Z',b=day+'T11:00:00.000Z',windows=[[start,b],[a,end]];
const rows=['x7','p3'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const args=['x7','p3',start,end];
const trace=rows.flatMap(({service,reader,id,gen},i)=>{
 const get=[i,'GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
 return [get,[i,'FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
});
function reply(id,op,[from,to]){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),
   t('ParentFolderId',[],{Id:id}),text('Start',from),text('End',to),text('IsCancelled','false'),
   text('LegacyFreeBusyStatus','Busy')])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(change={}){
 const entries=[rows[0],{...rows[1],...change}];
 const f={calls:[],catalog:{generation:1,rows:structuredClone(entries)}};
 f.sides=entries.map(({key,...live},i)=>{
  const side={live,proof:{...live,allowed:true}};
  const send=op=>async(...params)=>{
   f.calls.push([i,op,...params]);
   await f.pending?.(f.calls.length);
   return `<${op}/>`;
  };
  side.source={binding:()=>side.live,evidence:()=>side.proof,getFolder:send('GetFolder'),findItem:send('FindItem'),
   parser:{parseFromString(xml){
    f.parsed?.(f.calls.length);
    return reply(live.id,xml.slice(1,-2),windows[i]);
   }}};
  return side;
 });
 f.load=scope.SharedCompareAction.create(()=>f.catalog,...f.sides.map(s=>s.source));
 return f;
}
function element(tag){
 return {tag,ownerDocument:{createElement:element},children:[],attrs:{},
  setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},
  appendChild(n){this.children.push(n);},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,fn){this[k]=fn;},removeEventListener(k){delete this[k];}};
}
test('реальный клик: две последовательные цепочки, только пара и пересечение UTC',async()=>{
 const f=fixture(),root=element('div');
 const ui=scope.SharedCompareUI.mount(root,f.load);
 ui.setCatalog(rows.map(({key})=>({key,label:'Календарь'})));
 const all=tag=>root.children.filter(n=>n.tag===tag);
 all('select').forEach((n,i)=>{n.selectedIndex=i;n.change();});
 for(const n of all('input')){n.value=day;n.input();}
 const [button]=all('button'),[out]=all('ul');
 assert.deepEqual(f.calls,[]);assert.equal(button.disabled,false);
 await button.click();
 assert.deepEqual(f.calls,trace);
 assert.deepEqual(out.children.map(n=>n.textContent),[`${a} — ${b}`]);
 assert.deepEqual(structuredClone(await f.load(...args)),rows.map(({key},i)=>({key,start,end,complete:true,intervals:[windows[i]]})));
 f.sides[1].proof.allowed=false;
 await button.click();assert.deepEqual(out.children,[]);assert.deepEqual(f.calls,[...trace,...trace]);
});
test('обе стороны проверяются до первого запроса',async()=>{
 for(const change of [{reader:'other@example.org'},{service:'https://other.example/'},{id:rows[0].id},{key:rows[0].key}]){
  const f=fixture(change);assert.equal(await f.load(...args),null);assert.deepEqual(f.calls,[]);
 }
 const f=fixture();
 for(const bad of [['x7','x7',start,end],['x7','unknown',start,end],['p3','x7',start,end],
  [...args,true],['x7','p3',start,start]])assert.equal(await f.load(...bad),null);
 assert.deepEqual(f.calls,[]);
});
test('отзыв любой привязки или доказательства во время ожидания обрывает пару',async()=>{
 for(const i of [0,1])for(const field of ['live','proof'])for(let stop=0;stop<=6;stop++){
  const f=fixture(),revoke=()=>{f.sides[i][field].gen++;};
  if(!stop)revoke();
  f.pending=n=>{if(n===stop)queueMicrotask(revoke);};
  assert.equal(await f.load(...args),null);assert.deepEqual(f.calls,trace.slice(0,stop));
 }
});
test('отзыв слева после завершения правого действия, до возврата пары',async()=>{
 const f=fixture();
 f.parsed=n=>{
  if(n===6)queueMicrotask(()=>queueMicrotask(()=>queueMicrotask(()=>{f.sides[0].proof=null;})));
 };
 assert.equal(await f.load(...args),null);assert.deepEqual(f.calls,trace);
});
test('сбой запроса не выдаёт часть и не запускает следующий',async()=>{
 for(let stop=1;stop<=6;stop++){
  const f=fixture();f.pending=n=>{if(n===stop)throw Error('private');};
  assert.equal(await f.load(...args),null);assert.deepEqual(f.calls,trace.slice(0,stop));
 }
});
test('изменение каталога и A → B → A навсегда отключают старую пару',async()=>{
 for(const change of [f=>{f.catalog.rows.reverse();},f=>{f.catalog={generation:2,rows:[]};f.catalog={generation:3,rows};}]){
  for(const stop of [0,2,4,6]){
   const f=fixture();f.pending=n=>{if(n===stop)change(f);};f.pending(0);
   assert.equal(await f.load(...args),null);
   f.catalog={generation:1,rows};assert.equal(await f.load(...args),null);
   assert.deepEqual(f.calls,trace.slice(0,stop));
  }
 }
});
