'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const organizer=readFileSync('xpi/organizer-ui.js','utf8');
const meetings=readFileSync('xpi/meetings.js','utf8');
const owner='owner@example.invalid',id='single',stamp='version',token='cancel-token';
const guest='guest@example.invalid',room='room@example.invalid',reason='Изменились планы';
const old={subject:'Планёрка',start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z',location:'Зал'};
const notice='Некоторые операции недоступны для этой встречи или учётной записи.';
const notSent='Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const retained='Итог предпросмотра должен остаться в видимом вежливом статусе';
const previewCalls=[['inspect'],['orgList',owner],['occPending',owner],['orgInspect',owner,id],
 ['orgPreview',owner,id,stamp,'cancel',{reason},{}]];

function dom(){
 const nodes=new Map(),updates=[];
 const get=id=>nodes.get(id)??null;
 const document={getElementById:get,createElement:tag=>element(tag),querySelectorAll(selector){
  return [...nodes.values()].filter(node=>node.isConnected&&(selector==='button'?node.tag==='button':
   ['input','select','textarea'].includes(node.tag)&&get('controls').contains(node)));
 }};
 function element(tag,attrs=new Map()){
  let text='',hidden=attrs.has('hidden'),disabled=attrs.has('disabled');
  const blur=()=>{if(document.activeElement&&!document.activeElement.visible)document.activeElement=document.body;};
  return {tag,id:attrs.get('id'),dataset:{},children:[],parentElement:null,value:'',open:attrs.has('open'),
   getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,value),
   removeAttribute:name=>attrs.delete(name),
   get isConnected(){return this===document.body||!!this.parentElement?.isConnected;},
   get visible(){return this.isConnected&&!this.hidden&&(this===document.body||!this.parentElement||
    (this.parentElement.visible&&(this.parentElement.tag!=='details'||this.parentElement.open||this.tag==='summary')));},
   contains(node){return node===this||this.children.some(child=>child.contains(node));},
   remove(){if(this.parentElement)this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;},
   append(...children){for(const child of children){child.remove();child.parentElement=this;this.children.push(child);}},
   before(child){const parent=this.parentElement;child.remove();child.parentElement=parent;parent.children.splice(parent.children.indexOf(this),0,child);},
   after(child){const parent=this.parentElement;child.remove();child.parentElement=parent;parent.children.splice(parent.children.indexOf(this)+1,0,child);},
   replaceChildren(...children){for(const child of [...this.children])child.remove();this.append(...children);blur();},
   get tBodies(){return this.children.filter(child=>child.tag==='tbody');},
   get selectedOptions(){return this.children.filter(child=>child.tag==='option'&&child.value===this.value).slice(0,1);},
   addEventListener(){},
   get hidden(){return hidden;},set hidden(value){hidden=value;blur();},
   get disabled(){return disabled;},set disabled(value){disabled=value;if(value&&document.activeElement===this)document.activeElement=document.body;},
   focus(){if(this.visible&&!this.disabled)document.activeElement=this;},
   get textContent(){return text;},set textContent(value){
    text=value;
    const live=this.getAttribute('aria-live')??(this.getAttribute('role')==='status'?'polite':null);
    if(live)updates.push({id:this.id,live,visible:this.visible,text:value});
   },
  };
 }
 const stack=[],voids=new Set(['link','meta','input','br','hr','img']);
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)){
  if(close){assert.equal(stack.pop()?.tag,tag);continue;}
  const attrs=new Map([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  const node=element(tag,attrs);
  stack.at(-1)?.append(node);
  if(tag==='body')document.body=document.activeElement=node;
  if(node.id)nodes.set(node.id,node);
  if(!voids.has(tag))stack.push(node);
 }
 return {get,document,updates,click(id){const node=get(id);assert.ok(node.visible&&!node.disabled,id);node.focus();return node.onclick();}};
}

async function fixture({ui=organizer,page=meetings,writeWarning}={}){
 const h=dom(),calls=[];
 let completePreview;
 const result=new Promise(resolve=>{completePreview=()=>resolve({kind:'cancel',old,owner,token,reason,recipients:[guest,room],resources:[room]});});
 const transport={
  inspect:()=>({calendars:[{key:owner,mail:owner}],writeWarning}),
  orgList:()=>({items:[{id,start:old.start,title:old.subject,type:'Single'}],pending:[]}),
  occPending:()=>[],
  orgInspect:()=>({...old,owner,id,stamp,att:[],complete:true,canChange:false,canCancel:true}),
  orgPreview:()=>result,
  meetConfirm:()=>({accepted:true,verified:true,slotStatus:'verified'}),
 };
 const api=new Proxy(transport,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name]();
 };}});
 const ctx=vm.createContext({document:h.document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false},
  PlannerUI:{bind(){},setEdit(){},clearResults(){},wallState:()=>null}});
 vm.runInContext(ui,ctx,{filename:'xpi/organizer-ui.js'});
 vm.runInContext(page,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 await h.click('tabOrg');
 h.get('orgEvent').value=id;
 await h.get('orgEvent').onchange();
 await h.click('orgLoad');
 return {...h,calls,completePreview};
}

