'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {setImmediate:settle}=require('node:timers/promises');
const {Script,createContext}=require('node:vm');

const read=name=>readFileSync(`xpi/${name}`,'utf8');
const scripts=names=>names.map(name=>new Script(read(`${name}.js`),{filename:`xpi/${name}.js`}));
const backend=scripts(['zones','core','recurrence','meeting-wire','planner-wire','roster-wire',
 'organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api']);
const frontend=scripts(['roster-ui','planner-ui','organizer-ui','meetings']);
const html=read('meetings.html');
const stable=['140.0','141.0'],beta=['163.0','164.0'];
const key='grid188',owner='owner@example.invalid',sender='sender@example.invalid';
const guest='guest@example.invalid',room='room@example.invalid',internetId='<grid188@example.invalid>';
const url='https://exchange.example.invalid/EWS/Exchange.asmx';
const mailId='grid188-request',eventId='grid188-event';
const mailSubject='Приглашение из письма',eventSubject='Встреча организатора',reason='Изменились планы';
const start='2030-07-01T13:00:00.000Z',end='2030-07-01T14:00:00.000Z';
const token='00112233-4455-4677-8899-aabbccddee01';
const actions=['accept','tentative','decline'];
const mailSource={kind:'request',internetId};
const note='Из письма: если встреча на весь день, без связанной записи календаря это не определить — сверьте дату в календаре.';
const notSent='Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const betaCode='BETA_READONLY',betaText=/^В Thunderbird 163 запись в Exchange отключена:/;
const calReads=[['GetFolder','calendar',''],['GetFolder','calendar',owner]];
const mailReads=[...calReads,['GetFolder','inbox',''],['GetFolder','inbox',owner],
 ['FindItem','inbox-folder','&lt;grid188@example.invalid&gt;'],['GetItem',mailId]];
const orgReads=[...calReads,['GetItem',eventId]];
class ExtensionError extends Error{}

