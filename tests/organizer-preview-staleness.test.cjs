'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const vm=require('node:vm');

const read=name=>readFileSync(`xpi/${name}`,'utf8');
const organizer=read('organizer-ui.js'),meetings=read('meetings.js'),html=read('meetings.html');
const backend=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api']
 .map(name=>new vm.Script(read(`${name}.js`),{filename:`xpi/${name}.js`}));
const owner='one@example.invalid',other='two@example.invalid',guest='guest@example.invalid';
const id='single',token='preview-token',start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const title='Синтетическая встреча',reason='Изменились планы';
const edited='Новая тема встречи';

function dom(){
 const nodes=new Map(),announcements=[],focus=[],publications=[];
 const element=(tag,attrs={})=>{
  let text='',hidden='hidden' in attrs;
  return {tagName:tag.toUpperCase(),id:attrs.id,dataset:{},children:[],parentElement:null,
   value:attrs.value??'',checked:'checked' in attrs,open:'open' in attrs,disabled:'disabled' in attrs,
   get selectedOptions(){return this.children.filter(n=>n.tagName==='OPTION'&&n.value===this.value);},
   get hidden(){return hidden;},set hidden(v){hidden=v;if(this.id==='review'&&!v)publications.push(v);},
   get textContent(){return text;},set textContent(v){text=v;if(this.id==='status')announcements.push(v);},
   addEventListener(){},getAttribute:k=>attrs[k]??null,setAttribute:(k,v)=>{attrs[k]=v;},
   removeAttribute:k=>{delete attrs[k];},
   append(...children){for(const node of children){node.remove();node.parentElement=this;this.children.push(node);}},
   remove(){if(this.parentElement)this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;},
   replaceChildren(){for(const n of [...this.children])n.remove();},
   before(n){const p=this.parentElement;n.remove();n.parentElement=p;p.children.splice(p.children.indexOf(this),0,n);},
   after(n){const p=this.parentElement;n.remove();n.parentElement=p;p.children.splice(p.children.indexOf(this)+1,0,n);},
   focus(){focus.push(this.id);},
  };
 };
 const stack=[],voids=new Set(['link','meta','input','br','hr','img']);
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)){
  if(close){assert.equal(stack.pop()?.tagName,tag.toUpperCase());continue;}
  const attrs=Object.fromEntries([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const n=element(tag,attrs);stack.at(-1)?.append(n);if(n.id)nodes.set(n.id,n);
  if(!voids.has(tag))stack.push(n);
 }
 const $=id=>nodes.get(id)??null;
 const document={getElementById:$,createElement:tag=>element(tag),querySelectorAll:sel=>
  [...nodes.values()].filter(n=>sel==='button'?n.tagName==='BUTTON':['INPUT','SELECT','TEXTAREA'].includes(n.tagName))};
 return {$,document,announcements,focus,publications};
}

function service(){
 const ctx=vm.createContext({URL,Intl,Services:{appinfo:{version:'162.0'},
  vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage(){}}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
   ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
 for(const script of backend)script.runInContext(ctx);
 const {Ews,OccurrenceController,ewsReader}=ctx,ops=[],writes=[];
 const bindings=new Map([owner,other].map(key=>[key,{key,email:key,hash:key,ready:true,gen:1,
  c:{getProperty:()=>false},rows:[{id,title,a:start,organizer:{address:key},guests:[{address:guest}]}]}]));
 const node=namespaceURI=>(localName,content,attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
 const M=node(Ews.m),T=node(Ews.t),S=node(Ews.soap);
 const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
 let reply;
 const ctl=new OccurrenceController({binding:key=>bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
  session:()=> 'preview-staleness',credentials:async()=>null,readJournal:async()=>({}),refresh(){},
  hash:value=>createHash('sha256').update(value).digest('hex'),uuid:()=>token,
  parser:()=>({parseFromString:()=>reply}),
  async call(b,auth,op){
   ops.push(op);let data;
   if(op==='GetFolder')data=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'calendar'})])]);
   else if(op==='GetItem')data=M('Items',[T('CalendarItem',[
    T('ItemId',[],{Id:id,ChangeKey:'ck1'}),T('ParentFolderId',[],{Id:'calendar'}),T('UID','synthetic-uid'),
    T('Subject',title),T('Start',start),T('End',end),T('CalendarItemType','Single'),T('IsRecurring','false'),
    T('IsAllDayEvent','false'),T('IsMeeting','true'),T('IsCancelled','false'),T('MeetingRequestWasSent','true'),
    T('MyResponseType','Organizer'),T('Organizer',[mailbox(b.email)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
    T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),T('ResponseObjects',[T('CancelCalendarItem')]),
   ])]);
   else assert.fail(`Неожиданный SOAP: ${op}`);
   reply={documentElement:S('Envelope',[S('Body',[M(`${op}Response`,[M('ResponseMessages',[
    M(`${op}ResponseMessage`,[M('ResponseCode','NoError'),data],{ResponseClass:'Success'}),
   ])])])])};
   return 'synthetic-response';
  }});
 const orgSubmit=ctl.orgSubmit.bind(ctl);
 ctl.orgSubmit=(...args)=>{writes.push('orgSubmit');return orgSubmit(...args);};
 const api=Object.assign(new ewsReader(),{meet:ctl,initPromise:Promise.resolve(),
  inspectCalendars:()=>({calendars:[...bindings.keys()].map(key=>({key,mail:key}))})}).getAPI({}).ewsReader;
 return {api,ops,writes};
}

