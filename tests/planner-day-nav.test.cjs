'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const read=name=>readFileSync(`xpi/${name}`,'utf8');
const html=read('meetings.html'),source=read('planner-ui.js');
const owner='owner@example.invalid';
const now='2030-03-30T23:30:00Z';
class FixedDate extends Date {
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return Date.parse(now);}
}
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const walk=n=>[n,...n.children.flatMap(walk)];

function setup({legacy=false,code='0',ready=true,canChange=true,planner=source}={}){
 let active,busy=false,space,waitForReply;
 const requests=[],soap=[],writes=[];
 const namespaces={};
 class Element {
  constructor(tag,attrs={}){
   this.tagName=tag.toUpperCase();this.localName=tag.split(':').pop();this.namespaceURI=namespaces[tag.split(':')[0]];
   this.attrs=attrs;this.id=attrs.id;this.type=attrs.type;this.value=attrs.value??'';this.checked='checked' in attrs;
   this.open='open' in attrs;this.hidden='hidden' in attrs;this.disabled='disabled' in attrs;
   this.dataset={};this.children=[];this.text='';this.listeners=new Map();this.classList={toggle(){}};
   this.tabIndex=Number(attrs.tabindex??(['button','input','select','textarea'].includes(tag)?0:-1));
  }
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(text){this.replaceChildren();this.text=text;}
  get disabled(){return this.locked;}
  set disabled(value){this.locked=value;if(value&&active===this)active=body;}
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  get available(){return !this.hidden&&!this.disabled&&(!this.parentElement||this.parentElement.available);}
  insert(index,node){
   if(node.parentElement){const siblings=node.parentElement.children;siblings.splice(siblings.indexOf(node),1);}
   node.parentElement=this;this.children.splice(index,0,node);
  }
  append(...nodes){for(const node of nodes)this.insert(this.children.length,node);}
  after(...nodes){let i=this.parentElement.children.indexOf(this)+1;for(const node of nodes)this.parentElement.insert(i++,node);}
  replaceChildren(...nodes){
   if(active&&active!==this&&this.contains(active))active=body;
   for(const node of this.children)node.parentElement=null;
   this.children=[];this.text='';this.append(...nodes);
  }
  contains(node){return walk(this).includes(node);}
  getAttribute(name){return this.attrs[name]??null;}
  setAttribute(name,value){this.attrs[name]=String(value);}
  removeAttribute(name){delete this.attrs[name];}
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn);}
  dispatchEvent(event){
   const results=[this['on'+event.type]?.(event),...[...(this.listeners.get(event.type)??[])].map(fn=>fn(event))];
   if(event.bubbles&&this.parentElement)results.push(this.parentElement.dispatchEvent(event));
   return Promise.all(results);
  }
  click(){if(this.available)return this.dispatchEvent({type:'click',target:this,bubbles:true});}
  querySelectorAll(selector){
   const match={button:n=>n.tagName==='BUTTON','button[data-index]':n=>n.tagName==='BUTTON'&&'index' in n.dataset,
    '[data-slot]':n=>'slot' in n.dataset}[selector];
   assert.ok(match,selector);return walk(this).slice(1).filter(match);
  }
  matches(selector){assert.equal(selector,':disabled');return this.disabled;}
  focus(){if(this.available&&this.isConnected)active=this;}
  scrollIntoView(){}
 }
 // Разбор только используемой разметки: вложенность, текст, атрибуты и void-теги HTML.
 function parse(text){
  const root=new Element('root'),stack=[root];
  for(const token of text.match(/<[^>]+>|[^<]+/g)){
   if(token.startsWith('<!'))continue;
   if(token.startsWith('</')){stack.pop();continue;}
   const parent=stack.at(-1),tag=/^<([\w:-]+)/.exec(token)?.[1];
   if(!tag){parent.text+=token;continue;}
   const attrs=Object.fromEntries([...token.slice(tag.length+1,-1).matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
   const node=new Element(tag,attrs);parent.append(node);
   if(!/^(meta|link|input|br)$/.test(tag)&&!token.endsWith('/>'))stack.push(node);
  }
  return root;
 }
 const body=walk(parse(legacy?html.replace(/<div id="planDayNav"[^>]*>[^]*?<\/div>/,''):html)).find(n=>n.tagName==='BODY');
 const $=id=>walk(body).find(n=>n.id===id)??null;
 active=body;$('newForm').hidden=false;
 Object.assign($('owner'),{value:owner});
 for(const [id,value] of Object.entries({start:'2030-03-30T08:00',end:'2030-03-30T09:00',planDate:'2030-03-30',
  planUntil:'10:00'}))$(id).value=value;
 const transport=async (_box,_auth,op,body)=>{
  soap.push({op,body});
  const envelope=text=>`<s:Envelope><s:Body>${text}</s:Body></s:Envelope>`;
  if(op==='GetFolder')return envelope('<m:GetFolderResponse><m:ResponseMessages><m:GetFolderResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode><m:Folders><t:CalendarFolder><t:FolderId Id="folder"/></t:CalendarFolder></m:Folders></m:GetFolderResponseMessage></m:ResponseMessages></m:GetFolderResponse>');
  assert.equal(op,'GetUserAvailability');
  const status=code;
  await waitForReply;
  return envelope(`<m:GetUserAvailabilityResponse><m:FreeBusyResponseArray><m:FreeBusyResponse><m:ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode></m:ResponseMessage><m:FreeBusyView><t:FreeBusyViewType>MergedOnly</t:FreeBusyViewType><t:MergedFreeBusy>${status.repeat(96)}</t:MergedFreeBusy></m:FreeBusyView></m:FreeBusyResponse></m:FreeBusyResponseArray></m:GetUserAvailabilityResponse>`);
 };
 const document={body,get activeElement(){return active;},createElement:tag=>new Element(tag)};
 const tell=text=>{$('status').textContent=text;};
 const ctx=vm.createContext({$,document,Date:FixedDate,Event,formatLocal,tell,timedInvitationRange:()=>'',addresses:s=>s?s.split(','):[],
  get busy(){return busy;},async work(fn){
   if(busy)return;
   busy=true;tell('');for(const button of body.querySelectorAll('button'))button.disabled=true;
   try{return await fn();}catch(e){tell(e.message);}
   finally{busy=false;for(const button of body.querySelectorAll('button'))button.disabled=button.dataset.unavailable==='yes';}
  }});
 for(const name of ['zones.js','core.js','meeting-wire.js','planner-wire.js','meeting-controller.js','roster-ui.js','organizer-ui.js']){
  vm.runInContext(read(name),ctx,{filename:`xpi/${name}`});
 }
 Object.assign(namespaces,{s:ctx.Ews.soap,m:ctx.Ews.m,t:ctx.Ews.t});
 const box={email:owner,ready,c:{getProperty:()=>false}};
 const controller=new ctx.MeetingController({binding:key=>key===owner?box:null,offline:()=>false,
  ownerStillMatches:()=>true,credentials:async()=>null,call:transport,
  parser:()=>({parseFromString:xml=>({documentElement:parse(xml).children[0]})})});
 ctx.api=new Proxy({availability(key,spec){requests.push({key,...spec});return controller.availability(key,spec);},
  orgInspect:()=>({owner,subject:'Встреча',start:'2030-03-31T06:00:00Z',end:'2030-03-31T07:00:00Z',
   canChange,canCancel:canChange,complete:true,att:[]})},
  {get(target,method){return target[method]??(()=>{writes.push(method);throw Error(`Вызов API: ${method}`);});}});
 vm.runInContext(planner,ctx,{filename:'xpi/planner-ui.js'});
 const ui=ctx.PlannerUI;ui.bind();
 const press=(key,phase='down')=>{
  // Стандартные действия браузера для фокусируемых элементов и нативных кнопок.
  const target=active;if(target.disabled)return;
  if(key==='Tab'){
   const tabOrder=walk(body).filter(n=>n.available&&n.tabIndex>=0);
   tabOrder[tabOrder.indexOf(target)+1]?.focus();return;
  }
  if(target.tagName!=='BUTTON'||!target.available)return;
  if(key==='Enter'&&phase==='down')return target.click();
  if(key===' '&&phase==='down')space=target;
  if(key===' '&&phase==='up'&&space===target){space=null;return target.click();}
 };
 return {$,ui,ctx,document,press,requests,soap,writes,setCode:value=>{code=value;},async openEdit(){
  $('newForm').hidden=true;$('orgPanel').hidden=false;$('orgEvent').value='meeting';await ctx.OrganizerUI.open();
 },hold(){
  let release;waitForReply=new Promise(resolve=>{release=resolve;});return release;
 }};
}

test('Исходное поведение: поля задают день и часы; две кнопки добавляются только при bind и не запрашивают занятость',async()=>{
 const h=setup({legacy:true}),{$,requests}=h;
 assert.equal($('planDayNav'),null);
 const buttons=$('plannerPanel').querySelectorAll('button');
 const steps=buttons.filter(b=>/^(Предыдущий|Следующий) день$/.test(b.textContent));
 assert.deepEqual(steps.map(b=>b.textContent),['Предыдущий день','Следующий день']);
 await steps[1].click();
 assert.equal($('planDate').value,'2030-03-31');assert.equal(requests.length,0);
 for(const [id,value] of Object.entries({planDate:'2030-04-01',planFrom:'10:15',planUntil:'12:00'})){
  $(id).value=value;await $(id).dispatchEvent(new Event('input',{bubbles:true}));
 }
 assert.equal(requests.length,0);
 await $('planCheck').click();
 assert.equal(requests.length,1);
 assert.equal(requests[0].start,'2030-04-01T08:15:00.000Z');assert.equal(requests[0].end,'2030-04-01T10:00:00.000Z');
 assert.deepEqual(h.soap.map(r=>r.op),['GetFolder','GetFolder','GetUserAvailability']);
});

const reads=h=>h.soap.filter(r=>r.op==='GetUserAvailability');
function noWrites(h){
 assert.deepEqual(h.writes,[],'в том числе ни одного вызова api.orgSubmit');
 assert.ok(h.soap.every(r=>['GetFolder','GetUserAvailability'].includes(r.op)&&!r.body.includes('CreateItem')));
}
async function pick(h){
 h.$('planDate').value='2030-03-31';await h.$('planCheck').click();
 const choice=h.$('planChoices').children[0];assert.ok(choice,h.$('status').textContent);await choice.click();
 assert.ok(h.ui.guard());assert.equal(h.$('planSelection').hidden,false);
}
function noSelection(h){
 assert.equal(h.ui.guard(),null,'старый слот не должен оставаться выбранным');
 assert.equal(h.$('planSelection').hidden,true);
}

test('Tab, Enter и Space: местный день, граница месяца и перевод часов',async()=>{
 const h=setup(),{$,press,document}=h;
 const ids=['planPrevDay','planNextDay','planToday'];
 assert.deepEqual($('planDayNav').querySelectorAll('button').map(b=>b.id),ids);
 assert.notEqual($('planDayNav').parentElement,$('planDate').parentElement.parentElement);
 assert.match(read('meetings.css'),/#planDayNav\b[^{}]*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
 $('planDuration').focus();
 for(const [i,label] of ['Предыдущий день','Следующий день','Сегодня'].entries()){
  const b=$(ids[i]);assert.equal(b.type,'button');assert.equal(b.textContent,label);assert.equal(b.getAttribute('aria-label'),label);
  press('Tab');assert.equal(document.activeElement,b);
 }
 assert.equal(new Date(now).toISOString().slice(0,10),'2030-03-30');
 await press('Enter');
 assert.equal($('planDate').value,'2030-03-31');assert.equal(document.activeElement,$('planToday'));
 await press('Enter');assert.equal(h.requests.length,1,'тот же день не проверяется повторно');
 $('planNextDay').focus();press(' ');
 assert.equal($('planDate').value,'2030-03-31');await press(' ','up');
 assert.equal($('planDate').value,'2030-04-01');assert.equal(document.activeElement,$('planNextDay'));
 $('planPrevDay').focus();await press('Enter');
 assert.equal($('planDate').value,'2030-03-31');assert.equal(document.activeElement,$('planPrevDay'));
 await press('Enter');assert.equal($('planDate').value,'2030-03-30');
 assert.deepEqual(h.requests.map(r=>r.start),['2030-03-31T07:00:00.000Z','2030-04-01T07:00:00.000Z',
  '2030-03-31T07:00:00.000Z','2030-03-30T08:00:00.000Z']);
 assert.equal(reads(h).length,4);noSelection(h);noWrites(h);
});

for(const [code,label] of [['2','занято'],['4','нет данных']]){
 test(`${label}: один запрос на сдвиг, старый слот исчезает до ответа`,async()=>{
  const h=setup(),{$,ui}=h;
  await pick(h);const [start,end]=[$('start').value,$('end').value];
  h.setCode(code);ui.bind();const release=h.hold(),next=$('planNextDay');next.focus();
  const done=next.click();
  try{
   noSelection(h);assert.deepEqual($('timeline').children,[]);assert.deepEqual($('planChoices').children,[]);
   assert.equal(h.requests.length,2);
   await next.dispatchEvent({type:'click',target:next,bubbles:true});
   assert.equal($('planDate').value,'2030-04-01');assert.equal(h.requests.length,2);
  }finally{release();await done;}
  noSelection(h);assert.deepEqual($('planChoices').children,[]);
  assert.match($('planMessage').textContent,/Нет подтверждённого общего свободного времени/);
  assert.equal($('timeline').querySelectorAll('[data-slot]')[0].dataset.code,code);
  assert.equal(ui.stale(),true);assert.equal($('planTimeGate').hidden,false);
  assert.deepEqual([$('start').value,$('end').value],[start,end]);assert.equal(h.document.activeElement,next);
  assert.equal(reads(h).length,2);noWrites(h);
 });
}

test('Ручное подтверждение времени не сбрасывается при переходе',async()=>{
 const h=setup(),{$,ui}=h;await pick(h);
 await $('planNextDay').click();
 await $('planManualTime').click();assert.equal(ui.manual(),true);
 await $('planPrevDay').click();
 noSelection(h);assert.equal(ui.manual(),true);assert.equal(ui.stale(),false);assert.equal($('planTimeGate').hidden,true);
 assert.equal(reads(h).length,3);noWrites(h);
});

test('Редактирование: прежний слот отозван через RosterUI, карточка и время черновика сохранены',async()=>{
 const h=setup(),{$}=h;await h.openEdit();
 assert.equal($('plannerPanel').parentElement,$('orgPlannerHost'));
 await pick(h);const oldTimes=[$('orgStart').value,$('orgEnd').value];
 await $('planNextDay').click();noSelection(h);
 assert.deepEqual([$('orgStart').value,$('orgEnd').value],oldTimes);
 assert.equal($('rosterTimeGate').hidden,false);assert.throws(()=>h.ctx.RosterUI.draft(),/больше не проверено/);
 assert.equal(reads(h).length,2);noWrites(h);
});

test('Без права менять встречу карточка остаётся для просмотра; неготовый ящик не посылает SOAP',async()=>{
 const readonly=setup({canChange:false});await readonly.openEdit();
 assert.equal(readonly.$('orgDetail').hidden,false);assert.equal(readonly.$('orgEdit').hidden,true);
 assert.equal(readonly.$('plannerPanel').parentElement,readonly.$('plannerHome'));
 await readonly.$('planNextDay').click();assert.equal(readonly.requests.length,0);noWrites(readonly);
 const legacy=setup({ready:false,legacy:true});await legacy.$('planCheck').click();
 assert.equal(legacy.$('status').textContent,'Unavailable');assert.deepEqual(legacy.soap,[]);
 const h=setup({ready:false});await h.$('planNextDay').click();
 assert.equal(h.$('planDate').value,'2030-03-31');assert.equal(h.$('status').textContent,legacy.$('status').textContent);
 noSelection(h);assert.equal(h.requests.length,1);assert.deepEqual(h.soap,[]);noWrites(h);
});

test('Негативный контроль: смена поля без перерасчёта не проходит проверку отсутствия слота',async()=>{
 const original='await work(()=>refresh(true));',changed=source.replace(original,'await Promise.resolve();');
 assert.notEqual(changed,source);
 const h=setup({planner:changed});await pick(h);
 await h.$('planNextDay').click();
 assert.equal(h.$('planDate').value,'2030-04-01');assert.equal(reads(h).length,1);
 assert.throws(()=>noSelection(h),{code:'ERR_ASSERTION',message:/старый слот не должен оставаться выбранным/});
});
