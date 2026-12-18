'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const item={owner,revision,subject:'Тема',location:'Зал',startZone:zone,endZone:zone,start:'2030-01-03T10:00:00+00:00',end:'2030-01-03T11:00:00Z'};
const before={start:'2030-01-03T10:00:00.000Z',end:'2030-01-03T11:00:00.000Z'};
const after={start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const view={owner,zoneId:zone.id,before,after},staged={...view,token:'test-token'},verified={...view,verified:true};
const args=['a','one',item.start,item.end,zone.id,'2030-07-01T00:00','2030-07-01T01:30',revision];
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(methods={}){
 function element(tag){return {tag,value:'',textContent:'',dataset:{},hidden:false,disabled:false,children:[],focus(){document.activeElement=this;},
  append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}},
  replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this.append(...nodes);},
  addEventListener(){},setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];},removeAttribute(k){delete this[k];},querySelectorAll(){return [];}};}
 const e={},calls=[],allCalls=[],stack=[];
 for(const [markup,close,tag] of html.matchAll(/<(\/?)(\w+)\b[^>]*>/g)){
  if(close){if(stack.length)stack.pop();continue;}
  const id=markup.match(/\bid="([^"]+)"/)?.[1];
  if(!id&&!stack.length)continue;
  const node=element(tag);node.hidden=/\bhidden\b/.test(markup);
  if(id){node.id=id;e[id]=node;}
  if(stack.length)stack.at(-1).append(node);
  if((stack.length||id==='pBrowse')&&tag!=='input'&&tag!=='br')stack.push(node);
 }
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:[{id:'one',...item}]}),personalInspect:()=>item,
  personalTimePreview:()=>view,personalTimeStage:()=>staged,personalTimeConfirm:()=>verified,personalTimeDiscard(){},
  personalTimeReconcile:()=>({owner,state:'target-present',verified:false}),personalLocationPreview(){},
  personalLocationStage:()=>({owner,before:'Зал',after:'Дом',token:'l'}),personalLocationConfirm(){},personalLocationDiscard(){},
  personalSubjectStage:()=>({owner,before:'Тема',after:'Иная',token:'s'}),personalSubjectConfirm(){},personalSubjectDiscard(){},...methods};
 for(const [name,fn] of Object.entries(api))if(fn)api[name]=(...a)=>{
  allCalls.push([name,...a]);if(/Stage|Confirm|Discard|Reconcile|TimePreview/.test(name))calls.push([name,...a]);return fn(...a);
 };
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pTimeDraft.hidden,false);
 const initialStart=e.pStart.value;allCalls.length=0;
 e.pStart.value='2031-02-01T10:00';e.pNewStart.value=args[5];e.pNewEnd.value=args[6];e.pNewStart.oninput();
 e.pNewSubject.value='Иная';e.pNewLocation.value='Дом';
 function button(label,box=e.pTimeActions){const b=box?.children.find(x=>x.textContent===label);assert.ok(b,label);assert.equal(b.type,'button');return b;}
 return {e,calls,allCalls,document,button,initialStart,stage:()=>button('Подготовить перенос').onclick(),save:()=>button('Сохранить время').onclick,
  check:()=>button('Проверить сохранение времени',e.pTimeReconcileActions),warn:writeWarning=>ctx.applyWriteMode({writeWarning})};
}
function visible(box){return (box.children||[]).filter(n=>!n.hidden).flatMap(n=>[n,...visible(n)]);}
function noPartial(e){assert.ok(!visible(e.pBrowse).some(n=>/^pPartial(Warning|Stay|Save)$/.test(n.id)));}
function partial(e,loss='темы и места',target='время'){
 const nodes=visible(e.pBrowse),find=id=>nodes.find(n=>n.id===id);
 assert.equal(find('pPartialWarning')?.textContent,`Несохранённые изменения ${loss} будут потеряны. Сохранить только ${target}?`);
 function action(id,label){
  const b=find(id);assert.equal(b?.textContent,label);assert.equal(b.type,'button');assert.ok(!b.disabled);
  assert.equal(typeof b.onclick,'function');return b.onclick;
 }
 return {stay:action('pPartialStay','Остаться'),save:action('pPartialSave',`Сохранить только ${target}`)};
}
test('Только время: «Остаться» сохраняет обзор и все правки без подтверждения и отзыва',async()=>{
 const p=await page(),{e,calls}=p;await p.stage();const diff=e.pTimeDiff.textContent;
 await p.save()();assert.deepEqual(calls,[['personalTimeStage',...args]]);
 const old=partial(e);await old.stay();noPartial(e);await old.save();
 assert.deepEqual(calls,[['personalTimeStage',...args]]);
 assert.equal(e.pTimeDiff.textContent,diff);assert.equal(e.pTimeDraft.hidden,false);
 assert.equal(e.pSubjectDraft.hidden,false);assert.equal(e.pLocationDraft.hidden,false);
 assert.equal(e.pNewSubject.value,'Иная');assert.equal(e.pNewLocation.value,'Дом');
 assert.equal(e.pNewStart.value,args[5]);assert.equal(e.pNewEnd.value,args[6]);
 await p.save()();const fresh=partial(e);await old.save();assert.deepEqual(calls,[['personalTimeStage',...args]]);
 await Promise.all([fresh.save(),fresh.save()]);assert.deepEqual(calls,[['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
});
test('После вопроса подмена ввода или обзора без события не разрешает перенос',async()=>{
 for(const alter of [e=>e.pNewSubject.value='Другая',e=>e.pNewLocation.value='Офис',
  e=>e.pNewEnd.value='2030-07-01T02:00',e=>e.pTimeDiff.textContent+='!',
  e=>visible(e.pBrowse).find(n=>n.id==='pPartialWarning').textContent+='!']){
  const p=await page();await p.stage();await p.save()();const {save}=partial(p.e);
  alter(p.e);await save();await save();
  assert.ok(!p.calls.some(([name])=>name.endsWith('Confirm')),String(alter));
 }
});
test('Изменение окончания отзывает согласие даже после возврата к прежним значениям',async()=>{
 let first=true;const fresh={...staged,token:'fresh-token'};
 const p=await page({personalTimeStage(){if(first){first=false;return staged;}return fresh;}}),{e,calls}=p;
 await p.stage();await p.save()();const old=partial(e);
 e.pNewEnd.value='2030-07-01T02:00';e.pNewEnd.oninput();await old.save();
 const stage=['personalTimeStage',...args],prior=[stage,['personalTimeDiscard',staged.token]];
 assert.deepEqual(calls,prior);e.pNewEnd.value=args[6];e.pNewEnd.oninput();
 await p.stage();await p.save()();const current=partial(e);await old.save();await old.stay();
 assert.deepEqual(calls,[...prior,stage]);await Promise.all([current.save(),current.save()]);
 assert.deepEqual(calls,[...prior,stage,['personalTimeConfirm',fresh.token]]);
});
async function timeOnly(methods){
 const p=await page(methods),{e}=p;
 e.pStart.value=p.initialStart;
 e.pNewSubject.value=item.subject;e.pNewSubject.oninput();
 e.pNewLocation.value=item.location;e.pNewLocation.oninput();
 return p;
}
function intact(e){
 assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);assert.equal(e.pTimeDraft.hidden,false);
 assert.equal(e.pNewSubject.value,item.subject);assert.equal(e.pNewLocation.value,item.location);
 assert.equal(e.pNewStart.value,args[5]);assert.equal(e.pNewEnd.value,args[6]);
}
async function ask(e,source){
 const list=source==='pList';await e[source].onclick();
 const controls=list?e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children):[e.switchStay,e.switchConfirm];
 if(!list)assert.equal(e.switchNotice.hidden,false);
 const action=id=>{
  const b=list?controls.find(n=>n.id===id):e[id];assert.ok(b&&!b.hidden&&!b.disabled,id);return b.onclick;
 };
 const stay=action(list?'pDescriptionStay':'switchStay'),drop=action(list?'pDescriptionDrop':'switchConfirm');
 intact(e);return {stay,drop};
}
for(const source of ['pList','tabNew']){
 for(const reviewed of [false,true])for(const keep of [true,false]){
  test(`Только время: ${source} ${reviewed?'после':'до'} обзора — ${keep?'остаться':'отбросить'}`,async()=>{
   const p=await timeOnly(),{e,calls}=p,prior=[];
   if(reviewed){await p.stage();prior.push(['personalTimeStage',...args]);}
   const save=reviewed?p.save():null,{stay,drop}=await ask(e,source);
   if(save)await save();assert.deepEqual(calls,prior);intact(e);
   if(keep){
    await stay();intact(e);assert.deepEqual(calls,prior);
    if(!reviewed)await p.stage();
    const click=p.save();if(save)assert.equal(click,save);
    await click();noPartial(e);await click();
    assert.deepEqual(calls,[['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
   }else{
    await drop();await drop();if(save)await save();
    assert.equal(e.pDetail.hidden,true);assert.equal(e.personalForm.hidden,source==='tabNew');
    if(source==='pList')assert.equal(e.pCandidate.value,'');
    if(reviewed)prior.push(['personalTimeDiscard',staged.token]);
    assert.deepEqual(calls,prior);
   }
  });
 }
 test(`Только время: ${source}, поздний Stage после «Остаться» не заменяет новый обзор`,async()=>{
  const d=deferred(),fresh={...staged,token:'fresh-token'};let first=true;
  const p=await timeOnly({personalTimeStage(){if(!first)return fresh;first=false;return d.promise;}}),{e,calls}=p;
  const late=p.stage(),{stay}=await ask(e,source);await stay();intact(e);
  const stage=['personalTimeStage',...args];assert.deepEqual(calls,[stage]);
  d.resolve(staged);await late;assert.deepEqual(calls,[stage,['personalTimeDiscard',staged.token]]);
  assert.equal(e.pTimeDiff.textContent,'');intact(e);await p.stage();await p.save()();
  assert.deepEqual(calls,[stage,['personalTimeDiscard',staged.token],stage,['personalTimeConfirm',fresh.token]]);
 });
}
test('Сверка и перенос: одинаковые аргументы, обе границы, один confirm после снятия редакторов',async()=>{
 let hidden;const p=await page({personalTimeConfirm(){hidden=[e.pTimeDraft,e.pLocationDraft,e.pSubjectDraft].every(x=>x.hidden);return verified;}}),{e}=p;
 await e.pCheckTime.onclick();await p.stage();assert.match(e.pTimeDiff.textContent,/a@example.invalid.*Eastern Standard Time.*До:.*05:00 UTC-05:00.*06:00 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00.*Без приглашений.*других полей/i);
 assert.equal(p.button('Сохранить время')['aria-describedby'],'pTimeDiff');const click=p.save();await Promise.all([click(),click()]);
 const consent=partial(e);assert.deepEqual(p.calls,[['personalTimePreview',...args],['personalTimeStage',...args]]);
 await Promise.all([consent.save(),consent.save()]);
 assert.ok(hidden);assert.match(e.pBrowseStatus.textContent,/Время сохранено и проверено/);assert.equal(e.pStart.value,'2031-02-01T10:00');
 assert.deepEqual(p.calls,[['personalTimePreview',...args],['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
});
test('Фоновая сверка времени не блокирует возврат при показе карточки',async()=>{
 const gate=deferred(),p=await page({personalTimePreview:()=>gate.promise}),{e,document,allCalls}=p;
 const button=()=>p.button('Вернуть исходное время',e.pTimeDraft);
 const request=e.pCheckTime.onclick();assert.ok(button().disabled);
 document.hidden=true;gate.resolve(view);await request;
 assert.match(e.pTimeDiff.textContent,/Сверено с Exchange/);
 const reset=button().onclick;await reset();assert.deepEqual([e.pNewStart.value,e.pNewEnd.value],args.slice(5,7));
 document.hidden=false;assert.equal(button().disabled,false);
 await button().onclick();assert.deepEqual([e.pNewStart.value,e.pNewEnd.value],['2030-01-03T05:00','2030-01-03T06:00']);
 assert.deepEqual(allCalls,[['personalTimePreview',...args]]);
});
test('Возврат исходного времени Нью-Йорка: зима после летнего ввода, повтор и защита обзора',async()=>{
 const gate=deferred(),p=await page({personalTimeStage:()=>gate.promise}),{e,document,allCalls}=p;
 const box=e.pTimeDraft,label='Вернуть исходное время',summer=args.slice(5,7);
 const resets=()=>box.children.filter(b=>b.textContent===label&&!b.hidden&&!b.disabled);
 e.pSubject.value='Черновик';e.pLocation.value='Кафе';e.pEnd.value='2031-02-01T11:00';
 function state(pair,expected){
  assert.ok(!e.pBrowse.hidden&&!box.disabled&&visible(e.pBrowse).includes(box));
  for(const field of [e.pNewStart,e.pNewEnd,e.pTimeHint])assert.ok(visible(box).includes(field),field.id);
  assert.deepEqual([e.pNewStart.value,e.pNewEnd.value],pair);
  assert.deepEqual([e.pNewSubject.value,e.pNewLocation.value],['Иная','Дом']);
  assert.deepEqual([e.pSubject.value,e.pLocation.value,e.pStart.value,e.pEnd.value],
   ['Черновик','Кафе','2031-02-01T10:00','2031-02-01T11:00']);
  assert.deepEqual(allCalls,expected);noPartial(e);
 }
 function reset(){
  assert.equal(resets().length,1,label);const [b]=resets();
  assert.equal(b.tag,'button');assert.equal(b.type,'button');assert.equal(b['aria-describedby'],'pTimeHint');
  assert.equal(typeof b.onclick,'function');return b.onclick;
 }
 function original(expected){
  state(['2030-01-03T05:00','2030-01-03T06:00'],expected);
  assert.ok(document.activeElement===e.pNewStart);assert.equal(e.pTimeDiff.textContent,'');assert.equal(resets().length,0);
 }
 function edit(start,end){
  e.pNewStart.value=start;e.pNewStart.oninput();e.pNewEnd.value=end;e.pNewEnd.oninput();e.pNewEnd.focus();
 }
 state(summer,[]);e.pNewEnd.focus();const old=reset();await old();original([]);
 edit(...summer);await old();state(summer,[]);assert.ok(document.activeElement===e.pNewEnd);
 edit('',summer[1]);await reset()();original([]);
 edit(...summer);const stale=reset(),pending=p.stage(),prepared=[['personalTimeStage',...args]];
 state(summer,prepared);assert.equal(resets().length,0);await stale();state(summer,prepared);
 gate.resolve(staged);await pending;assert.equal(resets().length,0);
 const summary=e.pTimeDiff.textContent,save=p.button('Сохранить время'),back=p.button('Назад'),run=save.onclick;
 assert.match(summary,/До:.*05:00 UTC-05:00.*06:00 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00/);
 assert.ok(visible(box).includes(e.pTimeDiff));
 await stale();state(summer,prepared);assert.equal(e.pTimeDiff.textContent,summary);
 assert.ok(visible(box).includes(e.pTimeDiff));assert.equal(resets().length,0);
 for(const b of [save,back])assert.ok(visible(box).includes(b)&&!b.disabled);
 assert.equal(save.onclick,run);await back.onclick();
 const discarded=[...prepared,['personalTimeDiscard',staged.token]];state(summer,discarded);
 e.pNewEnd.focus();await reset()();original(discarded);await run();original(discarded);
});
test('Назад, изменение окончания и запрет отзывают обзор, старые кнопки не работают',async()=>{
 const p=await page(),{e}=p;await p.stage();const old=p.save();p.button('Назад').onclick();await p.stage();await old();
 e.pNewEnd.value='2030-07-01T02:00';e.pNewEnd.onchange();e.pNewEnd.value=args[6];await p.stage();const save=p.save();p.warn('Запрет');await save();
 assert.equal(e.pTimeActions.children.length,0);assert.ok(p.check().hidden);await e.pCheckTime.onclick();assert.match(e.pTimeDiff.textContent,/Сверено/);
 assert.deepEqual(p.calls.map(c=>c[0]),[...Array(3).fill(['personalTimeStage','personalTimeDiscard']).flat(),'personalTimePreview']);
});
test('Поздний токен после ввода, смены, сброса или краткого запрета отзывается',async()=>{
 for(const reset of [p=>p.e.pNewStart.oninput(),p=>p.e.pCandidate.onchange(),p=>p.e.pList.onclick(),p=>p.e.tabNew.onclick(),p=>{p.warn('Стоп');p.warn('');}]){
  const d=deferred(),p=await page({personalTimeStage:()=>d.promise}),late=p.stage();await reset(p);d.resolve(staged);await late;
  assert.deepEqual(p.calls,[['personalTimeStage',...args],['personalTimeDiscard',staged.token]]);assert.equal(p.e.pTimeDiff.textContent,'');
 }
});
test('Подготовка и обзор взаимно исключают тему, место и время',async()=>{
 for(const [box,label,name] of [['pSubjectActions','Подготовить сохранение','personalSubjectStage'],['pLocationActions','Подготовить сохранение места','personalLocationStage']]){
  const d=deferred(),p=await page({personalTimeStage:()=>d.promise}),other=p.button(label,p.e[box]).onclick,late=p.stage();
  await p.stage();await other();d.resolve(staged);await late;await other();await p.e.pCheckTime.onclick();p.button('Назад').onclick();await other();await p.stage();
  assert.deepEqual(p.calls.map(c=>c[0]),['personalTimeStage','personalTimeDiscard',name]);
 }
});
test('Отбрасываем неверный обзор и не подтверждаем неизвестный результат',async()=>{
 for(const patch of [{owner:'чужой'},{zoneId:'UTC'},{extra:true},{after:{...after,end:before.end}}]){
  const p=await page({personalTimeStage:()=>({...staged,...patch})});await p.stage();assert.deepEqual(p.calls[1],['personalTimeDiscard',staged.token]);
  assert.doesNotMatch(p.e.pTimeDiff.textContent,/чужой|test-token|После:/);
 }
 for(const reply of [null,{...verified,verified:false},{...verified,after:before},{...verified,extra:true}]){
  const p=await page({personalTimeConfirm(){if(!reply)throw Error('секрет');return reply;}});await p.stage();await p.save()();
  await partial(p.e).save();
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);await p.check().onclick();
  assert.match(p.e.pTimeReconcileStatus.textContent,/Время соответствует.*не подтверждено.*Не повторяйте/);
  assert.deepEqual(p.calls.slice(1),[['personalTimeConfirm',staged.token],['personalTimeReconcile','a','one']]);
 }
});
test('Сверка после открытия без повторной записи; поздний ответ не меняет новую карточку',async()=>{
 const d=deferred(),p=await page({personalTimeReconcile:()=>d.promise}),click=p.check().onclick,late=click();await click();await p.stage();
 await p.e.pOpen.onclick();assert.equal(p.e.pNewSubject.value,'Иная');
 const drop=p.e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionDrop');
 assert.ok(drop&&!drop.disabled);await drop.onclick();
 assert.equal(p.e.pNewSubject.value,item.subject);assert.notEqual(p.check().onclick,click);
 d.resolve({owner,state:'target-present',verified:false});await late;assert.equal(p.e.pTimeReconcileStatus.textContent,'');
 assert.deepEqual(p.calls,[['personalTimeReconcile','a','one']]);
 const q=await page({personalTimeReconcile:()=>({owner,state:'target-present',verified:true})});await q.check().onclick();assert.match(q.e.pTimeReconcileStatus.textContent,/Не удалось/);
});
test('Пока идёт подтверждение, новая карточка не запускает обзоры и не принимает старый результат',async()=>{
 const d=deferred(),p=await page({personalTimeConfirm:()=>d.promise}),{e}=p;await p.stage();const question=p.save()();
 const consent=partial(e);await question;const late=consent.save();
 await e.pOpen.onclick();const status=e.pBrowseStatus.textContent;
 e.pNewSubject.value='Иная';e.pNewLocation.value='Дом';e.pNewStart.value=args[5];e.pNewEnd.value=args[6];
 await p.stage();await p.button('Подготовить сохранение',e.pSubjectActions).onclick();await p.button('Подготовить сохранение места',e.pLocationActions).onclick();
 d.resolve(verified);await late;assert.equal(e.pBrowseStatus.textContent,status);assert.equal(e.pTimeDraft.hidden,false);
 assert.deepEqual(p.calls,[['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
});
for(const [field,actions,prepare,save,token] of [
 ['Time','pTimeActions','Подготовить перенос','Сохранить время',staged.token],
 ['Location','pLocationActions','Подготовить сохранение места','Сохранить место','l'],
 ['Subject','pSubjectActions','Подготовить сохранение','Сохранить','s']
])test(`Совместный ввод: отдельное сохранение ${field} не обходит вопрос о переходе`,async()=>{
 for(const source of ['list','tab'])for(const stay of [true,false]){
  const p=await page(),{e,calls}=p,box=e[actions];
  await p.button(prepare,box).onclick();const click=p.button(save,box).onclick;
  assert.deepEqual(calls.map(c=>c[0]),[`personal${field}Stage`]);const prior=structuredClone(calls);
  let choice;
  if(source==='list'){
   await e.pList.onclick();
   choice=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id===(stay?'pDescriptionStay':'pDescriptionDrop'));
  }else{
   await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);choice=stay?e.switchStay:e.switchConfirm;
  }
  assert.ok(choice&&!choice.disabled);await click();assert.deepEqual(calls,prior,source);noPartial(e);
  assert.equal(e.pNewSubject.value,'Иная');assert.equal(e.pNewStart.value,args[5]);
  await choice.onclick();if(stay)assert.equal(p.button(save,box).onclick,click);
  await click();await click();
  if(stay){
   const [loss,target]={Time:['темы и места','время'],Location:['темы и времени','место'],Subject:['места и времени','тему']}[field];
   const consent=partial(e,loss,target);assert.deepEqual(calls,prior,source);
   await consent.save();await consent.save();
  }else noPartial(e);
  assert.deepEqual(calls,[...prior,[`personal${field}${stay?'Confirm':'Discard'}`,token]],source);
 }
});
test('При неполном адаптере остаётся простая сверка',async()=>{
 for(const name of ['personalTimeStage','personalTimeConfirm','personalTimeDiscard']){
  const {e}=await page({[name]:null});assert.equal(e.pTimeActions.children.length,0);await e.pCheckTime.onclick();assert.match(e.pTimeDiff.textContent,/Сверено/);
 }
 assert.ok((await page({personalTimeReconcile:null})).check().hidden);
});
