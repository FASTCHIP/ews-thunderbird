'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const {join}=require('node:path');
const xpiDir=process.env.EWS_SERIES_XPI_DIR;
if(xpiDir!==undefined)assert.ok(xpiDir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const filename=name=>join(xpiDir??'xpi',name);
const source=name=>readFileSync(filename(name),'utf8');
const apiText=source('api.js'),marker='/* @ews:static-helpers */';
if(xpiDir!==undefined)assert.ok(!apiText.includes(marker),'В XPI ожидается собранный api.js');
const apiSource=xpiDir!==undefined?apiText:apiText.replace(marker,()=>[
 'zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller',
 'recurrence-exceptions','recurrence-master-view','organizer-controller','occurrence-controller'
].map(name=>source(name+'.js')).join('\n;\n'));
const html=source('meetings.html');
assert.match(html,/<script\s+src="organizer-ui\.js"[^>]*>[\s\S]*<script\s+src="meetings\.js"/);
const key='binding',owner='owner@example.invalid',guest='guest@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx',folder='calendar';
const row='series-occurrence',master='series-master',date='2030-07-01';
const start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`,oldSubject='Старая тема';
const draft={subject:'Новая тема',audience:'SendToNone'};
const previewButton='orgMasterPreviewBtn',confirmButton='orgMasterConfirmBtn';
const token='00112233-4455-4677-8899-aabbccddeeff';
const hash=value=>createHash('sha256').update(value).digest('hex');
const folderReads=['GetFolder','GetFolder'];
const inspectReads=[...folderReads,'GetItem','GetItem','GetItem','GetItem'];
const masterReads=[...folderReads,'GetItem'];
class ExtensionError extends Error{}

function page(){
 const nodes=new Map();
 const element=(attrs={})=>({value:attrs.value??'',textContent:'',hidden:Object.hasOwn(attrs,'hidden'),
  disabled:Object.hasOwn(attrs,'disabled'),dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},
  getAttribute(name){return attrs[name]??null;},setAttribute(name,value){attrs[name]=value;},
  removeAttribute(name){delete attrs[name];},addEventListener(){}});
 for(const [,raw] of html.matchAll(/<[a-z][\w-]*\b([^<>]*)>/gi)){
  const attrs=Object.fromEntries([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)]
   .map(([,name,value])=>[name,value??'']));
  if(attrs.id)nodes.set(attrs.id,element(attrs));
 }
 return {$:id=>nodes.get(id)??null,document:{createElement:()=>element()}};
}

// Только платформенный DOMParser подменён деревьями ответов; SOAP строит и разбирает аддон.
function exchange({m,t,soap}){
 const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
  getAttribute:name=>attrs[name]??null});
 const M=node(m),T=node(t),S=node(soap);
 const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
  M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])
 ])])])});
 const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
 const itemId=(id,ck)=>T('ItemId',[],{Id:id,ChangeKey:ck});
 let subject=oldSubject,ck='master-v1';
 return (op,body)=>{
  if(op==='GetFolder')return reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
  if(op==='GetItem'){
   const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(body)?.[1];
   assert.ok(id===row||id===master,`Неожиданный ItemId: ${id}`);
   const isMaster=id===master;
   const fields={Subject:isMaster?subject:oldSubject,Location:'Зал',Start:start,End:end,UID:'series-uid',
    CalendarItemType:isMaster?'RecurringMaster':'Occurrence',IsMeeting:'true',IsCancelled:'false',
    IsRecurring:'true',IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
   const series=isMaster?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
    T('NoEndRecurrence',[T('StartDate',date)])])]:[T('SeriesId',[],{Id:master}),T('RecurrenceId',start)];
   return reply(op,M('Items',[T('CalendarItem',[itemId(id,isMaster?ck:'occ-v1'),
    T('ParentFolderId',[],{Id:folder}),...Object.entries(fields).map(([name,value])=>T(name,value)),
    ...series,T('StartTimeZone',[],{Id:'UTC'}),T('Organizer',[mailbox(owner)]),
    T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify','true')])])]));
  }
  if(op==='UpdateItem'){
   assert.ok(body.includes(`<t:ItemId Id="${master}" ChangeKey="${ck}"/>`));
   const match=/<t:Subject>([^<]+)<\/t:Subject>/.exec(body);
   assert.ok(match,'В UpdateItem должна быть новая тема');
   subject=match[1];ck='master-v2';
   return reply(op,M('Items',[T('CalendarItem',[itemId(master,ck)])]),M('ConflictResults',[T('Count','0')]));
  }
  assert.fail(`Неожиданный SOAP: ${op}`);
 };
}

function setup(version){
 const {$,document}=page(),soap=[],fetches=[],writes=[],addonLog=[],calls=[],replies=new Map(),files=new Map();
 let uuids=0;
 const appinfo={version};
 const b={key,email:owner,hash:hash(owner),url:endpoint,auth:'system',ready:true,gen:1,c:{getProperty:()=>null},
  rows:[{id:row,itemType:'Occurrence',startTz:'UTC',a:start,title:oldSubject,
   organizer:{address:owner},guests:[{address:guest}]}]};
 const window={AbortController,TextEncoder,TextDecoder,async fetch(url,{method,headers,body}){
  const op=/<s:Body><m:(\w+)\b/.exec(body)?.[1];
  const id=String(fetches.push({op,body}));
  assert.equal(url,endpoint);
  assert.equal(method,'POST');
  assert.equal(headers.SOAPAction,`"${E.m}/${op}"`);
  replies.set(id,respond(op,body));
  let done=false;
  return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
   if(done)return {done:true};
   done=true;return {done:false,value:new TextEncoder().encode(id)};
  }})}};
 }};
 const env=vm.createContext({$,document,work:fn=>fn(),localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}},
  Date:class extends Date{static now(){return Date.parse('2030-06-30T00:00:00Z');}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
   ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
  Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
   wm:{getMostRecentWindow:()=>window},console:{logStringMessage:value=>addonLog.push(value)}},
  PathUtils:{join:(...parts)=>parts.join('/')},
  IOUtils:{exists:async path=>files.has(path),stat:async path=>({size:files.get(path).length}),
   readJSON:async path=>JSON.parse(files.get(path)),write:async(path,bytes)=>{
    writes.push(path);files.set(path,new TextDecoder().decode(bytes));
   }}});
 vm.runInContext(apiSource,env,{filename:filename('api.js')});
 const {Ews:E,OccurrenceController}=vm.runInContext('makeEwsRuntime()',env);
 const respond=exchange(E);
 const reader=Object.assign(new env.ewsReader(),{E,closed:false,initPromise:Promise.resolve(),
  bindings:new Map([[key,b]]),cacheDir:'synthetic-cache',cfg:{endpoint,domains:['example.invalid'],auth:b.auth}});
 const ctl=reader.meet=new OccurrenceController({binding:k=>reader.bindings.get(k),offline:()=>false,
  ownerStillMatches:()=>true,credentials:async()=>null,hash,uuid:()=>{uuids++;return token;},refresh(){},
  parser:()=>({parseFromString(id,type){assert.equal(type,'application/xml');return replies.get(id);}}),
  call:(binding,auth,op,body)=>{soap.push(op);return reader.call(binding,auth,op,body);},
  readJournal:binding=>reader.readJournal(binding),saveJournal:(...args)=>reader.saveJournal(...args)});
 const api=reader.getAPI({}).ewsReader;
 env.api=new Proxy(api,{get(target,name){
  const fn=target[name];
  if(typeof fn!=='function')return fn;
  return (...args)=>{calls.push([name,...structuredClone(args)]);return fn(...args);};
 }});
 const note=/^function externalNote\(v\)\{[\s\S]*?^\}$/m.exec(source('meetings.js'));
 assert.ok(note,'В meetings.js не найдена функция externalNote');
 env.knownDomains=null;
 vm.runInContext(note[0],env,{filename:filename('meetings.js')});
 vm.runInContext(source('organizer-ui.js'),env,{filename:filename('organizer-ui.js')});
 const ui=env.OrganizerUI;
 async function open(warning){
  $('writeWarning').textContent=warning;
  $('writeWarning').hidden=!warning;
  $('owner').value=key;$('orgPanel').hidden=false;
  ui.bind();await ui.list();
  const select=$('orgEvent');
  assert.deepEqual(select.children.map(n=>n.value),[row]);
  select.value=row;await select.onchange();await $('orgLoad').onclick();
  assert.equal($('orgDetail').hidden,false);
  assert.equal($('orgMasterEdit').hidden,false);
  $('orgMasterSubject').value=draft.subject;$('orgMasterAudience').value=draft.audience;
 }
 return {$,api,reader,ctl,appinfo,soap,fetches,writes,addonLog,calls,open,uuids:()=>uuids,
  click:id=>$(id).onclick(),clearTransport(){soap.length=0;fetches.length=0;}};
}

function assertTransport(h,ops){
 assert.deepEqual(h.soap,ops,'Операции SOAP до транспортного гейта');
 assert.deepEqual(h.fetches.map(r=>r.op),ops,'Операции fetch');
}

async function assertNoWrites(h){
 assert.deepEqual(h.writes,[],'Локальные записи, включая журнал отправки');
 assert.deepEqual(h.addonLog,[],'Диагностический журнал аддона');
 assert.deepEqual(Object.keys(await h.reader.readJournal(h.reader.bindings.get(key))),[]);
}

async function warningFor(h){
 // В этой версии публичный метод называется inspect(), а не info().
 const {writeWarning}=await h.api.inspect();
 assert.equal(writeWarning,h.reader.describe().writeWarning);
 assert.match(writeWarning,/^В Thunderbird 163 запись в Exchange отключена:/);
 return writeWarning;
}

const betaRejection=warning=>error=>{
 assert.ok(error instanceof ExtensionError);
 assert.equal(error.message,warning);
 return true;
};

test('TB163: кнопки правки мастера не вызывают API, SOAP или fetch',async()=>{
 const h=setup('163.0'),warning=await warningFor(h);
 await h.open(warning);
 assert.match(h.$('orgAbout').textContent,/^Мастер серии — только чтение/);
 assert.ok(h.$('orgWarning').textContent.includes(warning));
 assert.equal(h.$(previewButton).disabled,true);
 assert.equal(h.$(confirmButton).disabled,true);
 assertTransport(h,inspectReads);
 h.clearTransport();
 const before=h.calls.length;
 // Вызываем обработчики напрямую, чтобы проверка не зависела от блокировки клика в DOM.
 await h.click(previewButton);await h.click(confirmButton);
 assert.equal(h.$(confirmButton).hidden,true);
 assert.deepEqual(h.calls.slice(before),[]);
 assertTransport(h,[]);
 assert.equal(h.uuids(),0);
 assert.equal(h.ctl.previews.size,0);
 await assertNoWrites(h);
});

test('TB163: orgList и orgInspect читают серию независимо от запрета записи',async()=>{
 const h=setup('163.0');
 const list=await h.api.orgList(key);
 assert.deepEqual(Array.from(list.items,item=>[item.id,item.type]),[[row,'Occurrence']]);
 assertTransport(h,[]); // Список берётся из локального снимка.
 const card=await h.api.orgInspect(key,row);
 assert.equal(card.id,master);
 assert.equal(card.kind,'seriesReadOnly');
 assert.equal(card.subject,oldSubject);
 assert.equal(card.canChange,true,'Права на сервере есть; запрет должен исходить от версии клиента');
 assert.match(card.stamp,/^[a-f0-9]{64}$/);
 assertTransport(h,inspectReads);
 await assertNoWrites(h);
});

test('TB163: прямые preview и confirm отказывают до SOAP, токена и журнала',async t=>{
 const h=setup('163.0'),warning=await warningFor(h),rejectsBeta=betaRejection(warning);
 const {stamp}=await h.api.orgInspect(key,row);
 const codes=[],messages=[];
 const capture=error=>{codes.push(error.code);messages.push(error.message);return rejectsBeta(error);};
 assertTransport(h,inspectReads);
 h.clearTransport();
 await assert.rejects(h.api.orgMasterPreview(key,master,stamp,draft),capture);
 assert.equal(h.ctl.previews.size,0);
 assert.equal(h.uuids(),0);
 await assert.rejects(h.api.orgMasterConfirm(token),capture);
 assert.equal(h.ctl.previews.size,0);
 assert.equal(h.uuids(),0);
 assertTransport(h,[]);
 await assertNoWrites(h);
 await t.test('Оба отказа несут машинный код BETA_READONLY и прежний локализованный текст',()=>{
  // Факт api.js: meetCall добавляет error.code='BETA_READONLY'; message остаётся прежним, UI ловит e.message.
  assert.deepEqual(codes,['BETA_READONLY','BETA_READONLY']);
  assert.deepEqual(messages,[warning,warning]);
 });
});

test('TB163: даже действующий токен мастера не расходуется и ничего не отправляет',async()=>{
 const h=setup('140.0');
 const {stamp}=await h.api.orgInspect(key,row);
 const view=await h.api.orgMasterPreview(key,master,stamp,draft);
 const entry=h.ctl.previews.get(view.token);
 assert.equal(entry?.kind,'masterChange');
 h.appinfo.version='163.0';
 const rejectsBeta=betaRejection(await warningFor(h));
 assertTransport(h,[...inspectReads,...masterReads]);
 h.clearTransport();
 await assert.rejects(h.api.orgMasterConfirm(view.token),rejectsBeta);
 assert.equal(h.ctl.previews.size,1);
 assert.equal(h.ctl.previews.get(view.token),entry);
 assert.equal(h.uuids(),1);
 assertTransport(h,[]);
 await assertNoWrites(h);
});

test('TB140: тот же пользовательский путь отправляет ровно один UpdateItem',async()=>{
 const h=setup('140.0'),{writeWarning}=await h.api.inspect();
 assert.equal(writeWarning,'');
 const {stamp}=await h.api.orgInspect(key,row);
 await h.open(writeWarning);
 assert.equal(h.$(previewButton).disabled,false);
 assertTransport(h,[...inspectReads,...inspectReads]);
 h.clearTransport();
 const before=h.calls.length;
 await h.click(previewButton);
 assert.deepEqual(h.calls.slice(before),[['orgMasterPreview',key,master,stamp,draft]]);
 assertTransport(h,masterReads);
 assert.equal(h.ctl.previews.get(token)?.kind,'masterChange');
 assert.equal(h.$(confirmButton).hidden,false);
 assert.equal(h.$(confirmButton).disabled,false);
 await assertNoWrites(h);
 await h.click(confirmButton);
 assert.deepEqual(h.calls.slice(before).filter(([method])=>method==='orgMasterConfirm'),[['orgMasterConfirm',token]]);
 assertTransport(h,[...masterReads,...masterReads,'UpdateItem','GetItem',...inspectReads]);
 const [update]=h.fetches.filter(r=>r.op==='UpdateItem');
 assert.ok(update.body.includes(`SendMeetingInvitationsOrCancellations="${draft.audience}"`));
 assert.ok(update.body.includes(`<t:Subject>${draft.subject}</t:Subject>`));
 assert.match(h.$('orgMasterConfirmMessage').textContent,/подтверждено чтением Exchange/);
 assert.ok(h.$('orgAbout').textContent.includes(draft.subject));
 assert.ok(h.writes.some(path=>path.endsWith('.sendlog')),'Положительный контроль наблюдения за журналом');
});
