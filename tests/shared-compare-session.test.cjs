'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','calendar-intersection','compare-ui','compare-action','compare-boundary','compare-session'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',a=day+'T10:00:00.000Z',b=day+'T11:00:00.000Z';
const rows=['x7','p3'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const visible=rows.map(({key},i)=>({key,label:`Выбор ${i}`})).reverse();
const trace=rows.flatMap(({service,reader,id,gen},i)=>{
 const get=[i,'GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
 return [get,[i,'FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
});
function reply(id,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),
   t('ParentFolderId',[],{Id:id}),text('Start',a),text('End',b),text('IsCancelled','false'),
   text('LegacyFreeBusyStatus','Busy')])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function element(tag){
 let text='';
 return {tag,ownerDocument:{createElement:element},children:[],attrs:{},
  get firstChild(){return this.children[0];},get textContent(){return text+this.children.map(n=>n.textContent).join('');},
  set textContent(v){text=v;this.children=[];},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},
  appendChild(n){n.parentNode=this;this.children.push(n);},replaceChildren(...nodes){text='';this.children=nodes;},
  addEventListener(k,fn){this[k]=()=>{const result=fn();this.parentNode?.[k]?.();return result;};},
  removeEventListener(k){delete this[k];}};
}
function fixture(stop,entriesForSources=rows){
 const root=element('div'),session=scope.SharedCompareSession.create(root),calls=[];
 let release,arrive;
 const waiting=new Promise(resolve=>{arrive=resolve;});
 const sources=entriesForSources.map(({key,...live},i)=>{
  const send=op=>async(...args)=>{
   calls.push([i,op,...args]);
   if(calls.length===stop)await new Promise(resolve=>{release=resolve;arrive();});
   return `<${op}/>`;
  };
  return {binding:()=>live,evidence:()=>({...live,allowed:true}),getFolder:send('GetFolder'),findItem:send('FindItem'),
   parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
 });
 const open=(labels=visible,entries=rows)=>{
  const catalog={generation:1,rows:entries};
  session.open(catalog,labels,...sources);return catalog;
 };
 const all=tag=>root.children.filter(n=>n.tag===tag);
 function ready(){
  all('select').forEach((n,i)=>{n.selectedIndex=n.children.findIndex(o=>o.textContent===`Выбор ${i}`);n.change();});
  for(const n of all('input')){n.value=day;n.input();}
  const button=all('button')[0];assert.equal(button.disabled,false);return button;
 }
 return {root,session,calls,sources,open,ready,all,waiting,release:()=>release()};
}
function cleared(f){
 assert.doesNotMatch(f.root.textContent,/Выбор|2024-02-29/);
 for(const n of f.all('select')){assert.equal(n.selectedIndex,-1);assert.equal(n.children.length,0);}
 for(const n of f.all('input'))assert.equal(n.value,'');
 for(const n of f.all('button'))assert.ok(n.disabled);
}
test('обратный выбор меняет порядок запросов',async()=>{
 const f=fixture();f.open();const btn=f.ready();
 f.all('select').forEach((n,i)=>{n.selectedIndex=i;n.change();});
 await btn.click();assert.deepEqual(f.calls,[...trace.slice(3),...trace.slice(0,3)]);
});
const third={...rows[0],key:'__proto__',owner:'o2@example.org',id:'Cal&2',gen:9};
const trio=[...rows,third],labels=trio.map(({key})=>({key,label:'Выбор'}));
const get=[2,'GetFolder',third.service,third.reader,third.gen,scope.SharedFolderQuery.byId(third.id)];
const paths=[trace.slice(0,3),trace.slice(3),[get,
 [2,'FindItem',third.service,third.reader,third.gen,scope.SharedCalendarQuery.byId(third.id,day,day)],get]];
function choose(f,left,right){
 f.all('select').forEach((n,i)=>{n.selectedIndex=i?right:left;n.change();});
 for(const n of f.all('input')){n.value=day;n.input();}
 const btn=f.all('button')[0];assert.equal(btn.disabled,false);return btn;
}
test('одинаковые подписи: все перестановки списка и упорядоченные пары',async()=>{
 const orders=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
 for(const order of orders){
  const f=fixture(undefined,trio);f.open(order.map(i=>labels[i]),trio);
  for(const source of f.sources)source.evidence=()=>null;
  for(const [left,right] of orders){
   await choose(f,left,right).click();f.session.recheck();
   assert.deepEqual(f.calls.splice(0),[...paths[order[left]],...paths[order[right]]]);
   assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  }
 }
});
test('пропуск или повтор ключа либо источника закрывает выбор',()=>{
 const f=fixture(undefined,trio),[x,y,z]=f.sources;
 for(const sources of [[x,y],[x,y,undefined],[x,y,y],[x,y,z,{}]]){
  f.session.open({generation:1,rows:trio},labels,...sources);cleared(f);
 }
 f.open(labels.slice(1),trio);cleared(f);
 f.open([labels[0],labels[1],labels[1]],trio);cleared(f);
 f.open(labels,[rows[0],rows[1],rows[1]]);cleared(f);assert.deepEqual(f.calls,[]);
});
test('перепроверка и отзыв в ожидании касаются обоих выбранных, но не третьего',async()=>{
 for(const i of [2,0])for(const stop of [undefined,4]){
  const f=fixture(stop,trio),proof=f.sources[i].evidence();f.sources[i].evidence=()=>proof;
  f.open(labels,trio);const pending=choose(f,2,0).click();
  if(stop)await f.waiting;else await pending;
  f.sources[1].binding().gen++;f.session.recheck();assert.equal(f.all('select').length,2);
  proof.allowed=false;f.session.recheck();cleared(f);
  if(stop){proof.allowed=true;f.release();await pending;cleared(f);}
  assert.deepEqual(f.calls,[...paths[2],...paths[0]].slice(0,stop));
 }
});
test('переход к третьему календарю и обратно не оживляет запрос',async()=>{
 for(const side of [0,1]){
  const f=fixture(4,trio);f.open(labels,trio);const pending=choose(f,2,0).click();await f.waiting;
  const n=f.all('select')[side],before=n.selectedIndex;
  n.selectedIndex=1;n.change();n.selectedIndex=before;n.change();f.release();await pending;
  assert.deepEqual(f.calls,[...paths[2],paths[0][0]]);assert.equal(f.all('ul')[0].textContent,'');
 }
});
test('только явный клик, привязка по ключам, очистка после публикации',async()=>{
 for(const replace of [false,true]){
  const f=fixture();f.open();const old=f.ready();assert.deepEqual(f.calls,[]);
  await old.click();assert.deepEqual(f.calls,trace);assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  const selects=f.all('select'),dates=f.all('input'),list=f.all('ul')[0];
  if(replace)f.open([{key:'other',label:'Чужой'},visible[1]]);else f.session.revoke();
  assert.equal(list.textContent,'');assert.ok(old.disabled);
  for(const n of selects){assert.equal(n.selectedIndex,-1);assert.equal(n.textContent,'');}
  for(const n of dates)assert.equal(n.value,'');
  cleared(f);assert.doesNotMatch(f.root.textContent,/Чужой/);assert.deepEqual(f.calls,trace);
 }
});
test('отзыв и замена в ожидании: старый клик и ответ не затрагивают новое открытие',async()=>{
 for(const revoke of [true,false])for(let stop=1;stop<=6;stop++){
  const f=fixture(stop);f.open();const old=f.ready(),click=old.click,pending=click();await f.waiting;
  if(revoke){f.session.revoke();cleared(f);}
  f.open();assert.equal(f.all('ul')[0].textContent,'');
  for(const n of f.all('select'))assert.equal(n.selectedIndex,-1);
  const next=f.ready();assert.notEqual(next,old);assert.equal(old.click,undefined);
  await click();assert.deepEqual(f.calls,trace.slice(0,stop));
  await next.click();assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  const screen=f.root.textContent;f.release();await pending;
  assert.equal(f.root.textContent,screen);assert.deepEqual(f.calls,[...trace.slice(0,stop),...trace]);
 }
});
test('тихая смена конечной даты останавливает правое чтение после GetFolder',async()=>{
 const f=fixture(4);f.open();const click=f.ready().click();await f.waiting;
 f.all('input')[1].value='2024-03-01';f.release();await click;
 assert.deepEqual(f.calls,trace.slice(0,4));assert.equal(f.all('ul')[0].textContent,'');
});
test('тихая правка любого поля: точный префикс и новый клик с изменённой парой или периодом',async()=>{
 for(let stop=1;stop<=6;stop++)for(const i of [0,1,2,3]){
  const f=fixture(stop,trio);f.open(labels,trio);
  const button=choose(f,0,1),pending=button.click();await f.waiting;
  const pair=[0,1],dates=[day,day];
  if(i<2)f.all('select')[i].selectedIndex=pair[i]=2;
  else f.all('input')[i-2].value=dates[i-2]=i===2?'2024-02-28':'2024-03-01';
  f.release();await pending;
  assert.deepEqual(f.calls,trace.slice(0,stop));
  assert.equal(f.all('ul')[0].textContent,'');assert.equal(button.disabled,false);
  await button.click();
  assert.deepEqual(f.calls.slice(stop),pair.flatMap(j=>{
   const [folder,items]=paths[j];
   return [folder,[...items.slice(0,-1),scope.SharedCalendarQuery.byId(trio[j].id,...dates)],folder];
  }));
  assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
 }
});
test('после публикации сверка убирает старый интервал при тихой смене конечной даты',async()=>{
 const f=fixture();f.open();await f.ready().click();
 assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
 f.all('input')[1].value='2024-03-01';f.session.recheck();
 assert.equal(f.all('ul')[0].textContent,'');assert.deepEqual(f.calls,trace);
 assert.equal(f.all('p').at(-1).textContent,'Нажмите «Загрузить»');
});
test('локальная сверка замечает тихую правку до ответа и не мешает новому клику',async()=>{
 const f=fixture(2);f.open();const button=f.ready(),pending=button.click();await f.waiting;
 const first=f.all('input')[0];first.value='';f.session.recheck();
 assert.match(f.root.textContent,/Укажите период/);assert.ok(button.disabled);
 first.value=day;first.input();await button.click();
 f.release();await pending;
 assert.deepEqual(f.calls,[...trace.slice(0,2),...trace]);
 assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
});
test('возврат конечной даты во время правого GetFolder не возобновляет чтение',async()=>{
 const f=fixture(4);f.open();const pending=f.ready().click();await f.waiting;
 const end=f.all('input').find(n=>n.getAttribute('aria-label')==='Конечная дата');
 end.value='2024-03-01';end.input();end.value=day;end.input();
 f.release();await pending;
 assert.equal(f.all('ul')[0].textContent,'');assert.deepEqual(f.calls,trace.slice(0,4));
});
test('после правки и возврата новая загрузка завершается раньше старой',async()=>{
 for(const name of ['Первый календарь','Второй календарь','Начальная дата','Конечная дата'])
 for(const event of ['change','input']){
  const f=fixture(1);f.open();const button=f.ready(),pending=button.click();await f.waiting;
  const field=f.root.children.find(n=>n.getAttribute('aria-label')===name);
  const key=field.tag==='select'?'selectedIndex':'value',before=field[key];
  field[key]=key==='value'?'2024-03-01':-1;field[event]();field[key]=before;field[event]();
  assert.deepEqual(f.calls,trace.slice(0,1));await button.click();
  assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  const screen=f.root.textContent;f.release();await pending;
  assert.equal(f.root.textContent,screen);assert.deepEqual(f.calls,[trace[0],...trace]);
  f.session.revoke();assert.equal(f.root[event],undefined);
 }
});
test('до первого клика нельзя заменить поколение или снимок даже вместе с привязкой',async()=>{
 for(const generation of [true,false]){
  const f=fixture(),catalog=f.open(visible,rows.map(row=>({...row}))),button=f.ready();
  if(generation)catalog.generation++;
  else{catalog.rows[0].gen++;f.sources[0].binding().gen++;}
  await button.click();assert.deepEqual(f.calls,[]);assert.equal(f.all('ul')[0].textContent,'');
 }
});
test('сохранённое действие прежнего открытия не читает после замены',async()=>{
 const f=fixture(),{mount}=scope.SharedCompareUI;
 let old;
 scope.SharedCompareUI.mount=(root,load)=>{old=load;return mount(root,load);};
 try{f.open();}finally{scope.SharedCompareUI.mount=mount;}
 f.open();const button=f.ready();
 assert.equal(await old('x7','p3',...scope.SharedRange.periodBounds(day,day)),null);
 assert.deepEqual(f.calls,[]);await button.click();assert.deepEqual(f.calls,trace);
});
test('локальная перепроверка после выдачи: смена привязки стирает результат и подписи',async()=>{
 const f=fixture();f.open();const old=f.ready(),click=old.click,list=f.all('ul')[0],labels=f.all('p').slice(0,2);
 await click();assert.equal(list.textContent,`${a} — ${b}`);
 f.sources[0].binding().gen++;
 f.session.recheck();cleared(f);assert.equal(list.textContent,'');
 for(const label of labels)assert.equal(label.textContent,'');
 f.sources[0].binding().gen--;await click();cleared(f);assert.deepEqual(f.calls,trace);
 f.open();await f.ready().click();assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
});
test('перепроверка без чтений: каталог, обе привязки и независимое подтверждение',async()=>{
 for(const i of [0,1])for(const loss of ['catalog','binding','allowed','missing','mismatch','throw']){
  const f=fixture(),source=f.sources[i],live=source.binding(),proof=source.evidence();
  let lost=false;
  source.evidence=()=>{
   if(lost&&loss==='throw')throw Error();
   return lost&&loss==='missing'?null:proof;
  };
  const catalog=f.open();await f.ready().click();const screen=f.root.textContent;
  f.session.recheck();assert.equal(f.root.textContent,screen);assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  lost=true;
  if(loss==='catalog')catalog.generation++;
  if(loss==='binding')live.gen++;
  if(loss==='allowed')proof.allowed=false;
  if(loss==='mismatch')proof.id+='!';
  f.session.recheck();cleared(f);assert.deepEqual(f.calls,trace);
 }
});
test('разовый отказ выбранной стороны до завершения запроса требует нового открытия',async()=>{
 for(const i of [0,1])for(let stop=1;stop<=6;stop++){
  const f=fixture(stop),source=f.sources[i],proof=source.evidence();
  let deny=false;
  source.evidence=()=>{
   if(!deny)return proof;
   deny=false;return {...proof,allowed:false};
  };
  f.open();const click=f.ready().click,pending=click();await f.waiting;
  deny=true;f.release();await pending;
  assert.equal(deny,false);assert.equal(f.all('ul')[0].textContent,'');
  const prefix=trace.slice(0,stop);assert.deepEqual(f.calls,prefix);
  await click();assert.deepEqual(f.calls,prefix);
  f.session.recheck();cleared(f);
  f.open();await f.ready().click();assert.deepEqual(f.calls,[...prefix,...trace]);
  assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
 }
});
test('восстановление до ответа не возвращает доступ после перепроверки',async()=>{
 for(const i of [0,1])for(let stop=1;stop<=6;stop++){
  const f=fixture(stop),proof=f.sources[i].evidence();f.sources[i].evidence=()=>proof;
  f.open();const click=f.ready().click,pending=click();await f.waiting;
  proof.allowed=false;f.session.recheck();cleared(f);
  proof.allowed=true;f.release();await pending;await click();
  cleared(f);assert.deepEqual(f.calls,trace.slice(0,stop));
 }
});
test('локальный отзыв во время правого чтения: поздний ответ не заменяет новый результат',async()=>{
 for(const i of [0,1]){
  const f=fixture(4),proof=f.sources[i].evidence();f.sources[i].evidence=()=>proof;
  f.open();const click=f.ready().click,pending=click();await f.waiting;
  proof.allowed=false;f.session.recheck();cleared(f);proof.allowed=true;
  f.open();await click();await f.ready().click();const screen=f.root.textContent;
  assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
  f.release();await pending;assert.equal(f.root.textContent,screen);
  assert.deepEqual(f.calls,[...trace.slice(0,4),...trace]);
 }
});
function onDisable(button,action){
 let disabled=button.disabled;
 Object.defineProperty(button,'disabled',{
  get(){return disabled;},
  set(value){
   disabled=value;
   if(!value||!action)return;
   const run=action;action=null;run();
  }
 });
}
test('отзыв при отключении старой кнопки отменяет внешнее открытие',async()=>{
 const f=fixture();f.open();const old=f.ready(),click=old.click;
 onDisable(old,()=>f.session.revoke());
 f.open();
 assert.equal(f.root.children.length,0);assert.equal(old.click,undefined);
 await click();assert.equal(f.root.textContent,'');assert.deepEqual(f.calls,[]);
});
for(const outer of ['open','revoke'])test(`вложенное открытие при отключении кнопки в ${outer} сохраняет новую панель`,async()=>{
 const f=fixture();f.open();const old=f.ready(),click=old.click;
 const next=visible.map(({key},i)=>({key,label:`Новый ${i}`}));
 onDisable(old,()=>f.open(next));
 if(outer==='open')f.open();else f.session.revoke();
 assert.deepEqual(['select','input','button','ul'].map(tag=>f.all(tag).length),[2,2,1,1]);
 for(const field of f.all('select'))assert.deepEqual(field.children.map(n=>n.textContent),next.map(n=>n.label));
 const button=choose(f,1,0);assert.notEqual(button,old);assert.equal(old.click,undefined);
 await click();assert.deepEqual(f.calls,[]);
 await button.click();assert.deepEqual(f.calls,trace);
 assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
});
test('синхронная замена из evidence не отзывается старой проверкой',async()=>{
 const f=fixture(),source=f.sources[1],original=source.evidence;
 let replace=false;
 source.evidence=()=>{
  if(!replace)return original();
  source.evidence=original;f.open();return null;
 };
 f.open();await f.ready().click();replace=true;f.session.recheck();
 assert.deepEqual(f.calls,trace);await f.ready().click();assert.equal(f.all('ul')[0].textContent,`${a} — ${b}`);
});
test('нет частичного или неоднозначного соответствия ключей',()=>{
 const f=fixture();
 for(const entries of [rows.slice(1),[rows[0],rows[0]],[...rows,{...rows[0],key:'extra'}]]){
  f.open(visible,entries);cleared(f);
 }
 assert.deepEqual(f.calls,[]);
});
