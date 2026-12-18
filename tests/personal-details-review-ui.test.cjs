'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before={subject:'Планы',location:'Зал'},after={subject:'Обед',location:'Кафе'};
const reply={owner,before,after,token:'Exact-T'},args=['a','one','Планы','Зал','Обед','Кафе',revision];
async function page(mode='full',missing,items=[]){
 const e={},calls=[],close=[],p={e,calls,result:reply};
 function element(){return {value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},focus(){p.focus=this;},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 e.pAttachments.querySelector=()=>element();
 e.pBrowse.append(e.pDetail,e.pSubjectDraft,e.pLocationDraft,e.pCheckDetails,e.pDetailsDiff);
 e.pSubjectDraft.append(e.pNewSubject);e.pLocationDraft.append(e.pNewLocation,e.pClearLocation);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const zone={id:'UTC',timeZone:'UTC'},item={owner,revision,...before,busy:'Busy',startZone:zone,endZone:zone,start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'};
 const editor={stage(...a){calls.push(a);return p.result;},discard(t){calls.push(['discard',t]);}};
 if(mode==='partial')delete editor.discard;
 if(mode==='confirm')editor.confirm=(...a)=>{calls.push(['confirm',...a]);return p.confirmed;};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalTimePreview(){},personalBusyCheck(){},personalDetailsCheck(...a){calls.push(['сверка',...a]);return {owner,before,after};},
  personalSubjectStage(){calls.push('тема');return {owner,before:before.subject,after:after.subject,token:'S'};},personalSubjectConfirm(){calls.push('запись');},personalSubjectDiscard(){}};
 if(mode==='api'){
  Object.assign(api,{
   personalDetailsStage(...a){calls.push(['stage',...a]);return p.result;},
   personalDetailsDiscard(...a){calls.push(['discard',...a]);},
   personalDetailsConfirm(...a){calls.push(['confirm',...a]);return p.confirmed;},
   personalEditPending(...a){calls.push(['list',...a]);return {owner,items};},
   personalItemPending(...a){calls.push(['item',...a]);return p.pending;},
   personalDetailsReconcile(...a){calls.push(['reconcile',...a]);return {owner,state:'target-present',verified:false};}
  });
  if(missing)delete api[missing];
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},editor,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(mode==='default'||mode==='api'?js:js.replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,undefined,undefined,editor);'),context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pSubject.value='Черновик';e.pLocation.value='Дом';
 const open=async id=>{e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();};await open('one');
 const input=(field,value)=>{field.value=value;field.oninput();};input(e.pNewSubject,after.subject);input(e.pNewLocation,after.location);
 const buttons=()=>e.pLocationDraft.children.filter(b=>!b.hidden&&b.type==='button');
 return Object.assign(p,{api,open,input,buttons,close:()=>close.forEach(fn=>fn()),text:()=>e.pDetailsDiff.textContent,
  warning:writeWarning=>context.applyWriteMode({writeWarning}),save:()=>buttons().find(b=>b.textContent==='Сохранить тему и место'),
  stage:()=>buttons().find(b=>b.textContent==='Подготовить обзор темы и места'),back:()=>buttons().find(b=>b.textContent==='Назад')});
}
test('Без полного API или с неполным адаптером: только совместная сверка',async()=>{
 for(const mode of ['default','partial']){
  const p=await page(mode);await p.e.pCheckDetails.onclick();assert.deepEqual(p.calls,[['сверка',...args]]);
  assert.deepEqual(p.buttons(),[]);assert.match(p.text(),/Стало: «Кафе».*Ничего не сохранено/);
 }
});
test('Обзор без записи, двойное нажатие, старые кнопки и черновик создания',async()=>{
 const p=await page(),{e}=p;assert.ok(p.stage());const run=p.stage().onclick;
 await Promise.all([run(),run()]);await e.pCheckDetails.onclick();assert.deepEqual(p.calls,[args]);
 assert.ok(e.pCheckDetails.disabled);assert.ok(p.text().includes(owner));assert.doesNotMatch(p.text(),/Exact-T/);
 assert.match(p.text(),/Было: Планы.*Стало: Обед.*Было: Зал.*Стало: «Кафе».*Ничего не сохранено\./);
 assert.deepEqual(p.buttons(),[p.back()]);const back=p.back().onclick;back();back();await run();
 assert.equal(p.text(),'');assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(e.pCheckDetails.disabled,false);
 p.result={...reply,token:'new'};await p.stage().onclick();back();p.back().onclick();assert.deepEqual(p.calls.at(-1),['discard','new']);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pLocation.value,'Дом');
});
test('Обязательны обе правки; очистка отличается от названия',async()=>{
 const p=await page(),{e,input}=p;
 for(const [s,l] of [['Планы','Кафе'],['Обед','Зал'],[' Обед','Кафе'],['Обед',''],['Обед','а\u202e'],['а'.repeat(256),'Кафе']]){
  input(e.pNewSubject,s);input(e.pNewLocation,l);await p.stage().onclick();
 }
 assert.deepEqual(p.calls,[]);input(e.pNewSubject,'Обед');input(e.pNewLocation,'очистить');
 for(const clear of [false,true]){
  e.pClearLocation.checked=clear;e.pClearLocation.onchange();const location=clear?'':'очистить';
  p.result={...reply,after:{...after,location}};await p.stage().onclick();assert.equal(p.calls.at(-1)[5],location);
  assert.match(p.text(),clear?/Стало: очистить\./:/Стало: «очистить»\./);
 }
});
function selectTwo(e){
 e.pCandidate.value='two';e.pCandidate.onchange();
 const nodes=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children);
 const find=id=>nodes.find(n=>n.id===id);
 const stay=find('pDescriptionStay'),drop=find('pDescriptionDrop');
 assert.ok(stay&&drop&&!stay.hidden&&!drop.hidden&&!stay.disabled&&!drop.disabled,'Нет выбора при смене записи');
 assert.match(find('pDescriptionWarning').textContent,/\S/);
 assert.equal(e.pCandidate.value,'one');assert.equal(e.pDetail.hidden,false);
 return {stay,drop};
}
async function changeCard({e}){
 await selectTwo(e).drop.onclick();assert.equal(e.pCandidate.value,'two');assert.ok(e.pDetail.hidden);
 await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);assert.equal(e.pCandidate.value,'two');
 assert.equal(e.pNewSubject.value,before.subject);assert.equal(e.pNewLocation.value,before.location);
}
async function changeOwner({e}){
 e.owner.value='b';await e.owner.onchange();assert.equal(e.switchNotice.hidden,false);assert.match(e.switchText.textContent,/\S/);
 assert.equal(e.owner.value,'a');assert.equal(e.pDetail.hidden,false);assert.ok(!e.switchConfirm.disabled);
 await e.switchConfirm.onclick();assert.equal(e.owner.value,'b');assert.ok(e.pDetail.hidden&&e.switchNotice.hidden);
}
test('Закрытие, смена карточки, ящика и правки отзывают даже поздний токен',async()=>{
 for(const action of [p=>p.close(),changeCard,changeOwner,
  p=>p.input(p.e.pNewSubject,'Б'),p=>p.input(p.e.pNewLocation,'В'),p=>{p.e.pClearLocation.checked=true;p.e.pClearLocation.onchange();}]){
  for(const late of [false,true]){
   const p=await page();let finish;if(late)p.result=new Promise(r=>{finish=r;});
   const run=p.stage().onclick,first=run();if(!late)await first;await action(p);finish?.(reply);await first;await run();
   assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(p.back(),undefined);assert.equal(p.text(),'');
  }
 }
});
test('Поздний ответ не подменяет новый обзор, отмена темы снимает блокировку',async()=>{
 const p=await page(),{e}=p;let finish;p.result=new Promise(r=>{finish=r;});
 const stage=p.stage(),first=stage.onclick();assert.ok(stage.disabled);
 p.input(e.pNewSubject,'Б');p.input(e.pNewSubject,after.subject);p.result={...reply,token:'new'};
 await p.stage().onclick();const back=p.back();finish(reply);await first;assert.equal(p.back(),back);
 e.pSubjectActions.children.find(b=>b.textContent==='Отмена').onclick();
 assert.deepEqual(p.calls,[args,args,['discard','Exact-T'],['discard','new']]);assert.equal(p.text(),'');
 assert.equal(e.pBusyDraft.disabled,false);assert.equal(e.pNewLocation.value,'Кафе');
});
test('Лишние и подменённые данные не попадают в обзор',async()=>{
 const p=await page();for(const patch of [{owner:'чужой'},{extra:true},{before:{...before,extra:true}},{after:{...after,location:'чужое'}}]){
  p.calls.length=0;p.result={...reply,...patch};await p.stage().onclick();assert.deepEqual(p.calls,[args,['discard','Exact-T']]);
  assert.equal(p.back(),undefined);assert.match(p.text(),/Не удалось.*Ничего не сохранено/);assert.doesNotMatch(p.text(),/Было|чуж/);
 }
});
test('Соседние правки не теряются, обзоры взаимоисключающие',async()=>{
 for(const [field,value] of [['pNewStart','2030-01-03T10:00'],['pNewBusy','Free']]){
  const p=await page(),node=p.e[field];p.input(node,value);await p.stage().onclick();assert.deepEqual(p.calls,[]);assert.equal(node.value,value);
 }
 const p=await page(),subject=p.e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 await p.stage().onclick();await subject.onclick();assert.deepEqual(p.calls,[args]);p.back().onclick();
 await subject.onclick();await p.stage().onclick();assert.deepEqual(p.calls,[args,['discard','Exact-T'],'тема']);
});

