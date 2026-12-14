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

async function preview(change,ui=organizer){
 const h=dom(),{$}=h,{api,ops,writes}=service();
 let ready,release;
 const requested=new Promise(resolve=>{ready=resolve;}),delayed=new Promise(resolve=>{release=resolve;});
 const browser={ewsReader:{...api,async orgPreview(...args){
  const result=await api.orgPreview(...args);ready(result.token);await delayed;return result;
 },meetConfirm(...args){writes.push('meetConfirm');return api.meetConfirm(...args);}}};
 const ctx=vm.createContext({document:h.document,browser,location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},changed:()=>false},
  PlannerUI:{bind(){},clearResults(){},setEdit(){},wallState:()=>null}});
 // Изолируем поколение и active: reset() меняет их вместе.
 const anchor=' return {bind,reset,list,open,review:reviewOrg,isAction,finish};';
 assert.equal(ui.split(anchor).length,2);
 const seam=' globalThis.advanceGeneration=()=>{openGeneration++;};\n globalThis.clearActive=()=>{active=null;};\n';
 vm.runInContext(ui.replace(anchor,seam+anchor),ctx,{filename:'xpi/organizer-ui.js'});
 vm.runInContext(meetings,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 $('owner').value=owner;await $('tabOrg').onclick();$('orgEvent').value=id;await $('orgLoad').onclick();
 $('orgCancelBox').open=true;$('orgReason').value=reason;
 const action=$('orgCancel').onclick();
 try{
  assert.equal(await Promise.race([requested,action]),token,'Предпросмотр должен дойти до API');
  assert.equal($('review').hidden,true);
  await change({$,ctx});
  // Не учитываем исходную очистку work() и действия навигации до ответа.
  h.announcements.length=0;h.focus.length=0;h.publications.length=0;
 }finally{release();await action;}
 assert.deepEqual(writes,[]);
 assert.equal(ops.includes('CreateItem'),false);
 assert.deepEqual(ops,['GetFolder','GetFolder','GetItem','GetFolder','GetFolder','GetItem']);
 return {...h,pending:vm.runInContext('pending',ctx)};
}

const scenarios={
 'только ящик':({$})=>{$('owner').value=other;},
 'только поколение':({ctx})=>ctx.advanceGeneration(),
 'ящик и поколение':({$,ctx})=>{$('owner').value=other;ctx.advanceGeneration();},
};
const state=h=>[h.$('review').hidden,h.pending?.token??h.pending,h.announcements.length];
async function checkStale(change,ui){
 const h=await preview(change,ui);
 assert.deepEqual(state(h),[true,null,0]);
 assert.deepEqual(h.publications,[]);
 assert.deepEqual(h.focus,[]);
}
for(const [label,change] of Object.entries(scenarios))test(`Поздний ответ: ${label}`,()=>checkStale(change));
test('Поздний ответ: только активная встреча',()=>checkStale(({ctx})=>ctx.clearActive()));

test('Штатный ответ открывает сводку и переводит фокус ровно один раз',async()=>{
 const h=await preview(()=>{});
 assert.deepEqual(state(h),[false,token,1]);
 assert.deepEqual(h.publications,[false]);
 assert.deepEqual(h.focus,['review']);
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
