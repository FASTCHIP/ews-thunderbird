'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {getEventListeners}=require('node:events');
const html=readFileSync('xpi/meetings.html','utf8');
const scripts=Array.from(html.matchAll(/<script src="([\w-]+\.js)"><\/script>/g),m=>m[1]);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const A='ews-reader://mailbox/'+'a'.repeat(64),B='ews-reader://mailbox/'+'b'.repeat(64);

class Element extends EventTarget{
 constructor(tag,ownerDocument){
  super();Object.assign(this,{tag,ownerDocument,value:'',dataset:{},attrs:{},selectedOptions:[],
   tBodies:[{replaceChildren(){}}],classList:{toggle(){}},checked:false});this.replaceChildren();
 }
 set textContent(value){this.ownerDocument.onText?.(this,value);this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...nodes){
  for(const child of this.children||[]){
   if(child.contains(this.ownerDocument.activeElement))this.ownerDocument.activeElement=this.ownerDocument.body;
   child.parentElement=null;
  }
  this.children=[];this.text='';this.append(...nodes);
 }
 append(...nodes){
  for(const node of nodes){
   if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(n=>n!==node);
   node.parentElement=this;this.children.push(node);
  }
 }
 closest(selector){
  for(let n=this;n;n=n.parentElement)if(selector==='#'+n.id||selector===n.tag||selector==='[hidden]'&&n.hidden)return n;
  return null;
 }
 appendChild(node){this.append(node);return node;}
 contains(node){return node===this||this.children.some(n=>n.contains(node));}
 set hidden(value){
  this.isHidden=value;
  if(value&&this.contains(this.ownerDocument.activeElement))this.ownerDocument.activeElement=this.ownerDocument.body;
 }
 get hidden(){return !!this.isHidden;}
 focus(){if(!this.disabled&&!this.closest('[hidden]')&&this.ownerDocument.body.contains(this))this.ownerDocument.activeElement=this;}
 querySelectorAll(selector){
  const tags=selector.split(',').map(s=>s.trim());
  return this.children.flatMap(n=>[...(tags.includes(n.tag)?[n]:[]),...n.querySelectorAll(selector)]);
 }
 reset(){}
 async fire(type='click'){
  const event=new Event(type);const done=this['on'+type]?.(event);
  this.dispatchEvent(event);await done;await tick();
 }
 change(value){this.value=value;return this.fire('change');}
}
async function form(overrides={}){
 const nodes=new Map(),$=id=>nodes.get(id),window=new EventTarget(),calls=[];
 const document={getElementById:$,createElement:t=>new Element(t,document),querySelectorAll(selector){
  if(selector==='#controls input,#controls select,#controls textarea')return $('controls').querySelectorAll('input,select,textarea');
  return this.body.querySelectorAll(selector);
 }};
 const stack=[];
 for(const [,end,tag,attrs] of html.matchAll(/<(\/?)(\w+)\b([^>]*)>/g)){
  if(end){assert.equal(stack.pop().tag,tag);continue;}
  const n=document.createElement(tag);stack.at(-1)?.append(n);
  if(!['meta','link','input','br','hr','img'].includes(tag))stack.push(n);
  if(tag==='body')document.activeElement=document.body=n;
  const id=attrs.match(/\bid="([^"]+)"/)?.[1];
  if(id){nodes.set(id,n);n.id=id;}
  n.hidden=/\bhidden\b/.test(attrs);n.checked=/\bchecked\b/.test(attrs);
  for(const [,k,v] of attrs.matchAll(/([\w-]+)="([^"]*)"/g))n.setAttribute(k,v);
  n.value=n.attrs.value||'';
 }
 assert.ok($('sharedToggle'),'На форме нет кнопки общих календарей');
 const root=$('sharedRoot'),region=$('sharedRegion'),toggle=$('sharedToggle');
 const calendars=[A,B].map((key,i)=>({key,mail:(i?'b':'a')+'@example.invalid'}));let bindings;
 const api={inspect:async()=>({calendars}),onBindingsChanged:{addListener(fn){bindings=fn;}},
  sharedSelect:async(...args)=>{calls.push(['select',...args]);return true;},
  sharedList:async()=>{calls.push(['list']);return {opening:1,rows:[{key:'x',label:'Отдел'}]};},
  sharedLoad:async(id,action,key,right,start,end)=>{calls.push(['load',id,action,key,right,start,end]);return {key,start,end,complete:true,intervals:[]};},
  sharedCancel:async(...args)=>calls.push(['cancel',...args]),sharedClose:async()=>calls.push(['close']),...overrides};
 const ctx=vm.createContext({document,window,URL,location:{hash:''},browser:{ewsReader:api},setTimeout,clearTimeout});
 for(const name of scripts)vm.runInContext(readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
 await tick();assert.equal($('newForm').hidden,false);assert.deepEqual(calls,[]);
 function closed(){assert.equal(region.hidden,true);assert.equal(toggle.attrs['aria-expanded'],'false');assert.doesNotMatch(root.textContent,/Отдел|нет интервалов/);}
 closed();return {$,root,region,toggle,calls,api,document,closed,lock:ctx.lock,bindings:()=>bindings(),hide:()=>window.dispatchEvent(new Event('pagehide'))};
}

