'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const source=readFileSync('xpi/organizer-ui.js','utf8');
const key='organizer',rowId='occurrence-1',masterId='master-1',stamp='a'.repeat(64);
const old={subject:'Старая тема',location:'Старое место'};
const values={subject:'Новая тема',location:'Новое место'};
const audience='SendToChangedAndSaveCopy';
const single={id:'single-1',owner:'organizer@example.invalid',...old,att:[],complete:true,canChange:true,canCancel:true};
const series={...single,id:masterId,kind:'seriesReadOnly',stamp,startTz:'UTC',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const box='orgMasterEdit',subject='orgMasterSubject',location='orgMasterLocation',select='orgMasterAudience',btn='orgMasterPreviewBtn',confirmBtn='orgMasterConfirmBtn',status='orgMasterMessage';

function page(){
 const ids=new Map(),stack=[];
 class Element{
  constructor(tag,attrs=new Map()){
   this.tag=tag;this.attrs=attrs;this.id=attrs.get('id');this.hidden=attrs.has('hidden');
   this.value=attrs.get('value')??'';this.dataset={};this.children=[];this.textContent='';
  }
  get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value).slice(0,1);}
  get tBodies(){return this.children.filter(n=>n.tag==='tbody');}
  getAttribute(name){return this.attrs.get(name)??null;}
  setAttribute(name,value){this.attrs.set(name,value);}
  removeAttribute(name){this.attrs.delete(name);}
  append(node){this.children.push(node);node.parentElement=this;}
  replaceChildren(){this.children=[];}
  before(node){
   const from=node.parentElement.children;from.splice(from.indexOf(node),1);
   const to=this.parentElement.children;to.splice(to.indexOf(this),0,node);node.parentElement=this.parentElement;
  }
  addEventListener(){}
  visible(){return !this.hidden&&(this.parentElement?.visible()??true);}
 }
 for(const token of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>|([^<]+)/g)){
  const [,end,tag,raw,text]=token;
  if(text!==undefined){if(stack.length)stack.at(-1).textContent+=text;continue;}
  if(end){assert.equal(stack.pop().tag,tag);continue;}
  const attrs=new Map(Array.from(raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g),([,name,value])=>[name,value??'']));
  const node=new Element(tag,attrs);
  stack.at(-1)?.append(node);
  if(node.id){assert.ok(!ids.has(node.id));ids.set(node.id,node);}
  if(!['input','meta','link'].includes(tag))stack.push(node);
 }
 assert.deepEqual(stack,[]);
 return {$:id=>ids.get(id),document:{createElement:tag=>new Element(tag)}};
}

function harness({card=series,warning='',preview}={}){
 const {$,document}=page(),calls=[];
 const methods={orgInspect:(_key,id)=>id===single.id?single:card,
  orgMasterPreview:(_key,_id,_stamp,{audience,subject,location})=>({kind:'masterChange',token:'unused-token',old,
   values:{subject:subject??old.subject,location:location??old.location},audience})};
 if(preview)methods.orgMasterPreview=preview;
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  // Снимок аргументов на границе vm, без прототипов из контекста страницы.
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({$,document,api,RosterUI:{clear(){},start(){}},PlannerUI:{setEdit(){}},
  work:async fn=>{try{await fn();}catch(e){$('status').textContent=e.message;}},dates:()=>'',formatLocal:()=>''});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 $('owner').value=key;$('writeWarning').textContent=warning;$('orgPanel').hidden=false;
 function choose(id,type){
  const option=document.createElement('option');option.value=id;option.dataset.type=type;
  const events=$('orgEvent');events.replaceChildren();events.append(option);events.value=id;events.onchange();
 }
 const fill=(mode='',s='',l='')=>{ $(select).value=mode;$(subject).value=s;$(location).value=l; };
 return {$,calls,choose,fill,open:()=>$('orgLoad').onclick(),preview:()=>$(btn).onclick(),reset:ctx.OrganizerUI.reset};
}

const inspectSeries=['orgInspect',key,rowId];
const previewCall=draft=>['orgMasterPreview',key,masterId,stamp,draft];

function assertNoReview($){
 assert.equal($('review').hidden,true);
 assert.equal($('controls').hidden,false);
 assert.equal($('reviewText').textContent,'');
 assert.equal($('status').textContent,'');
}

