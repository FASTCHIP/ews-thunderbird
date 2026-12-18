'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const calendars=['a','b'].map(key=>({key,mail:key+'@example.invalid'})),owner=calendars[0].mail;
const fields=['subject','location','time','days'],labels=['Тема','Место','Время','Даты'];
const items=fields.map((field,i)=>({field,id:'private-'+field,at:Date.UTC(2031,4,10+i),extra:'secret'}));
const busyItem={field:'busy',id:'private-busy',at:Date.UTC(2031,4,15)};
const reminderItem={field:'reminder',id:'private-reminder',at:Date.UTC(2031,4,16)};
const sensitivityItem={field:'sensitivity',id:'private-sensitivity',at:Date.UTC(2031,4,17)};
const categoriesItem={field:'categories',id:'private-categories',at:Date.UTC(2031,4,18)};
const detailsItem={field:'details',id:'private-details',at:Date.UTC(2031,4,19)};
async function page(withBusy=false,withReminder=false,withSensitivity=false,missing){
 const e={},calls=[],close=[];
 function element(){return {value:'',textContent:'',children:[],dataset:{},append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars}),personalEditPending(...args){calls.push(args);return {owner,items};},
  personalDeletePending:()=>({owner,items:[items[0]]}),personalDeleteReconcile:()=>({owner,state:'unchanged',verified:false})};
 for(const name of ['Subject','Location','Time','Days'])api['personal'+name+'Reconcile']=(...args)=>{
  calls.push([name,...args]);return {owner,verified:false,state:'target-present',extra:'secret'};
 };
 if(withSensitivity)api.personalSensitivityReconcile=(...args)=>{calls.push(['Sensitivity',...args]);return {owner,verified:false,state:'changed'};};
 if(withReminder)api.personalReminderReconcile=(...args)=>{calls.push(['Reminder',...args]);return {owner,verified:false,state:'unchanged'};};
 if(withBusy)api.personalBusyReconcile=(...args)=>{calls.push(['Busy',...args]);return {owner,verified:false,state:'changed'};};
 if(missing){
  api.personalDetailsReconcile=(...args)=>{calls.push(['Details',...args]);return {owner,verified:false,state:'changed'};};
  api.personalCategoriesReconcile=(...args)=>{calls.push(['Categories',...args]);return {owner,verified:false,state:'changed'};};
  delete api['personal'+missing+'Reconcile'];
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}}};
 await vm.runInNewContext(js,context);
 const change=key=>{e.owner.value=key;return e.owner.onchange();};await change('a');await e.tabPersonal.onclick();
 const {pEditRecovery:box,pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:check,pEditPendingStatus:status,pEditPendingClear:clear}=e;
 assert.ok(box);assert.equal(box.hidden,false);assert.deepEqual(calls,[]);
 function select(i=1){choice.value=choice.children[i].value;choice.onchange();assert.equal(check.disabled,false);}
 return {api,e,list,choice,check,status,clear,select,calls,change,mode:context.applyWriteMode,hide:()=>close.forEach(fn=>fn())};
}
test('Подписанная секция, явный выбор поля, без утечки данных и изменения карточки',async()=>{
 const section=html.match(/<section id="pEditRecovery"[\s\S]*?<\/section>/)?.[0]||'';
 assert.match(section,/aria-labelledby="pEditRecoveryTitle"/);assert.match(section,/<label for="pEditPendingChoice"/);
 for(const suffix of ['List','Check','Clear'])assert.match(section,new RegExp(`<button id="pEditPending${suffix}" type="button">[^<]+</button>`));
 assert.match(section,/id="pEditPendingStatus" role="status"/);
 const p=await page();p.e.pSubject.value='Черновик';p.e.pCandidate.value='Карточка';
 await p.e.pPendingList.onclick();await p.list.onclick();assert.equal(p.check.disabled,true);
 assert.equal(p.choice.children.length,5);assert.doesNotMatch(JSON.stringify(p.choice.children),/private|secret|example/);
 for(const [i,item] of items.entries()){
  const option=p.choice.children[i+1];assert.equal(option.textContent,`${i+1}. ${labels[i]} — ${new Date(item.at).toLocaleString('ru-RU')}`);
  p.choice.value=option.value;await p.check.onclick();assert.equal(p.calls.length,i+1);
  p.select(i+1);await p.check.onclick();assert.match(p.status.textContent,/совпада.*не подтвержд/i);assert.doesNotMatch(p.status.textContent,/private|secret|example/);
 }
 assert.deepEqual(p.calls,[['a'],['Subject','a','private-subject'],['Location','a','private-location'],['Time','a','private-time'],['Days','a','private-days']]);
 p.clear.onclick();assert.equal(p.e.pPendingChoice.children.length,2);assert.equal(p.e.pSubject.value,'Черновик');assert.equal(p.e.pCandidate.value,'Карточка');
});
test('Без сверки занятости смешанный список сохраняет четыре прежних поля, неизвестное поле запрещено',async()=>{
 const p=await page();p.api.personalEditPending=()=>({owner,items:[busyItem,...items]});await p.list.onclick();
 assert.match(p.status.textContent,/Доступно для сверки: 4. Сверка занятости недоступна/);
 assert.equal(p.choice.children.length,5);
 for(const [i,item] of items.entries()){p.select(i+1);await p.check.onclick();assert.equal(p.calls[i][2],item.id);}
 p.api.personalEditPending=()=>({owner,items:[busyItem]});await p.list.onclick();
 assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Есть неподтверждённые изменения. Сверка занятости недоступна/);
 p.api.personalEditPending=()=>({owner,items:[...items,{...busyItem,field:'other'}]});await p.list.onclick();
 assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Не удалось/);
});
test('Недоступные сверки не скрывают другие поля и не означают пустой журнал',async()=>{
 for(const [busy,reminder] of [[true,false],[false,true],[false,false]]){
  const p=await page(busy,reminder),extra=[busyItem,reminderItem];
  const available=[...items,...extra.filter((_,i)=>i?reminder:busy)];
  p.api.personalEditPending=()=>({owner,items:[...items,...extra]});await p.list.onclick();
  assert.equal(p.choice.children.length,available.length+1);
  for(const [i,item] of available.entries()){p.select(i+1);await p.check.onclick();assert.equal(p.calls[i][2],item.id);}
  p.api.personalEditPending=()=>({owner,items:extra.filter(item=>!available.includes(item))});await p.list.onclick();
  assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Есть неподтверждённые изменения/);
  if(!reminder)assert.match(p.status.textContent,/Сверка напоминания недоступна/);
  if(!busy)assert.match(p.status.textContent,/Сверка занятости недоступна/);
  p.api.personalEditPending=()=>({owner,items:[...extra,{...items[0],field:'unknown'}]});await p.list.onclick();
  assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Не удалось/);
 }
});
test('Конфиденциальность и прежние поля доступны независимо от других необязательных сверок',async()=>{
 for(const busy of [false,true])for(const reminder of [false,true])for(const sensitivity of [false,true]){
  const p=await page(busy,reminder,sensitivity),extra=[busyItem,reminderItem,sensitivityItem];
  const available=[...items,...extra.filter((_,i)=>[busy,reminder,sensitivity][i])];
  p.api.personalEditPending=()=>({owner,items:[...items,...extra]});await p.list.onclick();
  assert.equal(p.choice.children.length,available.length+1);
  for(const [i,item] of available.entries()){p.select(i+1);await p.check.onclick();assert.equal(p.calls[i][2],item.id);}
  if(!sensitivity){
   p.api.personalEditPending=()=>({owner,items:[sensitivityItem]});await p.list.onclick();
   assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Есть неподтверждённые изменения. Сверка конфиденциальности недоступна/);
  }
  p.api.personalEditPending=()=>({owner,items:[...extra,{...items[0],field:'unknown'}]});await p.list.onclick();
  assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Не удалось/);
 }
});
test('Отсутствие любой одной сверки не скрывает остальные поля и не означает пустой журнал',async()=>{
 const all=[categoriesItem,...items,busyItem,reminderItem,sensitivityItem,detailsItem];
 for(const absent of all){
  const p=await page(true,true,true,absent.field[0].toUpperCase()+absent.field.slice(1));
  p.api.personalEditPending=()=>({owner,items:all});await p.list.onclick();
  assert.equal(p.choice.children.length,all.length);
  for(const [i,item] of all.filter(v=>v!==absent).entries()){p.select(i+1);await p.check.onclick();assert.equal(p.calls[i][2],item.id);}
  p.api.personalEditPending=()=>({owner,items:[absent]});await p.list.onclick();
  assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Есть неподтверждённые изменения. Сверка .* недоступна/);
  if(absent===categoriesItem)assert.match(p.status.textContent,/Сверка категорий недоступна/);
  if(absent===detailsItem)assert.match(p.status.textContent,/Сверка темы и места недоступна/);
  p.api.personalEditPending=()=>({owner,items:[...all,{...absent,id:'other',field:'unknown'}]});await p.list.onclick();
  assert.equal(p.choice.children.length,0);assert.match(p.status.textContent,/Не удалось/);
 }
});
test('Тема, место и время: смешанный список, отсутствие метода и одна сверка без повтора',async()=>{
 const p=await page(),schedule={field:'schedule',id:'private-schedule',at:Date.UTC(2031,4,20)};
 p.api.personalEditPending=()=>({owner,items:[schedule]});await p.list.onclick();
 assert.equal(p.status.textContent,'Есть неподтверждённые изменения. Сверка темы, места и времени недоступна. Изменение не подтверждено. Повторной записи не было.');
 assert.ok(p.choice.disabled&&p.check.disabled);assert.deepEqual(p.calls,[]);
 p.api.personalEditPending=()=>({owner,items:[schedule,items[0]]});await p.list.onclick();
 assert.match(p.status.textContent,/Доступно для сверки: 1. Сверка темы, места и времени недоступна/);
 p.select();await p.check.onclick();assert.deepEqual(p.calls,[['Subject','a','private-subject']]);
 const gate=Promise.withResolvers();p.api.personalScheduleReconcile=(...args)=>{p.calls.push(args);return gate.promise;};
 p.api.personalScheduleConfirm=()=>p.calls.push('повтор');await p.list.onclick();assert.equal(p.choice.children.length,3);
 assert.match(p.choice.children[1].textContent,/^1\. Тема, место и время — /);assert.doesNotMatch(JSON.stringify(p.choice.children),/private/);
 p.select();const run=p.check.onclick,first=run();await run();gate.resolve({owner,verified:false,state:'target-present'});await first;
 assert.deepEqual(p.calls,[['Subject','a','private-subject'],['a','private-schedule']]);
 assert.equal(p.status.textContent,'Тема, место и время совпадают с запрошенными. Изменение не подтверждено. Повторной записи не было.');
});
const pair={field:'schedulePair',id:'private-pair',at:Date.UTC(2031,4,21)};
const triple={field:'schedule',id:'private-triple',at:Date.UTC(2031,4,20)};
const note=' Изменение не подтверждено. Повторной записи не было.';
test('Время и тема или место: отдельная сверка пары, с тройкой и без неё',async()=>{
 const warning=' Сверка времени и темы или места недоступна.';
 for(const mixed of [false,true])for(const available of [false,true]){
  const p=await page(),expected=[],result={owner,state:'target-present',verified:false};
  p.api.personalEditPending=()=>({owner,items:mixed?[pair,triple]:[pair]});
  p.api.personalScheduleReconcile=(...args)=>{p.calls.push(['schedule',...args]);return result;};
  if(available)p.api.personalSchedulePairReconcile=(...args)=>{p.calls.push(['schedulePair',...args]);return result;};
  p.api.personalSchedulePairConfirm=p.api.personalScheduleConfirm=()=>p.calls.push('повтор');
  await p.list.onclick();
  const status=available?(mixed?'Неподтверждённых изменений: 2.':'Неподтверждённых изменений: 1.'):
   (mixed?'Доступно для сверки: 1.':'Есть неподтверждённые изменения.')+warning;
  assert.equal(p.status.textContent,status+note);
  const options=[];
  if(available)options.push(`1. Время и тема или место — ${new Date(pair.at).toLocaleString('ru-RU')}`);
  if(mixed)options.push(`${available?2:1}. Тема, место и время — ${new Date(triple.at).toLocaleString('ru-RU')}`);
  if(options.length)options.unshift('Выберите попытку');
  assert.deepEqual(p.choice.children.map(o=>o.textContent),options);
  assert.doesNotMatch(JSON.stringify(p.choice.children),/private/);
  assert.equal(p.choice.disabled,!options.length);assert.equal(p.check.disabled,true);assert.deepEqual(p.calls,[]);
  if(available){
   p.select();assert.deepEqual(p.calls,[]);await p.check.onclick();expected.push(['schedulePair','a',pair.id]);
   assert.equal(p.status.textContent,'Итоговые значения совпадают с запрошенными.'+note);
  }
  if(mixed){
   p.select(available?2:1);await p.check.onclick();expected.push(['schedule','a',triple.id]);
   assert.equal(p.status.textContent,'Тема, место и время совпадают с запрошенными.'+note);
  }
  assert.deepEqual(p.calls,expected);
 }
});
test('Сверка пары: двойной клик, устаревшие действия и поздний ответ после смены ящика',async()=>{
 const p=await page(),gate=Promise.withResolvers();
 p.api.personalEditPending=(...args)=>{p.calls.push(args);return {owner,items:[pair]};};
 p.api.personalSchedulePairReconcile=(...args)=>{p.calls.push(args);return gate.promise;};
 await p.list.onclick();p.select();
 const stale=p.check.onclick;await p.list.onclick();p.select();await stale();
 assert.deepEqual(p.calls,[['a'],['a']]);
 const run=p.check.onclick,load=p.list.onclick,first=run();await p.check.onclick();await run();
 assert.equal(p.status.textContent,'Сверяем исходное событие…');
 await p.change('b');await run();await load();
 gate.resolve({owner,verified:false,state:'target-present'});await first;await run();
 assert.deepEqual(p.calls,[['a'],['a'],['a',pair.id]]);
 assert.equal(p.status.textContent,'');assert.equal(p.choice.children.length,0);assert.ok(p.check.disabled);
});
test('Смена ящика отменяет выбор темы и места и отсекает позднюю сверку',async()=>{
 const p=await page(false,false,false,'Subject'),gate=Promise.withResolvers();
 p.api.personalEditPending=()=>({owner,items:[items[0],detailsItem]});await p.list.onclick();
 assert.match(p.status.textContent,/Доступно для сверки: 1. Сверка темы недоступна/);p.select();
 p.api.personalDetailsReconcile=(...args)=>{p.calls.push(args);return gate.promise;};
 const run=p.check.onclick,first=run();await p.change('b');await run();gate.resolve({owner,verified:false,state:'changed'});await first;
 assert.deepEqual(p.calls,[['a','private-details']]);assert.equal(p.choice.children.length,0);assert.equal(p.status.textContent,'');assert.ok(p.check.disabled);
});
test('Смена ящика отменяет выбор категорий и отсекает позднюю сверку',async()=>{
 const p=await page(false,false,false,'Busy'),gate=Promise.withResolvers();
 p.api.personalEditPending=()=>({owner,items:[categoriesItem]});await p.list.onclick();p.select();
 p.api.personalCategoriesReconcile=(...args)=>{p.calls.push(args);return gate.promise;};
 const run=p.check.onclick,first=run();await p.change('b');await run();gate.resolve({owner,verified:false,state:'changed'});await first;
 assert.deepEqual(p.calls,[['a','private-categories']]);assert.equal(p.choice.children.length,0);assert.equal(p.status.textContent,'');assert.ok(p.check.disabled);
});
test('Смена ящика отменяет выбор конфиденциальности и отсекает позднюю сверку',async()=>{
 const p=await page(false,false,true);p.api.personalEditPending=()=>({owner,items:[sensitivityItem]});await p.list.onclick();
 p.select();let finish;
 p.api.personalSensitivityReconcile=(...args)=>{p.calls.push(args);return new Promise(r=>{finish=r;});};
 const run=p.check.onclick,first=run();await p.change('b');await run();finish({owner,verified:false,state:'changed'});await first;
 assert.deepEqual(p.calls,[['a','private-sensitivity']]);assert.equal(p.choice.children.length,0);assert.equal(p.status.textContent,'');assert.ok(p.check.disabled);
});
test('Смена ящика отменяет выбор напоминания и отсекает позднюю сверку',async()=>{
 const p=await page(true,true);p.api.personalEditPending=()=>({owner,items:[busyItem,reminderItem]});await p.list.onclick();
 assert.match(p.choice.children[2].textContent,/^2\. Напоминание — /);p.select(2);let finish;
 p.api.personalReminderReconcile=(...args)=>{p.calls.push(args);return new Promise(r=>{finish=r;});};
 const run=p.check.onclick,first=run();await p.change('b');await run();finish({owner,verified:false,state:'changed'});await first;
 assert.deepEqual(p.calls,[['a','private-reminder']]);assert.equal(p.choice.children.length,0);assert.equal(p.status.textContent,'');assert.ok(p.check.disabled);
});
test('Смена ящика сбрасывает выбор занятости и отсекает поздний ответ',async()=>{
 const p=await page(true);p.api.personalEditPending=()=>({owner,items:[items[0],busyItem]});await p.list.onclick();
 assert.match(p.choice.children[2].textContent,/^2\. Занятость — /);p.select(2);let finish;
 p.api.personalBusyReconcile=(...args)=>{p.calls.push(args);return new Promise(r=>{finish=r;});};
 const run=p.check.onclick,first=run();await p.change('b');await run();finish({owner,verified:false,state:'changed'});await first;
 assert.deepEqual(p.calls,[['a','private-busy']]);assert.equal(p.choice.children.length,0);assert.equal(p.status.textContent,'');assert.ok(p.check.disabled);
});
test('Проверка владельца, поля и исхода сверки',async()=>{
 const p=await page();await p.list.onclick();p.select();
 for(const [state,pattern] of [['unchanged',/не измен/],['changed',/изменил/]]){
  p.api.personalSubjectReconcile=()=>({owner,state,verified:false});await p.check.onclick();assert.match(p.status.textContent,pattern);
 }
 for(const result of [{owner:'foreign',state:'changed',verified:false},{owner,state:'changed',verified:true},{owner,state:'source-missing',verified:false},null]){
  p.api.personalSubjectReconcile=()=>{if(!result)throw Error('secret');return result;};await p.check.onclick();
  assert.match(p.status.textContent,/не удалось/i);assert.doesNotMatch(p.status.textContent,/secret|foreign/);
 }
 for(const result of [{owner:'foreign',items},{owner,items:[items[0],{...items[1],field:'secret'}]}]){
  p.api.personalEditPending=()=>result;await p.list.onclick();assert.equal(p.choice.children.length,0);assert.doesNotMatch(p.status.textContent,/secret|foreign/);
 }
});
test('Двойной клик, очистка и смена контекста отсекают старые ответы',async()=>{
 for(const stop of [p=>p.change('b'),p=>p.clear.onclick(),p=>p.hide(),p=>{p.mode({writeWarning:'TB163+'});assert.ok(p.e.pEditRecovery.hidden);p.mode({writeWarning:''});}]){
  const p=await page();await p.list.onclick();p.select();let resolve;
  p.api.personalSubjectReconcile=(...args)=>{p.calls.push(args);return new Promise(r=>{resolve=r;});};
  const run=p.check.onclick,load=p.list.onclick,first=run();await p.check.onclick();await stop(p);await run();await load();
  resolve({owner,state:'changed',verified:false});await first;assert.equal(p.status.textContent,'');assert.equal(p.choice.children.length,0);assert.equal(p.calls.length,2);
 }
 const p=await page();let resolve;p.api.personalEditPending=()=>new Promise(r=>{resolve=r;});
 const first=p.list.onclick();p.clear.onclick();resolve({owner,items});await first;assert.equal(p.choice.children.length,0);
});
