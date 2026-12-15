'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createSharedComparisonScreen,createSharedComparisonSession}=require(require('node:path').resolve('xpi/shared-comparison-screen.js'));
const first='2024-02-28',last='2024-02-29',from=first+'T00:00:00.000Z',to='2024-03-01T00:00:00.000Z';
const Start=last+'T09:00:00.000Z',End=last+'T10:00:00.000Z';
const busy=`Первый\nЗанято (UTC). Остальное неизвестно.\n${Start} — ${End}`;
const empty='Второй\nЗа период событий не получено. Доступность неизвестна.';
const none='Совпадений не найдено. Доступность неизвестна.';
const heading='Одновременная занятость (UTC). Остальное неизвестно.';
function element(tag){
 const events={},attrs={};
 return {tag,attrs,ownerDocument:{createElement:element},value:'',children:[],textContent:'',
  set innerHTML(v){a.fail('HTML');},setAttribute(k,v){attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events[k]=f;},edit(v){this.value=v;events.change();},input(v){this.value=v;events.input();},
  click(){const p=events.click();a.ok(p instanceof Promise);return p;}};
}
function freeze(value){
 if(value&&typeof value==='object'){
  for(const item of Object.values(value))freeze(item);
  Object.freeze(value);
 }
 return value;
}
function fixture(readerSmtp='reader@local.invalid'){
 const root=element('div'),calls=[],state={},pages=[],scope={readerSmtp,gen:1};
 const rows=['Первый','Второй'].map((label,i)=>({label,key:'key'+i,ownerSmtp:`owner${i}@local.invalid`,FolderId:'folder'+i}));
 const handles=rows.map(({ownerSmtp,FolderId})=>({...scope,ownerSmtp,FolderId}));
 const catalogDriver={binding(){state.check?.();return scope;},page(...args){
  calls.push(['page',...args]);const page={...scope,offset:args[1],complete:true,rows:rows.map(r=>({...r}))};
  pages.push(page);return page;
 }};
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 const readDriver={binding:key=>handles[rows.findIndex(r=>r.key===key)],identity(...args){
  calls.push(['identity',...args]);const {ownerSmtp,FolderId}=args[0];return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
 },folder(...args){
  calls.push(['folder',...args]);const {FolderId}=args[0];
  const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.deny===FolderId?'false':'true']]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  calls.push(['calendarView',...args]);const folderId=args[1];
  const intervals=state.intervals?.[folderId]??(folderId==='folder0'?[[Start,End]]:[]);
  const Items=intervals.map(([Start,End],i)=>({CalendarItem:{ItemId:{Id:i?'hidden'+i:'hidden'},ParentFolderId:{Id:folderId},Start,End,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}));
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  const result=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return state.view?.(folderId,result)??result;
 }};
 const entry={label:'Ящик',binding:{...scope},catalogDriver,readDriver};
 const screen=createSharedComparisonScreen(root,entry);
 const [load,x,y,start,end,compare,status,l,r,common,previous,next]=root.children;
 function trace(...expected){a.deepEqual(calls.splice(0),expected);}
 function pair(left='',right='',shared=left&&right?none:''){
  a.deepEqual([l.textContent,r.textContent],[left,right]);
  a.equal(common.textContent,shared);
 }
 const [A,B]=handles.map(h=>{
  const proof=[['identity',h],['folder',h]];
  return [...proof,['calendarView',h,h.FolderId,from,to],...proof];
 });
 async function open(){
  trace();await load.click();trace(['page',scope,0],['page',scope,0]);
  for(const node of [x,y]){
   a.equal(node.value,'');a.deepEqual(node.children.map(o=>o.value),['','0','1']);
   a.deepEqual(node.children.slice(1).map(o=>o.textContent),['Первый','Второй']);
  }
  start.edit(first);end.edit(last);trace();
 }
 async function ready(){await open();x.edit('0');y.edit('1');trace();a.equal(compare.disabled,false);}
 return {root,entry,screen,state,pages,load,x,y,start,end,compare,status,previous,next,trace,pair,A,B,open,ready};
}
test('Фильтры сохраняют исходные индексы, видимую пару и результат',async()=>{
 const {root,open,x,y,compare,previous,next,trace,pair,A,B,screen}=fixture();await open();
 const [left,right]=root.children.slice(12);
 a.deepEqual(root.children.slice(12,14).map(n=>[n.type,n.attrs['aria-label']]),[
  ['search','Фильтр левого календаря'],['search','Фильтр правого календаря']]);
 left.input('  ТоР ');right.edit(' ЕРв ');
 const options=node=>node.children.map(o=>[o.value,o.textContent]);
 const prompt=['','Выберите календарь'];
 a.deepEqual(options(x),[prompt,['1','Второй']]);a.deepEqual(options(y),[prompt,['0','Первый']]);
 x.edit('1');y.edit('0');trace();await compare.click();trace(...B,...A);pair(empty,busy);
 left.edit('Й');right.input('пЕр');pair(empty,busy);trace();
 a.deepEqual([x.value,y.value,compare.disabled,previous.disabled,next.disabled],['1','0',false,false,false]);
 right.input('нет');pair();a.deepEqual(options(y),[prompt]);
 y.edit('0');a.deepEqual([x.value,y.value],['1','']);
 for(const button of [compare,previous,next]){a.equal(button.disabled,true);await button.click();}
 right.edit('');screen.render();a.equal(y.value,'');y.edit('0');pair();trace();
});
for(const side of [0,1])test(`Скрытие выбора ${side} отменяет чтение без повторной публикации`,async()=>{
 const {root,ready,x,y,compare,previous,next,trace,pair,A,B,state,screen}=fixture();await ready();
 const gate=Promise.withResolvers(),entered=Promise.withResolvers(),filter=root.children[12+side];
 state.view=(id,result)=>{if(id==='folder1'){entered.resolve(true);return gate.promise.then(()=>result);}};
 const pending=compare.click();a.equal(await Promise.race([pending,entered.promise]),true);trace(...A,...B.slice(0,3));
 filter.input(side?'Первый':'Второй');pair();a.deepEqual([x.value,y.value],side?['0','']:['','1']);
 for(const button of [compare,previous,next])a.equal(button.disabled,true);
 filter.edit('');const node=side?y:x;a.equal(node.value,'');node.edit(String(side));
 gate.resolve();await pending;screen.render();pair();trace();
});
test('Фильтрация проверяет отзыв каталога даже при вложенном render',async()=>{
 const {root,ready,compare,trace,pair,A,B,state,pages,screen,x,y}=fixture();await ready();
 await compare.click();trace(...A,...B);pair(busy,empty);
 const [left,right]=root.children.slice(12);left.input('пер');
 state.check=()=>{delete state.check;screen.render();pair();pages[1].rows[0].label='Изменено';};
 right.edit('втор');pair();a.deepEqual([left.value,right.value,x.value,y.value],['','','','']);
 a.deepEqual([x.children.length,y.children.length],[1,1]);screen.render();pair();trace();
});
test('Повторная загрузка, перепривязка и отзыв очищают фильтры',async()=>{
 const {root,ready,load,trace,entry,screen}=fixture();await ready();
 const filters=root.children.slice(12,14),page=['page',entry.binding,0];
 for(const n of filters)n.input('й');
 const pending=load.click();for(const n of filters)a.equal(n.value,'');await pending;trace(page,page);
 for(const n of filters)n.edit('й');screen.rebind(entry);
 for(const n of filters){a.equal(n.value,'');a.equal(n.disabled,true);}
 const fresh=root.children.slice(12,14);for(const n of fresh){a.equal(n.value,'');n.input('т');}
 screen.revoke();retired(root.children);trace();
});
test('Разметка, явный выбор и допустимый период',async()=>{
 const {root,load,x,y,start,end,compare,status,open,trace,pair}=fixture();
 a.deepEqual(root.children.map(n=>n.tag),['button','select','select','input','input','button','div','pre','pre','pre','button','button','input','input','pre','input','input','div']);
 a.deepEqual(root.children.slice(10,12).map(n=>[n.type,n.textContent,n.disabled]),[
  ['button','Предыдущий период',true],['button','Следующий период',true]]);
 a.equal(root.children[9].attrs['aria-label'],'Одновременная занятость (UTC)');pair();
 a.equal(load.textContent,'Загрузить каталог');a.equal(compare.textContent,'Сравнить');a.equal(status.attrs.role,'status');
 for(const n of [x,y,start,end])a.ok(n.attrs['aria-label']);
 for(const n of [start,end])a.equal(n.type,'date');
 await open();await compare.click();x.edit('0');await compare.click();y.edit('0');await compare.click();y.edit('1');
 for(const d of ['','2024-02-30','2024-02-27','2024-03-30']){
  end.edit(d);a.equal(compare.disabled,true);await compare.click();trace();pair();
 }
});
test('Точная трасса, повтор, пустой результат и обратный порядок',async()=>{
 const {ready,compare,x,y,trace,pair,A,B,state,screen}=fixture();await ready();
 for(let i=0;i<2;i++){
  const p=compare.click();pair();await p;trace(...A,...B);pair(busy,empty);
 }
 x.edit('1');pair();y.edit('0');screen.render();pair();trace();
 await compare.click();trace(...B,...A);pair(empty,busy);
 state.deny='folder0';await compare.click();trace(...B,...A.slice(0,2));screen.render();pair();
});
test('Вложенный render не возвращает старую пару при повторном чтении',async()=>{
 const {root,ready,compare,screen,state,pair,trace,A,B,load,x,y,entry}=fixture();
 await ready();await compare.click();trace(...A,...B);pair(busy,empty);
 let nested;
 state.check=()=>{delete state.check;screen.render();nested=root.children.slice(7,10).map(n=>n.textContent);};
 await compare.click();a.deepEqual(nested,['','','']);trace(...A,...B);pair(busy,empty);
 const p=load.click();pair();await p;trace(['page',entry.binding,0],['page',entry.binding,0]);
 a.equal(x.value,'');a.equal(y.value,'');screen.render();pair();
});
test('Пересечение объединений: касание, миллисекунды, обратный порядок и отзыв',async()=>{
 const {ready,compare,x,y,state,screen,trace,pair,A,B}=fixture();await ready();
 const t=s=>last+'T09:'+s+'Z';
 const p=t('10:00.001'),q=t('20:00.002'),r=t('30:00.003'),s=t('40:00.004');
 state.intervals={folder0:[[r,End],[Start,q],[p,q]],folder1:[[p,r],[s,End]]};
 const left=busy.replace(End,`${q}\n${r} — ${End}`);
 const right=`Второй\nЗанято (UTC). Остальное неизвестно.\n${p} — ${r}\n${s} — ${End}`;
 const shared=`${heading}\n${p} — ${q}\n${s} — ${End}`;
 await compare.click();trace(...A,...B);pair(left,right,shared);
 x.edit('1');pair();y.edit('0');await compare.click();trace(...B,...A);pair(right,left,shared);
 screen.render();pair(right,left,shared);screen.revoke();pair();screen.render();pair();trace();
});
test('Только касание и два пустых списка не подтверждают доступность',async()=>{
 const {ready,compare,state,trace,pair,A,B}=fixture();await ready();
 state.intervals={folder1:[[End,to]]};
 await compare.click();trace(...A,...B);pair(busy,`Второй\nЗанято (UTC). Остальное неизвестно.\n${End} — ${to}`,none);
 state.intervals={folder0:[],folder1:[]};
 const p=compare.click();pair();await p;trace(...A,...B);pair(empty.replace('Второй','Первый'),empty,none);
});
test('Совпадения по дням: полночь, касание и история публикаций',async()=>{
 const {root,ready,compare,state,screen,trace,A,B,pair,pages}=fixture();await ready();
 const daily=root.children[14],common=root.children[9],writes=[];
 a.equal(daily?.attrs['aria-label'],'Совпадения по дням (UTC)');
 a.equal(daily.textContent,'');
 let value='',summary='',nested=false;
 Object.defineProperty(daily,'textContent',{get(){return value;},set(text){value=text;if(text)writes.push(text);}});
 const s=first+'T23:59:59.123Z',t=last+'T00:00:00.456Z';
 const expected='2024-02-28 23:59:59.123 — 24:00:00.000\n2024-02-29 00:00:00.000 — 00:00:00.456\n2024-02-29 09:00:00.000 — 10:00:00.000';
 state.intervals={folder0:[[Start,End],[from,t]],folder1:[[s,to]]};
 await compare.click();trace(...A,...B);a.equal(daily.textContent,expected);
 root.children[12].input('втор');pair();a.equal(value,'');
 root.children[12].input('');root.children[1].edit('0');
 state.intervals={folder1:[[End,to]]};await compare.click();trace(...A,...B);a.equal(value,'');
 state.intervals={folder1:[[Start,End]]};
 Object.defineProperty(common,'textContent',{get(){return summary;},set(text){
  summary=text;
  if(text&&!nested){nested=true;pages[0].rows[0].label='Отозвано';screen.render();}
 }});
 await compare.click();trace(...A,...B);a.ok(nested);pair();a.equal(value,'');
 screen.render();trace();a.deepEqual(writes,[expected]);
});
test('Вложенный render при записи второго pre отзывает и пересечение',async()=>{
 const {ready,compare,state,screen,root,pages,trace,pair,A,B}=fixture();await ready();
 state.intervals={folder1:[[Start,End]]};
 let value='',nested=false;
 Object.defineProperty(root.children[8],'textContent',{get(){return value;},set(text){
  value=text;
  if(text&&!nested){nested=true;pages[0].rows[0].label='Изменено';screen.render();}
 }});
 await compare.click();a.ok(nested);pair();screen.render();pair();trace(...A,...B);
});
test('Смена периода справа останавливает подтверждение обеих строк',async()=>{
 const {ready,compare,state,end,pair,trace,A,B,screen}=fixture();await ready();
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 state.view=(id,result)=>{if(id==='folder1'){entered.resolve(true);return gate.promise.then(()=>result);}};
 const p=compare.click();a.equal(await Promise.race([p,entered.promise]),true);trace(...A,...B.slice(0,3));pair();
 end.edit(first);end.edit(last);gate.resolve();await p;screen.render();trace();pair();
});
for(const side of [0,1])test(`Отзыв каталога ${side} при вложенном render`,async()=>{
 const {ready,compare,screen,state,pages,pair}=fixture();await ready();await compare.click();pair(busy,empty);
 let nested;
 state.check=()=>{delete state.check;screen.render();nested=true;pages[side].rows[0].label='Изменено';};
 screen.render();a.ok(nested);pair();screen.render();pair();
});
for(const action of ['дата','выбор','отзыв','перепривязка'])test(`Остановка чтения: ${action}`,async()=>{
 const {ready,screen,entry,load,x,end,compare,state,trace,pair,A,B}=fixture();await ready();
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 state.view=(id,result)=>{entered.resolve(true);return gate.promise.then(()=>result);};
 const p=compare.click();a.equal(await Promise.race([p,entered.promise]),true);trace(...A.slice(0,3));
 if(action==='дата')end.edit(first);
 if(action==='выбор')x.edit('');
 if(action==='отзыв')screen.revoke();
 if(action==='перепривязка')screen.rebind(entry);
 gate.resolve();await p;screen.render();trace();pair();delete state.view;
 if(action==='дата'||action==='выбор'){
  end.edit(last);x.edit('0');await compare.click();trace(...A,...B);pair(busy,empty);
 }else{await load.click();await compare.click();trace();pair();}
});

