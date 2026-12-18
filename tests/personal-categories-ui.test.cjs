'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before=['А, Б; В','а'],after=['а','А, Б; В'];
const ok={owner,before,after};
async function page(fields={},check=()=>ok){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],zone={id:'UTC',timeZone:'UTC'};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const item={owner,revision,categories:before,sensitivity:'Private',subject:'Планы',location:'Зал',busy:'Busy',reminderSet:false,
  startZone:zone,endZone:zone,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item,categories:[]}))}),
  personalInspect:()=>item,personalTimePreview(){},personalLocationPreview(){},personalBusyCheck(){},personalReminderCheck(){},personalSensitivityCheck(){},
  personalEditPending:()=>({owner,items:[]}),personalBusyReconcile(){},personalReminderReconcile(){},personalSensitivityReconcile(){},
  personalCategoriesCheck:check&&((...args)=>{calls.push(args);return check();})};
 for(const field of ['Subject','Location','Time','Busy','Reminder','Sensitivity','Categories']){
  api[`personal${field}Stage`]=()=>{writes.push(field);return {owner,before:item.subject,after:'Дом',token:'T'};};
  api[`personal${field}Confirm`]=()=>writes.push('confirm');api[`personal${field}Discard`]=()=>{};
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();e.pCategories.value='Черновик';await e.pList.onclick();
 const open=async id=>{e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();};await open('one');assert.equal(e.pDetail.hidden,false);
 const edit=e.pEditCategories,button=e.pCheckCategories;
 return {e,calls,writes,open,edit,button,text:()=>e.pCategoriesDiff.textContent,change(value){edit.value=value;edit.oninput();},
  unlock(){button.disabled=false;context.lock(false);},warning:writeWarning=>context.applyWriteMode({writeWarning})};
}
test('После конфиденциальности — доступная сверка категорий',()=>{
 const box=html.match(/id="pSensitivityDiff"[^>]*><\/p><\/fieldset>\s*(<fieldset id="pCategoriesDraft" hidden>[\s\S]*?<\/fieldset>)/)?.[1]||'';
 assert.match(box,/<legend>[^<]*категори/i);assert.match(box,/<label for="pEditCategories">[^<]+<textarea id="pEditCategories"[^>]*aria-describedby="pEditCategoriesHint"/);
 assert.match(box,/id="pEditCategoriesHint"/);assert.match(box,/<button id="pCheckCategories" type="button"/);assert.match(box,/id="pCategoriesDiff" role="status"/);
});
test('Порядок, разделители, явная очистка и независимый черновик создания',async()=>{
 let reply=ok;const {e,edit,button,change,text,calls,writes,unlock}=await page({},()=>reply);
 assert.equal(edit.value,before.join('\n'));await button.onclick();change(after.join('\n'));
 const run=button.onclick();unlock();unlock();assert.ok(button.disabled);await button.onclick();await run;
 assert.equal(text(),'Ящик: a@example.invalid\nБыло:\n• А, Б; В\n• а\nСтало:\n• а\n• А, Б; В\nНичего не сохранено.');
 assert.match(text(),/Было:.*Стало:.*Ничего не сохранено/s);change('');assert.equal(text(),'');reply={...ok,after:[]};await button.onclick();
 assert.equal(text(),'Ящик: a@example.invalid\nБыло:\n• А, Б; В\n• а\nСтало: убрать все категории\nНичего не сохранено.');assert.deepEqual(calls,[after,[]].map(v=>['a','one',JSON.stringify(before),JSON.stringify(v),revision]));
 assert.equal(e.pCategories.value,'Черновик');assert.deepEqual(writes,[]);
});
test('Проверка строк без нормализации, границы количества и UTF-16',async()=>{
 const names=['Я','я','😀'.repeat(127)+'а',...Array.from({length:17},(_,i)=>String(i))];
 const {change,button,calls,text}=await page({categories:[]},()=>({owner,before:[],after:names}));
 const invalid=['\0','\t','\r','\x85','\u061c','\u202e','\u2066','\u2028','\u2029','\ufffe','\uffff','\ud800','\udfff'];
 for(const value of ['а\nа','а\n','\nа',' а','а ','😀'.repeat(128),names.join('\n')+'\nещё',...invalid.map(c=>'х'+c+'х')]){
  change(value);await button.onclick();assert.match(text(),/Ничего не сохранено/);
 }
 change(names.join('\n'));await button.onclick();assert.deepEqual(calls,[['a','one','[]',JSON.stringify(names),revision]]);assert.match(text(),/Было:/);
});
test('Повреждение карточки не означает пустой список; запреты версии и метода',async()=>{
 for(const categories of [undefined,null,'а',{},[1],Array(1),[''],['а','а'],['а\nб']]){
  const {e}=await page({categories});assert.ok(e.pCategoriesDraft.hidden);assert.equal(e.pSensitivityDraft.hidden,false);
 }
 for(const p of [await page({revision:null}),await page({revision:'x'}),await page({},null)])assert.ok(p.e.pCategoriesDraft.hidden);
});
test('Проверяем весь ответ и не выводим посторонние данные',async()=>{
 let reply;const {change,button,text}=await page({},()=>reply);change(after.join('\n'));
 for(reply of [null,Object.create(ok),{...ok,extra:1},{...ok,owner:'чужое'},{...ok,before:after},{...ok,after:['А',before[0]]},{...ok,after:JSON.stringify(after)}]){
  await button.onclick();assert.match(text(),/Не удалось.*Ничего не сохранено/);assert.doesNotMatch(text(),/чужое|Было:/);
 }
});
test('Старые ответы и кнопки после правки, смены карточки или TB163+',async()=>{
 for(const action of ['edit','open','block']){
  let resolve;const pending=new Promise(r=>{resolve=r;});const {e,change,button,text,warning,calls}=await page({},()=>pending);
  change(after.join('\n'));const old=button.onclick,run=old();if(action==='edit'){change('Другое');change(after.join('\n'));}
  if(action==='open'){
   e.pCandidate.value='two';e.pCandidate.onchange();assert.equal(e.pCandidate.value,'one');
   const prompt=e.pBrowse.children.flatMap(n=>n.children);
   assert.equal(prompt.find(n=>n.id==='pDescriptionWarning')?.textContent,'Несохранённые изменения категорий будут потеряны. Изменить выбор записи?');
   await prompt.find(n=>n.id==='pDescriptionDrop').onclick();assert.equal(e.pCandidate.value,'two');
   await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);assert.equal(e.pEditCategories.value,before.join('\n'));
  }
  if(action==='block'){warning('TB163+');assert.ok(e.pCategoriesDraft.hidden);warning('');}
  resolve(ok);await run;assert.equal(text(),'');if(action!=='edit')await old();assert.equal(calls.length,1);
 }
});
test('Изменённые категории блокируют соседей и старое подтверждение',async()=>{
 const {e,change,writes,unlock}=await page();e.pNewSubject.value='Дом';e.pNewSubject.oninput();
 const stage=box=>box.children.find(b=>/^Подготовить/.test(b.textContent));
 const subject=stage(e.pSubjectActions);change('');unlock();unlock();
 for(const b of [subject,stage(e.pLocationActions),stage(e.pTimeActions),stage(e.pBusyDraft),stage(e.pReminderDraft),stage(e.pSensitivityDraft)]){assert.ok(b.disabled);await b.onclick();}
 assert.deepEqual(writes,[]);change(before.join('\n'));await subject.onclick();assert.deepEqual(writes,['Subject']);
 const save=e.pSubjectActions.children.find(b=>b.textContent==='Сохранить').onclick;change(' неверно');await save();assert.deepEqual(writes,['Subject']);
});