test('Выбор Б до подтверждения не меняет источник А и не запускает повторный запрос',async()=>{
 const { $,toggle,root,calls,closed,api }=await form();
 await $('owner').change(A);$('subject').value='Черновик';await toggle.fire();
 assert.match(root.textContent,/Отдел/);assert.deepEqual(calls.splice(0),[['select',A,'single'],['list']]);
 await $('owner').change(B);assert.equal($('switchNotice').hidden,false);assert.equal($('owner').value,A);
 assert.deepEqual(calls,[]);await $('switchStay').fire();assert.equal($('subject').value,'Черновик');
 await $('owner').change(B);const gate=Promise.withResolvers(),inspect=api.inspect;api.inspect=()=>{api.inspect=inspect;return gate.promise;};
 const switching=$('switchConfirm').fire();await tick();closed();assert.deepEqual(calls.splice(0),[['close']]);
 await toggle.fire();assert.deepEqual(calls,[]);gate.resolve({calendars:[{key:B,mail:'b@example.invalid'}]});await switching;
 closed();assert.deepEqual(calls,[]);await toggle.fire();assert.deepEqual(calls,[['select',B,'single'],['list']]);
 await $('owner').change(A);assert.equal($('subject').value,'Черновик');closed();
});

for(const kind of ['single','compare'])test(`${kind}: поздняя загрузка после подтверждённого А → Б → А`,async()=>{
 const compare=kind==='compare',keys=compare?['x','y']:['x'];
 const started=Promise.withResolvers(),late=Promise.withResolvers(),closing=Promise.withResolvers();
 const interval=hour=>['00','30'].map(m=>`2024-02-29T${hour}:${m}:00.000Z`);
 const old=interval('08'),fresh=interval('14');
 let opening=0;
 const {$,root,region,toggle,calls,closed,document}=await form({
  async sharedSelect(key,mode){calls.push(['select',key,mode]);opening++;return true;},
  async sharedList(){
   calls.push(['list',opening]);
   return {opening,rows:keys.map(key=>({key,label:`Отдел ${opening} ${key}`}))};
  },
  async sharedLoad(id,action,left,right,start,end){
   calls.push(['load',id,action,left,right,start,end]);
   const result=key=>({key,start,end,complete:true,intervals:[id===1?old:fresh]});
   const data=right?[result(left),result(right)]:result(left);
   if(id===1){started.resolve(true);await late.promise;}
   return data;
  },
  async sharedClose(){calls.push(['close',opening]);if(opening===1)await closing.promise;}
 });
 const [mode,panel]=root.children,owner=$('owner'),subject=$('subject');
 const loadCall=id=>['load',id,1,'x',compare?'y':'','2024-02-29T00:00:00.000Z','2024-03-01T00:00:00.000Z'];
 const lines=()=>panel.querySelectorAll('li').map(n=>n.textContent);
 const labels=()=>panel.querySelectorAll('p').map(n=>n.textContent).filter(s=>s.startsWith('Отдел'));
 const names=id=>keys.map(key=>`Отдел ${id} ${key}`);
 async function prepare(id){
  assert.ok(document.activeElement===mode);assert.equal(region.hidden,false);
  const selects=panel.querySelectorAll('select');assert.equal(selects.length,keys.length);
  for(const [i,s] of selects.entries()){s.selectedIndex=i;await s.fire('change');}
  for(const date of panel.querySelectorAll('input'))await date.change('2024-02-29');
  assert.deepEqual(labels(),names(id));assert.deepEqual(lines(),[]);
  const [load]=panel.querySelectorAll('button');assert.equal(load.disabled,false);load.focus();
  return {load,status:panel.querySelectorAll('p').find(n=>n.attrs.role==='status')};
 }
 async function confirm(from,to,draft){
  await owner.change(to);assert.equal($('switchNotice').hidden,false);
  assert.equal(owner.value,from);assert.equal(subject.value,draft);assert.equal(region.hidden,false);
  assert.deepEqual(calls,[]);
  const switching=$('switchConfirm').fire();closed();assert.equal(panel.textContent,'');
  await switching;assert.equal(owner.value,to);assert.equal($('switchNotice').hidden,true);
 }
 await owner.change(A);subject.value='Черновик А';if(compare)await mode.change(kind);
 await toggle.fire();const first=await prepare(1);
 const [saved]=getEventListeners(first.load,'click');assert.equal(typeof saved,'function');
 const writes=[];document.onText=(node,value)=>writes.push([node,value]);
 const action=first.load.fire();
 assert.equal(await Promise.race([started.promise,action.then(()=>false)]),true,'sharedLoad не начался');
 assert.ok(document.activeElement===first.status);
 assert.equal(first.status.textContent,compare?'Загрузка…':'Проверка…');
 assert.deepEqual(calls.splice(0),[['select',A,kind],['list',1],loadCall(1)]);
 await confirm(A,B,'Черновик А');assert.ok(document.activeElement===toggle);
 assert.deepEqual(calls.splice(0),[['cancel',1,1],['close',1]]);
 subject.value='Черновик Б';const reopen=toggle.fire();await tick();assert.deepEqual(calls,[]);
 closing.resolve();await reopen;await prepare(2);
 assert.deepEqual(calls.splice(0),[['select',B,kind],['list',2]]);
 await confirm(B,A,'Черновик Б');assert.equal(subject.value,'Черновик А');
 await toggle.fire();const current=await prepare(3);await current.load.fire();
 assert.deepEqual(calls.splice(0),[['close',2],['select',A,kind],['list',3],loadCall(3),['list',3]]);
 const success=compare?'Пересечения (UTC)':'Подтверждённые интервалы (UTC)';
 assert.deepEqual(writes.filter(([node])=>node===first.status).map(([,s])=>s),
  ['Нажмите «Загрузить»',compare?'Загрузка…':'Проверка…',compare?'Доступ не настроен':'']);
 assert.ok(writes.some(([node,s])=>node===current.status&&s===success));
 writes.length=0;subject.focus();
 function unchanged(){
  assert.deepEqual(writes.map(([n,s])=>[n.id||n.tag,s]),[]);assert.deepEqual(calls,[]);
  assert.equal(region.hidden,false);assert.equal(toggle.attrs['aria-expanded'],'true');
  assert.ok(panel.contains(current.status));assert.equal(current.status.textContent,success);
  assert.deepEqual(lines(),[fresh.join(' — ')]);assert.deepEqual(labels(),names(3));
  assert.doesNotMatch(root.textContent,/Отдел [12] /);assert.ok(!root.textContent.includes(old[0]));
  assert.ok(document.activeElement===subject);assert.equal(subject.value,'Черновик А');assert.equal(owner.value,A);
 }
 unchanged();late.resolve();await action;await tick();unchanged();
 await saved.call(first.load,new Event('click'));await tick();unchanged();
});

