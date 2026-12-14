'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=Array.from(html.matchAll(/<script src="([^"]+)"><\/script>/g),([,file])=>[file,readFileSync('xpi/'+file,'utf8')]);
const owner='organizer@dept.invalid',id='exception-1',date='2030-07-01',token='test-token';
const old={start:'2030-07-02T06:30:00Z',end:'2030-07-02T07:30:00Z'};
const row={id,title:'Серия',type:'Exception',start:old.start,startTz:'America/Los_Angeles'};
const globalMessage='Список встреч обновлён.';

// Модель DOM по разметке страницы: скрытие и disabled сбрасывают фокус, как в браузере.
function page(){
 const nodes=new Map(),writes=[];
 const document={getElementById:id=>nodes.get(id)??null,createElement:tag=>new Element(tag)};
 class Element extends EventTarget{
  constructor(tag,attrs){
   super();this.tag=tag;this.attrs=attrs??new Map();this.id=this.attrs.get('id');
   this.children=[];this.parent=null;this.dataset={};this.value=this.attrs.get('value')??'';
   this._hidden=this.attrs.has('hidden');this._open=this.attrs.has('open');this._disabled=this.attrs.has('disabled');this._text='';
  }
  getAttribute(name){return this.attrs.get(name)??null;}
  get parentElement(){return this.parent;}
  get selectedOptions(){return this.children.filter(node=>node.tag==='option'&&this.value===node.value).slice(0,1);}
  get tBodies(){return this.children.filter(node=>node.tag==='tbody');}
  get hidden(){return this._hidden;}
  set hidden(value){this._hidden=value;this.blurIfUnavailable();}
  get open(){return this._open;}
  set open(value){this._open=value;this.blurIfUnavailable();}
  get disabled(){return this._disabled;}
  set disabled(value){this._disabled=value;this.blurIfUnavailable();}
  get textContent(){return this._text;}
  set textContent(value){
   this._text=value;
   if(this.id==='status'||this.id==='occMessage')writes.push([this.id,value,this.visible()]);
  }
  visible(){
   for(let node=this;node;node=node.parent){
    if(node.hidden)return false;
    if(node.parent?.tag==='details'&&!node.parent.open&&node.tag!=='summary')return false;
   }
   return document.body?.contains(this)??false;
  }
  blurIfUnavailable(){
   const active=document.activeElement;
   if(active&&(active.disabled||!active.visible()))document.activeElement=document.body;
  }
  contains(node){for(;node;node=node.parent)if(node===this)return true;return false;}
  append(...nodes){
   for(const node of nodes){
    if(node.parent)node.parent.children.splice(node.parent.children.indexOf(node),1);
    node.parent=this;this.children.push(node);
   }
  }
  replaceChildren(...nodes){
   for(const child of this.children)child.parent=null;
   this.children=[];this.append(...nodes);this.blurIfUnavailable();
  }
  focus(){document.recordFocus(this);if(this.visible()&&!this.disabled)document.activeElement=this;}
  fire(type){
   const event=new Event(type);this.dispatchEvent(event);
   return this['on'+type]?.(event);
  }
 }
 const root=new Element('#document'),stack=[root];
 const voidTags=new Set(['input','meta','link','br','hr','img']);
 for(const [,end,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/g)){
  if(end){assert.equal(stack.pop().tag,tag);continue;}
  const attrs=new Map(Array.from(raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g),([,name,value])=>[name,value??'']));
  const node=new Element(tag,attrs);stack.at(-1).append(node);
  if(node.id)nodes.set(node.id,node);
  if(tag==='body')document.body=node;
  if(!voidTags.has(tag))stack.push(node);
 }
 assert.deepEqual(stack,[root]);
 document.activeElement=document.body;
 document.querySelectorAll=selector=>{
  const parts=selector.split(',').map(part=>part.split(' '));
  const results=[];
  function visit(node){
   if(parts.some(part=>node.tag===part.at(-1)&&(part.length===1||nodes.get(part[0].slice(1)).contains(node))))results.push(node);
   for(const child of node.children)visit(child);
  }
  visit(root);return results;
 };
 return {document,$:document.getElementById,writes};
}