test('Несохранённые правки одиночной встречи: значения, откат и повторное открытие',async()=>{
 const {document,$}=dom();
 const detail={id,owner,subject:title,location:'Зал',start,end,complete:true,canChange:true,canCancel:true,
  att:[{email:guest,role:'Required'}]};
 const ctx=vm.createContext({document,$,api:{orgInspect:async()=>({...detail})},timedInvitationRange:()=>'',
  formatLocal:d=>d.toISOString().slice(0,16),PlannerUI:{setEdit(){},guard:()=>null,invalidate(){}},work:fn=>fn()});
 vm.runInContext(read('roster-ui.js'),ctx);vm.runInContext(organizer,ctx);
 const {open,reset,unsavedEdit}=ctx.OrganizerUI;
 $('owner').value=owner;$('orgEvent').value=id;$('orgPanel').hidden=false;
 await open();$('subject').value=title;
 assert.equal(unsavedEdit(),null);
 for(const field of ['orgSubject','orgLocation','orgStart','orgEnd','orgReason','rosterEmail']){
  const input=$(field),before=input.value;
  input.value=before?'':reason;
  const key=unsavedEdit();assert.equal(typeof key,'string',field);assert.equal(unsavedEdit(),key);
  input.value=before;assert.equal(unsavedEdit(),null,field);
 }
 ctx.RosterUI.add('resources',other);
 const room=unsavedEdit();assert.equal(typeof room,'string');
 $('rosterNotifyAll').checked=true;const notify=unsavedEdit();assert.notEqual(notify,room);
 const role=$('rosterMembers').children[0].children[1];role.value='Optional';await role.onchange();
 assert.notEqual(unsavedEdit(),notify);
 ctx.RosterUI.start(detail);assert.equal(unsavedEdit(),null);
 $('orgSubject').value=reason;
 const first=unsavedEdit();assert.equal(typeof first,'string');assert.ok(!first.includes(reason));
 $('orgSubject').value=reason+'!';assert.notEqual(unsavedEdit(),first);
 reset();assert.equal(unsavedEdit(),null);
 for(const field of ['orgSubject','orgLocation','orgStart','orgEnd'])assert.equal($(field).value,'');
 await open();assert.equal(unsavedEdit(),null);$('orgSubject').value=reason;
 assert.notEqual(unsavedEdit(),first);
 detail.canChange=false;await open();$('orgSubject').value=reason;assert.equal(unsavedEdit(),null);
 $('orgReason').value=reason;assert.equal(typeof unsavedEdit(),'string');
});

