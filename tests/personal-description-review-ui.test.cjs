'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before=' План\n',after=' <б>\n😀 ',token='Exact-T';
const reply={owner,before,after,token},args=['a','one',before,after,revision],stage='Подготовить обзор описания';
async function page(adapter=true,writeWarning='',methods=[]){
 const e={},calls=[],reads=[],closed=[],p={e,calls,reads,reply};
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(name,fn){this[name]=fn;},focus(){p.focus=this;},
  setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 const document={getElementById:id=>e[id],createElement(tag){
  const node=element(tag);
  if(tag==='textarea'&&methods.includes('crlf')){
   let value='';Object.defineProperty(node,'value',{get:()=>value,set:v=>{value=v.replace(/\r\n?/g,'\n');}});
  }
  return node;
 },querySelectorAll:()=>[]};
 const item={owner,revision,description:before,subject:'Планы',location:'Зал',start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
 const zone={id:'UTC',timeZone:'UTC'};
 if(methods.includes('files'))item.attachmentInfo={files:[{name:'План.txt',size:10}],partial:false};
 if(methods.includes('crlf'))item.description='Строка\r\nДругая';
 if(methods.includes('days'))Object.assign(item,{allDay:true,start:'2030-03-04',end:'2030-03-05',startZone:zone,endZone:zone});
 const api={inspect:()=>({writeWarning,calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList(key){reads.push('список');return {key,rows:['one','two'].map(id=>({id,title:item.subject,...item}))};},
  personalInspect(key,id){reads.push(id);return item;},personalLocationPreview(){},
  personalSubjectStage(){calls.push('тема');return p.subjectReply??{owner,before:item.subject,after:'Дом',token:'S'};},
  personalSubjectConfirm(){calls.push('сохранение');return p.confirmReply;},personalSubjectDiscard(){calls.push('отзыв темы');},
  personalDescriptionCheck(...a){calls.push(['сверка',...a]);return {owner,before,after};}};
 const editor={stage(...a){calls.push(a);return p.reply;},discard(t){calls.push(['отзыв',t]);}};
 if(methods.includes('delete'))Object.assign(api,{
  personalDeleteStage(){calls.push('удаление');return {owner,subject:item.subject,start:item.start,end:item.end,allDay:false,token:'D'};},
  personalDeleteDiscard(t){calls.push(['отзыв',t]);},personalDeleteConfirm(){calls.push('перемещение');}});
 if(methods.includes('days'))Object.assign(api,{
  personalDaysCheck(){},personalDaysStage(){calls.push('даты');return p.daysReply;},
  personalDaysDiscard(t){calls.push(['отзыв',t]);},personalDaysConfirm(){calls.push('запись дат');}});
 if(methods.includes('confirm'))api.personalDescriptionConfirm=()=>calls.push('запись описания');
 if(methods.includes('local'))delete api.personalDescriptionCheck;
 if(adapter==='partial')delete editor.discard;
 if(methods.includes('stage'))api.personalDescriptionStage=function(...a){assert.equal(this,api);calls.push(a);return p.reply;};
 if(methods.includes('discard'))api.personalDescriptionDiscard=function(...a){assert.equal(this,api);calls.push(['отзыв',...a]);};
 const ui={bind(){},reset(){},clearResults(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},editor,
  window:{addEventListener(name,fn){if(name==='pagehide')closed.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(adapter?js.replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,editor);'):js,ctx);
 const mailbox=value=>{e.owner.value=value;return e.owner.onchange();};
 const open=id=>{e.pCandidate.value=id;e.pCandidate.onchange();return e.pOpen.onclick();};
 await mailbox('a');await e.tabPersonal.onclick();e.pBody.value='Создание';await e.pList.onclick();
 if(methods.includes('filter')){e.pSearch.value=' Пл ';e.pSearch.oninput();}
 await open('one');reads.length=0;
 p.revoke=()=>ctx.applyWriteMode({calendars:[]});
 const box=e.pBrowse.children.find(n=>n.id==='pDescriptionDraft'),get=id=>box.children.find(n=>n.id===id),edit=get('pEditDescription');
 const button=text=>box.children.find(n=>!n.hidden&&n.tag==='button'&&n.type==='button'&&n.textContent===text);
 const change=value=>{edit.value=value;edit.oninput();};if(!methods.includes('initial'))change(after);
 return Object.assign(p,{button,change,edit,open,mailbox,close:()=>closed.forEach(fn=>fn()),block:()=>ctx.applyWriteMode({writeWarning:'TB163+'}),
  text:()=>get('pDescriptionDiff').textContent,run:()=>button(stage).onclick(),back:()=>button('Назад')});
}
test('Штатная страница и неполный адаптер: только сравнение и сверка; TB163+ оставляет сравнение',async()=>{
 for(const adapter of [false,'partial',true]){
  const p=await page(adapter,adapter===true?'TB163+':'');assert.equal(p.button(stage),undefined);assert.equal(p.back(),undefined);
  p.button('Сравнить описание').onclick();assert.ok(p.text().includes(after));
  if(adapter===true)assert.equal(p.button('Сверить описание'),undefined);
  else{await p.button('Сверить описание').onclick();assert.match(p.text(),/^Описание сверено/);}
  assert.deepEqual(p.calls,adapter===true?[]:[['сверка',...args]]);
 }
});
const standard=(warning='')=>page(false,warning,['stage','discard']);
function safety(p,value){
 const box=p.e.pBrowse.children.find(n=>!n.hidden&&n.id==='pDescriptionDraft');
 const hint=box.children.find(n=>!n.hidden&&n.id==='pDescriptionHint');
 assert.equal(p.edit.value,value);
 assert.match(hint.textContent,/Сохранение описания недоступно: нельзя гарантировать сохранность исходного форматирования \(HTML\/RTF\) и вложений\./);
 assert.match(hint.textContent,/Исходный формат не проверен\..*Ничего не сохранено\./);
 if(value!==before)assert.match(hint.textContent,/верните исходное описание/);
 for(const node of [p.edit,...box.children.filter(n=>!n.hidden&&n.tag==='button')]){
  assert.doesNotMatch(node.textContent,/сохранить|подтвердить/i);
  assert.equal(node['aria-describedby'],node===p.back()?'pDescriptionHint pDescriptionDiff':'pDescriptionHint');
 }
 return hint.textContent;
}
test('Ограничение сохранения доступно до ввода и после правки без сверки или обзора',async()=>{
 for(const mode of ['local','check','TB163+']){
  const p=await page(false,mode==='TB163+'?mode:'',['initial',mode]);
  safety(p,before);p.change(after);safety(p,after);assert.deepEqual(p.calls,[]);
 }
});
test('Успешная сверка текста и обзор не разрешают запись даже при поддельном Confirm',async()=>{
 let initial;
 for(const files of [false,true]){
  const p=await page(false,'',['initial','stage','discard','confirm',...(files?['files']:[])]);
  assert.match(p.e.pDetail.textContent,files?/Вложения:\n1\. План\.txt \(10 байт\)/:/Вложения: нет данных/);
  const hint=safety(p,before);initial??=hint;assert.equal(hint,initial);
  assert.match(hint,/сверка проверяет исходный текст в Exchange/);
  p.change(after);const dirty=safety(p,after);
  await p.button('Сверить описание').onclick();assert.match(p.text(),/^Описание сверено/);
  assert.equal(safety(p,after),dirty);
  await p.run();assert.match(p.text(),/^Обзор описания/);assert.equal(p.focus,p.back());
  assert.equal(safety(p,after),dirty);
  p.back().onclick();assert.equal(p.focus,p.edit);assert.equal(p.text(),'');
  assert.equal(safety(p,after),dirty);assert.equal(p.e.pBody.value,'Создание');
  assert.deepEqual(p.calls,[['сверка',...args],args,['отзыв',token]]);
 }
});
test('Штатная страница: обзор с предупреждением и точный однократный отзыв по Назад',async()=>{
 const p=await standard();p.button('Сравнить описание').onclick();assert.ok(p.text().includes(after));
 await p.button('Сверить описание').onclick();assert.match(p.text(),/^Описание сверено/);
 assert.ok(p.button(stage));await p.run();
 assert.equal(p.text(),`Обзор описания. Исходный формат не проверен.\nБыло:\n${before}\nСтало:\n${after}\nНичего не сохранено.`);
 const back=p.back().onclick;back();back();p.close();
 assert.equal(p.text(),'');assert.equal(p.back(),undefined);
 assert.deepEqual(p.calls,[['сверка',...args],args,['отзыв',token]]);
});
test('Штатная страница: одного метода недостаточно; TB163+ запрещает обзор и сверку',async()=>{
 for(const p of [await page(false,'',['stage']),await page(false,'',['discard'])]){
  assert.equal(p.button(stage),undefined);assert.equal(p.back(),undefined);
  p.button('Сравнить описание').onclick();assert.ok(p.text().includes(after));
  await p.button('Сверить описание').onclick();assert.match(p.text(),/^Описание сверено/);
  assert.deepEqual(p.calls,[['сверка',...args]]);
 }
 const p=await standard('TB163+');assert.equal(p.button(stage),undefined);assert.equal(p.button('Сверить описание'),undefined);
 p.button('Сравнить описание').onclick();assert.ok(p.text().includes(after));assert.deepEqual(p.calls,[]);
});
async function changeMailbox(p){
 const text=p.text();await p.mailbox('b');
 assert.equal(p.e.owner.value,'a');assert.equal(p.e.switchNotice.hidden,false);
 assert.equal(p.text(),text);assert.equal(p.edit.value,after);assert.deepEqual(p.calls,[args]);
 await p.e.switchConfirm.onclick();assert.equal(p.e.owner.value,'b');assert.equal(p.e.pBody.value,'');
}
test('Штатная страница: закрытие, смена ящика и блокировка отзывают готовый и поздний токен',async()=>{
 for(const leave of [p=>p.close(),changeMailbox,p=>p.block()])for(const late of [false,true]){
  const p=await standard();let finish;if(late)p.reply=new Promise(r=>{finish=r;});
  const run=p.button(stage).onclick,pending=run();if(!late)await pending;
  await leave(p);finish?.(reply);await pending;await run();
  assert.equal(p.text(),'');assert.equal(p.back(),undefined);assert.deepEqual(p.calls,[args,['отзыв',token]]);
 }
});
test('Точный обзор, двойной клик, возврат, очистка и устаревшие обработчики',async()=>{
 const p=await page(),run=p.button(stage).onclick;await Promise.all([run(),run()]);
 const header='Обзор описания. Исходный формат не проверен.\nБыло:\n'+before+'\n';
 assert.equal(p.text(),header+'Стало:\n'+after+'\nНичего не сохранено.');assert.ok(p.button('Сверить описание').disabled);
 const back=p.back().onclick;back();back();await run();assert.equal(p.text(),'');assert.equal(p.edit.value,after);
 p.change('');p.reply={...reply,after:'',token:'T2'};await p.run();back();
 assert.equal(p.text(),header+'Стало: очистить описание.\nНичего не сохранено.');p.back().onclick();
 assert.deepEqual(p.calls,[args,['отзыв',token],['a','one',before,'',revision],['отзыв','T2']]);assert.equal(p.e.pBody.value,'Создание');
});
function warning(p){
 const box=p.e.pBrowse.children.find(n=>!n.hidden&&n.children.some(c=>c.id==='pDescriptionDrop'));
 assert.ok(box,'Предупреждение в карточке');
 const [stay,drop]=['pDescriptionStay','pDescriptionDrop'].map(id=>box.children.find(n=>n.id===id));
 const message=box.children.find(n=>n.role==='alert');assert.match(message.textContent,/несохранённое описание.*потеряно/i);
 for(const b of [stay,drop]){assert.equal(b.type,'button');assert.equal(b['aria-describedby'],message.id);}
 assert.equal(stay.textContent,'Остаться');assert.equal(p.focus,stay);assert.match(drop.textContent,/отбросить/i);
 return {stay:stay.onclick,drop:drop.onclick};
}
function choose(p){p.e.pCandidate.value='two';p.e.pCandidate.onchange();}
test('Отзыв готового и позднего токена при смене контекста, правке, сбросе и блокировке',async()=>{
 async function switchCard(p){
  choose(p);assert.deepEqual(p.calls,[args]);await warning(p).drop();assert.deepEqual(p.reads,[]);
  await p.e.pOpen.onclick();assert.deepEqual(p.reads,['two']);
 }
 for(const action of [p=>p.close(),switchCard,changeMailbox,p=>p.block(),p=>p.change('Другое'),p=>p.button('Сбросить черновик описания').onclick()]){
  for(const late of [false,true]){
   const p=await page();let finish;if(late)p.reply=new Promise(r=>{finish=r;});
   const run=p.button(stage).onclick,first=run();if(!late)await first;await action(p);finish?.(reply);await first;await run();
   assert.equal(p.back(),undefined);assert.equal(p.text(),'');assert.deepEqual(p.calls,[args,['отзыв',token]]);
  }
 }
});
test('Навигация сохраняет карточку и обзор до явного отказа от описания',async()=>{
 for(const action of ['выбор','открыть','повтор','список','поиск','compositionend','Escape']){
  const p=await page(false,'',['stage','discard','filter']),{pSearch:q,pCandidate:s,pDetail:d}=p.e;
  await p.run();const review=p.text(),detail=d.textContent;
  function attempt(){
   if(action==='выбор')return choose(p);
   if(action==='список')return p.e.pList.onclick();
   if(action==='открыть')s.value='two';
   if(['открыть','повтор'].includes(action))return p.e.pOpen.onclick();
   if(action==='Escape')return q.onkeydown({key:'Escape',preventDefault(){}});
   q.value=' нет ';if(action==='поиск')return q.oninput();
   q.oninput({isComposing:true});assert.equal(q.value,' нет ');q.compositionend();
  }
  function intact(){
   assert.equal(s.value,'one',action);assert.equal(q.value,' Пл ');assert.equal(d.textContent,detail);assert.equal(d.hidden,false);
   assert.equal(p.edit.value,after);assert.equal(p.text(),review);assert.ok(p.back());assert.deepEqual(p.calls,[args]);assert.deepEqual(p.reads,[]);
  }
  await attempt();intact();const old=warning(p);old.stay();intact();
  await attempt();const next=warning(p);await old.drop();intact();await next.drop();await next.drop();
  assert.deepEqual(p.calls,[args,['отзыв',token]]);
  assert.deepEqual(p.reads,({список:['список'],открыть:['two'],повтор:['one']})[action]||[]);
  assert.equal(s.value,['выбор','открыть'].includes(action)?'two':action==='повтор'?'one':'');
  assert.equal(q.value,['поиск','compositionend'].includes(action)?' нет ':['список','Escape'].includes(action)?'':' Пл ');
  if(action==='поиск'||action==='compositionend')assert.equal(p.e.pCount.textContent,'Найдено: 0 из 2');
 }
});
test('Повторная навигация не подменяет исходный выбор и не затрагивает следующий черновик',async()=>{
 const p=await page(false,'TB163+');p.change('');choose(p);const {drop}=warning(p);
 await p.e.pOpen.onclick();const second=warning(p);await p.e.pList.onclick();const third=warning(p);
  await drop();await second.drop();assert.equal(p.e.pCandidate.value,'one');assert.deepEqual(p.reads,[]);
  assert.equal(warning(p).drop,third.drop);choose(p);await third.drop();assert.deepEqual(p.reads,[]);
  await warning(p).drop();assert.equal(p.e.pCandidate.value,'two');assert.deepEqual(p.reads,[]);
 await p.e.pOpen.onclick();const box=p.e.pBrowse.children.find(n=>!n.hidden&&n.id==='pDescriptionDraft');
 const next=box.children.find(n=>n.id==='pEditDescription');next.value='Другой';next.oninput();await drop();
 assert.equal(next.value,'Другой');assert.deepEqual(p.reads,['two']);assert.deepEqual(p.calls,[]);
});
test('Скрытое или изменённое предупреждение не даёт согласия на сброс',async()=>{
 for(const change of [n=>{n.hidden=true;},n=>{n.children[0].textContent='Обновить?';},n=>{n.children.pop();}]){
  const p=await page();await p.e.pList.onclick();const {drop}=warning(p);
  const notice=p.e.pBrowse.children.find(n=>n.children.some(c=>c.id==='pDescriptionDrop'));
  assert.match(notice.children[0].textContent,/Обновить список/);change(notice);await drop();
  assert.equal(p.edit.value,after);assert.deepEqual(p.reads,[]);assert.deepEqual(p.calls,[]);
 }
});
test('Старое согласие недействительно после правки, сброса, отзыва владельца или ухода',async()=>{
 for(const leave of [p=>p.change('Новый'),p=>{p.edit.value='Новый';},p=>{p.change('');p.change(after);},
  p=>{p.button('Сбросить черновик описания').onclick();p.change(after);},p=>p.revoke(),p=>p.mailbox('b'),p=>p.close()]){
  const p=await page();await p.e.pList.onclick();const {drop}=warning(p);await leave(p);
  const value=p.edit.value;await drop();assert.equal(p.edit.value,value);assert.deepEqual(p.reads,[]);
 }
});
test('Неверный ответ и поздний ответ не подменяют новый обзор',async()=>{
 const p=await page();for(const patch of [{owner:'чужой'},{before:''},{after:''},{extra:true}]){
  p.reply={...reply,...patch};await p.run();assert.equal(p.back(),undefined);assert.match(p.text(),/^Не удалось.*Ничего не сохранено/);
  assert.deepEqual(p.calls.splice(0),[args,['отзыв',token]]);
 }
 let finish;p.reply=new Promise(r=>{finish=r;});const first=p.run();p.change('Б');p.change(after);p.reply={...reply,token:'новый'};
 await p.run();const back=p.back();finish(reply);await first;assert.equal(p.back(),back);back.onclick();
 assert.deepEqual(p.calls,[args,args,['отзыв',token],['отзыв','новый']]);
});
test('Во время обзора нет параллельной сверки или подготовки темы; правка места отзывает обзор',async()=>{
 const p=await page(),{pNewSubject:subject,pNewLocation:place,pSubjectActions:actions}=p.e;
 const prepare=actions.children.find(n=>/^Подготовить/.test(n.textContent)).onclick;
 const check=p.button('Сверить описание').onclick;
 await p.run();await check();subject.value='Дом';await prepare();subject.value='Планы';
 assert.deepEqual(p.calls,[args]);assert.ok(p.back());
 place.value='Кабинет';place.oninput();assert.equal(p.back(),undefined);await p.run();
 assert.equal(place.value,'Кабинет');assert.equal(p.edit.value,after);assert.deepEqual(p.calls,[args,['отзыв',token]]);
 place.value='Зал';place.oninput();await check();assert.match(p.text(),/^Описание сверено/);
});
test('Исходный и недопустимый текст не передаются адаптеру',async()=>{
 const p=await page();for(const value of [before,'\r','\u202e','\ud800','😀'.repeat(8000)+'я']){
  p.change(value);await p.run();assert.equal(p.back(),undefined);
 }
 assert.deepEqual(p.calls,[]);
});
test('После штатной отмены темы доступны обзор описания и Назад без записи',async()=>{
 const p=await page(false,'',['stage','discard','confirm']);
 const {pNewSubject:field,pSubjectDraft:draft,pSubjectActions:actions}=p.e;
 assert.equal(field.value,'Планы');field.value='Дом';field.oninput();
 assert.equal(p.button(stage).disabled,true);await p.run();assert.deepEqual(p.calls,[]);
 actions.children.find(n=>n.textContent==='Отмена').onclick();
 assert.equal(p.button(stage).disabled,false);await p.run();
 assert.match(p.text(),/^Обзор описания/);safety(p,after);
 const back=p.back().onclick;back();back();
 assert.equal(p.text(),'');assert.equal(p.edit.value,after);assert.equal(p.e.pBody.value,'Создание');
 assert.equal(draft.hidden,true);assert.equal(field.value,'');assert.equal(field.oninput,null);
 assert.deepEqual(p.calls,[args,['отзыв',token]]);
});
test('Скрытие, подмена и скрытый ввод темы не разрешают обзор описания',async()=>{
 for(const cancelled of [false,true])for(const tamper of [
  e=>{e.pSubjectDraft.hidden=!cancelled;},e=>{e.pNewSubject.oninput=()=>{};},
  e=>{e.pNewSubject.value=cancelled?'Планы':'';},e=>{e.pSubjectDraft.isConnected=false;},
  e=>{e.pNewSubject={...e.pNewSubject};},e=>{e.pSubjectDraft={...e.pSubjectDraft};},
  e=>{e.pSubjectDraft.contains=()=>false;},e=>{e.pBrowse.contains=n=>n!==e.pSubjectDraft;}
 ]){
  const p=await standard(),{e}=p;
  if(cancelled)e.pSubjectActions.children.find(n=>n.textContent==='Отмена').onclick();
  assert.equal(p.button(stage).disabled,false);tamper(e);await p.run();
  assert.deepEqual(p.calls,[]);assert.equal(p.edit.value,after);
 }
});
test('Соседняя правка и обзор темы не затираются',async()=>{
 const p=await page(),field=p.e.pNewSubject;field.value='Дом';field.oninput();await p.run();assert.equal(field.value,'Дом');assert.deepEqual(p.calls,[]);
 const prepare=p.e.pSubjectActions.children.find(n=>/^Подготовить/.test(n.textContent));
 await prepare.onclick();await p.e.pSubjectActions.children.find(n=>n.textContent==='Сохранить')?.onclick();
 assert.equal(p.edit.value,after);assert.deepEqual(p.calls,[]);
 for(const value of ['',before+' ','\u202e']){
  p.change(before);assert.equal(prepare.disabled,false);p.change(value);assert.equal(prepare.disabled,true);
  await prepare.onclick();assert.deepEqual(p.calls,[]);
 }
 p.button('Сбросить черновик описания').onclick();assert.equal(prepare.disabled,false);
 await prepare.onclick();await p.run();assert.deepEqual(p.calls,['тема']);assert.equal(p.edit.value,before);
});
test('Подготовка темы блокирует ввод до Назад; сохранённый обработчик не стирает описание',async()=>{
 const p=await standard(),{pNewSubject:field,pSubjectActions:actions}=p.e;
 p.change(before);field.value='Дом';field.oninput();
 let finish;p.subjectReply=new Promise(r=>{finish=r;});
 const pending=actions.children.find(n=>/^Подготовить/.test(n.textContent)).onclick();
 assert.equal(p.edit.disabled,true);finish({owner,before:'Планы',after:'Дом',token:'S'});await pending;
 assert.equal(p.edit.disabled,true);const [save,back]=actions.children;
 p.edit.value=after;await save.onclick();assert.deepEqual(p.calls,['тема']);
 back.onclick();assert.equal(p.edit.disabled,false);assert.equal(p.edit.value,after);
 await save.onclick();assert.deepEqual(p.calls,['тема','отзыв темы']);
});
test('Пока идёт подтверждение темы, описание недоступно',async()=>{
 const p=await page(false),{pNewSubject:field,pSubjectActions:actions}=p.e;
 p.change(before);field.value='Дом';field.oninput();
 await actions.children.find(n=>/^Подготовить/.test(n.textContent)).onclick();
 let finish;p.confirmReply=new Promise(r=>{finish=r;});const pending=actions.children[0].onclick();
 assert.deepEqual(p.calls,['тема','сохранение']);assert.equal(p.edit.disabled,true);
 await p.open('two');const next=p.e.pBrowse.children.find(n=>!n.hidden&&n.id==='pDescriptionDraft').children.find(n=>n.id==='pEditDescription');
 assert.equal(next.disabled,true);
 finish({owner,before:'Планы',after:'Дом',verified:true});await pending;
 assert.equal(next.disabled,false);assert.equal(next.value,before);
});
test('Очистка описания блокирует удаление и сохранённые обработчики; Назад возвращает ввод',async()=>{
 const p=await page(false,'',['delete']),nodes=p.e.pBrowse.children;
 const start=nodes.find(n=>/^Предпросмотр перемещения/.test(n.textContent)),prepare=start.onclick;
 p.change('');assert.equal(start.disabled,true);await prepare();assert.deepEqual(p.calls,[]);
 const hint=nodes.find(n=>n.id==='pDescriptionDraft').children.find(n=>n.id==='pDescriptionHint');
 assert.match(hint.textContent,/верните исходное описание.*«Сбросить черновик описания»/);
 p.change(before);assert.equal(start.disabled,false);await prepare();assert.equal(p.edit.disabled,true);
 const move=nodes.find(n=>/^Переместить в/.test(n.textContent)).onclick;
 p.edit.value='';await move();nodes.find(n=>n.textContent==='Назад').onclick();await move();
 assert.equal(p.edit.disabled,false);assert.equal(p.edit.value,'');assert.deepEqual(p.calls,['удаление',['отзыв','D']]);
});
test('Даты на весь день: блокировка до ответа и Назад, немедленное обновление при сбросе',async()=>{
 const p=await page(false,'',['days']),nodes=p.e.pBrowse.children.find(n=>n.children.some(c=>c.type==='date')).children;
 const last=nodes.find(n=>n.id==='pDaysLast'),prepare=nodes.find(n=>/^Подготовить сохранение дат/.test(n.textContent));
 last.value='2030-03-05';last.oninput();assert.equal(prepare.disabled,true);await prepare.onclick();assert.deepEqual(p.calls,[]);
 p.button('Сбросить черновик описания').onclick();assert.equal(prepare.disabled,false);
 let finish;p.daysReply=new Promise(r=>{finish=r;});const pending=prepare.onclick();assert.equal(p.edit.disabled,true);
 finish({owner,zoneId:'UTC',before:{start:'2030-03-04',end:'2030-03-05'},after:{start:'2030-03-04',end:'2030-03-06'},token:'A'});
 await pending;assert.equal(p.edit.disabled,true);nodes.find(n=>n.textContent==='Назад').onclick();assert.equal(p.edit.disabled,false);
 p.change('\u202e');assert.equal(prepare.disabled,true);assert.deepEqual(p.calls,['даты',['отзыв','A']]);
});
test('Сброс описания с CRLF возвращает доступ к теме, но не разрешает сверку нормализованного текста',async()=>{
 const p=await page(false,'',['stage','discard','crlf']);
 const subject=p.e.pNewSubject;subject.value='Дом';subject.oninput();
 const prepare=p.e.pSubjectActions.children.find(n=>/^Подготовить/.test(n.textContent));
 assert.equal(prepare.disabled,true);p.button('Сбросить черновик описания').onclick();
 assert.equal(p.edit.value,'Строка\nДругая');assert.equal(prepare.disabled,false);
 assert.equal(p.button(stage),undefined);assert.equal(p.button('Сверить описание'),undefined);
 await prepare.onclick();assert.deepEqual(p.calls,['тема']);
});
