'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const owner='box-1',otherOwner='box-2',row='occurrence-1',otherRow='occurrence-2';
const master='master-1',stamp='a'.repeat(64),token='preview-token',audience='SendToNone';
const old={subject:'Старая тема',location:'Старое место'};
const values={subject:'Новая тема',location:'Новое место'};
const card={kind:'seriesReadOnly',id:master,stamp,canChange:true,...old,owner,
 startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const preview='orgMasterPreviewBtn',confirm='orgMasterConfirmBtn',message='orgMasterConfirmMessage';
const success='Изменение серии подтверждено чтением Exchange.';
const duplicate='Повторная операция изменения серии не выполнялась.';
const warning='В Thunderbird 163 запись в Exchange отключена.';
const reads=[['orgList',owner],['occPending',owner]];
const throughConfirm=[...reads,['orgInspect',owner,row],
 ['orgMasterPreview',owner,master,stamp,{audience,...values}],['orgMasterConfirm',token]];

function element(){return {value:'',textContent:'',hidden:true,dataset:{},children:[],
 append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},
 setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},
 getAttribute(name){return this.attrs?.get(String(name))??null;},
 removeAttribute(name){this.attrs?.delete(String(name));}};}

async function harness({removed=false}={}){
 const calls=[],nodes=Object.fromEntries(['owner','status','writeWarning','orgWarning','orgPanel','orgEvent',
  'orgAbout','orgDetail','orgLoad','orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience',
  'orgMasterMessage',preview,confirm,message].map(id=>[id,element()]));
 const $=id=>nodes[id]??null;
 $('owner').value=owner;
 $('orgPanel').hidden=false;
 $('orgDetail').parentElement=$('orgPanel');
 $('orgMasterEdit').parentElement=$('orgPanel');
 $(message).parentElement=$('orgMasterEdit');
 $('orgMasterEdit').after=function(node){node.parentElement=this.parentElement;};
 const select=$('orgEvent');
 Object.defineProperties(select,{
  value:{get(){return this.children.find(node=>node.value===this.selection)?.value??this.children[0]?.value??'';},
   set(value){this.selection=value;}},
  selectedOptions:{get(){return this.children.filter(node=>node.value===this.value);}}
 });
 select.replaceChildren=function(){this.children=[];this.selection='';};
 let resolveConfirm,answered=false,clears=0;
 const response=new Promise(resolve=>{resolveConfirm=resolve;});
 const item=(id,title)=>({id,type:'Occurrence',title,start:'2030-07-01T09:00:00Z'});
 const methods={
  orgList:()=>({items:[item(otherRow,'Другая встреча'),
   ...(!removed||!answered?[item(row,old.subject)]:[])],pending:[]}),
  occPending:()=>[],
  orgInspect:()=>card,
  orgMasterPreview:()=>({token,old,values,audience}),
  orgMasterConfirm:()=>response
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  RosterUI:{clear(){clears++;}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 const ui=ctx.OrganizerUI;
 ui.bind();await ui.list();select.value=row;
 await $('orgLoad').onclick();
 assert.match($('orgAbout').textContent,/Тема: Старая тема/u);
 $('orgMasterSubject').value=values.subject;$('orgMasterLocation').value=values.location;
 $('orgMasterAudience').value=audience;
 await $(preview).onclick();
 assert.equal($(confirm).hidden,false);
 const pending=$(confirm).onclick();
 assert.deepEqual(calls,throughConfirm);
 return {$,ui,select,calls,clears:()=>clears,async answer(result){
  answered=true;resolveConfirm(result);await pending;
 }};
}

function assertMessage($,text){
 assert.equal($(message).textContent,text);
 for(let node=$(message);node;node=node.parentElement)assert.equal(node.hidden,false);
}

function cardState($){
 return [$('orgDetail').hidden,$('orgAbout').textContent,$(message).hidden,$(message).textContent,
  $('orgMasterMessage').textContent];
}

test('Исчезнувшая встреча: подтверждение остаётся видимым, другая строка не открывается',async()=>{
 const h=await harness({removed:true}),{$,select}=h;
 const clears=h.clears();
 await h.answer({verified:true});
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 assert.deepEqual(select.children.map(option=>option.value),[otherRow]);
 assert.equal(select.value,otherRow);
 assert.equal(h.clears(),clears+1,'Только reset перед list, без второго reset из open');
 assert.equal($('orgDetail').hidden,true);
 assertMessage($,success);
});

test('Дубликат без поля verified не перечитывает карточку, но обновляет список',async()=>{
 const h=await harness(),{$}=h;
 const about=$('orgAbout').textContent;
 await h.answer({duplicate:true});
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgAbout').textContent,about);
 assert.equal($(confirm).hidden,true);
 assertMessage($,duplicate);
});

test('Смена ящика во время подтверждения не вызывает чтений после ответа',async()=>{
 const h=await harness(),{$}=h;
 // Меняем только значение: проверка ящика нужна и без сброса редактора событием change.
 $('owner').value=otherOwner;
 const before=cardState($);
 await h.answer({verified:true});
 assert.deepEqual(h.calls,throughConfirm);
 assert.equal($('owner').value,otherOwner);
 assert.deepEqual(cardState($),before);
});

test('Режим чтения включился во время подтверждения: поздний ответ не обновляет карточку и текст',async()=>{
 const h=await harness(),{$,select}=h;
 $('writeWarning').textContent=warning;
 $('writeWarning').hidden=false;
 // Явное чтение списка применяет writeWarning, пока подтверждение ещё ждёт ответа.
 await h.ui.list();select.value=row;
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 assert.equal($(preview).disabled,true);
 assert.equal($(confirm).hidden,true);
 assert.equal($(message).textContent,'');
 assert.match($('orgWarning').textContent,/^В Thunderbird 163 запись в Exchange отключена\./u);
 const before=cardState($),warningText=$('orgWarning').textContent;
 await h.answer({verified:true});
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 assert.deepEqual(cardState($),before);
 assert.equal($('orgWarning').textContent,warningText);
});
