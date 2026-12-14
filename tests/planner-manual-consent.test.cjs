'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const read=name=>readFileSync(`xpi/${name}`,'utf8');
const scripts=names=>names.map(name=>new vm.Script(read(`${name}.js`),{filename:`xpi/${name}.js`}));
const backend=scripts(['zones','core','meeting-wire','planner-wire','meeting-controller']);
const page=scripts(['roster-ui','planner-ui','organizer-ui','meetings']);
const html=read('meetings.html'),owner='planner@example.invalid';
const blocked='Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».';
const warning='Время выбрано вручную без проверки занятости.';
const refused='VM: нет ответа о занятости';
class Clock extends Date{
 constructor(...args){super(...(args.length?args:['2030-03-30T23:30:00Z']));}
 static now(){return +new Clock();}
}

function dom(){
 let body,active;
 const walk=n=>[n,...n.children.flatMap(walk)];
 const match=(n,selector)=>{
  const [,tag,data]=/^([\w-]*)(?:\[data-([\w-]+)\])?$/.exec(selector);
  return (!tag||n.tag===tag)&&(!data||Object.hasOwn(n.dataset,data));
 };
 class Element{
  constructor(tag,attrs={}){
   Object.assign(this,{tag,attrs,id:attrs.id,value:attrs.value??'',type:attrs.type,children:[],dataset:{},listeners:new Map(),classList:{toggle(){}}});
   for(const flag of ['hidden','checked','open','disabled'])this[flag]=Object.hasOwn(attrs,flag);
  }
  get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);}
  get elements(){return this.querySelectorAll('input,select,textarea,button');}
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  get visible(){return !this.hidden&&(!this.parentElement||this.parentElement.visible);}
  append(...nodes){for(const n of nodes){if(n.parentElement)n.parentElement.children.splice(n.parentElement.children.indexOf(n),1);n.parentElement=this;this.children.push(n);}}
  replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];this.append(...nodes);}
  contains(n){return walk(this).includes(n);}
  querySelectorAll(s){return walk(this).slice(1).filter(n=>s.split(',').some(sel=>match(n,sel)));}
  closest(s){for(let n=this;n;n=n.parentElement)if(s.startsWith('#')?n.id===s.slice(1):match(n,s))return n;return null;}
  getAttribute(k){return this.attrs[k]??null;}
  setAttribute(k,v){this.attrs[k]=String(v);}
  removeAttribute(k){delete this.attrs[k];}
  reportValidity(){return this.disabled||!Object.hasOwn(this.attrs,'required')||!!this.value;}
  focus(){if(this.visible&&!this.disabled)active=this;}
  scrollIntoView(){}
  addEventListener(type,fn){this.listeners.set(type,[...(this.listeners.get(type)??[]),fn]);}
  emit(type){
   const event={type,target:this,preventDefault(){}};
   const results=[];
   for(let n=this;n;n=n.parentElement){for(const fn of n.listeners.get(type)??[])results.push(fn(event));results.push(n[`on${type}`]?.(event));}
   return Promise.all(results);
  }
  click(){assert.ok(this.visible&&!this.disabled,`Недоступна кнопка ${this.id}`);return this.emit('click');}
 }
 const root=new Element('root'),stack=[root];
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][\w-]*)([^<>]*)>/g)){
  if(close){assert.equal(stack.pop().tag,tag);continue;}
  const attrs=Object.fromEntries([...raw.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const n=new Element(tag,attrs);stack.at(-1).append(n);
  if(!/^(meta|link|input|br|hr|img)$/.test(tag))stack.push(n);
 }
 body=active=walk(root).find(n=>n.tag==='body');
 for(const select of body.querySelectorAll('select'))select.value=(select.children.find(n=>Object.hasOwn(n.attrs,'selected'))??select.children[0])?.value??'';
 const $=id=>walk(body).find(n=>n.id===id)??null;
 const document={body,get activeElement(){return active;},getElementById:$,createElement:tag=>new Element(tag),
  querySelectorAll:s=>s.startsWith('#controls ')?$('controls').querySelectorAll(s.replaceAll('#controls ','')):body.querySelectorAll(s)};
 return {$,document};
}

// Синтетические деревья ответов DOMParser; запросы формирует штатный контроллер.
function response({m,t,soap},op){
 const node=(namespaceURI,localName,content,attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
 const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args),success={ResponseClass:'Success'};
 const code=M('ResponseCode','NoError');
 const folder=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'calendar'})])]);
 const free=()=>M('FreeBusyResponse',[M('ResponseMessage',[code],success),M('FreeBusyView',[
  T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))])]);
 const payload=op==='GetFolder'?M('ResponseMessages',[M('GetFolderResponseMessage',[code,folder],success)]):M('FreeBusyResponseArray',[free(),free()]);
 return {documentElement:node(soap,'Envelope',[node(soap,'Body',[M(`${op}Response`,[payload])])])};
}

