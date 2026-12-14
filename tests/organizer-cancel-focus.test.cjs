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
const localZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const when=`${bound(old.start)} — ${bound(old.end)} (часовой пояс компьютера: ${localZone()})`;
function bound(value){
 const date=new Date(value),parts=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'}).formatToParts(date);
 const offset=parts.find(part=>part.type==='timeZoneName').value;
 return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}
const cancelSummary=(meeting,range)=>['Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.',
 'Отмена встречи для всех участников',`Ящик организатора: ${owner}`,`Тема: ${meeting.subject}`,
 `Часовой пояс компьютера: ${localZone()}`,range,
 'Причина: не указана',`Получатели: ${guest}, ${room}`,`Ресурсы: ${room}`,
 'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n');
const summary=cancelSummary(old,`${bound(old.start)} — ${bound(old.end)}`);
const list=key=>[['orgList',key],['occPending',key]];
const opened=[['inspect'],...list(owner),['orgInspect',owner,id]];
const previewed=[...opened,['orgPreview',owner,id,stamp,'cancel',{reason:''},{}]];
const edited={...old,subject:'Планёрка: согласование бюджета'};
const changed=[...opened,['orgPreview',owner,id,stamp,'change',edited,{}]];
const changeSummary=['Обновление существующей встречи',`Ящик организатора: ${owner}`,
 `Тема: ${edited.subject}`,`Прежняя тема: ${old.subject}`,`Часовой пояс компьютера: ${localZone()}`,
 `${bound(old.start)} — ${bound(old.end)}`,`Получатели: ${guest}`,
 'Внешние адреса: статус неизвестен (список доменов организации не задан).',
 'Время выбрано вручную без проверки занятости.'].join('\n');
const enterFocus='После сводки фокус должен быть на #reviewHeading';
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
    events.push(['focus',this.id,this.visible,this.disabled,get('reviewText')?.textContent,get('cancel').disabled,get('send').disabled]);
    if(this.visible&&!this.disabled&&(tag==='button'||tag==='summary'||attrs.get('tabindex')==='-1'))document.activeElement=this;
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

