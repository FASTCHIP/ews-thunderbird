'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const calendars=['a','b'].map(key=>({key,mail:key+'@example.invalid'})),owner=calendars[0].mail;
const revision='a'.repeat(64),edit={owner,before:'Планы a-one',after:'Новая тема'};
const labels=['Проверить журнал события','Сверить попытку из журнала без повтора'];
const foundAttempt=`В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке. Изменение не подтверждено. Не повторяйте сохранение. Нажмите «${labels[1]}».`;
const unchanged='Сверена попытка из журнала, не текущий черновик. Исходное событие не изменилось. Изменение не подтверждено. Повторной записи не было.';
const item={id:'one',at:Date.UTC(2030,0,2),field:'subject'};
const replies=[{owner,id:item.id,field:item.field},{owner,state:'unchanged',verified:false}];
const routes=[['другая карточка','a','two'],['другой ящик, тот же ID','b','one']];
const searchLabel='Найти попытку для этого события';
async function page(stage,direct,missing,confirm){
 const e={},calls=[],answers=[...replies],pagehide=[];
 function node(tag){return {tag,value:'',textContent:'',children:[],dataset:{},isConnected:true,
  append(...nodes){for(const n of nodes){this.children.push(n);n.isConnected=true;
   n.remove=()=>{n.isConnected=false;this.children=this.children.filter(x=>x!==n);};}},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},focus(){},addEventListener(){},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...node(tag),hidden:/\bhidden\b/.test(markup)};
 const document={getElementById:id=>e[id],createElement:node,querySelectorAll:()=>[]};
 const view=(key,id)=>({owner:key+'@example.invalid',subject:`Планы ${key}-${id}`,revision,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'});
 const api={inspect:()=>({calendars}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...view(key,id)}))}),
  personalInspect:view,personalSubjectStage:()=>({...edit,token:'T'}),personalSubjectDiscard(){},
  personalSubjectConfirm(){throw Error('Нет ответа');},personalEditPending(){throw Error('Неподдерживаемый personalOp для two');},
  personalItemPending:()=>answers[0],personalSubjectReconcile:()=>answers[1]};
 if(confirm)api.personalSubjectConfirm=confirm;
 if(missing)delete api[missing];
 const source=direct||stage;
 if(source){
  if(stage)api.personalSubjectStage=()=>stage.promise;
  api.personalEditPending=()=>({owner,items:[item]});
  api.personalDeletePending=()=>({owner,items:[]});
  api.personalItemPending=()=>source.pending;
  for(const [,method] of kinds)api[method]=()=>source.result;
  if(source.missing)delete api[source.missing];
 }
 for(const [name,fn] of Object.entries(api))api[name]=(...args)=>{calls.push([name,...args]);return fn(...args);};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(type,fn){if(type==='pagehide')pagehide.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 const check=(...expected)=>assert.deepEqual(calls.splice(0),expected);
 check(['inspect']);
 async function open(key,id){
  const expected=[];
  if(key!==e.owner.value||!e.pCandidate.children.length){
   e.owner.value=key;await e.owner.onchange();
   if(stage&&key==='b'){
    assert.equal(e.switchNotice.hidden,false);
    assert.equal(e.switchConfirm.textContent,'Отбросить изменения карточки и переключиться');
    await e.switchConfirm.onclick();
   }
   await e.tabPersonal.onclick();await e.pList.onclick();
   expected.push(['inspect'],['personalList',key,true]);
  }
  e.pCandidate.value=id;await e.pCandidate.onchange();assert.ok(!e.pOpen.disabled);await e.pOpen.onclick();
  check(...expected,['personalInspect',key,id]);
  assert.equal(e.owner.value,key);assert.equal(e.pCandidate.value,id);assert.equal(e.pDetail.hidden,false);
  assert.ok(e.pDetail.textContent.includes(view(key,id).subject));assert.equal(e.pNewSubject.value,view(key,id).subject);
 }
 const status=()=>{
  const text=e.pBrowseStatus.textContent;
  if(direct)assert.ok(!text.includes(notSent),text);
  return text;
 };
 const enabled=root=>root.children.filter(n=>n.tag==='button'&&!n.hidden&&!n.disabled&&n.isConnected);
 const actions=()=>enabled(e.pBrowse).filter(n=>labels.includes(n.textContent));
 const snapshot=()=>[status(),e.pDetail.textContent,e.pNewSubject.value,e.pPendingStatus.textContent,actions().map(n=>n.textContent)];
 await open('a','one');
 if(direct)return {open,check,status,actions:()=>enabled(e.pBrowse),direct,document,saved:[],
  snapshot:()=>[...snapshot(),enabled(e.pBrowse).map(n=>[n.textContent,n.onclick])],
  pagehide:()=>pagehide.forEach(fn=>fn({type:'pagehide'})),block:()=>context.applyWriteMode({writeWarning:'TB163+'})};
 e.pNewSubject.value=edit.after;e.pNewSubject.oninput();
 if(stage){
  const actions=()=>{
   const all=enabled(e.pBrowse);
   if(all.some(n=>previous.includes(n.textContent)))assert.equal(all.length,1,'У предложения Stage не должно быть второго действия');
   return all.filter(n=>n.textContent!==searchLabel);
  };
  const p={open,check,status,actions,stage,document,saved:[],
   snapshot:()=>[...snapshot(),e.pSubjectDiff.textContent,actions().map(n=>[n.textContent,n.onclick])],
   pagehide:()=>pagehide.forEach(fn=>fn({type:'pagehide'})),block:()=>context.applyWriteMode({writeWarning:'TB163+'})};
  const work=enabled(e.pSubjectActions).find(n=>n.textContent==='Подготовить сохранение').onclick();
  check(['personalSubjectStage','a','one',edit.before,edit.after,revision]);
  assert.equal(actions().length,0);assert.ok(!status().includes(notSent));
  stage.reject(stage.error);await work;check();
  assert.ok(!enabled(e.pSubjectActions).some(n=>n.textContent==='Сохранить'));
  return p;
 }
 await enabled(e.pSubjectActions).find(n=>n.textContent==='Подготовить сохранение').onclick();
 const save=enabled(e.pSubjectActions).find(n=>n.textContent==='Сохранить');
 const click=save.onclick.bind(save);await click();
 check(['personalSubjectStage','a','one',edit.before,edit.after,revision],['personalSubjectConfirm','T']);
 if(confirm){await click();check();return {status,actions};}
 assert.match(status(),/неизвест|неопредел/i);
 return {open,check,status,actions,snapshot,answers,document,
  pagehide:()=>pagehide.forEach(fn=>fn({type:'pagehide'})),block:()=>context.applyWriteMode({writeWarning:'TB163+'})};
}
for(const [route,key,id] of routes)test(`Без автозапросов после неизвестного исхода: ${route}`,async()=>{
 const p=await page();await p.open(key,id);
});
const occupied='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
for(const coded of [true,false])test(`Confirm темы: чужая попытка (${coded?'code':'без code'})`,async()=>{
 let codes=0,messages=0;
 const p=await page(null,null,null,async()=>{throw {
  get code(){codes++;return coded?'PersonalEditOccupied':undefined;},get message(){messages++;return occupied;}
 };});
 assert.equal(p.status(),occupied);assert.equal(p.actions().length,0);
 assert.equal(codes,1);assert.equal(messages,coded?0:1);
});
test('Confirm темы: остальные отказы и ошибка разбора сохраняют сверку',async()=>{
 const fail=()=>{throw {code:'PersonalEditOccupied'};};
 for(const error of [{code:'Uncertain',message:occupied},{code:'PreviewExpired'},{code:null,message:occupied},
  Error(occupied+' '),{get code(){fail();},message:occupied},{get message(){fail();}},null]){
  const p=await page(null,null,null,()=>{if(error)throw error;return new Proxy({},{get:(_,key)=>key==='then'?undefined:fail(),ownKeys:fail});});
  assert.match(p.status(),/неизвест|неопредел/i);button(p,0);
 }
});
const requests=[['personalItemPending','a','one'],['personalSubjectReconcile','a','one']];
function button(p,step){
 const found=p.actions().filter(n=>n.textContent===labels[step]);
 assert.equal(found.length,1,`В pBrowse нужна кнопка «${labels[step]}». ${p.status()}`);
 assert.equal(found[0].type,'button');assert.equal(typeof found[0].onclick,'function');
 return found[0].onclick.bind(found[0]);
}
async function ready(step){
 const p=await page(),load=button(p,0);
 assert.ok(!p.actions().some(n=>n.textContent===labels[1]));
 p.saved=[load];
 if(step){await load();p.check(requests[0]);assert.equal(p.status(),foundAttempt);p.saved.push(button(p,1));}
 return p;
}
test('Только точная пара ID и поля разрешает явную сверку темы',async()=>{
 const p=await ready(1);await p.saved[1]();p.check(requests[1]);assert.equal(p.status(),unchanged);
});
test('После Confirm темы без personalItemPending общий список не даёт предложения',async()=>{
 const p=await page(null,null,'personalItemPending');assert.equal(p.actions().length,0);p.check();
});
test('После Confirm темы только явный null означает отсутствие попытки',async()=>{
 const caution=' Изменение не подтверждено. Не повторяйте сохранение.';
 const absent=pending(null),valid=replies[0];
 for(const reply of [absent,...invalidPending(),pending('location'),pending('delete'),{...valid,id:'ONE'},
  {...valid,owner:owner.toUpperCase()},{...valid,at:item.at},{owner,items:[{...item,id:'ONE'},{...item,field:'location'}]}]){
  const p=await ready(0);p.answers[0]=reply;await p.saved[0]();p.check(requests[0]);
  assert.equal(p.status(),(reply===absent?'Для этого события в журнале нет попытки такого изменения.':'Сверка этого изменения недоступна.')+caution);
  await inert(p);
 }
});
async function inert(p,...late){
 assert.equal(p.actions().length,0);p.check();const before=p.snapshot();
 for(const run of [...late,...p.saved]){
  await run();p.check();assert.deepEqual(p.snapshot(),before);
 }
}
function backgroundRead(p,step){
 let finish;
 p.answers[step]=new Promise(resolve=>{finish=resolve;});
 const work=p.saved[step]();p.check(requests[step]);
 p.document.hidden=true;
 return async()=>{finish(replies[step]);await work;p.check();};
}
for(const [step,label] of labels.entries()){
 test(`${label}: ошибка чтения не разрешает повтор`,async()=>{
  const p=await ready(step);p.answers[step]=Promise.reject(Error('Ошибка чтения'));
  await p.saved[step]();p.check(requests[step]);await inert(p);
  assert.equal(p.status(),'Сверка этого изменения недоступна. Изменение не подтверждено. Не повторяйте сохранение.');
 });
 test(`${label}: после ответа в фоне повторяем только чтение вручную`,async()=>{
  const p=await ready(step),prompt=p.status(),old=p.actions().find(n=>n.textContent===label).onclick;
  assert.ok(prompt.includes(`Нажмите «${label}»`));
  const finish=backgroundRead(p,step);await finish();
  p.document.hidden=false;p.check();assert.equal(p.status(),prompt);
  const retry=button(p,step),fresh=p.actions()[0].onclick;
  assert.equal(p.actions().length,1);assert.notEqual(fresh,old);
  const before=p.snapshot();
  for(const run of [...p.saved,retry]){
   p.document.hidden=run===retry;
   await run();p.check();assert.deepEqual(p.snapshot(),before);
   assert.equal(p.actions()[0].onclick,fresh);
  }
  p.document.hidden=false;p.answers[step]=replies[step];p.check();
  await retry();p.check(requests[step]);
  if(!step){assert.equal(p.status(),foundAttempt);assert.equal(p.actions().length,1);await button(p,1)();p.check(requests[1]);}
  assert.equal(p.status(),unchanged);assert.equal(p.actions().length,0);
 });
 for(const [reason,revoke] of [['pagehide',p=>p.pagehide()],['TB163+',p=>p.block()]]){
  test(`${label}: ${reason} до ответа в фоне исключает возврат действия`,async()=>{
   const p=await ready(step),finish=backgroundRead(p,step);
   revoke(p);const before=p.snapshot();
   await finish();assert.deepEqual(p.snapshot(),before);
   p.document.hidden=false;assert.deepEqual(p.snapshot(),before);await inert(p);
  });
 }
 for(const [route,key,id] of routes)test(`${label}: ${route} до ответа`,async()=>{
  const p=await ready(step);let finish;
  p.answers[step]=new Promise(resolve=>{finish=resolve;});
  const work=p.saved[step]();p.check(requests[step]);await p.open(key,id);
  await inert(p,()=>{finish(replies[step]);return work;});
 });
 test(`${label}: запрет TB163+ отзывает обработчики`,async()=>{
  const p=await ready(step);p.block();await inert(p);
 });
}

