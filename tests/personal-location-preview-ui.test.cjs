'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
const revision='a'.repeat(64),owner='a@example.invalid',before='Зал',after='<Офис>';
const view={owner,before,after};
async function page(fields={},methods={}){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,checked:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],api={inspect:async()=>({calendars:[{key:'a',mail:owner}]}),
  personalList:async key=>({key,rows:['one','two'].map(id=>({...times,id,title:'Кэш'}))}),
  personalInspect:async()=>({...times,owner,subject:'Тема',location:before,revision,...fields}),
  personalLocationPreview(...args){calls.push(args);return {owner,before:args[2],after:args[3]};},...methods};
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pLocation.value='Черновик';e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 const input=value=>{e.pNewLocation.value=value;e.pNewLocation.oninput();};
 const clear=checked=>{e.pClearLocation.checked=checked;e.pClearLocation.onchange();};
 return {e,calls,input,clear,check:()=>e.pCheckLocation.onclick(),text:()=>e.pLocationDiff.textContent};
}
test('Отдельное сравнение внутри просмотра',()=>{
 const panel=html.match(/<section id="pBrowse"[^>]*>([\s\S]*?)<\/section>/)[1];
 const box=panel.match(/<fieldset id="pLocationDraft" hidden>([\s\S]*?)<\/fieldset>/)?.[1];
 assert.ok(box);assert.doesNotMatch(panel.match(/<fieldset id="pSubjectDraft"[\s\S]*?<\/fieldset>/)[0],/pLocationDraft/);
 assert.match(box,/id="pNewLocation"/);assert.match(box,/id="pClearLocation" type="checkbox"/);
 assert.match(box,/<button id="pCheckLocation" type="button">Сверить место с Exchange<\/button>/);assert.match(box,/id="pLocationDiff" role="status"/);
 assert.match(box,/Сохранение темы не изменит место/);
});
test('Только по клику, независимо от редактора темы и создания',async()=>{
 const p=await page();assert.equal(p.e.pLocationDraft.hidden,false);assert.equal(p.e.pNewLocation.value,before);
 p.input(' '+after+' ');assert.deepEqual(p.calls,[]);await p.check();
 assert.deepEqual(p.calls,[['a','one',before,after,revision]]);assert.equal(p.text(),'До: «Зал» → После: «<Офис>». Изменения НЕ сохранены.');
 p.clear(true);assert.equal(p.text(),'');await p.check();assert.deepEqual(p.calls[1],['a','one',before,'',revision]);
 assert.equal(p.text(),'До: «Зал» → После: очистить. Изменения НЕ сохранены.');assert.equal(p.e.pLocation.value,'Черновик');
});
test('Сверка отличает место «очистить» от очистки без подготовки и записи',async()=>{
 const writes=[],texts=[];
 const p=await page({},{personalLocationStage(...args){writes.push(['stage',...args]);},
  personalLocationConfirm(...args){writes.push(['confirm',...args]);},personalLocationDiscard(...args){writes.push(['discard',...args]);}});
 p.input('очистить');
 for(const clear of [false,true]){
  p.clear(clear);assert.equal(p.e.pNewLocation.value,'очистить');assert.equal(p.text(),'');
  await p.check();texts.push(p.text());assert.deepEqual(writes,[]);
 }
 assert.deepEqual(p.calls,[['a','one',before,'очистить',revision],['a','one',before,'',revision]]);
 assert.deepEqual(texts,['До: «Зал» → После: «очистить». Изменения НЕ сохранены.','До: «Зал» → После: очистить. Изменения НЕ сохранены.']);
});
test('Сверка без исходного места',async()=>{
 const p=await page({location:''});p.input('Офис');await p.check();
 assert.deepEqual(p.calls,[['a','one','','Офис',revision]]);
 assert.equal(p.text(),'До: не указано → После: «Офис». Изменения НЕ сохранены.');
});
test('Нет метода или корректной ревизии — нет сравнения',async()=>{
 for(const p of [await page({revision:undefined}),await page({revision:'x'}),await page({location:undefined}),await page({},{personalLocationPreview:null})]){
  assert.equal(p.e.pLocationDraft.hidden,true);assert.ok(!p.e.pCheckLocation.onclick);
 }
});
test('Запрет пустой разницы, управляющих до trim, Bidi_Control и превышения UTF-16',async()=>{
 const p=await page();
 for(const value of ['','  ',' Зал ','\nА','А\t','А\x80','А\u2029','А\ud800','А\uffff','А\u061c','А\u200f','А\u202e','А\u2069','😀'.repeat(128)]){
  p.input(value);await p.check();assert.ok(p.text());
 }
 assert.deepEqual(p.calls,[]);p.input('😀'.repeat(127)+'а');await p.check();assert.equal(p.calls.length,1);
 const empty=await page({location:''});empty.clear(true);await empty.check();assert.deepEqual(empty.calls,[]);
});
test('Отказ и неточные ответы не попадают в карточку',async()=>{
 for(const result of [null,{...view,owner:'b'},{...view,before:''},{...view,after:''},{...view,extra:'лишнее'},Object.create(view)]){
  const p=await page({},{personalLocationPreview(){if(!result)throw Error('лишнее');return result;}});
  p.input(after);await p.check();assert.match(p.text(),/Откройте событие заново/);assert.doesNotMatch(p.text(),/лишнее|Офис/);
 }
});
test('Один запрос; ввод, галка, выбор и сброс гасят поздний ответ',async()=>{
 for(const reset of [p=>p.input(after),p=>p.clear(true),p=>{p.e.pCandidate.value='two';p.e.pCandidate.onchange();},p=>p.e.pList.onclick(),p=>p.e.tabNew.onclick()]){
  let resolve,n=0;const p=await page({},{personalLocationPreview(){n++;return new Promise(r=>{resolve=r;});}});
  p.input(after);const request=p.check();p.check();assert.equal(n,1);await reset(p);resolve(view);await request;assert.equal(p.text(),'');
 }
});
test('Обзор темы остаётся прежним; Confirm сразу убирает место',async()=>{
 let resolve,finish;const log=[];
 const p=await page({},{personalLocationPreview:()=>new Promise(r=>{resolve=r;}),
  personalSubjectStage(){log.push('stage');return {owner,before:'Тема',after:'Другая',token:'test'};},
  personalSubjectDiscard(){log.push('discard');},personalSubjectConfirm(){log.push('confirm');return new Promise(r=>{finish=r;});}});
 const {e}=p,click=label=>e.pSubjectActions.children.find(b=>b.textContent===label).onclick();
 e.pNewSubject.value='Другая';e.pNewSubject.oninput();await click('Подготовить сохранение');
 const review=e.pSubjectDiff.textContent;p.input(after);const request=p.check();assert.equal(e.pSubjectDiff.textContent,review);
 await click('Сохранить');assert.deepEqual(log,['stage']);assert.equal(e.pLocationDraft.hidden,false);
 assert.equal(e.pNewLocation.value,after);assert.equal(e.pSubjectDiff.textContent,review);
 const question=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).filter(n=>!n.hidden);
 assert.equal(question.find(n=>n.id==='pPartialWarning').textContent,'Несохранённые изменения места будут потеряны. Сохранить только тему?');
 const accept=question.find(n=>n.id==='pPartialSave');assert.equal(accept.textContent,'Сохранить только тему');assert.ok(!accept.disabled);
 const saving=accept.onclick();assert.deepEqual(log,['stage','confirm']);assert.equal(e.pLocationDraft.hidden,true);resolve(view);await request;assert.equal(p.text(),'');
 finish(null);await saving;assert.deepEqual(log,['stage','confirm']);
});