function dom(){
 const nodes=new Map(),statusHistory=[];
 const get=id=>nodes.get(id)??null;
 const element=(tag,attrs=new Map())=>({tag,id:attrs.get('id'),dataset:{},children:[],parentElement:null,
  hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),open:attrs.has('open'),checked:attrs.has('checked'),value:attrs.get('value')??'',
  text:'',get textContent(){return this.text;},set textContent(value){
   this.text=value;if(this.id==='status')statusHistory.push(value);
  },
  getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,value),
  removeAttribute:name=>attrs.delete(name),addEventListener(){},focus(){},
  remove(){if(this.parentElement)this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;},
  append(...children){for(const child of children){child.remove();child.parentElement=this;this.children.push(child);}},
  before(child){const p=this.parentElement;child.remove();child.parentElement=p;p.children.splice(p.children.indexOf(this),0,child);},
  after(...children){const p=this.parentElement;let index=p.children.indexOf(this)+1;
   for(const child of children){child.remove();child.parentElement=p;p.children.splice(index++,0,child);}},
  replaceChildren(...children){for(const child of [...this.children])child.remove();this.append(...children);if(tag==='select')this.value='';},
  contains(node){return node===this||this.children.some(child=>child.contains(node));},
  querySelectorAll(tag){return descendants(this).filter(e=>e.tag===tag);},
  querySelector(tag){return this.querySelectorAll(tag)[0]??null;},
  get selectedOptions(){return this.children.filter(e=>e.tag==='option'&&e.value===this.value).slice(0,1);},
 });
 const descendants=node=>node.children.flatMap(child=>[child,...descendants(child)]);
 const stack=[],voids=new Set(['link','meta','input','br','hr','img']);
 const document={getElementById:get,createElement:tag=>element(tag),querySelectorAll(selector){
  if(selector==='button')return this.body.querySelectorAll('button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return descendants(get('controls')).filter(e=>['input','select','textarea'].includes(e.tag));
 }};
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)){
  if(close){assert.equal(stack.pop()?.tag,tag);continue;}
  const attrs=new Map([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  const node=element(tag,attrs);
  stack.at(-1)?.append(node);
  if(tag==='body')document.body=node;
  if(node.id)nodes.set(node.id,node);
  if(!voids.has(tag))stack.push(node);
 }
 assert.deepEqual(stack,[]);
 return {get,document,statusHistory};
}

function describe(op,body){
 const attr=pattern=>pattern.exec(body)?.[1];
 if(op==='GetFolder')return [op,attr(/<t:DistinguishedFolderId Id="([^"]+)"/),attr(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)||''];
 if(op==='FindItem')return [op,attr(/<m:ParentFolderIds><t:FolderId Id="([^"]+)"/),attr(/<t:Constant Value="([^"]+)"/)];
 if(op==='GetItem')return [op,attr(/<m:ItemIds><t:ItemId Id="([^"]+)"/)];
 return [op];
}

// Синтетический DOM ответа вместо DOMParser Thunderbird; SOAP и разбор полей принадлежат xpi/.
function exchange({t,m,soap}){
 const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
  getAttribute:name=>attrs[name]??null});
 const T=node(t),M=node(m),S=node(soap);
 const reply=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(`${op}Response`,[
  M('ResponseMessages',[M(`${op}ResponseMessage`,[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])])])])});
 const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
 const attendee=email=>T('Attendee',[mailbox(email)]);
 const itemId=id=>T('ItemId',[],{Id:id,ChangeKey:`${id}-ck`});
 const fields=(id,folder,subject,organizer)=>[itemId(id),T('ParentFolderId',[],{Id:folder}),T('Subject',subject),
  T('UID',`${id}-uid`),T('Start',start),T('End',end),T('CalendarItemType','Single'),T('IsMeeting','true'),
  T('IsCancelled','false'),T('Organizer',[mailbox(organizer)])];
 const request=T('MeetingRequest',[
  ...fields(mailId,'inbox-folder',mailSubject,sender),T('RequiredAttendees',[attendee(owner)]),
  T('ResponseObjects',['AcceptItem','TentativelyAcceptItem','DeclineItem','ProposeNewTime'].map(name=>T(name))),
  T('MyResponseType','NoResponseReceived'),T('HasBeenProcessed','false'),T('InternetMessageId',internetId),
 ]); // Нет ни связанной записи, ни признака IsAllDayEvent.
 const event=T('CalendarItem',[
  ...fields(eventId,'calendar-folder',eventSubject,owner),T('RequiredAttendees',[attendee(guest)]),T('Resources',[attendee(room)]),
  T('ResponseObjects',[T('CancelCalendarItem')]),T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
  T('MyResponseType','Organizer'),T('IsRecurring','false'),T('IsAllDayEvent','false'),T('MeetingRequestWasSent','true'),
 ]);
 return (op,body)=>{
  const [,id,arg]=describe(op,body);
  switch(op){
   case 'GetFolder':
    assert.ok(['calendar','inbox'].includes(id));assert.ok(['',owner].includes(arg));
    return reply(op,M('Folders',[T(id==='calendar'?'CalendarFolder':'Folder',[T('FolderId',[],{Id:`${id}-folder`})])]));
   case 'FindItem':
    assert.equal(id,'inbox-folder');assert.equal(arg,'&lt;grid188@example.invalid&gt;');
    assert.ok(body.includes('FieldURI="message:InternetMessageId"'));
    return reply(op,M('RootFolder',[T('Items',[T('MeetingRequest',[itemId(mailId)])])],{IncludesLastItemInRange:'true'}));
   case 'GetItem':
    assert.ok([mailId,eventId].includes(id));
    return reply(op,M('Items',[id===mailId?request:event]));
   default:assert.fail(`Неожиданный запрос EWS: ${op}`);
  }
 };
}

