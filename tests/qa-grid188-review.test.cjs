'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename=name=>`xpi/${name}.js`;
const source=name=>readFileSync(filename(name),'utf8');
const script=(name,code=source(name))=>new vm.Script(code,{filename:filename(name)});
const meetings=script('meetings'),organizerUI=script('organizer-ui');
const backend=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api'].map(name=>script(name));
const note='Из письма: если встреча на весь день, без связанной записи календаря это не определить — сверьте дату в календаре.';
const cancellationNotice='Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const key='review-box',owner='owner@example.invalid',guest='guest@example.invalid';
const letter={kind:'request',internetId:'<synthetic@example.invalid>'}, calendar={kind:'calendar',id:'incoming'};
const orgId='outgoing',subject='Совещание',start='2030-07-31T09:00:00Z',end='2030-07-31T10:00:00Z';
const actions=['accept','tentative','decline'],labels=['Принять','Предварительно принять','Отклонить'];
const attachmentLine='Вложения: есть, сведения о них не получены.';
const take=(log,...expected)=>assert.deepEqual(log.splice(0),expected);

function dom(){
 const nodes=new Map();
 function element(tag){
  let text='';const attrs=new Map();
  return {tag,value:'',dataset:{},children:[],textWrites:[],hidden:false,disabled:false,checked:false,
   get textContent(){return text;},set textContent(value){text=String(value);this.textWrites.push(text);this.replaceChildren();},
   append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},
   querySelectorAll(tag){return this.children.filter(node=>node.tag===tag);},
   setAttribute(k,v){attrs.set(k,v);},removeAttribute(k){attrs.delete(k);},getAttribute(k){return attrs.get(k)??null;},
   addEventListener(){}};
 }
 for(const [,tag,attrs,id] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)){
  const node=element(tag);
  for(const name of ['hidden','disabled','checked'])node[name]=new RegExp(`(?:^|\\s)${name}(?:\\s|$)`).test(attrs);
  nodes.set(id,node);
 }
 const $=id=>nodes.get(id)??null;
 $('orgRoster').tBodies=[element('tbody')];
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  return [...nodes.values(),...$('verbs').children].filter(e=>selector==='button'?e.tag==='button':
   ['input','select','textarea'].includes(e.tag)&&e!==$('owner'));
 }};
 return {$,nodes,document};
}