const marchEnd='2024-03-03T00:00:00.000Z';
function march(calls){
 return calls.map(call=>call[0]==='calendarView'?[...call.slice(0,3),to,marchEnd]:call);
}
test('Два дня через 29 февраля туда и обратно без повторной загрузки каталога',async()=>{
 const {ready,root,screen,state,compare,previous,next,start,end,x,y,status,pair,trace,A,B}=fixture();
 await ready();await compare.click();trace(...A,...B);pair(busy,empty);
 const writes=[];
 for(const node of root.children.slice(7,10)){
  let value=node.textContent;
  Object.defineProperty(node,'textContent',{get(){return value;},set(v){value=v;if(v)writes.push(v);}});
 }
 const s='2024-03-01T23:00:00.000Z',t='2024-03-02T01:00:00.000Z';
 state.intervals={folder0:[[s,t]],folder1:[[s,t]]};
 state.view=(id,result)=>freeze({...result,from:to,to:marchEnd});
 let nested=false;
 state.check=()=>{delete state.check;screen.render();pair();nested=true;};
 a.equal(next.disabled,false);
 const pending=next.click();pair();a.deepEqual(writes,[]);
 a.deepEqual([start.value,end.value,x.value,y.value],['2024-03-01','2024-03-02','0','1']);
 await pending;a.ok(nested);trace(...march(A),...march(B));
 const left=busy.replace(Start,s).replace(End,t),right=left.replace('Первый','Второй'),shared=`${heading}\n${s} — ${t}`;
 pair(left,right,shared);a.deepEqual(writes,[left,right,shared]);
 a.equal(status.textContent,'Период (UTC): 2024-03-01 — 2024-03-02 включительно.');
 delete state.view;delete state.intervals;a.equal(previous.disabled,false);
 const back=previous.click();pair();await back;trace(...A,...B);pair(busy,empty);
 a.deepEqual([start.value,end.value,x.value,y.value],[first,last,'0','1']);
});
test('Недопустимая пара, даты и границы переходов не вызывают чтений',async()=>{
 const {open,x,y,start,end,previous,next,trace,pair}=fixture();await open();
 async function check(prevDisabled,nextDisabled){
  const dates=[start.value,end.value];
  a.deepEqual([previous.disabled,next.disabled],[prevDisabled,nextDisabled]);
  if(prevDisabled)await previous.click();
  if(nextDisabled)await next.click();
  a.deepEqual([start.value,end.value],dates);trace();pair();
 }
 await check(true,true);x.edit('0');y.edit('0');await check(true,true);
 y.edit('1');end.edit('2024-02-30');await check(true,true);
 start.edit('0001-01-01');end.edit('0001-01-02');await check(true,false);
 start.edit('9999-12-29');end.edit('9999-12-30');await check(false,true);
});
for(const action of ['назад','дата','выбор','отзыв','перепривязка'])test(`Задержанный переход: ${action}`,async()=>{
 const {ready,screen,entry,root,state,x,end,next,previous,pair,trace,A,B}=fixture();await ready();
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 state.intervals={folder0:[]};
 state.view=(id,result)=>{entered.resolve(true);return gate.promise.then(()=>freeze({...result,from:to,to:marchEnd}));};
 const pending=next.click();a.equal(await Promise.race([pending,entered.promise]),true);
 trace(...march(A).slice(0,3));pair();delete state.view;delete state.intervals;
 if(action==='назад'){await previous.click();trace(...A,...B);pair(busy,empty);}
 if(action==='дата')end.edit('2024-03-01');
 if(action==='выбор')x.edit('1');
 if(action==='отзыв'||action==='перепривязка'){
  const old=root.children;
  if(action==='отзыв')screen.revoke();else screen.rebind(entry);
  retired(old);await next.click();await previous.click();retired(old);
 }
 gate.resolve();await pending;screen.render();trace();
 if(action==='назад')pair(busy,empty);else pair();
});

