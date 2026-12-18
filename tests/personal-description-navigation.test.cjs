'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const initial='Исходное описание',draft='  Правка\nвторая строка ',filter='План',query='Юг';
const stay='pDescriptionStay',drop='pDescriptionDrop';

async function page(text=draft,withSchedule=false,editor,allFields=false){
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}},
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(n=>n!==this);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},
  addEventListener(type,fn){if(type==='compositionend')this.finishComposition=fn;},
  setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];},focus(){document.activeElement=this;}};}
 const e={},calls=[],owner='a@example.invalid',days=editor==='Days';
 const times=days?{allDay:true,start:'2030-03-04',end:'2030-03-06'}:{start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))
  e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 function visible(id,node=e.pBrowse){
  if(node.hidden)return;
  if(node.id===id)return node;
  for(const child of node.children||[]){const found=visible(id,child);if(found)return found;}
 }
 const document={getElementById:id=>e[id]||visible(id),createElement:element,querySelectorAll:()=>[]};
 const rows=[{id:'one',title:'План Север',...times},{id:'two',title:'План Юг',...times}];
 const calendars=[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}],state={inspect:()=>({calendars})};
 const zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
 const fields=withSchedule?{subject:'План Север',location:'Зал',startZone:zone,endZone:zone}:{};
 const api={inspect:()=>state.inspect(),personalList:key=>({key,rows}),
  personalInspect:(_,id)=>({...rows.find(r=>r.id===id),owner,revision:'a'.repeat(64),description:text===null?undefined:initial,...fields}),
  personalDescriptionCheck(){},personalDescriptionStage:(_,id,before,after)=>({owner,before,after,token:'обзор'}),personalDescriptionDiscard(){}};
 if(withSchedule)Object.assign(api,{personalLocationPreview(){},personalTimePreview(){}});
 if(editor==='Delete'){
  api.personalDeleteStage=()=>({owner,subject:fields.subject,allDay:false,...times,token:'перенос'});
  api.personalDeleteDiscard=t=>{state.discarded=t;};
  api.personalDeleteConfirm=t=>{state.confirmed=t;};
 }else if(editor){
  if(!allFields&&editor!=='Time')delete api.personalTimePreview;
  if(days)api.personalDaysCheck=()=>{};
  if(!allFields&&editor==='Subject')delete api.personalLocationPreview;
  if(editor==='Details'){
   e.pBrowse.append(e.pDetail,e.pSubjectDraft,e.pLocationDraft,e.pCheckDetails,e.pDetailsDiff);
   e.pSubjectDraft.append(e.pNewSubject);e.pLocationDraft.append(e.pNewLocation,e.pClearLocation);
   Object.assign(api,{personalDetailsCheck(){},personalDetailsReconcile(){},personalEditPending(){}});
  }
  const name='personal'+editor,token='обзор-'+editor;
  if(['Busy','Reminder','Sensitivity','Categories'].includes(editor)){
   Object.assign(fields,{busy:'Busy',reminderSet:false,sensitivity:'Private',categories:['Дом']});
   const box=e['p'+editor+'Draft'];
   e.pBrowse.append(e.pDetail,box);
   box.append(...(editor==='Reminder'?[e.pReminderMode,e.pReminderMinutes]:[editor==='Busy'?e.pNewBusy:e['pEdit'+editor]]),
    e['pCheck'+editor],e['p'+editor+'Diff']);
   api[name+'Check']=api[name+'Reconcile']=api.personalEditPending=()=>{};
  }
  api[name+'Stage']=(_,id,a,b,c,d)=>{
   if(editor==='Categories'){a=JSON.parse(a);b=JSON.parse(b);}
   const pair=editor==='Details',before=pair?{subject:a,location:b}:a,after=pair?{subject:c,location:d}:b;
   const result={owner,before,after,token};return state.stage?state.stage(result):result;
  };
  if(days||editor==='Time')api[name+'Stage']=()=>{
   const before=days?{start:times.start,end:times.end}:{start:'2030-03-04T10:00:00.000Z',end:'2030-03-04T11:00:00.000Z'};
   const after={...before,end:days?'2030-03-07':'2030-03-04T12:15:00.000Z'};
   const result={owner,zoneId:zone.id,before,after,token};return state.stage?state.stage(result):result;
  };
  api[name+'Confirm']=t=>{state.confirmed=t;return state.confirm;};
  api[name+'Discard']=t=>{state.discarded=t;};
 }
 for(const [name,fn] of Object.entries(api))api[name]=(...args)=>{calls.push(name);return fn(...args);};
 const ui={bind(){},clearResults(){},reset(){}};
 e.pAttachments.querySelector=()=>element('button');
 class FileReader{readAsDataURL(){this.result='data:text/plain;base64,QQ==';this.onload();}}
 await vm.runInNewContext(js,{document,FileReader,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const {pSearch:search,pCandidate:select,pDetail:detail,pOpen:open}=e;
 const choose=id=>{select.value=id;select.onchange();};
 const input=value=>{search.value=value;search.oninput();};
 const options=()=>select.children.map(n=>n.value).filter(Boolean);
 input(filter);choose('one');await open.onclick();
 const card=detail.textContent,edit=visible('pEditDescription');
 assert.ok(card);assert.equal(edit?.value,text===null?undefined:initial);assert.equal(calls.at(-1),'personalInspect');
 calls.length=0;
 function change(value){edit.value=value;edit.oninput();}
 function kept(value=text){
  assert.deepEqual(calls,[]);assert.equal(detail.hidden,false,'Карточка закрыта без согласия');
  assert.equal(detail.textContent,card);assert.ok(visible('pEditDescription'));
  assert.equal(visible('pEditDescription').value,value);assert.equal(select.value,'one');
  assert.equal(search.value,filter);assert.deepEqual(options(),['one','two']);
 }
 function closed(value,id,ids){
  assert.deepEqual(calls,[]);assert.equal(detail.hidden,true);assert.ok(!visible('pEditDescription'));
  assert.equal(search.value,value);assert.deepEqual(options(),ids);assert.equal(select.value,id);
  assert.equal(open.disabled,!id);noPrompt();
 }
 function noPrompt(){assert.ok(!visible(stay)&&!visible(drop));}
 function prompt(){
  for(const id of [stay,drop]){
   const button=visible(id);assert.equal(button?.tag,'button',id);assert.ok(!button.disabled);
   assert.equal(typeof button.onclick,'function');
  }
  return {stay:visible(stay).onclick.bind(visible(stay)),drop:visible(drop).onclick.bind(visible(drop))};
 }
 if(text!==null){change(text);kept();}noPrompt();
 const mailbox=key=>{e.owner.value=key;return e.owner.onchange();};
 function consent(){
  assert.equal(e.switchNotice.hidden,false);assert.equal(e.owner.value,'a');kept();
  assert.match(e.switchText.textContent,/несохранённое описание будет потеряно/i);
  assert.match(e.switchConfirm.textContent,/отбросить описание/i);assert.equal(document.activeElement,e.switchStay);
  return e.switchConfirm.onclick;
 }
 async function review(){
  await visible('pDescriptionDraft').children.find(n=>n.textContent==='Подготовить обзор описания').onclick();
  assert.deepEqual(calls.splice(0),['personalDescriptionStage']);assert.match(visible('pDescriptionDiff').textContent,/Обзор описания/);
 }
 return {choose,input,search,change,kept,closed,noPrompt,prompt,e,visible,calls,mailbox,consent,state,calendars,review,document};
}

test('Тема: очистка места требует согласия даже без события; возврат к исходному разрешает чистое сохранение',async()=>{
 const p=await page(null,true,'Subject',true),{e,calls,visible}=p;
 e.pNewSubject.value='Новая';e.pNewSubject.oninput();
 const button=text=>e.pSubjectActions.children.find(n=>n.textContent===text);
 await button('Подготовить сохранение').onclick();e.pClearLocation.checked=true;
 const save=button('Сохранить').onclick;await save();
 assert.equal(visible('pPartialWarning').textContent,'Несохранённые изменения места будут потеряны. Сохранить только тему?');
 const old=visible('pPartialSave').onclick;e.pClearLocation.checked=false;await old();
 assert.deepEqual(calls,['personalSubjectStage']);await save();assert.deepEqual(calls,['personalSubjectStage','personalSubjectConfirm']);
});
test('Тема и место: правка времени по-прежнему запрещает обзор, подмена после обзора не даёт согласия',async()=>{
 const p=await page(null,true,'Details',true),{e,calls}=p;
 e.pNewSubject.value='Новая';e.pNewSubject.oninput();e.pNewLocation.value='Кафе';e.pNewLocation.oninput();
 const button=text=>e.pLocationDraft.children.find(n=>!n.hidden&&n.textContent===text);
 const original=e.pNewEnd.value;e.pNewEnd.value='';e.pNewEnd.oninput();
 await button('Подготовить обзор темы и места').onclick();assert.deepEqual(calls,[]);
 e.pNewEnd.value=original;e.pNewEnd.oninput();await button('Подготовить обзор темы и места').onclick();
 e.pNewEnd.value='';await button('Сохранить тему и место').onclick();
 assert.ok(!p.visible('pPartialWarning'));assert.deepEqual(calls,['personalDetailsStage','personalDetailsDiscard']);
});
test('Поиск при вопросе о перемещении отзывает обзор и старое согласие, но не ввод',async()=>{
 const p=await page(initial,true,'Delete'),{e,calls,visible}=p;
 const button=re=>e.pBrowse.children.find(n=>!n.hidden&&re.test(n.textContent));
 e.pNewSubject.value=' Новая ';e.pNewSubject.oninput();
 await button(/^Предпросмотр перемещения/).onclick();
 const move=button(/^Переместить в/).onclick;await move();
 assert.deepEqual(calls,['personalDeleteStage']);
 const old=visible('pMoveDrop').onclick;
 p.input(query);assert.ok(!visible('pMoveWarning'));assert.equal(p.state.discarded,'перенос');
 const choice=p.prompt();await old();await move();await choice.stay();await old();
 assert.deepEqual(calls,['personalDeleteStage','personalDeleteDiscard']);
 assert.equal(e.pNewSubject.value,' Новая ');assert.equal(e.pCandidate.value,'one');assert.equal(p.search.value,filter);
 assert.equal(e.pDetail.hidden,false);assert.ok(!button(/^Переместить в/));
 await button(/^Предпросмотр перемещения/).onclick();
 const fresh=button(/^Переместить в/);await fresh.onclick();
 const send=visible('pMoveDrop').onclick;await old();await move();
 assert.equal(visible('pMoveDrop').onclick,send);assert.equal(p.state.confirmed,undefined);
 await send();await send();
 assert.deepEqual(calls,['personalDeleteStage','personalDeleteDiscard','personalDeleteStage','personalDeleteConfirm']);
 assert.equal(p.state.confirmed,'перенос');
});
async function partial(kind){
 const p=await page(null,true,kind,true),{e,calls}=p,box=e['p'+kind+'Actions'];
 for(const [field,value] of [[e.pNewSubject,'Новая'],[e.pNewLocation,'Кафе'],[e.pNewEnd,'2030-03-04T07:15']]){
  field.value=value;field.oninput();
 }
 const button=re=>box.children.find(n=>re.test(n.textContent));
 await button(/^Подготовить/).onclick();assert.deepEqual(calls.splice(0),['personal'+kind+'Stage']);
 const save=button(/^Сохранить/).onclick;
 await save();assert.deepEqual(calls,[]);
 return {...p,save,back:button(/^Назад/).onclick,accept:()=>p.visible('pPartialSave').onclick};
}
for(const [kind,lost,target] of [['Subject','места и времени','тему'],['Location','темы и времени','место'],['Time','темы и места','время']]){
 test(`${kind}: вопрос до расхода токена, Остаться и однократное согласие`,async()=>{
  const p=await partial(kind),{visible,e,calls}=p;
  const warning=visible('pPartialWarning'),keep=visible('pPartialStay'),only=visible('pPartialSave');
  assert.equal(warning.role,'alert');assert.equal(warning.textContent,`Несохранённые изменения ${lost} будут потеряны. Сохранить только ${target}?`);
  assert.equal(p.document.activeElement,keep);assert.equal(keep.textContent,'Остаться');
  assert.equal(only.textContent,`Сохранить только ${target}`);
  for(const b of [keep,only]){assert.equal(b.type,'button');assert.equal(b['aria-describedby'],warning.id);}
  const old=p.accept();await p.save();assert.equal(p.accept(),old);await keep.onclick();assert.ok(!visible('pPartialWarning'));
  assert.deepEqual([e.pNewSubject.value,e.pNewLocation.value,e.pNewEnd.value],['Новая','Кафе','2030-03-04T07:15']);
  await p.save();const send=p.accept();await old();assert.deepEqual(calls,[]);
  assert.equal(visible('pPartialSave')?.onclick,send,'Старое согласие не должно закрыть новый вопрос');
  await send();await send();await p.save();
  assert.deepEqual(calls,['personal'+kind+'Confirm']);assert.equal(p.state.confirmed,'обзор-'+kind);
 });
}
test('Сохранение темы: подмена обзора или скрытая соседняя правка не должны обходить вопрос',async()=>{
 for(const change of [e=>{e.pSubjectDiff.textContent='';},e=>{e.pSubjectActions.children=[];},
  e=>{e.pNewLocation.value='Кафе';e.pNewLocation.oninput();e.pLocationDraft.hidden=true;},
  e=>{e.pNewEnd.value='';e.pNewEnd.oninput();e.pTimeDraft.hidden=true;}]){
  const {e,calls,visible}=await page(null,true,'Subject',true);
  e.pNewSubject.value='Новая';e.pNewSubject.oninput();
  const button=text=>e.pSubjectActions.children.find(n=>n.textContent===text);
  await button('Подготовить сохранение').onclick();const click=button('Сохранить').onclick;
  change(e);await click();assert.deepEqual(calls,['personalSubjectStage'],String(change));
  assert.ok(!visible('pPartialWarning'));
 }
});

test('Частичное сохранение: подмена без события, переход и Назад отзывают согласие',async()=>{
 for(const change of [p=>{p.e.pNewLocation.value+=' ';},p=>{p.e.pSubjectDiff.textContent+='!';},
  p=>{p.visible('pPartialSave').textContent='Остаться';},p=>{p.e.pNewStart={...p.e.pNewStart};},
  p=>{p.visible('pPartialStay')['aria-describedby']='';},p=>{p.e.pSubjectActions.children=[];},
  p=>{p.input(query);p.prompt().stay();},async p=>{await p.mailbox('b');await p.e.switchStay.onclick();}]){
  const p=await partial('Subject'),old=p.accept();await change(p);await old();assert.deepEqual(p.calls,[]);
  assert.ok(!p.visible('pPartialWarning'));
 }
 const p=await partial('Time'),old=p.accept();p.back();await old();assert.deepEqual(p.calls,['personalTimeDiscard']);
});

test('Сырая незавершённая тема без Stage и изменения времени защищена при поиске',async()=>{
 const p=await page(null,true),subject=p.e.pNewSubject;
 subject.value=' ';subject.oninput();p.input(query);
 const choice=p.prompt();assert.equal(p.search.value,filter);assert.equal(p.e.pCandidate.value,'one');
 await choice.stay();assert.equal(subject.value,' ');assert.deepEqual(p.calls,[]);
});

test('Очистка места, скрытые поля, возврат к исходному и одиночная правка времени',async()=>{
 const p=await page(null,true),{pClearLocation:clear,pNewEnd:end,pNewSubject:title}=p.e;
 clear.checked=true;clear.onchange();p.choose('two');await p.prompt().stay();assert.equal(clear.checked,true);
 clear.checked=false;clear.onchange();title.value='';title.oninput();p.input(query);await p.prompt().stay();
 title.value='План Север';title.oninput();const original=end.value;end.value='';end.oninput();p.choose('two');
 const choice=p.prompt();assert.equal(p.visible('pDescriptionWarning').textContent,'Несохранённые изменения времени будут потеряны. Изменить выбор записи?');
 assert.equal(p.e.pCandidate.value,'one');assert.equal(p.search.value,filter);await choice.stay();assert.equal(end.value,'');
 p.choose('two');await choice.drop();assert.equal(p.e.pCandidate.value,'one');
 assert.equal(p.visible('pDescriptionWarning').textContent,'Несохранённые изменения времени будут потеряны. Изменить выбор записи?');
 await p.prompt().drop();p.closed(filter,'two',['one','two']);
 const clean=await page(null,true);clean.e.pNewEnd.value='';clean.e.pNewEnd.oninput();
 clean.e.pNewEnd.value=original;clean.e.pNewEnd.oninput();clean.choose('two');clean.closed(filter,'two',['one','two']);
 const q=await page(null,true,'Subject');q.e.pNewLocation.value='Нет редактора';q.e.pSubjectDraft.hidden=true;
 q.e.pNewSubject.value='Скрыто';q.input(query);q.closed(query,'',['two']);
});

for(const kind of ['Time','Days']){
 const days=kind==='Days',name='personal'+kind,token='обзор-'+kind;
 async function edited(){
  const p=await page(null,true,kind),{e}=p;
  const first=days?p.visible('pDaysFirst'):e.pNewStart,last=days?p.visible('pDaysLast'):e.pNewEnd;
  const box=days?first.parentNode:e.pTimeActions;
  const button=re=>box.children.find(n=>!n.hidden&&re.test(n.textContent));
  e.pBody.value='Создание';last.value=days?'2030-03-06':'2030-03-04T07:15';last.oninput();
  return {...p,first,last,stage:()=>button(/^Подготовить/).onclick(),save:()=>button(/^Сохранить/)?.onclick};
 }
 test(`${kind}: неполный ввод, подмена без события и явный переход`,async()=>{
  const p=await edited();p.last.value='';p.last.oninput();p.input(query);
  assert.equal(p.visible('pDescriptionWarning').textContent,`Несохранённые изменения ${days?'дат':'времени'} будут потеряны. Применить поиск?`);
  const old=p.prompt();p.first.value='2030-03-';await old.drop();p.noPrompt();
  assert.equal(p.e.pCandidate.value,'one');assert.equal(p.search.value,filter);assert.equal(p.last.value,'');
  p.input(query);await p.prompt().drop();p.closed(query,'',['two']);
  const q=await edited();(days?q.first.parentNode:q.e.pTimeDraft).hidden=true;q.input(query);q.closed(query,'',['two']);
 });
 test(`${kind}: старое согласие после Назад не открывает запись, новое отзывает только текущий обзор`,async()=>{
  const p=await edited(),{e}=p;await p.stage();await e.pOpen.onclick();const old=p.prompt();
  const box=days?p.first.parentNode:e.pTimeActions;
  box.children.find(n=>n.textContent==='Назад'&&!n.hidden).onclick();await old.drop();
  assert.deepEqual(p.calls.splice(0),[name+'Stage',name+'Discard']);assert.equal(e.pCandidate.value,'one');
  await p.stage();const send=p.save();await e.pOpen.onclick();const go=p.prompt().drop;
  await send();assert.deepEqual(p.calls,[name+'Stage']);await go();await go();await send();
  assert.deepEqual(p.calls,[name+'Stage',name+'Discard','personalInspect']);assert.equal(e.pBody.value,'Создание');
 });
 test(`${kind}: lock и отказ inspect сохраняют обзор, Остаться разрешает Save`,async()=>{
  const p=await edited(),{e,state}=p;await p.stage();const send=p.save(),value=p.last.value;
  assert.deepEqual(p.calls.splice(0),[name+'Stage']);await e.pOpen.onclick();await send();await p.prompt().stay();
  await p.mailbox('b');await send();assert.deepEqual(p.calls,[]);
  let reject;state.inspect=()=>new Promise((_,fail)=>{reject=fail;});const check=e.switchConfirm.onclick();
  await send();assert.deepEqual(p.calls.splice(0),['inspect']);reject(Error('Отказ'));await check;
  assert.equal(e.owner.value,'a');assert.equal(e.pBody.value,'Создание');assert.equal(e.pCandidate.value,'one');
  assert.equal(p.search.value,filter);assert.equal(p.last.value,value);assert.equal(p.save(),send);
  await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);await send();assert.deepEqual(p.calls,[]);
  await e.switchStay.onclick();let finish;state.confirm=new Promise(resolve=>{finish=resolve;});
  const done=send();assert.equal(state.confirmed,token);await e.tabNew.onclick();finish();await done;
  assert.deepEqual(p.calls,[name+'Confirm']);
 });
 test(`${kind}: один Discard при смене ящика, поздний Stage отзывается и после Остаться`,async()=>{
  const p=await edited();let finish;p.state.stage=r=>new Promise(resolve=>{finish=()=>resolve(r);});
  const pending=p.stage();await p.e.pList.onclick();await p.prompt().stay();finish();await pending;
  assert.deepEqual(p.calls,[name+'Stage',name+'Discard']);assert.equal(p.state.discarded,token);assert.equal(p.save(),undefined);
  const q=await edited();await q.stage();await q.mailbox('b');const go=q.e.switchConfirm.onclick;await go();await go();
  assert.equal(q.e.owner.value,'b');assert.deepEqual(q.calls,[name+'Stage','inspect',name+'Discard']);assert.equal(q.state.discarded,token);
 });
}

