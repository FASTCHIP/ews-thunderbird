'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),ok={owner,before:'off',after:'0'};
async function page(fields={},check=()=>ok){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){
  for(const node of nodes)node.remove=()=>{this.children=this.children.filter(n=>n!==node);};
  this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],zone={id:'UTC',timeZone:'UTC'};
 const item={owner,revision,reminderSet:false,busy:'Busy',subject:'Планы',location:'Зал',startZone:zone,endZone:zone,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 e.pBusyDraft.append(e.pNewBusy,e.pCheckBusy,e.pBusyDiff);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),
  personalInspect:()=>item,personalLocationPreview(){},personalTimePreview(){},personalDaysCheck(){},personalBusyCheck(){},
  personalEditPending:()=>({owner,items:[]}),personalBusyReconcile(){},
  personalReminderCheck:check&&((...args)=>{calls.push(args);return check();})};
 for(const name of ['Reminder','Busy','Subject','Location','Time','Days']){
  api[`personal${name}Stage`]=()=>{writes.push(name);return {owner,before:item.subject,after:'Новое',token:'review'};};
  api[`personal${name}Confirm`]=()=>writes.push('confirm');api[`personal${name}Discard`]=()=>{};
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};select('one');await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 return {e,calls,writes,select,button:e.pCheckReminder,text:()=>e.pReminderDiff.textContent,
  mode:value=>{e.pReminderMode.value=value;e.pReminderMode.onchange();},minutes:value=>{e.pReminderMinutes.value=value;e.pReminderMinutes.oninput();},
  unlock(){e.pReminderMinutes.disabled=false;context.lock(false);},
  warning:writeWarning=>context.applyWriteMode({writeWarning})};
}
test('После занятости — отдельная доступная сверка напоминания',()=>{
 const box=html.match(/id="pBusyDiff"[^>]*><\/p><\/fieldset>\s*(<fieldset id="pReminderDraft" hidden>[\s\S]*?<\/fieldset>)/)?.[1]||'';
 assert.equal((box.match(/aria-describedby="pEditReminderHint"/g)||[]).length,3);
 assert.match(box,/<p id="pEditReminderHint"/);assert.match(html,/id="pReminder"[^>]*aria-describedby="pReminderHint"/);
 assert.match(box,/<legend>[^<]*напоминан/i);assert.match(box,/<label for="pReminderMode">[^<]+<select id="pReminderMode"/);
 assert.match(box,/<label for="pReminderMinutes">[^<]+<input id="pReminderMinutes" type="number" min="0" max="20100" step="1"/);
 assert.match(box,/<button id="pCheckReminder" type="button"/);assert.match(box,/id="pReminderDiff" role="status"/);
});
test('Пусто не ноль; сверка по кнопке без записи и изменения формы создания',async()=>{
 const {e,mode,minutes,button,calls,writes,text,unlock}=await page({reminderMinutes:15});unlock();e.pReminder.value='30';
 assert.equal(e.pReminderMode.value,'off');assert.ok(e.pReminderMinutes.disabled);await button.onclick();mode('on');
 assert.ok(!e.pReminderMinutes.disabled);
 for(const value of ['', ' ', '-1','01','1.5','1e2','20101']){minutes(value);await button.onclick();}
 assert.deepEqual(calls,[]);minutes('0');await Promise.all([button.onclick(),button.onclick()]);
 assert.deepEqual(calls,[['a','one','off','0',revision]]);assert.ok(text().includes(owner));
 assert.match(text(),/Было: выключено.*Стало: в момент начала.*Ничего не сохранено/);
 assert.deepEqual(writes,[]);assert.equal(e.pReminder.value,'30');mode('off');assert.equal(text(),'');
});
test('Граница интервала и явное отключение',async()=>{
 const {e,mode,minutes,button,calls,text}=await page({reminderSet:true,reminderMinutes:0},()=>({owner,before:'0',after:calls.length===1?'20100':'off'}));
 assert.equal(e.pReminderMinutes.value,'0');minutes('20100');await button.onclick();assert.match(text(),/Стало: за 20100 мин/);
 mode('off');await button.onclick();assert.match(text(),/Было: в момент начала.*Стало: выключено/);
 assert.deepEqual(calls.map(c=>c.slice(2,4)),[['0','20100'],['0','off']]);
});
test('Недостоверная карточка, отсутствие метода или запрет записи исключают сверку',async()=>{
 for(const fields of [{revision:null},{revision:'x'},{reminderSet:undefined},{reminderSet:0},
  ...[undefined,null,'0',false,-1,1.2,20101,NaN].map(reminderMinutes=>({reminderSet:true,reminderMinutes}))])
  assert.ok((await page(fields)).e.pReminderDraft.hidden);
 assert.ok((await page({},null)).e.pReminderDraft.hidden);
 const {warning,e,button,calls,mode,minutes}=await page();mode('on');minutes('0');const run=button.onclick;
 warning('TB163+');assert.ok(e.pReminderDraft.hidden);await run();assert.deepEqual(calls,[]);
});
test('Нет доверия к неполному или подменённому ответу',async()=>{
 let result;const {mode,minutes,button,text}=await page({},()=>{if(!result)throw Error('чужое');return result;});mode('on');minutes('0');
 for(result of [null,Object.create(ok),{...ok,extra:true},{...ok,owner:'чужое'},{...ok,before:'0'},{...ok,after:0},{...ok,after:'00'}]){
  await button.onclick();assert.match(text(),/не удалось.*ничего не сохранено/i);assert.doesNotMatch(text(),/чужое|Было:/);
 }
});
test('Поздний ответ после правки, смены карточки или запрета отбрасывается',async()=>{
 for(const action of ['edit','select','block']){
  let resolve;const pending=new Promise(r=>{resolve=r;});const {mode,minutes,button,e,warning,select,text}=await page({},()=>pending);
  mode('on');minutes('0');const first=button.onclick();assert.ok(button.disabled);
  if(action==='edit'){minutes('5');minutes('0');}
  if(action==='select'){
   select('two');assert.equal(e.pCandidate.value,'one');assert.equal(e.pReminderMinutes.value,'0');
   const prompt=e.pBrowse.children.flatMap(n=>n.children);
   assert.equal(prompt.find(n=>n.id==='pDescriptionWarning')?.textContent,'Несохранённые изменения напоминания будут потеряны. Изменить выбор записи?');
   await prompt.find(n=>n.id==='pDescriptionDrop').onclick();assert.equal(e.pCandidate.value,'two');
   await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);assert.equal(e.pReminderMode.value,'off');
  }
  if(action==='block'){warning('TB163+');warning('');}
  resolve(ok);await first;assert.equal(text(),'');
 }
});
test('Правка напоминания блокирует сохранение остальных полей до возврата исходного значения',async()=>{
 const {e,mode,writes}=await page();mode('on');e.pNewBusy.value='Free';e.pNewBusy.onchange();
 const busy=e.pBusyDraft.children.find(b=>/^Подготовить/.test(b.textContent));assert.ok(busy.disabled);await busy.onclick();
 e.pNewBusy.value='Busy';e.pNewBusy.onchange();e.pNewSubject.value='Новое';e.pNewSubject.oninput();e.pNewLocation.value='Дом';e.pNewEnd.value='2030-01-02T12:00';
 const stage=e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 for(const b of [stage,e.pLocationActions.children[0],e.pTimeActions.children[0]]){assert.ok(b.disabled);await b.onclick();}
 assert.deepEqual(writes,[]);mode('off');await stage.onclick();assert.deepEqual(writes,['Subject']);assert.ok(e.pReminderDraft.disabled);
});
test('Для события на весь день подготовка дат заблокирована с пояснением',async()=>{
 const {e,mode,writes}=await page({allDay:true,start:'2030-01-02',end:'2030-01-03'});
 const group=e.pBrowse.children.find(n=>n.children.some(c=>c.id==='pDaysFirst'));
 const last=group.children.find(n=>n.id==='pDaysLast'),stage=group.children.find(n=>n.textContent==='Подготовить сохранение дат');
 last.value='2030-01-04';last.onchange();mode('on');assert.ok(stage.disabled);
 assert.match(group.children.find(n=>n.id==='pDaysWarning').textContent,/напоминан/);
 await stage.onclick();assert.deepEqual(writes,[]);mode('off');assert.equal(stage.disabled,false);
});
