'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
const owner='a@example.invalid',view={owner,before:'Было',after:'Стало'},staged={...view,token:'test'};
const result={owner,state:'unchanged',verified:false};
const warning='Сохранение не подтверждено. Не повторяйте сохранение.';
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(overrides={},writeWarning=''){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],api={inspect:()=>({writeWarning,calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:key=>({key,rows:['one','two'].map(id=>({...times,id,title:'Кэш'}))}),
  personalInspect:key=>({...times,owner:key+'@example.invalid',subject:view.before,revision:'a'.repeat(64)}),
  personalSubjectStage:()=>staged,personalSubjectDiscard(){},personalSubjectConfirm:()=>({...view,verified:true}),
  personalSubjectReconcile:()=>result,...overrides};
 for(const [name,fn] of Object.entries(api))if(typeof fn==='function')api[name]=function(...args){calls.push([name,...args]);return fn.apply(this,args);};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 const switchTo=key=>{e.owner.value=key;return e.owner.onchange();};
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 const button=label=>e.pSubjectActions.children.find(b=>b.textContent===label);
 await switchTo('a');await e.tabPersonal.onclick();await e.pList.onclick();select('one');
 assert.ok(e.pReconcile?.hidden);await e.pOpen.onclick();
 return {e,calls,button,select,switchTo,block:writeWarning=>context.applyWriteMode({writeWarning}),
  check:e.pReconcile,status:e.pReconcileStatus,checks:()=>calls.filter(([name])=>name==='personalSubjectReconcile')};
}
test('Отдельная кнопка и статус вне редактора темы',()=>{
 const panel=html.match(/<section id="pBrowse"[^>]*>([\s\S]*?)<\/section>/)[1].replace(/<fieldset id="pSubjectDraft"[\s\S]*?<\/fieldset>/,'');
 assert.match(panel,/<button\b(?=[^>]*id="pReconcile")(?=[^>]*type="button")(?=[^>]*\bhidden\b)[^>]*>Проверить результат сохранения<\/button>/);
 assert.match(panel,/<\w+\b(?=[^>]*id="pReconcileStatus")(?=[^>]*role="status")[^>]*>/);
});
test('После нового запуска только клик проверяет открытую запись, не меняя черновики',async()=>{
 for(const [state,text] of [['unchanged','Версия события не изменилась'],['target-present','Новая тема найдена'],['changed','Событие изменилось иначе']]){
  const {e,check,status,calls,checks}=await page({personalSubjectReconcile:()=>({...result,state})});
  assert.deepEqual(checks(),[]);assert.ok(!check.hidden&&!check.disabled);
  e.pSubject.value='Черновик';e.pNewSubject.value='Ввод';const n=calls.length;
  await check.onclick();assert.deepEqual(calls.slice(n),[['personalSubjectReconcile','a','one']]);
  assert.equal(status.textContent,text+'. '+warning);assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pNewSubject.value,'Ввод');
 }
});
test('Отказ и неточные ответы не раскрывают данные и не подтверждают запись',async()=>{
 for(const value of [null,{...result,owner:'чужой'},{...result,verified:true},{owner,state:'changed'},{...result,state:'секрет'},{...result,extra:'секрет'},Object.create(result),new Error('секрет')]){
  const {check,status,checks}=await page({personalSubjectReconcile:async()=>{if(value instanceof Error)throw value;return value;}});
  await check.onclick();assert.equal(checks().length,1);assert.equal(status.textContent,'Не удалось проверить результат сохранения. '+warning);
 }
});
test('Проверка исключает повторы и подготовку, недоступна при подготовке, обзоре и сохранении',async()=>{
 const r=deferred(),s=deferred(),c=deferred();
 const {check,e,button,calls,checks,status}=await page({personalSubjectReconcile:()=>r.promise,personalSubjectStage:()=>s.promise,personalSubjectConfirm:()=>c.promise});
 e.pNewSubject.value=view.after;const stage=button('Подготовить сохранение'),old=check.onclick;
 const reading=old();assert.ok(check.disabled&&stage.disabled);await old();await stage.onclick();
 assert.equal(checks().length,1);assert.ok(!calls.some(([name])=>name==='personalSubjectStage'));
 r.resolve(result);await reading;assert.ok(!stage.disabled);
 const preparing=stage.onclick();assert.ok(check.disabled||check.hidden);await old();s.resolve(staged);await preparing;
 assert.ok(check.disabled||check.hidden);await old();const saving=button('Сохранить').onclick();await old();
 assert.ok(check.disabled||check.hidden);c.resolve(null);await saving;assert.ok(!check.hidden&&!check.disabled);await old();
 assert.equal(checks().length,1);await check.onclick();assert.equal(checks().length,2);assert.ok(status.textContent.includes(warning));
 assert.ok(e.pSubjectDraft.hidden);assert.equal(e.pSubjectActions.children.length,0);
});
test('Успех Confirm не предлагает повторную проверку',async()=>{
 const {check,e,button,checks}=await page();const old=check.onclick;e.pNewSubject.value=view.after;
 await button('Подготовить сохранение').onclick();await button('Сохранить').onclick();await old();
 assert.ok(check.hidden);assert.deepEqual(checks(),[]);
});
test('Смена ящика, выбора, очистка и временный запрет отсекают поздний ответ и старый обработчик',async()=>{
 for(const change of [async p=>{await p.switchTo('b');await p.e.pList.onclick();p.select('one');await p.e.pOpen.onclick();},
  async p=>{p.select('two');await p.e.pOpen.onclick();},p=>p.e.pList.onclick(),p=>{p.block('Запрет');assert.ok(p.check.hidden);p.block('');}]){
  const d=deferred(),p=await page({personalSubjectReconcile:()=>d.promise}),old=p.check.onclick,late=old();
  await change(p);assert.equal(p.status.textContent,'');d.resolve(result);await late;await old();
  assert.equal(p.status.textContent,'');assert.equal(p.checks().length,1);
 }
});
test('Без метода, при запрете или ошибке открытия кнопка скрыта',async()=>{
 for(const p of [await page({personalSubjectReconcile:undefined}),await page({},'Запрет'),await page({personalInspect:()=>null})]){
  assert.ok(p.check.hidden);await p.check.onclick?.();assert.deepEqual(p.checks(),[]);
 }
});