async function fixture({ui=organizer,canCancel=true,writeWarning,meeting=old,submission}={}){
 const h=dom(),calls=[];
 let complete;
 const response=new Promise(resolve=>{complete=resolve;});
 const endpoints={
  inspect:()=>({calendars:[owner,otherOwner].map(key=>({key,mail:key})),writeWarning}),
  orgList:()=>({items:[{id,start:meeting.start,title:meeting.subject,type:'Single'}],pending:[]}),
  occPending:()=>[],
  orgInspect:key=>({...meeting,owner:key,id,stamp,att:[],complete:true,canChange:true,canCancel}),
  orgPreview:(key,id,stamp,kind,draft)=>kind==='cancel'?response:
   response.then(()=>({kind,old:meeting,owner,...draft,token:'change-token',recipients:[guest],resources:[]})),
  // Синтетическая граница meetConfirm → orgSubmit; транспорта EWS нет.
  meetConfirm:confirmed=>api.orgSubmit(confirmed),
  orgSubmit:()=>submission??({accepted:true,verified:true,slotStatus:'verified'}),
 };
 const api=new Proxy(endpoints,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({document:h.document,browser:{ewsReader:api},location:{hash:''},
  traceTell:text=>{h.events.push(['tell',text]);h.afterTell?.(text);},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false,draft:()=>null,manual:()=>true},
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
 h.page=code=>vm.runInContext(code,ctx);
 return Object.assign(h,{calls,complete:()=>complete({kind:'cancel',old:meeting,owner,token,reason:'',recipients:[guest,room],resources:[room]})});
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
 assert.equal(h.document.activeElement.id,'reviewHeading',enterFocus);
 assert.equal(h.get('reviewHeading').getAttribute('tabindex'),'-1');
 assert.deepEqual(h.events.slice(1),[['tell',''],['tell',summary],['focus','reviewHeading',true,false,summary,false,false]]);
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
 assert.deepEqual(h.events.slice(1),[['tell','Ничего не отправлено.'],['focus','orgCancel',true,false,summary,false,false]]);
}

test('После разблокировки фокус на заголовке подтверждения; «Назад» возвращает его после общего обработчика',async()=>{
 const h=await fixture();
 assert.equal(h.get('orgAbout').textContent,`Планёрка\nОрганизатор: ${owner}\n${when}\nМесто: Зал`);
 await show(h);assertEntered(h);
 await h.get('orgCancel').onclick();h.page('lock(false)');assertEntered(h);
 await h.get('orgChange').onclick();assertEntered(h);
 assert.deepEqual(h.get('send').parentElement.children.map(node=>[node.id,node.textContent]),[
  ['send','Отменить встречу и уведомить всех'],['cancel','Назад, не отправлять'],
 ]);
 await back(h);assertReturned(h);
});

for(const outside of [false,true])test(`Предпросмотр не перехватывает фокус: ${outside?'вне формы':'скрываемый summary'}`,async()=>{
 const h=await fixture();
 const target=outside?h.get('status'):h.get('orgCancelBox').children.find(node=>node.tagName==='SUMMARY');
 if(outside)target.setAttribute('tabindex','-1');
 const task=h.click('orgCancel');
 assert.deepEqual(h.calls,previewed);
 target.focus();assert.ok(h.document.activeElement===target);
 h.events.length=0;
 h.complete();await task;
 assert.equal(h.get('review').visible,true);
 assert.equal(h.get('reviewText').textContent,summary);
 assert.equal(target.visible,outside);
 assert.deepEqual(h.events,[['tell',summary]]);
 assert.ok(h.document.activeElement===(outside?target:h.document.body));
 await back(h);assertReturned(h);
});

test('После объявления фокус остаётся на новой цели до разблокировки и после неё',async()=>{
 const h=await fixture(),target=h.get('status');
 target.setAttribute('tabindex','-1');
 h.afterTell=text=>{if(text===summary)target.focus();};
 await show(h);
 assert.deepEqual(focusIds(h.events),['orgCancel','status']);
 assert.ok(h.document.activeElement===target);
 await back(h);assertReturned(h);
});

test('После замены опубликованного подтверждения заголовок не получает фокус',async()=>{
 const h=await fixture();
 h.afterTell=text=>{if(text===summary)h.page('pending={...pending}');};
 await show(h);
 assert.deepEqual(focusIds(h.events),['orgCancel']);
 await back(h);assertReturned(h);
});

test('Отмена в повторяющийся час Нью-Йорка различает границы; «Назад» не отправляет письмо',async()=>{
 const previous=process.env.TZ,originalZone=localZone();
 try{
  process.env.TZ='America/New_York';
  assert.equal(localZone(),'America/New_York');
  const meeting={...old,start:'2026-11-01T05:30:00Z',end:'2026-11-01T06:30:00Z'};
  const start=new Date(meeting.start).toLocaleString(),end=new Date(meeting.end).toLocaleString();
  assert.equal(start,end);
  const expected=cancelSummary(meeting,`${start} UTC-04:00 — ${end} UTC-05:00`);
  const about=`Планёрка\nОрганизатор: ${owner}\n${start} UTC-04:00 — ${end} UTC-05:00 (часовой пояс компьютера: America/New_York)\nМесто: Зал`;
  const h=await fixture({meeting});
  assert.equal(h.get('orgAbout').textContent,about);
  h.events.length=0;
  const task=h.click('orgCancel');h.complete();await task;
  assert.deepEqual(h.calls,previewed);
  assert.ok(h.get('review').visible&&h.get('status').visible);
  const status=h.get('status').textContent,review=h.get('reviewText').textContent,announced=tells(h.events);
  await back(h);
  assert.equal(h.get('orgAbout').textContent,about);
  assert.deepEqual([status,review],[expected,expected]);
  assert.deepEqual(announced,['',expected]);
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(localZone(),originalZone);
 }
});

test('Только явное подтверждение вызывает orgSubmit и не повторяет его',async()=>{
 const h=await fixture();await show(h);
 await h.click('send');await h.get('send').onclick();
 assert.deepEqual(h.calls,[...previewed,['meetConfirm',token],['orgSubmit',token],...list(owner)]);
});

function beginChange(h){
 h.get('orgSubject').value=edited.subject;
 h.events.length=0;
 const task=h.click('orgChange');
 assert.deepEqual(h.calls,changed);
 assert.equal(h.get('review').hidden,true);
 return task;
}
for(const method of ['reset','open'])test(`Прямой ${method} отзывает подтверждение правки и отбрасывает черновик`,async()=>{
 const h=await fixture(),task=beginChange(h);
 h.complete();await task;
 const send=h.get('send').onclick,reopen=method==='open';
 assert.equal(h.page('pending.token'),'change-token');
 assert.equal(h.get('reviewText').textContent,changeSummary);
 assert.equal(h.get('orgSubject').value,edited.subject);
 assert.equal(h.get('owner').disabled,true);
 const result=h.page(`OrganizerUI.${method}()`);
 assert.equal(h.page('pending'),null);
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('reviewText').textContent,'');
 assert.equal(h.get('controls').visible,true);
 assert.equal(h.get('owner').disabled,false);
 assert.equal(h.get('orgSubject').value,'');
 await result;
 assert.equal(h.get('orgSubject').visible,reopen);
 assert.equal(h.get('orgSubject').value,reopen?old.subject:'');
 assert.equal(h.get('orgLocation').value,reopen?old.location:'');
 assert.equal(h.page('OrganizerUI.unsavedEdit()'),null);
 await send();
 assert.deepEqual(h.calls,reopen?[...changed,['orgInspect',owner,id]]:changed);
});

for(const button of ['orgChange','orgCancel'])test(`${button}: не удалось показать сводку — токен недействителен`,async()=>{
 const h=await fixture(),send=h.get('send').onclick;
 const task=button==='orgChange'?beginChange(h):h.click(button);
 h.remove('review');
 h.complete();await task;
 assert.equal(h.get('status').textContent,'Не удалось показать подтверждение.');
 assert.ok(h.get('controls').visible);
 await send();
 assert.deepEqual(h.calls,button==='orgChange'?changed:previewed);
 assert.equal(h.page('pending'),null);
 assert.equal(h.get('owner').disabled,false);
});

test('Прямой reset сохраняет подтверждение предложения участника',async()=>{
 const h=await fixture();
 const proposal={...edited,kind:'change',proposal:{from:guest},token:'proposal-token',old,owner,recipients:[guest],resources:[]};
 h.page(`review(${JSON.stringify(proposal)})`);
 const text=h.get('reviewText').textContent;
 h.page('OrganizerUI.reset()');
 assert.equal(h.page('pending?.token'),proposal.token);
 assert.equal(h.get('review').visible,true);
 assert.equal(h.get('reviewText').textContent,text);
 assert.deepEqual(h.calls,opened);
});

test('После отправки правки reset и повторный клик не прерывают проверку и обновление списка',async()=>{
 let finish;
 const submission=new Promise(resolve=>{finish=resolve;});
 const h=await fixture({submission}),task=beginChange(h);
 h.complete();await task;
 const send=h.get('send').onclick,started=h.click('send');
 const submitted=[...changed,['meetConfirm','change-token'],['orgSubmit','change-token']];
 assert.deepEqual(h.calls,submitted);
 h.page('OrganizerUI.reset()');
 assert.equal(h.page('busy'),true);
 assert.equal(h.get('owner').disabled,true);
 assert.equal(h.get('send').disabled,true);
 await send();assert.deepEqual(h.calls,submitted);
 finish({accepted:true,verified:true,slotStatus:'verified'});
 await started;await send();
 assert.deepEqual(h.calls,[...submitted,...list(owner)]);
 assert.equal(h.get('owner').disabled,false);
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('status').textContent,'Exchange принял обновление. Изменения в исходной встрече проверены.');
});