async function harness(){
 const {$,document}=dom(),calls=[],soap=[];
 let offline=false,serial=0;
 const ctx=vm.createContext({Date:Clock});
 for(const script of backend)script.runInContext(ctx);
 const box={key:owner,email:owner,ready:true,gen:1,c:{getProperty:()=>false}};
 const controller=new ctx.MeetingController({binding:k=>k===owner?box:null,offline:()=>false,
  credentials:async()=>null,ownerStillMatches:b=>b===box,uuid:()=>`preview-${++serial}`,
  parser:()=>({parseFromString:op=>response(ctx.Ews,op)}),
  async call(_box,_auth,op,body){
   soap.push({op,body});
   assert.ok(['GetFolder','GetUserAvailability'].includes(op),`Запись SOAP без подтверждения: ${op}`);
   if(op==='GetUserAvailability'&&offline)throw Error(refused);
   return op;
  }});
 const methods={inspect:()=>({calendars:[{key:owner,mail:owner}]}),availability:controller.availability.bind(controller),
  meetCreate:controller.previewCreate.bind(controller),plannedCreate:controller.previewPlanned.bind(controller),meetConfirm:controller.confirm.bind(controller)};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,(...args)=>{calls.push([name,...args]);return fn(...args);} ]));
 const ui=vm.createContext({document,location:{hash:''},browser:{ewsReader:api},Date:Clock});
 for(const script of page)script.runInContext(ui);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 assert.equal($('owner').value,owner);
 $('subject').value='VM: ручное согласие';$('required').value='guest@example.invalid';
 $('planDate').value='2030-03-31';$('planUntil').value='10:00';
 const click=id=>$(id).click();
 return {$,ui:ui.PlannerUI,calls,soap,click,check:()=>click('planCheck'),submit:()=>$('newForm').emit('submit'),
  async choose(){const b=$('planChoices').children[0];assert.ok(b,$('status').textContent);await b.click();},
  async next(day){await click('planNextDay');assert.equal($('planDate').value,`2030-04-${day}`);},
  offline(){offline=true;},times:()=>[$('start').value,$('end').value]};
}

function state(h,{pick=false,manual=false,stale=false}={}){
 assert.equal(!!h.ui.guard(),pick,'проверенный выбор');
 assert.equal(h.ui.manual(),manual,'ручное согласие');
 assert.equal(h.ui.stale(),stale,'отзыв выбранного времени');
 assert.equal(h.$('planTimeGate').hidden,!stale,'шлюз ручного согласия');
}
function noWrites(h){
 assert.ok(h.soap.some(({op})=>op==='GetUserAvailability'));
 assert.deepEqual(h.soap.filter(({op})=>!['GetFolder','GetUserAvailability'].includes(op)),[]);
 assert.equal(h.calls.some(([op])=>op==='meetConfirm'),false);
}
async function blockedPreview(h){
 const calls=h.calls.length,soap=h.soap.length;
 await h.submit();
 assert.equal(h.$('status').textContent,blocked);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').emit('click');
 assert.equal(h.calls.length,calls,'никаких вызовов API после отзыва');
 assert.equal(h.soap.length,soap);
 noWrites(h);
}
async function chooseMarch(h){
 await h.check();await h.choose();state(h,{pick:true});
 assert.deepEqual(h.times(),['2030-03-31T09:00','2030-03-31T10:00']);
}
async function acceptMarch(h){
 await chooseMarch(h);await h.next('01');state(h,{stale:true});
 await h.click('planManualTime');state(h,{manual:true});
}

test('31.03 → 03.04: новый проверенный выбор отменяет согласие, отказ перепроверки блокирует предпросмотр',async()=>{
 const h=await harness();await acceptMarch(h);await h.next('02');
 state(h,{manual:true});assert.equal(h.times()[0],'2030-03-31T09:00');
 await h.choose();state(h,{pick:true});
 const times=['2030-04-02T09:00','2030-04-02T10:00'];
 assert.deepEqual(h.times(),times);
 h.offline();await h.next('03');assert.equal(h.$('status').textContent,refused);
 assert.deepEqual(h.calls.filter(([op])=>op==='availability').map(([,key,p])=>[key,p.start]),
  ['03-31','04-01','04-02','04-03'].map(day=>[owner,`2030-${day}T07:00:00.000Z`]));
 state(h,{stale:true});assert.deepEqual(h.times(),times);
 await blockedPreview(h);
 await h.click('planManualTime');state(h,{manual:true});assert.deepEqual(h.times(),times);
 await h.submit();
 assert.deepEqual(h.calls.map(([op])=>op),['inspect','availability','availability','availability','availability','meetCreate']);
 const [,key,draft]=h.calls.at(-1);
 assert.deepEqual([key,draft.start,draft.end],[owner,'2030-04-02T07:00:00.000Z','2030-04-02T08:00:00.000Z']);
 assert.equal(h.$('review').hidden,false);assert.ok(h.$('reviewText').textContent.includes(warning));
 await h.click('cancel');await h.$('send').emit('click');noWrites(h);
});

test('Без pick навигация и перепроверка сохраняют согласие только на неизменённое время',async()=>{
 const h=await harness();await acceptMarch(h);
 const times=h.times();await h.next('02');state(h,{manual:true});
 h.offline();await h.check();assert.equal(h.$('status').textContent,refused);state(h,{manual:true});
 assert.deepEqual(h.times(),times);
 h.$('start').value='2030-03-31T09:15';await h.$('start').emit('input');state(h);
 assert.deepEqual(h.times(),['2030-03-31T09:15',times[1]]);noWrites(h);
});

test('Без прежнего согласия отказ перепроверки по-прежнему отзывает слот',async()=>{
 const h=await harness();await chooseMarch(h);
 h.offline();await h.next('01');assert.equal(h.$('status').textContent,refused);
 state(h,{stale:true});await blockedPreview(h);
});

test('Отказ перепроверки отзывает pick даже при ручном согласии поверх него',async()=>{
 const h=await harness();await chooseMarch(h);
 // Напрямую вызываем обработчик скрытой кнопки для проверки защитной ветви.
 const guard=h.ui.guard();await h.$('planManualTime').onclick();
 state(h,{pick:true,manual:true});assert.deepEqual(h.ui.guard(),guard);
 h.offline();await h.next('01');assert.equal(h.$('status').textContent,refused);
 state(h,{stale:true});await blockedPreview(h);
});

test('Явный invalidate сбрасывает ручное согласие без pick',async()=>{
 const h=await harness();await acceptMarch(h);
 h.ui.invalidate();state(h);noWrites(h);
});