function harness({page=meetings,org=organizerUI,hash='',isolated=false,missingStatus=false,missingTell=false}={}){
 const {$,nodes,document}=dom(),calls=[],transport=[],saves=[],submits=[],faults=[],runtime=[],tells=[];
 const RosterUI={bind(){},clear(){},start(){},changed:()=>false};
 const PlannerUI={bind(){},clearResults(){},setEdit(){},wallState:()=>''};
 const ctx=vm.createContext({document,location:{hash},RosterUI,PlannerUI,URL,
  Services:{appinfo:{version:'162.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage(){}}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
   ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
 for(const program of backend)program.runInContext(ctx);
 const E=ctx.Ews;
 const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
 const M=node(E.m),T=node(E.t),S=node(E.soap);
 const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
  M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])
 ])])])});
 const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
 const b={key,email:owner,hash:'synthetic-box',gen:1,ready:true,c:{getProperty:()=>false},rows:[
  {id:orgId,title:subject,a:start,organizer:{address:owner},guests:[{address:guest}]}
 ]};
 const request={...letter,id:'request-1',folder:'inbox',ck:'request-ck',uid:'request-uid',subject,start,end,org:guest,
  guests:[owner],isMeeting:true,itemType:'Single',mine:'NeedsAction',actions,proposable:true,attachments:{unparsed:true}};
 let ck='org-ck',cancelled=false,journal={},token=0;
 const ctl=new ctx.OccurrenceController({binding:k=>k===key?b:null,forAccount:k=>k===key?b:null,
  offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),
  hash:value=>createHash('sha256').update(value).digest('hex'),uuid:()=>`preview-${++token}`,refresh(){},
  readJournal:async()=>structuredClone(journal),saveJournal:async(_,next)=>{journal=structuredClone(next);saves.push(journal);},
  async call(_,auth,op,body){
   transport.push(op);assert.equal(auth,null);
   if(op==='GetFolder')return body;
   if(op==='FindItem')return {id:request.id};
   if(op==='GetItem'&&body===request.id)return {...request};
   if(op==='GetItem'){
    assert.ok(body.includes(`Id="${orgId}"`));
    return reply(op,M('Items',[T('CalendarItem',[
     T('ItemId',[],{Id:orgId,ChangeKey:ck}),T('ParentFolderId',[],{Id:'calendar'}),T('UID','org-uid'),
     T('Subject',subject),T('Location','Зал'),T('Start',start),T('End',end),T('CalendarItemType','Single'),
     T('IsRecurring','false'),T('IsAllDayEvent','false'),T('IsMeeting','true'),T('MeetingRequestWasSent','true'),
     T('IsCancelled',String(cancelled)),T('MyResponseType','Organizer'),T('Organizer',[mailbox(owner)]),
     T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
     T('ResponseObjects',[T('CancelCalendarItem')])
    ])]));
   }
   if(op==='CreateItem'){
    assert.match(body,/<t:CancelCalendarItem>/);cancelled=true;ck='org-ck-2';
    return reply(op,M('Items',[T('CancelCalendarItem',[T('ItemId',[],{Id:orgId,ChangeKey:ck})])]));
   }
   assert.fail(`Неожиданный вызов транспорта: ${op}`);
  }});
 // Для письма моделируются результаты чтений; решение о ProposeAllDay принимает настоящий контроллер.
 ctl.W={...ctl.W,folderRequest:folder=>folder,parseFolder:(_,v)=>v,find:()=>null,
  found:(_,v)=>v,detailsRequest:id=>id,details:(_,v)=>v};
 const orgSubmit=ctl.orgSubmit.bind(ctl);
 ctl.orgSubmit=p=>{submits.push([p.key,p.id,p.kind,p.note]);return orgSubmit(p);};
 const real=Object.assign(new ctx.ewsReader(),{meet:ctl,initPromise:Promise.resolve()}).getAPI({}).ewsReader;
 const methods={...real,inspect:()=>({calendars:[{key,mail:owner}]})};
 let card;
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.equal(typeof target[name],'function',`Неожиданный API: ${String(name)}`);
  try{
   const result=await target[name](...args);
   if(name==='orgInspect')card=result;
   if(name==='orgPreview'&&missingStatus)nodes.delete('status');
   return result;
  }catch(e){faults.push([name,e.code,e.message]);throw e;}
 };}});
 if(isolated){
  // run проверяет наличие #status до запуска; в проверке say узел исчезает за время await orgPreview.
  Object.assign(ctx,{$,api,work:fn=>fn(),timedInvitationRange:()=> 'Время встречи',formatLocal:d=>d.toISOString(),
   zoneName:()=> 'UTC',localInstant:d=>d.toISOString(),externalNote:()=> '\nВнешние адреса: статус неизвестен.'});
  if(!missingTell)ctx.tell=text=>{tells.push(text);$('status').textContent=text;};
  $('owner').value=key;$('orgEvent').value=orgId;
 }else{
  ctx.browser={ewsReader:api,runtime:{async sendMessage(message){
   runtime.push(structuredClone(message));return {account:key,header:letter.internetId};
  }}};
 }
 org.runInContext(ctx);
 if(isolated){
  Object.assign(ctx,{reviewGeneration:0,pending:null,busy:false});
  ctx.review=v=>{ctx.pending=v;ctx.OrganizerUI.review(v);};
  ctx.OrganizerUI.bind();
 }
 else page.runInContext(ctx);
 return {$,ctx,calls,transport,saves,submits,faults,runtime,tells,card:()=>card,
  writes:()=>transport.filter(op=>!['GetItem','GetFolder','FindItem'].includes(op))};
}

async function openPage(options){const h=harness(options);await settle();assert.equal(h.$('status').textContent,'');return h;}
function show(h,s,allDay){
 h.ctx.entry={subject,organizer:guest,owner,actions,proposable:true,attachments:{unparsed:true},
  ...(allDay===true?{start:'2030-07-31',end:'2030-08-01'}:{start,end}),
  ...(allDay===undefined?{}:{allDay})};
 h.ctx.origin=s;vm.runInContext('showInfo(entry,origin,ownerKey())',h.ctx);
}
function expectNote(h,count,message){
 assert.equal(h.$('details').textContent.split('\n').filter(line=>line===note).length,count,message);
}
function buttons(h,blocked){
 assert.deepEqual(h.$('verbs').children.map(b=>[b.dataset.action,b.textContent,b.hidden,b.disabled,
  b.dataset.unavailable,b.getAttribute('aria-disabled')]),actions.map((action,i)=>
  [action,labels[i],false,blocked,blocked?'yes':undefined,blocked?'true':null]));
}

