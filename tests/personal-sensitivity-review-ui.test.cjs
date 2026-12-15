'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),change={owner,before:'Private',after:'Personal'};
const reply={...change,token:'Exact-T'},args=['a','one','Private','Personal',revision];
async function page(adapter='full',fields={},configure){
 const e={},calls=[],close=[],p={e,calls,result:reply};
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){p.focus=this;},addEventListener(){},setAttribute(k,v){this[k]=v;},
  removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const box=e.pSensitivityDraft,edit=e.pEditSensitivity;
 box.append(edit,e.pCheckSensitivity,e.pSensitivityDiff);e.pBrowse.append(box);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const zone={id:'UTC',timeZone:'UTC'},item={owner,revision,sensitivity:'Private',subject:'Планы',location:'Зал',busy:'Busy',reminderSet:false,
  startZone:zone,endZone:zone,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',...fields};
 const editor={stage(...a){calls.push(a);return p.result;},discard(t){calls.push(['discard',t]);}};
 if(adapter==='confirm')editor.confirm=(...a)=>{calls.push(['confirm',...a]);return p.confirmed;};
 if(adapter==='partial')delete editor.discard;
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item,sensitivity:'Normal'}))}),personalInspect:()=>item,
  personalTimePreview(){},personalLocationPreview(){},personalBusyCheck(){},personalReminderCheck(){},personalDaysCheck(){},
  personalSensitivityCheck(){calls.push('сверка');return change;},personalSubjectStage(){calls.push('тема');return {owner,before:item.subject,after:'Дом',token:'S'};},
  personalSubjectConfirm(){calls.push('запись');},personalSubjectDiscard(){}};
 configure?.(api,calls);
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},editor,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(adapter==='default'?js:js.replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,editor);'),context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const open=async id=>{e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();};await open('one');
 const choose=value=>{edit.value=value;edit.onchange();};
 if(api.personalSensitivityCheck)choose('Personal');
 else{assert.ok(box.hidden);assert.equal(e.pCheckSensitivity.onclick,null);}
 const buttons=()=>box.children.filter(n=>!n.hidden&&n.type==='button'&&n!==e.pCheckSensitivity);
 return Object.assign(p,{open,choose,buttons,close:()=>close.forEach(fn=>fn()),text:()=>e.pSensitivityDiff.textContent,
  warning:writeWarning=>context.applyWriteMode({writeWarning}),save:()=>buttons().find(n=>n.textContent==='Сохранить конфиденциальность'),
  stage:()=>buttons().find(n=>/^Подготовить/.test(n.textContent)),back:()=>buttons().find(n=>n.textContent==='Назад')});
}
test('Страница без методов записи и неполный адаптер предлагают только сверку',async()=>{
 for(const mode of ['default','partial']){
  const p=await page(mode);await p.e.pCheckSensitivity.onclick();assert.deepEqual(p.calls,['сверка']);
  assert.deepEqual(p.buttons(),[]);assert.match(p.text(),/Ничего не сохранено/);
 }
});
test('Обзор без записи, двойное нажатие, возврат фокуса и старые кнопки',async()=>{
 const p=await page(),{e}=p;e.pSensitivity.value='Confidential';assert.ok(p.stage());
 assert.equal(p.stage()['aria-describedby'],'pEditSensitivityHint');const run=p.stage().onclick;
 await Promise.all([run(),run()]);assert.deepEqual(p.calls,[args]);assert.deepEqual(p.buttons(),[p.back()]);
 assert.equal(p.focus,p.back());assert.equal(p.back()['aria-describedby'],'pSensitivityDiff');
 assert.ok(p.text().includes(owner));assert.match(p.text(),/Было: Частный.*Стало: Личный.*Ничего не сохранено/);
 assert.doesNotMatch(p.text(),/Exact-T|прав[ао] доступа/i);assert.ok(e.pCheckSensitivity.disabled);
 const back=p.back().onclick;back();back();await run();assert.equal(p.focus,e.pEditSensitivity);assert.equal(p.text(),'');
 assert.deepEqual(p.calls,[args,['discard','Exact-T']]);p.result={...reply,token:'new'};await p.stage().onclick();back();
 p.choose('Normal');assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['discard','new']]);assert.equal(e.pSensitivity.value,'Confidential');
});
test('Закрытие, смена карточки, ящика или уровня отзывают и поздний токен',async()=>{
 for(const action of [p=>p.close(),p=>p.open('two'),p=>{p.e.owner.value='b';return p.e.owner.onchange();},p=>{p.choose('Normal');p.choose('Personal');}]){
  for(const late of [false,true]){
   const p=await page();let finish;if(late)p.result=new Promise(r=>{finish=r;});
   const run=p.stage().onclick,first=run();if(!late)await first;await action(p);finish?.(reply);await first;await run();
   assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(p.back(),undefined);assert.equal(p.text(),'');
  }
 }
});
test('Поздний ответ не заменяет новый обзор и не отзывает его токен',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();
 p.choose('Normal');p.result={...reply,after:'Normal',token:'new'};await p.stage().onclick();
 const back=p.back();finish(reply);await first;assert.equal(p.back(),back);assert.match(p.text(),/Стало: Обычный/);
 back.onclick();assert.deepEqual(p.calls,[args,['a','one','Private','Normal',revision],['discard','Exact-T'],['discard','new']]);
});
test('Исходный и неизвестный уровни не передаются адаптеру',async()=>{
 const p=await page();for(const value of ['Private','','private','toString']){
  p.choose(value);await p.stage().onclick();assert.equal(p.back(),undefined);
 }
 assert.deepEqual(p.calls,[]);
});
test('Ошибочный ответ отзывается и не подменяет обзор',async()=>{
 const p=await page();for(const patch of [{owner:'чужой'},{before:'Normal'},{after:'Private'},{extra:true}]){
  p.calls.length=0;p.result={...reply,...patch};await p.stage().onclick();assert.deepEqual(p.calls,[args,['discard','Exact-T']]);
  assert.equal(p.back(),undefined);assert.match(p.text(),/Не удалось.*Ничего не сохранено/);assert.doesNotMatch(p.text(),/Было|чужой/);
 }
});
test('Другие правки сохраняются и исключают одновременный обзор',async()=>{
 for(const [name,value] of [['pNewSubject','Дом'],['pNewLocation','Дом'],['pNewStart','2030-01-03T10:00'],['pNewBusy','Free'],['pReminderMode','on']]){
  const p=await page(),field=p.e[name];field.value=value;field.oninput();await p.stage().onclick();
  assert.deepEqual(p.calls,[]);assert.equal(field.value,value);
 }
 const p=await page(),{e}=p;p.choose('Private');e.pNewSubject.value='Дом';e.pNewSubject.oninput();
 await e.pSubjectActions.children.find(b=>/^Подготовить/.test(b.textContent)).onclick();p.choose('Personal');
 await p.stage().onclick();assert.deepEqual(p.calls,['тема']);
});
test('Правка дат события на весь день остаётся в карточке и блокирует обзор',async()=>{
 const p=await page('full',{allDay:true,start:'2030-01-02',end:'2030-01-03'});
 const last=p.e.pBrowse.children.flatMap(n=>n.children).find(n=>n.id==='pDaysLast');
 last.value='2030-01-04';last.onchange();await p.stage().onclick();
 assert.deepEqual(p.calls,[]);assert.equal(last.value,'2030-01-04');
});
test('Поздний ответ не стирает новую правку места',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();
 const place=p.e.pNewLocation;place.value='Дом';place.oninput();finish(reply);await first;
 assert.equal(place.value,'Дом');assert.equal(p.back(),undefined);assert.deepEqual(p.calls,[args,['discard','Exact-T']]);
});
const verified={...change,verified:true};
function nativePage(missing='',journal){
 return page('default',{},(api,calls)=>{
  for(const name of ['Subject','Location','Time','Days'])api['personal'+name+'Reconcile']=()=>calls.push(name);
  api.personalSensitivityStage=(...a)=>{calls.push(a);return reply;};
  api.personalSensitivityDiscard=(...a)=>calls.push(['discard',...a]);
  api.personalSensitivityConfirm=(...a)=>{
   calls.push(['confirm',...a]);
   if(journal){journal.push({field:'sensitivity',id:'attempt',at:Date.UTC(2031,4,17)});throw Error('Нет ответа');}
   return verified;
  };
  api.personalEditPending=(...a)=>{calls.push(['list',...a]);return {owner,items:journal};};
  api.personalSensitivityReconcile=(...a)=>{calls.push(['check',...a]);return {owner,state:'target-present',verified:false};};
  if(missing)delete api[missing];
 });
}
test('Штатный редактор передаёт параметры сверки и только токен для отмены и записи',async()=>{
 const p=await nativePage();assert.ok(p.stage());await p.stage().onclick();p.back().onclick();
 await p.stage().onclick();const save=p.save().onclick;await save();await save();
 assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['confirm','Exact-T']]);
 assert.match(p.e.pBrowseStatus.textContent,/Конфиденциальность сохранена и проверена/);
});
test('Отсутствие любого обязательного метода исключает подготовку',async()=>{
 for(const method of ['Check','Stage','Discard','Confirm','Reconcile','EditPending']){
  const p=await nativePage(method==='EditPending'?'personalEditPending':'personalSensitivity'+method);
  assert.deepEqual(p.buttons(),[],method);
  if(method!=='Check'){await p.e.pCheckSensitivity.onclick();assert.deepEqual(p.calls,['сверка']);}
 }
});
test('После потери ответа и перезапуска сверка только через явный выбор из журнала, без повтора записи',async()=>{
 const journal=[],p=await nativePage('',journal);await p.stage().onclick();const save=p.save().onclick;
 await save();await save();assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
 p.close();assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);
 const next=await nativePage('',journal),{pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:check,pEditPendingStatus:status}=next.e;
 assert.deepEqual(next.calls,[]);await list.onclick();assert.ok(check.disabled);
 assert.match(choice.children[1].textContent,/^1\. Конфиденциальность — /);
 choice.value=choice.children[1].value;await check.onclick();assert.deepEqual(next.calls,[['list','a']]);
 choice.onchange();await check.onclick();assert.deepEqual(next.calls,[['list','a'],['check','a','attempt']]);
 assert.match(status.textContent,/совпадает.*не подтверждено.*Повторной записи не было/);
});
test('Отдельное подтверждение расходует токен один раз и сохраняет черновик создания',async()=>{
 const p=await page('confirm'),{e}=p;e.pSubject.value='Черновик';e.pSensitivity.value='Confidential';
 assert.equal(p.save(),undefined);await p.stage().onclick();assert.deepEqual(p.calls,[args]);assert.ok(p.save());
 assert.deepEqual(p.buttons(),[p.save(),p.back()]);assert.equal(p.focus,p.back());assert.equal(p.save()['aria-describedby'],'pSensitivityDiff');
 assert.doesNotMatch(p.text(),/Exact-T|прав[ао] доступа/i);
 const save=p.save().onclick,back=p.back().onclick;p.confirmed=verified;await Promise.all([save(),save()]);back();await save();
 assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);assert.deepEqual(p.buttons(),[]);
 assert.match(e.pBrowseStatus.textContent,/Конфиденциальность сохранена и проверена/);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pSensitivity.value,'Confidential');
});
test('Старые обработчики не затрагивают новый обзор',async()=>{
 const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick,back=p.back().onclick;
 back();p.result={...reply,token:'new'};await p.stage().onclick();await save();back();await p.save().onclick();
 assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['confirm','new']]);
});
test('Повреждение обзора, потеря привязки и соседние правки исключают запись',async()=>{
 for(const alter of [e=>e.pSensitivityDiff.textContent+='!',e=>e.pSensitivityDiff.append({}),e=>e.pSensitivityDiff.hidden=true,
  e=>e.pSensitivityDraft.children=e.pSensitivityDraft.children.filter(n=>n!==e.pSensitivityDiff),e=>e.pSensitivityDiff={...e.pSensitivityDiff},
  e=>e.pEditSensitivity.value='Normal',e=>e.pEditSensitivity.oninput=null,e=>e.pEditSensitivity.isConnected=false,
  e=>e.pDetail.textContent+='!',e=>e.pBrowse.hidden=true,e=>e.owner={...e.owner},e=>e.pCandidate.value='two',
  e=>e.writeWarning.textContent='Запрет',e=>e.pReminderMode.value='on',e=>e.pNewBusy.value='Free',e=>e.pNewLocation.value='Дом',
  (e,s)=>s.disabled=true,(e,s)=>s['aria-describedby']='',(e,s,b)=>b.hidden=true,(e,s,b)=>b.onclick=null]){
  const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick;alter(p.e,p.save(),p.back());
  const place=p.e.pNewLocation.value;await save();await save();assert.equal(p.e.pNewLocation.value,place);
  assert.deepEqual(p.calls,[args,['discard','Exact-T']],String(alter));assert.equal(p.save(),undefined);
 }
});
test('Краткий запрет записи отзывает даже поздний токен',async()=>{
 for(const late of [false,true]){
  const p=await page('confirm');let finish;if(late)p.result=new Promise(r=>{finish=r;});
  const first=p.stage().onclick();if(!late)await first;const save=p.save()?.onclick;
  p.warning('Запрет');p.warning('');finish?.(reply);await first;await save?.();
  assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(p.save(),undefined);
 }
});
test('Неопределённый и неверный результат не дают успеха или повтора',async()=>{
 for(const result of [undefined,...[{verified:1},{owner:'иной'},{before:'Normal'},{after:'Private'},{extra:true}].map(v=>({...verified,...v}))]){
  const p=await page('confirm');p.confirmed=result;const stage=p.stage().onclick;await stage();const save=p.save().onclick;
  await save();await save();await stage();assert.deepEqual(p.buttons(),[]);assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.doesNotMatch(p.e.pBrowseStatus.textContent,/сохранена и проверена/);
 }
});
test('Позднее подтверждение не подменяет состояние другой карточки',async()=>{
 const p=await page('confirm');let finish;p.confirmed=new Promise(r=>{finish=r;});await p.stage().onclick();
 const first=p.save().onclick();await p.open('two');const status=p.e.pBrowseStatus.textContent;finish(verified);await first;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);
});