for(const [kind,box,prepare,save] of [
 ['Subject','pSubjectActions','Подготовить сохранение','Сохранить'],
 ['Location','pLocationActions','Подготовить сохранение места','Сохранить место'],
 ['Details','pLocationDraft','Подготовить обзор темы и места','Сохранить тему и место']
]){
 const name='personal'+kind,token='обзор-'+kind;
 async function edited(){
  const p=await page(null,true,kind),{e}=p;
  e.pBody.value='Создание';
  if(kind!=='Location'){e.pNewSubject.value='Новая';e.pNewSubject.oninput();}
  if(kind!=='Subject'){e.pNewLocation.value='Кафе';e.pNewLocation.oninput();}
  const button=text=>e[box].children.find(n=>!n.hidden&&n.textContent===text);
  p.stage=()=>button(prepare).onclick();p.save=()=>button(save);
  p.intact=()=>{
   assert.equal(e.owner.value,'a');assert.equal(e.pBody.value,'Создание');assert.equal(e.pCandidate.value,'one');
   assert.equal(p.search.value,filter);assert.equal(e.pDetail.hidden,false);assert.deepEqual(p.calls,[]);
  };
  return p;
 }
 test(`${kind}: ввод без времени, устаревшие согласия и обновление`,async()=>{
  const p=await edited(),{e}=p;
  p.choose('two');const old=p.prompt();p.intact();await e.pOpen.onclick();await old.drop();p.intact();
  const field=kind==='Location'?e.pNewLocation:e.pNewSubject;
  field.value+='!';await p.prompt().drop();p.noPrompt();p.intact();
  await p.mailbox('b');assert.equal(e.switchNotice.hidden,false);field.value+='?';await e.switchConfirm.onclick();p.intact();
  await e.pList.onclick();p.intact();await p.prompt().drop();assert.deepEqual(p.calls,['personalList']);
 });
 test(`${kind}: обзор сохраняется при отказе inspect и до выбора; после Остаться можно сохранить`,async()=>{
  const p=await edited(),{e,state}=p;await p.stage();assert.deepEqual(p.calls.splice(0),[name+'Stage']);
  const send=p.save().onclick;
  p.input(query);await send();p.intact();await p.prompt().stay();
  await p.mailbox('b');assert.equal(e.switchNotice.hidden,false);await send();p.intact();
  let reject;state.inspect=()=>new Promise((_,fail)=>{reject=fail;});
  const checking=e.switchConfirm.onclick();assert.deepEqual(p.calls.splice(0),['inspect']);await send();
  reject(Error('Отказ'));await checking;p.intact();assert.equal(p.save().onclick,send);
  await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);await send();p.intact();await e.switchStay.onclick();
  let finish;state.confirm=new Promise(resolve=>{finish=resolve;});const done=send();
  assert.equal(state.confirmed,token);await e.tabNew.onclick();finish();await done;assert.deepEqual(p.calls,[name+'Confirm']);
 });
 test(`${kind}: один отзыв готового обзора только после перехода`,async()=>{
  const p=await edited();await p.stage();assert.deepEqual(p.calls.splice(0),[name+'Stage']);
  p.choose('two');const old=p.prompt();await old.stay();await old.drop();p.intact();assert.ok(p.save());
  await p.mailbox('b');p.intact();const go=p.e.switchConfirm.onclick;await go();await go();
  assert.deepEqual(p.calls,['inspect',name+'Discard']);assert.equal(p.state.discarded,token);assert.equal(p.e.owner.value,'b');
  await p.mailbox('a');assert.equal(p.e.pBody.value,'Создание');
 });
 test(`${kind}: поздний Stage отзывается даже после Остаться`,async()=>{
  const p=await edited();let finish;p.state.stage=result=>new Promise(resolve=>{finish=()=>resolve(result);});
  const pending=p.stage();assert.deepEqual(p.calls.splice(0),[name+'Stage']);
  p.input(query);await p.prompt().stay();p.intact();finish();await pending;
  assert.deepEqual(p.calls,[name+'Discard']);assert.equal(p.state.discarded,token);assert.ok(!p.save());
 });
}