test('Правка темы: полная сводка до фокуса, один предпросмотр и возврат на #orgChange',async()=>{
 const h=await fixture(),task=beginChange(h);
 await h.get('send').onclick();
 h.complete();await task;
 assert.equal(h.get('reviewText').visible,true);
 assert.equal(h.get('send').textContent,'Отправить обновление всем');
 assert.equal(h.document.activeElement.id,'reviewHeading',enterFocus);
 await h.get('orgChange').onclick();await h.get('orgCancel').onclick();
 h.page('lock(false);lock(false)');
 assert.deepEqual(h.events.slice(1),[['tell',''],['focus','reviewHeading',true,false,changeSummary,false,false]]);
 assert.equal(h.page('pending.token'),'change-token');
 h.events.length=0;
 await h.click('cancel');
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.document.activeElement.id,'orgChange');
 assert.equal(h.get('orgSubject').value,edited.subject);
 assert.deepEqual(h.events.slice(1),[['tell','Ничего не отправлено.'],['focus','orgChange',true,false,changeSummary,false,false]]);
 await h.get('send').onclick();assert.deepEqual(h.calls,changed);
});

for(const outside of [false,true])test(`Правка не перехватывает фокус: ${outside?'вне формы':'скрываемый summary'}`,async()=>{
 const h=await fixture(),task=beginChange(h);
 const target=outside?h.get('status'):h.get('orgCancelBox').children.find(node=>node.tagName==='SUMMARY');
 if(outside)target.setAttribute('tabindex','-1');
 target.focus();assert.ok(h.document.activeElement===target);
 h.events.length=0;h.complete();await task;
 assert.equal(h.get('reviewText').textContent,changeSummary);
 assert.equal(target.visible,outside);
 assert.deepEqual(h.events,[]);
 assert.ok(h.document.activeElement===(outside?target:h.document.body));
 assert.deepEqual(h.calls,changed);
});

test('Переход к статусу при разблокировке не перекрывается фокусом сводки',async()=>{
 const h=await fixture(),task=beginChange(h);
 h.get('status').setAttribute('tabindex','-1');
 h.page(`const unlock=lock;lock=on=>{unlock(on);if(!on)$('status').focus();};`);
 h.complete();await task;
 assert.equal(h.get('reviewText').textContent,changeSummary);
 assert.equal(h.document.activeElement.id,'status');
 assert.deepEqual(focusIds(h.events),['orgChange','status']);
 assert.deepEqual(h.calls,changed);
});

test('«Назад» из предложения участника не возвращает фокус на кнопки организатора',async()=>{
 const h=await fixture();
 h.page(`review(${JSON.stringify({...edited,kind:'change',proposal:{from:guest},old,owner,recipients:[guest],resources:[]})})`);
 assert.equal(h.get('review').hidden,false);
 h.events.length=0;await h.click('cancel');
 assert.deepEqual(focusIds(h.events),['cancel']);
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
  "focusVisible($('reviewHeading'));",'void 0;'),
 "   if(restore)focusVisible(restore);\n");
 const h=await fixture({ui});await show(h);
 assert.throws(()=>assertEntered(h),e=>e.code==='ERR_ASSERTION'&&e.message.startsWith(enterFocus)&&e.actual===undefined);
 await back(h);
 assert.throws(()=>assertReturned(h),e=>e.code==='ERR_ASSERTION'&&e.message.startsWith(backFocus)&&e.actual===undefined);
});