async function preview(change,ui=organizer,button='orgCancel'){
 const h=dom(),{$}=h,{api,ops,writes}=service();
 let ready,release;
 const requested=new Promise(resolve=>{ready=resolve;}),delayed=new Promise(resolve=>{release=resolve;});
 const browser={ewsReader:{...api,async orgPreview(...args){
  const result=await api.orgPreview(...args);ready(result.token);await delayed;return result;
 },meetConfirm(...args){writes.push('meetConfirm');return api.meetConfirm(...args);}}};
 const ctx=vm.createContext({document:h.document,browser,location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false,draft:()=>null},
  PlannerUI:{bind(){},clearResults(){},setEdit(){},wallState:()=>null,guard:()=>null}});
 // Изолируем поколение и active: reset() меняет их вместе.
 const anchor=' return {bind,reset,list,open,review:reviewOrg,isAction,finish,unsavedEdit};';
 assert.equal(ui.split(anchor).length,2);
 const seam=' globalThis.advanceGeneration=()=>{openGeneration++;};\n globalThis.clearActive=()=>{active=null;};\n';
 vm.runInContext(ui.replace(anchor,seam+anchor),ctx,{filename:'xpi/organizer-ui.js'});
 vm.runInContext(meetings,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 $('owner').value=owner;await $('tabOrg').onclick();$('orgEvent').value=id;await $('orgLoad').onclick();
 if(button==='orgChange')$('orgSubject').value=edited;
 else{$('orgCancelBox').open=true;$('orgReason').value=reason;}
 const heading=$('reviewHeading'),headingLocks=[];
 if(heading){
  const focus=heading.focus.bind(heading);
  heading.focus=()=>{headingLocks.push([vm.runInContext('busy',ctx),$('send').disabled]);focus();};
 }
 const action=$(button).onclick();
 try{
  assert.equal(await Promise.race([requested,action]),token,'Предпросмотр должен дойти до API');
  assert.equal($('review').hidden,true);
  await change({$,ctx});
  // Не учитываем исходную очистку work() и действия навигации до ответа.
  h.announcements.length=0;h.focus.length=0;h.publications.length=0;
 }finally{release();await action;}
 function checkReads(){
  assert.deepEqual(writes,[]);
  assert.equal(ops.includes('CreateItem'),false);
  assert.deepEqual(ops,['GetFolder','GetFolder','GetItem','GetFolder','GetFolder','GetItem']);
 }
 checkReads();
 return {...h,headingLocks,checkReads,get pending(){return vm.runInContext('pending',ctx);}};
}

