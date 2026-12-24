'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const organizer=readFileSync('xpi/organizer-ui.js','utf8');
const page=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const backend=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api']
 .map(name=>{const filename=`xpi/${name}.js`;return new vm.Script(readFileSync(filename,'utf8'),{filename});});
const owner='owner@example.invalid',other='other@example.invalid',guest='guest@example.invalid';
const id='single',folder='calendar',subject='Планёрка',reason='Изменились планы';
const start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z',token='cancel-token-1';
const announcement='Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.';
const stale='Организатор или Exchange изменил встречу. Откройте её заново.';
const navigation=[...['tabNew','tabPersonal','tabOrg','tabReply'].map(id=>[id,'onclick']),['owner','onchange']];
const reads=['GetFolder','GetFolder','GetItem'];
const statusOrder='Первая очистка #status должна видеть закрытый #review без токена';
const repeatCount='Повторная отмена не должна вызывать второй предпросмотр';
const resetCloses='reset() должен скрыть #review и снять pending';

function dom(){
 const nodes=new Map(),updates=[],$=id=>nodes.get(id)??null;
 let snapshot=()=>({});
 function element(tag,attrs={}){
  let text='';
  return {tag,id:attrs.id,dataset:{},hidden:'hidden' in attrs,disabled:'disabled' in attrs,
   open:'open' in attrs,checked:'checked' in attrs,value:attrs.value??'',children:[],parentElement:null,
   get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);},
   get tBodies(){return this.children.filter(n=>n.tag==='tbody');},
   getAttribute:name=>attrs[name]??null,setAttribute:(name,value)=>{attrs[name]=value;},
   removeAttribute:name=>{delete attrs[name];},addEventListener(){},
   contains(node){return this===node||this.children.some(child=>child.contains(node));},
   detach(){const p=this.parentElement;if(p)p.children.splice(p.children.indexOf(this),1);this.parentElement=null;},
   insert(node,index){node.detach();node.parentElement=this;this.children.splice(index,0,node);},
   append(...children){for(const node of children)this.insert(node,this.children.length);},
   replaceChildren(...children){for(const node of [...this.children])node.detach();this.append(...children);},
   before(node){const p=this.parentElement;node.detach();p.insert(node,p.children.indexOf(this));},
   after(node){const p=this.parentElement;node.detach();p.insert(node,p.children.indexOf(this)+1);},
   get textContent(){return text;},set textContent(value){
    text=value;
    if(this.id==='status'||this.id==='reviewText')updates.push({id:this.id,text:value,...snapshot()});
   }};
 }
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  return [...nodes.values()].filter(n=>selector==='button'?n.tag==='button':
   ['input','select','textarea'].includes(n.tag)&&$('controls').contains(n));
 }};
 const stack=[],voids=new Set(['link','meta','input','br','hr','img']);
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)){
  if(close){assert.equal(stack.pop()?.tag,tag);continue;}
  const attrs=Object.fromEntries([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const node=element(tag,attrs);stack.at(-1)?.append(node);
  if(tag==='body')document.body=node;
  if(node.id)nodes.set(node.id,node);
  if(!voids.has(tag))stack.push(node);
 }
 assert.deepEqual(stack,[]);
 return {$,document,updates,observe:fn=>{snapshot=fn;},remove(id){$(id).detach();nodes.delete(id);}};
}

function fixtureBackend(){
 const ctx=vm.createContext({URL,Intl,Services:{appinfo:{version:'162.0'},
  vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage(){}}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
   ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
 for(const script of backend)script.runInContext(ctx);
 const calls=[],soap=[],saves=[],docs=new Map(),journals=new Map();
 const bindings=new Map([owner,other].map(key=>[key,{key,email:key,hash:key,ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id,title:subject,a:start,organizer:{address:key},guests:[{address:guest}]}]}]));
 const meeting={ck:'ck1',cancelled:false};
 const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
 const {Ews,OccurrenceController,OrganizerController,ewsReader}=ctx;
 const M=node(Ews.m),T=node(Ews.t),S=node(Ews.soap);
 const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
 const itemId=()=>T('ItemId',[],{Id:id,ChangeKey:meeting.ck});
 const reply=(op,data)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
  M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'})])
 ])])])});
 let tokens=0,stamp;
 const ctl=new OccurrenceController({binding:k=>bindings.get(k),offline:()=>false,ownerStillMatches:()=>true,
  session:()=> 'grid189',credentials:async()=>null,parser:()=>({parseFromString:k=>docs.get(k)}),refresh(){},
  hash:v=>createHash('sha256').update(v).digest('hex'),uuid:()=>`cancel-token-${++tokens}`,
  readJournal:async b=>structuredClone(journals.get(b.key)??{}),
  saveJournal:async(b,next)=>{journals.set(b.key,structuredClone(next));saves.push(b.key);},
  async call(b,auth,op,body){
   assert.equal(b,bindings.get(b.key));assert.equal(auth,null);
   const k=String(soap.push({op,body}));
   let data;
   if(op==='GetFolder')data=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]);
   else if(op==='GetItem')data=M('Items',[T('CalendarItem',[
    itemId(),T('ParentFolderId',[],{Id:folder}),T('UID','single-uid'),T('Subject',subject),T('Location','Зал'),
    T('Start',start),T('End',end),T('CalendarItemType','Single'),T('IsRecurring','false'),T('IsAllDayEvent','false'),
    T('IsMeeting','true'),T('IsCancelled',String(meeting.cancelled)),T('MeetingRequestWasSent','true'),
    T('MyResponseType','Organizer'),T('Organizer',[mailbox(b.email)]),
    T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
    T('ResponseObjects',[T('CancelCalendarItem')])
   ])]);
   else if(op==='CreateItem'){
    meeting.cancelled=true;meeting.ck='ck2';data=M('Items',[T('CancelCalendarItem',[itemId()])]);
   }else assert.fail(`Неожиданный SOAP: ${op}`);
   docs.set(k,reply(op,data));return k;
  }});
 const orgSubmit=OrganizerController.prototype.orgSubmit;
 ctl.orgSubmit=function(p){
  calls.push(['OrganizerController.orgSubmit',p.key,p.id,p.stamp,p.kind,p.note]);
  return orgSubmit.call(this,p);
 };
 // Браузерный старт и список подключённых ящиков подставлены, операции организатора идут через настоящее API.
 const api=Object.assign(new ewsReader(),{meet:ctl,initPromise:Promise.resolve(),
  inspectCalendars:()=>({calendars:[...bindings.keys()].map(key=>({key,mail:key}))})}).getAPI({}).ewsReader;
 const browser={ewsReader:new Proxy(api,{get(target,name){
  const fn=target[name];
  assert.equal(typeof fn,'function',`Неожиданный вызов API: ${String(name)}`);
  return async (...args)=>{
   calls.push([name,...structuredClone(args)]);
   const result=await fn(...args);
   if(name==='orgInspect')stamp=result.stamp;
   return result;
  };
 }})};
 return {browser,ctl,calls,soap,saves,meeting,stamp:()=>stamp,
  counts:()=>[calls.filter(([n])=>n==='orgPreview').length,
   calls.filter(([n])=>n==='OrganizerController.orgSubmit').length,soap.filter(({op})=>op==='CreateItem').length]};
}

