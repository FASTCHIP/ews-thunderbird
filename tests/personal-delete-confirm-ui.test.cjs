'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64);
const view={owner,subject:'Планы',start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',allDay:false};
const ack={owner,state:'acknowledged',verified:false};
async function page(){
 const e={},close=[],sent=[],drops=[],focus=[],effects=[];
 function element(tag){return {tag,value:'',textContent:'',children:[],dataset:{},isConnected:true,
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  remove(){this.isConnected=false;e.pBrowse.children=e.pBrowse.children.filter(n=>n!==this);},
  focus(){focus.push(this);},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const state={stage:{...view,token:'only-T'},reply:()=>ack};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...view}))}),
  personalInspect:()=>({...view,revision}),personalDeleteStage:()=>state.stage,personalDeleteDiscard:t=>drops.push(t),
  personalDeleteConfirm(...args){sent.push(args);return state.reply();},
  personalDeletePending:()=>effects.push('list'),personalDeleteReconcile:()=>effects.push('check')};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 select('one');await e.pOpen.onclick();e.pNewSubject.value='Мой черновик';e.pSubject.value='Соседний';
 const visible=()=>e.pBrowse.children.filter(n=>!n.hidden),button=re=>visible().find(n=>re.test(n.textContent));
 const moves=()=>visible().filter(n=>/^Переместить в [«„]Удалённые[»“]$/.test(n.textContent));
 const start=()=>button(/^Предпросмотр/).onclick(),back=()=>button(/^Назад$/);
 const text=()=>[e.pBrowseStatus,e.pDeleteStatus,...visible()].map(n=>n.textContent).join(' ');
 const prepare=async()=>{await start();assert.equal(moves().length,1);return moves()[0];};
 return Object.assign(state,{e,api,document,focus,sent,drops,effects,select,moves,start,back,text,prepare,
  hide:()=>close.forEach(fn=>fn()),block:()=>context.applyWriteMode({writeWarning:'TB163+'})});
}
test('До проверки и без метода нет кнопки; Назад отзывает токен',async()=>{
 const p=await page();assert.equal(p.moves().length,0);
 p.stage={...view,owner:'other',token:'bad'};await p.start();assert.equal(p.moves().length,0);
 delete p.api.personalDeleteConfirm;p.stage={...view,token:'preview'};await p.start();assert.equal(p.moves().length,0);
 p.back().onclick();assert.deepEqual(p.drops,['bad','preview']);assert.deepEqual(p.sent,[]);
});
test('Один явный клик передаёт токен до очистки, фокус остаётся на Назад',async()=>{
 const p=await page();let stage,finish;p.stage=new Promise(r=>{stage=r;});
 const pending=p.start();assert.equal(p.moves().length,0);stage({...view,token:'only-T'});await pending;
 assert.equal(p.moves().length,1);const [move]=p.moves(),cancel=p.back().onclick;
 assert.equal(move.tag,'button');assert.equal(move.type,'button');assert.ok(!move.autofocus);
 assert.equal(p.focus.at(-1),p.back());assert.ok(!p.focus.includes(move));assert.deepEqual(p.sent,[]);
 p.reply=()=>new Promise(r=>{finish=r;});const run=move.onclick,work=run();cancel();await run();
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
  const p=await page(),move=await p.prepare(),run=move.onclick;stop(p,move);await run();p.hide();
  assert.deepEqual(p.sent,[]);assert.deepEqual(p.drops,['only-T']);
 }
 const p=await page(),old=(await p.prepare()).onclick;p.back().onclick();p.stage={...view,token:'new'};
 const move=await p.prepare();await old();assert.deepEqual(p.sent,[]);await move.onclick();assert.deepEqual(p.sent,[['new']]);
});
test('Закрытие и смена карточки не отменяют запись и не показывают поздний ответ',async()=>{
 for(const stop of [p=>p.hide(),async p=>{p.select('two');await p.e.pOpen.onclick();}]){
  const p=await page();let finish;p.reply=()=>new Promise(r=>{finish=r;});
  const run=(await p.prepare()).onclick,work=run();await stop(p);const before=p.e.pBrowseStatus.textContent;
  finish(ack);await work;await run();assert.equal(p.e.pBrowseStatus.textContent,before);
  assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);
 }
});
test('Сбой и неверный ответ требуют ручной сверки без повтора',async()=>{
 for(const reply of [()=>{throw Error('private');},async()=>{throw Error('private');},()=>null,()=>({...ack,owner:'other'}),
  ()=>({...ack,state:'unknown'}),()=>({...ack,verified:true}),()=>({...ack,extra:true})]){
  const p=await page();p.reply=reply;const run=(await p.prepare()).onclick;await run();await run();
  assert.match(p.text(),/неизвестен.*не повторяйте.*неподтверждённые перемещения.*сверить без повтора/i);
  assert.doesNotMatch(p.text(),/запрос принят|ничего не удалено|private|only-T/i);
  assert.deepEqual(p.sent,[['only-T']]);assert.deepEqual(p.drops,[]);assert.deepEqual(p.effects,[]);
 }
});
