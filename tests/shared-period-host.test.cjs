'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','period-boundary','compare-boundary',
 'period-port','panel-ui','period-page','period-host'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const from=day+'T09:00:00.000Z',to=day+'T10:00:00.000Z';
const single=['x7',start,end],pair=['p3',...single];
const visible=[{key:'x7',label:'Анна'},{key:'p3',label:'Борис'}];
const trace=i=>['GetFolder','FindItem','GetFolder'].map(op=>[i,op]);
const both=[...trace(1),...trace(0)];
const result=key=>({key,start,end,complete:true,intervals:[[from,to]]});
function reply(id,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[
   t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),t('ParentFolderId',[],{Id:id}),
   text('Start',from),text('End',to),text('IsCancelled','false'),text('LegacyFreeBusyStatus','Busy')
  ])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const f={calls:[],signals:[]};
 const {host,page}=scope.SharedPeriodHost.create((...args)=>{f.signals.push(args);f.close?.();});
 const rows=visible.map(({key},i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
  reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7}));
 const sources=rows.map(({key,...live},i)=>{
  const send=op=>async()=>{
   f.calls.push([i,op]);await f.pause?.(f.calls.length);return `<${op}/>`;
  };
  return {binding:()=>live,evidence:()=>({...live,allowed:i!==f.denied}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
 });
 f.catalog={generation:1,rows};
 f.open=(mode,labels=visible)=>host.open(mode,f.catalog,labels,...sources);
 f.other=()=>{
  const rows=f.catalog.rows.map(row=>({...row,reader:'other@example.org'}));
  return host.open('single',{generation:1,rows},visible,...rows.map(({key,...live},i)=>({
   ...sources[i],binding:()=>live,evidence:()=>({...live,allowed:true})
  })));
 };
 f.list=()=>structuredClone(page.list());
 f.hold=async(step,...args)=>{
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;});
  f.pause=n=>{if(n===step)return new Promise(resolve=>{release=resolve;signal(true);});};
  const pending=page.load(...args);
  assert.equal(await Promise.race([started,pending.then(()=>false)]),true);
  return ()=>{release();return pending;};
 };
 return Object.assign(f,{host,page});
}
test('закрыто по умолчанию; только владелец открывает и сверяет каталог',async()=>{
 const f=fixture(),{host,page}=f;
 assert.deepEqual(Reflect.ownKeys(page).sort(),['cancel','list','load']);assert.ok(Object.isFrozen(page));
 assert.equal(f.list(),null);assert.equal(host.check(),false);
 assert.equal(await page.load(1,1,...single),null);assert.equal(page.cancel(1,1),false);
 assert.equal(f.open('single'),true);const {opening,rows}=f.list();rows[0].label='?';
 assert.ok(Number.isSafeInteger(opening)&&opening>0);assert.deepEqual(f.list(),{opening,rows:visible});
 assert.equal(host.check(),true);assert.equal(f.open('unknown'),false);assert.equal(f.list(),null);
 assert.equal(f.open('compare',[visible[0],{key:'p3',label:'Cal&0'}]),false);
 assert.equal(f.list(),null);assert.deepEqual(f.signals,[[]]);assert.deepEqual(f.calls,[]);
});
test('смена режима и возврат А → Б → А: старые команды не затрагивают новое действие',async()=>{
 const f=fixture(),{page}=f;
 f.open('single');const a=f.list().opening,old=await f.hold(1,a,1,...single);
 f.open('compare');const b=f.list().opening;assert.ok(b>a);
 const fresh=await f.hold(2,b,1,...pair);
 assert.equal(page.cancel(a,1),false);assert.equal(await page.load(a,9,...pair),null);
 assert.equal(await old(),null);assert.deepEqual(structuredClone(await fresh()),pair.slice(0,2).map(result));
 f.open('single');const c=f.list().opening;assert.ok(c>b);
 for(const o of [a,b])assert.equal(await page.load(o,10,...single),null);
 assert.deepEqual(structuredClone(await page.load(c,1,...single)),result('x7'));
 f.host.close();f.host.close();assert.equal(f.list(),null);assert.deepEqual(f.signals,[[],[],[]]);
 assert.deepEqual(f.calls,[[0,'GetFolder'],...both,...trace(0)]);
});
test('ящики А → Б → А при одинаковых ключах, поколении и режиме',async()=>{
 const f=fixture();f.open('single');const a=f.list().opening,finish=await f.hold(1,a,1,...single);
 assert.equal(f.other(),true);const b=f.list().opening;
 assert.equal(f.open('single'),true);const c=f.list().opening;
 assert.ok(a<b&&b<c);assert.equal(await finish(),null);
 for(const o of [a,b])assert.equal(await f.page.load(o,2,...single),null);
 assert.deepEqual(f.list(),{opening:c,rows:visible});assert.deepEqual(f.signals,[[],[]]);
 assert.deepEqual(f.calls,[[0,'GetFolder']]);
});
test('смена поколения отзывает старое открытие; отмена не отзывает новое',async()=>{
 const f=fixture();f.open('single');const a=f.list().opening;
 f.catalog.generation++;assert.equal(f.list(),null);assert.deepEqual(f.signals,[[]]);
 f.catalog.generation--;assert.equal(f.list(),null);f.open('single');const b=f.list().opening;
 assert.ok(b>a);const finish=await f.hold(1,b,1,...single);
 assert.equal(f.page.cancel(a,1),false);assert.equal(f.page.cancel(b,1),true);
 assert.equal(await finish(),null);assert.equal(f.host.check(),true);
 assert.deepEqual(f.signals,[[]]);assert.deepEqual(f.calls,[[0,'GetFolder']]);
});
for(const check of [true,false])test(`отзыв слева при чтении справа: ${check?'сверка':'завершение запроса'}`,async()=>{
 const f=fixture();f.open('compare');const o=f.list().opening,finish=await f.hold(4,o,1,...pair);
 f.denied=1;
 if(check){assert.equal(f.host.check(),false);assert.deepEqual(f.signals,[[]]);f.denied=null;}
 assert.equal(await finish(),null);assert.deepEqual(f.signals,[[]]);assert.equal(f.list(),null);
 assert.deepEqual(f.calls,both.slice(0,4));
});
test('сверка после ответа пары отзывает обе строки без повторного чтения',async()=>{
 const f=fixture();f.open('compare');const o=f.list().opening;
 assert.deepEqual(structuredClone(await f.page.load(o,1,...pair)),pair.slice(0,2).map(result));
 assert.equal(f.host.check(),true);f.denied=0;assert.equal(f.host.check(),false);
 f.denied=null;assert.equal(f.host.check(),false);assert.equal(await f.page.load(o,2,...pair),null);
 assert.deepEqual(f.signals,[[]]);assert.deepEqual(f.calls,both);
});
class Element extends EventTarget{
 constructor(tag,doc){
  super();this.tag=tag;this.ownerDocument=doc??{createElement:t=>new Element(t,this.ownerDocument)};
  this.attrs={};this.value='';this.replaceChildren();
 }
 set textContent(value){this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...children){this.children=children;this.text='';}
 appendChild(child){this.children.push(child);}
 fire(type){this.dispatchEvent(new Event(type));}
}
test('сигнал вызывает close одиночной панели после показа интервала',async()=>{
 const f=fixture(),root=new Element('div'),get=tag=>root.children.find(c=>c.tag===tag);
 const view=scope.SharedPeriodPage.mount(root,f.page);f.close=view.close;
 f.open('single');assert.equal(await view.refresh(),true);
 const select=get('select');select.selectedIndex=0;select.fire('change');
 for(const date of root.children.filter(c=>c.tag==='input')){date.value=day;date.fire('input');}
 assert.deepEqual(f.calls,[]);get('button').fire('click');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(get('ul').textContent,`${from} — ${to}`);assert.deepEqual(f.signals,[]);
 f.denied=0;assert.equal(f.host.check(),false);assert.deepEqual(f.signals,[[]]);
 assert.equal(get('select').children.length,0);assert.equal(get('ul').textContent,'');
 assert.deepEqual(f.calls,trace(0));
});