const leftOnly='Левый: конфликт. Правый: совпадений нет. Доступность неизвестна.';
const both='Левый: конфликт. Правый: конфликт. Доступность неизвестна.';
const neither='Левый: совпадений нет. Правый: совпадений нет. Доступность неизвестна.';
test('Интервал UTC: строгие минуты, обе границы и следующая полночь',async()=>{
 const {root,ready,compare,trace,A,B,pair}=fixture();await ready();
 const [start,end,out]=root.children.slice(15);
 a.deepEqual(root.children.slice(15).map(n=>n.tag),['input','input','div']);
 for(const [node,label] of [[start,'Начало интервала (UTC)'],[end,'Конец интервала (UTC)']]){
  a.deepEqual([node.type,node.step,node.attrs['aria-label']],['datetime-local','60',label]);
 }
 a.equal(out.attrs.role,'status');
 const min=first+'T00:00',max='2024-03-01T00:00',invalid='Укажите интервал внутри периода (UTC).';
 start.input(min);a.equal(out.textContent,'');await compare.click();trace(...A,...B);
 a.equal(out.textContent,invalid);end.edit(max);a.equal(out.textContent,leftOnly);
 for(const v of ['','2024-02-27T23:59',max,last+'T24:00',last+'T09:60',last+'T9:00',min+'Z',min+':00',' '+min]){
  start.edit(v);a.equal(out.textContent,invalid,v);
 }
 start.input(last+'T23:59');
 for(const v of [min,'2024-02-30T00:00','2024-03-01T00:01',max+'Z']){
  end.input(v);a.equal(out.textContent,invalid,v);
 }
 end.input(max);a.equal(out.textContent,neither);end.edit('');start.edit('');a.equal(out.textContent,'');
 pair(busy,empty);trace();
});
test('Интервал по снимку: касания, миллисекунды и независимые конфликты',async()=>{
 const {root,ready,compare,state,trace,A,B,end}=fixture();await ready();
 const [start,finish,out]=root.children.slice(15);
 state.intervals={folder1:[[last+'T09:59:59.999Z',last+'T10:00:00.001Z']]};
 await compare.click();trace(...A,...B);a.equal(out.textContent,'');
 for(const node of root.children.slice(7,9))Object.defineProperty(node,'textContent',{get(){a.fail('чтение DOM');},set(){}});
 function check(x,y,text){start.edit(last+'T'+x);finish.input(last+'T'+y);a.equal(out.textContent,text);trace();}
 check('08:59','09:00',neither);check('09:00','09:01',leftOnly);check('09:59','10:00',both);
 check('10:00','10:01','Левый: совпадений нет. Правый: конфликт. Доступность неизвестна.');
 const pending=compare.click();a.equal(out.textContent,'');await pending;trace(...A,...B);
 check('09:59','10:00',both);root.children[12].input('втор');a.equal(out.textContent,'');
 root.children[12].edit('');root.children[1].edit('0');await compare.click();trace(...A,...B);
 check('09:00','09:01',leftOnly);end.edit(first);a.equal(out.textContent,'');trace();
});
test('Вложенный отзыв в четвёртом pre не публикует интервал',async()=>{
 const {root,ready,compare,state,trace,A,B,screen,pages,pair}=fixture();await ready();
 const [daily,start,end,out]=root.children.slice(14),writes=[];
 start.input(last+'T09:00');end.edit(last+'T10:00');state.intervals={folder1:[[Start,End]]};
 let nested=false;
 Object.defineProperty(out,'textContent',{set(v){if(v)writes.push(v);}});
 Object.defineProperty(daily,'textContent',{set(v){if(v&&!nested){nested=true;pages[0].rows[0].label='Отзыв';screen.render();}}});
 await compare.click();a.ok(nested);screen.render();pair();a.deepEqual(writes,[]);trace(...A,...B);
});

