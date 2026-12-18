'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const label='Сравнить тему, место и время',owner='a@example.invalid';
const zone={id:'Russian Standard Time',timeZone:'Europe/Moscow'};
async function page(fields={}){
 function element(tag){
  const attrs={};
  return {tag,value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},addEventListener(){},querySelectorAll(){return [];},
   setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},removeAttribute(k){delete attrs[k];}};
 }
 const e={},calls=[],item={owner,revision:'a'.repeat(64),subject:'Планы',location:'Зал',startZone:zone,endZone:zone,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 for(const [tag,name,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(name),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item};
 for(const field of ['Subject','Location','Time','Details'])for(const method of ['Preview','Check','Stage','Discard','Confirm'])api['personal'+field+method]=()=>{};
 const reader=new Proxy(api,{get(obj,k){if(typeof obj[k]==='function')return (...args)=>{calls.push(k);return obj[k](...args);};}});
 const ui={bind(){},reset(){},clearResults(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 async function open(id){
  e.pCandidate.value=id;e.pCandidate.onchange();
  if(id==='two'){
   assert.equal(e.pCandidate.value,'one');assert.deepEqual(calls,[]);
   const drop=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionDrop');
   assert.ok(drop&&!drop.disabled);await drop.onclick();assert.equal(e.pDetail.hidden,true);
  }
  assert.equal(e.pCandidate.value,id);await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
  if(id==='two')assert.deepEqual(calls,['personalInspect']);
 }
 await open('one');calls.length=0;
 function edit(id,value){const n=e[id];if(id==='pClearLocation'){n.checked=value;n.onchange();}else{n.value=value;n.oninput();}}
 function fill(){edit('pNewSubject','Обед');edit('pNewLocation','очистить');edit('pNewEnd','2030-01-02T14:30');}
 const buttons=()=>e.pTimeDraft.children.filter(n=>!n.hidden&&n.textContent===label);
 function controls(){
  assert.equal(buttons().length,1);const [button]=buttons();assert.equal(button.tag,'button');assert.equal(button.type,'button');assert.ok(!button.disabled);
  const result=e.pTimeDraft.children.find(n=>n.id&&n.id===button.getAttribute('aria-describedby')&&!n.hidden);
  assert.equal(result?.getAttribute('role'),'status');return {run:button.onclick,result};
 }
 return {e,calls,edit,fill,buttons,controls,open};
}
test('Сравнение в зоне карточки, явная очистка и независимые результаты',async()=>{
 const {e,calls,edit,fill,controls}=await page(),{run,result}=controls();
 e.pSubject.value='Черновик';e.pLocation.value='Дом';const start=e.pStart.value;
 fill();e.pTimeDiff.textContent='Сверка';e.pDetailsDiff.textContent='Обзор';await run();
 for(const s of [owner,zone.id,zone.timeZone,'Планы','Обед','Зал','«очистить»','2030-01-02 13:00','2030-01-02 14:00','2030-01-02 14:30'])assert.ok(result.textContent.includes(s),s);
 assert.match(result.textContent,/После: 2030-01-02 13:00 — 2030-01-02 14:30\./);
 assert.match(result.textContent,/локальн.*время не сверено с Exchange.*ничего не сохранено/is);
 assert.match(result.textContent,/Тема\. Было: «Планы»\. Стало: «Обед»\.\nМесто\. Было: «Зал»\. Стало: «очистить»\./);
 assert.equal(e.pTimeDiff.textContent,'Сверка');assert.equal(e.pDetailsDiff.textContent,'Обзор');
 edit('pClearLocation',true);assert.equal(result.textContent,'');await run();assert.match(result.textContent,/Стало: очистить\./);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pLocation.value,'Дом');assert.equal(e.pStart.value,start);assert.deepEqual(calls,[]);
});
test('Перенос и одна правка: только изменённый текст, без сверки и сохранения',async()=>{
 const {edit,fill,controls,calls}=await page(),{run,result}=controls();
 for(const [id,value,lines] of [
  ['pNewSubject','Планы','Тема без изменений.\nМесто. Было: «Зал». Стало: «очистить».'],
  ['pNewLocation','Зал','Тема. Было: «Планы». Стало: «Обед».\nМесто без изменений.']
 ]){
  fill();edit(id,value);await run();
  assert.equal(result.textContent.split('\n').slice(1,3).join('\n'),lines);
  assert.match(result.textContent,/После: 2030-01-02 13:00 — 2030-01-02 14:30\. Время не сверено с Exchange\. Ничего не сохранено\. Совместное сохранение этих двух изменений пока недоступно\.$/);
  edit('pNewEnd','2030-01-02T14:00');await run();assert.doesNotMatch(result.textContent,/Ящик:|Было:|После:/);
 }
 edit('pNewSubject','Планы');edit('pNewEnd','2030-01-02T14:30');await run();
 assert.match(result.textContent,/Ничего не сохранено/);assert.doesNotMatch(result.textContent,/Ящик:|Было:|После:/);
 assert.deepEqual(calls,[]);
});
test('Исходно пустое место без правки и явный флаг очистки различаются',async()=>{
 const {edit,controls,calls}=await page({location:''}),{run,result}=controls();
 edit('pNewSubject','Обед');edit('pNewStart','2030-01-02T12:15');await run();
 assert.match(result.textContent,/Тема\. Было: «Планы»\. Стало: «Обед»\.\nМесто без изменений\./);
 assert.match(result.textContent,/После: 2030-01-02 12:15 — 2030-01-02 14:00\./);
 edit('pClearLocation',true);assert.equal(result.textContent,'');await run();
 assert.match(result.textContent,/Ничего не сохранено/);assert.doesNotMatch(result.textContent,/Ящик:|Было:|После:/);
 assert.deepEqual(calls,[]);
});
test('Строгие значения и обязательный перенос для локального сравнения',async()=>{
 const {edit,fill,controls,calls}=await page(),{run,result}=controls();
 for(const [id,bad] of Object.entries({pNewSubject:['',' А','А\u202e','😀'.repeat(128)],pNewLocation:['','Дом ','А\udfff','А\x85'],
  pNewEnd:['2030-01-02T14:00','2030-01-02T13:00','2030-01-02T12:59','2030-02-30T14:30','2030-01-02T14:30:00'],pNewStart:['','0000-01-01T00:00']})){
  for(const value of bad){fill();edit('pNewStart','2030-01-02T13:00');edit(id,value);await run();assert.match(result.textContent,/не сохранено/i);assert.doesNotMatch(result.textContent,/Ящик:|Было:|После:/);}
 }
 assert.deepEqual(calls,[]);
});
test('Правки, смена карточки и отмена темы снимают результат',async()=>{
 const {e,calls,fill,edit,controls,open,buttons}=await page(),{run,result}=controls();fill();
 for(const [id,value] of Object.entries({pNewSubject:'Встреча',pNewLocation:'Дом',pClearLocation:true,pNewStart:'2030-01-02T12:30',pNewEnd:'2030-01-02T14:00'})){
  await run();assert.match(result.textContent,/Ящик:/);edit(id,value);assert.equal(result.textContent,'');
 }
 await run();assert.match(result.textContent,/12:30/);assert.deepEqual(calls,[]);await open('two');calls.length=0;fill();
 const next=controls();await run();assert.equal(result.textContent,'');assert.equal(next.result.textContent,'');await next.run();assert.match(next.result.textContent,/Ящик:/);
 e.pSubjectActions.children.find(n=>n.textContent==='Отмена').onclick();await next.run();assert.equal(next.result.textContent,'');assert.equal(buttons().length,0);assert.deepEqual(calls,[]);
});
test('Нет кнопки для целого дня, разных зон и некорректного исходного текста',async()=>{
 for(const fields of [{allDay:true,start:'2030-01-02',end:'2030-01-03'},{endZone:{...zone,id:'X'}},{subject:' А'},{location:'А\u2028'}]){
  const {buttons,calls}=await page(fields);assert.equal(buttons().length,0);assert.deepEqual(calls,[]);
 }
});
