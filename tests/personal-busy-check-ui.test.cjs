'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),ok={owner,before:'Busy',after:'Free'};
async function page(check=()=>ok,fields={}){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],zone={id:'UTC',timeZone:'UTC'};
 const item={owner,revision,busy:'Busy',subject:'Планы',location:'Зал',startZone:zone,endZone:zone,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalTimePreview(){},personalDaysCheck(){},
  personalBusyCheck:check&&((...args)=>{calls.push(args);return check();})};
 for(const name of ['Busy','Subject','Location','Time','Days']){
  api[`personal${name}Stage`]=()=>{writes.push(name);return {owner,before:item.subject,after:'Новое',token:'review'};};
  api[`personal${name}Confirm`]=()=>writes.push('confirm');api[`personal${name}Discard`]=()=>{};
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 select('one');await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 return {e,calls,writes,select,button:e.pCheckBusy,text:()=>e.pBusyDiff.textContent,
  change:value=>{e.pNewBusy.value=value;e.pNewBusy.onchange();},warning:writeWarning=>context.applyWriteMode({writeWarning})};
}
test('В карточке отдельная доступная сверка четырёх вариантов занятости',()=>{
 const panel=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 const box=panel.match(/<fieldset id="pBusyDraft"[^>]*hidden[^>]*>[\s\S]*?<\/fieldset>/)?.[0]||'';
 assert.match(box,/<legend>[^<]*занятост/i);assert.match(box,/<label for="pNewBusy">[^<]+<select id="pNewBusy"/);
 assert.deepEqual([...box.matchAll(/<option value="(\w+)">([^<]+)</g)].map(m=>m.slice(1)),
  [['Free','Свободно'],['Tentative','Под вопросом'],['Busy','Занято'],['OOF','Нет на месте']]);
 assert.match(box,/<button id="pCheckBusy" type="button"/);assert.match(box,/id="pBusyDiff" role="status"/);
});
test('Только сверка, без повторного запроса и без изменения формы создания',async()=>{
 const {e,calls,writes,change,button,text}=await page();assert.equal(e.pNewBusy.value,'Busy');
 e.pBusy.value='Tentative';await button.onclick();change('constructor');await button.onclick();assert.deepEqual(calls,[]);
 change('Free');const run=button.onclick;await Promise.all([run(),run()]);
 assert.deepEqual(calls,[['a','one','Busy','Free',revision]]);assert.deepEqual(writes,[]);
 assert.ok(text().includes(owner));assert.match(text(),/Было: Занято.*Стало: Свободно.*не сохранено/i);
 assert.equal(e.pBusy.value,'Tentative');change('OOF');assert.equal(text(),'');
});
test('Без API, допустимого статуса или ревизии сравнение скрыто',async()=>{
 for(const fields of [{busy:'Unknown'},{busy:['Busy']},{busy:'constructor'},{revision:null},{revision:'x'}])
  assert.ok((await page(undefined,fields)).e.pBusyDraft.hidden);
 assert.ok((await page(null)).e.pBusyDraft.hidden);
});
test('Ошибки и подмена ответа не публикуются',async()=>{
 let result;const {button,change,text}=await page(()=>{if(!result)throw Error('чужое');return result;});change('Free');
 for(result of [null,Object.create(ok),{...ok,extra:true},{...ok,owner:'чужое'},{...ok,before:'OOF'},{...ok,after:['Free']}]){
  await button.onclick();assert.match(text(),/не удалось.*не сохранено/i);assert.doesNotMatch(text(),/чужое|Было:/);assert.equal(button.disabled,false);
 }
});
test('Поздний ответ после правки, выбора, поиска, запрета или смены ящика не виден',async()=>{
 for(const action of ['edit','select','search','block','owner']){
  let resolve;const pending=new Promise(r=>{resolve=r;});const {e,button,calls,change,select,text,warning}=await page(()=>pending);
  change('Free');const run=button.onclick,first=run();assert.ok(button.disabled);
  if(action==='edit'){change('OOF');change('Free');}
  if(action==='select'||action==='search'){
   if(action==='select')select('two');else{e.pSearch.value='Планы';e.pSearch.oninput();}
   assert.equal(e.pCandidate.value,'one');assert.equal(e.pSearch.value,'');assert.equal(e.pNewBusy.value,'Free');
   const prompt=e.pBrowse.children.flatMap(n=>n.children);
   const verb=action==='select'?'Изменить выбор записи':'Применить поиск';
   assert.equal(prompt.find(n=>n.id==='pDescriptionWarning')?.textContent,`Несохранённые изменения занятости будут потеряны. ${verb}?`);
   await prompt.find(n=>n.id==='pDescriptionDrop').onclick();assert.ok(e.pDetail.hidden);
   if(action==='select'){
    assert.equal(e.pCandidate.value,'two');await e.pOpen.onclick();assert.equal(e.pNewBusy.value,'Busy');await run();
   }else assert.equal(e.pSearch.value,'Планы');
  }
  if(action==='block'){warning('Запрет');assert.ok(e.pBusyDraft.hidden||e.pBusyDraft.disabled);warning('');}
  if(action==='owner'){
   e.owner.value='b';await e.owner.onchange();assert.equal(e.owner.value,'a');assert.equal(e.switchNotice.hidden,false);
   await e.switchConfirm.onclick();assert.equal(e.owner.value,'b');assert.ok(e.pDetail.hidden);
  }
  resolve(ok);await first;assert.equal(text(),'');assert.equal(calls.length,1);
 }
});
test('До возврата исходной занятости нельзя подготовить сохранение других полей и наоборот',async()=>{
 const {e,change,writes}=await page();e.pNewSubject.value='Новое';e.pNewSubject.oninput();e.pNewLocation.value='Дом';
 e.pNewEnd.value='2030-01-02T12:00';change('Free');
 const stage=e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 for(const b of [stage,e.pLocationActions.children[0],e.pTimeActions.children[0]]){assert.ok(b.disabled);await b.onclick();}
 assert.deepEqual(writes,[]);change('Busy');await stage.onclick();assert.deepEqual(writes,['Subject']);
 assert.ok(e.pBusyDraft.disabled||e.pNewBusy.disabled);
 e.pSubjectActions.children.find(b=>b.textContent==='Назад').onclick();assert.ok(!e.pBusyDraft.disabled&&!e.pNewBusy.disabled);
});
test('Для события на весь день правка занятости блокирует подготовку дат с пояснением',async()=>{
 const {e,change,writes}=await page(undefined,{allDay:true,start:'2030-01-02',end:'2030-01-03',busy:'OOF'});
 assert.equal(e.pNewBusy.value,'OOF');
 const group=e.pBrowse.children.find(n=>n.children.some(c=>c.id==='pDaysFirst'));
 const last=group.children.find(n=>n.id==='pDaysLast'),stage=group.children.find(n=>n.textContent==='Подготовить сохранение дат');
 last.value='2030-01-04';last.onchange();change('Tentative');assert.ok(stage.disabled);
 assert.match(group.children.find(n=>n.id==='pDaysWarning').textContent,/занятост/);
 await stage.onclick();assert.deepEqual(writes,[]);change('OOF');assert.equal(stage.disabled,false);
});