async function singleEditor(){
 const h=dom(),{$}=h,calls=[],slots=[];
 const old={subject:title,start,end,location:''};
 const api={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:()=>({items:[id,'second'].map(id=>({id,title,start})),pending:[]}),occPending:()=>[],
  orgInspect:()=>({...old,id,owner,att:[],complete:true,canChange:true,canCancel:true}),refresh:()=>{},
  orgPreview:()=>({kind:'cancel',old,owner,token,reason,recipients:[guest],resources:[]})};
 const browser={ewsReader:new Proxy(api,{get:(obj,key)=>async(...args)=>{calls.push(key);return obj[key](...args);}})};
 const ctx=vm.createContext({document:h.document,browser,location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false},
  PlannerUI:{bind(){},setEdit:d=>slots.push(d),invalidate:()=>slots.push(null),clearResults(){},wallState:()=>null}});
 vm.runInContext(organizer,ctx);vm.runInContext(meetings,ctx);
 await new Promise(resolve=>setImmediate(resolve));
 $('owner').value=owner;await $('tabOrg').onclick();$('orgEvent').value=id;await $('orgLoad').onclick();
 $('orgCancelBox').open=true;$('orgReason').value=reason;
 assert.ok(ctx.OrganizerUI.unsavedEdit());calls.length=slots.length=0;
 return {$,ctx,calls,slots};
}
for(const [action,label,expected] of [['orgEvent',/выбр|смен|перей/iu,[]],['orgLoad',/откр/iu,['orgInspect']],
 ['orgRefresh',/обнов/iu,['refresh','orgList','occPending']]])test(`Правки до явного отказа: ${action}`,async()=>{
 const {$,calls,slots}=await singleEditor(),select=$('orgEvent');
 const request=()=>{if(action!=='orgEvent')return $(action).onclick();select.value='second';return select.onchange();};
 const first=request();assert.equal(select.value,id);await first;
 assert.equal($('orgReason').value,reason);assert.equal($('switchNotice').hidden,false);
 assert.match($('switchText').textContent,label);assert.match($('switchConfirm').textContent,/отброс/iu);
 await $('switchStay').onclick();await $('switchConfirm').onclick();
 await $('orgCancel').onclick();assert.equal($('review').hidden,false);assert.deepEqual(calls,['orgPreview']);calls.length=0;
 await request();assert.equal($('review').hidden,true);assert.equal($('reviewText').textContent,'');
 await $('send').onclick();assert.equal($('switchNotice').hidden,false);
 assert.equal($('orgReason').value,reason);assert.deepEqual(calls,[]);assert.deepEqual(slots,[]);
 await $('switchConfirm').onclick();assert.deepEqual(calls,expected);assert.equal($('switchNotice').hidden,true);
 assert.equal($('orgReason').value,'');if(action==='orgEvent')assert.equal(select.value,'second');
});

test('Старое согласие не действует после правки, смены действия, удаления строки или сброса',async()=>{
 const {$,ctx,calls,slots}=await singleEditor(),select=$('orgEvent');
 await $('orgRefresh').onclick();const stale=$('switchConfirm').onclick;
 await $('orgLoad').onclick();await stale();assert.equal($('switchNotice').hidden,false);
 $('orgReason').value+='!';await $('switchConfirm').onclick();
 select.value='second';await select.onchange();select.children[1].remove();await $('switchConfirm').onclick();
 assert.equal($('orgReason').value,reason+'!');assert.deepEqual(calls,[]);assert.deepEqual(slots,[]);
 await $('orgRefresh').onclick();ctx.OrganizerUI.reset();assert.equal($('switchNotice').hidden,true);
 await $('switchConfirm').onclick();assert.deepEqual(calls,[]);
});

test('Откат выбора во время предпросмотра не возвращает токен отмены',()=>checkStale(async({$})=>{
 $('orgEvent').value='second';await $('orgEvent').onchange();
 assert.equal($('orgEvent').value,id);assert.equal($('orgReason').value,reason);
}));

test('Смена источника отменяет согласие, возврат исходных значений не требует согласия',async()=>{
 const {$,calls,slots}=await singleEditor();
 await $('orgLoad').onclick();$('orgEvent').value='second';await $('switchConfirm').onclick();
 assert.deepEqual(calls,[]);assert.deepEqual(slots,[]);assert.equal($('orgReason').value,reason);
 $('orgEvent').value=id;$('orgReason').value='';await $('orgLoad').onclick();
 assert.equal($('switchNotice').hidden,true);assert.deepEqual(calls,['orgInspect']);
});

const scenarios={
 'только ящик':({$})=>{$('owner').value=other;},
 'только поколение':({ctx})=>ctx.advanceGeneration(),
 'ящик и поколение':({$,ctx})=>{$('owner').value=other;ctx.advanceGeneration();},
};
const state=h=>[h.$('review').hidden,h.pending?.token??h.pending,h.announcements.length];
async function checkStale(change,ui,button){
 const h=await preview(change,ui,button);
 assert.deepEqual(state(h),[true,null,0]);
 assert.deepEqual(h.publications,[]);
 assert.deepEqual(h.focus,[]);
}
for(const [label,change] of Object.entries(scenarios))test(`Поздний ответ: ${label}`,()=>checkStale(change));
test('Поздний ответ: только активная встреча',()=>checkStale(({ctx})=>ctx.clearActive()));

