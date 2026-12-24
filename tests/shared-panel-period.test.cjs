'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const context=vm.createContext({});
for(const name of ['shared-range','shared-panel-ui']){
 vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),context);
}
class Element extends EventTarget{
 focus(){if(!this.disabled){this.ownerDocument.activeElement=this;this.fire('focus');}}
 get disabled(){return this.blocked;}
 set disabled(value){
  this.blocked=value;
  if(value&&this.ownerDocument.activeElement===this){this.ownerDocument.activeElement=null;this.fire('blur');}
 }
 constructor(tag,doc){
  super();this.tag=tag;this.ownerDocument=doc??{createElement:t=>new Element(t,this.ownerDocument)};
  this.attrs={};this.value='';this.replaceChildren();
 }
 get firstChild(){return this.children[0]||null;}
 set innerHTML(_){assert.fail('Ожидался текст');}
 set textContent(value){this.ownerDocument.record?.(this,value);this.replaceChildren();this.text=value;}
 contains(node){return this===node||this.children.some(child=>child.contains(node));}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...children){this.children=children;this.text='';}
 appendChild(child){this.children.push(child);}
 fire(type){this.dispatchEvent(new Event(type));}
}
const rows=[{key:'opaque-A',label:'Отдел'},{key:'opaque-B',label:'Группа'}];
const start='2024-02-01T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const a='2024-02-02T10:00:00.001Z',b='2024-02-29T12:00:00.000Z';
const result={key:rows[0].key,start,end,complete:true,intervals:[[start,a],[b,end]]};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(load,onCancel){
 const root=new Element('div'),calls=[];
 const panel=context.SharedPanelUI.mountPeriod(root,(...args)=>{calls.push(args);return load();},onCancel);
 panel.setCatalog(rows);
 const select=root.children.find(c=>c.tag==='select'),button=root.children.find(c=>c.tag==='button');
 const status=root.children.find(c=>c.getAttribute('role')==='status');
 const dates=root.children.filter(c=>c.tag==='input'&&c.type==='date');
 assert.equal(dates.length,2);
 const names=dates.map(d=>d.getAttribute('aria-label'));
 for(const name of names)assert.match(name,/UTC/);
 assert.notEqual(...names);
 function pick(i){select.selectedIndex=i;select.fire('change');}
 function date(i,value,event='input'){dates[i].value=value;dates[i].fire(event);}
 pick(0);date(0,'2024-02-01');date(1,'2024-02-29','change');
 return {root,panel,calls,pick,date,button,select,dates,notice:status,list:root.children.find(c=>c.tag==='ul'),
  click:()=>button.fire('click'),status:()=>status.textContent};
}

test('включительный февраль UTC, неверная дата и 32 дня; только явный клик',async()=>{
 const f=fixture(()=>result);
 for(const last of ['2024-02-30','2024-03-03','2024-01-31','']){
  f.date(1,last);assert.ok(f.button.disabled);f.click();
 }
 f.date(1,'2024-02-29');assert.equal(f.button.disabled,false);
 assert.deepEqual(f.calls,[]);f.click();await flush();
 assert.deepEqual(f.calls,[[rows[0].key,start,end]]);
 for(const stamp of [start,a,b,end])assert.ok(f.root.textContent.includes(stamp));
 assert.doesNotMatch(f.root.textContent,/opaque/);
});

test('проверка, отказ, сбой и подтверждённое пустое окно различимы',async()=>{
 let reply=()=>null;
 const f=fixture(()=>reply());
 f.click();const pending=f.status();await flush();const denied=f.status();
 reply=()=>{throw Error('private');};f.click();await flush();const error=f.status();
 reply=()=>Promise.reject(Error('private'));f.click();await flush();assert.equal(f.status(),error);
 reply=()=>({...result,intervals:[]});f.click();await flush();
 assert.equal(new Set([pending,denied,error,f.status()]).size,4);
 assert.ok(pending&&denied&&error);assert.doesNotMatch(error,/private/);
 assert.match(f.status(),/нет|пуст/iu);assert.doesNotMatch(f.root.textContent,/свобод/iu);
});

