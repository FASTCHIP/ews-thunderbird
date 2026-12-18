'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before='Зал',after='<Офис>',token='test-token';
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'},view={owner,before,after};
const prepare='Подготовить сохранение места',save='Сохранить место',subject='Подготовить сохранение';
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};}
async function page(methods={},draft='Черновик'){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,checked:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);for(const n of nodes)n.remove=()=>{this.children=this.children.filter(x=>x!==n);};},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},
  attrs:{},setAttribute(k,v){this.attrs[k]=String(v);},getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},
  addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))
  e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup),disabled:/\bdisabled\b/.test(markup),focus(){document.activeElement=this;}};
 e.pBrowse.append(e.pCandidate,e.pBrowseStatus,e.pDetail,e.pLocationReconcileActions,e.pLocationReconcileStatus,
  e.pSubjectDraft,e.pLocationDraft,e.pCheckDetails,e.pDetailsHint,e.pDetailsDiff);
 e.pSubjectDraft.append(e.pSubjectHint,e.pNewSubject,e.pSubjectActions,e.pSubjectDiff);
 e.pLocationDraft.append(e.pLocationHint,e.pNewLocation,e.pClearLocation,e.pCheckLocation,e.pLocationActions,e.pLocationDiff);
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id]??descendants(e.pBrowse).find(n=>n.id===id),createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],api={inspect:async()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),personalList:key=>({key,rows:['one','two'].map(id=>({...times,id}))}),
  personalInspect:()=>({...times,owner,subject:'Тема',location:before,revision}),personalLocationPreview:()=>view,
  personalLocationStage(...args){calls.push(['stage',...args]);return {...view,after:args[3],token};},
  personalLocationConfirm(t){calls.push(['confirm',t]);return {...view,verified:true};},personalLocationDiscard(t){calls.push(['discard',t]);},
  personalLocationReconcile(...args){calls.push(['check',...args]);return {owner,state:'target-present',verified:false};},
  personalSubjectStage(){calls.push(['subject']);return {owner,before:'Тема',after:'Иная',token:'s'};},personalSubjectDiscard(){},personalSubjectConfirm(){},...methods};
 const requests=[];
 for(const [name,fn] of Object.entries(api))if(typeof fn==='function')api[name]=function(...args){
  requests.push([name,...args]);return fn.apply(this,args);
 };
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pLocation.value=draft;e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 const input=value=>{e.pNewLocation.value=value;e.pNewLocation.oninput();};input(' '+after+' ');e.pNewSubject.value='Иная';e.pNewSubject.oninput();
 function button(label,box=e.pLocationActions){const b=box?.children.find(x=>x.textContent===label);assert.ok(b,label);assert.equal(b.type,'button');return b;}
 requests.length=0;
 return {e,document,requests,calls,input,button,stage:()=>button(prepare).onclick(),check:()=>button('Проверить сохранение места',e.pLocationReconcileActions),warn:writeWarning=>ctx.applyWriteMode({writeWarning})};
}
function descendants(root,live=false){
 if(live&&(root.hidden||root.inert||root.getAttribute('aria-hidden')==='true'))return [];
 return [root,...root.children.flatMap(n=>descendants(n,live))];
}
function partial(e,expected=true){
 const nodes=descendants(e.pBrowse,true).filter(n=>/^pPartial(Warning|Stay|Save)$/.test(n.id));
 assert.equal(nodes.length,expected?3:0,'Вопрос о потере темы внутри pBrowse');
 if(!expected)return;
 const warning=nodes.find(n=>n.id==='pPartialWarning');
 assert.equal(warning.getAttribute('role'),'alert');
 assert.equal(warning.textContent,'Несохранённые изменения темы будут потеряны. Сохранить только место?');
 function action(id,label){
  const b=nodes.find(n=>n.id===id);assert.ok(b&&!b.disabled,id);
  assert.equal(b.tag,'button');assert.equal(b.type,'button');assert.equal(b.textContent,label);
  assert.equal(b.getAttribute('aria-describedby'),warning.id);assert.equal(typeof b.onclick,'function');return b.onclick;
 }
 return {stay:action('pPartialStay','Остаться'),accept:action('pPartialSave','Сохранить только место')};
}
function question(e,external=false){
 const nodes=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children);
 const find=id=>nodes.find(n=>n.id===id);
 const stay=external?e.switchStay:find('pDescriptionStay'),drop=external?e.switchConfirm:find('pDescriptionDrop');
 if(external)assert.equal(e.switchNotice.hidden,false);
 assert.ok(stay&&drop&&!stay.hidden&&!drop.hidden&&!stay.disabled&&!drop.disabled,'Нет выбора при уходе из карточки');
 assert.match((external?e.switchText:find('pDescriptionWarning')).textContent,/\S/);
 assert.equal(e.owner.value,'a');assert.equal(e.pCandidate.value,'one');assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);
 return {stay,drop};
}
function selectTwo(e){e.pCandidate.value='two';e.pCandidate.onchange();return question(e);}
async function locationOnly(methods={}){
 const zone={id:'UTC',timeZone:'UTC'};
 const p=await page({personalTimePreview(){},personalInspect:()=>({...times,startZone:zone,endZone:zone,owner,subject:'Тема',location:before,revision}),...methods},'');
 const {e}=p;e.pNewSubject.value='Тема';e.pNewSubject.oninput();p.input(after);
 assert.equal(e.pNewStart.value,'2030-03-04T10:00');assert.equal(e.pNewEnd.value,'2030-03-04T11:00');
 return p;
}
const locationStage=['stage','a','one',before,after,revision];
const reviewText=comparison=>`Ящик: ${owner} · ${comparison} Без приглашений и без изменения темы. Изменения ещё не сохранены.`;
const officeReview=reviewText('До: «Зал» → После: «<Офис>».');
function restoreLocation({e}){
 const live=descendants(e.pBrowse,true),label='Вернуть исходное место';
 for(const field of [e.pDetail,e.pLocationDraft,e.pLocationHint,e.pNewLocation,e.pClearLocation])assert.ok(live.includes(field),field.id);
 const buttons=e.pLocationDraft.children.filter(b=>live.includes(b)&&b.textContent===label);
 assert.equal(buttons.length,1,`Прямая кнопка «${label}» в pLocationDraft`);
 const [b]=buttons;
 assert.equal(b.tag,'button');assert.equal(b.type,'button');assert.equal(b.getAttribute('aria-describedby'),'pLocationHint');
 assert.ok(!e.pLocationDraft.disabled&&!b.disabled);assert.equal(typeof b.onclick,'function');return b.onclick;
}
function locationState(p,value,clear,diff,focus){
 const {e,document}=p;
 assert.ok(!e.pDetail.hidden&&!e.pSubjectDraft.hidden&&!e.pLocationDraft.hidden);
 assert.equal(e.pNewLocation.value,value);assert.equal(e.pClearLocation.checked,clear);
 assert.equal(e.pLocationDiff.textContent,diff);assert.equal(document.activeElement,focus);
 assert.equal(e.pNewSubject.value,'Иная');assert.equal(e.pLocation.value,'Черновик');
}
for(const original of [before,''])test(`Локальный возврат места: ${original?'очистка поверх правки':'исходно пусто'}`,async()=>{
 const p=await page({personalInspect:()=>({...times,owner,subject:'Тема',location:original,revision})}),{e}=p;
 p.input(after);
 if(original){e.pClearLocation.checked=true;e.pClearLocation.onchange();assert.ok(e.pNewLocation.disabled);}
 e.pLocationDiff.textContent='Предыдущее сравнение';e.pNewSubject.focus();
 locationState(p,after,!!original,'Предыдущее сравнение',e.pNewSubject);
 await restoreLocation(p)();
 locationState(p,original,false,'',e.pNewLocation);assert.equal(e.pNewLocation.disabled,false);
 assert.deepEqual(p.requests,[]);assert.deepEqual(p.calls,[]);
});
test('Возврат места: старый обработчик инертен при повторном вводе и вопросе о переходе',async()=>{
 const p=await page(),{e}=p;p.input(after);const old=restoreLocation(p);
 p.input(after);e.pNewSubject.focus();await old();locationState(p,after,false,'',e.pNewSubject);
 const current=restoreLocation(p),q=selectTwo(e),focus=p.document.activeElement;
 await current();locationState(p,after,false,'',focus);assert.equal(question(e).stay,q.stay);
 await q.stay.onclick();await restoreLocation(p)();locationState(p,before,false,'',e.pNewLocation);
 assert.deepEqual(p.requests,[]);assert.deepEqual(p.calls,[]);
});
test('Возврат места: обзор защищён, Назад отзывает токен, старое сохранение инертно',async()=>{
 const p=await page(),{e}=p;p.input(after);const restore=restoreLocation(p);
 await p.stage();const confirm=p.button(save).onclick,focus=p.document.activeElement;
 await restore();locationState(p,after,false,officeReview,focus);assert.equal(p.button(save).onclick,confirm);
 assert.deepEqual(p.calls,[locationStage]);await p.button('Назад').onclick();
 const expected=[locationStage,['discard',token]];assert.deepEqual(p.calls,expected);
 assert.equal(e.pNewLocation.value,after);e.pNewSubject.focus();await restoreLocation(p)();
 locationState(p,before,false,'',e.pNewLocation);await confirm();partial(e,false);
 locationState(p,before,false,'',e.pNewLocation);assert.deepEqual(p.calls,expected);
 assert.deepEqual(p.requests,[['personalLocationStage',...locationStage.slice(1)],['personalLocationDiscard',token]]);
});
test('Одно место «очистить»: два обзора, Назад отзывает каждый токен без записи',async()=>{
 const p=await locationOnly({personalLocationStage(...args){
  p.calls.push(['stage',...args]);return {...view,after:args[3],token:args[3]===''?'erase':'literal'};
 }}),{e}=p;
 const expected=[],reviews=[],stale=[];p.input('очистить');
 for(const clear of [false,true]){
  e.pClearLocation.checked=clear;e.pClearLocation.onchange();assert.equal(e.pNewLocation.value,'очистить');
  await p.stage();expected.push(['stage','a','one',before,clear?'':'очистить',revision]);assert.deepEqual(p.calls,expected);
  if(clear)await stale[0]();assert.deepEqual(p.calls,expected);
  reviews.push(e.pLocationDiff.textContent);stale.push(p.button(save).onclick);
  await p.button('Назад').onclick();expected.push(['discard',clear?'erase':'literal']);
  assert.deepEqual(p.calls,expected);assert.equal(e.pLocationDiff.textContent,'');p.button(prepare);
  await stale.at(-1)();assert.deepEqual(p.calls,expected);
 }
 assert.deepEqual(reviews,[reviewText('До: «Зал» → После: «очистить».'),reviewText('До: «Зал» → После: очистить.')]);
});
test('Обзор без исходного места',async()=>{
 const p=await page({personalInspect:()=>({...times,owner,subject:'Тема',location:'',revision}),
  personalLocationStage(...args){p.calls.push(['stage',...args]);return {owner,before:'',after:'Офис',token};}});
 p.input('Офис');await p.stage();assert.deepEqual(p.calls,[['stage','a','one','','Офис',revision]]);
 assert.equal(p.e.pLocationDiff.textContent,reviewText('До: не указано → После: «Офис».'));
});
async function partialLocation(){
 const p=await locationOnly(),{e}=p;
 assert.ok(!e.pSubjectDraft.hidden&&!e.pSubjectDraft.disabled);
 e.pNewSubject.value='Иная';e.pNewSubject.oninput();await p.stage();partial(e,false);
 const review=e.pLocationDiff.textContent,click=p.button(save).onclick;assert.equal(review,officeReview);
 await click();const q=partial(e);
 function intact(){
  assert.deepEqual(p.calls,[locationStage]);assert.ok(!e.pDetail.hidden&&!e.pLocationDraft.hidden);
  assert.equal(e.pLocationDiff.textContent,review);assert.equal(e.pNewSubject.value,'Иная');assert.equal(e.pNewLocation.value,after);
 }
 intact();return {p,e,click,q,intact};
}
test('Место: правка темы требует нового согласия',async()=>{
 const {p,e,click,q,intact}=await partialLocation();
 await click();intact();assert.equal(partial(e).accept,q.accept);
 await q.stay();partial(e,false);await q.accept();intact();
 const next=p.button(save);assert.ok(!next.disabled&&!next.hidden);
 await next.onclick();const fresh=partial(e);intact();
 await q.accept();intact();assert.equal(partial(e).accept,fresh.accept);
 const pending=fresh.accept();await fresh.accept();await pending;await click();partial(e,false);
 assert.deepEqual(p.calls,[locationStage,['confirm',token]]);
});
test('Место: подмена темы без события отменяет согласие',async()=>{
 const {p,e,q}=await partialLocation();e.pNewSubject.value='Другая';
 await q.accept();assert.ok(!p.calls.some(c=>c[0]==='confirm'));
});
for(const back of [true,false])test(`Место: ${back?'Назад':'смена карточки'} отзывает обзор и согласие`,async()=>{
 const {p,e,q,click}=await partialLocation();
 if(back){await p.button('Назад').onclick();p.button(prepare);}
 else {await selectTwo(e).drop.onclick();assert.equal(e.pCandidate.value,'two');await e.pOpen.onclick();p.input(after);}
 partial(e,false);await p.stage();await q.accept();await click();
 assert.deepEqual(p.calls,[locationStage,['discard',token],['stage','a',back?'one':'two',before,after,revision]]);
});
test('Место без правки темы сохраняется без вопроса',async()=>{
 const p=await locationOnly();await p.stage();partial(p.e,false);
 await p.button(save).onclick();partial(p.e,false);assert.deepEqual(p.calls,[locationStage,['confirm',token]]);
});
for(const route of ['выбор','ящик','вкладка'])for(const stay of [true,false]){
 test(`Только место, ${route}: ${stay?'остаться и сохранить':'отбросить'}`,async()=>{
  const p=await locationOnly(),{e}=p;await p.stage();const click=p.button(save).onclick;
  const stage=['stage','a','one',before,after,revision];let q;
  if(route==='выбор')q=selectTwo(e);
  else{
   if(route==='ящик'){e.owner.value='b';await e.owner.onchange();}else await e.tabNew.onclick();
   q=question(e,true);
  }
  await click();assert.deepEqual(p.calls,[stage]);assert.equal(e.pNewSubject.value,'Тема');assert.equal(e.pNewLocation.value,after);
  await (stay?q.stay:q.drop).onclick();
  if(stay){
   assert.equal(e.owner.value,'a');assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);
   assert.equal(e.pCandidate.value,'one');assert.equal(p.button(save).onclick,click);assert.deepEqual(p.calls,[stage]);
  }else{
   assert.ok(e.pDetail.hidden);
   if(route==='выбор')assert.equal(e.pCandidate.value,'two');
   if(route==='ящик')assert.equal(e.owner.value,'b');
   if(route==='вкладка')assert.ok(e.personalForm.hidden&&!e.newForm.hidden);
   assert.deepEqual(p.calls,[stage,['discard',token]]);
  }
  await click();await click();assert.deepEqual(p.calls,[stage,[stay?'confirm':'discard',token]]);
 });
}
test('Только место: после «Остаться» поздний токен отзывается, новый обзор сохраняется',async()=>{
 const d=deferred();let count=0;
 const p=await locationOnly({personalLocationStage(...args){p.calls.push(['stage',...args]);return ++count===1?d.promise:{...view,token};}});
 const stage=['stage','a','one',before,after,revision],late=p.stage();assert.deepEqual(p.calls,[stage]);
 await p.e.tabNew.onclick();await question(p.e,true).stay.onclick();assert.equal(p.e.personalForm.hidden,false);
 d.resolve({...view,token:'late'});await late;assert.deepEqual(p.calls,[stage,['discard','late']]);
 await p.stage();await p.button(save).onclick();assert.deepEqual(p.calls,[stage,['discard','late'],stage,['confirm',token]]);
});
test('Обзор, отмена, ввод и однократное подтверждение',async()=>{
 const d=deferred(),p=await page({personalLocationConfirm(t){p.calls.push(['confirm',t]);return d.promise;}}),{e,button}=p;
 await p.stage();assert.equal(e.pLocationDiff.textContent,officeReview);
 const old=button(save).onclick;button('Назад').onclick();await p.stage();p.input(after);await p.stage();await old();
 const click=button(save).onclick,asking=click();assert.ok(!p.calls.some(c=>c[0]==='confirm'));await asking;
 const late=partial(e).accept();await click();assert.ok(e.pSubjectDraft.hidden&&e.pLocationDraft.hidden&&e.pDetail.hidden);
 d.resolve({...view,verified:true});await late;assert.match(e.pBrowseStatus.textContent,/сохранено.*проверено/i);assert.equal(e.pLocation.value,'Черновик');
 const args=['stage','a','one',before,after,revision];assert.deepEqual(p.calls,[args,['discard',token],args,['discard',token],args,['confirm',token]]);
});
test('Поздний токен после ввода, сброса или запрета отзывается',async()=>{
 for(const reset of [p=>p.input(after),async p=>{
  await selectTwo(p.e).drop.onclick();assert.equal(p.e.pCandidate.value,'two');assert.ok(p.e.pDetail.hidden);
 },p=>{p.warn('Запрет');p.warn('');}]){
  const d=deferred(),p=await page({personalLocationStage:()=>d.promise});const late=p.stage();await reset(p);d.resolve({...view,token});await late;
  assert.deepEqual(p.calls,[['discard',token]]);assert.equal(p.e.pLocationDiff.textContent,'');
 }
});
test('Подготовка и обзор исключают параллельную запись обоих полей',async()=>{
 const d=deferred(),p=await page({personalLocationStage(){p.calls.push(['stage']);return d.promise;}});
 const theme=p.button(subject,p.e.pSubjectActions).onclick,place=p.button(prepare).onclick,late=place();await place();await theme();
 d.resolve({...view,token});await late;await theme();p.button('Назад').onclick();await theme();await place();
 assert.deepEqual(p.calls,[['stage'],['discard',token],['subject']]);
});
test('Очистка только по галке; неизвестность и отдельная проверка без повтора',async()=>{
 const p=await page(),{e}=p;assert.equal(p.check().hidden,false);p.input(' ');await p.stage();assert.deepEqual(p.calls,[]);
 e.pClearLocation.checked=true;e.pClearLocation.onchange();await p.stage();assert.equal(e.pLocationDiff.textContent,reviewText('До: «Зал» → После: очистить.'));
 await p.button(save).onclick();await partial(e).accept();assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
 await p.check().onclick();assert.match(e.pLocationReconcileStatus.textContent,/место соответствует запрошенному изменению.*не подтверждено.*Не повторяйте/i);
 assert.deepEqual(p.calls,[['stage','a','one',before,'',revision],['confirm',token],['check','a','one']]);
});
test('Запрет отзывает обзор, но оставляет простую сверку',async()=>{
 const p=await page();await p.stage();const old=p.button(save).onclick;p.warn('Запрет');await old();assert.ok(p.check().hidden);
 assert.equal(p.e.pLocationActions.children.length,0);await p.e.pCheckLocation.onclick();assert.match(p.e.pLocationDiff.textContent,/НЕ сохранены/);
 assert.deepEqual(p.calls.map(c=>c[0]),['stage','discard']);
});
test('Без полного набора методов записи остаётся простая сверка',async()=>{
 for(const name of ['personalLocationStage','personalLocationDiscard','personalLocationConfirm']){
  const p=await page({[name]:undefined});assert.equal(p.e.pLocationActions.children.length,0);
  await p.e.pCheckLocation.onclick();assert.match(p.e.pLocationDiff.textContent,/НЕ сохранены/);
 }
 assert.ok((await page({personalLocationReconcile:null})).check().hidden);
});
test('После открытия проверка не повторяет запись и не обновляет другую карточку',async()=>{
 const d=deferred(),p=await page({personalLocationReconcile(...args){p.calls.push(args);return d.promise;}});
 const check=p.check().onclick,late=check();await check();await p.stage();await p.button(subject,p.e.pSubjectActions).onclick();
 await p.e.pOpen.onclick();await question(p.e).drop.onclick();assert.equal(p.e.pDetail.hidden,false);
 assert.equal(p.e.pNewLocation.value,before);assert.equal(p.e.pNewSubject.value,'Тема');
 d.resolve({owner,state:'target-present',verified:false});await late;await check();
 assert.deepEqual(p.calls,[['a','one']]);assert.equal(p.e.pLocationReconcileStatus.textContent,'');
});
test('Позднее подтверждение не меняет новую карточку и блокирует подготовку темы',async()=>{
 const d=deferred();let count=0;
 const p=await page({personalLocationConfirm:()=>{count++;return d.promise;}});await p.stage();
 const asking=p.button(save).onclick();assert.equal(count,0);await asking;
 const late=partial(p.e).accept();assert.equal(count,1);
 await p.e.pOpen.onclick();p.e.pNewSubject.value='Иная';p.e.pNewSubject.oninput();await p.button(subject,p.e.pSubjectActions).onclick();
 const status=p.e.pBrowseStatus.textContent;d.resolve({...view,verified:true});await late;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls.map(c=>c[0]),['stage']);
});
test('Чужой обзор отзывается, неподходящий ответ проверки не раскрывается',async()=>{
 const p=await page({personalLocationStage:()=>({...view,owner:'чужой',token}),personalLocationReconcile:()=>({owner,state:'target-present',verified:true})});
 await p.stage();assert.deepEqual(p.calls,[['discard',token]]);assert.doesNotMatch(p.e.pLocationDiff.textContent,/чужой|test-token/);
 await p.check().onclick();assert.match(p.e.pLocationReconcileStatus.textContent,/Не удалось/);
});
