'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before={subject:'Планы',location:'Зал'},after={subject:'Обед',location:'Кафе'};
const ok={owner,before,after};
async function page(check=()=>ok,fields={}){
 function element(){return {value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],item={owner,revision,...before,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>q==='button'?[e.pCheckDetails]:[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalDetailsCheck:check&&((...args)=>{calls.push(args);return check(...args);})};
 for(const name of ['Details','Subject','Location']){
  api[`personal${name}Stage`]=(...args)=>{writes.push(name);return {owner,before:args[2],after:args[3],token:'review'};};
  api[`personal${name}Confirm`]=()=>writes.push('confirm');api[`personal${name}Discard`]=()=>{};
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pSubject.value='Черновик';e.pLocation.value='Дом';e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 assert.equal(e.pDetail.hidden,false);
 const edit=(s=after.subject,l=after.location)=>{e.pNewSubject.value=s;e.pNewSubject.oninput();e.pNewLocation.value=l;e.pNewLocation.oninput();};
 const clear=value=>{e.pClearLocation.checked=value;e.pClearLocation.onchange();};
 return {e,calls,writes,context,edit,clear,button:e.pCheckDetails,text:()=>e.pDetailsDiff.textContent};
}
test('Доступная сверка после редактора места',()=>{
 assert.match(html,/id="pLocationDiff"[^>]*><\/p><\/fieldset>\s*<button id="pCheckDetails" type="button" hidden aria-describedby="pDetailsHint">Сверить тему и место вместе<\/button>/);
 assert.equal(html.match(/id="pDetailsHint"[^>]*>([^<]+)</)?.[1],'Измените оба поля или измените тему и отметьте «Очистить место». Сверка и обзор ничего не сохраняют. Если доступен совместный обзор, проверьте ящик и оба изменения, затем подтвердите их одной кнопкой.');assert.match(html,/id="pDetailsDiff" role="status"/);
});
test('Семь строк, без записи и повтора даже после unlock',async()=>{
 const {e,button,calls,writes,text,edit,clear,context}=await page((k,id,s,l,subject,location)=>({owner,before,after:{subject,location}}));
 assert.equal(button.hidden,false);edit();const first=button.onclick();context.lock(false);assert.ok(button.disabled);await button.onclick();await first;
 assert.deepEqual(calls,[['a','one','Планы','Зал','Обед','Кафе',revision]]);
 assert.ok(text().includes(owner));assert.match(text(),/Было: Планы.*Стало: Обед.*Было: Зал.*Стало: «Кафе».*Ничего не сохранено\./);
 clear(true);assert.equal(text(),'');await button.onclick();assert.equal(calls[1][5],'');assert.match(text(),/Стало: очистить\./);
 clear(false);edit('Обед','очистить');await button.onclick();assert.equal(calls[2][5],'очистить');assert.match(text(),/Стало: «очистить»\./);
 assert.deepEqual(writes,[]);assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pLocation.value,'Дом');
});
test('Только две действительные правки, без нормализации',async()=>{
 const {button,edit,calls}=await page();
 for(const bad of ['',' х','х ','а\x85','а\u061c','а\u2028','а\u2029','а\ufffe','а\uffff','а\ud800','а\udfff','😀'.repeat(128)]){
  edit(bad);await button.onclick();edit('Обед',bad);await button.onclick();
 }
 edit('Планы');await button.onclick();edit('Обед','Зал');await button.onclick();assert.deepEqual(calls,[]);
 edit('😀'.repeat(127)+'а');await button.onclick();assert.equal(calls.length,1);
 for(const fields of [{subject:''},{subject:'а '},{location:'\u202eа'},{revision:null},{revision:'x'}])assert.ok((await page(undefined,fields)).button.hidden);
 assert.ok((await page(null)).button.hidden);
 const p=await page(undefined,{location:''});p.edit();p.clear(true);await p.button.onclick();assert.deepEqual(p.calls,[]);
 p.clear(false);await p.button.onclick();assert.equal(p.calls[0][3],'');
});
test('Отказ и неточные ответы не выдают данные',async()=>{
 let result;const {button,edit,text}=await page(()=>{if(!result)throw Error('чужое');return result;});edit();
 for(result of [null,Object.create(ok),{...ok,extra:true},{...ok,owner:'чужое'},{...ok,before:Object.create(before)},
  {...ok,before:{...before,location:'чужое'}},{...ok,after:{...after,extra:true}},{...ok,after:{...after,subject:['Обед']}}]){
  await button.onclick();assert.match(text(),/Не удалось/);assert.doesNotMatch(text(),/чужое|Было:/);assert.equal(button.disabled,false);
 }
});
test('Правка туда и обратно, смена события, ящика, запрет и обзор отменяют ответ',async()=>{
 for(const action of ['subject','location','clear','select','owner','block','stage']){
  let resolve;const pending=new Promise(r=>{resolve=r;});const {e,button,edit,clear,text,context,calls}=await page(()=>pending);
  edit();const run=button.onclick,first=run();
  if(action==='subject'){e.pNewSubject.value='Б';e.pNewSubject.oninput();e.pNewSubject.value='Обед';e.pNewSubject.oninput();}
  if(action==='location'){e.pNewLocation.value='Б';e.pNewLocation.oninput();e.pNewLocation.value='Кафе';e.pNewLocation.oninput();}
  if(action==='clear'){clear(true);clear(false);}
  if(action==='select'){e.pCandidate.value='two';e.pCandidate.onchange();await e.pOpen.onclick();edit();await run();}
  if(action==='owner'){e.owner.value='b';await e.owner.onchange();}
  if(action==='block'){context.applyWriteMode({writeWarning:'TB163+'});context.lock(false);assert.ok(button.hidden||button.disabled);await run();context.applyWriteMode({writeWarning:''});}
  if(action==='stage'){await e.pLocationActions.children[0].onclick();e.pLocationActions.children.find(b=>b.textContent==='Назад').onclick();}
  resolve(ok);await first;assert.equal(text(),'',action);assert.equal(calls.length,1);
 }
});
test('Обзор темы убирает результат, отмена сравнения скрывает кнопку',async()=>{
 const {e,button,edit,text,writes}=await page();edit();await button.onclick();assert.ok(text());
 const click=label=>e.pSubjectActions.children.find(b=>b.textContent===label).onclick();
 await click('Подготовить сохранение');assert.equal(text(),'');assert.deepEqual(writes,['Subject']);click('Назад');
 assert.equal(button.disabled,false);click('Отмена');assert.ok(button.hidden);
});
