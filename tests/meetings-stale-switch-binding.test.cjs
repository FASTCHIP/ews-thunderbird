'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const A='box-a',B='box-b';
const warning='Ящик B доступен только для чтения.';
const calendars=[A,B].map(key=>({key,mail:key+'@example.invalid'}));
const draftA={subject:'Совещание A',body:'Повестка A',required:'a@example.invalid'};
const draftB={subject:'Совещание B',body:'Повестка B',required:'b@example.invalid'};
const editedA={...draftA,body:'Повестка A с несохранёнными правками'};

function element(tag,attrs=new Map()){
 return {tag,value:'',textContent:'',disabled:attrs.has('disabled'),hidden:attrs.has('hidden'),
  dataset:{},children:[],append(node){this.children.push(node);},replaceChildren(){this.children=[];},
  querySelectorAll(selector){return this.children.filter(node=>node.tag===selector);},
  getAttribute(name){return attrs.get(name)??null;},
  setAttribute(name,value){attrs.set(name,String(value));},removeAttribute(name){attrs.delete(name);}};
}

async function harness(){
 const nodes=new Map(),inspected=[],effects=[];
 for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
 }
 const $=id=>nodes.get(id)??null;
 const document={getElementById:$,createElement:tag=>element(tag),querySelectorAll(selector){
  if(selector==='button')return [...nodes.values(),...$('verbs').children].filter(node=>node.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return [...nodes.values()].filter(node=>node!==$('owner')&&['input','select','textarea'].includes(node.tag));
 }};
 let delayed;
 const api={inspect(){
  const owner=$('owner').value;
  inspected.push(owner);
  const seen={calendars,writeWarning:owner===B?warning:''};
  if(!delayed)return seen;
  const wait=delayed;delayed=null;
  return wait.then(()=>seen);
 },meetList(owner){
  effects.push('list:'+owner);
  return [{id:'invite-'+owner,start:'2030-07-01T09:00:00Z',title:'Встреча',organizer:'sender@example.invalid'}];
 }};
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){effects.push('clear');}},OrganizerUI:{bind(){},reset(){effects.push('reset');}}});
 const state=expr=>vm.runInContext(expr,ctx);
 vm.runInContext(source,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('owner').disabled,false,'инициализация завершилась');
 assert.deepEqual($('owner').children.map(node=>node.value),[A,B]);

 function changeOwner(owner){
  $('owner').value=owner;
  const done=$('owner').onchange();
  return $('switchNotice').hidden?done:$('switchConfirm').onclick();
 }
 function checkBinding(owner){
  assert.deepEqual([$('owner').value,state('bound')],[owner,owner+'|new'],'селектор и ключ черновика совпадают');
 }
 const fill=draft=>{for(const [id,value] of Object.entries(draft))$(id).value=value;};
 const checkFields=draft=>assert.deepEqual(Object.fromEntries(Object.keys(draft).map(id=>[id,$(id).value])),draft);
 await changeOwner(A);
 fill(draftA);
 await changeOwner(B);
 fill(draftB);
 await changeOwner(A);
 checkFields(draftA);
 await $('tabReply').onclick();
 await $('tabNew').onclick();
 fill(editedA);
 return {$,inspected,effects,state,changeOwner,checkBinding,checkFields,fill,holdInspect(){
  let release;
  delayed=new Promise(resolve=>{release=resolve;});
  return release;
 }};
}

function checkMode($,readonly){
 assert.equal($('writeWarning').hidden,!readonly);
 assert.equal($('writeWarning').textContent,readonly?warning:'');
 for(const id of ['previewCreate','pPreview']){
  assert.equal($(id).disabled,readonly,id);
  assert.equal($(id).getAttribute('aria-disabled'),readonly?'true':null,id);
 }
}

for(const [lateValue,name] of [
 [A,'отброшенная смена ящика не рассогласует селектор и черновики'],
 ['','после отброшенной смены ящика пустой селектор возвращается к привязанному ящику'],
 [null,'без подмены селектора смена ящика восстанавливает черновик и применяет режим чтения']
]){
 test(name,async()=>{
  const stale=lateValue!==null;
  const h=await harness(),{$}=h;
  const release=h.holdInspect();
  const switching=h.changeOwner(B);
  assert.equal($('owner').disabled,true);
  assert.equal($('owner').value,B);
  assert.deepEqual(h.inspected,['',A,B,A,B]);
  const mark=h.state('switchMark');
  const before=h.state('JSON.stringify([...drafts])');
  const effects=h.effects.slice(),items=$('event').children.slice();
  assert.deepEqual(items.map(item=>item.value),['invite-'+A]);
  $('status').textContent='Статус во время проверки';
  if(stale){
   $('owner').value=A;
   await $('owner').onchange(); // DOM-событие дошло до work(), но busy отбросил вызов switchTo.
   assert.equal(h.state('switchMark'),mark);
   assert.deepEqual(h.inspected,['',A,B,A,B]);
   assert.equal($('owner').value,A);
   // Программная запись не обязана генерировать ещё одно событие change.
   if(lateValue!==A)$('owner').value=lateValue;
  }
  release();
  await switching;
  assert.equal($('owner').disabled,false);

  // Негативный контроль: в отдельной копии исходника в памяти убрать только
  // проверку #owner перед фиксацией. В гонке bound станет B при селекторе A.
  if(stale){
   h.checkBinding(A);
   h.checkFields(editedA);
   checkMode($,false);
   assert.equal(h.state('JSON.stringify([...drafts])'),before,'черновики не сохранялись при отмене');
   assert.deepEqual(h.effects,effects,'списки и результаты не сбрасывались');
   assert.deepEqual($('event').children,items);
   assert.equal($('status').textContent,'Статус во время проверки');
   await h.changeOwner(B); // Штатное переключение теперь сохраняет правки A.
  }
  h.checkBinding(B);
  h.checkFields(draftB);
  checkMode($,true);
  const editedB={...draftB,body:'Повестка B с несохранёнными правками'};
  h.fill(editedB);
  await h.changeOwner(A);
  h.checkBinding(A);
  h.checkFields(editedA);
  checkMode($,false);
  await h.changeOwner(B);
  h.checkBinding(B);
  h.checkFields(editedB);
  checkMode($,true);
 });
}