function boot(version){
 const appinfo={version},requests=[],posts=[],fixtureErrors=[],calls=[],dispatches=[],issued=[],journalWrites=[];
 const events=new Map(),responses=new Map();
 const window={AbortController,TextDecoder,async fetch(target,{headers,body}){
  const op=headers.SOAPAction?.match(/\/(\w+)"$/)?.[1];
  posts.push({op,body});
  try{
   assert.equal(target,url);assert.equal(headers.SOAPAction,`"${ctx.Ews.m}/${op}"`);
   const response=String(posts.length);
   responses.set(response,respond(op,body));
   let sent=false;
   return {ok:true,headers:{get:()=>null},body:{getReader:()=>({async read(){
    if(sent)return {done:true};sent=true;return {done:false,value:new TextEncoder().encode(response)};
   }})}};
  }catch(e){fixtureErrors.push(e);throw e;}
 }};
 const ctx=createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
  ExtensionCommon:{ExtensionAPI:class{},EventManager:class{
   constructor({name}){this.name=name;}
   api(){const event={addListener(){},removeListener(){},hasListener(){}};
    assert.ok(!events.has(this.name));events.set(this.name,event);return event;}
  }},setTimeout,clearTimeout})},Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
  wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}}}});
 for(const script of backend)script.runInContext(ctx);
 const respond=exchange(ctx.Ews);
 const binding={key,email:owner,url,ready:true,gen:1,hash:key,c:{getProperty:()=>false},
  rows:[{id:eventId,title:eventSubject,a:start,itemType:'Single',organizer:{address:owner},guests:[{address:guest}]}]};
 // Имитируем уже запущенное расширение. Ни профиля, ни сети, ни почты.
 const api=Object.assign(new ctx.ewsReader(),{E:ctx.Ews,closed:false,initPromise:Promise.resolve(),
  cfg:{endpoint:url,domains:[],auth:'integrated'},bindings:new Map([[key,binding]]),readJournal:async()=>({})});
 const originalCall=api.call.bind(api);
 api.call=(b,auth,op,body)=>{requests.push({op,body});return originalCall(b,auth,op,body);};
 const ctl=api.meet=new ctx.OccurrenceController({binding:k=>api.bindings.get(k),forAccount:a=>a===key?binding:null,
  offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
  hash:v=>createHash('sha256').update(v).digest('hex'),uuid:()=>{issued.push(token);return token;},
  readJournal:async()=>({}),saveJournal:async(...args)=>{journalWrites.push(args);},
  parser:()=>({parseFromString(response,mime){assert.equal(mime,'application/xml');return responses.get(response);}}),
  call:(...args)=>api.call(...args)});
 for(const method of ['previewReply','orgPreview','confirm']){
  const original=ctl[method].bind(ctl);
  ctl[method]=(...args)=>{dispatches.push(method);return original(...args);};
 }
 const reader=api.getAPI({}).ewsReader;
 const pageApi=Object.fromEntries(Object.entries(reader).map(([name,value])=>[name,typeof value!=='function'?value:async(...args)=>{
  const call={name,args:structuredClone(args)};calls.push(call);
  try{const result=await value(...args);call.result=structuredClone(result);return result;}
  catch(e){call.error=e;throw e;}
 }]));
 return {appinfo,reader,pageApi,events,ctl,calls,dispatches,requests,posts,issued,fixtureErrors,journalWrites};
}

async function open(version,mail){
 const h={...boot(version),...dom()},messages=[];
 const ctx=createContext({document:h.document,location:{hash:mail?'#mail-grid188':''},
  browser:{ewsReader:h.pageApi,runtime:{async sendMessage(message){
   messages.push(structuredClone(message));return {account:key,header:internetId};
  }}}});
 for(const script of frontend)script.runInContext(ctx);
 await settle();
 const $=h.get;
 if(mail){
  assert.deepEqual(messages,[{type:'exchange-mail-context',key:'grid188'}]);
  assert.deepEqual(h.calls.map(c=>c.name),['inspect','meetMail']);
  assert.deepEqual(h.calls[1].args,[key,internetId]);
  assert.deepEqual(h.calls[1].result?.source,mailSource);
  assert.equal(Object.hasOwn(h.calls[1].result.info,'allDay'),false);
  assert.equal($('replyPanel').hidden,false);
  const offsets=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
  function local(value){
   const date=new Date(value),name=offsets.formatToParts(date).find(p=>p.type==='timeZoneName').value;
   return `${date.toLocaleString()} ${name==='GMT'?'UTC+00:00':name.replace(/^GMT/,'UTC')}`;
  }
  assert.deepEqual($('details').textContent.split('\n'),[mailSubject,`Организатор: ${sender}`,
   `${local(start)} — ${local(end)} (часовой пояс компьютера: ${offsets.resolvedOptions().timeZone})`,`Отвечает: ${owner}`,note]);
  assert.deepEqual($('verbs').children.map(b=>b.dataset.action),actions);
 }else{
  await $('tabOrg').onclick();
  assert.ok($('orgEvent').children.some(e=>e.value===eventId));
  $('orgEvent').value=eventId;
  await $('orgEvent').onchange();
  await $('orgLoad').onclick();
  assert.equal($('orgDetail').hidden,false);
  assert.equal($('orgCancelBox').hidden,beta.includes(version));
  if(!$('orgCancelBox').hidden){$('orgCancelBox').open=true;$('orgReason').value=reason;}
  const card=h.calls.find(c=>c.name==='orgInspect')?.result;
  assert.equal(card?.canCancel,true);
  h.stamp=card.stamp;
  assert.deepEqual(messages,[]);
 }
 assert.equal($('status').textContent,'');
 assert.equal($('review').hidden,true);
 expectIO(h,0,mail?mailReads:orgReads);
 expectTokens(h,0);
 return h;
}