async function harness({previewError,confirmError,domains,waitPreview}={}){
 const {document,$,writes}=page(),calls=[],focuses=[];
 document.recordFocus=node=>focuses.push({id:node.id,visible:node.visible(),
  ready:['review','reviewText','send','cancel'].every(id=>$(id).visible()&&!$(id).disabled)&&$('controls').hidden,
  text:$('reviewText').textContent,caption:$('send').textContent});
 const methods={inspect:()=>({cfg:{domains},calendars:[{key:owner,mail:owner}]}),orgList:()=>({items:[row],pending:[]}),
  occPending:()=>[],refresh:()=>{},occPreview:preview('occurrence'),occCancelPreview:preview('occCancel'),
  meetConfirm:()=>{throw Error(confirmError??'Неожиданное подтверждение');}};
 function preview(kind){return async(_owner,_id,input)=>{
  if(waitPreview)await waitPreview();
  if(previewError)throw Error(previewError);
  const notify=input.audience==='SendToAllAndSaveCopy';
  return {kind,owner,subject:row.title,old,date:input.date,audience:input.audience,index:1,notify,token,...input.change,
   ...(notify&&{recipients:['guest@outside.invalid','peer@staff.invalid','room@venue.invalid'],resources:['room@venue.invalid'],
    masterRoster:{label:'Состав мастера серии (справочно, не список рассылки)',addresses:['other@outside.invalid']}})};
 };}
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...args]);assert.ok(Object.hasOwn(target,name),String(name));return target[name](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const [file,source] of scripts)vm.runInContext(source,ctx,{filename:file});
 await new Promise(resolve=>setImmediate(resolve));
 async function click(id){
  const button=$(id);assert.ok(button.visible()&&!button.disabled,id);button.focus();await button.fire('click');
 }
 await click('tabOrg');calls.length=0;
 function choose(){const select=$('orgEvent');select.focus();select.value=id;select.fire('change');}
 function draft(){
  choose();$('occAudience').value='SendToNone';$('occStart').value='2030-07-02T13:00';$('occEnd').value='2030-07-02T14:00';
  $('status').textContent=globalMessage;writes.length=0;
 }
 return {$,document,writes,calls,click,choose,draft,focuses,ctx,unlock:()=>ctx.lock(false)};
}

async function waitingPreview(button){
 let release;
 const h=await harness({waitPreview:()=>new Promise(resolve=>{release=resolve;})});
 h.draft();const result=h.click(button);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.calls.at(-1)[0],button);
 h.focuses.length=0;
 return {...h,finish:()=>{release();return result;}};
}

function assertLocalRefusal({$,writes},message){
 const status=$('occMessage');
 assert.equal(status.getAttribute('role'),'status');
 assert.ok($('occBox').contains(status));
 assert.equal(status.textContent,message);
 assert.equal($('status').textContent,globalMessage);
 assert.deepEqual(writes.filter(([id,text])=>id==='status'||text),[['occMessage',message,true]]);
 assert.equal($('review').hidden,true);
}

test('выбор строки серии фокусирует исходную дату и не вызывает API',async()=>{
 const {$,document,calls,choose}=await harness();
 choose();
 assert.equal($('occDate').value,date);
 assert.equal(document.activeElement.id,'occDate');
 assert.deepEqual(calls,[]);
});

