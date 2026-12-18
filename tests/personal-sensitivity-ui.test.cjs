'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),ok={owner,before:'Private',after:'Personal'};
async function page(fields={},check=()=>ok){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],zone={id:'UTC',timeZone:'UTC'};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const item={owner,revision,sensitivity:'Private',subject:'Планы',location:'Зал',busy:'Busy',reminderSet:false,
  startZone:zone,endZone:zone,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item,sensitivity:'Normal'}))}),
  personalInspect:()=>item,personalTimePreview(){},personalLocationPreview(){},personalBusyCheck(){},personalReminderCheck(){},personalDaysCheck(){},
  personalEditPending:()=>({owner,items:[]}),personalBusyReconcile(){},personalReminderReconcile(){},
  personalSensitivityCheck:check&&((...args)=>{calls.push(args);return check();})};
 for(const field of ['Subject','Location','Time','Days','Busy','Reminder','Sensitivity']){
  api[`personal${field}Stage`]=()=>{writes.push(field);return {owner,before:item.subject,after:'Дом',token:'T'};};
  api[`personal${field}Confirm`]=()=>writes.push('confirm');api[`personal${field}Discard`]=()=>{};
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();e.pSensitivity.value='Confidential';await e.pList.onclick();
 const open=async id=>{e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();};await open('one');assert.equal(e.pDetail.hidden,false);
 const edit=e.pEditSensitivity,button=e.pCheckSensitivity;
 return {e,calls,writes,open,edit,button,text:()=>e.pSensitivityDiff.textContent,change(value){edit.value=value;edit.onchange();},
  unlock(){button.disabled=false;context.lock(false);},warning:writeWarning=>context.applyWriteMode({writeWarning})};
}
test('После напоминания — подписанная сверка четырёх уровней конфиденциальности',()=>{
 const box=html.match(/id="pReminderDiff"[^>]*><\/p><\/fieldset>\s*(<fieldset id="pSensitivityDraft" hidden>[\s\S]*?<\/fieldset>)/)?.[1]||'';
 assert.match(box,/<legend>[^<]*конфиденциальност/i);assert.match(box,/<label for="pEditSensitivity">[^<]+<select id="pEditSensitivity"/);
 assert.deepEqual([...box.matchAll(/<option value="(\w+)">([^<]+)</g)].map(m=>m.slice(1)),[['Normal','Обычный'],['Personal','Личный'],['Private','Частный'],['Confidential','Конфиденциальный']]);
 assert.match(box,/<button id="pCheckSensitivity" type="button"/);assert.match(box,/id="pSensitivityDiff" role="status"/);
});
test('Сверка по открытой карточке без записи и потери черновика создания',async()=>{
 const {e,edit,button,change,text,calls,writes,unlock}=await page();assert.equal(edit.value,'Private');
 for(const v of ['Private','','private','toString','Other']){change(v);await button.onclick();}
 change('Personal');const first=button.onclick();unlock();unlock();assert.ok(button.disabled);await button.onclick();await first;
 assert.deepEqual(calls,[['a','one','Private','Personal',revision]]);assert.ok(text().includes(owner));
 assert.match(text(),/Было: Частный.*Стало: Личный.*Ничего не сохранено/);assert.equal(e.pSensitivity.value,'Confidential');
 assert.deepEqual(writes,[]);change('Normal');assert.equal(text(),'');
});
test('Без исходного значения, версии, метода или при TB163+ сверка недоступна',async()=>{
 for(const fields of [{sensitivity:undefined},{sensitivity:'Other'},{sensitivity:['Normal']},{revision:null},{revision:'x'}])assert.ok((await page(fields)).e.pSensitivityDraft.hidden);
 assert.ok((await page({},null)).e.pSensitivityDraft.hidden);
 const {e,button,change,warning,calls}=await page();change('Personal');const run=button.onclick;warning('TB163+');
 assert.ok(e.pSensitivityDraft.hidden);await run();assert.deepEqual(calls,[]);
});
test('Подмена ящика, значений или состава ответа не даёт положительной сверки',async()=>{
 let reply;const {change,button,text}=await page({},()=>{if(!reply)throw Error('чужое');return reply;});change('Personal');
 for(reply of [null,Object.create(ok),{...ok,extra:true},{...ok,owner:'чужое'},{...ok,before:'Normal'},{...ok,after:'Private'}]){
  await button.onclick();assert.match(text(),/Не удалось.*Ничего не сохранено/);assert.doesNotMatch(text(),/чужое|Было:/);
 }
});
test('Ответ устарел после правки с возвратом, смены карточки или запрета',async()=>{
 for(const action of ['edit','open','block']){
  let resolve;const pending=new Promise(r=>{resolve=r;});const {e,change,button,text,warning}=await page({},()=>pending);
  change('Personal');const first=button.onclick();if(action==='edit'){change('Normal');change('Personal');}
  if(action==='open'){
   e.pCandidate.value='two';e.pCandidate.onchange();assert.equal(e.pCandidate.value,'one');
   const prompt=e.pBrowse.children.flatMap(n=>n.children);
   assert.equal(prompt.find(n=>n.id==='pDescriptionWarning')?.textContent,'Несохранённые изменения конфиденциальности будут потеряны. Изменить выбор записи?');
   await prompt.find(n=>n.id==='pDescriptionDrop').onclick();assert.equal(e.pCandidate.value,'two');
   await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);assert.equal(e.pEditSensitivity.value,'Private');
  }
  if(action==='block'){warning('TB163+');warning('');}
  resolve(ok);await first;assert.equal(text(),'');
 }
});
test('Другие поля и старое подтверждение нельзя сохранить при изменённой конфиденциальности',async()=>{
 const {e,change,writes,unlock}=await page();e.pNewSubject.value='Дом';e.pNewSubject.oninput();
 const stage=box=>box.children.find(b=>/^Подготовить/.test(b.textContent));
 const subject=stage(e.pSubjectActions);change('Personal');unlock();unlock();
 for(const b of [subject,stage(e.pLocationActions),stage(e.pTimeActions),stage(e.pBusyDraft),stage(e.pReminderDraft)]){assert.ok(b.disabled);await b.onclick();}
 assert.deepEqual(writes,[]);change('Private');await subject.onclick();assert.deepEqual(writes,['Subject']);
 const save=e.pSubjectActions.children.find(b=>b.textContent==='Сохранить');assert.ok(e.pSensitivityDraft.disabled);
 change('Normal');await save.onclick();assert.deepEqual(writes,['Subject']);
});
test('Сверка сохраняет черновик дат, но блокирует его запись до возврата исходного уровня',async()=>{
 const {e,change,button,writes,unlock}=await page({allDay:true,start:'2030-01-02',end:'2030-01-03'});
 const group=e.pBrowse.children.find(n=>n.children.some(c=>c.id==='pDaysFirst'));
 const last=group.children.find(n=>n.id==='pDaysLast'),stage=group.children.find(n=>n.textContent==='Подготовить сохранение дат');
 last.value='2030-01-04';last.onchange();change('Personal');await button.onclick();unlock();
 assert.ok(stage.disabled);assert.match(group.children.find(n=>n.id==='pDaysWarning').textContent,/конфиденциальност/);
 await stage.onclick();assert.deepEqual(writes,[]);change('Private');assert.equal(last.value,'2030-01-04');assert.equal(stage.disabled,false);
});