for(const [kind,id,after] of [['Busy','pNewBusy','Free'],['Reminder','pReminderMinutes','15'],
 ['Sensitivity','pEditSensitivity','Personal'],['Categories','pEditCategories','Работа']]){
 async function edited(){
  const p=await page(null,true,kind),{e}=p,field=e[id],box=e['p'+kind+'Draft'];
  const original=field.value;e.pBody.value='Создание';
  if(kind==='Reminder'){e.pReminderMode.value='on';e.pReminderMode.onchange();}
  field.value=after;field.oninput();
  const button=re=>box.children.find(n=>!n.hidden&&re.test(n.textContent));
  return {...p,field,original,stage:()=>button(/^Подготовить/).onclick(),save:()=>button(/^Сохранить/)?.onclick,
   back:()=>button(/^Назад$/).onclick()};
 }
 test(`${kind}: pList не обновляет список без согласия`,async()=>{
  const p=await edited();await p.e.pList.onclick();assert.deepEqual(p.calls,[]);
  await p.prompt().drop();assert.deepEqual(p.calls,['personalList']);
 });
 const name='personal'+kind,token='обзор-'+kind;
 test(`${kind}: неполный ввод и возврат к исходному`,async()=>{
  const p=await edited();p.field.value=kind==='Categories'?'Дом\n':'';p.field.oninput();
  p.input(query);const old=p.prompt();p.field.value=after;await old.drop();
  assert.equal(p.search.value,filter);assert.equal(p.e.pCandidate.value,'one');p.noPrompt();
  p.field.value=p.original;p.field.oninput();
  if(kind==='Reminder'){p.e.pReminderMode.value='off';p.e.pReminderMode.onchange();}
  p.input(query);p.closed(query,'',['two']);
 });
 test(`${kind}: подмена обзора и старый Drop не открывают запись, уход отзывает один токен`,async()=>{
  const p=await edited(),{e}=p;await p.stage();const send=p.save();
  assert.equal(typeof send,'function');await e.pOpen.onclick();const old=p.prompt();
  const diff=e['p'+kind+'Diff'],text=diff.textContent;diff.textContent+='!';await old.drop();p.noPrompt();
  diff.textContent=text;p.choose('two');await old.drop();await send();assert.deepEqual(p.calls,[name+'Stage']);
  const go=p.prompt().drop;await go();await go();await send();assert.equal(e.pCandidate.value,'two');
  assert.deepEqual(p.calls,[name+'Stage',name+'Discard']);assert.equal(p.state.discarded,token);
 });
 test(`${kind}: Назад отменяет согласие, подмена без события во время inspect отменяет переход`,async()=>{
  const p=await edited(),{e,state}=p;await p.stage();p.input(query);const old=p.prompt();
  p.back();await old.drop();assert.equal(p.search.value,filter);assert.equal(e.pDetail.hidden,false);
  assert.deepEqual(p.calls.splice(0),[name+'Stage',name+'Discard']);
  let finish;state.inspect=()=>new Promise(resolve=>{finish=resolve;});await p.mailbox('b');
  const checking=e.switchConfirm.onclick();p.field.value='';finish({calendars:p.calendars});await checking;
  assert.equal(e.owner.value,'a');assert.equal(p.field.value,'');assert.equal(e.pBody.value,'Создание');
  assert.equal(e.pCandidate.value,'one');assert.deepEqual(p.calls,['inspect']);
 });
 test(`${kind}: отказ inspect и Остаться сохраняют обзор до Confirm`,async()=>{
  const p=await edited(),{e,state}=p;await p.stage();const save=p.save();
  p.input(query);await save();await p.prompt().stay();await p.mailbox('b');await save();
  let reject;state.inspect=()=>new Promise((_,fail)=>{reject=fail;});
  const checking=e.switchConfirm.onclick();await save();reject(Error('Отказ'));await checking;
  assert.equal(e.owner.value,'a');assert.equal(e.pBody.value,'Создание');assert.equal(e.pCandidate.value,'one');
  assert.equal(p.search.value,filter);assert.equal(p.field.value,after);assert.equal(p.save(),save);
  await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);await save();await e.switchStay.onclick();
  assert.deepEqual(p.calls,[name+'Stage','inspect']);let finish;state.confirm=new Promise(resolve=>{finish=resolve;});
  const done=save();assert.equal(state.confirmed,token);await e.tabNew.onclick();finish();await done;
  assert.deepEqual(p.calls,[name+'Stage','inspect',name+'Confirm']);
 });
 test(`${kind}: новый Stage после Остаться, поздний токен и смена ящика`,async()=>{
  const p=await edited();let finish;p.state.stage=r=>new Promise(resolve=>{finish=()=>resolve({...r,token:'старый'});});
  const pending=p.stage();await p.e.pList.onclick();await p.prompt().stay();p.state.stage=null;
  await p.stage();const save=p.save();assert.ok(save);finish();await pending;
  assert.equal(p.save(),save);assert.equal(p.state.discarded,'старый');await p.mailbox('b');
  const go=p.e.switchConfirm.onclick;await go();await go();assert.equal(p.e.owner.value,'b');
  assert.deepEqual(p.calls,[name+'Stage',name+'Stage',name+'Discard','inspect',name+'Discard']);assert.equal(p.state.discarded,token);
 });
}