test('отказ целиком при несовпадении, неполноте или некорректных интервалах',async()=>{
 let value=null,reads=0;
 const f=fixture(()=>value);f.click();await flush();const denied=f.status();
 const invalid=[[],[a],[a,b,end],[a,a],[b,a],[a,end],[start,b],
  ['2024-02-10T00:00:00Z',b],['2024-02-10T00:00:00.000+00:00',b],
  [b,'2024-02-30T00:00:00.000Z'],[b,'2024-03-02T00:00:00.000Z']];
 for(const patch of [{key:rows[1].key},{start:a},{end:b},{complete:1},{complete:false},
  {extra:true},{intervals:null},{intervals:Array(1)},{get intervals(){reads++;return []; }},
  {intervals:[[b,end],[start,a]]},{intervals:[['2024-01-31T00:00:00.000Z',a]]},
  ...invalid.map(pair=>({intervals:[[start,a],pair]}))]){
  value=Object.defineProperties({...result},Object.getOwnPropertyDescriptors(patch));
  f.click();await flush();assert.equal(f.status(),denied);assert.ok(!f.root.textContent.includes(a));
 }
 assert.equal(reads,0);
});

test('сброс сразу и защита от позднего ответа даже после возврата к прежнему выбору',async()=>{
 for(const change of [f=>{f.pick(1);f.pick(0);},
  f=>{f.date(0,'2024-02-02');f.date(0,'2024-02-01');},
  f=>{f.date(1,'2024-02-28','change');f.date(1,'2024-02-29','change');},
  f=>f.panel.setCatalog(rows),f=>f.panel.reset(),f=>f.panel.destroy()]){
  let resolve;
  const visible=fixture(()=>result);visible.click();await flush();change(visible);
  assert.ok(!visible.root.textContent.includes(a));
  const f=fixture(()=>new Promise(r=>{resolve=r;}));f.click();change(f);
  const before=f.root.textContent;
  if(!f.root.children.includes(f.button)){f.button.disabled=false;f.click();}
  resolve(result);await flush();assert.equal(f.root.textContent,before);assert.equal(f.calls.length,1);
 }
});

test('поздний сбой не заменяет новый результат',async()=>{
 let reject;
 const f=fixture(()=>reject?result:new Promise((_,r)=>{reject=r;}));
 f.click();f.pick(1);f.pick(0);f.click();await flush();reject(Error());await flush();
 assert.ok(f.root.textContent.includes(a));assert.equal(f.calls.length,2);
});

const changes=[f=>{f.select.selectedIndex=1;},f=>{f.dates[0].value='2024-02-02';},
 f=>{f.dates[1].value='2024-02-28';}];
const replies=[()=>result,()=>null,()=>Promise.reject(Error('private')),()=>({...result,intervals:[]})];

test('тихая смена календаря или даты исключает ответ, отказ и ошибку',async()=>{
 for(const reply of replies)for(const change of changes){
  const f=fixture(reply),ready=f.status();
  f.click();f.select.focus();change(f);await flush();
  assert.equal(f.status(),ready);assert.equal(f.list.textContent,'');
  assert.equal(f.root.ownerDocument.activeElement,f.select);
  assert.ok(f.root.children.some(c=>c.tag==='p'&&c.textContent===rows[f.select.selectedIndex].label));
  assert.equal(f.calls.length,1);
 }
});

test('локальная сверка сохраняет только актуальную выдачу и диагностику',async()=>{
 for(const reply of replies)for(const change of changes){
  const f=fixture(reply),ready=f.status();
  f.click();await flush();const screen=f.root.textContent;
  assert.notEqual(f.status(),ready);assert.equal(f.panel.isLoadCurrent(),false);
  assert.equal(f.root.textContent,screen);change(f);
  assert.equal(f.panel.isLoadCurrent(),false);assert.equal(f.list.textContent,'');
  assert.equal(f.status(),ready);assert.equal(f.calls.length,1);
 }
});

test('поздний ответ не снимает новую загрузку после сверки или повторного клика',async()=>{
 for(const reply of replies)for(const replace of [true,false]){
  const queue=[],f=fixture(()=>new Promise(resolve=>queue.push(resolve)));
  assert.equal(f.panel.isLoadCurrent(),false);f.click();assert.equal(f.panel.isLoadCurrent(),true);
  if(replace){f.select.selectedIndex=1;assert.equal(f.panel.isLoadCurrent(),false);}
  f.click();const key=rows[Number(replace)].key;
  assert.deepEqual(f.calls,[[rows[0].key,start,end],[key,start,end]]);
  queue[0](reply());await flush();assert.equal(f.panel.isLoadCurrent(),true);
  assert.equal(f.status(),'Проверка…');assert.equal(f.list.textContent,'');
  queue[1]({...result,key});await flush();assert.ok(f.list.textContent.includes(a));
  f.dates[1].value='';assert.equal(f.panel.isLoadCurrent(),false);
  assert.ok(f.button.disabled);assert.equal(f.list.textContent,'');assert.match(f.status(),/Укажите период/);
 }
});