const previous=['Проверить предыдущую попытку','Сверить предыдущую попытку без повтора'];
const notSent='Новая операция не отправлена.';
function deferred(){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
function refused(error={code:'Uncertain'},options={}){
 return page({...deferred(),error,pending:pending('location'),result:replies[1],...options});
}
test('Отказ Stage Uncertain: путь к предыдущей попытке до Confirm',async()=>{
 const p=await refused();
 assert.ok(p.status().includes(notSent),`pBrowseStatus: ${p.status()}; pBrowse: ${p.actions().map(n=>n.textContent)}`);
 assert.deepEqual(p.actions().map(n=>n.textContent),[previous[0]]);
});
const publicText='Сервер мог принять отправку. Автоповтора нет. Проверьте календарь и «Отправленные» в Exchange, не создавайте дубликат.';
const pending=field=>({owner,id:item.id,field});
const ambiguous='Не удалось однозначно определить предыдущую попытку.';
const reads=[['personalItemPending','a','one']];
const locationRead=['personalLocationReconcile','a','one'];
function previousButton(p,step){
 assert.deepEqual(p.actions().map(n=>n.textContent),[previous[step]]);
 const [b]=p.actions();
 assert.equal(b.type,'button');assert.equal(b['aria-describedby'],'pBrowseStatus');
 assert.equal(typeof b.onclick,'function');
 return b.onclick.bind(b);
}
async function attempt(step,options,error){
 const p=await refused(error,options);
 p.saved.push(previousButton(p,0));assert.ok(p.status().includes(notSent));
 if(step){await p.saved[0]();p.check(...reads);p.saved.push(previousButton(p,1));}
 return p;
}
test('Stage: Stale и неточный текст не открывают журналы; смена ящика со сбросом темы',async()=>{
 for(const error of [{code:'Stale'},{code:'Stale',message:publicText},Error(publicText+' '),Error('Uncertain')]){
  const p=await refused(error);assert.ok(!p.status().includes(notSent));await inert(p);
  await p.open('b','one');await inert(p);
 }
});
test('Stage: точный публичный текст без code; сверка только прежнего вида',async()=>{
 for(const [field,method,name] of kinds){
  const p=await attempt(1,{pending:pending(field)},field==='location'?Error(publicText):undefined);
  assert.ok(p.status().includes(notSent+' Предыдущая попытка: '+name+'.'),p.status());
  const before=p.snapshot();await p.saved[0]();p.check();assert.deepEqual(p.snapshot(),before);
  await p.saved[1]();p.check([method,'a','one']);assert.match(p.status(),/не измен/i);await inert(p);
 }
});
function invalidPending(){
 const bad=[null,undefined,false,{},[pending('subject')],{owner,items:[item]},{owner,id:item.id},
  {owner,field:null},{id:item.id,field:null},Object.create(pending('subject')),
  ...[undefined,false,0,'','unknown','Delete','delete ',' subject','constructor',['delete'],{},new String('subject')].map(pending)];
 for(const field of [null,'location','delete']){
  const valid=pending(field);
  bad.push({...valid,id:'two'},{...valid,id:'ONE'},{...valid,id:'one '},{...valid,id:null},
   {...valid,owner:calendars[1].mail},{...valid,owner:owner.toUpperCase()},{...valid,owner:null},
   {...valid,at:item.at},{...valid,items:[]},{...valid,[Symbol()]:true},Object.defineProperty({...valid},'extra',{value:true}));
 }
 return bad;
}
test('Stage: отсутствие или некорректный ответ не разрешают сверку',async()=>{
 for(const reply of [pending(null),...invalidPending()]){
  const p=await attempt(0,{pending:reply});await p.saved[0]();p.check(...reads);
  assert.equal(p.status(),notSent+' '+ambiguous);await inert(p);
 }
});
test('Stage: отказ поиска или сверки не разрешает повтор',async()=>{
 for(const key of ['pending','result']){
  const step=Number(key==='result'),p=await attempt(step);
  p.stage[key]=Promise.reject(Error('Ошибка чтения'));
  await p.saved[step]();
  p.check(...(step?[locationRead]:reads));
  await inert(p);
 }
});
async function pendingAttempt(p,step){
 const source=p.direct||p.stage,wait=deferred(),key=step?'result':'pending',reply=source[key];
 source[key]=wait.promise;
 const work=p.saved[step]();
 await new Promise(resolve=>setImmediate(resolve));
 p.check(...(step?[locationRead]:reads));
 assert.equal(p.actions().length,0);
 const before=p.snapshot();await p.saved[step]();p.check();assert.deepEqual(p.snapshot(),before);
 return async()=>{wait.resolve(reply);await work;p.check();};
}
const kinds=[
 ['subject','personalSubjectReconcile','Тема'],['location','personalLocationReconcile','Место'],
 ['details','personalDetailsReconcile','Тема и место'],['schedule','personalScheduleReconcile','Тема, место и время'],
 ['schedulePair','personalSchedulePairReconcile','Время и тема или место'],['time','personalTimeReconcile','Время'],
 ['days','personalDaysReconcile','Даты'],['busy','personalBusyReconcile','Занятость'],
 ['reminder','personalReminderReconcile','Напоминание'],['sensitivity','personalSensitivityReconcile','Конфиденциальность'],
 ['categories','personalCategoriesReconcile','Категории'],['delete','personalDeleteReconcile','Перемещение в «Удалённые»']
];
const absent='Для этого события в журнале нет незавершённых попыток.';
function directPage(options){
 return page(null,{pending:pending('location'),result:replies[1],...options});
}
function directButton(p,step){
 assert.deepEqual(p.actions().map(n=>n.textContent),[step?previous[1]:searchLabel],p.status());
 const [b]=p.actions();
 assert.equal(b.type,'button');assert.equal(b['aria-describedby'],'pBrowseStatus');
 assert.equal(typeof b.onclick,'function');return b.onclick.bind(b);
}
async function directReady(step,options){
 const p=await directPage(options);
 p.saved.push(directButton(p,0));
 if(step){await p.saved[0]();p.check(...reads);p.saved.push(directButton(p,1));}
 return p;
}
test('Прямой поиск: только одно событие по клику, чистое отсутствие',async()=>{
 const p=await directReady(0,{pending:pending(null)});
 await p.saved[0]();p.check(...reads);assert.equal(p.status(),absent);await inert(p);
});
test('Прямой поиск: вид прежней операции и только соответствующая сверка',async()=>{
 for(const [field,method,name] of kinds){
  const p=await directReady(1,{pending:pending(field)});
  assert.ok(p.status().includes(name),p.status());
  const before=p.snapshot();await p.saved[0]();p.check();assert.deepEqual(p.snapshot(),before);
  await p.saved[1]();p.check([method,'a','one']);assert.match(p.status(),/не измен/i);await inert(p);
 }
});
test('Без personalItemPending общие списки не дают кнопки; отказ Stage остаётся',async()=>{
 const options={missing:'personalItemPending'};
 await inert(await directPage(options));
 const p=await refused(undefined,options);
 assert.equal(p.status(),notSent+' Проверка предыдущей попытки недоступна.');await inert(p);
});
test('Поиск не зависит от общих списков; без соответствующей сверки нет действия',async()=>{
 for(const ready of [directReady,attempt]){
  for(const missing of ['personalEditPending','personalDeletePending']){
   const p=await ready(1,{missing});await p.saved[1]();p.check(locationRead);await inert(p);
  }
  for(const [field,missing] of kinds){
   const p=await ready(0,{pending:pending(field),missing});await unavailable(p,0);
   assert.match(p.status(),/недоступна/);
  }
 }
});
async function unavailable(p,step){
 await p.saved[step]();p.check(...(step?[locationRead]:reads));
 assert.ok(!p.status().includes(absent));await inert(p);
}
test('Прямой поиск: неверная форма, владелец, ID или поле — не отсутствие',async()=>{
 const foreign=calendars[1].mail;
 for(const reply of invalidPending()){
  const p=await directReady(0,{pending:reply});await unavailable(p,0);assert.equal(p.status(),ambiguous);
 }
 const p=await directReady(1,{result:{...replies[1],owner:foreign}});
 await unavailable(p,1);assert.doesNotMatch(p.status(),/не измен/i);
});
test('Прямой поиск: ошибка любого чтения не означает отсутствия попытки',async()=>{
 for(const key of ['pending','result']){
  const step=Number(key==='result'),p=await directReady(step);
  p.direct[key]=Promise.reject(Error('Ошибка чтения'));await unavailable(p,step);
 }
});
for(const [step,label] of [searchLabel,previous[1]].entries()){
 test(`Прямой поиск: ${label} — отзыв обработчиков и поздних ответов`,async()=>{
  for(const [reason,key,id] of [...routes,['pagehide'],['TB163+']]){
   for(const started of [false,true]){
    const p=await directReady(step),late=started?[await pendingAttempt(p,step)]:[];
    if(!key){
     if(reason==='pagehide')p.pagehide();else p.block();
     await inert(p,...late);continue;
    }
    await p.open(key,id);
    const fresh=directButton(p,0),before=p.snapshot();
    for(const run of [...p.saved,...late,...p.saved]){
     await run();p.check();assert.deepEqual(p.snapshot(),before,reason);
    }
    const mail=calendars.find(c=>c.key===key).mail;
    p.direct.pending={owner:mail,id,field:'subject'};
    p.direct.result={...replies[1],owner:mail};
    await fresh();p.check(['personalItemPending',key,id]);
    await directButton(p,1)();p.check(['personalSubjectReconcile',key,id]);assert.match(p.status(),/не измен/i);
   }
  }
 });
 test(`Прямой поиск: ${label} — ответ в фоне требует нового явного клика`,async()=>{
  const p=await directReady(step),before=p.snapshot(),prompt=p.status();
  p.document.hidden=true;await p.saved[step]();p.check();assert.deepEqual(p.snapshot(),before);
  p.document.hidden=false;const finish=await pendingAttempt(p,step);
  p.document.hidden=true;await finish();p.document.hidden=false;p.check();
  assert.equal(p.status(),prompt);
  const retry=directButton(p,step),fresh=p.snapshot();
  for(const run of p.saved){await run();p.check();assert.deepEqual(p.snapshot(),fresh);}
  await retry();p.check(...(step?[locationRead]:reads));
  if(!step){await directButton(p,1)();p.check(locationRead);}
  assert.match(p.status(),/не измен/i);await inert(p,retry);
 });
}
for(const [step,label] of previous.entries()){
 test(`${label}: старый обработчик и поздний ответ не переживают смену контекста`,async()=>{
  for(const revoke of [p=>p.open('b','one'),p=>p.pagehide(),p=>p.block()]){
   for(const started of [false,true]){
    const p=await attempt(step),late=started?[await pendingAttempt(p,step)]:[];
    await revoke(p);await inert(p,...late);
   }
  }
 });
 test(`${label}: скрытая вкладка не принимает ответ и не повторяет чтение`,async()=>{
  const p=await attempt(step),prompt=p.status(),before=p.snapshot();
  p.document.hidden=true;await p.saved[step]();p.check();assert.deepEqual(p.snapshot(),before);
  p.document.hidden=false;const finish=await pendingAttempt(p,step);
  p.document.hidden=true;await finish();p.document.hidden=false;
  assert.equal(p.status(),prompt);const retry=previousButton(p,step),fresh=p.snapshot();
  for(const run of p.saved){await run();p.check();assert.deepEqual(p.snapshot(),fresh);}
  await retry();p.check(...(step?[locationRead]:reads));
  if(!step){await previousButton(p,1)();p.check(locationRead);}
  assert.match(p.status(),/не измен/i);await inert(p,retry);
 });
}
