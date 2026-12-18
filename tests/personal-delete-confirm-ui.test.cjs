'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64);
const view={owner,subject:'Планы',start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',allDay:false};
const ack={owner,state:'acknowledged',verified:false};
async function page(dirty=true){
 const e={},close=[],sent=[],drops=[],focus=[],effects=[];
 function element(tag){return {tag,value:'',textContent:'',children:[],dataset:{},isConnected:true,
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  remove(){this.isConnected=false;e.pBrowse.children=e.pBrowse.children.filter(n=>n!==this);},
  focus(){focus.push(this);},addEventListener(){},attrs:{},setAttribute(k,v){this.attrs[k]=String(v);},
  getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const state={stage:{...view,token:'only-T'},stages:0,reply:()=>ack};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...view}))}),
  personalInspect:()=>({...view,revision}),personalDeleteStage:()=>{state.stages++;return state.stage;},personalDeleteDiscard:t=>drops.push(t),
  personalDeleteConfirm(...args){sent.push(args);return state.reply();},
  personalDeletePending:()=>effects.push('list'),
  personalItemPending(...args){effects.push(['item',...args]);return state.item();},
  personalDeleteReconcile(...args){effects.push(['check',...args]);return state.check();}};
 state.item=()=>one;state.check=()=>({...ack,state:'unchanged'});
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 select('one');await e.pOpen.onclick();e.pSubject.value='Соседний';
 assert.equal(e.pNewSubject.value,view.subject);
 if(dirty){e.pNewSubject.value='Мой черновик';e.pNewSubject.oninput();}
 const shown=n=>n.hidden||n.isConnected===false?[]:[n,...n.children.flatMap(shown)];
 const nodes=id=>shown(e.pBrowse).filter(n=>n.id===id);
 const visible=()=>e.pBrowse.children.filter(n=>!n.hidden),button=re=>visible().find(n=>re.test(n.textContent));
 const moves=()=>visible().filter(n=>/^Переместить в [«„]Удалённые[»“]$/.test(n.textContent));
 const start=()=>button(/^Предпросмотр/).onclick(),back=()=>button(/^Назад$/);
 const text=()=>[e.pBrowseStatus,e.pDeleteStatus,...visible()].map(n=>n.textContent).join(' ');
 const prepare=async()=>{await start();assert.equal(moves().length,1);return moves()[0];};
 return Object.assign(state,{e,api,document,focus,sent,drops,effects,select,moves,start,back,text,prepare,nodes,
  hide:()=>close.forEach(fn=>fn()),block:()=>context.applyWriteMode({writeWarning:'TB163+'})});
}
function noQuestion(p){
 for(const id of ['pMoveWarning','pMoveStay','pMoveDrop'])assert.equal(p.nodes(id).length,0,id);
}
async function ask(p,move){
 noQuestion(p);await move.onclick();assert.deepEqual(p.sent,[]);
 for(const id of ['pMoveWarning','pMoveStay','pMoveDrop'])assert.equal(p.nodes(id).length,1,id);
 const [warning]=p.nodes('pMoveWarning'),[stay]=p.nodes('pMoveStay'),[drop]=p.nodes('pMoveDrop');
 assert.equal(warning.getAttribute('role')??warning.role,'alert');
 assert.equal(warning.textContent,'Несохранённые изменения темы будут потеряны. Переместить событие в „Удалённые“?');
 for(const [b,label] of [[stay,'Остаться'],[drop,'Отбросить изменения и переместить']]){
  assert.equal(b.tag,'button');assert.equal(b.type,'button');assert.equal(b.textContent,label);
  assert.ok(!b.disabled);assert.equal(typeof b.onclick,'function');assert.equal(b.getAttribute('aria-describedby'),'pMoveWarning');
 }
 assert.equal(p.focus.at(-1),stay);assert.equal(p.e.pNewSubject.value,'Мой черновик');
 return {warning,stay,drop,run:drop.onclick};
}
test('Чистая карточка перемещается без вопроса одним кликом',async()=>{
 const p=await page(false),move=await p.prepare();noQuestion(p);
 let finish;p.reply=()=>new Promise(r=>{finish=r;});
 const run=move.onclick,work=run();noQuestion(p);assert.deepEqual(p.sent,[['only-T']]);
 finish(ack);await work;await run();noQuestion(p);assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
});
test('После явной отмены правки темы чистую карточку можно переместить',async()=>{
 const p=await page();
 p.e.pSubjectActions.children.find(b=>b.textContent==='Отмена').onclick();
 assert.equal(p.e.pSubjectDraft.hidden,true);assert.equal(p.e.pNewSubject.value,'');
 await p.start();assert.equal(p.stages,1);assert.equal(p.moves().length,1);
 await p.moves()[0].onclick();noQuestion(p);assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
});
test('Исчезновение редактора до подготовки и подмена ввода во время неё не равны отмене',async()=>{
 const p=await page();p.e.pSubjectDraft.hidden=true;await p.start();assert.equal(p.stages,0);
 p.e.pSubjectDraft.hidden=false;let finish;p.stage=new Promise(r=>{finish=r;});
 const pending=p.start();assert.equal(p.stages,1);p.e.pNewSubject.value='Другая правка';
 finish({...view,token:'stale'});await pending;
 assert.equal(p.moves().length,0);assert.deepEqual(p.drops,['stale']);assert.deepEqual(p.sent,[]);
});
test('Подмена чистой темы без input после Stage не разрешает перемещение',async()=>{
 const p=await page(false),move=await p.prepare();p.e.pNewSubject.value='Подмена';
 await move.onclick();await p.nodes('pMoveDrop')[0]?.onclick?.();p.hide();
 assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
});
test('Остаться сохраняет ввод и токен; действительно только новое согласие',async()=>{
 const p=await page(),move=await p.prepare(),first=await ask(p,move);
 await move.onclick();assert.equal(p.nodes('pMoveDrop')[0],first.drop);assert.deepEqual(p.sent,[]);
 await first.stay.onclick();noQuestion(p);assert.equal(p.focus.at(-1),move);await first.run();assert.deepEqual(p.sent,[]);
 assert.equal(p.e.pNewSubject.value,'Мой черновик');assert.deepEqual(p.drops,[]);assert.equal(p.moves().length,1);
 const next=await ask(p,p.moves()[0]);await first.run();assert.deepEqual(p.sent,[]);
 await next.run();await next.run();await first.run();noQuestion(p);
 assert.equal(p.stages,1);assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
});
test('Назад отзывает согласие даже при новом вопросе на той же карточке',async()=>{
 const p=await page(),old=await ask(p,await p.prepare());p.back().onclick();noQuestion(p);
 await old.run();assert.deepEqual(p.drops,['only-T']);assert.deepEqual(p.sent,[]);
 p.stage={...view,token:'new'};const next=await ask(p,await p.prepare());
 await old.run();assert.deepEqual(p.sent,[]);await next.run();assert.deepEqual(p.sent,[['new']]);assert.deepEqual(p.drops,['only-T']);
});
for(const during of [false,true])for(const [name,change] of [
 ['скрыт редактор',p=>p.e.pSubjectDraft.hidden=true],['скрыто поле',p=>p.e.pNewSubject.hidden=true],
 ['подмена без input',p=>p.e.pNewSubject.value='Другая тема'],['возврат без input',p=>p.e.pNewSubject.value=view.subject],
 ['подмена обзора',p=>p.nodes('pDeleteReview')[0].textContent='Другой обзор']
])test(`${during?'Во время вопроса':'До первого клика'}: ${name} исключает отправку`,async()=>{
 const p=await page(),move=await p.prepare(),run=during?(await ask(p,move)).run:move.onclick;
 change(p);await run();assert.deepEqual(p.sent,[]);
 if(!during)await p.nodes('pMoveDrop')[0]?.onclick?.();
 p.hide();assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
});
test('Подменённый вопрос или кнопка согласия не разрешают отправку',async()=>{
 for(const change of [q=>q.warning.textContent='Другой вопрос',q=>q.warning.hidden=true,q=>q.warning.remove(),
  q=>q.drop.hidden=true,q=>q.drop.disabled=true,q=>q.drop.remove(),q=>q.drop.onclick=null]){
  const p=await page(),q=await ask(p,await p.prepare());change(q);await q.run();p.hide();
  assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
 }
});
test('До проверки и без метода нет кнопки; Назад отзывает токен',async()=>{
 const p=await page();assert.equal(p.moves().length,0);
 p.stage={...view,owner:'other',token:'bad'};await p.start();assert.equal(p.moves().length,0);
 delete p.api.personalDeleteConfirm;p.stage={...view,token:'preview'};await p.start();assert.equal(p.moves().length,0);
 p.back().onclick();assert.deepEqual(p.drops,['bad','preview']);assert.deepEqual(p.sent,[]);
});
test('Фокус сначала на Назад; только согласие передаёт токен до очистки',async()=>{
 const p=await page();let stage,finish;p.stage=new Promise(r=>{stage=r;});
 const pending=p.start();assert.equal(p.moves().length,0);stage({...view,token:'only-T'});await pending;
 assert.equal(p.moves().length,1);const [move]=p.moves(),cancel=p.back().onclick;
 assert.equal(move.tag,'button');assert.equal(move.type,'button');assert.ok(!move.autofocus);
 assert.equal(p.focus.at(-1),p.back());assert.ok(!p.focus.includes(move));assert.deepEqual(p.sent,[]);
 const {run}=await ask(p,move);assert.deepEqual(p.drops,[]);
 p.reply=()=>new Promise(r=>{finish=r;});const work=run();cancel();await run();
 assert.deepEqual(p.sent,[['only-T']]);assert.equal(p.moves().length,0);assert.doesNotMatch(p.text(),/ничего не удалено/i);
 finish(ack);await work;await run();assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
 assert.match(p.text(),/запрос принят.*перенос не подтверждён/i);assert.doesNotMatch(p.text(),/only-T/);
 assert.equal(p.e.pNewSubject.value,'Мой черновик');assert.equal(p.e.pSubject.value,'Соседний');assert.deepEqual(p.effects,[]);
});
test('Скрытый, отсоединённый или устаревший обработчик не отправляет запрос',async()=>{
 for(const stop of [(p,b)=>b.remove(),(p,b)=>b.onclick=null,(p,b)=>b.hidden=true,(p,b)=>b.disabled=true,
  p=>p.e.pBrowse.children.find(n=>n.id==='pDeleteReview').textContent='',
  p=>p.e.pBrowse.children=p.e.pBrowse.children.filter(n=>n.id!=='pDeleteReview'),
  p=>p.e.personalForm.hidden=true,p=>p.e.pBrowse.hidden=true,p=>p.e.pDetail.hidden=true,p=>p.e.owner.value='b',
  p=>p.document.hidden=true,p=>p.select('two'),p=>p.block(),p=>p.hide(),p=>p.back().onclick(),p=>delete p.api.personalDeleteConfirm]){
  const p=await page(),move=await p.prepare(),run=move.onclick;stop(p,move);await run();noQuestion(p);p.hide();
  assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
 }
 const p=await page(),old=(await p.prepare()).onclick;p.back().onclick();p.stage={...view,token:'new'};
 const move=await p.prepare();await old();assert.deepEqual(p.sent,[]);const q=await ask(p,move);await q.run();assert.deepEqual(p.sent,[['new']]);
});
for(const route of ['выбор','вкладка'])for(const during of [false,true])test(`Уход из карточки с правкой темы отзывает перемещение: ${route}, ${during?'при вопросе':'до вопроса'}`,async()=>{
 const p=await page(),{e}=p,b=await p.prepare(),move=b.onclick,old=during?(await ask(p,b)).run:null;
 if(route==='выбор')p.select('two');else await e.tabNew.onclick();
 assert.deepEqual(p.drops,['only-T']);assert.equal(p.moves().length,0);
 const stay=route==='выбор'?e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionStay'):e.switchStay;
 if(route==='вкладка')assert.equal(e.switchNotice.hidden,false);
 assert.ok(stay&&!stay.disabled);await move();await p.start();assert.equal(p.moves().length,0);
 noQuestion(p);await old?.();await stay.onclick();await move();await old?.();noQuestion(p);
 assert.equal(e.pCandidate.value,'one');assert.equal(e.pNewSubject.value,'Мой черновик');
 assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
});
test('Закрытие и смена карточки не отменяют запись и не показывают поздний ответ',async()=>{
 for(const stop of [p=>p.hide(),async p=>{p.select('two');await p.e.pOpen.onclick();}]){
  const p=await page(),{run}=await ask(p,await p.prepare());let finish;p.reply=()=>new Promise(r=>{finish=r;});
  const work=run();await stop(p);const before=p.e.pBrowseStatus.textContent;
  finish(ack);await work;await run();assert.equal(p.e.pBrowseStatus.textContent,before);
  assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
 }
});
const journal='Проверить журнал этого события',compare='Сверить это событие без повтора';
const caution=' Перенос не подтверждён. Не повторяйте запрос.',instruction=` Нажмите «${journal}».`;
const one={owner,id:'one',field:'delete'};
function action(p,label){
 const buttons=p.e.pBrowse.children.filter(n=>!n.hidden&&[journal,compare].includes(n.textContent));
 assert.deepEqual(buttons.map(b=>b.textContent),label?[label]:[]);
 if(!label)return;
 const [b]=buttons;assert.equal(b.type,'button');assert.equal(b.tag,'button');assert.ok(!b.disabled);
 assert.equal(typeof b.onclick,'function');return b.onclick;
}
async function moved(item,check){
 const p=await page(false);
 if(item)p.item=item;if(check)p.check=check;
 await (await p.prepare()).onclick();assert.deepEqual(p.effects,[]);
 assert.equal(p.e.pBrowseStatus.textContent,'Запрос принят.'+caution+instruction);
 return p;
}
test('Только явный null означает отсутствие попытки перемещения',async()=>{
 const p=await moved(()=>({...one,field:null}));await action(p,journal)();action(p);
 assert.equal(p.e.pBrowseStatus.textContent,'Для этого события в журнале нет попытки перемещения.'+caution);
 assert.deepEqual(p.effects,[['item','a','one']]);
});
test('Два ручных шага сверяют только исходный ID и не трогают черновик создания',async()=>{
 for(const [state,message] of [['unchanged','Исходное событие не изменилось.'],['changed','Исходное событие изменилось.'],
  ['source-missing','Исходное событие не найдено.']]){
  const p=await moved(undefined,()=>({...ack,state})),list=action(p,journal);
  const work=list();await list();await work;
  assert.deepEqual(p.effects,[['item','a','one']]);
  assert.equal(p.e.pBrowseStatus.textContent,'В журнале есть попытка перемещения этого события. Она могла быть сделана в другой карточке.'+caution+` Нажмите «${compare}».`);
  const check=action(p,compare),done=check();await check();await done;await list();await check();action(p);
  assert.deepEqual(p.effects,[['item','a','one'],['check','a','one']]);assert.deepEqual(p.sent,[['only-T']]);
  assert.equal(p.e.pBrowseStatus.textContent,'Сверена попытка перемещения из журнала. '+message+' Перенос не подтверждён. Перенос не повторялся.');
  assert.equal(p.e.pSubject.value,'Соседний');
 }
});
test('Чужой ID, subject с тем же ID и неверная проекция исключают сверку',async()=>{
 for(const result of [{...one,id:'two'},{...one,field:'subject'},{...one,owner:'other'},
  undefined,false,0,'',{},[one],{owner,items:[{id:'one',at:100}]},{...one,extra:true},{...one,at:100},
  {owner,id:'one'},{owner,field:'delete'},{id:'one',field:'delete'},{...one,id:' '},{...one,id:1},
  null,{...one,field:'unknown'},{...one,field:['delete']}]){
  const p=await moved(()=>result);await action(p,journal)();action(p);
  assert.equal(p.e.pBrowseStatus.textContent,'Сверка недоступна.'+caution);assert.deepEqual(p.effects,[['item','a','one']]);
 }
});
test('Чужой или неверный ответ сверки и отказ API не доказывают исход',async()=>{
 const valid={...ack,state:'changed'},fail=()=>{throw Error('private');};
 for(const result of [null,ack,{...valid,owner:'other'},{...valid,verified:true},{...valid,extra:true},{owner,state:'changed'},undefined]){
  const p=await moved(undefined,result===undefined?fail:()=>result);
  await action(p,journal)();await action(p,compare)();action(p);
  assert.deepEqual(p.effects,[['item','a','one'],['check','a','one']]);
  assert.equal(p.e.pBrowseStatus.textContent,'Сверка недоступна.'+caution);
 }
 for(const item of [fail,async()=>fail()]){
  const p=await moved(item);await action(p,journal)();action(p);
  assert.equal(p.e.pBrowseStatus.textContent,'Сверка недоступна.'+caution);assert.deepEqual(p.effects,[['item','a','one']]);
 }
});
test('Без полного API нет кнопки и инструкции',async()=>{
 for(const method of ['personalItemPending','personalDeleteReconcile']){
  const p=await page(false);delete p.api[method];await (await p.prepare()).onclick();action(p);
  assert.equal(typeof p.api.personalDeletePending,'function');
  assert.equal(p.e.pBrowseStatus.textContent,'Запрос принят.'+caution);assert.deepEqual(p.effects,[]);
 }
});
for(const second of [false,true])test(`Уход и подмена отсекают поздние ответы и обработчики: ${second?compare:journal}`,async()=>{
 for(const stop of [p=>p.select('two'),p=>p.hide(),p=>p.block(),p=>p.e.tabNew.onclick(),
  p=>p.e.owner.value='b',p=>p.e.pDetail.textContent='Подмена',p=>p.e.pCandidate.value='two']){
  for(const started of [false,true]){
   let finish;const wait=()=>new Promise(resolve=>{finish=resolve;});
   const p=second?await moved(undefined,wait):await moved(wait);
   if(second)await action(p,journal)();
   const run=action(p,second?compare:journal),work=started?run():null;
   assert.deepEqual(p.effects,[['item','a','one'],['check','a','one']].slice(0,Number(second)+Number(started)));
   await stop(p);const before=p.e.pBrowseStatus.textContent,calls=p.effects.slice();
   await run();finish?.(second?{...ack,state:'changed'}:one);await work;await run();action(p);
   assert.equal(p.e.pBrowseStatus.textContent,before);assert.deepEqual(p.effects,calls);
  }
 }
});
const staleMessage='Организатор или Exchange изменил встречу. Откройте её заново.';
test('Отказ Stale до DeleteItem не направляет к сверке и не разрешает повтор',async()=>{
 for(const dirty of [false,true]){
  const p=await page(dirty),move=await p.prepare(),run=dirty?(await ask(p,move)).run:move.onclick;
  p.reply=dirty?()=>Promise.reject(Error(staleMessage)):()=>{throw {code:'Stale'};};
  await run();await run();
  assert.equal(p.e.pBrowseStatus.textContent,'Данные события устарели. Запрос на перемещение не отправлен. Обновите список и откройте событие заново.');
  action(p);
  assert.equal(p.moves().length,0);assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);assert.deepEqual(p.effects,[]);
 }
});
test('Поздний Stale не меняет статус другой карточки',async()=>{
 const p=await page(false),move=await p.prepare();let reject;
 p.reply=()=>new Promise((_,fail)=>{reject=fail;});const work=move.onclick();
 p.select('two');await p.e.pOpen.onclick();const before=p.e.pBrowseStatus.textContent;
 reject({code:'Stale'});await work;assert.equal(p.e.pBrowseStatus.textContent,before);
});
test('Сбой и неверный ответ требуют ручной сверки без повтора',async()=>{
 for(const reply of [()=>{throw Error('private');},async()=>{throw Error('private');},()=>null,()=>({...ack,owner:'other'}),
  ()=>Promise.reject({code:'Uncertain',message:staleMessage}),()=>Promise.reject({code:'PreviewExpired'}),
  ()=>Promise.reject(Error(staleMessage+' ')),()=>Promise.reject({get code(){throw Error('private');},message:staleMessage}),
  ()=>Promise.reject({get message(){throw Error('private');}}),()=>({...ack,get state(){throw {code:'Stale'};}}),
  ()=>({...ack,state:'unknown'}),()=>({...ack,verified:true}),()=>({...ack,extra:true})]){
  const p=await page();p.reply=reply;const {run}=await ask(p,await p.prepare());await run();await run();
  assert.equal(p.e.pBrowseStatus.textContent,'Результат запроса неизвестен.'+caution+instruction);
  const lookup=action(p,journal);
  assert.doesNotMatch(p.text(),/запрос принят|ничего не удалено|private|only-T/i);
  assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);assert.deepEqual(p.effects,[]);
  await lookup();assert.deepEqual(p.effects,[['item','a','one']]);
  await action(p,compare)();action(p);
  assert.deepEqual(p.effects,[['item','a','one'],['check','a','one']]);assert.deepEqual(p.sent,[['only-T']]);
 }
});