test('переход вперёд и обратно с событиями отменяет действие до ответа',async()=>{
 for(const reply of replies){
  const f=fixture(reply),ready=f.status();f.click();
  const [,prev,next]=f.root.children.filter(c=>c.tag==='button');
  next.fire('click');prev.fire('click');assert.equal(f.panel.isLoadCurrent(),false);
  assert.deepEqual(f.dates.map(d=>d.value),['2024-02-01','2024-02-29']);
  await flush();assert.equal(f.status(),ready);assert.equal(f.calls.length,1);
 }
});

test('изменение в focus до отправки требует нового клика',async()=>{
 for(const change of [...changes,f=>{f.pick(1);f.pick(0);}]){
  const f=fixture(()=>null),ready=f.status();
  f.notice.addEventListener('focus',()=>change(f),{once:true});
  f.button.focus();f.click();assert.deepEqual(f.calls,[]);assert.equal(f.status(),ready);
  assert.equal(f.panel.isLoadCurrent(),false);f.click();await flush();assert.equal(f.calls.length,1);
 }
});

test('фокус и объявление периода в обе стороны до границы и обратно',()=>{
 for(const [i,from,mid,edge,until] of [[0,'0001-01-03','0001-01-02','0001-01-01','0001-01-03'],
  [1,'9999-12-28','9999-12-29','9999-12-30','9999-12-30']]){
  const f=fixture(()=>null),doc=f.root.ownerDocument,nav=f.root.children.filter(n=>n.tag==='button').slice(1);
  const move=nav[i],back=nav[1-i];
  f.pick(1);f.date(0,from);f.date(1,from);move.focus();move.fire('click');
  assert.equal(doc.activeElement,move);assert.deepEqual(f.dates.map(n=>n.value),[mid,mid]);
  move.fire('click');assert.ok(doc.activeElement===back);assert.ok(move.disabled&&!back.disabled);
  assert.deepEqual(f.dates.map(n=>n.value),[edge,edge]);
  const live=f.root.children.find(n=>n.getAttribute('aria-live')==='polite');
  assert.ok(live.textContent.includes(edge));assert.match(live.textContent,/UTC/);
  back.fire('click');assert.equal(doc.activeElement,back);assert.ok(live.textContent.includes(mid));
  assert.equal(f.select.selectedIndex,1);assert.equal(f.button.disabled,false);assert.deepEqual(f.calls,[]);
  f.click();assert.deepEqual(f.calls,[[rows[1].key,mid+'T00:00:00.000Z',until+'T00:00:00.000Z']]);
  const outside=doc.createElement('button');outside.focus();move.fire('click');assert.equal(doc.activeElement,outside);
  back.fire('click');move.addEventListener('blur',()=>outside.focus());move.focus();move.fire('click');
  assert.equal(doc.activeElement,outside);assert.equal(f.calls.length,1);
 }
});

test('blur на границе: отзыв или новый выбор исключает устаревшие записи',async()=>{
 for(const [i,day] of [[0,'0001-01-02'],[1,'9999-12-29']])
 for(const external of [false,true])for(const revoke of [true,false]){
  const fresh=[{key:'opaque-C',label:'Новый'}];
  const f=fixture(()=>({...result,key:fresh[0].key,intervals:[]})),doc=f.root.ownerDocument;
  const all=tag=>f.root.children.filter(n=>n.tag===tag);
  const move=all('button')[i+1],outside=doc.createElement('button'),statuses=[],periods=[];
  f.date(0,day);f.date(1,day);
  move.addEventListener('blur',()=>{
   (external?outside:f.select).focus();
   doc.record=(node,value)=>{
    if(node.getAttribute('role')==='status')statuses.push(value);
    if(node.getAttribute('aria-live')==='polite')periods.push(value);
   };
   if(revoke)f.panel.revoke();else f.panel.setCatalog(fresh);
  },{once:true});
  move.focus();move.fire('click');await flush();
  const message=revoke?'Доступ отозван':'Выберите календарь';
  assert.deepEqual(statuses,['',message]);assert.deepEqual(periods,['']);
  assert.equal(f.root.children.find(n=>n.getAttribute('role')==='status'),f.notice);
  assert.equal(f.status(),message);assert.equal(doc.activeElement,external?outside:revoke?f.notice:all('select')[0]);
  assert.equal(f.root.children.find(n=>n.getAttribute('aria-live')==='polite').textContent,'');
  assert.equal(all('ul')[0].children.length,0);assert.equal(f.list.children.length,0);
  assert.ok(all('button').every(n=>n.disabled));assert.deepEqual(f.calls,[]);
  if(revoke)f.panel.setCatalog(fresh);
  const [select]=all('select');select.selectedIndex=0;select.fire('change');
  all('input').forEach((n,j)=>{n.value=j?'2024-02-29':'2024-02-01';n.fire('input');});
  assert.deepEqual(f.calls,[]);all('button')[0].fire('click');await flush();
  assert.deepEqual(f.calls,[[fresh[0].key,start,end]]);
  assert.equal(f.status(),'Подтверждено: в выбранном периоде нет интервалов');
  assert.equal(all('ul')[0].children.length,0);
 }
});