function sessionFixture(){
 const root=element('div'),one=fixture(),two=fixture('other@local.invalid');
 two.entry.label='Другой';
 const entries=[one.entry,two.entry],session=createSharedComparisonSession(root,entries);
 const [mail,host]=root.children;
 async function prepare(box){
  const nodes=host.children.slice();
  a.equal(nodes.length,18);one.trace();two.trace();
  const [load,x,y,start,end,compare]=nodes;
  await load.click();const page=['page',box.entry.binding,0];box.trace(page,page);
  x.edit('0');y.edit('1');start.edit(first);end.edit(last);a.equal(compare.disabled,false);
  return nodes;
 }
 return {root,one,two,entries,session,mail,host,prepare};
}
function retired(nodes){
 for(const field of nodes.slice(0,6))a.equal(field.disabled,true);
 for(const field of nodes.slice(1,5))a.equal(field.value,'');
 a.deepEqual(nodes.slice(7,10).map(n=>n.textContent),['','','']);
 for(const button of nodes.slice(10,14))a.equal(button.disabled,true);
 for(const filter of nodes.slice(12,14))a.equal(filter.value,'');
 a.equal(nodes[14].textContent,'');
 for(const field of nodes.slice(15,17)){a.equal(field.disabled,true);a.equal(field.value,'');}
 a.equal(nodes[17].textContent,'');
}
test('Сеанс: явный выбор А → Б → А, сброс и невалидная замена',async()=>{
 const {root,one,two,entries,session,mail,host,prepare}=sessionFixture();
 a.deepEqual(root.children.map(n=>n.tag),['select','div']);
 a.equal(mail.attrs['aria-label'],'Почтовый ящик');
 a.deepEqual(mail.children.map(n=>[n.value,n.textContent]),[['','Выберите ящик'],['0','Ящик'],['1','Другой']]);
 session.render();a.equal(mail.value,'');a.deepEqual(host.children,[]);
 mail.edit('0');const old=await prepare(one);await old[5].click();one.trace(...one.A,...one.B);
 a.deepEqual(old.slice(7,10).map(n=>n.textContent),[busy,empty,none]);
 old[12].input('пер');old[13].edit('втор');one.trace();
 old[15].edit(last+'T09:00');old[16].input(last+'T10:00');a.equal(old[17].textContent,leftOnly);one.trace();
 mail.edit('1');retired(old);a.deepEqual(host.children.slice(12,14).map(n=>n.value),['','']);const other=await prepare(two);
 mail.edit('0');retired(other);a.notEqual(host.children[0],old[0]);
 await old[0].click();await old[5].click();await other[0].click();one.trace();two.trace();
 mail.edit('');a.deepEqual(host.children,[]);
 mail.edit('1');const previous=host.children.slice();session.rebind([entries[0],entries[0]]);retired(previous);
 mail.edit('0');const [invalid,blank]=root.children;invalid.edit('0');session.render();
 a.equal(invalid.children.length,1);a.deepEqual(blank.children,[]);a.deepEqual(host.children,[]);
 session.rebind(entries);a.deepEqual(root.children[1].children,[]);one.trace();two.trace();
});
test('Сеанс: замена элемента массива необратимо отзывает исходную привязку',async()=>{
 const {entries,one,session,mail,host,prepare}=sessionFixture();
 mail.edit('0');const nodes=await prepare(one);entries[0]={...one.entry};session.render();
 entries[0]=one.entry;await nodes[5].click();mail.edit('');mail.edit('0');
 if(host.children.length)await host.children[0].click();one.trace();
});
for(const action of ['отзыв','смена','перепривязка'])test(`Сеанс: ${action} во время чтения`,async()=>{
 const {entries,one,two,session,mail,host,prepare}=sessionFixture();
 mail.edit('0');const old=await prepare(one),gate=Promise.withResolvers(),entered=Promise.withResolvers();
 one.state.view=(id,result)=>{entered.resolve(true);return gate.promise.then(()=>result);};
 const p=old[5].click();a.equal(await Promise.race([p,entered.promise]),true);one.trace(...one.A.slice(0,3));
 if(action==='отзыв')session.revoke();
 if(action==='перепривязка')session.rebind(entries);
 if(action==='смена'){mail.edit('1');mail.edit('0');}else mail.edit('0');
 retired(old);const fresh=host.children.slice();a.equal(fresh.length,action==='смена'?18:0);
 gate.resolve();await p;session.render();retired(old);a.deepEqual(host.children,fresh);one.trace();two.trace();
});
test('Сеанс: вложенная смена при отзыве имеет приоритет',async()=>{
 const {one,mail,host,prepare}=sessionFixture();mail.edit('0');const old=await prepare(one);
 let nested;
 Object.defineProperty(old[7],'textContent',{set(){mail.edit('0');nested=host.children[0];},get(){return '';}});
 mail.edit('1');retired(old);a.ok(nested);a.equal(host.children[0],nested);await prepare(one);
});

for(const side of [0,1])test(`Отозванный каталог: фильтр ${side} не публикует даже промежуточный список`,async()=>{
 const {root,ready,x,y,compare,trace,A,B,pair,pages}=fixture();await ready();
 await compare.click();trace(...A,...B);pair(busy,empty);
 const published=[];
 for(const node of [x,y]){
  const replace=node.replaceChildren;
  node.replaceChildren=function(...options){published.push(...options.slice(1).map(o=>o.textContent));replace.apply(this,options);};
 }
 pages[1-side].rows[0].label='Отозвано';root.children[12+side].input(side?'втор':'пер');
 a.deepEqual(published,[]);pair();trace();a.deepEqual([x.children.length,y.children.length],[1,1]);
});
