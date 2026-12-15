'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const initial='Исходное описание',draft='  Правка\nвторая строка ',filter='План',query='Юг';
const stay='pDescriptionStay',drop='pDescriptionDrop';

async function page(text=draft){
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}},
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(n=>n!==this);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},
  addEventListener(type,fn){if(type==='compositionend')this.finishComposition=fn;},
  setAttribute(){},removeAttribute(){},querySelectorAll(){return [];},focus(){document.activeElement=this;}};}
 const e={},calls=[],owner='a@example.invalid',times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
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
 const api={inspect:()=>state.inspect(),personalList:key=>({key,rows}),
  personalInspect:(_,id)=>({...rows.find(r=>r.id===id),owner,revision:'a'.repeat(64),description:initial}),
  personalDescriptionCheck(){},personalDescriptionStage:(_,id,before,after)=>({owner,before,after,token:'обзор'}),personalDescriptionDiscard(){}};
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
 assert.ok(card);assert.equal(edit?.value,initial);assert.equal(calls.at(-1),'personalInspect');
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
 change(text);kept();noPrompt();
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
 return {choose,input,search,change,kept,closed,noPrompt,prompt,e,visible,calls,mailbox,consent,state,calendars,review};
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