for(const invalid of ['выбор','дата'])test(`blur «Загрузить»: смена каталога, причина — ${invalid}`,async()=>{
 for(const revoke of [true,false])for(const external of [false,true])for(const silent of [false,true]){
  const fresh=[{key:'opaque-C',label:'Новый'}],f=fixture(()=>({...result,key:fresh[0].key}));
  const doc=f.root.ownerDocument,outside=doc.createElement('button'),statuses=[],periods=[];
  const all=tag=>f.root.children.filter(n=>n.tag===tag);
  function prepare(){
   all('select')[0].selectedIndex=0;
   const [first,last]=all('input');
   first.value='2024-01-03';last.value='2024-01-31';last.fire('input');
   all('button')[2].fire('click');
  }
  all('button')[2].fire('click');
  f.button.addEventListener('blur',()=>{
   (external?outside:f.select).focus();
   doc.record=(node,value)=>{
    if(node.getAttribute('role')==='status')statuses.push(value);
    if(node.getAttribute('aria-live')==='polite')periods.push(value);
   };
   if(revoke)f.panel.revoke();else{f.panel.setCatalog(fresh);prepare();}
  },{once:true});
  f.button.focus();
  if(invalid==='выбор')f.select.selectedIndex=-1;else f.dates[1].value='';
  if(silent)f.click();else if(invalid==='выбор')f.select.fire('change');else f.dates[1].fire('input');
  await flush();
  const ready='Нажмите «Загрузить»',period='Период (UTC): 2024-02-01 — 2024-02-29 включительно.';
  assert.deepEqual(statuses,revoke?['','Доступ отозван']:['','Выберите календарь',ready,ready]);
  assert.deepEqual(periods,revoke?['']:['','','',period]);
  assert.equal(f.status(),revoke?'Доступ отозван':ready);
  assert.equal(f.root.children.find(n=>n.getAttribute('aria-live')==='polite').textContent,revoke?'':period);
  assert.equal(doc.activeElement,external?outside:revoke?f.notice:all('select')[0]);
  assert.equal(all('ul')[0].children.length,0);assert.equal(f.list.children.length,0);
  assert.ok(all('button').every(n=>n.disabled===revoke));assert.deepEqual(f.calls,[]);
  if(revoke){f.panel.setCatalog(fresh);prepare();}
  assert.deepEqual(f.calls,[]);all('button')[0].fire('click');await flush();
  assert.deepEqual(f.calls,[[fresh[0].key,start,end]]);assert.ok(all('ul')[0].textContent.includes(a));
 }
});

for(const revoke of [true,false])test(`setCatalog: blur «Загрузить» — ${revoke?'отзыв':'новый каталог'}`,async()=>{
 for(const external of [false,true]){
  const fresh=[{key:'opaque-C',label:'Новый'}],f=fixture(()=>({...result,key:fresh[0].key}));
  const doc=f.root.ownerDocument,outside=doc.createElement('button'),statuses=[],labels=[],periods=[];
  const all=tag=>f.root.children.filter(n=>n.tag===tag);
  function prepare(){
   const [select]=all('select'),[first,last]=all('input');
   first.value='2024-02-01';last.value='2024-02-29';select.selectedIndex=0;select.fire('change');
  }
  f.button.addEventListener('blur',()=>{
   (external?outside:f.select).focus();
   doc.record=(node,value)=>{
    if(node===f.notice)statuses.push(value);
    else if(node.getAttribute('aria-live')==='polite')periods.push(value);
    else if(node.tag==='option'||node.tag==='p')labels.push(value);
   };
   if(revoke)f.panel.revoke();else{f.panel.setCatalog(fresh);prepare();}
  },{once:true});
  f.button.focus();f.panel.setCatalog(rows);await flush();
  assert.deepEqual(statuses,revoke?['Доступ отозван']:['Выберите календарь','Нажмите «Загрузить»']);
  assert.deepEqual(labels,revoke?[]:['Новый','Новый']);assert.deepEqual(periods,revoke?[]:['']);
  const [select]=all('select');
  assert.equal(doc.activeElement,external?outside:revoke?f.notice:select);
  assert.deepEqual(select.children.map(n=>n.textContent),revoke?[]:['Новый']);
  assert.equal(select.selectedIndex,revoke?-1:0);assert.equal(select.disabled,revoke);
  assert.ok(all('button').every(n=>n.disabled===revoke));assert.equal(f.panel.isLoadCurrent(),false);
  f.pick(0);f.click();
  if(revoke){
   prepare();all('button')[0].fire('click');assert.equal(f.status(),'Доступ отозван');
   assert.deepEqual(f.calls,[]);f.panel.setCatalog(fresh);prepare();
  }
  const last=all('input')[1],button=all('button')[0];
  last.value='';last.fire('input');assert.ok(button.disabled);
  last.value='2024-02-29';last.fire('input');assert.equal(button.disabled,false);
  assert.deepEqual(f.calls,[]);button.fire('click');await flush();
  assert.deepEqual(f.calls,[[fresh[0].key,start,end]]);assert.ok(all('ul')[0].textContent.includes(a));
 }
});

