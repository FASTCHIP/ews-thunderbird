'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const source=readFileSync('xpi/organizer-ui.js','utf8');
const meetings=readFileSync('xpi/meetings.js','utf8');
const key='organizer',rowId='occurrence-1',masterId='master-1',stamp='a'.repeat(64);
const old={subject:'Старая тема',location:'Старое место'};
const values={subject:'Новая тема',location:'Новое место'};
const audience='SendToAllAndSaveCopy';
const previewOwner='preview@example.invalid',ownerLine=`Ящик организатора: ${previewOwner}`;
const single={id:'single-1',owner:'organizer@example.invalid',...old,att:[],complete:true,canChange:true,canCancel:true};
const series={...single,id:masterId,kind:'seriesReadOnly',stamp,startTz:'UTC',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const box='orgMasterEdit',subject='orgMasterSubject',location='orgMasterLocation',select='orgMasterAudience',btn='orgMasterPreviewBtn',confirmBtn='orgMasterConfirmBtn',status='orgMasterMessage';

const heading='orgMasterReviewHeading',back='orgMasterBackBtn',clear='orgMasterClearLocationBtn';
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
  listeners={};
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  fire(type){const result=this['on'+type]?.();for(const fn of this.listeners[type]??[])fn();return result;}
  visible(){return !this.hidden&&(this.parentElement?.visible()??true);}
  focus(){document.activeElement=this;}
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
 const document={createElement:tag=>new Element(tag)};
 return {$:id=>ids.get(id),document};
}

function harness({card=series,warning='',preview,methods:extra={}}={}){
 const {$,document}=page(),calls=[];
 const methods={orgInspect:(_key,id)=>id===single.id?single:card,
  orgMasterPreview:(_key,_id,_stamp,{audience,subject,location})=>({kind:'masterChange',token:'unused-token',owner:previewOwner,old,
   values:{subject:subject??old.subject,location:location??old.location},audience})};
 if(preview)methods.orgMasterPreview=preview;
 Object.assign(methods,extra);
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  // Снимок аргументов на границе vm, без прототипов из контекста страницы.
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({$,document,api,RosterUI:{clear(){},start(){}},PlannerUI:{setEdit(){},clearResults(){}},
  work:async fn=>{try{await fn();}catch(e){$('status').textContent=e.message;}},timedInvitationRange:()=>'',formatLocal:()=>'',
  bound:key+'|manage',epoch:1,busy:false,pending:null,pendingSwitch:null,personalBrowser:null,personalRecovery:null,
  tab:()=>$('orgPanel').hidden?'reply':'manage',ownerKey:()=>$('owner').value,tell:text=>{$('status').textContent=text;},attachmentSwitchWarning:()=>'',
  switchMark:0,hasCalendars:true,drafts:new Map(),fromMessage:false,loadList(){},
  meetingAttachments:{leave(){}},personalAttachments:{leave(){}},
  saveDraft(){},setListFreshness(){},resetReview(){},resetInfo(){},applyDraft(){},applyWriteMode(){}});
 vm.runInContext(meetings.slice(meetings.indexOf('function hideSwitch()'),meetings.indexOf('\n',meetings.indexOf('async function switchMode(')))+
  "\nselectorMail.set('other','other@example.invalid');\n"+
  meetings.slice(meetings.indexOf('function sameOrganizerEdit('),meetings.indexOf('function allDayDate(')),ctx);
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 $('owner').value=key;$('writeWarning').textContent=warning;$('orgPanel').hidden=false;
 function choose(id,type){
  const option=document.createElement('option');option.value=id;option.dataset.type=type;
  const events=$('orgEvent');events.replaceChildren();events.append(option);events.value=id;events.onchange();
 }
 const fill=(mode='',s='',l='')=>{ $(select).value=mode;$(subject).value=s;$(location).value=l; };
 return {$,calls,choose,fill,ctx,open:()=>$('orgLoad').onclick(),preview:()=>$(btn).onclick(),reset:ctx.OrganizerUI.reset};
}

const inspectSeries=['orgInspect',key,rowId];
const previewCall=draft=>['orgMasterPreview',key,masterId,stamp,draft];

test('Повторное открытие экземпляра не теряет черновик мастера с другим ID',async()=>{
 const h=harness(),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();h.fill(audience,values.subject,values.location);
 await h.open();
 assert.deepEqual(h.calls,[inspectSeries]);
 assert.match($('switchText').textContent,/отбросить.*серии/iu);
 $('switchStay').onclick();
 assert.equal($('orgEvent').value,rowId);
 assert.deepEqual([$(subject).value,$(location).value,$(select).value],[values.subject,values.location,audience]);
 await h.open();await $('switchConfirm').onclick();
 assert.deepEqual(h.calls,[inspectSeries,inspectSeries]);
 assert.equal($(subject).value,'');
});

