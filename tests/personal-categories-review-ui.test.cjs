'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before=['А, Б; В','а'],after=['а','А, Б; В'];
const change={owner,before,after},reply={...change,token:'Exact-T'};
const args=names=>['a','one',JSON.stringify(before),JSON.stringify(names),revision];
async function page(adapter=true,journal,missing){
 const e={},calls=[],close=[],p={e,calls,result:reply};
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){p.focus=this;},addEventListener(){},setAttribute(k,v){this[k]=v;},
  removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const box=e.pCategoriesDraft,edit=e.pEditCategories;
 box.append(edit,e.pCheckCategories,e.pCategoriesDiff);e.pBrowse.append(box);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const zone={id:'UTC',timeZone:'UTC'},item={owner,revision,categories:before,sensitivity:'Private',subject:'Планы',location:'Зал',busy:'Busy',reminderSet:false,
  startZone:zone,endZone:zone,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'};
 const editor={stage(...a){calls.push(a);return p.result;},discard(t){calls.push(['discard',t]);}};
 if(adapter==='confirm')editor.confirm=(...a)=>{calls.push(['confirm',...a]);return p.confirmed;};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item,categories:[]}))}),personalInspect:()=>item,
  personalTimePreview(){},personalLocationPreview(){},personalBusyCheck(){},personalReminderCheck(){},personalSensitivityCheck(){},
  personalCategoriesCheck(...a){calls.push(['сверка',...a]);return change;},personalSubjectStage(){calls.push('тема');return {owner,before:item.subject,after:'Дом',token:'S'};},
  personalSubjectConfirm(){calls.push('запись');},personalSubjectDiscard(){}};
 if(journal){
  api.personalCategoriesStage=editor.stage;
  api.personalCategoriesDiscard=(...a)=>calls.push(['discard',...a]);
  api.personalCategoriesConfirm=(...a)=>{
   calls.push(['confirm',...a]);if(p.confirmed)return p.confirmed;
   journal.push({field:'categories',id:'private-cat',at:Date.UTC(2031,4,18)});throw Error('Ответ потерян');
  };
  api.personalEditPending=(...a)=>{calls.push(['list',...a]);return {owner,items:journal};};
  api.personalCategoriesReconcile=(...a)=>{calls.push(['read',...a]);return {owner,state:'target-present',verified:false};};
  if(missing)delete api[missing];
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},editor,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(adapter?js.replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,undefined,editor);'):js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();e.pCategories.value='Черновик';await e.pList.onclick();
 const open=async id=>{e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();};await open('one');
 const choose=value=>{edit.value=value;edit.oninput();};if(missing!=='personalCategoriesCheck')choose(after.join('\n'));
 const buttons=()=>box.children.filter(n=>!n.hidden&&n.type==='button'&&n!==e.pCheckCategories);
 return Object.assign(p,{open,choose,buttons,close:()=>close.forEach(fn=>fn()),text:()=>e.pCategoriesDiff.textContent,
  warning:writeWarning=>context.applyWriteMode({writeWarning}),save:()=>buttons().find(n=>n.textContent==='Сохранить категории'),
  stage:()=>buttons().find(n=>/^Подготовить/.test(n.textContent)),back:()=>buttons().find(n=>n.textContent==='Назад')});
}
test('Штатная страница без API записи предлагает только сверку',async()=>{
 const p=await page(false);await p.e.pCheckCategories.onclick();assert.deepEqual(p.calls,[['сверка',...args(after)]]);
 assert.deepEqual(p.buttons(),[]);assert.match(p.text(),/Ничего не сохранено/);
});
test('Замена и очистка без записи, фокус, двойное нажатие и старые кнопки',async()=>{
 const p=await page();assert.ok(p.stage());assert.equal(p.stage()['aria-describedby'],'pEditCategoriesHint');
 const run=p.stage().onclick;await Promise.all([run(),run()]);assert.deepEqual(p.buttons(),[p.back()]);
 assert.equal(p.focus,p.back());assert.equal(p.back()['aria-describedby'],'pCategoriesDiff');assert.ok(p.e.pCheckCategories.disabled);
 assert.equal(p.text(),`Ящик: ${owner}\nБыло:\n• А, Б; В\n• а\nСтало:\n• а\n• А, Б; В\nНичего не сохранено.`);
 const back=p.back().onclick;back();back();await run();assert.equal(p.focus,p.e.pEditCategories);assert.equal(p.text(),'');
 p.choose('');p.result={...reply,after:[],token:'New'};await p.stage().onclick();back();
 assert.match(p.text(),/Стало: убрать все категории\nНичего не сохранено/);p.back().onclick();
 assert.deepEqual(p.calls,[args(after),['discard','Exact-T'],args([]),['discard','New']]);assert.equal(p.e.pCategories.value,'Черновик');
});
test('Смена карточки, ящика, выбора и закрытие отзывают даже поздний токен',async()=>{
 for(const action of [p=>p.close(),p=>p.open('two'),p=>{p.e.owner.value='b';return p.e.owner.onchange();},p=>{p.choose('');p.choose(after.join('\n'));}]){
  for(const late of [false,true]){
   const p=await page();let finish;if(late)p.result=new Promise(r=>{finish=r;});
   const run=p.stage().onclick,first=run();if(!late)await first;await action(p);finish?.(reply);await first;await run();
   assert.deepEqual(p.calls,[args(after),['discard','Exact-T']]);assert.equal(p.back(),undefined);assert.equal(p.text(),'');
  }
 }
});
test('Смена фокуса без новой правки не заменяет кнопку под указателем',async()=>{
 const p=await page(),stage=p.stage();p.e.pEditCategories.onchange();assert.equal(p.stage(),stage);
 await stage.onclick();assert.ok(p.back());p.back().onclick();
});
test('Открытый обзор темы исключает подготовку категорий',async()=>{
 const p=await page(),{e}=p;p.choose(before.join('\n'));e.pNewSubject.value='Дом';e.pNewSubject.oninput();
 await e.pSubjectActions.children.find(b=>/^Подготовить/.test(b.textContent)).onclick();
 p.choose('');await p.stage().onclick();assert.deepEqual(p.calls,['тема']);assert.equal(e.pNewSubject.value,'Дом');
});
test('Поздний ответ не заменяет новый обзор',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();
 p.choose('');p.result={...reply,after:[],token:'New'};await p.stage().onclick();const back=p.back();finish(reply);await first;
 assert.equal(p.back(),back);back.onclick();assert.deepEqual(p.calls,[args(after),args([]),['discard','Exact-T'],['discard','New']]);
});
test('Неверные строки не отправляются, неверный ответ отзывается',async()=>{
 const p=await page();for(const raw of [before.join('\n'),' а','а\nа','а\n']){p.choose(raw);await p.stage().onclick();}
 assert.deepEqual(p.calls,[]);p.choose(after.join('\n'));
 for(const patch of [{owner:'чужой'},{before:after},{after:JSON.stringify(after)},{extra:true}]){
  p.calls.length=0;p.result={...reply,...patch};await p.stage().onclick();assert.deepEqual(p.calls,[args(after),['discard','Exact-T']]);
  assert.equal(p.back(),undefined);assert.match(p.text(),/Не удалось.*Ничего не сохранено/);assert.doesNotMatch(p.text(),/Было|чужой/);
 }
});
test('Соседние правки не теряются и исключают обзор',async()=>{
 for(const [name,value] of [['pNewSubject','Дом'],['pNewLocation','Дом'],['pNewStart','2030-01-03T10:00'],['pNewBusy','Free'],['pReminderMode','on'],['pEditSensitivity','Personal']]){
  const p=await page(),field=p.e[name];field.value=value;field.oninput();await p.stage().onclick();
  assert.deepEqual(p.calls,[]);assert.equal(field.value,value);
 }
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});const first=p.stage().onclick();
 const place=p.e.pNewLocation;place.value='Дом';place.oninput();finish(reply);await first;
 assert.equal(place.value,'Дом');assert.equal(p.back(),undefined);assert.deepEqual(p.calls,[args(after),['discard','Exact-T']]);
});