async function checkPreview(options){
 const h=await fixture(options),{get,document,updates,calls}=h;
 const warning=get('orgWarning'),status=get('status'),button=get('orgCancel');
 assert.equal(warning.getAttribute('role'),'status');
 assert.equal(warning.getAttribute('aria-live'),null);
 assert.equal(warning.parentElement,get('orgPanel')); // bind() переносит предупреждение из карточки.
 assert.equal(warning.textContent,notice);
 assert.equal(status.getAttribute('role'),'status');
 assert.equal(status.getAttribute('aria-live'),'polite');
 get('orgCancelBox').open=true;
 get('orgReason').value=reason;
 button.focus();
 assert.equal(document.activeElement,button);
 assert.equal(button.getAttribute('aria-disabled'),null);
 const before=updates.length,pending=h.click('orgCancel');
 assert.equal(button.disabled,true);
 assert.equal(button.getAttribute('aria-disabled'),null);
 assert.equal(get('review').hidden,true);
 assert.deepEqual(calls,previewCalls);
 h.completePreview();
 await pending;
 assert.equal(get('review').visible,true);
 assert.equal(get('send').textContent,'Отменить встречу и уведомить всех');
 const summary=get('reviewText').textContent;
 assert.match(summary,/^Отмена встречи для всех участников\n/);
 assert.ok(summary.includes(`\nПричина: ${reason}\nПолучатели: ${guest}, ${room}\nРесурсы: ${room}`));
 assert.equal(warning.textContent,notice);
 assert.equal(warning.visible,false);
 const expected=`${notSent}\n${summary}`;
 assert.equal(status.textContent,expected,retained);
 assert.deepEqual(updates.slice(before),[
  {id:'status',live:'polite',visible:true,text:''},
  {id:'status',live:'polite',visible:true,text:expected},
 ]);
 assert.equal(get('orgCancel'),button);
 assert.equal(button.isConnected,true);
 assert.equal(button.visible,false); // #controls скрыт на отдельном экране подтверждения.
 assert.equal(get('review').visible,true);
 assert.equal(document.activeElement,get('reviewHeading')); // Заголовок получает фокус, отправка — нет.
 assert.equal(get('reviewHeading').visible,true);
 assert.equal(get('reviewHeading').getAttribute('tabindex'),'-1');
 assert.equal(button.disabled,false);
 assert.equal(button.getAttribute('aria-disabled'),null);
 assert.deepEqual(calls,previewCalls);
 return h;
}

test('Предпросмотр отмены объявляет сводку; запись требует отдельного подтверждения',async()=>{
 const h=await checkPreview();
 await h.click('send');
 assert.deepEqual(h.calls,[...previewCalls,['meetConfirm',token],['orgList',owner],['occPending',owner]]);
 assert.equal(h.get('review').hidden,true);
 assert.match(h.get('status').textContent,/^Exchange принял отмену\./);
});

test('Назад не отправляет отмену и заменяет сводку сообщением о выходе',async()=>{
 const h=await checkPreview();
 await h.click('cancel');
 assert.deepEqual(h.calls,previewCalls);
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('status').textContent,'Ничего не отправлено.');
 assert.equal(h.get('orgCancel').visible,true);
});

test('Предупреждение о режиме чтения сохраняет disabled и aria-disabled после снятия общей блокировки',async()=>{
 const writeWarning='Запись в Exchange отключена.';
 const h=await fixture({writeWarning}),button=h.get('orgCancel');
 assert.equal(h.get('orgWarning').textContent,`${writeWarning} ${notice}`);
 assert.equal(button.isConnected,true);
 assert.equal(button.disabled,true);
 assert.equal(button.getAttribute('aria-disabled'),'true');
 assert.deepEqual(h.calls,previewCalls.slice(0,-1));
});

function replaceOnce(source,anchor,replacement){
 assert.equal(source.split(anchor).length,2);
 return source.replace(anchor,()=>replacement);
}
const missingSummary=e=>e.code==='ERR_ASSERTION'&&e.message.split('\n')[0]===retained&&e.actual==='';

test('Контроль: прежний вывод только в #reviewText краснит проверку статуса',async()=>{
 const ui=replaceOnce(organizer,"  if(c)say('Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.\\n'+text.textContent);",'');
 await assert.rejects(checkPreview({ui}),missingSummary);
});

test('Контроль: очистка общего статуса после предпросмотра затирает итог',async()=>{
 const clear="if(report!==tellOccurrence||!occurrenceStatus())tell('');";
 const page=replaceOnce(meetings,`lock(true);${clear}`,'lock(true);');
 const overwritten=replaceOnce(page,'finally{lock(false);}}\nfunction dates',`finally{${clear}lock(false);}}\nfunction dates`);
 await assert.rejects(checkPreview({page:overwritten}),missingSummary);
});