const required='Строка обязательна для письма', forbidden='Строка запрещена для календаря';
test('Карточка: точное условие, повторный showInfo и resetInfo',async()=>{
 const h=await openPage();take(h.calls,['inspect']);
 for(const [s,allDay,count] of [[letter,undefined,1],[letter,false,1],[letter,1,1],[letter,true,0],
  [calendar,undefined,0],[calendar,false,0],[calendar,1,0],[calendar,true,0]]){
  const scenario=`${s.kind}, allDay=${allDay}`;
  show(h,s,allDay);expectNote(h,count,`${count?required:s===calendar?forbidden:'Строка скрыта'}: ${scenario}`);buttons(h,false);
 }
 show(h,letter,false);const text=h.$('details').textContent;
 show(h,letter,false);expectNote(h,1,'Повторный showInfo не дублирует строку');
 assert.equal(h.$('details').textContent,text);
 const old=h.$('verbs').children[0];
 h.$('event').onchange();assert.equal(h.$('details').textContent,'');assert.deepEqual(h.$('verbs').children,[]);
 await old.onclick();take(h.calls);assert.deepEqual(h.transport,[]);
});

test('Карточка: подсказка последней строкой, после сведений о вложениях',async()=>{
 const h=await openPage();take(h.calls,['inspect']);show(h,letter,undefined);
 // grid188 не задавал место подсказки и запрещал менять порядок строк карточки;
 // продукт оставляет её последней, после сведений о вложениях. Это фактический контракт.
 assert.deepEqual(h.$('details').textContent.split('\n').slice(3),[`Отвечает: ${owner}`,attachmentLine,note]);
 take(h.calls);
});

test('Доступность действий не зависит от подсказки: режим только чтения',async()=>{
 const h=await openPage();take(h.calls,['inspect']);
 vm.runInContext('applyWriteMode({writeWarning:"Только чтение"})',h.ctx);
 for(const s of [letter,calendar]){
  show(h,s,false);buttons(h,true);
  for(const b of h.$('verbs').children)await b.onclick();
 }
 take(h.calls);assert.deepEqual(h.transport,[]);
});

test('Письмо без связанной записи: предложение доходит до реального previewReply, записей нет',async()=>{
 const h=await openPage({hash:'#mail-review'}),{$}=h;
 take(h.runtime,{type:'exchange-mail-context',key:'review'});
 take(h.calls,['inspect'],['meetMail',key,letter.internetId]);
 const reads=['GetFolder','GetFolder','GetFolder','GetFolder','FindItem','GetItem'];
 take(h.transport,...reads);expectNote(h,1,'Письмо по часам без связанной записи');buttons(h,false);
 assert.equal($('proposeBox').hidden,false);assert.equal($('proposeAllDayNote').hidden,true);
 $('proposeOn').checked=true;$('proposeOn').onchange();
 const from='2030-07-31T12:15',to='2030-07-31T13:15';
 $('proposeStart').value=from;$('proposeEnd').value=to;$('proposeComment').value='  Перенесём  ';
 const proposal={start:new Date(from).toISOString(),end:new Date(to).toISOString(),comment:'Перенесём'};
 await $('verbs').children[0].onclick();
 take(h.calls,['meetReply',key,letter,'accept',proposal,undefined]);
 take(h.transport,...reads);assert.deepEqual(h.faults,[]);
 assert.equal($('review').hidden,false,$('status').textContent);
 assert.match($('reviewText').textContent,/^Предложу другое время: /m);
 $('cancel').onclick();await $('send').onclick();
 take(h.calls);take(h.transport);assert.deepEqual(h.saves,[]);assert.deepEqual(h.submits,[]);
});

const draft={reason:'Конфликт расписания'};
function previewCall(h){return ['orgPreview',key,orgId,h.card().stamp,'cancel',draft,{}];}
function summaryBound(value){
 const d=new Date(value),parts=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'}).formatToParts(d);
 const offset=parts.find(part=>part.type==='timeZoneName').value;
 return `${d.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}
function summary(){return [cancellationNotice,'Отмена встречи для всех участников',`Ящик организатора: ${owner}`,
 `Тема: ${subject}`,`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
 `${summaryBound(start)} — ${summaryBound(end)}`,
 `Причина: ${draft.reason}`,`Получатели: ${guest}`,
 'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n');}