test('Снятые элементы обзора или изменённая карточка исключают поздний ответ',async()=>{
 for(const detach of [p=>p.e.pDetail.textContent='Другой',p=>p.stage().isConnected=false,
   p=>p.e.pCategoriesDraft.children=p.e.pCategoriesDraft.children.filter(n=>n!==p.e.pCategoriesDiff)]){
  const p=await page(),gate=Promise.withResolvers();p.result=gate.promise;
  const run=p.stage().onclick();detach(p);gate.resolve(reply);await run;
  assert.deepEqual(p.calls,[args(after),['discard','Exact-T']]);assert.equal(p.back(),undefined);assert.equal(p.text(),'');
 }
});
const verified={...change,verified:true};
test('Штатный редактор категорий требует полный API',async()=>{
 for(const missing of ['personalEditPending',...['Check','Stage','Discard','Confirm','Reconcile'].map(s=>'personalCategories'+s)]){
  const p=await page(false,[],missing);assert.deepEqual(p.buttons(),[],missing);
  if(missing==='personalCategoriesCheck')assert.ok(p.e.pCategoriesDraft.hidden);
  else{await p.e.pCheckCategories.onclick();assert.deepEqual(p.calls,[['сверка',...args(after)]]);}
 }
 const p=await page(false,[]);p.confirmed=verified;
 await p.e.pCheckCategories.onclick();await p.stage().onclick();p.back().onclick();
 p.result={...reply,token:'New'};await p.stage().onclick();await p.save().onclick();
 assert.deepEqual(p.calls,[['сверка',...args(after)],args(after),['discard','Exact-T'],args(after),['confirm','New']]);
 assert.match(p.e.pBrowseStatus.textContent,/Категории сохранены и проверены/);
});
test('Потеря ответа: после перезапуска только явная сверка из списка, без повторной записи',async()=>{
 const journal=[],p=await page(false,journal);await p.stage().onclick();const save=p.save().onclick;
 await save();await save();assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);p.close();
 assert.deepEqual(p.calls,[args(after),['confirm','Exact-T']]);
 const {e,calls}=await page(false,journal);assert.deepEqual(calls,[]);await e.pEditPendingList.onclick();
 const choice=e.pEditPendingChoice,check=e.pEditPendingCheck;assert.match(choice.children[1].textContent,/^1\. Категории — /);
 choice.value=choice.children[1].value;await check.onclick();assert.deepEqual(calls,[['list','a']]);
 choice.onchange();const run=check.onclick;await run();await run();
 assert.deepEqual(calls,[['list','a'],['read','a','private-cat']]);
 assert.match(e.pEditPendingStatus.textContent,/совпадает.*не подтверждено.*Повторной записи не было/);
});
test('Замена и очистка требуют отдельного подтверждения и расходуют только токен',async()=>{
 for(const names of [after,[]]){
  const p=await page('confirm');p.choose(names.join('\n'));p.result={...reply,after:names};p.confirmed={...verified,after:names};
  assert.equal(p.save(),undefined);await p.stage().onclick();assert.deepEqual(p.calls,[args(names)]);
  assert.ok(p.save());assert.deepEqual(p.buttons(),[p.save(),p.back()]);assert.equal(p.focus,p.back());
  assert.equal(p.save()['aria-describedby'],'pCategoriesDiff');assert.doesNotMatch(p.text(),/Exact-T/);
  const save=p.save().onclick,back=p.back().onclick;await Promise.all([save(),save()]);back();await save();
  assert.deepEqual(p.calls,[args(names),['confirm','Exact-T']]);assert.deepEqual(p.buttons(),[]);
  assert.match(p.e.pBrowseStatus.textContent,/Категории сохранены и проверены/);assert.equal(p.e.pCategories.value,'Черновик');
 }
});
test('Старые кнопки не расходуют токен нового обзора',async()=>{
 const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick,back=p.back().onclick;
 back();p.result={...reply,token:'New'};await p.stage().onclick();await save();back();await p.save().onclick();
 assert.deepEqual(p.calls,[args(after),['discard','Exact-T'],args(after),['confirm','New']]);
});
test('Повреждение обзора, потеря привязки и соседние правки отзывают токен',async()=>{
 for(const alter of [e=>e.pCategoriesDiff.textContent+='!',e=>e.pCategoriesDiff.append({}),e=>e.pCategoriesDiff.hidden=true,
  e=>e.pCategoriesDraft.children=e.pCategoriesDraft.children.filter(n=>n!==e.pCategoriesDiff),e=>e.pCategoriesDiff={...e.pCategoriesDiff},
  e=>e.pEditCategories.value='',e=>e.pEditCategories.onchange=null,e=>e.pEditCategories.isConnected=false,
  e=>e.pDetail.textContent+='!',e=>e.pBrowse.hidden=true,e=>e.owner={...e.owner},e=>e.pCandidate.value='two',
  e=>e.writeWarning.textContent='Запрет',e=>e.pEditSensitivity.value='Personal',e=>e.pNewLocation.value='Дом',
  (e,s)=>s.disabled=true,(e,s)=>s['aria-describedby']='',(e,s,b)=>b.hidden=true,(e,s,b)=>b.onclick=null]){
  const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick;alter(p.e,p.save(),p.back());
  const place=p.e.pNewLocation.value;await save();await save();assert.equal(p.e.pNewLocation.value,place);
  assert.deepEqual(p.calls,[args(after),['discard','Exact-T']],String(alter));assert.equal(p.save(),undefined);
 }
});
test('Краткий запрет записи отзывает открытый обзор',async()=>{
 const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick;
 p.warning('Запрет');p.warning('');await save();assert.deepEqual(p.calls,[args(after),['discard','Exact-T']]);
});
test('Неопределённый ответ, другой порядок или разделители не дают успеха и повтора',async()=>{
 for(const result of [undefined,...[{verified:1},{owner:'иной'},{before:after},{after:before},{after:['а','А','Б','В']},
  {after:[after.join(',')]},{after:[after.join(';')]},{after:JSON.stringify(after)},{extra:true}].map(v=>({...verified,...v}))]){
  const p=await page('confirm');p.confirmed=result;const stage=p.stage().onclick;await stage();const save=p.save().onclick;
  await save();await save();await stage();assert.deepEqual(p.buttons(),[]);assert.deepEqual(p.calls,[args(after),['confirm','Exact-T']]);
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.doesNotMatch(p.e.pBrowseStatus.textContent,/сохранены и проверены/);
  assert.equal(p.e.pCategories.value,'Черновик');
 }
});
test('Позднее подтверждение не подменяет состояние другой карточки',async()=>{
 const p=await page('confirm'),gate=Promise.withResolvers();p.confirmed=gate.promise;await p.stage().onclick();
 const first=p.save().onclick();await p.open('two');const status=p.e.pBrowseStatus.textContent;gate.resolve(verified);await first;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls,[args(after),['confirm','Exact-T']]);
});