const actions=[
 ['Смена записи',p=>p.choose('two'),filter,'two',['one','two']],
 ['Поиск',p=>p.input(query),query,'',['two']],
 ['Завершение ввода IME',p=>{
  p.search.value='Ю';p.search.oninput({isComposing:true});p.noPrompt();assert.equal(p.search.value,'Ю');
  p.search.value=query;p.search.finishComposition();
 },query,'',['two']],
 ['Очистка поиска по Escape',p=>{
  let prevented=false;p.search.onkeydown({key:'Escape',preventDefault(){prevented=true;}});assert.ok(prevented);
 },'','',['one','two']]
];
for(const [name,act,value,id,ids] of actions){
 test(`${name}: остаться, затем явно отбросить описание без автооткрытия`,async()=>{
  const p=await page();act(p);p.kept();const first=p.prompt();
  await first.stay();p.kept();p.noPrompt();await first.drop();p.kept();
  act(p);p.kept();await p.prompt().drop();p.closed(value,id,ids);
 });
}
for(const text of [null,draft])test(`Очищенное место и один край времени: ${text?'с описанием':'без описания'}`,async()=>{
 const p=await page(text,true),{pNewLocation:place,pNewEnd:end}=p.e;
 assert.equal(place.value,'Зал');place.value='';place.oninput();
 assert.ok(end.value);end.value='2030-03-04T12:15';end.oninput();
 p.input(query);assert.equal(p.search.value,filter);assert.equal(p.e.pCandidate.value,'one');
 const message=p.visible('pDescriptionWarning');assert.match(message.textContent,/места и времени/);
 if(text)assert.match(message.textContent,/описани/);
 const first=p.prompt();await first.stay();p.noPrompt();
 assert.equal(place.value,'');assert.equal(end.value,'2030-03-04T12:15');
 if(text)p.kept();
 p.e.pOpen.onclick();const stale=p.prompt();end.oninput();await stale.drop();
 p.e.pList.onclick();const replaced=p.prompt();p.visible(drop).textContent='Остаться';await replaced.drop();
 assert.deepEqual(p.calls,[]);
 p.choose('two');await first.drop();assert.equal(p.e.pCandidate.value,'one');
 await p.prompt().drop();p.closed(filter,'two',['one','two']);
});
for(const [name,act,value,id,ids] of actions)test(`Тема и время: ${name}, согласие относится к исходному вводу`,async()=>{
 const p=await page(null,true),{pNewSubject:subject,pNewStart:start}=p.e;
 subject.value='Иная тема';subject.oninput();start.value='2030-03-04T04:30';start.oninput();
 act(p);const stale=p.prompt();assert.equal(p.search.value,filter);assert.equal(p.e.pCandidate.value,'one');
 start.value='2030-03-04T04:45';await stale.drop();p.noPrompt();
 assert.equal(p.e.pDetail.hidden,false);assert.equal(p.search.value,filter);assert.equal(p.e.pCandidate.value,'one');
 assert.equal(start.value,'2030-03-04T04:45');assert.equal(subject.value,'Иная тема');
 act(p);await p.prompt().drop();p.closed(value,id,ids);
});
test('Новое намерение: старое согласие не выполняет ни выбор, ни поиск',async()=>{
 const p=await page();p.choose('two');p.kept();const old=p.prompt();
 p.input(query);p.kept();const current=p.prompt();await old.drop();p.kept();
 p.prompt();await current.drop();p.closed(query,'',['two']);
});
test('Правка после запроса отменяет прежнее согласие',async()=>{
 const p=await page();p.input(query);p.kept();const old=p.prompt();
 const next=draft+'!';p.change(next);await old.drop();p.kept(next);
 p.choose('two');p.kept(next);await p.prompt().drop();p.closed(filter,'two',['one','two']);
});
for(const [name,value] of [['Очищенное',''],['Невалидное','текст\u202e']]){
 test(`${name} описание тоже требует согласия`,async()=>{
  const p=await page(value);p.choose('two');p.kept();await p.prompt().stay();p.kept();p.noPrompt();
  p.input(query);p.kept();await p.prompt().drop();p.closed(query,'',['two']);
 });
}
test('После возврата исходного текста выбор и поиск свободны',async()=>{
 const p=await page();p.change(initial);p.choose('two');p.closed(filter,'two',['one','two']);
 p.input(query);p.closed(query,'',['two']);
});

