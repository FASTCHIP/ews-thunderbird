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

async function harness({removed=false,prior=[]}={}){
 const calls=[],nodes=Object.fromEntries(['owner','status','writeWarning','orgWarning','orgPanel','orgEvent','orgPending',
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
   ...(!removed||!answered?[item(row,old.subject)]:[])],pending:prior}),
  occPending:()=>[],
  orgInspect:()=>card,
  orgMasterPreview:()=>({token,old,values,audience}),
  orgMasterConfirm:()=>response
 };
 const api=Object.fromEntries(Object.keys(methods).map(name=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return methods[name](...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  tell:text=>{$('status').textContent=text;},
  localInstant:d=>d.toLocaleString(),RosterUI:{clear(){clears++;}},PlannerUI:{setEdit(){}}});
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
 return {$,ui,select,calls,methods,item,clears:()=>clears,async answer(result){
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

const uncertainty='Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.';
const uncertain={uncertain:true,verified:false};
const lateOccurrence={kind:'occChange',id:master,index:2,date:'2030-07-02',title:'Экземпляр А'};

async function journal(){
 const h=await harness({prior:[{kind:'change',id:otherRow,title:'Прежняя операция'}]});
 const {$,select,methods,item}=h;
 const [option]=select.selectedOptions,[box]=$('orgPending').children,[button]=box.children;
 assert.equal(option.value,row);
 assert.equal(button.dataset.item,otherRow);
 assert.equal(typeof button.onclick,'function');
 const about=$('orgAbout').textContent;
 methods.orgList=k=>k===otherOwner?
  {items:[item('row-b','Встреча Б')],pending:[{kind:'change',id:'pending-b',title:'Операция Б'}]}:
  {items:[item(otherRow,'Обновлённая встреча А')],pending:[{kind:'masterChange',id:master,title:'Серия А'}]};
 function retained(){
  assert.equal($('owner').value,owner);
  assert.equal(select.value,row);
  assert.strictEqual(select.selectedOptions[0],option);
  assert.deepEqual(select.children.map(o=>o.value),[otherRow,row]);
  assert.equal($('orgDetail').hidden,false);
  assert.equal($('orgAbout').textContent,about);
  assert.equal($('orgMasterEdit').hidden,false);
  assert.equal($('orgMasterSubject').value,values.subject);
  assert.equal($('orgMasterLocation').value,values.location);
  assert.equal($('orgMasterAudience').value,audience);
  assertMessage($,uncertainty);
  assert.equal($(confirm).hidden,true);
  assert.equal($(confirm).disabled,true);
 }
 function unchanged(){
  assert.equal($('orgPending').children.length,1);
  assert.strictEqual($('orgPending').children[0],box);
  assert.strictEqual(box.children[0],button);
  assert.match(box.textContent,/Прежняя операция/u);
  retained();
 }
 return {...h,retained,unchanged};
}

test('Неопределённый результат обновляет только журнал, даже если строка исчезла из ответа',async()=>{
 const h=await journal();
 h.methods.occPending=()=>[lateOccurrence];
 await h.answer(uncertain);
 await h.$(confirm).onclick();
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 const boxes=h.$('orgPending').children;
 assert.equal(boxes.length,2);
 assert.equal(boxes[0].children[0].dataset.item,master);
 assert.match(boxes[1].textContent,/Экземпляр А/u);
 h.retained();
});

for(const failure of ['orgList','occPending'])test(`Ошибка ${failure} после неопределённого результата не разрушает карточку и журнал`,async()=>{
 const h=await journal(),{$}=h;
 h.methods[failure]=()=>{throw new Error('RAW_JOURNAL_ERROR');};
 const expected=[...throughConfirm,...(failure==='orgList'?[reads[0]]:reads)];
 await assert.doesNotReject(h.answer(uncertain));
 assert.deepEqual(h.calls,expected);
 await $(confirm).onclick();
 assert.deepEqual(h.calls,expected);
 assert.doesNotMatch([...cardState($),$('status').textContent,$('orgWarning').textContent,
  ...$('orgPending').children.map(box=>box.textContent)].join(' '),/RAW_JOURNAL_ERROR/u);
 h.unchanged();
 assert.equal($('orgPending').children[0].children[0].disabled,false);
});

async function delayedJournal(){
 const h=await journal();
 let started,finish;
 const waiting=new Promise(resolve=>{started=resolve;});
 const response=new Promise(resolve=>{finish=resolve;});
 h.methods.occPending=k=>{if(k===otherOwner)return [];started();return response;};
 const done=h.answer(uncertain);
 assert.equal(await Promise.race([waiting.then(()=>true),done.then(()=>false)]),true,'Не начато чтение occPending');
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 return {...h,async release(){finish([lateOccurrence]);await done;}};
}

test('Поздний журнал А не меняет список, журнал и сообщения ящика Б',async()=>{
 const h=await delayedJournal(),{$,select}=h;
 $('owner').value=otherOwner;h.ui.reset();await h.ui.list();
 const [option]=select.selectedOptions,[box]=$('orgPending').children,[button]=box.children;
 assert.equal(option.value,'row-b');
 assert.equal(button.dataset.item,'pending-b');
 const state=()=>[...cardState($),$('status').textContent,$('orgWarning').textContent,
  $('orgMasterEdit').hidden,$('orgMasterSubject').value,$('orgMasterLocation').value,$('orgMasterAudience').value,
  $(confirm).hidden,option.textContent,box.textContent,button.disabled,h.clears()];
 const before=state();
 await h.release();
 assert.deepEqual(h.calls,[...throughConfirm,...reads,['orgList',otherOwner],['occPending',otherOwner]]);
 assert.equal($('owner').value,otherOwner);
 assert.equal(select.children.length,1);
 assert.strictEqual(select.selectedOptions[0],option);
 assert.equal($('orgPending').children.length,1);
 assert.strictEqual($('orgPending').children[0],box);
 assert.strictEqual(box.children[0],button);
 assert.deepEqual(state(),before);
});

test('Изменение текста writeWarning без перечитывания списка запрещает публикацию журнала',async()=>{
 const h=await delayedJournal();
 const before=[...h.$('orgPending').children];
 h.$('writeWarning').textContent=warning;
 await h.release();
 assert.deepEqual(h.calls,[...throughConfirm,...reads]);
 assert.equal(h.$('writeWarning').textContent,warning);
 h.unchanged();
 assert.equal(before.length,1);
 assert.strictEqual(before[0],h.$('orgPending').children[0]);
});
