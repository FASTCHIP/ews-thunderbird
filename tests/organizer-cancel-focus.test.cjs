'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const organizer=readFileSync('xpi/organizer-ui.js','utf8');
const meetings=readFileSync('xpi/meetings.js','utf8');
const owner='one@example.invalid',otherOwner='two@example.invalid',guest='guest@example.invalid',room='room@example.invalid';
const id='single',stamp='version',token='cancel-token';
const old={subject:'Планёрка',start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z',location:'Зал'};
const when=`${new Date(old.start).toLocaleString()} — ${new Date(old.end).toLocaleString()}`;
const summary=['Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.',
 'Отмена встречи для всех участников',`Ящик организатора: ${owner}`,`Тема: ${old.subject}`,when,
 'Причина: не указана',`Получатели: ${guest}, ${room}`,`Ресурсы: ${room}`].join('\n');
const list=key=>[['orgList',key],['occPending',key]];
const opened=[['inspect'],...list(owner),['orgInspect',owner,id]];
const previewed=[...opened,['orgPreview',owner,id,stamp,'cancel',{reason:''},{}]];
const enterFocus='После сводки фокус должен быть на #review';
const backFocus='После «Назад» фокус должен вернуться на #orgCancel';

function dom(){
 const nodes=new Map(),events=[];
 const get=id=>nodes.get(id)??null;
 const document={getElementById:get,createElement:tag=>element(tag),querySelectorAll(selector){
  return [...nodes.values()].filter(node=>selector==='button'?node.tagName==='BUTTON':
   ['INPUT','SELECT','TEXTAREA'].includes(node.tagName)&&get('controls').contains(node));
 }};
 function element(tag,attrs=new Map()){
  let hidden=attrs.has('hidden'),disabled=attrs.has('disabled');
  const blur=()=>{const a=document.activeElement;if(a&&(!a.visible||a.disabled))document.activeElement=document.body;};
  return {tagName:tag.toUpperCase(),id:attrs.get('id'),dataset:{},children:[],parentElement:null,
   value:attrs.get('value')??'',open:attrs.has('open'),checked:attrs.has('checked'),textContent:'',
   getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,value),
   removeAttribute:name=>attrs.delete(name),addEventListener(){},
   get hidden(){return hidden;},set hidden(value){hidden=value;blur();},
   get disabled(){return disabled;},set disabled(value){disabled=value;blur();},
   get isConnected(){return this===document.body||!!this.parentElement?.isConnected;},
   get visible(){return this.isConnected&&!this.hidden&&(this===document.body||
    (this.parentElement.visible&&(this.parentElement.tagName!=='DETAILS'||this.parentElement.open||tag==='summary')));},
   contains(node){return node===this||this.children.some(child=>child.contains(node));},
   remove(){if(this.parentElement)this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;},
   append(...children){for(const node of children){node.remove();node.parentElement=this;this.children.push(node);}},
   before(node){const parent=this.parentElement;node.remove();node.parentElement=parent;parent.children.splice(parent.children.indexOf(this),0,node);},
   after(node){const parent=this.parentElement;node.remove();node.parentElement=parent;parent.children.splice(parent.children.indexOf(this)+1,0,node);},
   replaceChildren(...children){for(const node of [...this.children])node.remove();this.append(...children);blur();},
   get tBodies(){return this.children.filter(node=>node.tagName==='TBODY');},
   get selectedOptions(){return this.children.filter(node=>node.tagName==='OPTION'&&node.value===this.value).slice(0,1);},
   focus(){
    // Журналируем даже неудачную попытку: браузер игнорирует focus() скрытого элемента.
    events.push(['focus',this.id,this.visible,this.disabled,get('reviewText')?.textContent]);
    if(this.visible&&!this.disabled&&(tag==='button'||attrs.get('tabindex')==='-1'))document.activeElement=this;
   },
  };
 }
 const stack=[],voids=new Set(['link','meta','input','br','hr','img']);
 for(const [,close,tag,raw,text] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>|([^<]+)/g)){
  if(!tag){if(stack.at(-1)?.tagName==='BUTTON')stack.at(-1).textContent+=text;continue;}
  if(close){assert.equal(stack.pop()?.tagName,tag.toUpperCase());continue;}
  const attrs=new Map([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  const node=element(tag,attrs);
  stack.at(-1)?.append(node);
  if(tag==='body')document.body=document.activeElement=node;
  if(node.id)nodes.set(node.id,node);
  if(!voids.has(tag))stack.push(node);
 }
 return {get,document,events,remove(id){get(id).remove();nodes.delete(id);},
  click(id){const node=get(id);assert.ok(node.visible&&!node.disabled,id);node.focus();return node.onclick();}};
}

async function fixture({ui=organizer,canCancel=true,writeWarning}={}){
 const h=dom(),calls=[];
 let complete;
 const response=new Promise(resolve=>{complete=resolve;});
 const endpoints={
  inspect:()=>({calendars:[owner,otherOwner].map(key=>({key,mail:key})),writeWarning}),
  orgList:()=>({items:[{id,start:old.start,title:old.subject,type:'Single'}],pending:[]}),
  occPending:()=>[],
  orgInspect:key=>({...old,owner:key,id,stamp,att:[],complete:true,canChange:true,canCancel}),
  orgPreview:(key,id,stamp,kind)=>kind==='cancel'?response:{kind,old,owner,...old,recipients:[guest],resources:[]},
  // Синтетическая граница meetConfirm → orgSubmit; транспорта EWS нет.
  meetConfirm:confirmed=>api.orgSubmit(confirmed),
  orgSubmit:()=>({accepted:true,verified:true,slotStatus:'verified'}),
 };
 const api=new Proxy(endpoints,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({document:h.document,browser:{ewsReader:api},location:{hash:''},
  traceTell:text=>{h.events.push(['tell',text]);h.afterTell?.(text);},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false,draft:()=>null},
  PlannerUI:{bind(){},setEdit(){},clearResults(){},wallState:()=>null,guard:()=>null}});
 vm.runInContext(ui,ctx,{filename:'xpi/organizer-ui.js'});
 vm.runInContext(meetings,ctx,{filename:'xpi/meetings.js'});
 vm.runInContext('const pageTell=tell; tell=text=>{pageTell(text);traceTell(text);};',ctx);
 await new Promise(resolve=>setImmediate(resolve));
 h.get('owner').value=owner;
 await h.click('tabOrg');
 h.get('orgEvent').value=id;
 await h.click('orgLoad');
 h.get('orgCancelBox').open=true;
 assert.deepEqual(calls,opened);
 return Object.assign(h,{calls,complete:()=>complete({kind:'cancel',old,owner,token,reason:'',recipients:[guest,room],resources:[room]})});
}

const tells=events=>events.filter(([type])=>type==='tell').map(([,text])=>text);
const focusIds=events=>events.filter(([type])=>type==='focus').map(([,id])=>id);
async function show(h){
 h.events.length=0;
 const task=h.click('orgCancel');
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('orgCancel').disabled,true);
 await h.get('send').onclick();
 assert.deepEqual(h.calls,previewed);
 h.complete();await task;
 assert.deepEqual(h.calls,previewed);
 assert.equal(h.get('review').hidden,false);
 assert.equal(h.get('reviewText').textContent,summary);
 assert.deepEqual(tells(h.events),['',summary]); // Сброс work() и ровно одно объявление сводки.
}
function assertEntered(h){
 assert.equal(h.document.activeElement.id,'review',enterFocus);
 assert.equal(h.get('review').getAttribute('tabindex'),'-1');
 assert.deepEqual(h.events.slice(1),[['tell',''],['tell',summary],['focus','review',true,false,summary]]);
}
async function back(h){
 h.events.length=0;
 await h.click('cancel');
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('controls').hidden,false);
 assert.equal(h.get('owner').disabled,false);
 assert.equal(h.get('status').textContent,'Ничего не отправлено.');
 await h.get('send').onclick();
 assert.deepEqual(h.calls,previewed);
}
function assertReturned(h){
 assert.equal(h.document.activeElement.id,'orgCancel',backFocus);
 assert.deepEqual(h.events.slice(1),[['tell','Ничего не отправлено.'],['focus','orgCancel',true,false,summary]]);
}

