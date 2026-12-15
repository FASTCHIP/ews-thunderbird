'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),change={owner,before:'off',after:'0'},reply={...change,token:'Exact-T'};
async function page(adapter='full',fields={},journal,missing){
 const e={},calls=[],close=[],p={e,calls,result:reply};
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){p.focus=this;},addEventListener(){},setAttribute(k,v){this[k]=v;},
  removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const box=e.pReminderDraft;box.append(e.pReminderMode,e.pReminderMinutes,e.pCheckReminder,e.pReminderDiff);e.pBrowse.append(box);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const zone={id:'UTC',timeZone:'UTC'},item={owner,revision,reminderSet:false,busy:'Busy',subject:'Планы',location:'Зал',startZone:zone,endZone:zone,
  start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 const editor={stage(...args){calls.push(args);return p.result;},discard(t){calls.push(['discard',t]);}};
 if(adapter==='partial')delete editor.discard;
 if(adapter==='confirm')editor.confirm=(...args)=>{calls.push(['confirm',...args]);return p.confirmed;};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),personalLocationPreview(){},personalTimePreview(){},personalDaysCheck(){},
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,personalBusyCheck(){},
  personalReminderCheck(){calls.push('check');return change;},personalSubjectStage(){calls.push('subject');return {owner,before:item.subject,after:'Дом',token:'S'};},
  personalSubjectConfirm(){calls.push('confirm');},personalSubjectDiscard(){}};
 if(journal){
  Object.assign(api,{personalReminderStage:editor.stage,personalReminderDiscard:editor.discard,
   personalReminderConfirm(...args){calls.push(['confirm',...args]);journal.push({field:'reminder',id:'attempt',at:Date.UTC(2030,0,2)});throw Error('Нет ответа');},
   personalEditPending(...args){calls.push(['list',...args]);return {owner,items:journal};},
   personalReminderReconcile(...args){calls.push(['read',...args]);return {owner,state:'target-present',verified:false};}});
  for(const field of ['Subject','Location','Time','Days'])api['personal'+field+'Reconcile']=()=>calls.push(field);
  if(missing)delete api[missing];
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},editor,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(adapter==='default'?js:js.replace('const personalBrowser=bindPersonalBrowser();','const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,editor);'),context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};select('one');await e.pOpen.onclick();
 const mode=value=>{e.pReminderMode.value=value;e.pReminderMode.onchange();},minutes=value=>{e.pReminderMinutes.value=value;e.pReminderMinutes.oninput();};
 const buttons=()=>box.children.filter(n=>!n.hidden&&n.type==='button'&&n!==e.pCheckReminder);
 mode('on');minutes('0');
 return Object.assign(p,{select,mode,minutes,buttons,hide:()=>close.forEach(fn=>fn()),text:()=>e.pReminderDiff.textContent,
  warning:writeWarning=>context.applyWriteMode({writeWarning}),save:()=>buttons().find(n=>n.textContent==='Сохранить напоминание'),
  stage:()=>buttons().find(n=>/^Подготовить/.test(n.textContent)),back:()=>buttons().find(n=>n.textContent==='Назад')});
}
test('Страница без методов записи и неполный адаптер: только сверка',async()=>{
 for(const adapter of ['default','partial']){const p=await page(adapter);await p.e.pCheckReminder.onclick();
  assert.deepEqual(p.buttons(),[]);assert.deepEqual(p.calls,['check']);assert.match(p.text(),/Ничего не сохранено/);}
});
test('Штатный редактор не предлагает запись без полного API',async()=>{
 for(const method of ['personalReminderStage','personalReminderDiscard','personalReminderConfirm','personalReminderReconcile','personalEditPending']){
  const p=await page('default',{},[],method);await p.e.pCheckReminder.onclick();
  assert.deepEqual(p.buttons(),[],method);assert.deepEqual(p.calls,['check']);
 }
});
test('Штатный редактор: Назад, потеря ответа и сверка после перезапуска только по выбору из списка',async()=>{
 const journal=[],p=await page('default',{},journal),args=['a','one','off','0',revision];
 assert.ok(p.stage());await p.stage().onclick();p.back().onclick();p.result={...reply,token:'second'};
 await p.stage().onclick();const save=p.save().onclick;await save();await save();
 assert.match(p.e.pBrowseStatus.textContent,/Не повторяйте.*Показать неподтверждённые изменения/);
 assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['confirm','second']]);p.hide();
 const next=await page('default',{},journal),{pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:check,pEditPendingStatus:status}=next.e;
 assert.deepEqual(next.calls,[]);await list.onclick();assert.match(choice.children[1].textContent,/^1\. Напоминание — /);
 choice.value=choice.children[1].value;await check.onclick();assert.deepEqual(next.calls,[['list','a']]);
 choice.onchange();await check.onclick();assert.deepEqual(next.calls,[['list','a'],['read','a','attempt']]);
 assert.match(status.textContent,/совпадает.*не подтверждено.*Повторной записи не было/);
});
test('Обзор без записи, доступный возврат и повторные нажатия',async()=>{
 const p=await page(),{e}=p;e.pReminder.value='30';assert.ok(p.stage());assert.equal(p.stage()['aria-describedby'],'pEditReminderHint');
 const run=p.stage().onclick;await Promise.all([run(),run()]);await e.pCheckReminder.onclick();
 assert.deepEqual(p.calls,[['a','one','off','0',revision]]);assert.match(p.text(),/Ящик: a@example\.invalid.*Было: выключено.*Стало: в момент начала.*Ничего не сохранено/);
 assert.deepEqual(p.buttons(),[p.back()]);assert.equal(p.focus,p.back());assert.equal(p.back()['aria-describedby'],'pReminderDiff');
 const back=p.back().onclick;back();back();await run();assert.equal(p.focus,e.pReminderMode);assert.equal(p.text(),'');
 p.minutes('15');p.result={...reply,after:'15',token:'new'};await p.stage().onclick();back();assert.match(p.text(),/Стало: за 15 мин/);
 p.back().onclick();assert.deepEqual(p.calls.slice(1),[['discard','Exact-T'],['a','one','off','15',revision],['discard','new']]);assert.equal(e.pReminder.value,'30');
});
test('Нулевой интервал, неверный ввод и отключение',async()=>{
 const p=await page('full',{reminderSet:true,reminderMinutes:0});
 for(const value of ['0','','01','20101']){p.minutes(value);await p.stage().onclick();}
 p.mode('off');p.result={...reply,before:'0',after:'off'};await p.stage().onclick();
 assert.deepEqual(p.calls,[['a','one','0','off',revision]]);assert.match(p.text(),/Было: в момент начала.*Стало: выключено/);
});
test('Правка, смена карточки, ящика и закрытие отзывают даже поздний токен',async()=>{
 for(const late of [false,true])for(const stop of [p=>{p.minutes('5');p.minutes('0');},p=>{p.mode('off');p.mode('on');},p=>p.select('two'),p=>{p.e.owner.value='b';return p.e.owner.onchange();},p=>p.hide()]){
  const p=await page();let finish;if(late)p.result=new Promise(r=>{finish=r;});
  const first=p.stage().onclick();if(!late)await first;const back=p.back()?.onclick;await stop(p);finish?.(reply);await first;back?.();
  assert.deepEqual(p.calls.slice(1),[['discard','Exact-T']]);assert.equal(p.back(),undefined);
 }
});
test('Поздний ответ не заменяет новый обзор',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();p.minutes('7');
 p.result={...reply,after:'7',token:'new'};await p.stage().onclick();const back=p.back();finish(reply);await first;
 assert.equal(p.back(),back);assert.match(p.text(),/за 7 мин/);back.onclick();assert.deepEqual(p.calls.slice(2),[['discard','Exact-T'],['discard','new']]);
});
test('Неверный ответ не показывается, его токен отзывается',async()=>{
 for(const bad of [{owner:'чужой'},{after:0},{before:'0'},{extra:true}]){const p=await page();p.result={...reply,...bad};await p.stage().onclick();
  assert.equal(p.back(),undefined);assert.deepEqual(p.calls.slice(1),[['discard','Exact-T']]);assert.match(p.text(),/Не удалось.*Ничего не сохранено/);}
});
test('Соседние правки сохраняются, параллельный обзор исключён',async()=>{
 const p=await page(),{e}=p;
 for(const id of ['pNewSubject','pNewLocation','pNewStart','pNewEnd','pNewBusy','pClearLocation']){
  const field=e[id],key=id==='pClearLocation'?'checked':'value',old=field[key],edit=key==='checked'?true:'Дом';
  field[key]=edit;await p.stage().onclick();assert.equal(field[key],edit);assert.deepEqual(p.calls,[]);field[key]=old;
 }
 const subject=e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');await p.stage().onclick();
 e.pNewSubject.value='Дом';e.pNewSubject.oninput();assert.ok(subject.disabled);await subject.onclick();p.back().onclick();
 assert.equal(e.pNewSubject.value,'Дом');assert.equal(p.calls.length,2);p.mode('off');await subject.onclick();assert.ok(e.pReminderDraft.disabled);
 e.pNewSubject.value='Планы';p.mode('on');await p.stage().onclick();assert.equal(p.calls.at(-1),'subject');
});
test('Правка места во время подготовки сохраняется, обзор отменяется',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();
 p.e.pNewLocation.value='Дом';p.e.pNewLocation.oninput();finish(reply);await first;
 assert.equal(p.e.pNewLocation.value,'Дом');assert.equal(p.back(),undefined);assert.deepEqual(p.calls.slice(1),[['discard','Exact-T']]);
});
test('Изменённые даты события на весь день не сбрасываются ради обзора',async()=>{
 const p=await page('full',{allDay:true,start:'2030-01-02',end:'2030-01-03'});
 const last=p.e.pBrowse.children.flatMap(n=>n.children).find(n=>n.id==='pDaysLast');
 last.value='2030-01-04';last.onchange();await p.stage().onclick();assert.deepEqual(p.calls,[]);assert.equal(last.value,'2030-01-04');
});
test('Отдельное подтверждение нуля и отключения: токен расходуется один раз, черновик остаётся',async()=>{
 for(const off of [false,true]){
  const p=await page('confirm',off?{reminderSet:true,reminderMinutes:0}:{}),{e}=p;
  e.pReminder.value='30';e.pSubject.value='Черновик';assert.equal(p.save(),undefined);
  const expected=off?{owner,before:'0',after:'off'}:change;
  if(off)p.mode('off');p.result={...expected,token:'Exact-T'};p.confirmed={...expected,verified:true};
  await p.stage().onclick();assert.ok(p.save());assert.deepEqual(p.buttons(),[p.save(),p.back()]);
  assert.equal(p.focus,p.back());assert.equal(p.save()['aria-describedby'],'pReminderDiff');
  const save=p.save().onclick,back=p.back().onclick;await Promise.all([save(),save()]);back();await save();
  assert.deepEqual(p.calls,[['a','one',expected.before,expected.after,revision],['confirm','Exact-T']]);
  assert.match(e.pBrowseStatus.textContent,/Напоминание сохранено и проверено/);assert.deepEqual(p.buttons(),[]);
  assert.equal(e.pReminder.value,'30');assert.equal(e.pSubject.value,'Черновик');
 }
});
test('Старые кнопки не подтверждают и не отменяют новый обзор',async()=>{
 const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick,back=p.back().onclick;
 back();p.result={...reply,token:'new'};await p.stage().onclick();await save();back();await p.save().onclick();
 assert.deepEqual(p.calls.slice(1),[['discard','Exact-T'],p.calls[0],['confirm','new']]);
});
test('Подмена обзора, полей, кнопок, карточки или запрет записи отзывает токен',async()=>{
 for(const alter of [e=>e.pReminderDiff.textContent+='!',e=>e.pReminderDiff.append({}),e=>e.pReminderDiff.hidden=true,
  e=>e.pReminderDraft.children=e.pReminderDraft.children.filter(n=>n!==e.pReminderDiff),e=>e.pReminderDiff={...e.pReminderDiff},
  e=>e.pReminderMode.onchange=null,e=>e.pReminderMinutes.value='1',e=>e.pReminderMinutes.isConnected=false,
  e=>e.pDetail.textContent+='!',e=>e.pBrowse.isConnected=false,e=>e.owner={...e.owner},e=>e.pCandidate.value='two',
  e=>e.writeWarning.textContent='Запрет',e=>e.pNewBusy.value='Free',e=>e.pNewLocation.value='Дом',
  (e,s)=>s.disabled=true,(e,s)=>s['aria-describedby']='', (e,s,b)=>b.hidden=true,(e,s,b)=>b.onclick=null]){
  const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick;alter(p.e,p.save(),p.back());
  const place=p.e.pNewLocation.value;await save();await save();assert.equal(p.e.pNewLocation.value,place);
  assert.deepEqual(p.calls.slice(1),[['discard','Exact-T']],String(alter));assert.equal(p.save(),undefined);
 }
});
test('Даже краткий запрет записи отменяет обзор и подготовку',async()=>{
 for(const late of [false,true]){
  const p=await page('confirm');let finish;if(late)p.result=new Promise(r=>{finish=r;});
  const first=p.stage().onclick();if(!late)await first;const save=p.save()?.onclick;
  p.warning('Запрет');p.warning('');finish?.(reply);await first;await save?.();
  assert.equal(p.save(),undefined);assert.deepEqual(p.calls.slice(1),[['discard','Exact-T']]);
 }
});
test('Неопределённый или неверный ответ не даёт успеха и повтора',async()=>{
 const ok={...change,verified:true};
 for(const result of [undefined,{...ok,verified:1},{...ok,owner:'иной'},{...ok,before:'0'},{...ok,after:0},{...ok,extra:true}]){
  const p=await page('confirm');p.confirmed=result;const stage=p.stage().onclick;await stage();const save=p.save().onclick;
  await save();await save();await stage();assert.deepEqual(p.buttons(),[]);assert.deepEqual(p.calls.slice(1),[['confirm','Exact-T']]);
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.doesNotMatch(p.e.pBrowseStatus.textContent,/сохранено и проверено/);
 }
});
test('Позднее подтверждение не меняет другую карточку',async()=>{
 const p=await page('confirm');let finish;p.confirmed=new Promise(r=>{finish=r;});await p.stage().onclick();
 const back=p.back().onclick,first=p.save().onclick();back();p.select('two');await p.e.pOpen.onclick();
 const status=p.e.pBrowseStatus.textContent;finish({...change,verified:true});await first;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls.slice(1),[['confirm','Exact-T']]);
});