const setup=[['inspect'],['orgList',owner],['occPending',owner],['orgInspect',owner,id]];
const previewArgs=(h,note)=>['orgPreview',owner,id,h.stamp(),'cancel',{reason:note},{}];
async function fixture(ui=organizer){
 const h={...dom(),...fixtureBackend()},{$}=h;
 const ctx=vm.createContext({browser:h.browser,document:h.document,location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false},
  PlannerUI:{bind(){},clearResults(){},setEdit(){},wallState:()=>null}});
 vm.runInContext(ui,ctx,{filename:'xpi/organizer-ui.js'});
 const realBind=ctx.OrganizerUI.bind;
 let originals,bound,binds=0;
 const handlers=()=>navigation.map(([id,event])=>$(id)[event]);
 ctx.OrganizerUI.bind=function(...args){
  binds++;originals=handlers();
  const result=realBind.apply(this,args);
  bound=handlers();return result;
 };
 page.runInContext(ctx);
 const readPending=vm.runInContext('()=>pending?.token??null',ctx);
 const snapshot=()=>({hidden:$('review').hidden,token:readPending()});
 h.observe(snapshot);
 await new Promise(resolve=>setImmediate(resolve));
 $('owner').value=owner;
 await $('tabOrg').onclick();
 $('orgEvent').value=id;
 await $('orgEvent').onchange();
 await $('orgLoad').onclick();
 assert.equal($('orgCancelBox').hidden,false);
 $('orgCancelBox').open=true;
 assert.deepEqual(h.calls,setup);
 assert.match(h.stamp(),/^[a-f0-9]{64}$/);
 return Object.assign(h,{ctx,binds,originals,bound,handlers,snapshot});
}

async function openReview(h,note=reason){
 const {$}=h;
 $('orgReason').value=note;
 await $('orgCancel').onclick();
 assert.deepEqual(h.snapshot(),{hidden:false,token});
 assert.deepEqual(h.calls,[...setup,previewArgs(h,note)]);
 assert.deepEqual(h.soap.map(r=>r.op),[...reads,...reads]);
 assert.deepEqual(h.counts(),[1,0,0]);
 assert.deepEqual(h.saves,[]);
 assert.equal($('send').textContent,'Отменить встречу и уведомить всех');
}