test('После сводки фокус на области подтверждения; «Назад» возвращает его после общего обработчика',async()=>{
 const h=await fixture();
 assert.equal(h.get('orgAbout').textContent,`Планёрка\nОрганизатор: ${owner}\n${when}\nМесто: Зал`);
 await show(h);assertEntered(h);
 assert.deepEqual(h.get('send').parentElement.children.map(node=>[node.id,node.textContent]),[
  ['send','Отменить встречу и уведомить всех'],['cancel','Назад, не отправлять'],
 ]);
 await back(h);assertReturned(h);
});

test('Только явное подтверждение вызывает orgSubmit и не повторяет его',async()=>{
 const h=await fixture();await show(h);
 await h.click('send');await h.get('send').onclick();
 assert.deepEqual(h.calls,[...previewed,['meetConfirm',token],['orgSubmit',token],...list(owner)]);
});

test('У обновления встречи нет перевода фокуса и возврата на #orgCancel',async()=>{
 const h=await fixture();h.events.length=0;
 await h.click('orgChange');
 assert.equal(h.get('review').hidden,false);
 await h.click('cancel');
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(focusIds(h.events),['orgChange','cancel']);
 const {subject,location,start,end}=old;
 assert.deepEqual(h.calls,[...opened,['orgPreview',owner,id,stamp,'change',{subject,location,start,end},{}]]);
});

