'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const label='Подготовить изменения темы, места и времени',check='Сверить тему, место и время с Exchange',local='Сравнить тему, место и время';
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const before={subject:'Планы',location:'Зал',start:'2030-01-02T23:15:00.000Z',end:'2030-01-04T00:15:00.000Z'};
const after={subject:'Обед',location:'Дом',start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const item={owner,revision,...before,start:'2030-01-02T23:15:00+00:00',busy:'Busy',startZone:zone,endZone:zone};
const checked={owner,zoneId:zone.id,before,after},reply={...checked,token:'Exact-T'};
const args=['a','one','Планы','Зал',item.start,item.end,zone.id,'Обед','Дом','2030-07-01T00:00','2030-07-01T01:30',revision];
async function page(missing,filter,pairEditor,pairApi){
 function element(tag){return {tag,value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},querySelectorAll(){return [];},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];}};}
 const e={},calls=[],close=[];
 for(const [tag,name,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(name),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({writeWarning:missing==='TB163+'?missing:'',calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalTimePreview(){},personalBusyCheck(){},personalScheduleCheck:()=>checked,
  personalScheduleStage:()=>reply,personalScheduleDiscard(){},personalScheduleConfirm(){},
  personalSubjectStage:()=>({owner,before:before.subject,after:after.subject,token:'S'}),personalSubjectConfirm(){},personalSubjectDiscard(){}};
 if(pairEditor||pairApi)Object.assign(api,{personalSchedulePairCheck(){},personalEditPending:()=>({owner,items:[]}),personalScheduleReconcile(){},...pairApi});
 if(missing)delete api[missing];
 const reader=new Proxy(api,{get(obj,k){
  const method=obj[k];if(typeof method!=='function')return;
  if(/^personalSchedulePair/.test(k))return function(...a){
   calls.push([this===reader?k:'неверный receiver',...a]);return method.apply(this,a);
  };
  return (...a)=>{if(/Stage|Discard|Confirm|Check|Preview/.test(k))calls.push([k,...a]);return obj[k](...a);};
 }});
 const ui={bind(){},reset(){},clearResults(){}};
 const source=pairEditor?js.replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(...Array(10),pairEditor);'):js;

 await vm.runInNewContext(source,{pairEditor,document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}}});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 async function open(id,discardDraft=false){
  e.pCandidate.value=id;e.pCandidate.onchange();
  if(discardDraft){
   assert.equal(e.pCandidate.value,'one');assert.deepEqual(calls,[stage]);
   const drop=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionDrop');
   assert.ok(drop&&!drop.disabled);await drop.onclick();assert.equal(e.pDetail.hidden,true);
  }
  assert.equal(e.pCandidate.value,id);await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 }
 if(filter){e.pSearch.value=filter;e.pSearch.oninput();}
 await open('one');
 function edit(id,value){e[id].value=value;e[id].oninput();}
 ['pNewSubject','pNewLocation','pNewStart','pNewEnd'].forEach((id,i)=>edit(id,args[7+i]));
 const buttons=()=>e.pTimeDraft.children.filter(n=>!n.hidden&&n.tag==='button');
 const button=(name=label)=>buttons().find(n=>n.textContent===name);
 function control(name=label){
  const b=button(name);assert.ok(b,name);assert.equal(b.type,'button');assert.ok(!b.disabled);
  const status=e.pTimeDraft.children.find(n=>n.id&&n.id===b['aria-describedby']&&!n.hidden);
  assert.equal(status?.role,'status');return {run:b.onclick,status,text:()=>status.textContent};
 }
 return {e,api,calls,control,button,buttons,edit,open,back:()=>button('Назад'),close:()=>close.forEach(fn=>fn()),
  switchOwner:async()=>{
   e.owner.value='b';await e.owner.onchange();
   if(!e.switchNotice.hidden){
    assert.equal(e.owner.value,'a');assert.match(e.switchText.textContent,/карточк/);
    await e.switchConfirm.onclick();
   }
  }};
}
const stage=['personalScheduleStage',...args],discard=['personalScheduleDiscard',reply.token];
async function pairPage(subject=after.subject,location=before.location,native=false,missing,full=false){
 const result={...reply,after:{...after,subject,location},token:'Pair-T'};
 const editor={result,stage(...a){p.calls.push(['stage',...a]);return this.result;},discard(...a){p.calls.push(['discard',...a]);}};
 const methods={personalSchedulePairStage:()=>editor.result,personalSchedulePairDiscard(){}};
 if(full)Object.assign(methods,{personalSchedulePairCheck:()=>({...checked,after:result.after}),
  personalSchedulePairConfirm:()=>({...checked,after:result.after,verified:true}),personalSchedulePairReconcile(){}});
 const p=await page(missing,undefined,native?undefined:editor,native||full?methods:undefined);
 p.edit('pNewSubject',subject);
 if(location)p.edit('pNewLocation',location);
 else{p.e.pClearLocation.checked=true;p.e.pClearLocation.onchange();}
 return {...p,editor,result,methods,expected:[native?'personalSchedulePairStage':'stage',...args.with(7,subject).with(8,location)],
  drop:[native?'personalSchedulePairDiscard':'discard',result.token]};
}
for(const native of [false,true])test(`Пара (${native?'API':'адаптер'}): точный обзор темы, места или очистки без записи даже при полном API тройки`,async()=>{
 for(const [subject,location] of [['Обед','Зал'],['Планы','Дом'],['Планы','']]){
  const p=await pairPage(subject,location,native),c=p.control();assert.equal(c.status.id,'pScheduleReview');
  await Promise.all([c.run(),c.run()]);assert.deepEqual(p.calls,[p.expected]);
  assert.ok(c.text().startsWith(`Обзор изменений. Ящик: ${owner}.\n`+
   (subject==='Планы'?'Тема без изменений.\n':'Тема. Было: «Планы». Стало: «Обед».\n')+
   (location==='Зал'?'Место без изменений.\n':`Место. Было: «Зал». Стало: ${location?'«Дом»':'очистить'}.\n`)));
  assert.match(c.text(),/До:.*18:15 UTC-05:00.*После:.*01:30 UTC-04:00\. Ничего не сохранено\. Совместное сохранение этих двух изменений пока недоступно\.$/s);
  assert.deepEqual(p.buttons().filter(b=>b['aria-describedby']===c.status.id&&!b.disabled).map(b=>b.textContent),['Назад']);
  assert.ok(!p.buttons().some(b=>/Сохранить|Подтвердить/.test(b.textContent)));
  const back=p.control('Назад').run;back();back();assert.deepEqual(p.calls,[p.expected,p.drop]);assert.equal(c.text(),'');
 }
});
const pairMethods=['personalSchedulePairCheck','personalSchedulePairStage','personalSchedulePairDiscard'];
const writeMethods=['personalSchedulePairConfirm','personalSchedulePairReconcile','personalEditPending'];
const saveTopic='Сохранить время и тему',savePlace='Сохранить время и место',pairConfirm=['personalSchedulePairConfirm','Pair-T'];
const writablePair=missing=>pairPage('Обед','Зал',true,missing,true);
async function navigationPair(clear){
 const p=await pairPage(clear?'Планы':'Обед',clear?'':'Зал',true,undefined,true),{e}=p;
 const fields=()=>[e.pNewSubject.value,e.pNewLocation.value,e.pClearLocation.checked,e.pNewStart.value,e.pNewEnd.value];
 const initial=fields(),notice=id=>e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>!n.hidden&&n.id===id);
 function kept(){
  assert.equal(e.pCandidate.value,'one');assert.equal(e.pDetail.hidden,false);assert.deepEqual(fields(),initial);
 }
 async function change(){
  e.pCandidate.value='two';await e.pCandidate.onchange();kept();
  assert.match(notice('pDescriptionWarning').textContent,/Изменить выбор записи\?/);
  for(const id of ['pDescriptionStay','pDescriptionDrop'])assert.ok(notice(id)&&!notice(id).disabled);
 }
 async function stay(){
  await notice('pDescriptionStay').onclick();kept();assert.equal(notice('pDescriptionWarning'),undefined);
 }
 return {...p,kept,change,stay,dropButton:()=>notice('pDescriptionDrop'),saveName:clear?savePlace:saveTopic};
}
for(const clear of [false,true]){
 const variant=clear?'перенос и очистка места':'перенос и тема';
 for(const remain of [true,false])test(`Пара (${variant}): смена события — ${remain?'остаться':'отбросить'}`,async()=>{
  const p=await navigationPair(clear),{e,calls,saveName}=p,c=p.control();await c.run();
  const save=p.control(saveName).run,text=c.text();assert.match(text,/^Обзор изменений/);
  await p.change();assert.equal(p.button(saveName).disabled,true);await save();p.kept();
  assert.equal(c.text(),text);assert.deepEqual(calls,[p.expected]);
  if(remain){
   await p.stay();assert.equal(c.text(),text);assert.equal(p.control(saveName).run,save);
   await save();await save();assert.deepEqual(calls,[p.expected,pairConfirm]);
  }else{
   await p.dropButton().onclick();assert.equal(e.pCandidate.value,'two');assert.equal(e.pDetail.hidden,true);
   assert.equal(c.text(),'');assert.equal(p.button(saveName),undefined);assert.deepEqual(calls,[p.expected,p.drop]);
   const opened=[];p.api.personalInspect=(...a)=>{opened.push(a);return {...item,subject:'Второе событие'};};
   await e.pOpen.onclick();assert.deepEqual(opened,[['a','two']]);assert.equal(e.pDetail.hidden,false);
   await save();assert.equal(e.pCandidate.value,'two');assert.equal(e.pNewSubject.value,'Второе событие');
   assert.deepEqual(calls,[p.expected,p.drop]);
  }
 });
 for(const afterStay of [false,true])test(`Пара (${variant}): поздний Stage ${afterStay?'после «Остаться»':'при открытом вопросе'}`,async()=>{
  const p=await navigationPair(clear),gate=Promise.withResolvers(),c=p.control();p.editor.result=gate.promise;
  const pending=c.run();await p.change();const drop=p.dropButton();
  if(afterStay)await p.stay();
  assert.deepEqual(p.calls,[p.expected]);gate.resolve(p.result);await pending;p.kept();
  function released(){
   assert.deepEqual(p.calls,[p.expected,p.drop]);assert.equal(c.text(),'');
   assert.equal(p.back(),undefined);assert.equal(p.button(saveTopic),undefined);assert.equal(p.button(savePlace),undefined);
  }
  released();
  if(!afterStay){assert.equal(p.dropButton(),drop);await p.stay();released();}
  assert.equal(p.dropButton(),undefined);p.control();
 });
}
test('Пара: точная кнопка, очистка и буквальное место, один Confirm при двойном клике',async()=>{
 for(const location of ['Зал','Дом','','очистить']){
  const topic=location==='Зал',p=await pairPage(topic?'Обед':'Планы',location,true,undefined,true);
  assert.equal(p.button(saveTopic),undefined);assert.equal(p.button(savePlace),undefined);
  const gate=Promise.withResolvers();p.api.personalSchedulePairConfirm=()=>gate.promise;
  const c=p.control();await c.run();const save=p.control(topic?saveTopic:savePlace),back=p.back().onclick;
  assert.equal(save.status,c.status);assert.equal(p.button(topic?savePlace:saveTopic),undefined);
  assert.match(c.text(),/Ничего не сохранено\.$/);assert.ok(c.text().includes(topic?'Место без изменений.':`Стало: ${location?`«${location}»`:'очистить'}.`));
  const first=save.run();await save.run();back();assert.deepEqual(p.calls,[p.expected,pairConfirm]);
  gate.resolve(p.methods.personalSchedulePairConfirm());await first;await save.run();assert.deepEqual(p.calls,[p.expected,pairConfirm]);
  assert.ok(p.e.pBrowseStatus.textContent.startsWith(`Время и ${topic?'тема':'место'} сохранены и проверены в Exchange.`));
 }
});
test('Пара: подсказки, сравнение и сверка при доступном сохранении',async()=>{
 const p=await writablePair();assert.ok(p.e.pTimeHint.textContent.includes(label));
 for(const name of [local,check]){const c=p.control(name);await c.run();assert.match(c.text(),/Ничего не сохранено\.$/);}
 assert.deepEqual(p.calls,[['personalSchedulePairCheck',...p.expected.slice(1)]]);
});
test('Пара: адаптер и неполный API не получают запись даже после восстановления метода',async()=>{
 const verify=async p=>{
  for(const name of [local,check,label]){const c=p.control(name);await c.run();assert.match(c.text(),/Совместное сохранение этих двух изменений пока недоступно\.$/);}
  assert.equal(p.button(saveTopic),undefined);p.back().onclick();assert.deepEqual(p.calls.slice(-2),[p.expected,p.drop]);
 };
 await verify(await pairPage('Обед','Зал',false,undefined,true));
 for(const method of writeMethods){
  const p=await writablePair(method);p.api[method]=p.methods[method]||(()=>{});await verify(p);
  const q=await writablePair();delete q.api[method];await verify(q);
  const r=await writablePair(),gate=Promise.withResolvers(),c=r.control();r.editor.result=gate.promise;
  const pending=c.run();delete r.api[method];gate.resolve(r.result);await pending;
  assert.match(c.text(),/Совместное сохранение этих двух изменений пока недоступно\.$/);assert.equal(r.button(saveTopic),undefined);
  r.back().onclick();assert.deepEqual(r.calls,[r.expected,r.drop]);
 }
});
test('Пара: Назад, подмена обзора, правка, запрет и потеря любого метода отзывают токен один раз',async()=>{
 for(const change of [p=>p.back().onclick(),p=>p.control(saveTopic).status.textContent+='!',p=>p.e.pNewLocation.value='Дом',
  p=>p.edit('pNewSubject','Другое'),p=>p.e.pNewBusy.value='Free',p=>p.e.writeWarning.textContent='Запрет',
  ...[...pairMethods,...writeMethods].map(method=>p=>delete p.api[method])]){
  const p=await writablePair();await p.control().run();const save=p.control(saveTopic).run;change(p);await save();await save();
  assert.deepEqual(p.calls,[p.expected,p.drop]);assert.equal(p.button(saveTopic),undefined);
 }
});
test('Перенос: конфликт до записи отличаем от потери ответа и ошибки проверки результата',async()=>{
 const message='Организатор или Exchange изменил встречу. Откройте её заново.';
 for(const [error,stale] of [[{code:'Stale'},true],[{message},true],[{message,code:'Uncertain'},false],
  [{message:message+' секрет'},false],[{code:'ErrorStaleObject'},false],
  [{get code(){throw Error('секрет');}},false],[null,false]]){
  const p=await writablePair();
  p.api.personalSchedulePairConfirm=async()=>{
   if(error)throw error;
   return {...p.methods.personalSchedulePairConfirm(),get after(){throw {code:'Stale'};}};
  };
  await p.control().run();const save=p.control(saveTopic).run;await save();await save();
  assert.deepEqual(p.calls,[p.expected,pairConfirm]);const text=p.e.pBrowseStatus.textContent;
  if(stale)assert.equal(text,'Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.');
  else{assert.match(text,/Результат сохранения неизвестен.*Не повторяйте/);assert.doesNotMatch(text,/не отправлены|секрет|Pair-T/);}
 }
});
test('Пара: неподтверждённый или неточный ответ не даёт успеха и повтора',async()=>{
 for(const patch of [{verified:1},{token:'секрет'},{before:after},{after},{owner:'другой'},{zoneId:'UTC'}]){
  const p=await writablePair();p.api.personalSchedulePairConfirm=()=>({...p.methods.personalSchedulePairConfirm(),...patch});
  await p.control().run();const save=p.control(saveTopic).run;await save();await save();
  assert.deepEqual(p.calls,[p.expected,pairConfirm]);assert.match(p.e.pBrowseStatus.textContent,/Результат сохранения неизвестен.*Не повторяйте/);
 }
});
test('Без методов обзора пары доступна сверка; при полном API тройка сохраняет свой маршрут',async()=>{
 const p=await page(undefined,undefined,undefined,{personalSchedulePairCheck:()=>({...checked,after:{...after,location:before.location}})});
 p.edit('pNewLocation',before.location);await p.control().run();assert.deepEqual(p.calls,[]);assert.equal(p.back(),undefined);
 const verify=p.control(check);await verify.run();assert.match(verify.text(),/^Сверено с Exchange/);
 assert.deepEqual(p.calls,[['personalSchedulePairCheck',...args.with(8,before.location)]]);
 const full=await pairPage('Обед','Дом',true);await full.control().run();
 full.control('Сохранить тему, место и время');full.back().onclick();assert.deepEqual(full.calls,[stage,discard]);
});
test('Пара: неполный API при привязке или перед кликом не переводит обзор на тройку',async()=>{
 for(const missing of pairMethods)for(const initial of [true,false]){
  const p=await pairPage('Обед','Зал',true,initial?missing:undefined),c=p.control();
  if(initial)p.api[missing]=p.methods[missing]||(()=>{});else delete p.api[missing];
  await c.run();assert.deepEqual(p.calls,[]);assert.equal(p.back(),undefined);
  assert.match(c.text(),/^Измените тему, место и хотя бы одну границу времени/);
 }
 const p=await pairPage('Обед','Зал',true,'TB163+');assert.equal(p.button(),undefined);
 await p.control(local).run();assert.deepEqual(p.calls,[]);
});
test('Пара: потеря метода во время Stage отзывает поздний токен один раз',async()=>{
 for(const missing of pairMethods){
  const p=await pairPage('Обед','Зал',true),gate=Promise.withResolvers(),c=p.control();p.editor.result=gate.promise;
  const pending=c.run();assert.deepEqual(p.calls,[p.expected]);delete p.api[missing];
  gate.resolve(p.result);await pending;assert.equal(c.text(),'');assert.equal(p.back(),undefined);
  p.close();assert.deepEqual(p.calls,[p.expected,p.drop]);
 }
});
for(const native of [false,true])test(`Пара (${native?'API':'адаптер'}): поздний ответ после правки, смены ящика, подмены поля или потери сверки`,async()=>{
 for(const change of [p=>p.edit('pNewSubject','Иное'),p=>p.switchOwner(),p=>{p.e.pNewEnd={...p.e.pNewEnd};},p=>{delete p.api.personalSchedulePairCheck;}]){
  const p=await pairPage('Обед','Зал',native),gate=Promise.withResolvers(),c=p.control();p.editor.result=gate.promise;
  const pending=c.run();assert.deepEqual(p.calls,[p.expected]);await change(p);gate.resolve(p.result);await pending;
  assert.deepEqual(p.calls,[p.expected,p.drop]);assert.equal(c.text(),'');assert.equal(p.back(),undefined);
 }
});
test('Пара: ограничения подготовки и точные поля ответа; тройка сохраняет свой маршрут',async()=>{
 for(const change of [p=>{delete p.editor.discard;},p=>{delete p.editor.stage;},p=>{delete p.api.personalSchedulePairCheck;},
  p=>p.edit('pNewBusy','Free'),p=>p.edit('pNewSubject',' Обед'),p=>p.edit('pNewEnd',args[9])]){
  const p=await pairPage(),c=p.control();change(p);await c.run();assert.deepEqual(p.calls,[]);assert.equal(p.back(),undefined);
 }
 const p=await pairPage();p.editor.result={...p.result,after};await p.control().run();
 assert.deepEqual(p.calls,[p.expected,p.drop]);assert.equal(p.back(),undefined);
 p.edit('pNewLocation','Дом');await p.control().run();p.control('Сохранить тему, место и время');p.back().onclick();
 assert.deepEqual(p.calls,[p.expected,p.drop,stage,discard]);
});
test('Три независимых действия, точная разница, двойной клик и старый Назад',async()=>{
 const p=await page(),{e,control,calls,api}=p;e.pSubject.value='Черновик';const start=e.pStart.value;
 const a=control(local),b=control(check),c=control();assert.equal(new Set([a.status,b.status,c.status]).size,3);
 await a.run();await b.run();const diff=b.text();assert.match(diff,/Сверено с Exchange/);
 await Promise.all([c.run(),c.run()]);assert.deepEqual(calls,[['personalScheduleCheck',...args],stage]);
 assert.match(a.text(),/Локальное/);assert.equal(b.text(),diff);
 for(const s of [owner,zone.id,'Планы','Обед','Зал','Дом','Ничего не сохранено'])assert.ok(c.text().includes(s),s);
 assert.match(c.text(),/До:.*18:15 UTC-05:00.*19:15 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00/s);
 assert.doesNotMatch(c.text(),/Exact-T/);assert.ok(!p.buttons().some(n=>/Сохранить|Подтвердить/.test(n.textContent)));
 const back=control('Назад').run;back();back();assert.equal(c.text(),'');assert.deepEqual(calls.slice(1),[stage,discard]);
 api.personalScheduleStage=()=>({...reply,token:'New'});await control().run();back();assert.ok(p.back());p.back().onclick();
 assert.deepEqual(calls.slice(3),[stage,['personalScheduleDiscard','New']]);assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pStart.value,start);
});
test('Правка, закрытие, смена события или ящика отзывают и поздний токен',async()=>{
 for(const action of [p=>p.edit('pNewSubject','Б'),p=>p.edit('pNewLocation','В'),p=>p.edit('pNewEnd',args[10]),
  p=>p.edit('pNewBusy','Free'),p=>p.open('two',true),p=>p.switchOwner(),p=>p.close()])for(const late of [false,true]){
  const p=await page(),c=p.control();let finish;if(late)p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});
  const pending=c.run();if(!late)await pending;await action(p);finish?.(reply);await pending;
  assert.deepEqual(p.calls,[stage,discard]);assert.equal(c.text(),'');assert.equal(p.back(),undefined);
 }
});
test('Смена карточки или ящика не отзывает начатую запись и не принимает её поздний ответ',async()=>{
 for(const change of [p=>p.open('two'),p=>p.switchOwner(),p=>p.close()]){
  const p=await page(),gate=Promise.withResolvers();
  p.api.personalEditPending=()=>({owner,items:[]});p.api.personalScheduleReconcile=()=>({owner,state:'changed',verified:false});
  p.api.personalScheduleConfirm=()=>gate.promise;
  await p.control().run();const save=p.control('Сохранить тему, место и время').run,back=p.back().onclick;
  const first=save();await change(p);back();await save();const status=p.e.pBrowseStatus.textContent;
  gate.resolve({...checked,verified:true});await first;
  assert.deepEqual(p.calls,[stage,['personalScheduleConfirm',reply.token]]);assert.equal(p.e.pBrowseStatus.textContent,status);
 }
});
test('Отказ проверки нового ящика не равен смене ящика',async()=>{
 const p=await page();await p.control().run();let checks=0;
 p.api.inspect=()=>{checks++;return {calendars:[]};};await p.switchOwner();assert.equal(checks,1);
 assert.equal(p.e.owner.value,'a');assert.deepEqual(p.calls,[stage]);p.back().onclick();assert.deepEqual(p.calls,[stage,discard]);
});
test('Отказ после согласия, если изменился ввод во время проверки второго ящика',async()=>{
 const p=await page(),gate=Promise.withResolvers();let checks=0;
 p.api.inspect=()=>{checks++;return gate.promise;};
 const move=p.switchOwner();await new Promise(r=>setImmediate(r));
 assert.equal(checks,1);assert.equal(p.e.owner.value,'b');assert.equal(p.e.owner.disabled,true);
 p.e.pNewSubject.value='Правка после согласия';
 gate.resolve({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]});await move;
 assert.equal(p.e.owner.value,'a');assert.equal(p.e.pDetail.hidden,false);
 assert.equal(p.e.pNewSubject.value,'Правка после согласия');assert.deepEqual(p.calls,[]);
 assert.match(p.e.status.textContent,/Повторите переключение/);
});
test('Запоздалый ответ не заменяет новый обзор',async()=>{
 const p=await page();let finish;p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});const first=p.control().run();
 p.edit('pNewStart',args[9]);p.api.personalScheduleStage=()=>({...reply,token:'New'});await p.control().run();
 const back=p.back();finish(reply);await first;assert.equal(p.back(),back);back.onclick();
 assert.deepEqual(p.calls,[stage,stage,discard,['personalScheduleDiscard','New']]);
});
test('Подмена и отказ: не показывать данные, отзывать только пригодный токен',async()=>{
 const p=await page();for(const change of [{owner:'b'},{zoneId:'UTC'},{extra:true},...['before','after'].flatMap(k=>[
  {extra:true},{subject:'Нет'},{location:''},{start:reply[k].end},{end:reply[k].end.replace('.000Z','Z')}
 ].map(patch=>({[k]:{...reply[k],...patch}}))),{token:' '},{token:42},null]){
  p.calls.length=0;p.api.personalScheduleStage=()=>{if(!change)throw Error('приватное');return {...reply,...change};};
  const c=p.control();await c.run();assert.deepEqual(p.calls,change&&!('token' in change)?[stage,discard]:[stage]);
  assert.equal(p.back(),undefined);assert.match(c.text(),/Не удалось.*Ничего не сохранено/s);assert.doesNotMatch(c.text(),/После:|приватное|Exact-T/);
 }
});
test('Запрет записи, неполный API, чужие правки и взаимоисключение обзоров',async()=>{
 for(const mode of ['TB163+','personalScheduleStage','personalScheduleDiscard','personalScheduleCheck']){
  const p=await page(mode);assert.equal(p.button(),undefined);await p.control(local).run();assert.deepEqual(p.calls,[]);
 }
 const p=await page(),run=p.control().run,subject=p.e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 p.edit('pNewBusy','Free');await run();p.edit('pNewBusy','Busy');p.edit('pNewSubject','Планы');await run();assert.deepEqual(p.calls,[]);
 p.edit('pNewSubject','Обед');await p.control().run();await subject.onclick();assert.deepEqual(p.calls,[stage]);p.back().onclick();
 await subject.onclick();await run();assert.deepEqual(p.calls.map(c=>c[0]),['personalScheduleStage','personalScheduleDiscard','personalSubjectStage']);
 p.e.pSubjectActions.children.find(b=>b.textContent==='Назад').onclick();await p.control().run();assert.ok(p.back());
});
test('Правка прерывает сверку, очистка места передаётся явно, подмена поля гасит ответ',async()=>{
 const p=await page();let finish;p.api.personalScheduleCheck=()=>new Promise(r=>{finish=r;});
 const checking=p.control(check).run();await p.button().onclick();assert.deepEqual(p.calls,[['personalScheduleCheck',...args]]);
 p.e.pClearLocation.checked=true;p.e.pClearLocation.onchange();finish(checked);await checking;
 const cleared={...reply,after:{...after,location:''}};p.api.personalScheduleStage=()=>cleared;
 const c=p.control();await c.run();assert.match(c.text(),/Стало: очистить/);assert.equal(p.calls.at(-1)[9],'');
 p.back().onclick();p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});const pending=p.control().run();
 p.e.pNewStart={...p.e.pNewStart};finish(cleared);await pending;
 assert.deepEqual(p.calls.at(-1),discard);assert.equal(c.text(),'');assert.equal(p.back(),undefined);
});
for(const afterStay of [false,true])test(`Навигация в списке: поздний обзор ${afterStay?'после «Остаться»':'при открытом вопросе'}`,async()=>{
 const p=await page(undefined,'Без'),{e,api,calls}=p,gate=Promise.withResolvers();
 function visible(id,node=e.pBrowse){
  if(node.hidden)return;
  if(node.id===id)return node;
  for(const child of node.children||[]){const found=visible(id,child);if(found)return found;}
 }
 const stay=()=>visible('pDescriptionStay'),drop=()=>visible('pDescriptionDrop');
 function kept(){
  assert.equal(e.pDetail.hidden,false,'Карточка закрыта без согласия');
  assert.equal(e.pCandidate.value,'one');assert.equal(e.pSearch.value,'Без');
  assert.deepEqual([e.pNewSubject,e.pNewLocation,e.pNewStart,e.pNewEnd].map(n=>n.value),args.slice(7,11));
 }
 api.personalScheduleStage=()=>gate.promise;
 const pending=p.control().run();assert.deepEqual(calls,[stage]);
 e.pCandidate.value='two';await e.pCandidate.onchange();kept();
 assert.ok(stay()&&drop());const old=drop().onclick.bind(drop());
 e.pSearch.value='Юг';await e.pSearch.oninput();kept();
 const current=drop();assert.ok(current&&stay());await old();kept();assert.equal(drop(),current);
 async function remain(){await stay().onclick();kept();assert.ok(!stay()&&!drop());}
 if(afterStay)await remain();
 gate.resolve(reply);await pending;kept();assert.deepEqual(calls,[stage,discard]);assert.equal(p.back(),undefined);
 if(!afterStay){assert.equal(drop(),current);await remain();}
 api.personalScheduleStage=()=>({...reply,token:'New'});await p.control().run();
 const back=p.back();assert.ok(back);await old();kept();assert.equal(p.back(),back);
 assert.deepEqual(calls,[stage,discard,stage]);await back.onclick();
 assert.deepEqual(calls,[stage,discard,stage,['personalScheduleDiscard','New']]);
});