test('Выбор строки отзывает предпросмотр очистки места, но сохраняет аудиторию до отказа',async()=>{
 const h=harness(),{$}=h,events=$('orgEvent');
 h.choose(rowId,'Occurrence');await h.open();h.fill(audience,'',values.location);
 await $('orgMasterClearLocationBtn').onclick();
 assert.equal($(confirmBtn).hidden,false);
 const other=h.ctx.document.createElement('option');other.value=single.id;events.append(other);
 events.value=single.id;events.onchange();
 assert.equal(events.value,rowId);assert.equal($(confirmBtn).hidden,true);
 $('switchStay').onclick();await $(confirmBtn).onclick();
 assert.deepEqual(h.calls,[inspectSeries,previewCall({audience,location:''})]);
 assert.equal($(select).value,audience);assert.equal($(location).value,'');
 events.value=single.id;events.onchange();await $('switchConfirm').onclick();
 assert.equal(events.value,single.id);assert.equal($(box).hidden,true);
});

test('Новый ввод и новый предпросмотр отзывают согласие на обновление и смену вкладки',async()=>{
 const h=harness(),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();h.fill('','',values.location);
 await $('orgRefresh').onclick();assert.match($('switchText').textContent,/обновить.*серии/iu);
 const refresh=$('switchConfirm').onclick;
 $(select).value=audience;$(select).fire('input');assert.equal($('switchNotice').hidden,true);
 await refresh();assert.deepEqual(h.calls,[inspectSeries]);
 await h.preview();$('tabReply').onclick();assert.match($('switchText').textContent,/вкладку.*серии/iu);
 assert.equal($(confirmBtn).hidden,true);
 const leave=$('switchConfirm').onclick;await h.preview();await leave();
 assert.equal($('switchNotice').hidden,true);assert.equal($(box).visible(),true);
 $('tabReply').onclick();await $('switchConfirm').onclick();assert.equal($(box).hidden,true,$('status').textContent);
 assert.equal($('replyPanel').hidden,false);
});

test('Проверка операции требует отказа от темы и перечитывает исходную строку',async()=>{
 const h=harness({methods:{orgList:()=>({items:[{id:rowId,type:'Occurrence'}],pending:[{id:masterId,kind:'masterChange'}]}),
  occPending:()=>[],orgRecover:()=>({verified:true})}}),{$}=h;
 await h.ctx.OrganizerUI.list();$('orgEvent').value=rowId;await h.open();h.fill('',values.subject);
 const check=$('orgPending').children[0].children[0];await check.onclick();
 assert.match($('switchText').textContent,/проверить.*серии/iu);$('switchStay').onclick();
 assert.equal($(subject).value,values.subject);assert.ok(!h.calls.some(([name])=>name==='orgRecover'));
 await check.onclick();await $('switchConfirm').onclick();
 assert.deepEqual(h.calls.filter(([name])=>name==='orgRecover'||name==='orgInspect'),[inspectSeries,['orgRecover',key,masterId],inspectSeries]);
 assert.equal($(subject).value,'');
});

test('Поздний предпросмотр не возвращается после отката строки или ящика',async()=>{
 for(const id of ['orgEvent','owner']){
  let resolve;
  const h=harness({preview:()=>new Promise(done=>{resolve=done;})}),{$}=h;
  h.choose(rowId,'Occurrence');await h.open();h.fill(audience,values.subject);
  const reply=h.preview();h.ctx.busy=true;$(id).value='other';$(id).fire('change');
  assert.equal($('orgEvent').value,rowId);assert.equal($('owner').value,key);
  assert.equal($(status).textContent,'');
  resolve({token:'late',owner:'late@example.invalid',old,values,audience});await reply;h.ctx.busy=false;
  assert.equal($(status).textContent,'');assert.equal($(confirmBtn).disabled,true);
  assert.equal($(confirmBtn).hidden,true);await $(confirmBtn).onclick();
  const call=previewCall({audience,subject:values.subject});
  assert.equal($(subject).value,values.subject);assert.deepEqual(h.calls,[inspectSeries,call]);
  const fresh=h.preview();assert.equal(h.calls.length,3);resolve({token:'fresh',owner:previewOwner,old,values,audience});await fresh;
  assert.deepEqual(h.calls,[inspectSeries,call,call]);
  assert.equal($(confirmBtn).hidden,false);
  assert.equal($(status).textContent.split('\n')[0],ownerLine);
 }
});