function expectIO(h,from,expected){
 // Отдельно проверяем вызовы api.call до транспортного фильтра и запросы, дошедшие до fetch.
 assert.deepEqual(h.requests.slice(from).map(({op,body})=>describe(op,body)),expected);
 assert.deepEqual(h.posts,h.requests);
 assert.deepEqual(h.fixtureErrors,[]);
 assert.deepEqual(h.journalWrites,[]);
}
function expectTokens(h,count){
 assert.deepEqual(h.issued,count?[token]:[]);
 assert.deepEqual([...h.ctl.previews.keys()],count?[token]:[]);
}
function expectNoReview(h){
 assert.equal(h.get('review').hidden,true);
 assert.equal(h.get('reviewText').textContent,'');
 assert.ok(h.statusHistory.every(text=>!text.includes('Ничего не отправлено')));
}
function snapshot(h){return {io:h.requests.length,calls:h.calls.length,dispatch:h.dispatches.length};}
function button(h,action){return action?h.get('verbs').children.find(b=>b.dataset.action===action):h.get('orgCancel');}
function expectedPreview(h,action){return action?['meetReply',[key,mailSource,action,undefined,undefined]]:
 ['orgPreview',[key,eventId,h.stamp,'cancel',{reason},{}]];}
async function expectBetaPreview(h,action){
 const before=snapshot(h),trigger=button(h,action);
 assert.equal(trigger.disabled,false,'Открытая ранее форма должна дойти до публичного API');
 await trigger.onclick();
 const calls=h.calls.slice(before.calls);
 assert.deepEqual(calls.map(c=>[c.name,c.args]),[expectedPreview(h,action)]);
 const error=calls[0].error;
 assert.equal(error?.code,betaCode,'Публичный предпросмотр должен отклоняться с BETA_READONLY');
 assert.ok(error instanceof ExtensionError);
 assert.match(error.message,betaText);
 assert.equal(h.get('status').textContent,error.message);
 assert.deepEqual(h.dispatches.slice(before.dispatch),[]);
 expectIO(h,before.io,[]);
 expectTokens(h,0);
 expectNoReview(h);
}
function expectPreview(h,before,action){
 const calls=h.calls.slice(before.calls);
 assert.deepEqual(calls.map(c=>[c.name,c.args]),[expectedPreview(h,action)]);
 assert.equal(calls[0].error,undefined);
 assert.equal(calls[0].result.token,token);
 assert.deepEqual(h.dispatches.slice(before.dispatch),[action?'previewReply':'orgPreview']);
 expectIO(h,before.io,action?mailReads:orgReads);
 expectTokens(h,1);
 assert.equal(h.get('review').hidden,false);
 const summary=h.get('reviewText').textContent;
 if(action){
  assert.match(summary,/^Ответ: Принять$/m);
 }else{
  assert.match(summary,/^Отмена встречи для всех участников\n/);
  assert.ok(summary.includes(`\nПричина: ${reason}\nПолучатели: ${guest}, ${room}\nРесурсы: ${room}`));
  assert.equal(h.get('status').textContent,`${notSent}\n${summary}`);
 }
}