function checkClear(updates){
 const first=updates.find(e=>e.id==='status'&&e.text==='');
 assert.deepEqual(first&&[first.hidden,first.token],[true,null],statusOrder);
}

async function checkNavigation(via,ui){
 const h=await fixture(ui),{$}=h;
 await openReview(h);
 const offset=h.updates.length,send=$('send').onclick;
 // Вызываем DOM-обработчики напрямую: #controls скрыт, owner заблокирован, пока pending открыт.
 if(via==='owner'){
  assert.equal($('owner').disabled,true);
  $('owner').value=other;
  await $('owner').onchange();
 }else if(via==='tab')await $('tabNew').onclick();
 else{
  h.ctx.OrganizerUI.reset();
  assert.deepEqual(h.snapshot(),{hidden:true,token:null},resetCloses);
 }
 checkClear(h.updates.slice(offset));
 assert.deepEqual(h.snapshot(),{hidden:true,token:null});
 assert.equal($('reviewText').textContent,'');
 assert.equal($('status').textContent,'');
 if(via!=='reset'){
  // Токен уже отозван, но неотправленная причина всё ещё принадлежит исходному ящику.
  assert.equal($('switchNotice').hidden,false);
  assert.equal($('orgPanel').hidden,false);assert.equal($('owner').value,owner);
  assert.equal($('orgReason').value,reason);
  assert.deepEqual(h.calls,[...setup,previewArgs(h,reason)]);
  await $('switchConfirm').onclick();
  assert.equal($('switchNotice').hidden,true);assert.equal($('orgReason').value,'');
  assert.deepEqual(h.snapshot(),{hidden:true,token:null});
 }
 if(via==='tab')assert.equal($('newForm').hidden,false);
 if(via==='owner'){
  assert.equal($('owner').value,other);
  assert.equal($('orgPanel').hidden,false);
 }
 await send.call($('send'));
 assert.deepEqual(h.calls,[...setup,previewArgs(h,reason),...(via==='owner'?
  [['inspect'],['inspect'],['orgList',other],['occPending',other]]:[])]);
 assert.deepEqual(h.counts(),[1,0,0]);
 assert.deepEqual(h.saves,[]);
 // Отзывается доступ из страницы, а не запись TTL в карте контроллера.
 assert.equal(h.ctl.previews.has(token),true);
}

async function checkRepeat(ui){
 const h=await fixture(ui),{$}=h;
 await openReview(h);
 const offset=h.updates.length,summary=$('reviewText').textContent,status=$('status').textContent;
 await $('orgCancel').onclick();
 assert.deepEqual(h.counts(),[1,0,0],repeatCount);
 assert.deepEqual(h.calls,[...setup,previewArgs(h,reason)]);
 assert.deepEqual(h.updates.slice(offset),[]);
 assert.equal($('reviewText').textContent,summary);
 assert.equal($('status').textContent,status);
 assert.deepEqual(h.snapshot(),{hidden:false,token});
 assert.deepEqual(h.saves,[]);
 return h;
}

test('HTML и настоящий bind: обработчики meetings.js уже стоят и заменяются обёртками',async()=>{
 const scripts=[...html.matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(scripts.slice(-3),['organizer-ui.js','personal-file-panel.js','meetings.js']);
 const h=await fixture();
 assert.equal(h.binds,1);
 for(const [[id,event],i] of navigation.map((pair,i)=>[pair,i])){
  assert.equal(typeof h.originals[i],'function',`${id}.${event} до bind`);
  assert.equal(typeof h.bound[i],'function',`${id}.${event} после bind`);
  assert.notEqual(h.bound[i],h.originals[i],`${id}.${event} должен быть обёрткой`);
  assert.equal(h.handlers()[i],h.bound[i],`${id}.${event} не должен быть перезаписан`);
 }
});
for(const via of ['tab','owner','reset'])test(`${via}: сначала закрытие и снятие pending, затем очистка статуса`,()=>checkNavigation(via));

test('Повтор отмены не даёт сводку; только явное подтверждение вызывает orgSubmit и CreateItem',async()=>{
 const h=await checkRepeat(),{$}=h;
 await $('send').onclick();
 await $('send').onclick();
 assert.deepEqual(h.calls,[...setup,previewArgs(h,reason),['meetConfirm',token],
  ['OrganizerController.orgSubmit',owner,id,h.stamp(),'cancel',reason],['orgList',owner],['occPending',owner]]);
 assert.deepEqual(h.counts(),[1,1,1]);
 assert.deepEqual(h.soap.map(r=>r.op),[...reads,...reads,...reads,'CreateItem','GetItem']);
 assert.match(h.soap.find(r=>r.op==='CreateItem').body,/<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:CancelCalendarItem>/);
 assert.deepEqual(h.snapshot(),{hidden:true,token:null});
 assert.match($('status').textContent,/^Exchange принял отмену\./);
 assert.equal(h.ctl.previews.has(token),false);
});

test('Ошибка предпросмотра остаётся в статусе без объявления отмены',async()=>{
 const h=await fixture(),{$}=h;
 h.meeting.ck='чужая-версия';
 const offset=h.updates.length;
 $('orgReason').value=reason;
 await $('orgCancel').onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.updates.slice(offset),[
  {id:'status',text:'',hidden:true,token:null},{id:'status',text:stale,hidden:true,token:null}
 ]);
 assert.equal($('status').textContent,stale);
 assert.deepEqual(h.snapshot(),{hidden:true,token:null});
 await $('send').onclick();
 assert.deepEqual(h.calls,[...setup,previewArgs(h,reason)]);
 assert.deepEqual(h.counts(),[1,0,0]);
 assert.deepEqual(h.saves,[]);
});