test('Без ящика фокус на выборе, без источника нет списка и чтения',async()=>{
 const {$,toggle,root,document,closed,calls}=await form({sharedSelect:async(key,kind)=>{calls.push([key,kind]);return false;}});
 await toggle.fire();closed();assert.deepEqual(calls,[]);assert.ok(document.activeElement===$('owner'));
 await $('owner').change(A);await toggle.fire();assert.match(root.textContent,/Доступ не настроен/);
 assert.deepEqual(calls,[[A,'single']]);await toggle.fire();closed();assert.ok(document.activeElement===toggle);
});

function sharedReply(id,op,hours){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
  ({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=node(ns+'types'),m=node(ns+'messages'),s=node('http://schemas.xmlsoap.org/soap/envelope/');
 const time=i=>'2024-02-29T'+hours[i]+':00.000Z';
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  t('FolderClass',[],{},'IPF.Appointment'),t('EffectiveRights',[t('Read',[],{},'true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[
   t('ItemId',[],{Id:id+'-item'}),t('ParentFolderId',[],{Id:id}),
   t('Start',[],{},time(0)),t('End',[],{},time(1)),t('IsCancelled',[],{},'false'),
   t('LegacyFreeBusyStatus',[],{},'Busy')])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}

function meetingsParent(withSource,labels=['Отдел x','Отдел y'],directory=null){
 const reads=[],requests=[],service='https://ews.example/EWS/Exchange.asmx',reader='a@example.invalid';
 const visible=['x','y'].map((key,i)=>({key,label:labels[i]}));
 const rows=visible.map(({key})=>({key,service,reader,owner:key+'@example.invalid',id:'folder-'+key,gen:1}));
 const sources=rows.map(({key,...live},i)=>{
  const hours=i?['09:30','11:00']:['09:00','10:00'];
  const send=op=>async()=>{reads.push([key,op]);return `<${op}/>`;};
  return {binding:()=>live,evidence:()=>({...live,allowed:true}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>sharedReply(live.id,xml.slice(1,-2),hours)}};
 });
 const box={service,reader,generation:1,catalog:{generation:1,rows},visible,sources};
 const ExtensionCommon={ExtensionAPI:class{},EventManager:class{
  constructor({register}){this.register=register;}
  api(){return {addListener:fn=>this.register({async:async(...args)=>fn(...args)})};}
 }};
 const MailServices={accounts:{accounts:[]}},cal={manager:{getCalendars:()=>[]}};
 const scope=vm.createContext({URL,ChromeUtils:{importESModule:()=>({ExtensionCommon,MailServices,cal,clearTimeout})},
  Services:{wm:{getMostRecentWindow:()=>({})},appinfo:{version:'162.0'},vc:{compare:(a,b)=>parseFloat(a)-parseFloat(b)}}});
 let src=readFileSync('xpi/api.js','utf8');
 // В распакованном XPI помощники уже внутри api.js.
 if(src.includes('/* @ews:static-helpers */')){
  for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
   'calendar-union','calendar-read','period-action','compare-action','period-boundary','compare-boundary',
   'period-port','period-host','period-context'])vm.runInContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
  Object.assign(scope,{Ews:{},OrganizerController:class{},OccurrenceController:class{}});
 }
 if(withSource){
  scope.resolveBox=key=>key===A?(directory ? directory(box) : box):null;
  src=src.replace('const resolveSharedPeriod=calendarDirectory;','const resolveSharedPeriod=resolveBox;');
 }
 vm.runInContext(src,scope,{filename:'api.js'});
 const parent=new scope.ewsReader();parent.ensure=()=>{reads.push('ensure');throw Error();};
 parent.getConfig=()=>({});parent.bindings=new Map([[A,{}],[B,{}]]);parent.reconcile();
 const real=parent.getAPI({callOnClose(){}}).ewsReader,api={onBindingsChanged:real.onBindingsChanged};
 for(const name of ['sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose']){
  assert.equal(typeof real[name],'function');
  api[name]=async(...args)=>{requests.push([name,...args]);return structuredClone(await real[name](...args));};
 }
 return {api,reads,requests,revoke(){box.generation++;parent.reconcile();}};
}

test('meetings → getAPI: компактный режим, полные подписи, пересечение и отзыв привязки без повторного чтения',async()=>{
 const names=['Отдел планирования и координации '.repeat(5)+'Север','ОтделПроектирования'.repeat(9)+'Юг'];
 const {api,reads,requests,revoke}=meetingsParent(true,names);
 const {$,toggle,root,region,closed,calls}=await form(api);
 const [mode,panel]=root.children;
 await $('owner').change(A);await toggle.fire();await mode.change('compare');
 assert.equal(region.hidden,false);assert.equal(toggle.attrs['aria-expanded'],'true');
 assert.equal(mode.tag,'select');assert.equal(mode.getAttribute('aria-label'),'Режим просмотра общих календарей');
 const options=mode.querySelectorAll('option').map(n=>[n.value,n.textContent,n.getAttribute('aria-label')]);
 const selects=panel.querySelectorAll('select');assert.equal(selects.length,2);
 const descriptions=selects.map(s=>{
  const p=panel.children[panel.children.indexOf(s)+1];
  assert.equal(p.tag,'p');assert.ok(p.getAttribute('id'));
  assert.equal(s.getAttribute('aria-describedby'),p.getAttribute('id'));
  return p;
 });
 assert.notEqual(descriptions[0].getAttribute('id'),descriptions[1].getAttribute('id'));
 function checkNames(expected){
  for(const p of descriptions){assert.ok(panel.contains(p));assert.ok(!p.closest('[hidden]'));}
  assert.deepEqual(descriptions.map(p=>p.textContent),expected);
 }
 checkNames(['','']);
 selects[0].selectedIndex=0;await selects[0].fire('change');checkNames([names[0],'']);
 selects[1].selectedIndex=1;await selects[1].fire('change');checkNames(names);
 for(const date of panel.querySelectorAll('input'))await date.change('2024-02-29');
 const load=panel.querySelectorAll('button').find(n=>n.textContent==='Загрузить');
 assert.deepEqual(reads,[]);assert.equal(load.disabled,false);await load.fire();
 assert.match(panel.textContent,/Пересечения \(UTC\)/);
 assert.deepEqual(panel.querySelectorAll('li').map(n=>n.textContent),
  ['2024-02-29T09:30:00.000Z — 2024-02-29T10:00:00.000Z']);
 const trace=['x','y'].flatMap(key=>['GetFolder','FindItem','GetFolder'].map(op=>[key,op]));
 assert.deepEqual(reads,trace);
 assert.deepEqual(requests.splice(0),[['sharedSelect',A,'single'],['sharedList'],['sharedSelect',A,'compare'],
  ['sharedList'],['sharedLoad',2,1,'x','y','2024-02-29T00:00:00.000Z','2024-03-01T00:00:00.000Z'],['sharedList']]);
 checkNames(names);
 revoke();await tick();closed();assert.equal(panel.textContent,'');
 assert.deepEqual(descriptions.map(p=>p.textContent),['','']);
 assert.deepEqual(requests.splice(0),[['sharedClose']]);
 await $('tabPersonal').fire();assert.equal($('personalForm').hidden,false);closed();
 await $('owner').change(B);assert.equal($('owner').value,B);closed();
 assert.deepEqual(requests,[]);assert.deepEqual(calls,[]);assert.deepEqual(reads,trace);
 assert.deepEqual(options,[['single','Один','Один календарь'],['compare','Сравнить','Сравнить два календаря']]);
});

test('meetings → getAPI: штатный родитель без источника не читает календари',async()=>{
 const {api,reads,requests}=meetingsParent(false);
 const {$,toggle,root,calls}=await form(api);
 await $('owner').change(A);await toggle.fire();
 assert.match(root.textContent,/Доступ не настроен/);
 assert.deepEqual(requests,[['sharedSelect',A,'single']]);assert.deepEqual(calls,[]);assert.deepEqual(reads,[]);
});

test('Отзыв при переводе фокуса не открывает скрытую панель',async()=>{
 const {$,toggle,root,bindings,closed,calls}=await form();
 await $('owner').change(A);root.children[0].focus=bindings;await toggle.fire();
 closed();assert.deepEqual(calls,[]);assert.equal(root.children[1].textContent,'');
});

test('Закрытие по Escape и повторное открытие ждут старый close без повторного монтажа',async()=>{
 const gate=Promise.withResolvers();
 const {$,toggle,region,root,document,calls,closed}=await form({sharedClose:()=>{calls.push(['close']);return gate.promise;}});
 await $('owner').change(A);await toggle.fire();const [mode]=root.children;
 assert.equal(region.hidden,false);assert.equal(toggle.attrs['aria-expanded'],'true');assert.ok(document.activeElement===mode);
 await mode.change('compare');assert.deepEqual(calls.splice(0),[['select',A,'single'],['list'],['select',A,'compare'],['list']]);
 const esc=new Event('keydown',{cancelable:true});esc.key='Escape';region.dispatchEvent(esc);closed();
 assert.ok(esc.defaultPrevented);assert.ok(document.activeElement===toggle);
 const reopening=toggle.fire();await tick();assert.deepEqual(calls,[['close']]);
 gate.resolve();await reopening;assert.ok(root.children[0]===mode);assert.match(root.textContent,/Отдел/);
 assert.deepEqual(calls,[['close'],['select',A,'compare'],['list']]);
});

for(const cause of ['bindings','hide'])test(`${cause}: синхронное удаление результата и отсечение позднего списка`,async()=>{
 const f=await form(),{$,toggle,root,closed,calls,document,api}=f;
 await $('owner').change(A);$('subject').value='План';await toggle.fire();
 const fields=tag=>root.children[1].children.filter(n=>n.tag===tag);
 const [select]=fields('select');select.selectedIndex=0;await select.fire('change');
 for(const field of fields('input'))await field.change('2024-02-29');
 const load=fields('button').find(n=>n.textContent==='Загрузить');assert.equal(load.disabled,false);
 load.focus();await load.fire();assert.match(root.textContent,/нет интервалов/);
 assert.deepEqual(calls.splice(0),[['select',A,'single'],['list'],['load',1,1,'x','','2024-02-29T00:00:00.000Z','2024-03-01T00:00:00.000Z'],['list']]);
 f[cause]();closed();assert.ok(document.activeElement===toggle);await tick();assert.deepEqual(calls.splice(0),[['close']]);
 const gate=Promise.withResolvers(),list=api.sharedList;api.sharedList=async()=>{const result=await list();await gate.promise;return result;};
 const opening=toggle.fire();await tick();f[cause]();closed();gate.resolve();await opening;closed();
 assert.deepEqual(calls,[['select',A,'single'],['list'],['close']]);assert.equal($('subject').value,'План');
});

for(const kind of ['single','compare'])test(`${kind}: длинные подписи, блокировка формы при загрузке и границы UTC`,async()=>{
 const gate=Promise.withResolvers(),rows=['x','y'].map(key=>({key,label:'Отдел'.repeat(60)+key}));
 const interval=['2024-02-29T08:01:02.345Z','2024-02-29T09:10:11.678Z'];
 const {$,root,region,toggle,lock,document,calls}=await form({
  sharedList:async()=>({opening:1,rows}),
  async sharedLoad(id,action,left,right,start,end){
   calls.push(['load',id,action,left,right,start,end]);await gate.promise;
   const result=key=>({key,start,end,complete:true,intervals:[interval]});
   return right?[result(left),result(right)]:result(left);
  }
 });
 await $('owner').change(A);const [mode,panel]=root.children;
 const compare=kind==='compare';if(compare)await mode.change(kind);
 await toggle.fire();
 const buttons=panel.querySelectorAll('button'),[load,prev,next]=buttons;
 assert.deepEqual(buttons.map(b=>b.textContent),['Загрузить','Предыдущий период','Следующий период']);
 for(const b of buttons){assert.ok(document.querySelectorAll('button').includes(b));assert.ok(b.closest('#sharedRegion')===region);}
 lock(true);lock(false);assert.ok(buttons.every(b=>b.disabled));
 const selects=panel.querySelectorAll('select');assert.equal(selects.length,compare?2:1);
 for(const [i,s] of selects.entries()){
  s.selectedIndex=i;await s.fire('change');
  assert.ok(panel.querySelectorAll('p').some(p=>p.textContent===rows[i].label));
 }
 const dates=panel.querySelectorAll('input');assert.equal(dates.length,2);
 for(const field of dates)await field.change('2024-02-29');
 assert.ok(buttons.every(b=>!b.disabled));load.focus();await load.fire();
 assert.deepEqual(calls,[['select',A,kind],['load',1,1,'x',compare?'y':'','2024-02-29T00:00:00.000Z','2024-03-01T00:00:00.000Z']]);
 for(const on of [true,false]){
  lock(on);assert.equal($('subject').disabled,on);assert.equal($('tabNew').disabled,on);
  assert.equal(load.disabled,compare);assert.ok([mode,...dates,...selects,prev,next].every(n=>!n.disabled));
 }
 gate.resolve();await tick();assert.equal(load.disabled,false);
 assert.match(panel.querySelectorAll('p').find(p=>p.attrs.role==='status').textContent,/UTC/);
 assert.deepEqual(panel.querySelectorAll('li').map(n=>n.textContent),[interval.join(' — ')]);
 await next.fire();assert.equal(dates[0].value,'2024-03-01');await prev.fire();assert.equal(dates[0].value,'2024-02-29');
});

test('Отзыв при занятой форме: после разблокировки фокус возвращается, но не перехватывается',async()=>{
 const {$,toggle,root,lock,bindings,closed,document}=await form();
 await $('owner').change(A);
 for(const moved of [false,true]){
  await toggle.fire();root.children[1].querySelectorAll('select')[0].focus();
  assert.ok(root.contains(document.activeElement));lock(true);bindings();closed();
  const link=document.querySelectorAll('a')[0];if(moved)link.focus();
  lock(false);assert.ok(document.activeElement===(moved?link:toggle));
 }
});

test('CSS формы: одноколоночные поля и действия при 320 CSS px, интервалы вне общего flex',()=>{
 const css=readFileSync('xpi/meetings.css','utf8');
 assert.match(html,/href="meetings\.css"/);
 // Статическая проверка правил, не измерение раскладки в браузере.
 const narrow=css.match(/@media\s*\(max-width:\s*(\d+)px\)\s*\{\s*#sharedRegion\s*\{([^}]*)\}/);
 assert.ok(narrow&&Number(narrow[1])>=320);
 assert.match(narrow[2],/padding-inline:\s*\.35rem/);
 const rules=Array.from(css.replace(/\/\*[^]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g),m=>[m[1].trim(),m[2]]);
 const rule=selector=>rules.find(([s])=>s.split(/,\s*/).includes(selector))?.[1]||'';
 for(const tag of ['input','select','button']){
  assert.match(rule(tag),/box-sizing:\s*border-box/);assert.match(rule(tag),/min-inline-size:\s*0/);
  const local=rule('#sharedRoot '+tag);
  assert.match(local,/display:\s*block/);assert.match(local,/\binline-size:\s*100%/);
 }
 assert.match(rule('#sharedRoot li'),/display:\s*block/);
 assert.match(rule('#sharedRegion'),/overflow-wrap:\s*anywhere/);
});

test('Разметка и порядок скриптов штатной формы',()=>{
 const before=html.split('<div id="controls">')[0];assert.ok(!before.includes('<form'));
 assert.ok(before.includes('<button id="sharedToggle" type="button" aria-controls="sharedRegion" aria-expanded="false">Общие календари</button>'));
 assert.ok(/<section id="sharedRegion"[^>]* hidden><div id="sharedRoot"><\/div><\/section>/.test(before));
 assert.deepEqual(scripts,['roster-ui.js','zones.js','planner-ui.js','personal-file-preview-ui.js',
  'shared-range.js','shared-panel-ui.js','shared-calendar-intersection.js','shared-compare-ui.js','shared-period-page.js','recurrence-master-card-ui.js','organizer-ui.js','personal-file-panel.js','meetings.js']);
});

function orderedDirectory(box){
 // The directory, folder bindings and rights are independent. Sources are not positional.
 const entries=box.catalog.rows.map((r,i)=>({...r,label:box.visible[i].label}));
 return {service:box.service,reader:box.reader,generation:box.generation,
  directory:{generation:box.catalog.generation,entries},channels:[...box.sources].reverse()};
}
async function loadedPair(configure){
 let directory;
 const f=meetingsParent(true,undefined,box=>directory??=configure(orderedDirectory(box)));
 const view=await form(f.api);await view.$('owner').change(A);await view.toggle.fire();
 const [mode,panel]=view.root.children;await mode.change('compare');
 const select=panel.querySelectorAll('select');
 if(select.length===2){
  for(const [i,s] of select.entries()){s.selectedIndex=i;await s.fire('change');}
  for(const d of panel.querySelectorAll('input'))await d.change('2024-02-29');
  await panel.querySelectorAll('button').find(n=>n.textContent==='Загрузить').fire();
 }
 return {...view,...f,panel,directory};
}
test('Локальный каталог → форма: независимые источники в обратном порядке, общий интервал и отзыв',async()=>{
 const {reads,panel,directory,closed,revoke}=await loadedPair(x=>x);
 assert.deepEqual(reads,['x','y'].flatMap(k=>['GetFolder','FindItem','GetFolder'].map(op=>[k,op])));
 assert.match(panel.textContent,/09:30:00/);
 const pick=panel.querySelectorAll('button').find(n=>n.textContent==='30 мин');
 assert.ok(pick);await pick.fire();assert.match(panel.textContent,/2024-02-29 · 11:00–11:30/);
 assert.doesNotMatch(panel.textContent,/@example|folder-|ews-reader:/);
 assert.equal(reads.length,6);
 directory.directory.entries[0].owner='new@example.invalid';revoke();await tick();closed();
 await pick.fire();assert.equal(panel.textContent,'');assert.equal(reads.length,6);
});
for(const [kind,alter] of Object.entries({
 foreign:d=>{d.directory.entries[1].owner='foreign@example.invalid';},
 duplicate:d=>{d.directory.entries[1].id=d.directory.entries[0].id;},
 missing:d=>{d.channels.pop();},
 mismatch:d=>{d.directory.entries[0].gen++;},
 reader:d=>{d.reader='other@example.invalid';},
 label:d=>{d.directory.entries[0].label='folder-x';},
 labelCase:d=>{d.directory.entries[0].label='Отдел FOLDER-X';},
 labelAlias:d=>{d.directory.entries[0].label='Календарь＠office.invalid';},
 labelId:d=>{d.directory.entries[0].label='ｆｏｌｄｅｒ-x';},
 denied:d=>{const s=d.channels[0];s.evidence=()=>({...s.binding(),allowed:false});}
}))test(`Каталог ${kind}: нет частичного списка и запросов`,async()=>{
 const {panel,reads}=await loadedPair(d=>{alter(d);return d;});
 assert.equal(panel.querySelectorAll('select').length,0);assert.deepEqual(reads,[]);
 assert.doesNotMatch(panel.textContent,/Отдел|folder-|@example/);
});
