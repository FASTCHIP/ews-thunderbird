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

function descendants(node){return node.children.flatMap(child=>[child,...descendants(child)]);}
function dom(dynamic=false){
 const nodes=new Map(),announcements=[];
 const get=id=>nodes.get(id)??(dynamic?descendants(document.body).find(node=>node.id===id):null)??null;
 const document={getElementById:get,createElement:tag=>element(tag),querySelectorAll(selector){
  // Общая блокировка должна охватывать и динамические поля состава серии.
  return (dynamic?descendants(document.body):[...nodes.values()]).filter(node=>selector==='button'?node.tag==='button':
   ['input','select','textarea'].includes(node.tag)&&get('controls').contains(node));
 }};
 function element(tag,attrs=new Map()){
  let text='',onchange=null;
  const listeners=[];
  return {tag,id:attrs.get('id'),dataset:{},children:[],parentElement:null,value:attrs.get('value')??'',
   open:attrs.has('open'),hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),checked:attrs.has('checked'),
   getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,value),
   removeAttribute:name=>attrs.delete(name),focus(){document.activeElement=this;document.onFocus?.(this);},
   addEventListener(type,fn){listeners.push({type,fn});},
   // Обёртка OrganizerUI меняет функцию, но не место onchange в очереди.
   get onchange(){return onchange;},set onchange(fn){
    if(!onchange&&fn)this.addEventListener('change',event=>this.onchange(event));
    onchange=fn;
   },
   emit(type){
    const event={type,target:this,currentTarget:this};
    return Promise.all(listeners.filter(l=>l.type===type).map(l=>l.fn.call(this,event)));
   },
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

const pendingRows=[
 {kind:'cancel',id:otherId,title:'Другая встреча',start:old.start},
 {kind:'masterChange',id:'series',title:'Другая серия',start:old.start},
 {kind:'occCancel',id:'weekly',title:'Еженедельная встреча',index:4,date:'2030-07-22'},
];
const occurrence='occurrence',master='series-master',masterStamp='master-version';
const seriesCard={kind:'seriesReadOnly',id:master,owner,stamp:masterStamp,canChange:true,
 subject:old.subject,location:'Зал А',startLocal:'2030-07-01T13:00',endLocal:'2030-07-01T14:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[guest],resources:[]}};
const seriesOpened=[['inspect'],...list(owner),['orgInspect',owner,occurrence]];
const added='added@example.invalid';
async function fixture({ui=organizer,canChange=false,pending=false,series=false,roster=false,delayRoster=false,delayMaster=false,cfg}={}){
 const h=dom(roster),calls=[],preview=deferred(),mailbox=deferred();
 const seen={cfg,calendars:[{key:owner,mail:owner},{key:otherOwner,mail:otherOwner}]};
 const endpoints={
  inspect:()=>calls.length===1?seen:mailbox.promise,
  orgList:key=>({items:series&&key===owner?[{id:occurrence,start:old.start,title:old.subject,type:'Occurrence'}]:
   [id,otherId].map(id=>({id,start:old.start,title:old.subject,type:'Single'})),pending:pending?pendingRows.slice(0,2):[]}),
  occPending:()=>pending?pendingRows.slice(2):[],
  ...(pending?{
   orgRecover:(key,target)=>({kind:pendingRows.find(row=>row.id===target).kind,verified:true}),
   occRecover:()=>({applied:true,retry:false}),
  }:{}),
  orgInspect:(key,id)=>series&&key===owner&&id===occurrence?seriesCard:
   {...old,subject:id===otherId?'Другая встреча':old.subject,owner:key,id,stamp,att:[],complete:true,canChange,canCancel:true},
  ...(series?{
   refresh:()=>{},
   occPreview:(key,id,{date,audience,change})=>{
    const result={kind:'occurrence',token:`occ-${calls.length}`,owner:key,subject:old.subject,old,
     date,index:1,audience,...change,notify:true,recipients:[guest]};
    return preview.promise.then(()=>result);
   },
   orgMasterPreview:async(key,id,version,{audience,subject=seriesCard.subject,location=seriesCard.location})=>{
    const token=`series-${calls.length}`;
    if(delayMaster)await preview.promise;
    return {token,owner:key,audience,old:seriesCard,values:{subject,location}};
   }}:{}),
  ...(roster?{
   orgMasterRosterPreview:async()=>{
    const token=`roster-${calls.length}`;
    if(delayRoster)await preview.promise;
    return {token,audience:{mode:'SendToAllAndSaveCopy',added:[added],updates:[guest],removed:[],silent:[],moved:[]}};
   },
   orgMasterConfirm:()=>({verified:true}),
  }:{}),
  orgPreview:(key,id,version,kind,draft)=>kind==='change'?
   {kind,old,owner:key,...draft,token:`change-${calls.length}`,recipients:[guest],resources:[]}:preview.promise,
  // Граница страницы — meetConfirm; синтетический диспетчер моделирует переход к orgSubmit без EWS.
  meetConfirm:confirmed=>api.orgSubmit(confirmed),
  orgSubmit:()=>({accepted:true,verified:true,slotStatus:'verified'}),
 };
 const api=new Proxy(endpoints,{get(target,name){
  if(!roster&&['orgMasterRosterPreview','orgMasterConfirm'].includes(name))return undefined;
  return async (...args)=>{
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
 h.get('orgEvent').value=series?occurrence:id;
 if(series)await h.get('orgEvent').emit('change');
 await h.click('orgLoad');
 if(series)assert.deepEqual(calls,seriesOpened);
 else{
  h.get('orgCancelBox').open=true;
  assert.equal(h.get('orgReason').value,'');
  assert.deepEqual(calls,opened);
 }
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

test('Правка темы: смена ящика из очереди отзывает токен, после отказа проверки нужно новое согласие',async()=>{
 const h=await fixture({canChange:true}),$=h.get,select=$('owner'),field=$('orgSubject');
 h.ctx.PlannerUI.guard=()=>null;
 h.ctx.RosterUI.draft=()=>null;
 const trace=[...opened],edited={...old,subject:'Планёрка: согласование бюджета'},about=$('orgAbout').textContent;
 const pending=()=>vm.runInContext('pending',h.ctx);
 assert.ok(field.visible&&!field.disabled);
 assert.equal(field.value,old.subject);
 field.value=edited.subject;await field.emit('input');
 async function preview(){
  await h.click('orgChange');
  trace.push(['orgPreview',owner,id,stamp,'change',edited,{}]);
  assert.deepEqual(h.calls,trace);
  assert.ok($('review').visible&&$('reviewText').visible&&$('send').visible&&!$('send').disabled);
  assert.ok($('reviewText').textContent.includes(`Тема: ${edited.subject}`));
  assert.equal(pending().kind,'change');
  assert.equal(pending().token,`change-${trace.length}`);
  assert.equal(select.disabled,true);
  return $('send').onclick;
 }
 function revoked(){
  assert.deepEqual(h.calls,trace);
  assert.equal($('review').hidden,true);
  assert.equal($('reviewText').textContent,'');
  assert.equal(pending(),null);
 }
 function kept(locked=false){
  revoked();
  // После согласия switchTo показывает заблокированную цель до ответа inspect, но карточка ещё исходная.
  assert.equal(select.value,locked?otherOwner:owner);assert.equal(select.disabled,locked);
  assert.equal(vm.runInContext('bound',h.ctx),owner+'|manage');
  assert.equal($('orgEvent').value,id);
  assert.ok($('orgDetail').visible&&$('orgAbout').visible&&field.visible);
  assert.equal($('orgAbout').textContent,about);
  assert.equal(field.value,edited.subject);assert.equal(field.disabled,locked);
 }
 async function request(){
  assert.equal($('switchNotice').hidden,true);
  select.value=otherOwner;
  const task=select.onchange(); // Событие уже в очереди, даже если сводка блокирует ящик.
  assert.deepEqual(h.calls,trace,'До согласия на сброс темы нельзя читать другой ящик');
  assert.equal(select.value,owner);
  await task;kept();
  assert.ok($('switchNotice').visible&&$('switchStay').visible&&!$('switchStay').disabled);
  assert.match($('switchText').textContent,/изменения встречи/iu);
  assert.ok($('switchConfirm').visible&&!$('switchConfirm').disabled);
  assert.match($('switchConfirm').textContent,/отбросить|сбросить/iu);
  return $('switchConfirm').onclick;
 }
 const send=await preview(),first=await request();
 await h.click('switchStay');kept();
 assert.equal($('switchNotice').hidden,true);
 const stale=first();assert.deepEqual(h.calls,trace);await stale;kept();
 await send();kept();

 const again=await preview(),refused=await request();
 const checking=h.click('switchConfirm');
 trace.push(['inspect']);kept(true);
 const seen={calendars:h.seen.calendars.filter(c=>c.key!==otherOwner)};
 h.mailbox.resolve(seen);await checking;kept();
 assert.match($('status').textContent,/Не удалось подтвердить выбранный почтовый ящик/);
 await again();kept();
 seen.calendars=h.seen.calendars;
 await refused();kept();
 await request();
 await h.click('switchConfirm');
 trace.push(['inspect'],['inspect'],...list(otherOwner));
 revoked();
 assert.equal(select.value,otherOwner);assert.equal(select.disabled,false);
 assert.ok($('orgPanel').visible&&$('orgDetail').hidden&&$('switchNotice').hidden);
 assert.equal(field.value,'');
 await again();revoked();
});

function bound(value){
 const date=new Date(value),parts=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'}).formatToParts(date);
 const offset=parts.find(part=>part.type==='timeZoneName').value;
 return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}

test('Отмена: внешние участник и переговорная из сохранённого состава, а не черновика; Назад не отправляет',async()=>{
 const h=await fixture({canChange:true,cfg:{domains:['example.invalid']}});
 const participant='guest@outside.invalid',room='room@outside.invalid',draft='draft@outside.invalid';
 Object.assign(h.ctx.RosterUI,{changed:()=>true,list:role=>role==='Required'?[draft]:[],
  draft:()=>({required:[draft],optional:[],resources:[]})});
 const task=h.click('orgCancel');
 h.preview.resolve({kind:'cancel',old,owner,token,reason:'',recipients:[guest,participant,room],resources:[room]});
 await task;
 assert.deepEqual(h.calls,previewed);
 const summary=h.get('reviewText').textContent;
 assert.ok(h.get('reviewText').visible&&h.get('status').visible);
 assert.ok(summary.startsWith(notice+'\n'));
 assert.ok(summary.includes('Черновые изменения состава не применены. Отмена адресована сохранённым участникам.'));
 assert.ok(!summary.includes(draft));
 assert.deepEqual(cancelAnnouncements(h),[{text:summary,visible:true,reviewOpen:true}]);
 const send=h.get('send').onclick;
 await h.click('cancel');await send();
 assert.deepEqual(h.calls,previewed);
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('status').textContent,'Ничего не отправлено.');
 const lines=text=>text.split('\n').filter(line=>line.startsWith('Внешни'));
 const expected=`Внешние адреса (вне доменов организации): ${participant}, ${room}`;
 assert.deepEqual([lines(summary),lines(cancelAnnouncements(h)[0].text)],[[expected],[expected]]);
});

test('Два нажатия дают одну сводку с текстом подтверждения; отправка только явная и однократная',async()=>{
 const h=await fixture(),task=h.click('orgCancel');
 await h.get('orgCancel').onclick(); // Повторное событие, пока идёт чтение.
 assert.deepEqual(h.calls,previewed);
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(cancelAnnouncements(h),[]);
 resolvePreview(h);await task;
 const status=h.get('status'),summary=[notice,'Отмена встречи для всех участников',`Ящик организатора: ${owner}`,
  `Тема: ${old.subject}`,`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  `${bound(old.start)} — ${bound(old.end)}`,
  'Причина: не указана',`Получатели: ${guest}`,
  'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n');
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
 const anchor="    if((typeof busy==='undefined'||!busy)&&(id!=='owner'||el.value))closeSingleReview();\n";
 assert.equal(organizer.split(anchor).length,2);
 const h=await fixture({ui:organizer.replace(anchor,'')});
 await showPreview(h);
 await assert.rejects(switchTab(h),{code:'ERR_ASSERTION',message:emptyWhileOpen});
});

test('Серия: смена ящика отзывает предпросмотр очистки места, а новый предпросмотр — согласие на сброс',async()=>{
 const h=await fixture({series:true}),$=h.get,select=$('owner'),confirm=$('orgMasterConfirmBtn');
 const subject='Новая планёрка',audience='SendToAllAndSaveCopy',about=$('orgAbout').textContent;
 const trace=[...seriesOpened],fields=['orgMasterSubject','orgMasterLocation','orgMasterAudience'];
 assert.match(about,/Мастер серии/);
 assert.equal($('orgEvent').selectedOptions[0].dataset.type,'Occurrence');
 assert.equal($('orgMasterAudience').value,'');
 for(const [index,value] of [subject,'Зал Б',audience].entries()){
  const field=$(fields[index]);
  assert.ok(field.visible&&!field.disabled);
  field.value=value;await field.emit('input');
 }
 assert.equal($('orgMasterAudience').selectedOptions[0].value,audience);
 function kept(locked=false){
  assert.equal(select.disabled,locked);
  assert.equal($('orgEvent').selectedOptions[0].value,occurrence);
  assert.ok($('orgAbout').visible&&$('orgMasterEdit').visible);
  assert.equal($('orgAbout').textContent,about);
  assert.deepEqual(fields.map(id=>$(id).value),[subject,'',audience]);
  for(const id of [...fields,'orgMasterClearLocationBtn']){
   assert.ok($(id).visible,id);assert.equal($(id).disabled,locked,id);
  }
 }
 function revoked(){
  assert.ok(confirm.hidden&&confirm.disabled);
  assert.equal($('orgMasterMessage').textContent,'');
  assert.equal($('orgMasterConfirmMessage').hidden,true);
  assert.equal($('orgMasterConfirmMessage').textContent,'');
 }
 function ready(){
  assert.deepEqual(h.calls,trace);
  assert.equal(select.value,owner);kept();
  assert.match($('orgMasterMessage').textContent,/Место: Зал А → не указано/);
  assert.ok(confirm.visible&&!confirm.disabled);
 }
 async function clear(){
  const task=h.click('orgMasterClearLocationBtn');
  trace.push(['orgMasterPreview',owner,master,masterStamp,{audience,location:''}]);
  assert.deepEqual(h.calls,trace);kept(true);
  await task;ready();
 }
 async function request(){
  assert.ok(select.visible&&!select.disabled);
  assert.equal($('switchNotice').hidden,true);
  select.value=otherOwner;
  const task=select.emit('change');
  assert.deepEqual(h.calls,trace,'До согласия на сброс серии нельзя читать другой ящик');
  assert.equal(select.value,owner);
  await task;
  assert.deepEqual(h.calls,trace);kept();revoked();
  assert.ok($('switchNotice').visible);
  assert.match($('switchText').textContent,/сери[ияюе]/iu);
  assert.match($('switchConfirm').textContent,/отбросить|сбросить/iu);
  assert.doesNotMatch($('switchConfirm').textContent,/сохранить черновик/iu);
  return $('switchConfirm').onclick;
 }
 await clear();
 const send=confirm.onclick;
 const first=await request();
 await send();
 assert.deepEqual(h.calls,trace);revoked();kept();
 await h.click('switchStay');
 await send();await first();
 assert.deepEqual(h.calls,trace);revoked();kept();
 assert.equal(select.value,owner);
 assert.equal($('switchNotice').hidden,true);

 // Повторяем очистку без ввода: согласие устаревает даже при тех же значениях полей.
 const stale=await request();
 await clear();
 const ignored=stale();
 assert.deepEqual(h.calls,trace);
 await ignored;ready();
 assert.equal($('switchNotice').hidden,true);
 await request();
 const switching=h.click('switchConfirm');
 assert.deepEqual(h.calls,[...trace,['inspect']]);kept(true);revoked();
 h.mailbox.resolve(h.seen);await switching;
 assert.equal(select.value,otherOwner);assert.equal(select.disabled,false);
 assert.equal($('switchNotice').hidden,true);
 assert.equal($('orgPanel').visible,true);
 assert.equal($('orgDetail').hidden,true);
 assert.equal($('orgAbout').textContent,'');
 assert.equal($('orgMasterEdit').hidden,true);
 assert.deepEqual(fields.map(id=>$(id).value),['','','']);
 assert.equal($('orgMasterClearLocationBtn').disabled,true);
 assert.equal($('review').hidden,true);
 await confirm.onclick();revoked();
 assert.deepEqual(h.calls,[...trace,['inspect'],['inspect'],...list(otherOwner)]);
});

async function pendingMaster(clear){
 const h=await fixture({series:true,roster:true,delayMaster:true}),{get:$,document}=h;
 const opener=$(clear?'orgMasterClearLocationBtn':'orgMasterPreviewBtn'),confirm=$('orgMasterConfirmBtn');
 const heading=$('orgMasterReviewHeading'),back=$('orgMasterBackBtn'),message=$('orgMasterMessage');
 const subject='Новая планёрка',location='Зал Б',audience='SendToAllAndSaveCopy';
 const fields=['orgMasterSubject','orgMasterLocation','orgMasterAudience'];
 assert.equal($('orgEvent').selectedOptions[0].dataset.type,'Occurrence');
 for(const [i,value] of [subject,location,audience].entries()){
  const field=$(fields[i]);assert.ok(field.visible&&!field.disabled);
  field.value=value;await field.emit(field.tag==='select'?'change':'input');
 }
 const trace=[...seriesOpened,['orgMasterPreview',owner,master,masterStamp,clear?{audience,location:''}:{audience,subject,location}]];
 const summary=[`Ящик организатора: ${owner}`,`Тема: ${old.subject} → ${clear?old.subject:subject}`,
  `Место: Зал А → ${clear?'не указано':location}`,'Уведомления: всех участников с сохранением копии.',
  'Ничего не сохранено и не отправлено.'].join('\n');
 const enabled=node=>!!node?.visible&&!node.disabled;
 const state=()=>({busy:vm.runInContext('busy',h.ctx),ownerDisabled:$('owner').disabled,heading:heading?.visible,
  message:message.visible&&message.textContent,back:enabled(back),confirm:enabled(confirm)});
 const focus=[];
 opener.focus();
 document.onFocus=node=>focus.push({id:node.id,enabled:enabled(node),...state()});
 const task=h.click(opener.id);
 assert.deepEqual(h.calls,trace);assert.ok(opener.disabled&&$('owner').disabled);
 assert.ok(confirm.hidden&&!back?.visible&&!heading?.visible);
 async function finish(){
  h.preview.resolve();await task;
  assert.deepEqual(h.calls,trace);
 }
 function revoked(){
  assert.ok(confirm.hidden&&confirm.disabled);
  assert.equal(message.textContent,'');
  assert.ok(heading?.hidden&&back?.hidden);
  assert.deepEqual(h.calls,trace);
 }
 async function review(outside){
  await finish();
  const ready={busy:false,ownerDisabled:false,heading:true,message:summary,back:true,confirm:true};
  const expected=outside?[]:[{id:'orgMasterReviewHeading',enabled:true,...ready}];
  assert.deepEqual(focus,expected);
  assert.deepEqual(state(),ready);
  assert.ok(document.activeElement===(outside||heading));
  h.ctx.lock(true);h.ctx.lock(false);
  assert.deepEqual(focus,expected);assert.deepEqual(state(),ready);
  const send=confirm.onclick;
  document.activeElement=back;
  await h.click(back.id);revoked();
  assert.deepEqual(focus.map(entry=>entry.id),[...expected.map(entry=>entry.id),opener.id]);
  assert.ok(focus.at(-1).enabled&&!focus.at(-1).busy&&document.activeElement===opener);
  await send();revoked();
  assert.equal($('orgEvent').value,occurrence);
  assert.ok(fields.every(id=>enabled($(id))));
  assert.deepEqual(fields.map(id=>$(id).value),[subject,clear?'':location,audience]);
 }
 return {...h,finish,review,revoked,focus,confirm};
}

for(const clear of [false,true]){
 const action=clear?'очистка места':'правка темы и места';
 for(const blur of [false,true])test(`Серия: ${action}, фокус ${blur?'на body':'на кнопке'} — сводка один раз и возврат к черновику`,async()=>{
  const h=await pendingMaster(clear);
  if(blur)h.document.activeElement=h.document.body;
  await h.review();
 });
 test(`Серия: ${action} не забирает фокус со ссылки настроек, возврат работает`,async()=>{
  const h=await pendingMaster(clear);
  const link=descendants(h.document.body).find(node=>node.getAttribute('href')==='options.html');
  assert.ok(link.visible);assert.deepEqual(h.focus,[]);link.focus();h.focus.length=0;
  await h.review(link);
 });
 for(const queued of [false,true])test(`Серия: ${action}, ${queued?'смена ящика из очереди':'сброс карточки'} исключает поздний фокус и подтверждение`,async()=>{
  const h=await pendingMaster(clear),select=h.get('owner');
  if(queued){
   select.value=otherOwner;await select.emit('change');assert.equal(select.value,owner);
  }else h.ctx.OrganizerUI.reset();
  await h.finish();assert.deepEqual(h.focus,[]);h.revoked();
  await h.confirm.onclick();h.revoked();
 });
}

test('Серия: старый обработчик Назад не закрывает новую сводку очистки места',async()=>{
 const h=await pendingMaster(false);await h.finish();
 const back=h.get('orgMasterBackBtn'),stale=back.onclick;
 const clear=h.get('orgMasterClearLocationBtn');clear.focus();await h.click(clear.id);
 const summary=h.get('orgMasterMessage').textContent;
 assert.match(summary,/Место: Зал А → не указано/);
 const trace=h.calls.slice(),focus=h.focus.slice();
 await stale();assert.ok(back.visible&&h.confirm.visible&&!h.confirm.disabled);
 assert.equal(h.get('orgMasterMessage').textContent,summary);assert.deepEqual(h.focus,focus);
 await h.click(back.id);assert.ok(h.confirm.hidden&&h.document.activeElement===clear);
 await h.confirm.onclick();assert.deepEqual(h.calls,trace);
});

test('Серия: после правки состава Назад по-прежнему отзывает сводку темы, не меняя состав',async()=>{
 const h=await pendingMaster(false);await h.finish();
 const notify=h.get('orgMasterRosterNotifyAll');
 assert.ok(notify.visible&&!notify.disabled);notify.checked=true;await notify.emit('change');
 await h.click('orgMasterBackBtn');h.revoked();
 assert.equal(notify.checked,true);await h.confirm.onclick();h.revoked();
});

test('Назад из состава не убирает уже показанную сводку темы и места той же серии',async()=>{
 const h=await pendingMaster(false);await h.finish();
 const $=h.get,summary=$('orgMasterMessage').textContent,notify=$('orgMasterRosterNotifyAll');
 assert.match(summary,/Новая планёрка/);
 notify.checked=true;await notify.emit('change');
 const members={};
 const fields=descendants($('orgMasterRoster')).filter(node=>node.tag==='textarea');
 for(const [i,role] of ['required','optional','resources'].entries()){
  const address=[guest,added,''][i];members[role]=address?[address]:[];
  fields[i].value=address;await fields[i].emit('input');
 }
 const trace=[...h.calls,['orgMasterRosterPreview',owner,master,masterStamp,{members,notifyAll:true}]];
 await h.click('orgMasterRosterPreviewBtn');
 const back=$('orgMasterRosterBackBtn'),send=$('orgMasterRosterConfirmBtn').onclick;
 assert.ok(back.visible&&!back.disabled);await h.click(back.id);await send();
 assert.ok($('orgMasterRosterResult').hidden&&$('orgMasterRosterConfirmBtn').hidden);
 assert.equal($('orgMasterMessage').textContent,summary);
 assert.ok(h.confirm.visible&&!h.confirm.disabled&&$('orgMasterBackBtn').visible);
 await h.click('orgMasterBackBtn');await h.confirm.onclick();
 assert.ok(h.confirm.hidden&&notify.checked);assert.deepEqual(h.calls,trace);
});

async function editedRoster(delayRoster=false){
 const h=await fixture({series:true,roster:true,delayRoster}),$=h.get,trace=[...seriesOpened];
 const select=$('owner'),panel=$('orgMasterRoster'),notify=$('orgMasterRosterNotifyAll');
 const button=$('orgMasterRosterPreviewBtn'),confirm=$('orgMasterRosterConfirmBtn');
 const result=$('orgMasterRosterResult'),message=$('orgMasterRosterMessage'),about=$('orgAbout').textContent;
 assert.notEqual(occurrence,master);
 assert.equal($('orgEvent').selectedOptions[0].dataset.type,'Occurrence');
 assert.match(about,/Мастер серии/);
 const fields=descendants(panel).filter(node=>node.tag==='textarea');
 assert.equal(fields.length,3);
 for(const [i,address] of [guest,added].entries()){
  assert.ok(fields[i].visible&&!fields[i].disabled);
  fields[i].value=address;await fields[i].emit('input');
 }
 assert.ok(notify.visible&&!notify.disabled&&!notify.checked);
 notify.checked=true;await notify.emit('change');
 function kept(locked=false){
  assert.equal(select.value,owner);
  assert.equal($('orgEvent').selectedOptions[0].value,occurrence);
  assert.equal($('orgAbout').textContent,about);
  assert.ok($('orgAbout').visible&&panel.visible&&$('orgDetail').contains(panel));
  assert.deepEqual(['orgMasterSubject','orgMasterLocation','orgMasterAudience'].map(id=>$(id).value),['','','']);
  assert.deepEqual(fields.map(field=>field.value),[guest,added,'']);
  assert.equal(notify.checked,true);
  for(const node of [select,...fields,notify,button]){
   assert.ok(node.visible);assert.equal(node.disabled,locked,node.id||node.tag);
  }
 }
 function revoked(){
  assert.equal(result.hidden,true);
  assert.equal(result.children.length,0);
  assert.equal(message.textContent,'');
  assert.ok(confirm.hidden&&confirm.disabled);
 }
 function begin(){
  const task=h.click(button.id);
  trace.push(['orgMasterRosterPreview',owner,master,masterStamp,
   {members:{required:[guest],optional:[added],resources:[]},notifyAll:true}]);
  assert.deepEqual(h.calls,trace);kept(true);
  return task;
 }
 function ready(){
  assert.deepEqual(h.calls,trace);kept();
  assert.ok(result.visible&&confirm.visible&&!confirm.disabled);
  assert.ok(descendants(result).some(node=>node.tag==='li'&&node.textContent===added));
  assert.match(message.textContent,/Предпросмотр готов/);
 }
 kept();revoked();
 return {...h,trace,select,panel,button,message,result,confirm,kept,revoked,begin,ready};
}

async function pendingRoster(){
 const h=await editedRoster(true),{document,button,message,result,confirm,select}=h;
 const back=()=>h.get('orgMasterRosterBackBtn'),enabled=node=>!!node?.visible&&!node.disabled;
 const state=()=>({busy:vm.runInContext('busy',h.ctx),ownerDisabled:select.disabled,
  message:message.visible&&message.textContent,role:message.getAttribute('role'),tabindex:message.getAttribute('tabindex'),
  description:message.getAttribute('aria-describedby'),back:enabled(back()),confirm:enabled(confirm),
  summary:result.visible&&descendants(result).filter(node=>node.visible&&node.textContent).map(node=>node.textContent)});
 const focus=[];
 button.focus();
 document.onFocus=node=>focus.push({id:node.id,enabled:enabled(node),...state()});
 const task=h.begin();
 assert.deepEqual(focus,[]);assert.ok(!back()?.visible&&confirm.hidden&&result.hidden);
 async function finish(){
  h.preview.resolve();await task;assert.deepEqual(h.calls,h.trace);
 }
 return {...h,back,focus,state,finish};
}

for(const target of ['кнопка','body','ссылка настроек'])test(`Состав серии: ${target} — фокус после разблокировки и Назад без отправки`,async()=>{
 const h=await pendingRoster(),{document,button,message,confirm,focus}=h;
 let destination=message;
 if(target==='body')document.activeElement=document.body;
 if(target==='ссылка настроек'){
  destination=descendants(document.body).find(node=>node.getAttribute('href')==='options.html');
  assert.ok(destination.visible);destination.focus();focus.length=0;
 }
 await h.finish();h.ready();
 const ready={busy:false,ownerDisabled:false,back:true,confirm:true,role:'status',tabindex:'-1',description:'orgMasterRosterResult',
  message:'Предпросмотр готов. Ничего не сохранено и не отправлено.',
  summary:['Ящик организатора: не указан','Кому уйдёт уведомление',
   'Режим уведомлений: все затронутые адресаты, включая остающихся.',
   'Приглашённые',added,'Обновлённые / изменённые',guest,'Отменённые','—','Без уведомления','—',
   'Внешние адреса: статус неизвестен (список доменов организации не задан).','Перемещения между ролями','—',
   'Подтвердите изменение состава всей серии и отправку указанных уведомлений.']};
 const expected=destination===message?[{id:'orgMasterRosterMessage',enabled:true,...ready}]:[];
 function reviewed(){
  assert.deepEqual(focus,expected);assert.deepEqual(h.state(),ready);assert.ok(document.activeElement===destination);
 }
 reviewed();h.ctx.lock(true);h.ctx.lock(false);reviewed();
 const back=h.back(),send=confirm.onclick;
 assert.equal(back.tag,'button');assert.ok(h.panel.contains(back));
 document.activeElement=back;await h.click(back.id);
 h.kept();h.revoked();assert.ok(!h.back()?.visible);
 assert.deepEqual(focus.map(entry=>entry.id),[...expected.map(entry=>entry.id),button.id]);
 assert.ok(focus.at(-1).enabled&&!focus.at(-1).busy&&document.activeElement===button);
 await send();h.kept();h.revoked();assert.deepEqual(h.calls,h.trace);
});

for(const queued of [false,true])test(`Состав серии: ${queued?'смена ящика из очереди':'сброс карточки'} исключает поздний фокус и Назад`,async()=>{
 const h=await pendingRoster(),{select}=h;
 if(queued){
  select.value=otherOwner;await select.emit('change');assert.equal(select.value,owner);
 }else h.ctx.OrganizerUI.reset();
 await h.finish();h.ctx.lock(true);h.ctx.lock(false);
 assert.deepEqual(h.focus,[]);assert.ok(!h.back()?.visible);h.revoked();
 await h.confirm.onclick();assert.deepEqual(h.calls,h.trace);
});

test('Только состав серии: остаться без подтверждения, повторить предпросмотр и сбросить лишь по новому согласию',async()=>{
 const h=await editedRoster(),{get:$,select,trace,confirm}=h;
 async function request(){
  assert.equal($('switchNotice').hidden,true);
  h.kept();select.value=otherOwner;
  const task=select.emit('change');
  assert.deepEqual(h.calls,trace,'До сброса состава серии нельзя читать другой ящик');
  assert.equal(select.value,owner);
  await task;
  assert.deepEqual(h.calls,trace);h.kept();
  assert.ok($('switchNotice').visible);
  assert.match($('switchText').textContent,/сери[ияюе]/iu);
  assert.match($('switchConfirm').textContent,/отбросить|сбросить/iu);
  assert.doesNotMatch($('switchConfirm').textContent,/сохранить черновик/iu);
  h.revoked();
  return $('switchConfirm').onclick;
 }
 await h.begin();h.ready();
 const send=confirm.onclick,first=await request();
 await h.click('switchStay');
 assert.equal($('switchNotice').hidden,true);
 h.kept();h.revoked();
 await send();await confirm.onclick();
 const dismissed=first();assert.deepEqual(h.calls,trace);await dismissed;
 h.kept();h.revoked();
 await h.begin();h.ready();
 const stale=await request();
 // Состав и флаг не менялись, но согласие относилось к предыдущему предпросмотру.
 await h.begin();h.ready();
 const ignored=stale();assert.deepEqual(h.calls,trace);await ignored;
 h.ready();assert.equal($('switchNotice').hidden,true);
 await request();
 const switching=h.click('switchConfirm');
 assert.deepEqual(h.calls,[...trace,['inspect']]);h.revoked();
 h.mailbox.resolve(h.seen);await switching;
 assert.equal(select.value,otherOwner);assert.equal(select.disabled,false);
 assert.equal($('switchNotice').hidden,true);
 assert.ok($('orgPanel').visible&&$('orgDetail').hidden);
 assert.equal($('orgAbout').textContent,'');
 assert.ok(h.panel.hidden&&!h.panel.children.length);
 await send();h.revoked();
 assert.deepEqual(h.calls,[...trace,['inspect'],['inspect'],...list(otherOwner)]);
});

test('Состав серии: смена ящика из очереди во время чтения не возвращает позднее подтверждение',async()=>{
 const h=await editedRoster(true),task=h.begin();
 h.select.value=otherOwner;
 const change=h.select.emit('change');
 assert.equal(h.select.value,owner);
 assert.deepEqual(h.calls,h.trace);
 h.preview.resolve();await Promise.all([change,task]);
 h.kept();h.revoked();
 await h.confirm.onclick();
 assert.deepEqual(h.calls,h.trace);
 await h.begin();h.ready();
});

async function editedOccurrence(mixed=false){
 const h=await fixture({series:true,roster:true}),$=h.get,select=$('owner'),trace=[...seriesOpened];
 const date='2030-07-01',start=date+'T18:30',end=date+'T19:30',audience='SendToAllAndSaveCopy';
 const draft={occDate:date,occStart:start,occEnd:end,occAudience:audience};
 if(mixed)Object.assign(draft,{orgMasterSubject:'Новая тема серии',orgMasterLocation:'Зал Б',orgMasterAudience:audience});
 const fields=Object.keys(draft),values=()=>fields.map(id=>$(id).value),about=$('orgAbout').textContent;
 assert.notEqual(occurrence,master);
 assert.equal($('orgEvent').selectedOptions[0].dataset.type,'Occurrence');
 assert.match(about,/Мастер серии/);
 async function edit(id,value){
  const field=$(id);
  assert.ok(field.visible&&!field.disabled,id);
  field.value=value;
  if(field.tag==='select')assert.equal(field.selectedOptions[0]?.value,value);
  await field.emit(field.tag==='select'?'change':'input');
 }
 for(const id of fields)await edit(id,draft[id]);
 function kept(locked=false){
  assert.deepEqual(h.calls,trace);
  assert.equal($('orgEvent').selectedOptions[0].value,occurrence);
  assert.equal($('orgAbout').textContent,about);
  assert.deepEqual(values(),Object.values(draft));
  assert.equal($('review').hidden,true);
  for(const id of ['owner',...fields,'occPreview']){
   assert.ok($(id).visible,id);assert.equal($(id).disabled,locked,id);
  }
 }
 async function request(){
  kept();assert.equal($('switchNotice').hidden,true);
  select.value=otherOwner;
  const task=select.emit('change');
  assert.deepEqual(h.calls,trace,'До согласия на сброс экземпляра нельзя читать другой ящик');
  assert.equal(select.value,owner);
  await task;kept();assert.equal(select.value,owner);
  assert.ok($('switchNotice').visible);
  const warning=$('switchText').textContent;
  if(mixed)assert.match(warning,/сери[ияюе]/iu);
  assert.match($('switchConfirm').textContent,/отбросить|сбросить/iu);
  return {confirm:$('switchConfirm').onclick,warning};
 }
 async function warn(){
  const {confirm,warning}=await request();
  assert.match(warning,/экземпляр/iu);
  return confirm;
 }
 async function discard(){
  await warn();
  const task=h.click('switchConfirm');
  trace.push(['inspect']);kept(true);
  h.mailbox.resolve(h.seen);await task;
  assert.deepEqual(h.calls,[...trace,['inspect'],...list(otherOwner)]);
  assert.equal(select.value,otherOwner);assert.equal(select.disabled,false);
  assert.ok($('orgPanel').visible&&$('orgDetail').hidden&&$('switchNotice').hidden);
  assert.deepEqual(values(),fields.map(()=>''));
 }
 function begin(){
  const task=h.click('occPreview');
  trace.push(['refresh',owner],['orgList',owner],['occPreview',owner,occurrence,{scope:'occurrence',date,audience,
   change:{start:new Date(start).toISOString(),end:new Date(end).toISOString()}}]);
  return task;
 }
 kept();
 return {...h,trace,select,kept,request,warn,discard,begin,edit,draft};
}

test('Экземпляр: остаться, сохранить поля при отказе проверки ящика и сбросить только по новому согласию',async()=>{
 const h=await editedOccurrence(),stay=await h.warn();
 await h.click('switchStay');
 const dismissed=stay();h.kept();await dismissed;
 assert.equal(h.select.value,owner);assert.equal(h.get('switchNotice').hidden,true);h.kept();
 const refused=await h.warn(),task=h.click('switchConfirm');
 h.trace.push(['inspect']);h.kept(true);
 const seen={calendars:h.seen.calendars.filter(c=>c.key!==otherOwner)};
 h.mailbox.resolve(seen);await task;
 assert.equal(h.select.value,owner);h.kept();
 assert.match(h.get('status').textContent,/Не удалось подтвердить выбранный почтовый ящик/);
 seen.calendars=h.seen.calendars;
 await refused();h.kept();assert.equal(h.select.value,owner);
 await h.discard();
});

test('Экземпляр и мастер: предупреждение о двух правках и совместный сброс после проверки ящика',async()=>{
 const h=await editedOccurrence(true);
 await h.warn();await h.click('switchStay');h.kept();assert.equal(h.select.value,owner);
 await h.discard();
});

test('Экземпляр: изменение и возврат времени при неизменных правках мастера отзывают согласие на сброс',async()=>{
 const h=await editedOccurrence(true),{confirm:stale,warning}=await h.request();
 await h.edit('occEnd','2030-07-01T20:00');await h.edit('occEnd',h.draft.occEnd);
 const ignored=stale();assert.deepEqual(h.calls,h.trace);await ignored;
 assert.match(warning,/экземпляр/iu);
 h.kept();assert.equal(h.select.value,owner);assert.equal(h.get('switchNotice').hidden,true);
 await h.discard();
});

for(const queued of [false,true])test(queued?
 'Экземпляр: смена ящика под блокировкой с откатом исключает отправку позднего токена':
 'Экземпляр: действительный предпросмотр и возврат без отправки сохраняют черновик',async()=>{
 const h=await editedOccurrence(),$=h.get;
 if(queued){
  const task=h.begin();
  await new Promise(resolve=>setImmediate(resolve));
  h.kept(true);
  h.select.value=otherOwner;
  const change=h.select.emit('change');
  assert.equal(h.select.value,owner);h.kept(true);
  h.preview.resolve();await Promise.all([change,task]);
  await $('send').onclick();
  assert.deepEqual(h.calls,h.trace,'Поздний токен нельзя отправить после отката ящика');
  h.kept();assert.equal(h.select.value,owner);
 }
 h.preview.resolve();await h.begin();
 assert.deepEqual(h.calls,h.trace);
 assert.ok($('review').visible&&$('send').visible&&!$('send').disabled);
 assert.match($('reviewText').textContent,/Изменение только этого экземпляра серии/);
 assert.ok($('reviewText').textContent.includes(`Экземпляр: ${h.draft.occDate}`));
 await h.click('cancel');await $('send').onclick();
 h.kept();assert.equal(h.select.value,owner);
});

const reason='Переносим обсуждение на пятницу';
async function withReason(canChange,pending=false){
 const h=await fixture({canChange,pending}),field=h.get('orgReason');
 assert.equal(h.get('orgEdit').visible,canChange);
 assert.ok(field.visible&&!field.disabled);
 field.value=reason;
 await field.oninput?.({target:field});
 const about=h.get('orgAbout').textContent;
 assert.equal(about.split('\n')[0],old.subject);
 function kept(trace,expectedReason=reason){
  assert.deepEqual(h.calls,trace);
  assert.equal(h.get('owner').value,owner);
  assert.equal(h.get('orgEvent').value,id);
  assert.equal(h.get('orgAbout').visible,true);
  assert.equal(h.get('orgAbout').textContent,about);
  assert.equal(h.get('orgEdit').visible,canChange);
  assert.ok(field.visible&&!field.disabled);
  assert.equal(field.value,expectedReason);
  assert.ok(h.get('orgCancel').visible&&!h.get('orgCancel').disabled);
  assert.equal(h.get('review').hidden,true);
 }
 async function requestSwitch(trace){
  const select=h.get('owner');
  assert.ok(select.visible&&!select.disabled);
  assert.equal(h.get('switchNotice').hidden,true);
  select.value=otherOwner;
  const task=select.onchange();
  // Не ждём зависшего inspect, если чтение ошибочно началось до согласия.
  assert.deepEqual(h.calls,trace,'До явного отказа от причины нельзя читать другой ящик');
  await task;
  kept(trace);
  assertWarning();
 }
 function assertWarning(){
  assert.equal(h.get('switchNotice').visible,true);
  assert.match(h.get('switchText').textContent,/причин[а-яё]* отмен/iu);
  const label=h.get('switchConfirm').textContent;
  assert.match(label,/сбросить|отбросить|удалить|очистить|потерять|без сохранения|не сохранять/iu);
  assert.doesNotMatch(label,/сохранить черновик/iu);
 }
 kept(opened);
 async function requestMeeting(trace=opened){
  const select=h.get('orgEvent');
  if(h.get('review').hidden)assert.ok(select.visible&&!select.disabled);
  assert.equal(h.get('switchNotice').hidden,true);
  select.value=otherId;
  const target=select.selectedOptions[0];
  assert.equal(target.value,otherId);
  const task=select.onchange();
  assert.equal(select.value,id,'Выбор встречи должен откатиться сразу');
  assert.deepEqual(h.calls,trace);
  await task;
  kept(trace);
  assertWarning();
  return target;
 }
 return {...h,kept,requestSwitch,requestMeeting,assertWarning};
}

test('Причина до предпросмотра: остаться в ящике, затем игнорировать устаревшее подтверждение',async()=>{
 const h=await withReason(true);
 await h.requestSwitch(opened);
 const confirm=h.get('switchConfirm');
 await h.click('switchStay');
 assert.equal(h.get('switchNotice').hidden,true);
 h.kept(opened);
 await confirm.onclick();
 assert.equal(h.get('switchNotice').hidden,true);
 h.kept(opened);
});

test('Доступна только отмена: исчезнувший ящик не стирает причину; повторный явный сброс переключает ящик',async()=>{
 const h=await withReason(false);
 await h.requestSwitch(opened);
 const checking=h.click('switchConfirm'),failed=[...opened,['inspect']];
 assert.deepEqual(h.calls,failed);
 assert.equal(h.get('orgReason').value,reason);
 assert.equal(h.get('orgAbout').visible,true);
 const recheck={calendars:h.seen.calendars.filter(c=>c.key!==otherOwner)};
 h.mailbox.resolve(recheck);await checking;
 h.kept(failed);
 assert.equal(h.get('status').textContent,'Не удалось подтвердить выбранный почтовый ящик. Переключение отменено.');
 recheck.calendars=h.seen.calendars;
 await h.requestSwitch(failed);
 await h.click('switchConfirm');
 assert.deepEqual(h.calls,[...failed,['inspect'],['inspect'],...list(otherOwner)]);
 assert.equal(h.get('owner').value,otherOwner);
 assert.equal(h.get('orgPanel').visible,true);
 assert.equal(h.get('switchNotice').hidden,true);
 assert.equal(h.get('orgReason').value,'');
 assert.equal(h.get('orgCancelBox').hidden,true);
 assert.equal(h.get('orgDetail').hidden,true);
 assert.equal(h.get('orgAbout').textContent,'');
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(cancelAnnouncements(h),[]);
});

test('Смена встречи: остаться с причиной отмены и проигнорировать устаревшее подтверждение',async()=>{
 const h=await withReason(true);
 await h.requestMeeting();
 const confirm=h.get('switchConfirm').onclick;
 await h.click('switchStay');
 assert.equal(h.get('switchNotice').hidden,true);
 h.kept(opened);
 await confirm();
 assert.equal(h.get('switchNotice').hidden,true);
 h.kept(opened);
});

test('Только отмена: если выбранная встреча исчезла до подтверждения, исходная карточка и причина остаются',async()=>{
 const h=await withReason(false),target=await h.requestMeeting();
 target.remove();
 assert.equal(h.get('orgEvent').children.some(option=>option.value===otherId),false);
 await h.click('switchConfirm');
 h.kept(opened);
 assert.equal(h.get('orgEvent').selectedOptions[0].value,id);
});

test('Только отмена: явный сброс причины меняет выбор, но другую встречу открывает только кнопка',async()=>{
 const h=await withReason(false);
 await h.requestMeeting();
 await h.click('switchConfirm');
 assert.deepEqual(h.calls,opened);
 assert.equal(h.get('switchNotice').hidden,true);
 assert.equal(h.get('owner').value,owner);
 assert.equal(h.get('orgEvent').selectedOptions[0].value,otherId);
 assert.equal(h.get('orgDetail').hidden,true);
 assert.equal(h.get('orgAbout').textContent,'');
 assert.equal(h.get('orgCancelBox').hidden,true);
 assert.equal(h.get('orgReason').value,'');
 await h.click('orgLoad');
 assert.deepEqual(h.calls,[...opened,['orgInspect',owner,otherId]]);
 assert.equal(h.get('orgAbout').visible,true);
 assert.equal(h.get('orgAbout').textContent.split('\n')[0],'Другая встреча');
 assert.equal(h.get('orgReason').value,'');
 assert.deepEqual(cancelAnnouncements(h),[]);
});

test('Смена встречи из очереди закрывает подтверждение отмены, отзывает токен и сохраняет причину под предупреждением',async()=>{
 const h=await withReason(false),task=h.click('orgCancel');
 const trace=[...opened,['orgPreview',owner,id,stamp,'cancel',{reason},{}]];
 h.preview.resolve({kind:'cancel',old,owner,token,reason,recipients:[guest],resources:[]});
 await task;
 assert.deepEqual(h.calls,trace);
 assert.equal(h.get('review').visible,true);
 assert.ok(h.get('reviewText').textContent.split('\n').includes(`Причина: ${reason}`));
 assert.ok(h.get('send').visible&&!h.get('send').disabled);
 const send=h.get('send').onclick,start=h.announcements.length;
 await h.requestMeeting(trace);
 assertClosed(h);
 assert.ok(h.announcements.slice(start).every(entry=>entry.text!==''||!entry.reviewOpen),emptyWhileOpen);
 await send();
 h.kept(trace);
 h.assertWarning();
 assertClosed(h);
});

function checkButton(h,row){
 const box=h.get('orgPending').children.find(node=>node.textContent.includes(row.title));
 const button=box?.children.find(node=>node.tag==='button'&&node.textContent.startsWith('Проверить'));
 assert.ok(button?.visible&&!button.disabled&&h.document.body.contains(button),row.kind);
 return button;
}
async function requestCheck(h,row){
 const button=checkButton(h,row),task=button.onclick();
 assert.deepEqual(h.calls,opened,'До сброса причины нельзя проверять результат операции');
 h.kept(opened);
 await task;
 h.kept(opened);
 h.assertWarning();
 assert.ok(h.get('switchStay').visible&&!h.get('switchStay').disabled);
 assert.ok(h.get('switchConfirm').visible&&!h.get('switchConfirm').disabled);
 return button;
}
function checked(h,row){
 const read=row.kind==='occCancel'?['occRecover',owner,row.id,row.index,row.date]:['orgRecover',owner,row.id];
 assert.deepEqual(h.calls,[...opened,read,...list(owner)]);
 assert.equal(h.get('switchNotice').hidden,true);
 assert.equal(h.get('orgReason').value,'');
 assert.equal(h.get('orgDetail').hidden,true);
 assert.equal(h.get('review').hidden,true);
 assert.deepEqual(cancelAnnouncements(h),[]);
}

for(const row of pendingRows){
 test(`${row.kind}: только отмена — после явного сброса причины проверяется только выбранная строка`,async()=>{
  const h=await withReason(false,true);
  await requestCheck(h,row);
  const confirm=h.get('switchConfirm').onclick;
  await h.click('switchConfirm');
  checked(h,row);
  await confirm();
  checked(h,row);
 });

 test(`${row.kind}: новая редакция причины отменяет согласие на проверку`,async()=>{
  const h=await withReason(false,true),field=h.get('orgReason');
  await requestCheck(h,row);
  const confirm=h.get('switchConfirm').onclick,updated=reason+' утром';
  field.value=updated;
  await field.oninput?.({target:field});
  await confirm();
  h.kept(opened,updated);
 });

 test(`${row.kind}: удалённая из строки кнопка не позволяет сбросить причину`,async()=>{
  const h=await withReason(false,true),button=await requestCheck(h,row);
  button.remove();
  assert.equal(h.get('orgPending').contains(button),false);
  await h.click('switchConfirm');
  h.kept(opened);
 });

 test(`${row.kind}: подтверждение при несовпадении ящика не запускает проверку`,async()=>{
  const h=await withReason(false,true);
  await requestCheck(h,row);
  const confirm=h.get('switchConfirm').onclick;
  h.get('owner').value=otherOwner;
  await confirm();
  h.get('owner').value=owner;
  h.kept(opened);
  await confirm();
  h.kept(opened);
 });

 for(const reverted of [false,true])test(`${row.kind}: ${reverted?'стёртая':'нетронутая'} причина не требует предупреждения`,async()=>{
  const h=reverted?await withReason(false,true):await fixture({pending:true});
  if(reverted){
   const field=h.get('orgReason');
   field.value='';
   await field.oninput?.({target:field});
  }
  const task=checkButton(h,row).onclick();
  assert.equal(h.get('switchNotice').hidden,true);
  await task;
  checked(h,row);
 });
}

test('Остаться: сохранённый обработчик подтверждения проверки не сбрасывает причину',async()=>{
 const h=await withReason(false,true);
 await requestCheck(h,pendingRows[0]);
 const confirm=h.get('switchConfirm').onclick;
 await h.click('switchStay');
 assert.equal(h.get('switchNotice').hidden,true);
 h.kept(opened);
 await confirm();
 h.kept(opened);
});

test('Проверка другой строки заменяет запрос: старое подтверждение не выполняет ни одну проверку',async()=>{
 const h=await withReason(false,true);
 await requestCheck(h,pendingRows[0]);
 const stale=h.get('switchConfirm').onclick;
 await requestCheck(h,pendingRows[2]);
 await stale();
 h.kept(opened);
 h.assertWarning();
 await h.click('switchConfirm');
 checked(h,pendingRows[2]);
});
