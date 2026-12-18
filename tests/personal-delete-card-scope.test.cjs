'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const calendars=['a','b'].map(key=>({key,mail:key+'@example.invalid'})),owner=calendars[0].mail;
const labels=['Проверить журнал этого события','Сверить это событие без повтора'];
const replies=[{owner,id:'one',field:'delete'},{owner,state:'unchanged',verified:false}];
const expected=[['confirm','T'],['personalItemPending','a','one'],['reconcile','a','one']];
async function page(missing,confirm){
 const e={},calls=[],answers=[...replies];
 function element(tag){return {tag,value:'',textContent:'',children:[],dataset:{},isConnected:true,
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  remove(){this.isConnected=false;e.pBrowse.children=e.pBrowse.children.filter(n=>n!==this);},
  focus(){},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(tag)};
 const pagehide=[];
 const document={hidden:false,getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const view=(key,id)=>({owner:key+'@example.invalid',subject:`Планы ${key}-${id}`,allDay:false,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'});
 const api={inspect:()=>({calendars}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...view(key,id)}))}),
  personalInspect:(key,id)=>({...view(key,id),revision:'a'.repeat(64)}),
  personalDeleteStage:()=>{if(confirm)calls.push(['stage']);return {...view('a','one'),token:'T'};},personalDeleteDiscard:()=>calls.push(['discard']),
  personalDeleteConfirm(...args){calls.push(['confirm',...args]);return confirm?confirm():{owner,state:'acknowledged',verified:false};},
  personalDeletePending(...args){calls.push(['pending',...args]);throw Error('Неподдерживаемый personalOp для two');},
  personalItemPending(...args){calls.push(['personalItemPending',...args]);return answers[0];},
  personalDeleteReconcile(...args){calls.push(['reconcile',...args]);return answers[1];}};
 if(missing)delete api[missing];
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(type,fn){if(type==='pagehide')pagehide.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 async function open(key,id){
  if(key!==e.owner.value||key==='a'&&id==='one'){
   e.owner.value=key;await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
  }
  e.pCandidate.value=id;await e.pCandidate.onchange();assert.ok(!e.pOpen.disabled);await e.pOpen.onclick();
  assert.equal(e.owner.value,key);assert.equal(e.pCandidate.value,id);assert.equal(e.pDetail.hidden,false);
  assert.ok(e.pDetail.textContent.includes(view(key,id).subject));
 }
 const shown=n=>n.hidden||!n.isConnected?[]:[n,...n.children.flatMap(shown)];
 const buttons=()=>shown(e.pBrowse).filter(n=>n.tag==='button'&&!n.disabled);
 const actions=()=>buttons().filter(n=>labels.includes(n.textContent));
 const status=()=>e.pBrowseStatus.textContent;
 const snapshot=()=>[status(),e.pDetail.textContent,e.pPendingStatus.textContent,...shown(e.pBrowse).map(n=>[n.textContent,n.disabled])];
 const check=count=>assert.deepEqual(calls,expected.slice(0,count));
 await open('a','one');await buttons().find(n=>/^Предпросмотр/.test(n.textContent)).onclick();
 if(confirm)assert.deepEqual(calls.splice(0),[['stage']]);
 check(0);assert.equal(actions().length,0);
 const move=buttons().find(n=>/^Переместить в [«„]Удалённые[»“]$/.test(n.textContent));
 const click=move.onclick.bind(move);await click();
 if(confirm){await click();check(1);return {status,actions,handler};}
 check(1);assert.match(status(),/запрос принят.*перенос не подтверждён/i);
 function handler(step){
  const matches=actions().filter(n=>n.textContent===labels[step]);
  assert.equal(matches.length,1,`В pBrowse нужна кнопка «${labels[step]}». Статус: ${status()}`);
  assert.equal(typeof matches[0].onclick,'function');return matches[0].onclick;
 }
 async function ready(step){
  const load=handler(0);assert.ok(!actions().some(n=>n.textContent===labels[1]));
  if(!step)return load;
  await load();check(2);return handler(1);
 }
 return {open,answers,ready,check,actions,status,snapshot,document,handler,
  hidePage:()=>pagehide.forEach(fn=>fn({type:'pagehide'})),trace:trace=>assert.deepEqual(calls,trace),
  block:()=>context.applyWriteMode({writeWarning:'TB163+'})};
}
async function background(step,revoke){
 const p=await page(),old=await p.ready(step),prompt=p.status();
 assert.ok(prompt.includes(`Нажмите «${labels[step]}».`));
 let finish;p.answers[step]=new Promise(resolve=>{finish=resolve;});
 const work=old();p.check(step+2);p.document.hidden=true;
 if(revoke)revoke(p);
 const before=p.snapshot();
 finish(replies[step]);await work;p.check(step+2);
 p.document.hidden=false;p.check(step+2);
 p.answers[step]=replies[step];
 if(revoke){
  assert.equal(p.actions().length,0);assert.deepEqual(p.snapshot(),before);
  await old();p.check(step+2);assert.deepEqual(p.snapshot(),before);return;
 }
 assert.equal(p.status(),prompt);
 const retry=p.handler(step);assert.equal(p.actions().length,1);assert.notEqual(retry,old);
 const restored=p.snapshot();
 await old();p.check(step+2);assert.deepEqual(p.snapshot(),restored);assert.equal(p.handler(step),retry);
 return {p,old,retry};
}
const routes=[['карточки',p=>p.open('a','two')],['ящика с тем же ID',p=>p.open('b','one')]];
test('После ACK обе карточки открываются без автосверки',async t=>{
 const p=await page();
 if(/Показать неподтверждённые перемещения/.test(p.status()))t.diagnostic(p.status());
 for(const [,go] of routes){await go(p);p.check(1);}
});
test('Только два явных клика публикуют результат в карточке',async()=>{
 const p=await page(),run=await p.ready(1);await run();p.check(3);assert.match(p.status(),/не измен/i);
});
test('После Confirm перемещения без personalItemPending общий список не даёт предложения',async()=>{
 const p=await page('personalItemPending');assert.equal(p.actions().length,0);p.check(1);
});
const occupied='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
for(const coded of [true,false])test(`Confirm перемещения: чужая попытка (${coded?'code':'без code'})`,async()=>{
 let codes=0,messages=0;
 const p=await page(null,async()=>{throw {
  get code(){codes++;return coded?'PersonalEditOccupied':undefined;},get message(){messages++;return occupied;}
 };});
 assert.equal(p.status(),occupied);assert.equal(p.actions().length,0);
 assert.equal(codes,1);assert.equal(messages,coded?0:1);
});
test('Confirm перемещения: остальные отказы и ошибка разбора сохраняют сверку',async()=>{
 const fail=()=>{throw {code:'PersonalEditOccupied'};};
 for(const error of [{code:'Uncertain',message:occupied},{code:'PreviewExpired'},{code:null,message:occupied},
  Error(occupied+' '),{get code(){fail();},message:occupied},{get message(){fail();}},null]){
  const p=await page(null,()=>{if(error)throw error;return new Proxy({},{ownKeys:fail});});
  assert.match(p.status(),/неизвест/i);p.handler(0);
 }
});
const caution=' Перенос не подтверждён. Не повторяйте запрос.';
test('После Confirm перемещения только явный null означает отсутствие попытки',async()=>{
 const valid=replies[0],absent={...valid,field:null};
 for(const reply of [absent,null,undefined,{},[valid],{owner,items:[]},{owner,id:'one'},Object.create(valid),
  {...valid,id:'ONE'},{...valid,owner:owner.toUpperCase()},{...absent,id:'two'},{...absent,owner:calendars[1].mail},
  {...valid,at:1},{...absent,items:[]},{...valid,[Symbol()]:true},Object.defineProperty({...valid},'extra',{value:true}),
  ...['subject','unknown','Delete','delete ',false,undefined,['delete']].map(field=>({...valid,field}))]){
  const p=await page(),load=await p.ready(0);p.answers[0]=reply;await load();p.check(2);
  assert.equal(p.status(),(reply===absent?'Для этого события в журнале нет попытки перемещения.':'Сверка недоступна.')+caution);
  assert.equal(p.actions().length,0);await load();p.check(2);
 }
});
for(const [step,label] of labels.entries()){
 test(`${label}: ошибка чтения не разрешает повтор`,async()=>{
  const p=await page(),run=await p.ready(step);p.answers[step]=Promise.reject(Error('Ошибка чтения'));
  await run();p.check(step+2);assert.equal(p.status(),'Сверка недоступна.'+caution);
  assert.equal(p.actions().length,0);await run();p.check(step+2);
 });
 test(`${label}: ответ в фоне оставляет явный повтор только чтения`,async()=>{
  const {p,retry}=await background(step),before=p.snapshot();
  p.document.hidden=true;await retry();p.check(step+2);assert.deepEqual(p.snapshot(),before);
  p.document.hidden=false;assert.equal(p.handler(step),retry);p.check(step+2);
  const trace=[...expected.slice(0,step+2),expected[step+1]];
  await retry();p.trace(trace);
  if(!step){await p.handler(1)();p.trace([...trace,expected[2]]);}
  assert.match(p.status(),/не измен/i);assert.equal(p.actions().length,0);
 });
 for(const [reason,revoke] of [['pagehide',p=>p.hidePage()],['TB163+',p=>p.block()]])
  test(`${label}: ${reason} до ответа в фоне исключает восстановление`,()=>background(step,revoke));
 for(const [route,go] of routes)test(`${label}: смена ${route} после возврата до повторного чтения`,async()=>{
  const {p,old,retry}=await background(step);
  await go(p);p.check(step+2);assert.equal(p.actions().length,0);
  const before=p.snapshot();
  for(const click of [old,retry]){await click();p.check(step+2);assert.deepEqual(p.snapshot(),before);}
 });
 for(const [route,go] of routes)test(`${label}: смена ${route} во время запроса`,async()=>{
  const p=await page(),old=await p.ready(step);
  let finish;p.answers[step]=new Promise(resolve=>{finish=resolve;});
  const work=old();p.check(step+2);await go(p);p.check(step+2);assert.equal(p.actions().length,0);
  const before=p.snapshot();finish(replies[step]);await work;
  assert.deepEqual(p.snapshot(),before);p.check(step+2);
  await old();assert.deepEqual(p.snapshot(),before);p.check(step+2);
 });
 test(`${label}: TB163+ блокирует кнопку и сохранённый обработчик`,async()=>{
  const p=await page(),old=await p.ready(step);p.block();assert.equal(p.actions().length,0);
  const before=p.snapshot();await old();p.check(step+1);assert.deepEqual(p.snapshot(),before);
 });
}
