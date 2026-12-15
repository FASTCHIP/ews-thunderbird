'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const revision='a'.repeat(64),owner='a@example.invalid';
const view={owner,subject:'Планы',start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'};
const ok={...view,allDay:false};
async function page(check,fields={}){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],effects=[],item={...view,revision,location:'Зал',...fields};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),
  personalInspect:()=>item,personalDeleteCheck:check&&((...args)=>{calls.push(args);return check();}),
  personalSubjectStage:()=>({owner,before:view.subject,after:'Новое',token:'review'}),
  personalSubjectDiscard:()=>effects.push('discard'),personalSubjectConfirm:()=>effects.push('confirm')};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 select('one');assert.ok(e.pCheckDelete?.hidden);await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 return {e,calls,effects,select,button:e.pCheckDelete,text:()=>e.pDeleteStatus.textContent,warning:writeWarning=>context.applyWriteMode({writeWarning})};
}
test('Отдельная доступная кнопка в просмотре и живой статус',()=>{
 const panel=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 assert.match(panel,/<button id="pCheckDelete" type="button"[^>]*hidden[^>]*>Проверить право на удаление<\/button>/);
 assert.match(panel,/id="pDeleteStatus" role="status"/);
});
test('Двойной клик — одно чтение, подготовка сохранения и черновики остаются',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r;});
 const {e,button,calls,effects,text}=await page(()=>pending);
 assert.equal(button.hidden,false);e.pNewSubject.value='Новое';e.pNewSubject.oninput();e.pNewLocation.value='Дом';
 await e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение').onclick();
 const actions=[...e.pSubjectActions.children];assert.ok(actions.length);
 const run=button.onclick,first=run();assert.equal(button.disabled,true);const second=run();
 resolve(ok);await Promise.all([first,second]);assert.deepEqual(calls,[['a','one',revision]]);
 assert.match(text(),/право на удаление подтверждено/i);assert.match(text(),/ничего не удалено/i);assert.match(text(),/не гарантирует удаление/i);
 assert.equal(button.disabled,false);assert.deepEqual(effects,[]);assert.deepEqual(e.pSubjectActions.children,actions);
 assert.equal(e.pNewSubject.value,'Новое');assert.equal(e.pNewLocation.value,'Дом');
});
test('Отказ и подмена любого поля не подтверждают право и не раскрывают ответ',async()=>{
 let reply=ok;const {button,text}=await page(()=>{if(!reply)throw Error('чужое');return reply;});
 await button.onclick();assert.match(text(),/право на удаление подтверждено/i);
 for(const bad of [null,[],{...ok,extra:true},Object.create(ok),{...ok,allDay:true},{...ok,allDay:0},{...view},
  ...Object.keys(view).flatMap(k=>[{...ok,[k]:'чужое'},{...ok,[k]:[ok[k]]}])]){
  reply=bad;await button.onclick();assert.match(text(),/не удалось/i);assert.match(text(),/ничего не удалено/i);
  assert.doesNotMatch(text(),/чужое|право на удаление подтверждено/i);assert.equal(button.disabled,false);
 }
});
test('Смена карточки и запрет записи отменяют публикацию даже после повторного открытия',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r;});let reply=pending;
 const {button,text,select,e,warning,calls}=await page(()=>reply);
 const run=button.onclick,first=run();select('two');assert.ok(button.hidden);assert.equal(text(),'');
 await e.pOpen.onclick();await run();assert.equal(calls.length,1);
 const second=button.onclick();warning('Запрет');assert.ok(button.hidden);assert.equal(text(),'');warning('');
 resolve(ok);await Promise.all([first,second]);assert.equal(text(),'');
 reply=ok;await button.onclick();assert.match(text(),/ничего не удалено/i);e.pSearch.oninput();assert.ok(button.hidden);assert.equal(text(),'');
});
test('Без API или корректной ревизии скрыто; на весь день нужен явный true',async()=>{
 for(const fields of [{revision:null},{revision:'x'},{}])assert.ok((await page(fields.revision===undefined?null:()=>ok,fields)).button.hidden);
 const day={...view,start:'2030-01-02',end:'2030-01-03',allDay:true};
 const {button,text}=await page(()=>day,day);await button.onclick();assert.match(text(),/право на удаление подтверждено/i);
});