test('Смена времени отменяет обзор, возврат к исходному времени требует нового обзора',async()=>{
 const p=await page(),{e}=p,initial=e.pNewStart.value;
 await p.stage().onclick();const back=p.back().onclick;
 p.input(e.pNewStart,'2030-01-03T10:00');
 assert.equal(p.back(),undefined);assert.equal(p.text(),'');assert.deepEqual(p.calls,[args,['discard','Exact-T']]);
 assert.equal(e.pNewStart.value,'2030-01-03T10:00');assert.ok(p.stage().disabled);
 p.input(e.pNewStart,initial);assert.equal(p.stage().disabled,false);
 p.result={...reply,token:'New'};await p.stage().onclick();back();assert.ok(p.back());p.back().onclick();
 assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['discard','New']]);
});

const verified={owner,before,after,verified:true};
function noPartial(box){
 for(const node of box.children||[])if(!node.hidden){
  assert.doesNotMatch(node.id||'',/^pPartial(Warning|Stay|Save)$/);noPartial(node);
 }
}
test('Тема и место: изменённое окончание запрещает Stage, тихая подмена после обзора отзывает токен',async()=>{
 const p=await page('api'),{e,calls}=p,end=e.pNewEnd,initial=end.value,changed='2030-01-02T12:00';
 p.input(end,changed);assert.ok(p.stage().disabled);await p.stage().onclick();
 assert.deepEqual(calls,[]);assert.equal(end.value,changed);noPartial(e.pBrowse);
 p.input(end,initial);assert.equal(p.stage().disabled,false);
 end.value=changed;await p.stage().onclick();assert.deepEqual(calls,[]);noPartial(e.pBrowse);
 p.input(end,initial);await p.stage().onclick();const save=p.save().onclick;
 end.value=changed;await save();await save();noPartial(e.pBrowse);
 assert.equal(end.value,changed);assert.equal(p.save(),undefined);
 assert.deepEqual(calls,[['stage',...args],['discard',reply.token]]);
});
test('Тема и место: после «Остаться» поздний токен отзывается, новый обзор сохраняется',async()=>{
 const p=await page('confirm'),{e}=p,gate=Promise.withResolvers();p.result=gate.promise;
 const late=p.stage().onclick();assert.deepEqual(p.calls,[args]);
 await selectTwo(e).stay.onclick();assert.equal(e.pCandidate.value,'one');assert.equal(e.pDetail.hidden,false);
 assert.equal(e.pNewSubject.value,after.subject);assert.equal(e.pNewLocation.value,after.location);
 gate.resolve(reply);await late;assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(p.save(),undefined);
 p.result={...reply,token:'New'};p.confirmed=verified;await p.stage().onclick();
 const save=p.save().onclick;await save();await save();
 assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['confirm','New']]);
 assert.match(e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);
});
test('Штатный редактор требует все методы, сверка остаётся независимой',async()=>{
 for(const missing of ['personalDetailsCheck','personalDetailsStage','personalDetailsDiscard','personalDetailsConfirm','personalDetailsReconcile','personalEditPending']){
  const p=await page('api',missing);assert.deepEqual(p.buttons(),[],missing);
  if(missing!=='personalDetailsCheck'){await p.e.pCheckDetails.onclick();assert.deepEqual(p.calls,[['сверка',...args]]);}
 }
 const p=await page('api');assert.ok(p.stage());await p.e.pCheckDetails.onclick();
 await p.stage().onclick();p.back().onclick();p.result={...reply,token:'New'};p.confirmed=verified;
 await p.stage().onclick();noPartial(p.e.pBrowse);await p.save().onclick();noPartial(p.e.pBrowse);
 assert.deepEqual(p.calls,[['сверка',...args],['stage',...args],['discard','Exact-T'],['stage',...args],['confirm','New']]);
 assert.match(p.e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);
});
const unknown='Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange.';
const unavailable='Сверка этого изменения недоступна. Изменение не подтверждено. Не повторяйте сохранение.';
const attempt={owner,id:'one',field:'details'};
const lookupCall=['item','a','one'],compareCall=['reconcile','a','one'];
const lookup='Проверить журнал события',compare='Сверить попытку из журнала без повтора';
async function uncertain(pending=attempt){
 const p=await page('api');p.pending=pending;
 await p.stage().onclick();await p.save().onclick();
 assert.deepEqual(p.calls,[['stage',...args],['confirm',reply.token]]);
 assert.equal(p.e.pDetail.hidden,true);
 p.status=()=>p.e.pBrowseStatus.textContent;
 p.action=label=>p.e.pBrowse.children.find(b=>!b.hidden&&b.type==='button'&&b.textContent===label);
 assert.equal(p.status(),unknown+` Нажмите «${lookup}».`);assert.equal(p.action(compare),undefined);
 return p;
}
test('Тема и место: ручная сверка только исходной записи и поля',async()=>{
 for(const [state,message] of [[null],['unchanged','Исходное событие не изменилось.'],['changed','Исходное событие изменилось.'],
  ['target-present','Значение поля совпадает с записью в журнале.']]){
  const pending=state?attempt:{...attempt,field:null};
  const p=await uncertain(pending),read=p.action(lookup).onclick;
  await Promise.all([read(),read()]);await read();assert.equal(p.action(lookup),undefined);
  assert.deepEqual(p.calls.slice(2),[lookupCall]);
  if(pending.field===null){
   assert.equal(p.status(),'Для этого события в журнале нет попытки такого изменения. Изменение не подтверждено. Не повторяйте сохранение.');
  }else{
   assert.equal(p.status(),'В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке.'+
    ` Изменение не подтверждено. Не повторяйте сохранение. Нажмите «${compare}».`);
   const reconcile=p.api.personalDetailsReconcile;
   p.api.personalDetailsReconcile=(...a)=>({...reconcile(...a),state});
   const check=p.action(compare).onclick;await Promise.all([check(),check()]);await check();await read();
   assert.deepEqual(p.calls.slice(2),[lookupCall,compareCall]);
   assert.equal(p.status(),'Сверена попытка из журнала, не текущий черновик. '+message+' Изменение не подтверждено. Повторной записи не было.');
  }
  assert.equal(p.action(compare),undefined);assert.equal(p.e.pSubject.value,'Черновик');assert.equal(p.e.pLocation.value,'Дом');
 }
});
test('Сверка темы и места отвергает весь ответ при дублях или неверных данных',async()=>{
 const result={owner,state:'changed',verified:false};
 for(const second of [false,true]){
  const invalid=second?[null,{...result,verified:true},{...result,state:'source-missing'},{...result,owner:'b@example.invalid'},{...result,extra:true}]:
   [null,{},{owner,items:{}},{owner,items:[],extra:true},[attempt,attempt],{owner,id:'one'},
    ...[{owner:'b@example.invalid'},{field:'subject'},{field:'time'},{field:'other'},{id:' '},{id:'two'},{at:9e15},{extra:true}]
     .map(patch=>({...attempt,...patch}))];
  for(const value of [undefined,Error(),...invalid]){
   const p=await uncertain();if(second)await p.action(lookup).onclick();
   const method=second?'personalDetailsReconcile':'personalItemPending',read=p.api[method];
   p.api[method]=async(...a)=>{read(...a);if(value instanceof Error)throw value;return value;};
   await p.action(second?compare:lookup).onclick();assert.equal(p.status(),unavailable);
   assert.deepEqual(p.calls.slice(2),second?[lookupCall,compareCall]:[lookupCall]);
   assert.equal(p.action(compare),undefined);assert.equal(p.action(lookup),undefined);
  }
 }
});
test('Без доступной сверки нет инструкции; потеря метода на любом шаге исключает запрос',async()=>{
 for(const method of ['personalItemPending','personalDetailsReconcile']){
  const p=await page('api');await p.stage().onclick();delete p.api[method];await p.save().onclick();
  assert.equal(p.e.pBrowseStatus.textContent,unknown);
  assert.ok(!p.e.pBrowse.children.some(b=>!b.hidden&&b.textContent===lookup));
  for(const second of [false,true]){
   const q=await uncertain();if(second)await q.action(lookup).onclick();
   const run=q.action(second?compare:lookup).onclick,calls=q.calls.slice();delete q.api[method];await run();await run();
   assert.equal(q.status(),unavailable);assert.deepEqual(q.calls,calls);
  }
 }
});
test('Поздний ответ на каждом шаге сверки не возвращает старую кнопку',async()=>{
 for(const second of [false,true])for(const leave of [p=>p.open('two'),p=>p.open('one'),p=>p.close(),p=>p.warning('Запрет'),
  p=>{p.e.owner.value='b';},p=>{p.e.pCandidate.value='two';},p=>{p.e.pDetail.hidden=false;}]){
  const p=await uncertain(),gate=Promise.withResolvers();if(second)await p.action(lookup).onclick();
  const method=second?'personalDetailsReconcile':'personalItemPending',read=p.api[method];
  p.api[method]=(...a)=>{read(...a);return gate.promise;};
  const run=p.action(second?compare:lookup).onclick,late=run();await leave(p);const text=p.status();
  gate.resolve(second?{owner,state:'changed',verified:false}:attempt);await late;await run();
  assert.deepEqual(p.calls.slice(2),second?[lookupCall,compareCall]:[lookupCall]);
  assert.equal(p.status(),text);assert.equal(p.action(compare),undefined);assert.equal(p.action(lookup),undefined);
 }
});
test('Тема и место без времени: только отказ Confirm со Stale исключает сверку попытки',async()=>{
 const message='Организатор или Exchange изменил встречу. Откройте её заново.';
 for(const [error,stale] of [[{code:'Stale'},true],[Error(message),true],[{code:'Uncertain',message},false],
  [Error(message+'!'),false],[{code:'PreviewExpired'},false],[null,false]]){
  const p=await page('api');await p.stage().onclick();const save=p.save().onclick;
  p.confirmed=error?Promise.reject(error):{...verified,get after(){throw {code:'Stale'};}};
  await save();await save();
  assert.deepEqual(p.calls,[['stage',...args],['confirm',reply.token]]);assert.deepEqual(p.buttons(),[]);
  const text=p.e.pBrowseStatus.textContent;
  if(stale)assert.equal(text,'Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.');
  else assert.equal(text,unknown+` Нажмите «${lookup}».`);
 }
});
test('Потеря ответа: после перезапуска только явный выбор из списка, без повторной записи',async()=>{
 const items=[],p=await page('api',undefined,items);assert.ok(p.stage());await p.stage().onclick();
 const save=p.save().onclick;p.confirmed=Promise.reject(Error('Нет ответа'));await save();await save();
 assert.match(p.e.pBrowseStatus.textContent,/Не повторяйте/);assert.deepEqual(p.buttons(),[]);p.close();
 assert.deepEqual(p.calls,[['stage',...args],['confirm','Exact-T']]);
 items.push({field:'details',id:'attempt',at:Date.UTC(2031,4,19)});
 const next=await page('api',undefined,items),{pEditPendingChoice:choice,pEditPendingCheck:check}=next.e;
 assert.deepEqual(next.calls,[]);await next.e.pEditPendingList.onclick();assert.ok(check.disabled);
 assert.match(choice.children[1].textContent,/^1\. Тема и место — /);
 choice.value=choice.children[1].value;await check.onclick();assert.deepEqual(next.calls,[['list','a']]);
 choice.onchange();await check.onclick();assert.deepEqual(next.calls,[['list','a'],['reconcile','a','attempt']]);
 assert.match(next.e.pEditPendingStatus.textContent,/не подтверждено.*Повторной записи не было/);
});
test('Отдельное подтверждение замены и очистки расходует только токен и только один раз',async()=>{
 for(const clear of [false,true]){
  const p=await page('confirm'),{e}=p,location=clear?'':after.location;
  e.pClearLocation.checked=clear;e.pClearLocation.onchange();
  p.result={...reply,after:{...after,location}};p.confirmed={...verified,after:{...after,location}};
  assert.equal(p.save(),undefined);await p.stage().onclick();assert.ok(p.save());
  assert.deepEqual(p.buttons(),[p.save(),p.back()]);assert.equal(p.focus,p.back());
  assert.equal(p.save()['aria-describedby'],'pDetailsDiff');
  assert.equal(p.text(),`Ящик: ${owner} · Тема. Было: Планы → Стало: Обед · Место. Было: Зал → Стало: ${clear?'очистить':'«Кафе»'}. Ничего не сохранено.`);
  const save=p.save().onclick,back=p.back().onclick;await Promise.all([save(),save()]);back();await save();
  assert.deepEqual(p.calls,[[...args.slice(0,5),location,revision],['confirm','Exact-T']]);assert.deepEqual(p.buttons(),[]);
  assert.match(e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);
  assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pLocation.value,'Дом');
 }
});
test('Снятие или подмена обзора, полей, кнопок и привязки отзывают токен',async()=>{
 for(const alter of [e=>e.pDetailsDiff.textContent+='!',e=>e.pDetailsDiff.append({}),e=>e.pDetailsDiff.hidden=true,
  e=>e.pBrowse.children=e.pBrowse.children.filter(n=>n!==e.pDetailsDiff),e=>e.pDetailsDiff={...e.pDetailsDiff},
  e=>e.pDetailsDiff.isConnected=false,e=>e.pNewSubject.value='Иное',e=>e.pNewSubject.hidden=true,e=>e.pNewSubject.oninput=null,
  e=>e.pNewLocation.isConnected=false,e=>e.pNewLocation.value='',e=>e.pClearLocation.checked=true,e=>e.pClearLocation.onchange=null,
  e=>e.pClearLocation={...e.pClearLocation},e=>e.pNewBusy.value='Free',e=>e.pNewEnd.value='',e=>e.pCheckDetails.disabled=false,
  e=>e.pDetail.textContent+='!',e=>e.pDetail.isConnected=false,e=>e.owner={...e.owner},e=>e.pCandidate.value='two',
  e=>e.writeWarning.textContent='Запрет',(e,s)=>s.disabled=true,(e,s)=>s['aria-describedby']='',(e,s)=>s.onclick=null,
  (e,s,b)=>b.hidden=true,(e,s,b)=>b.textContent+='!',(e,s,b)=>b.onclick=null,(e,s)=>e.pLocationDraft.children=e.pLocationDraft.children.filter(n=>n!==s)]){
  const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick;alter(p.e,p.save(),p.back());
  await save();await save();assert.deepEqual(p.calls,[args,['discard','Exact-T']],String(alter));assert.equal(p.save(),undefined);
 }
});
test('Поздний обзор не появляется после снятия сводки или изменения карточки',async()=>{
 for(const alter of [e=>e.pBrowse.children=e.pBrowse.children.filter(n=>n!==e.pDetailsDiff),
  e=>e.pDetail.textContent+='!',e=>e.pNewSubject.isConnected=false,e=>e.writeWarning.textContent='Запрет']){
  const p=await page('confirm'),gate=Promise.withResolvers();p.result=gate.promise;
  const run=p.stage().onclick();alter(p.e);gate.resolve(reply);await run;
  assert.deepEqual(p.calls,[args,['discard','Exact-T']]);assert.equal(p.save(),undefined);assert.equal(p.text(),'');
 }
});
test('При очистке важны также исходный ввод и блокировка поля места',async()=>{
 for(const alter of [e=>e.pNewLocation.value='Иное',e=>e.pNewLocation.disabled=false,e=>e.pClearLocation.hidden=true]){
  const p=await page('confirm'),{e}=p;e.pClearLocation.checked=true;e.pClearLocation.onchange();
  p.result={...reply,after:{...after,location:''}};await p.stage().onclick();alter(e);await p.save().onclick();
  assert.deepEqual(p.calls,[[...args.slice(0,5),'',revision],['discard','Exact-T']]);
 }
});
test('Старые обработчики после отмены и краткого запрета записи не расходуют новый токен',async()=>{
 for(const cancel of [p=>p.back().onclick(),p=>{p.warning('Запрет');p.warning('');}]){
  const p=await page('confirm');await p.stage().onclick();const save=p.save().onclick,back=p.back().onclick;
  cancel(p);p.result={...reply,token:'New'};await p.stage().onclick();back();await save();await p.save().onclick();
  assert.deepEqual(p.calls,[args,['discard','Exact-T'],args,['confirm','New']]);
 }
});
test('Неопределённость и неверные поля исключают успех и повтор',async()=>{
 for(const result of [undefined,null,...[{verified:1},{owner:'иной'},{before:after},{after:before},{before:{...before,extra:true}},
  {after:{...after,location:''}},{after:{location:'Кафе'}},{after:{...after,extra:true}},{token:'T'}].map(v=>({...verified,...v}))]){
  const p=await page('confirm'),stage=p.stage().onclick;await stage();const save=p.save().onclick;
  p.confirmed=result===null?Promise.reject(Error('Нет ответа')):result;await save();await save();await stage();
  assert.deepEqual(p.buttons(),[]);assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.doesNotMatch(p.e.pBrowseStatus.textContent,/сохранены и проверены/);
  assert.equal(p.e.pSubject.value,'Черновик');assert.equal(p.e.pLocation.value,'Дом');
 }
});
test('Позднее подтверждение не подменяет другую карточку',async()=>{
 const p=await page('confirm'),gate=Promise.withResolvers();p.confirmed=gate.promise;await p.stage().onclick();
 const first=p.save().onclick();await p.open('two');const status=p.e.pBrowseStatus.textContent;gate.resolve(verified);await first;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls,[args,['confirm','Exact-T']]);
});
