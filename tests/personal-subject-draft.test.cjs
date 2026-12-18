'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
const card={...times,owner:'a@example.invalid',subject:'<i>Сервер</i>'};
async function page(t){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],unexpected=[];
 const api={inspect:async()=>({writeWarning:'Только чтение',calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:async key=>({key,rows:['one','two'].map(id=>({...times,id,title:'Кэш'}))}),personalInspect:async()=>card};
 const reader=new Proxy(api,{get(obj,key){return (...args)=>{
  if(!Object.hasOwn(obj,key)){unexpected.push(key);throw Error(key);}
  calls.push([key,...args]);return obj[key](...args);
 };}});
 t.after(()=>assert.deepEqual(unexpected,[]));
 class FileReader{readAsDataURL(){this.result='data:text/plain;base64,YQ==';this.onload();}}
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,FileReader,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 const owner=key=>{e.owner.value=key;return e.owner.onchange();};
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 await owner('a');await e.tabPersonal.onclick();calls.length=0;
 await e.pList.onclick();select('one');
 return {e,api,calls,owner,select,open:()=>e.pOpen.onclick()};
}
function cleared(e){
 assert.ok(e.pSubjectDraft?.hidden,'Подготовка темы скрыта');assert.equal(e.pNewSubject.value,'');
 assert.equal(e.pSubjectDiff.textContent,'');assert.equal(e.pSubjectActions.children.length,0);
}
function compare(e,value){
 e.pNewSubject.value=value;e.pNewSubject.oninput();assert.equal(e.pSubjectDiff.textContent,'');
 e.pSubjectActions.children[0].onclick();return e.pSubjectDiff.textContent;
}
test('Только проверенная тема: сравнение и отмена без записи, изменения формы и вложений',async t=>{
 const {e,calls,open}=await page(t);
 e.pSubject.value='Черновик';e.pBody.value='Описание';const start=e.pStart.value;
 e.pAttachPick.files=[{name:'a.txt',size:1}];await e.pAttachPick.onchange();const file=e.pAttachList.children[0];assert.ok(file);
 await open();assert.equal(e.pDetail.hidden,false);assert.equal(e.pSubjectDraft?.hidden,false);
 const block=html.replace(/<form\b[\s\S]*?<\/form>/g,'').match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 for(const id of ['pSubjectDraft','pNewSubject','pSubjectActions','pSubjectDiff'])assert.ok(block.includes(`id="${id}"`));
 assert.ok(block.includes('Предпросмотр на этом компьютере. Изменения не сохранены в Exchange'));
 assert.deepEqual(e.pSubjectActions.children.map(b=>[b.tag,b.type,b.textContent]),[['button','button','Сравнить'],['button','button','Отмена']]);
 assert.equal(e.pNewSubject.value,card.subject);assert.equal(e.pSubjectDiff.textContent,'');
 assert.equal(compare(e,'  <b>После</b>  '),'До: <i>Сервер</i> → После: <b>После</b>');assert.equal(e.pSubjectDiff.innerHTML,undefined);
 for(const bad of ['  ','x'.repeat(256),'a\nb','b\r','\nтема','x\tY','x\0Y','a\x85b','x\ud800',' '+card.subject+' '])assert.match(compare(e,bad),/Укажите|не изменилась/);
 assert.equal(compare(e,'x'.repeat(255)),`До: ${card.subject} → После: ${'x'.repeat(255)}`);
 e.pSubjectActions.children[1].onclick();cleared(e);assert.equal(e.pDetail.hidden,false);
 assert.deepEqual(calls,[['personalList','a',true],['personalInspect','a','one']]);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pBody.value,'Описание');assert.equal(e.pStart.value,start);
 assert.equal(e.pAttachList.children[0],file);assert.ok(e.pPreview.disabled&&e.review.hidden);
});
function discardDraft(e,expected,external=false){
 assert.equal(e.pNewSubject.value,expected);assert.equal(e.pDetail.hidden,false);
 const button=external?e.switchConfirm:e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionDrop');
 if(external)assert.equal(e.switchNotice.hidden,false);
 assert.ok(button&&!button.hidden&&!button.disabled);return button.onclick();
}
test('После согласия смена выбора, ошибка, поиск и повторный запрос стирают локальные данные',async t=>{
 const {e,api,select,open}=await page(t);cleared(e);await open();compare(e,'Новое');select('two');
 await discardDraft(e,'Новое');assert.equal(e.pCandidate.value,'two');cleared(e);
 let resolve;api.personalInspect=()=>new Promise(r=>{resolve=r;});const late=open();select('one');select('two');
 resolve(card);await late;cleared(e);
 api.personalInspect=async()=>card;await open();compare(e,'Новое');api.personalInspect=async()=>{throw Error();};
 await open();const failed=discardDraft(e,'Новое');cleared(e);await failed;cleared(e);
 api.personalInspect=async()=>({...card,owner:'b@example.invalid'});await open();cleared(e);
 api.personalInspect=async()=>card;await open();compare(e,'Новое');e.pSearch.oninput();await discardDraft(e,'Новое');cleared(e);
 select('one');await open();compare(e,'Новое');await e.pList.onclick();await discardDraft(e,'Новое');cleared(e);
});
test('Ящики A→B→A: локальная тема не становится черновиком, поздняя карточка игнорируется',async t=>{
 const {e,api,owner,select,open}=await page(t);await open();compare(e,'Только A');await owner('b');await discardDraft(e,'Только A',true);cleared(e);
 assert.equal(e.owner.value,'b');assert.equal(e.switchNotice.hidden,true);await e.pList.onclick();select('one');
 api.personalInspect=async()=>({...card,owner:'b@example.invalid',subject:'Б'});await open();assert.equal(e.pNewSubject.value,'Б');
 let resolve;api.personalInspect=()=>new Promise(r=>{resolve=r;});const late=open();cleared(e);await owner('a');cleared(e);
 await e.pList.onclick();select('one');api.personalInspect=async()=>card;await open();const diff=compare(e,'Снова A');
 resolve({...card,owner:'b@example.invalid',subject:'Б'});await late;assert.equal(e.pSubjectDiff.textContent,diff);assert.equal(e.pNewSubject.value,'Снова A');
 await e.tabNew.onclick();await discardDraft(e,'Снова A',true);assert.equal(e.personalForm.hidden,true);cleared(e);
});
const revision='0123456789abcdef'.repeat(4),answer={owner:card.owner,before:card.subject,after:'<b>После</b>'};
function input(e,value){e.pNewSubject.value=value;e.pNewSubject.oninput();}
async function ready(p){
 p.api.personalInspect=async()=>({...card,revision});
 const prior=p.e.pNewSubject.value;
 await p.open();
 if(prior&&prior!==card.subject)await discardDraft(p.e,prior);
 assert.equal(p.e.pNewSubject.value,card.subject);assert.equal(p.e.pCandidate.value,'one');
 const buttons=p.e.pSubjectActions.children;
 assert.deepEqual(buttons.map(b=>b.textContent),['Сравнить','Отмена','Сверить с Exchange']);
 const check=buttons[2];assert.equal(check.tag,'button');assert.equal(check.type,'button');
 input(p.e,'  '+answer.after+'  ');return check;
}
test('Сверка доступна только с отпечатком из 64 строчных hex',async t=>{
 const p=await page(t);
 for(const bad of [null,[revision],revision.slice(1),revision+'0',revision.toUpperCase(),'g'.repeat(64)]){
  p.api.personalInspect=async()=>({...card,revision:bad});await p.open();assert.equal(p.e.pSubjectActions.children.length,2);
 }
});
test('TB163: сверка только для чтения, без токена и изменения черновика или вложения',async t=>{
 const p=await page(t),{e,api,calls}=p;
 e.pSubject.value='Черновик';e.pBody.value='Описание';const start=e.pStart.value;
 e.pAttachPick.files=[{name:'a.txt',size:1}];await e.pAttachPick.onchange();const file=e.pAttachList.children[0];assert.ok(file);
 api.personalSubjectPreview=async()=>answer;const check=await ready(p);assert.ok(!check.disabled);
 for(const bad of [' ','x'.repeat(256),'a\nb','b\r','x\tY','x\0Y','a\x85b','x\ud800',' '+card.subject+' ']){
  input(e,bad);await check.onclick();assert.match(e.pSubjectDiff.textContent,/Укажите|не изменилась/);
 }
 const local=compare(e,'  '+answer.after+'  ');assert.equal(local,`До: ${card.subject} → После: ${answer.after}`);
 await check.onclick();const text=e.pSubjectDiff.textContent;
 assert.ok(text.includes(local));assert.match(text,/сверено с Exchange/i);assert.match(text,/не сохранен/i);
 assert.equal(e.pSubjectDiff.innerHTML,undefined);assert.ok(!(text+e.pDetail.textContent+e.pBrowseStatus.textContent).includes(revision));
 assert.deepEqual(calls,[['personalList','a',true],['personalInspect','a','one'],['personalSubjectPreview','a','one',card.subject,answer.after,revision]]);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pBody.value,'Описание');assert.equal(e.pStart.value,start);
 assert.equal(e.pAttachList.children[0],file);assert.ok(e.pPreview.disabled&&e.review.hidden);
});
test('Отказ или неверный ответ снимает подтверждение без подробностей',async t=>{
 const p=await page(t),{e,api}=p;
 for(const bad of [null,undefined,{owner:'b@example.invalid'},{before:'Кэш'},{after:answer.after+' '},{token:'секрет'}]){
  const check=await ready(p);api.personalSubjectPreview=async()=>answer;await check.onclick();assert.match(e.pSubjectDiff.textContent,/сверено/i);
  api.personalSubjectPreview=async()=>{if(bad===undefined)throw Error('секрет '+revision);return bad&&{...answer,...bad};};
  const retry=check.onclick();assert.doesNotMatch(e.pSubjectDiff.textContent,/сверено/i);await retry;
  assert.match(e.pSubjectDiff.textContent,/откр.*заново/i);assert.doesNotMatch(e.pSubjectDiff.textContent,/сверено|секрет|До:|0123456789abcdef/i);
 }
});
test('Одна сверка в полёте: поздний ответ не восстанавливает отменённое или заменённое сравнение',async t=>{
 const p=await page(t),{e,api,calls,select,owner}=p;
 for(const change of ['отмена','ввод','выбор','ящик','просмотр','отказ']){
  const check=await ready(p);let finish;
  api.personalSubjectPreview=()=>new Promise((resolve,reject)=>{finish=()=>change==='отказ'?reject(Error('секрет')):resolve(answer);});
  calls.length=0;const late=check.onclick();assert.ok(check.disabled);check.onclick();
  if(change==='отмена')e.pSubjectActions.children[1].onclick();
  else if(change==='ввод'||change==='отказ'){input(e,'Другая');input(e,'  '+answer.after+'  ');}
  else{
   if(change==='выбор'){select('two');await discardDraft(e,'  '+answer.after+'  ');assert.equal(e.pCandidate.value,'two');select('one');}
   if(change==='ящик'){await owner('b');await discardDraft(e,'  '+answer.after+'  ',true);assert.equal(e.owner.value,'b');await owner('a');await e.pList.onclick();select('one');}
   await ready(p);
  }
  e.pSubjectActions.children[2]?.onclick();assert.equal(calls.filter(c=>c[0]==='personalSubjectPreview').length,1);
  finish();await late;assert.equal(e.pSubjectDiff.textContent,'',change);
  if(change==='отмена')cleared(e);else assert.ok(!e.pSubjectActions.children[2].disabled);
 }
});