for(const [name,navigate,extra] of [
 ['вкладки',h=>h.get('tabNew').onclick(),[]],
 ['ящика',h=>{h.get('owner').value=otherOwner;return h.get('owner').onchange();},[['inspect'],['inspect'],...list(otherOwner)]],
])test(`После смены ${name} скрытая кнопка не получает фокус и токен отозван`,async()=>{
 const h=await fixture();await show(h);
 h.events.length=0;
 await navigate(h); // Моделируем уже поставленное в очередь событие навигации.
 assert.equal(h.get('orgCancel').visible,false);
 assert.equal(h.get('review').hidden,true);
 await h.get('cancel').onclick();await h.get('send').onclick();
 assert.deepEqual(focusIds(h.events),[]);
 assert.deepEqual(h.calls,[...previewed,...extra]);
});

test('Даже из открытого подтверждения нет попытки фокусировать скрытого инициатора',async()=>{
 const h=await fixture();await show(h);
 h.get('orgCancelBox').open=false;
 await back(h);
 assert.deepEqual(focusIds(h.events),['cancel']);
});

test('Отсутствие цели переноса или возврата не ломает публикацию и закрытие',async()=>{
 const h=await fixture();h.events.length=0;
 h.afterTell=text=>{if(text===summary)h.remove('review');};
 const task=h.click('orgCancel');h.complete();await task;
 assert.deepEqual(tells(h.events),['',summary]);
 assert.equal(h.get('status').textContent,summary);
 assert.deepEqual(h.calls,previewed);
 const second=await fixture();await show(second);
 second.remove('orgCancel');await back(second);
 assert.deepEqual(focusIds(second.events),['cancel']);
});

test('Режим чтения и отсутствие права отмены по-прежнему блокируют предпросмотр',async()=>{
 for(const options of [{writeWarning:'Запись отключена.'},{canCancel:false}]){
  const h=await fixture(options);
  assert.equal(h.get('orgCancel').visible,false);
  if(options.writeWarning)assert.equal(h.get('orgCancel').disabled,true);
  await h.get('orgCancel').onclick();
  assert.equal(h.get('review').hidden,true);
  assert.deepEqual(h.calls,opened);
 }
});

test('Негативный контроль: прежнее поведение краснит обе проверки фокуса',async()=>{
 function remove(source,anchor,replacement=''){
  assert.equal(source.split(anchor).length,2);
  return source.replace(anchor,replacement);
 }
 const ui=remove(remove(organizer,
  "    if(gen===openGeneration&&owner===$('owner')?.value&&cancelReviewOpen())\n     focusVisible($('review'),panel=>panel.setAttribute?.('tabindex','-1'));\n"),
 "   if(restore)focusVisible($('orgCancel'));\n");
 const h=await fixture({ui});await show(h);
 assert.throws(()=>assertEntered(h),e=>e.code==='ERR_ASSERTION'&&e.message.startsWith(enterFocus)&&e.actual===undefined);
 await back(h);
 assert.throws(()=>assertReturned(h),e=>e.code==='ERR_ASSERTION'&&e.message.startsWith(backFocus)&&e.actual===undefined);
});