for(const version of beta)for(const mail of [true,false]){
 test(`TB${version}: ${mail?'приглашение из письма':'отмена организатора'} — только чтение на обоих рубежах`,async()=>{
  const fresh=await open(version,mail),before=snapshot(fresh);
  const variants=mail?actions:[null];
  assert.equal(fresh.get('writeWarning').hidden,false);
  assert.match(fresh.get('writeWarning').textContent,betaText);
  for(const action of variants){
   const trigger=button(fresh,action);
   assert.equal(trigger.disabled,true);
   assert.equal(trigger.getAttribute('aria-disabled'),'true');
   await trigger.onclick(); // Даже прямой вызов обработчика не пересекает UI-барьер.
  }
  assert.deepEqual(snapshot(fresh),before);
  expectIO(fresh,before.io,[]);
  expectTokens(fresh,0);
  expectNoReview(fresh);

  // Уже открытая форма ещё не знает о новом режиме: её запрос должен остановить реальный API.
  const stale=await open('140.0',mail);
  stale.appinfo.version=version;
  for(const action of variants)await expectBetaPreview(stale,action);
  if(mail){
   const before=snapshot(stale);
   const proposal={start:'2030-07-01T15:00:00.000Z',end:'2030-07-01T16:00:00.000Z',comment:''};
   const refusal={name:'Error',code:betaCode,message:betaText};
   await assert.rejects(()=>stale.reader.meetReply(key,mailSource,'accept',proposal),refusal);
   await assert.rejects(()=>stale.reader.meetConfirm(token),refusal);
   assert.deepEqual(snapshot(stale),before);
   expectIO(stale,before.io,[]);
   expectTokens(stale,0);
  }
 });
}

for(const version of stable)for(const mail of [true,false]){
 test(`TB${version}: ${mail?'карточка и ответ на приглашение':'сводка отмены'} — прежний предпросмотр без записи`,async()=>{
  const h=await open(version,mail),action=mail?'accept':null,before=snapshot(h);
  assert.equal(button(h,action).disabled,false);
  await button(h,action).onclick();
  expectPreview(h,before,action);
 });
}

test('Публичные методы и события всех четырёх версий совпадают со схемой',()=>{
 const {functions,events}=JSON.parse(read('schema.json')).find(ns=>ns.namespace==='ewsReader');
 const methods=functions.map(f=>f.name).sort(),eventNames=events.map(e=>e.name).sort();
 assert.equal(methods.length,106,'С учётом адресного поиска, проверки, обзора, подтверждения, отзыва и сверки после переноса с темой или местом, изменения темы, места и времени, переноса и сверки дат личного события, изменения и сверки занятости, изменения и сверки напоминания, изменения и сверки конфиденциальности, изменения и сверки категорий, совместного изменения и сверки темы и места, сверки, обзора и отзыва обзора описания и сверки темы, места и времени, списка неподтверждённых правок и проверки права, предпросмотра, подтверждения и сверки удаления');
 assert.deepEqual(eventNames,['onBindingsChanged']);
 for(const version of [...stable,...beta]){
  const {reader,events}=boot(version),keys=Reflect.ownKeys(reader);
  assert.deepEqual(keys.filter(name=>typeof reader[name]==='function').sort(),methods);
  assert.deepEqual(keys.filter(name=>typeof reader[name]!=='function').sort(),eventNames);
  assert.deepEqual([...events.keys()].sort(),eventNames.map(name=>`ewsReader.${name}`));
  for(const name of eventNames)assert.equal(reader[name],events.get(`ewsReader.${name}`));
 }
});

test('Негативный контроль: подмена версии на 140 в памяти краснит оба утверждения о BETA_READONLY',async()=>{
 for(const version of beta)for(const mail of [true,false]){
  const h=await open('140.0',mail),action=mail?'accept':null;
  h.appinfo.version=version;
  await expectBetaPreview(h,action);
  const before=snapshot(h);
  h.appinfo.version='140.0';
  await assert.rejects(()=>expectBetaPreview(h,action),{
   code:'ERR_ASSERTION',expected:betaCode,actual:undefined,
   message:/^Публичный предпросмотр должен отклоняться с BETA_READONLY/,
  });
  expectPreview(h,before,action);
 }
});