test('Проверка ящика: отказ, откат при ошибке и успешный переход с временно другим owner',async()=>{
 let valid=false;
 const h=harness({methods:{inspect:()=>({calendars:valid?[{key:'other',mail:'other@example.invalid'}]:[]}),
  orgList:()=>({items:[],pending:[]}),occPending:()=>[]}}),{$}=h;
 h.choose(rowId,'Occurrence');await h.open();h.fill(audience,values.subject);await h.preview();
 const change=()=>{$('owner').value='other';$('owner').fire('change');};
 assert.equal($(status).textContent.split('\n')[0],ownerLine);
 change();assert.match($('switchText').textContent,/ящик.*серии/iu);$('switchStay').onclick();
 assert.equal($(status).textContent,'');
 assert.equal($(confirmBtn).hidden,true);assert.equal($('owner').value,key);
 change();await $('switchConfirm').onclick();assert.match($('status').textContent,/подтвердить выбранный/iu);
 assert.equal($('owner').value,key);assert.equal($(subject).value,values.subject);
 await h.preview();assert.equal($(confirmBtn).hidden,false);
 valid=true;change();await $('switchConfirm').onclick();
 assert.equal($('owner').value,'other');assert.equal($(box).hidden,true,$('status').textContent);
});

test('Пустые, возвращённые, скрытые и недоступные поля не мешают открытию',async()=>{
 for(const options of [{},{warning:'Только чтение'},{card:{...series,canChange:false}},{card:{...series,stamp:''}},{hidden:true}]){
  const h=harness(options),{$}=h;h.choose(rowId,'Occurrence');await h.open();
  h.fill(audience,values.subject,values.location);$(subject).fire('input');
  if(options.hidden)$(box).hidden=true;
  if(!Object.keys(options).length){h.fill();$(subject).fire('input');}
  await h.open();assert.deepEqual(h.calls,[inspectSeries,inspectSeries]);assert.equal($('switchNotice').hidden,true);
 }
});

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
 assert.equal($(heading)?.tag,'h4');
 assert.equal($(heading).hidden,true);
 assert.equal($(heading).getAttribute('tabindex'),'-1');
 assert.equal($(heading).getAttribute('aria-describedby'),status);
 assert.equal($(heading).textContent,'Проверьте изменение всей серии');
 assert.deepEqual(descendants.filter(n=>[heading,status,back,confirmBtn].includes(n.id)).map(n=>n.id),[heading,status,back,confirmBtn]);
 assert.deepEqual(descendants.filter(n=>['input','select','button'].includes(n.tag)).map(n=>n.id),[subject,location,'orgMasterClearLocationBtn',select,btn,back,confirmBtn]);
 assert.equal($(back).tag,'button');
 assert.equal($(back).getAttribute('type'),'button');
 assert.equal($(back).hidden,true);
 assert.equal($(back).textContent,'Назад, не изменять серию');
 for(const id of [subject,location,select]){
  assert.equal($(id).parentElement.tag,'label');
  assert.equal($(id).parentElement.getAttribute('for'),id);
  assert.equal($(id).getAttribute('aria-describedby'),'orgMasterHint');
 }
 for(const id of [subject,location])assert.equal($(id).getAttribute('maxlength'),'255');
 assert.deepEqual($(select).children.map(n=>n.value),['','SendToNone','SendToAllAndSaveCopy']);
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

test('Назад отзывает предпросмотр серии без work и возвращает фокус на исходную кнопку',async()=>{
 for(const opener of [btn,clear]){
  const h=harness(),{$,ctx}=h;
  h.choose(rowId,'Occurrence');await h.open();h.fill(audience,values.subject,values.location);
  $(opener).focus();await $(opener).onclick();
  assert.ok($(back),'Нет кнопки Назад');
  assert.equal(ctx.document.activeElement,$(heading));
  for(const id of [heading,back,confirmBtn])assert.equal($(id).visible(),true);
  assert.notEqual($(status).textContent,'');
  const work=ctx.work;let runs=0;
  ctx.work=fn=>{runs++;return work(fn);};
  $(back).focus();await $(back).onclick();
  assert.equal(runs,0);
  assert.equal(ctx.document.activeElement,$(opener));
  for(const id of [heading,back,confirmBtn])assert.equal($(id).hidden,true);
  assert.equal($(status).textContent,'');
  assert.deepEqual([$(subject).value,$(location).value,$(select).value],[values.subject,opener===clear?'':values.location,audience]);
  await $(confirmBtn).onclick();
  assert.deepEqual(h.calls,[inspectSeries,previewCall(opener===clear?{audience,location:''}:{audience,...values})]);
 }
});

test('Карточки: одиночная встреча скрывает форму, серия открывает; reset очищает черновик',async()=>{
 const h=harness(),{$}=h;
 h.choose(single.id,'Single');await h.open();
 assert.equal($(box).visible(),false);
 h.choose(rowId,undefined);await h.open(); // Серия распознана по карточке, не по строке.
 assert.equal($(box).visible(),true);
 h.fill(audience,values.subject,values.location);await h.preview();
 assert.equal($(status).textContent,[ownerLine,`Тема: ${old.subject} → ${values.subject}`,`Место: ${old.location} → ${values.location}`,
  'Уведомления: всех участников с сохранением копии.','Ничего не сохранено и не отправлено.'].join('\n'));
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