for(const [button,caption] of [['occPreview','Изменить этот экземпляр'],['occCancelPreview','Отменить этот экземпляр']]){
 test(`${caption}: фокус на заголовке, «Назад» возвращает к предпросмотру`,async()=>{
  const {$,document,calls,click,draft,focuses,unlock}=await harness();draft();
  assert.ok($(button).visible()&&!$(button).disabled,button);
  $(button).focus();focuses.length=0;
  await $(button).fire('click');
  assert.equal($('send').textContent,caption);
  assert.equal(document.activeElement.id,'reviewHeading');
  const text=$('reviewText').textContent;
  assert.ok(text.includes(`Экземпляр: ${date} (номер 1 в серии)`));
  assert.ok(text.endsWith('Запрос касается только выбранного экземпляра. Серия целиком не переписывается.'));
  const expected=[{id:'reviewHeading',visible:true,ready:true,text,caption}];
  assert.deepEqual(focuses,expected);
  unlock();unlock();assert.deepEqual(focuses,expected);
  await click('cancel');
  assert.equal(document.activeElement.id,button);
  assert.deepEqual(calls.map(([name])=>name),['refresh','orgList',button]);
 });
 test(`${caption}: скрытие полей не даёт права перехватить фокус`,async()=>{
  const {$,document,calls,click,focuses,unlock,finish}=await waitingPreview(button);
  const summary=$('occBox').children.find(node=>node.tag==='summary');
  assert.ok($('controls').contains(summary));
  summary.focus();assert.equal(document.activeElement,summary);focuses.length=0;
  await finish();
  assert.ok($('review').visible()&&!summary.visible());
  assert.ok(document.activeElement===document.body);
  assert.equal($('send').textContent,caption);
  unlock();assert.deepEqual(focuses,[]);
  await click('cancel');
  assert.equal(document.activeElement.id,button);
  assert.deepEqual(calls.map(([name])=>name),['refresh','orgList',button]);
 });
 test(`${caption}: при открытом вопросе о смене ящика сначала требуется решение`,async()=>{
  const {ctx,$,calls,click,draft,focuses}=await harness();draft();
  $('owner').value='other@dept.invalid';await $('owner').fire('change');
  assert.equal($('owner').value,owner);
  assert.equal($('switchNotice').hidden,false);
  focuses.length=0;await click(button);
  assert.deepEqual(calls,[]);assert.deepEqual(focuses.map(f=>f.id),[button]);
  assert.equal($('switchNotice').hidden,false);assert.equal(vm.runInContext('pending',ctx),null);
  await click('switchStay');await click(button);
  assert.equal(focuses.at(-1).id,'reviewHeading');
  await click('cancel');assert.deepEqual(calls.map(([name])=>name),['refresh','orgList',button]);
 });
 for(const [reason,invalidate] of [
  ['сброс',ctx=>ctx.resetReview()],
  ['смена ящика',ctx=>ctx.warnSwitch({owner:'other@dept.invalid',mode:'manage'},'Сменить ящик?')],
  ['изменение полей',ctx=>ctx.document.getElementById('occDate').fire('input')],
  ['другой предпросмотр',ctx=>ctx.review({kind:'occCancel',owner,subject:'Другая серия',old,date,index:2,token:'other'})]
 ])test(`${caption}: ${reason} исключает поздний результат и перенос фокуса`,async()=>{
  const {ctx,$,calls,focuses,finish}=await waitingPreview(button);
  invalidate(ctx);
  const previous=vm.runInContext('pending',ctx),text=$('reviewText').textContent;
  await finish();
  assert.equal(vm.runInContext('pending',ctx),previous);
  assert.equal($('review').hidden,!previous);
  assert.equal($('reviewText').textContent,text);
  assert.deepEqual(focuses,[]);
  assert.deepEqual(calls.map(([name])=>name),['refresh','orgList',button]);
 });
 const domains=['Dept.Invalid','StAfF.Invalid'];
 for(const [audience,configured,expected] of [
  ['SendToAllAndSaveCopy',domains,'Внешние адреса (вне доменов организации): guest@outside.invalid, room@venue.invalid'],
  ['SendToAllAndSaveCopy',undefined,'Внешние адреса: статус неизвестен (список доменов организации не задан).'],
  ['SendToNone',domains,'Внешние адреса: получателей нет.']
 ])test(`${caption}: ${expected}`,async()=>{
  const {$,document,calls,click,draft}=await harness({domains:configured});draft();
  $('occAudience').value=audience;
  await click(button);
  const lines=$('reviewText').textContent.split('\n').filter(line=>line.startsWith('Внешн'));
  await click('cancel');
  assert.equal(document.activeElement.id,button);
  assert.deepEqual(calls.map(([name])=>name),['refresh','orgList',button]);
  assert.equal(calls[2][3].audience,audience);
  assert.deepEqual(lines,[expected]);
 });
}

test('отказ предпросмотра объявляется рядом с полями, фокус возвращается в блок',async()=>{
 const previewError='Организатор или Exchange изменил встречу. Откройте её заново.';
 const h=await harness({previewError});h.draft();
 await h.click('occPreview');
 assertLocalRefusal(h,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+previewError);
 assert.equal(h.document.activeElement.id,'occPreview');
 assert.deepEqual(h.calls.map(([name])=>name),['refresh','orgList','occPreview']);
});

test('отказ проверки даты остаётся в блоке и не вызывает API',async()=>{
 const h=await harness();h.draft();h.$('occDate').value='';
 await h.click('occCancelPreview');
 assertLocalRefusal(h,'Укажите исходную дату экземпляра в часовом поясе серии.');
 assert.equal(h.document.activeElement.id,'occCancelPreview');
 assert.deepEqual(h.calls,[]);
});

test('отказ подтверждения виден после возврата к полям и не теряет фокус',async()=>{
 const confirmError='Организатор или Exchange изменил встречу. Откройте её заново.';
 const h=await harness({confirmError});h.draft();
 await h.click('occCancelPreview');
 await h.click('send');
 assertLocalRefusal(h,confirmError);
 assert.equal(h.document.activeElement.id,'occCancelPreview');
 assert.deepEqual(h.calls.map(([name])=>name),['refresh','orgList','occCancelPreview','meetConfirm','orgList','occPending']);
 assert.deepEqual(h.calls.find(([name])=>name==='meetConfirm'),['meetConfirm',token]);
});