test('Пустая причина: #reviewText и #status содержат одинаковую полную сводку',async()=>{
 const h=await fixture(),{$}=h;
 await openReview(h,'');
 const summary=$('reviewText').textContent;
 assert.equal(summary,$('status').textContent);
 assert.ok(summary.startsWith(`${announcement}\nОтмена встречи для всех участников\n`));
 assert.ok(summary.endsWith(`\nПричина: не указана\nПолучатели: ${guest}\nВнешние адреса: статус неизвестен (список доменов организации не задан).`));
});

for(const [noTell,noStatus] of [[true,false],[false,true],[true,true]]){
 test(`say: предпросмотр завершается при tell=${!noTell}, #status=${!noStatus}`,async()=>{
  const h=await fixture(),{$}=h;
  $('orgReason').value=reason;
  const ready=$('orgCancel').onclick();
  // work() уже начал асинхронный API-вызов; убираем зависимости до рендера сводки.
  assert.deepEqual(h.calls,[...setup,previewArgs(h,reason)]);
  assert.deepEqual(h.snapshot(),{hidden:true,token:null});
  const offset=h.updates.length;
  if(noTell)vm.runInContext('tell=undefined',h.ctx);
  if(noStatus)h.remove('status');
  await ready;
  assert.deepEqual(h.snapshot(),{hidden:false,token});
  assert.match($('reviewText').textContent,/^Отмена встречи для всех участников\n/);
  assert.equal($('send').textContent,'Отменить встречу и уведомить всех');
  assert.deepEqual(h.updates.slice(offset).map(e=>e.id),['reviewText']);
  assert.deepEqual(h.calls,[...setup,previewArgs(h,reason)]);
  assert.deepEqual(h.counts(),[1,0,0]);
 });
}

function replaceOnce(source,anchor,replacement){
 assert.equal(source.split(anchor).length,2,'Мутация должна изменить ровно одно место');
 return source.replace(anchor,()=>replacement);
}
function assertion(message,actual,expected){
 return e=>{
  assert.equal(e.code,'ERR_ASSERTION');
  assert.equal(e.message.split('\n')[0],message);
  assert.deepEqual(e.actual,actual);assert.deepEqual(e.expected,expected);
  return true;
 };
}

test('Контроль: без beforeNavigation первая очистка на вкладке и ящике видит старый токен',async()=>{
 const ui=replaceOnce(organizer,
  "  for(const id of ['tabNew','tabPersonal','tabOrg','tabReply','orgLoad','orgRefresh'])beforeNavigation(id,'onclick');\n  beforeNavigation('owner','onchange');",'');
 for(const via of ['tab','owner'])await assert.rejects(checkNavigation(via,ui),assertion(statusOrder,[false,token],[true,null]));
});

test('Контроль: без защиты повторное нажатие даёт 2 orgPreview вместо 1',async()=>{
 const ui=replaceOnce(organizer,'   if(singleReviewOpen())return;','');
 await assert.rejects(checkRepeat(ui),assertion(repeatCount,[2,0,0],[1,0,0]));
});

test('Контроль: reset без closeSingleReview оставляет сводку и токен',async()=>{
 const ui=replaceOnce(organizer,"  if(closeSingleReview())say('');\n",'');
 await assert.rejects(checkNavigation('reset',ui),assertion(resetCloses,{hidden:false,token},{hidden:true,token:null}));
});
