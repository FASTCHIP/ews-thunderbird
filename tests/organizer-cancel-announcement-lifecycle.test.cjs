'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const organizer=readFileSync('xpi/organizer-ui.js','utf8');
const meetings=readFileSync('xpi/meetings.js','utf8');
const owner='one@example.invalid',otherOwner='two@example.invalid',guest='guest@example.invalid';
const id='first',otherId='second',stamp='version',token='cancel-token';
const old={subject:'Планёрка',start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z',location:''};
const notice='Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const refusal='Организатор или Exchange изменил встречу. Откройте её заново.';
const emptyWhileOpen='Очистка #status не должна опережать скрытие #review';
const list=key=>[['orgList',key],['occPending',key]];
const opened=[['inspect'],...list(owner),['orgInspect',owner,id]];
const previewed=[...opened,['orgPreview',owner,id,stamp,'cancel',{reason:''},{}]];

function dom(){
 const nodes=new Map(),announcements=[];
 const get=id=>nodes.get(id)??null;
 const document={getElementById:get,createElement:tag=>element(tag),querySelectorAll(selector){
  return [...nodes.values()].filter(node=>selector==='button'?node.tag==='button':
   ['input','select','textarea'].includes(node.tag)&&get('controls').contains(node));
 }};
 function element(tag,attrs=new Map()){
  let text='';
  return {tag,id:attrs.get('id'),dataset:{},children:[],parentElement:null,value:attrs.get('value')??'',
   open:attrs.has('open'),hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),checked:attrs.has('checked'),
   getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,value),
   removeAttribute:name=>attrs.delete(name),addEventListener(){},focus(){},
   get visible(){return !this.hidden&&(!this.parentElement||(this.parentElement.visible&&
    (this.parentElement.tag!=='details'||this.parentElement.open||this.tag==='summary')));},
   contains(node){return node===this||this.children.some(child=>child.contains(node));},
   remove(){if(this.parentElement)this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;},
   append(...children){for(const child of children){child.remove();child.parentElement=this;this.children.push(child);}},
   before(child){const parent=this.parentElement;child.remove();child.parentElement=parent;parent.children.splice(parent.children.indexOf(this),0,child);},
   after(child){const parent=this.parentElement;child.remove();child.parentElement=parent;parent.children.splice(parent.children.indexOf(this)+1,0,child);},
   replaceChildren(...children){for(const child of [...this.children])child.remove();this.append(...children);},
   get tBodies(){return this.children.filter(child=>child.tag==='tbody');},
   get selectedOptions(){return this.children.filter(child=>child.tag==='option'&&child.value===this.value).slice(0,1);},
   get textContent(){return text;},set textContent(value){
    text=value;
    if(this.id==='status')announcements.push({text:value,visible:this.visible,reviewOpen:!get('review').hidden});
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
 return {get,document,announcements,click(id){const node=get(id);assert.ok(node.visible&&!node.disabled,id);return node.onclick();}};
}
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

async function fixture({ui=organizer}={}){
 const h=dom(),calls=[],preview=deferred(),mailbox=deferred();
 const seen={calendars:[{key:owner,mail:owner},{key:otherOwner,mail:otherOwner}]};
 const endpoints={
  inspect:()=>calls.length===1?seen:mailbox.promise,
  orgList:()=>({items:[id,otherId].map(id=>({id,start:old.start,title:old.subject,type:'Single'})),pending:[]}),
  occPending:()=>[],
  orgInspect:(key,id)=>({...old,subject:id===otherId?'Другая встреча':old.subject,owner:key,id,stamp,att:[],complete:true,canChange:false,canCancel:true}),
  orgPreview:()=>preview.promise,
  // Граница страницы — meetConfirm; синтетический диспетчер моделирует переход к orgSubmit без EWS.
  meetConfirm:confirmed=>api.orgSubmit(confirmed),
  orgSubmit:()=>({accepted:true,verified:true,slotStatus:'verified'}),
 };
 const api=new Proxy(endpoints,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({document:h.document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false},
  PlannerUI:{bind(){},setEdit(){},clearResults(){},wallState:()=>null}});
 vm.runInContext(ui,ctx,{filename:'xpi/organizer-ui.js'});
 vm.runInContext(meetings,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 h.get('owner').value=owner;
 await h.click('tabOrg');
 h.get('orgEvent').value=id;
 await h.click('orgLoad');
 h.get('orgCancelBox').open=true;
 assert.equal(h.get('orgReason').value,'');
 assert.deepEqual(calls,opened);
 return {...h,ctx,calls,preview,mailbox,seen};
}
function resolvePreview(h){h.preview.resolve({kind:'cancel',old,owner,token,reason:'',recipients:[guest],resources:[]});}
const cancelAnnouncements=h=>h.announcements.filter(entry=>entry.text.startsWith(notice));
async function showPreview(h){const task=h.click('orgCancel');resolvePreview(h);await task;assert.deepEqual(h.calls,previewed);}
function assertClosed(h){
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('controls').hidden,false);
 assert.equal(h.get('reviewText').textContent,'');
 assert.equal(h.get('status').textContent,'');
}
async function switchTab(h){
 const start=h.announcements.length;
 // Вкладка в скрытом #controls: вызываем обработчик напрямую, как при уже поставленном в очередь событии.
 await h.get('tabNew').onclick();
 assert.ok(h.announcements.slice(start).every(entry=>entry.text!==''||!entry.reviewOpen),emptyWhileOpen);
 assertClosed(h);
 assert.equal(h.get('newForm').visible,true);
 await h.get('send').onclick(); // Токен старого подтверждения больше не действует.
 assert.deepEqual(h.calls,previewed);
}

test('Смена вкладки скрывает подтверждение до очистки статуса и отзывает токен',async()=>{
 const h=await fixture();await showPreview(h);await switchTab(h);
});

test('Смена ящика скрывает подтверждение до начала асинхронного чтения; сброс карточки делает то же',async()=>{
 const h=await fixture();await showPreview(h);
 const start=h.announcements.length;
 h.get('owner').value=otherOwner;
 const switching=h.get('owner').onchange(); // #owner заблокирован, пока открыт экран подтверждения.
 assertClosed(h);
 assert.deepEqual(h.calls,[...previewed,['inspect']]);
 h.mailbox.resolve(h.seen);await switching;
 assert.ok(h.announcements.slice(start).every(entry=>entry.text!==''||!entry.reviewOpen),emptyWhileOpen);
 await h.get('send').onclick();
 assert.deepEqual(h.calls,[...previewed,['inspect'],['inspect'],...list(otherOwner)]);

 const card=await fixture();await showPreview(card);
 card.get('orgEvent').value=otherId;
 await card.get('orgEvent').onchange();
 assertClosed(card);
 assert.equal(card.get('owner').disabled,false);
 await card.get('send').onclick();
 await card.click('orgLoad');
 assert.equal(card.get('orgAbout').textContent.split('\n')[0],'Другая встреча');
 assert.equal(cancelAnnouncements(card).length,1);
 assert.deepEqual(card.calls,[...previewed,['orgInspect',owner,otherId]]);
});

test('Два нажатия дают одну сводку с текстом подтверждения; отправка только явная и однократная',async()=>{
 const h=await fixture(),task=h.click('orgCancel');
 await h.get('orgCancel').onclick(); // Повторное событие, пока идёт чтение.
 assert.deepEqual(h.calls,previewed);
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(cancelAnnouncements(h),[]);
 resolvePreview(h);await task;
 const status=h.get('status'),summary=[notice,'Отмена встречи для всех участников',`Ящик организатора: ${owner}`,
  `Тема: ${old.subject}`,`${new Date(old.start).toLocaleString()} — ${new Date(old.end).toLocaleString()}`,
  'Причина: не указана',`Получатели: ${guest}`].join('\n');
 assert.equal(status.getAttribute('aria-live'),'polite');
 assert.equal(status.textContent,summary);
 assert.equal(h.get('reviewText').textContent,summary);
 await h.get('orgCancel').onclick(); // Устаревшее событие от уже скрытой кнопки.
 assert.equal(status.textContent,summary);
 assert.deepEqual(cancelAnnouncements(h),[{text:summary,visible:true,reviewOpen:true}]);
 assert.deepEqual(h.calls,previewed);
 await h.click('send');
 await h.get('send').onclick();
 const confirmed=[...previewed,['meetConfirm',token],['orgSubmit',token],...list(owner)];
 assert.deepEqual(h.calls,confirmed);
 assert.equal(h.get('review').hidden,true);
 assert.equal(status.textContent,'Exchange принял отмену. Встреча больше не активна в календаре организатора. Отмена адресована всем участникам.');
 h.get('orgEvent').value=otherId;
 await h.get('orgEvent').onchange();
 await h.click('orgLoad');
 assert.equal(h.get('orgAbout').textContent.split('\n')[0],'Другая встреча');
 assert.deepEqual(cancelAnnouncements(h),[{text:summary,visible:true,reviewOpen:true}]);
 assert.deepEqual(h.calls,[...confirmed,['orgInspect',owner,otherId]]);
});

test('Ошибка предпросмотра оставляет прежний текст ошибки и не объявляет отмену',async()=>{
 const h=await fixture(),task=h.click('orgCancel');
 h.preview.reject(new Error(refusal));await task;
 assert.equal(h.get('status').visible,true);
 assert.equal(h.get('status').textContent,refusal);
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(cancelAnnouncements(h),[]);
 await h.get('send').onclick();
 assert.deepEqual(h.calls,previewed);
});

test('Контроль: прежний порядок очистки краснит проверку видимого подтверждения',async()=>{
 const anchor="    if((typeof busy==='undefined'||!busy)&&(id!=='owner'||el.value))closeCancelReview();\n";
 assert.equal(organizer.split(anchor).length,2);
 const h=await fixture({ui:organizer.replace(anchor,'')});
 await showPreview(h);
 await assert.rejects(switchTab(h),{code:'ERR_ASSERTION',message:emptyWhileOpen});
});