for(const [label,change] of Object.entries({...scenarios,'только активная встреча':({ctx})=>ctx.clearActive()}))
 test(`Позднее изменение: ${label}`,()=>checkStale(change,organizer,'orgChange'));

test('Изменение темы: один фокус на заголовке после разблокировки',async()=>{
 const h=await preview(()=>{},organizer,'orgChange');
 assert.equal(h.$('review').hidden,false);
 assert.deepEqual(h.publications,[false]);
 assert.equal(h.pending.kind,'change');
 assert.equal(h.pending.token,token);
 assert.equal(h.pending.subject,edited);
 assert.ok(h.$('reviewText').textContent.split('\n').includes(`Тема: ${edited}`));
 assert.deepEqual(h.focus,['reviewHeading']);
 assert.deepEqual(h.headingLocks,[[false,false]]);
});

for(const replace of [false,true])test(`Позднее изменение после ${replace?'замены':'сброса'} сводки`,async()=>{
 const next=replace?{kind:'cancel',token:'replacement-token',owner,old:{subject:title,start,end},reason,recipients:[guest],resources:[]}:null;
 let text,status;
 const h=await preview(({$,ctx})=>{
  const generation=vm.runInContext('reviewGeneration',ctx);
  assert.equal(vm.runInContext('pending',ctx),null);
  if(replace){
   ctx.review(next);
   assert.equal(vm.runInContext('reviewGeneration',ctx),generation);
   assert.ok($('reviewText').textContent.includes(reason));
  }else{
   ctx.resetReview();
   assert.ok(vm.runInContext('reviewGeneration',ctx)>generation);
   $('status').textContent='Предпросмотр сброшен';
  }
  assert.equal(vm.runInContext('pending',ctx),next);
  assert.equal($('review').hidden,!replace);
  text=$('reviewText').textContent;status=$('status').textContent;
 },organizer,'orgChange');
 assert.deepEqual(h.publications,[]);
 assert.equal(h.pending,next);
 if(replace)assert.equal(h.pending.token,'replacement-token');
 assert.equal(h.$('review').hidden,!replace);
 assert.equal(h.$('reviewText').textContent,text);
 assert.equal(h.$('status').textContent,status);
 assert.deepEqual(h.announcements,[]);
 assert.deepEqual(h.focus,[]);
 if(replace)await h.$('cancel').onclick();
 assert.equal(h.pending,null);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();
 h.checkReads();
 assert.equal(h.pending,null);
 assert.equal(h.$('review').hidden,true);
});

test('Штатный ответ открывает сводку и фокусирует заголовок ровно один раз после разблокировки',async()=>{
 const h=await preview(()=>{});
 assert.deepEqual(state(h),[false,token,1]);
 assert.deepEqual(h.publications,[false]);
 assert.deepEqual(h.focus,['reviewHeading']);
 assert.deepEqual(h.headingLocks,[[false,false]]);
 assert.match(h.$('reviewText').textContent,/^Отмена встречи для всех участников\n/);
});

test('Смена вкладки в полёте не открывает подтверждение отмены',()=>checkStale(async({$,ctx})=>{
 // Завершаем внутренний переход: внешние кнопки вкладок заблокированы на время work().
 await ctx.switchTo(owner,'personal');
 assert.equal($('personalForm').hidden,false);
 assert.equal($('orgPanel').hidden,true);
}));

test('Негативный контроль: публикация до проверки краснит все три сценария',async t=>{
 const guard='  if(!current())return;\n  review(view);';
 assert.equal(organizer.split(guard).length,2);
 const early=organizer.replace(guard,'  review(view);\n  if(!current())return;');
 for(const [label,change] of Object.entries(scenarios)){
  await assert.rejects(checkStale(change,early),e=>{
   assert.equal(e.code,'ERR_ASSERTION');
   assert.deepEqual(e.actual,[false,token,1]);
   assert.deepEqual(e.expected,[true,null,0]);
   t.diagnostic(`${label}: ${JSON.stringify(e.actual)}`);
   return true;
  });
 }
});