test('одна отмена на прерванную загрузку, включая возврат к прежнему выбору и тихую правку',async()=>{
 for(const interrupt of [f=>{f.pick(1);f.pick(0);},f=>{f.date(1,'');f.date(1,'2024-02-29');},
  f=>f.root.children.filter(n=>n.tag==='button')[2].fire('click'),
  ...changes.map(change=>f=>{change(f);f.panel.isLoadCurrent();}),
  f=>f.panel.setCatalog(rows),f=>f.panel.revoke(),f=>f.panel.destroy()]){
  let finish;
  const signals=[],f=fixture(()=>new Promise(resolve=>{finish=resolve;}),(...args)=>signals.push(args));
  f.click();assert.deepEqual(signals,[]);interrupt(f);
  assert.deepEqual(signals,[[]]);assert.equal(f.panel.isLoadCurrent(),false);
  const screen=f.root.textContent;
  finish(result);await flush();assert.equal(f.root.textContent,screen);
  f.panel.destroy();assert.deepEqual(signals,[[]]);
 }
});

test('повторный клик: исключение при отмене и поздний ответ не снимают новую загрузку',async()=>{
 const queue=[],events=[];
 const f=fixture(()=>{events.push('выбор');return new Promise(resolve=>queue.push(resolve));},()=>{
  events.push('отмена');throw Error('private');
 });
 f.click();f.click();assert.deepEqual(events,['выбор','отмена','выбор']);
 queue[0](result);await flush();assert.equal(f.panel.isLoadCurrent(),true);
 f.panel.revoke();queue[1](result);await flush();
 assert.deepEqual(events,['выбор','отмена','выбор','отмена']);assert.equal(f.status(),'Доступ отозван');
});

test('после ответа или исключения отмена не отправляется',async()=>{
 for(const reply of [...replies,()=>{throw Error();}])for(const silent of [false,true]){
  let count=0;
  const f=fixture(reply,()=>count++);f.click();if(silent)changes[0](f);
  await flush();f.pick(1);f.panel.destroy();assert.equal(count,0);
 }
});

test('синхронный отзыв из отмены исключает старые подписи, статус и повторную отправку',async()=>{
 for(const interrupt of [f=>f.click(),f=>f.pick(1),f=>f.panel.setCatalog(rows)]){
  const writes=[],signals=[];
  const f=fixture(()=>result,()=>{
   signals.push(f.panel.isLoadCurrent());f.panel.revoke();
   f.root.ownerDocument.record=(_,value)=>writes.push(value);
  });
  f.click();interrupt(f);await flush();
  assert.deepEqual(signals,[false]);assert.deepEqual(writes,[]);
  assert.equal(f.status(),'Доступ отозван');assert.doesNotMatch(f.root.textContent,/Отдел|Группа/);
  assert.deepEqual(f.calls,[[rows[0].key,start,end]]);
 }
});

test('обычный mount передаёт только ключ и не предоставляет сверку периода',()=>{
 const root=new Element('div'),calls=[];
 const panel=context.SharedPanelUI.mount(root,(...args)=>calls.push(args));
 panel.setCatalog(rows);assert.equal(panel.isLoadCurrent,undefined);
 const select=root.children.find(c=>c.tag==='select');select.selectedIndex=1;select.fire('change');
 root.children.find(c=>c.tag==='button').fire('click');assert.deepEqual(calls,[[rows[1].key]]);
});