test('Разметка: отдельный скрытый блок, явная аудитория, предпросмотр и скрытое подтверждение',()=>{
 const {$}=page(),panel=$(box);
 assert.equal(panel.hidden,true);
 assert.equal(panel.parentElement.id,'orgPanel');
 assert.notEqual($('occBox').parentElement,panel);
 const children=node=>node.children.flatMap(n=>[n,...children(n)]);
 const descendants=children(panel);
 assert.deepEqual(descendants.filter(n=>['input','select','button'].includes(n.tag)).map(n=>n.id),[subject,location,'orgMasterClearLocationBtn',select,btn,confirmBtn]);
 for(const id of [subject,location,select]){
  assert.equal($(id).parentElement.tag,'label');
  assert.equal($(id).parentElement.getAttribute('for'),id);
  assert.equal($(id).getAttribute('aria-describedby'),'orgMasterHint');
 }
 for(const id of [subject,location])assert.equal($(id).getAttribute('maxlength'),'255');
 assert.deepEqual($(select).children.map(n=>n.value),['','SendToNone','SendToAllAndSaveCopy',audience]);
 assert.equal($(select).children[0].textContent,'Выберите явно');
 assert.equal($(select).children[0].getAttribute('selected'),'');
 assert.equal($(btn).getAttribute('type'),'button');
 // Подтверждение правки серии появляется только после успешного предпросмотра.
 assert.equal($(confirmBtn).getAttribute('type'),'button');
 assert.equal($(confirmBtn).hidden,true);
 assert.equal($(status).getAttribute('role'),'status');
 assert.equal($(status).getAttribute('aria-live'),'polite');
 assert.deepEqual(children($('orgMasterHint')),[]);
});

test('Карточки: одиночная встреча скрывает форму, серия открывает; reset очищает черновик',async()=>{
 const h=harness(),{$}=h;
 h.choose(single.id,'Single');await h.open();
 assert.equal($(box).visible(),false);
 h.choose(rowId,undefined);await h.open(); // Серия распознана по карточке, не по строке.
 assert.equal($(box).visible(),true);
 h.fill(audience,values.subject,values.location);await h.preview();
 assert.equal($(status).textContent,[`Тема: ${old.subject} → ${values.subject}`,`Место: ${old.location} → ${values.location}`,
  'Уведомления: только изменённых адресатов с сохранением копии.','Ничего не сохранено и не отправлено.'].join('\n'));
 assertNoReview($);
 h.reset();
 assert.equal($(box).visible(),false);
 for(const id of [subject,location,select])assert.equal($(id).value,'');
 assert.equal($(status).textContent,'');
 await h.preview();
 assert.deepEqual(h.calls,[['orgInspect',key,single.id],inspectSeries,previewCall({audience,...values})]);
});

test('Черновик: аудитория обязательна, хотя бы одно поле непустое; пустое поле не передаётся',async()=>{
 const h=harness({card:{...single,id:masterId,stamp}}),{$}=h;
 h.choose(rowId,'Exception');await h.open(); // Запасной признак серии — строка списка.
 assert.equal($(box).visible(),true);
 h.fill('',values.subject);await h.preview();
 assert.match($(status).textContent,/явно выберите/iu);
 assert.deepEqual(h.calls,[inspectSeries]);
 h.fill('SendToNone',' ','');await h.preview();
 assert.match($(status).textContent,/укажите новую тему или место/iu);
 assert.deepEqual(h.calls,[inspectSeries]);
 h.fill('SendToNone','нельзя\u0001');await h.preview();
 assert.match($(status).textContent,/управляющих символов/iu);
 assert.deepEqual(h.calls,[inspectSeries]);
 h.fill('SendToNone','',values.location);await h.preview();
 assert.match($(status).textContent,/никого не уведомлять/iu);
 assertNoReview($);
 assert.deepEqual(h.calls,[inspectSeries,previewCall({audience:'SendToNone',location:values.location})]);
});

test('Режим только чтения: причина видна, даже прямой вызов обработчика не обращается к API',async()=>{
 const warning='В Thunderbird 163 запись в Exchange отключена.';
 const h=harness({warning}),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();h.fill(audience,values.subject);
 assert.equal($(box).visible(),true);
 assert.equal($(btn).disabled,true);
 assert.equal($(btn).dataset.unavailable,'yes');
 assert.equal($(btn).getAttribute('aria-disabled'),'true');
 assert.equal($('orgWarning').visible(),true);
 assert.ok($('orgWarning').textContent.includes(warning));
 await h.preview();
 assertNoReview($);
 assert.deepEqual(h.calls,[inspectSeries]);
});

test('Ошибка предпросмотра отображается без открытия подтверждения и без дополнительных вызовов',async()=>{
 const message='Организатор или Exchange изменил встречу. Откройте её заново.';
 const h=harness({preview:()=>{throw Error(message);}}),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();h.fill('SendToAllAndSaveCopy',values.subject);await h.preview();
 assert.equal($(status).textContent,message);
 assertNoReview($);
 assert.deepEqual(h.calls,[inspectSeries,previewCall({audience:'SendToAllAndSaveCopy',subject:values.subject})]);
});

test('Карточка без stamp показывает причину и не запрашивает предпросмотр',async()=>{
 const {stamp:missing,...unstamped}=series;
 const h=harness({card:unstamped}),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();
 assert.equal($(box).visible(),true);
 assert.match($(status).textContent,/не содержит версии мастера/iu);
 h.fill(audience,values.subject);await h.preview();
 assert.match($(status).textContent,/не содержит версии мастера/iu);
 assertNoReview($);
 assert.deepEqual(h.calls,[inspectSeries]);
});