test('Без черновика создания: текущая вкладка, Остаться и смена команды сохраняют описание',async()=>{
 const p=await page(),{e}=p;
 await e.tabPersonal.onclick();p.kept();assert.equal(e.switchNotice.hidden,true);
 await p.mailbox('b');const old=p.consent();await e.switchStay.onclick();await old();p.kept();
 await e.tabNew.onclick();const tab=p.consent();await p.mailbox('b');const box=p.consent();
 await tab();p.kept();p.change(draft+'!');p.change(draft);await box();p.kept();
 await e.tabNew.onclick();await p.consent()();assert.equal(e.newForm.hidden,false);p.closed('','',[]);
});
test('Смена ящика: подменённый вопрос или кнопка не сбрасывают описание',async()=>{
 for(const change of [e=>{e.switchNotice.hidden=true;},e=>{e.switchText.textContent='Продолжить?';},
   e=>{e.switchConfirm.textContent='Остаться';},e=>{e.switchConfirm={...e.switchConfirm};}]){
  const p=await page();await p.review();await p.mailbox('b');const consent=p.consent();
  change(p.e);await consent();p.kept();assert.equal(p.e.owner.value,'a');
  assert.match(p.visible('pDescriptionDiff').textContent,/Обзор описания/);
 }
});
test('Обзор меняет согласие; в другой ящик не переносятся ни описание, ни форма создания',async()=>{
 const p=await page(),{e}=p;e.pBody.value='Создание';
 await p.mailbox('b');const old=p.consent();await p.review();await old();p.kept();
 await p.mailbox('b');const confirm=p.consent();assert.match(e.switchText.textContent,/черновик создания.*в памяти/i);
 await confirm();assert.deepEqual(p.calls.splice(0),['inspect','personalDescriptionDiscard']);
 assert.equal(e.owner.value,'b');assert.equal(e.pBody.value,'');p.closed('','',[]);
 await p.mailbox('a');assert.equal(e.pBody.value,'Создание');assert.ok(!p.visible('pEditDescription'));
});
test('Смена вкладки: предупреждение о потере вложения, Остаться сохраняет обзор и файл',async()=>{
 const p=await page(),{e}=p;await p.review();
 e.pAttachPick.files=[{name:'план.txt',size:1}];await e.pAttachPick.onchange();
 await e.tabNew.onclick();const old=p.consent();assert.match(e.switchText.textContent,/Вложения не сохранятся: «план.txt»/);
 await e.switchStay.onclick();await old();p.kept();assert.equal(e.pAttachList.children.length,1);
 assert.match(p.visible('pDescriptionDiff').textContent,/Обзор описания/);
 await e.tabNew.onclick();await p.consent()();assert.deepEqual(p.calls.splice(0),['personalDescriptionDiscard']);
 assert.equal(e.pAttachList.children.length,0);p.closed('','',[]);
});
for(const reason of ['ошибка','подмена','правка','правка формы','подмена выбора','запрет записи'])test('Проверка ящика: '+reason,async()=>{
 const p=await page(),{e}=p;await p.review();await p.mailbox('b');
 let finish;p.state.inspect=()=>new Promise(resolve=>{finish=resolve;});
 const done=p.consent()();assert.deepEqual(p.calls.splice(0),['inspect']);p.kept();
 if(reason==='правка')p.change('Новая версия');
 if(reason==='правка формы')e.pBody.value='Изменение';
 if(reason==='подмена выбора')e.owner.value='';
 finish(reason==='ошибка'?Promise.reject(Error('Отказ')):!['подмена','запрет записи'].includes(reason)?{calendars:p.calendars}:
  {calendars:[p.calendars[0],{key:'b',mail:'x@example.invalid'}],writeWarning:reason==='запрет записи'?'Только чтение':''});
 await done;assert.equal(e.owner.value,'a');
 if(reason==='правка'||reason==='запрет записи')assert.deepEqual(p.calls.splice(0),['personalDescriptionDiscard']);
 else assert.match(p.visible('pDescriptionDiff').textContent,/Обзор описания/);
 if(reason==='запрет записи')assert.equal(e.pPreview.disabled,true);
 p.kept(reason==='правка'?'Новая версия':draft);
});