async function openOrganizer(h){
 const {$}=h;$('orgEvent').value=orgId;await $('orgLoad').onclick();take(h.calls,['orgInspect',key,orgId]);
 assert.equal(h.card().canCancel,true);assert.equal($('orgCancelBox').hidden,false);$('orgCancelBox').open=true;
 $('orgReason').value=draft.reason;
 assert.ok($('orgWarning').textWrites.length>0,'Открытие карточки вызывает renderWarning');
 assert.equal($('orgWarning').textContent,'');$('orgWarning').textWrites.length=0;
}

test('Отмена: say пишет в #status, #orgWarning не меняется, отдельное подтверждение отправляет токен один раз',async()=>{
 const h=await openPage(),{$}=h;
 // Перехватываем вход в настоящую страничную tell, не заменяя её запись в статус.
 h.ctx.tells=h.tells;
 vm.runInContext('const pageTell=tell; tell=text=>{tells.push(text);pageTell(text);};',h.ctx);
 await $('tabOrg').onclick();take(h.calls,['inspect'],['orgList',key],['occPending',key]);
 await openOrganizer(h);
 await $('send').onclick();take(h.calls);assert.deepEqual(h.submits,[]);
 h.tells.length=0;
 await $('orgCancel').onclick();take(h.calls,previewCall(h));
 assert.deepEqual(h.tells,['',summary()]);assert.equal($('status').textContent,summary());
 assert.equal($('reviewText').textContent,summary().split('\n').slice(1).join('\n'));
 assert.equal($('review').hidden,false);assert.equal($('controls').hidden,true);
 assert.deepEqual($('orgWarning').textWrites,[],'Предпросмотр не пишет в #orgWarning');
 assert.deepEqual(h.submits,[]);assert.deepEqual(h.writes(),[]);assert.deepEqual(h.saves,[]);
 await $('send').onclick();await $('send').onclick();
 take(h.calls,['meetConfirm','preview-1'],['orgList',key],['occPending',key]);
 assert.deepEqual(h.submits,[[key,orgId,'cancel',draft.reason]]);
 assert.deepEqual(h.writes(),['CreateItem']);assert.deepEqual(h.faults,[]);
 assert.equal($('review').hidden,true);assert.match($('status').textContent,/^Exchange принял отмену\./);
});

async function guardedPreview(org,missing){
 const h=harness({org,isolated:true,missingStatus:missing==='status',missingTell:missing==='tell'}),{$}=h;
 await openOrganizer(h);
 let failure;
 try{await $('orgCancel').onclick();}catch(e){failure=e;}
 take(h.calls,previewCall(h));assert.deepEqual(h.submits,[]);assert.deepEqual(h.writes(),[]);assert.deepEqual(h.saves,[]);
 assert.deepEqual($('orgWarning').textWrites,[]);assert.equal($('review').hidden,false);
 assert.equal(typeof h.ctx.tell,missing==='tell'?'undefined':'function');
 assert.equal($('status')===null,missing==='status');
 assert.equal(failure,undefined,`say без ${missing}: ${failure?.name}: ${failure?.message}`);
 assert.deepEqual(h.tells,[]);
}
for(const missing of ['tell','status'])test(`Предпросмотр отмены не падает без ${missing}`,()=>guardedPreview(organizerUI,missing));

function mutate(name,from,to){
 const original=source(name);assert.equal(original.split(from).length,2,`Один якорь мутации: ${name}`);
 return script(name,original.replace(from,to));
}
const addition="+(s.kind==='request'&&info.allDay!==true?'\\n"+note+"':'')";
test('Отрицательный контроль: удаление строки ловит проверка присутствия',async()=>{
 const h=await openPage({page:mutate('meetings',addition,'')});show(h,letter,false);
 assert.throws(()=>expectNote(h,1,required),
  {code:'ERR_ASSERTION',message:/Строка обязательна для письма/});
});
test('Отрицательный контроль: строку в календаре ловит проверка отсутствия',async()=>{
 const h=await openPage({page:mutate('meetings',"s.kind==='request'&&info.allDay!==true",'info.allDay!==true')});
 show(h,calendar,false);
 assert.throws(()=>expectNote(h,0,forbidden),
  {code:'ERR_ASSERTION',message:/Строка запрещена для календаря/});
});
test('Отрицательный контроль: незащищённый tell ломает обе проверки say',async()=>{
 const org=mutate('organizer-ui',"if($('status')&&typeof tell==='function')tell(text);",'tell(text);');
 await assert.rejects(guardedPreview(org,'tell'),{code:'ERR_ASSERTION',message:/say без tell: ReferenceError/});
 await assert.rejects(guardedPreview(org,'status'),{code:'ERR_ASSERTION',message:/say без status: TypeError/});
});
