'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// Только процесс теста: фиксированные часы и пояс, никакого профиля или транспорта.
process.env.TZ='UTC';
const read=path=>readFileSync(path,'utf8');
const source=Object.fromEntries(['planner-ui','meetings','planner-wire'].map(n=>[n,read(`xpi/${n}.js`)]));
const html=read('xpi/meetings.html');
const owner='qa@example.invalid';
const now=Date.parse('2026-12-15T00:00:00Z');
class Clock extends Date {
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return now;}
}
const bytes=value=>Buffer.from(value,'utf8');
const json=value=>bytes(JSON.stringify(value));
function substitute(code,from,to){
 assert.equal(code.split(from).length,2,`Место мутации не уникально: ${from}`);
 return code.replace(from,()=>to);
}

// Подмножество DOM для штатных обработчиков и фактической разметки формы.
function dom(){
 let body,active;
 const walk=n=>[n,...n.children.flatMap(walk)];
 const match=(n,selector)=>{
  if(selector.startsWith('#'))return n.id===selector.slice(1);
  const [,tag,data]=/^([\w-]*)(?:\[data-([\w-]+)\])?$/.exec(selector);
  return (!tag||n.tag===tag)&&(!data||Object.hasOwn(n.dataset,data));
 };
 class Element {
  constructor(tag,attrs={}){
   Object.assign(this,{tag,tagName:tag.toUpperCase(),attrs,id:attrs.id,type:attrs.type,
    value:attrs.value??'',min:attrs.min??'',max:attrs.max??'',children:[],dataset:{},events:new Map(),classList:{toggle(){}}});
   for(const flag of ['hidden','checked','open','disabled'])this[flag]=Object.hasOwn(attrs,flag);
   this.text='';
  }
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(value){this.replaceChildren();this.text=String(value);}
  get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);}
  get elements(){return this.querySelectorAll('input,select,textarea,button');}
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  append(...nodes){for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);}}
  remove(){if(this.parentElement){const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);this.parentElement=null;}}
  replaceChildren(...nodes){for(const node of [...this.children])node.remove();this.text='';this.append(...nodes);}
  contains(n){return walk(this).includes(n);}
  querySelectorAll(s){return walk(this).slice(1).filter(n=>s.split(',').some(sel=>match(n,sel)));}
  closest(s){for(let n=this;n;n=n.parentElement)if(match(n,s))return n;return null;}
  getAttribute(k){return this.attrs[k]??null;}
  setAttribute(k,v){this.attrs[k]=String(v);}
  removeAttribute(k){delete this.attrs[k];}
  reportValidity(){
   if(this.disabled)return true;
   if(!this.value)return !Object.hasOwn(this.attrs,'required');
   const comparable=s=>this.type==='number'?Number(s):s;
   return (!this.min||comparable(this.value)>=comparable(this.min))&&(!this.max||comparable(this.value)<=comparable(this.max));
  }
  focus(){active=this;}
  scrollIntoView(){}
  addEventListener(type,fn){this.events.set(type,[...(this.events.get(type)??[]),fn]);}
  async fire(type,props={}){
   const event={type,target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...props};
   const pending=[];
   for(const fn of capture.events.get(type)??[])pending.push(fn(event));
   for(let n=this;n;n=n.parentElement){
    for(const fn of n.events.get(type)??[])pending.push(fn(event));
    if(n[`on${type}`])pending.push(n[`on${type}`](event));
   }
   await Promise.all(pending);return event;
  }
  click(){assert.equal(this.disabled,false);this.focus();return this.fire('click');}
 }
 const root=new Element('root'),capture=new Element('document'),stack=[root];
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][\w-]*)([^<>]*)>/g)){
  if(close){assert.equal(stack.pop().tag,tag);continue;}
  const attrs=Object.fromEntries([...raw.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const node=new Element(tag,attrs);stack.at(-1).append(node);
  if(!/^(meta|link|input|br|hr|img)$/.test(tag))stack.push(node);
 }
 body=active=walk(root).find(n=>n.tag==='body');
 for(const n of body.querySelectorAll('select'))n.value=(n.children.find(x=>Object.hasOwn(x.attrs,'selected'))??n.children[0])?.value??'';
 const $=id=>walk(body).find(n=>n.id===id)??null;
 return {$,document:{body,get activeElement(){return active;},getElementById:$,createElement:n=>new Element(n),
  addEventListener:(...args)=>capture.addEventListener(...args),
  querySelectorAll:s=>s.startsWith('#controls ')?$('controls').querySelectorAll(s.slice(10)):body.querySelectorAll(s)}};
}
async function page(code){
 const {$,document}=dom(),calls=[],checks=[];
 let refuse=false;
 const preview=(kind,k,v)=>{calls.push([kind,k,structuredClone(v)]);return {...v,kind,owner:k,token:`test.${kind}`};};
 const api={inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
  availability:async(k,p,...extra)=>{
   assert.equal(k,owner);assert.deepEqual(extra,[]);checks.push(p.start);
   if(refuse)throw Error('VM: проверка недоступна');
   return {start:p.start,count:4,rows:[{email:owner,role:'Organizer',slots:'0000'}],
    choices:[{index:0,start:p.start,end:new Date(Date.parse(p.start)+p.duration*60000).toISOString(),optionalConflicts:[]}]};
  },meetCreate:async(k,v)=>preview('create',k,v),plannedCreate:async(k,v)=>preview('planned',k,v),
  personalCreate:async(k,v)=>preview('personal',k,v),meetConfirm:async()=>{calls.push(['confirm']);throw Error('Неожиданное подтверждение');}};
 const ctx=vm.createContext({document,location:{hash:''},browser:{ewsReader:api},Date:Clock});
 for(const name of ['roster-ui','planner-ui','organizer-ui','meetings'])
  vm.runInContext(code[name]??read(`xpi/${name}.js`),ctx,{filename:`xpi/${name}.js`});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');assert.equal($('owner').value,owner);
 $('subject').value='VM: встреча';$('pSubject').value='VM: событие';
 $('planDate').value='2026-12-15';$('planFrom').value='09:00';$('planUntil').value='10:00';
 return {$,ctx,ui:ctx.PlannerUI,calls,checks,refuse:()=>{refuse=true;},click:id=>$(id).click(),
  edit:(id,value)=>{$(id).value=value;return $(id).fire('input');},
  async choose(){const b=$('planChoices').children[0];assert.ok(b,$('status').textContent);await b.click();assert.ok(ctx.PlannerUI.guard());}};
}

async function checkRevoked(h,times){
 const {$,ui}=h;
 assert.equal(ui.guard(),null);
 assert.equal(ui.stale(),true,'Отзыв должен выставить stale');
 assert.equal(ui.manual(),false,'Отзыв pick должен погасить даже принудительно выставленный manual');
 assert.equal($('planTimeGate').hidden,false);
 assert.deepEqual([$('start').value,$('end').value],times);
 await $('newForm').fire('submit');
 assert.match($('status').textContent,/Выбранное время больше не проверено/);
 assert.equal($('review').hidden,true);
 await $('send').fire('click');
 assert.deepEqual(h.calls,[]);
}
async function newPick(code){
 const h=await page(code),{$,ui}=h;
 await h.click('planCheck');await h.choose();await h.click('planNextDay');
 await h.click('planManualTime');assert.equal(ui.manual(),true);
 assert.equal($('start').value,'2026-12-15T09:00');
 await h.click('planNextDay');assert.equal(ui.manual(),true);
 await h.choose();
 assert.equal(ui.manual(),false,'Новый проверенный выбор должен погасить прежнее согласие');
 const times=['2026-12-17T09:00','2026-12-17T10:00'];
 assert.deepEqual([$('start').value,$('end').value],times);
 h.refuse();await h.click('planNextDay');
 assert.equal($('status').textContent,'VM: проверка недоступна');
 assert.deepEqual(h.checks,['15','16','17','18'].map(d=>`2026-12-${d}T09:00:00.000Z`));
 await checkRevoked(h,times);
 await h.click('planManualTime');await $('newForm').fire('submit');
 assert.deepEqual(h.calls.map(([kind,k,v])=>[kind,k,v.start,v.end]),[['create',owner,...times.map(v=>v+':00.000Z')]]);
 assert.equal($('review').hidden,false);
 assert.match($('reviewText').textContent,/Время выбрано вручную без проверки занятости/);
}
async function revokeWithManual(code){
 const h=await page(code),{$,ui}=h;
 await h.click('planCheck');await h.choose();
 // Скрытая кнопка: искусственно покрываем защитную ветку pick+manual.
 assert.equal($('planTimeGate').hidden,true);
 await $('planManualTime').onclick();assert.ok(ui.guard());assert.equal(ui.manual(),true);
 const times=[$('start').value,$('end').value];
 h.refuse();await h.click('planNextDay');
 assert.equal($('status').textContent,'VM: проверка недоступна');
 await checkRevoked(h,times);
}
async function editor(code){
 const h=await page(code),{$,ctx,ui}=h,roster=ctx.RosterUI,events=[];
 $('orgStart').value='2026-12-15T09:00';$('orgEnd').value='2026-12-15T10:00';
 roster.start({owner,canChange:true,att:[]});ui.setEdit({});
 for(const name of ['picked','stalePick']){
  const original=roster[name];roster[name]=()=>{
   events.push([name,!!ui.guard(),$('planSelection').hidden,$('orgStart').value]);
   return original();
  };
 }
 await h.click('planCheck');await h.choose();assert.equal($('rosterTimeGate').hidden,true);
 await h.click('planNextDay');assert.equal(ui.guard(),null);
 assert.equal($('rosterTimeGate').hidden,false);assert.equal($('planTimeGate').hidden,true);
 assert.throws(()=>roster.draft(),/Ранее выбранное время больше не проверено/);
 await h.choose();assert.equal($('rosterTimeGate').hidden,true);assert.equal(roster.draft(),null);
 assert.deepEqual(events,[['picked',true,false,'2026-12-15T09:00'],['stalePick',true,false,'2026-12-15T09:00'],['picked',true,false,'2026-12-16T09:00']]);
 assert.deepEqual(h.calls,[]);
}

const golden=JSON.parse(read('tests/golden/wire-golden.json')).cases.find(c=>c.id==='planner.availabilityRequest');
const {start,end,duration,people,count,interval,includeOptional}=golden.args[0];
const spec={start,end,duration,required:[people[1].email],optional:[],resources:[people[2].email],includeOptional};
const working={days:[1,5],start:'09:05',end:'17:37',timeZone:'UTC'};
const slots='00'+'2'.repeat(94);
// Самостоятельный эталон ответа для этой матрицы: одна пригодная 30-минутная пара.
const legacy={start,end,duration,count,interval,rows:people.map(({email,role})=>({email,role,slots,reason:''})),
 choices:[{index:0,start,end:'2026-12-15T00:30:00.000Z',optionalConflicts:[]}],checked:now};
function fixtureParser({m,t,soap}){
 const n=(namespaceURI,localName,value,attrs={})=>({namespaceURI,localName,children:Array.isArray(value)?value:[],
  textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
 const M=(...args)=>n(m,...args),T=(...args)=>n(t,...args);
 const hours=T('WorkingHours',[T('TimeZone',[],{Id:'UTC'}),T('WorkingPeriodArray',[
  T('WorkingPeriod',[T('DayOfWeek','Monday Friday'),T('StartTimeInMinutes','545'),T('EndTimeInMinutes','1057')])
 ])]);
 const rows=people.map((_,i)=>M('FreeBusyResponse',[
  M('ResponseMessage',[M('ResponseCode','NoError')],{ResponseClass:'Success'}),
  M('FreeBusyView',[T('FreeBusyViewType','FreeBusyMerged'),T('MergedFreeBusy',slots),...(i===0?[hours]:[])])
 ]));
 return {parseFromString(xml,mime){assert.equal(xml,'qa: availability');assert.equal(mime,'application/xml');
  return {documentElement:n(soap,'Envelope',[n(soap,'Body',[M('GetUserAvailabilityResponse',[M('FreeBusyResponseArray',rows)])])])};
 }};
}
class ExtensionError extends Error{}
function reader(code){
 const operations=[],ensures=[],ios=[],ownership=[];
 const modules={ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}},
  setTimeout,clearTimeout};
 const helpers=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller']
  .map(name=>code[name]??read(`xpi/${name}.js`)).join('\n;\n');
 const ctx=vm.createContext({Date:Clock,ChromeUtils:{importESModule:()=>modules},Services:{appinfo:{version:'158.0'},vc:{compare:()=>-1}}});
 vm.runInContext(substitute(read('xpi/api.js'),'/* @ews:static-helpers */',helpers),ctx,{filename:'xpi/api.js'});
 const runtime=ctx.makeEwsRuntime(URL),ext=new ctx.ewsReader();
 ext.ensure=async()=>{ensures.push('ensure');};
 ext.meet=new runtime.OccurrenceController({});
 ext.meet.io=async key=>{
  assert.equal(key,people[0].email);ios.push(key);
  return {b:{email:key},parser:fixtureParser(runtime.Ews),async read(op,body){operations.push([op,body]);return 'qa: availability';}};
 };
 ext.meet.owned=async ctx=>{ownership.push(ctx.b.email);};
 return {api:ext.getAPI({}).ewsReader,operations,ensures,ios,ownership};
}
async function availability(code,flags){
 const {api,operations,ensures,ios,ownership}=reader(code);
 const result=await api.availability(people[0].email,spec,...flags),optIn=flags[0]===true;
 assert.deepEqual(operations.map(([op])=>op),['GetUserAvailability']);
 assert.equal(ensures.length,1);assert.deepEqual(ios,[people[0].email]);assert.deepEqual(ownership,ios);
 const xml=optIn?substitute(golden.xml,'>MergedOnly<','>FreeBusyMerged<'):golden.xml;
 assert.deepEqual(bytes(operations[0][1]),bytes(xml),optIn?'RequestedView opt-in: FreeBusyMerged':'XML legacy/planner');
 const expected=optIn?{...legacy,rows:legacy.rows.map((r,i)=>({...r,working:i===0?working:null}))}:legacy;
 assert.deepEqual(json(result),json(expected),'Полный JSON результата availability побайтно');
}
async function rejection(code){
 const {api,operations,ensures,ios,ownership}=reader(code);
 for(const args of [[null],[1],['true'],[true,undefined],[undefined,false]])
  await assert.rejects(api.availability(people[0].email,spec,...args),e=>e instanceof ExtensionError&&
   (args.length===1?/includeWorkingHours/:/лишние аргументы/).test(e.message));
 assert.deepEqual([operations,ensures,ios,ownership],[[],[],[],[]]);
}
function schema(code){
 const {api}=reader(code);
 const {functions,events}=JSON.parse(read('xpi/schema.json')).find(n=>n.namespace==='ewsReader');
 const names=functions.map(f=>f.name);
 assert.equal(names.length,106);assert.equal(new Set(names).size,106);
 const actual=Object.keys(api).filter(k=>typeof api[k]==='function');
 assert.deepEqual(actual.sort(),names.sort());
 assert.deepEqual(Object.keys(api).filter(k=>typeof api[k]!=='function'),events.map(e=>e.name));
 assert.deepEqual(functions.find(f=>f.name==='availability'),{name:'availability',type:'function',async:true,parameters:[
  {name:'key',type:'string'},{name:'spec',type:'object',additionalProperties:{type:'any'}},
  {name:'includeWorkingHours',type:'boolean',optional:true,default:false,description:'Запрашивать рабочие часы участников вместе с данными о занятости.'}
 ]});
}

async function personal(code,allDay){
 const h=await page(code),{$}=h;await h.click('tabPersonal');
 if(allDay){$('pAllDay').checked=true;await $('pAllDay').fire('change');}
 $('pSubject').value='VM: событие';
 const date=(day,time='01:00')=>`2026-12-${day}${allDay?'':`T${time}`}`;
 const today=date('15'), initialEnd=allDay?date('16'):date('15','02:00');
 const start=$('pStart'),end=$('pEnd'),values=()=>[start.value,end.value];
 assert.deepEqual(values(),[today,initialEnd]);
 const home=async()=>assert.equal((await start.fire('keydown',{altKey:true,key:'Home'})).defaultPrevented,true);
 return {...h,date,today,initialEnd,start,end,values,home,move:day=>h.edit('pStart',date(day))};
}
const dateChecks={
 async legacy(h,allDay){
  const {start,end,date}=h;assert.deepEqual([start.min,start.max,end.min,end.max],['','','','']);
  await h.move('18');assert.deepEqual(json(h.values()),json([date('18'),allDay?date('19'):date('18','02:00')]));
  await h.click('tabNew');await h.click('tabPersonal');
  assert.deepEqual(json(h.values()),json([date('18'),allDay?date('19'):date('18','02:00')]));
  await h.home();assert.deepEqual(json(h.values()),json([h.today,h.initialEnd]));
 },
 async endLimit(h){
  h.end.min=h.date('20');await h.move('18');
  assert.equal(h.end.value,h.end.min,'Перенос окончания соблюдает min');
 },
 async homeLimit(h,allDay){
  await h.move('18');h.start.min=h.date('17');await h.home();
  assert.deepEqual(h.values(),[h.start.min,allDay?h.date('18'):h.date('17','02:00')],'Alt+Home ограничивает начало и затем переносит конец');
 },
 async homeOrder(h){
  await h.move('18');const before=h.values();h.start.min=h.end.value;
  await h.home();assert.deepEqual(h.values(),before,'Alt+Home не пишет начало, равное окончанию');
 },
 async endOrder(h,allDay){
  h.end.max=h.initialEnd;await h.move('18');
  assert.equal(h.end.value,h.initialEnd,'Окончание не перезаписывается границей раньше начала');
  assert.equal(h.start.value,h.date('18'));assert.ok(h.start.value>h.end.value);
  // grid194/S1: несогласованный интервал виден сразу в pMessage, при отправке — тот же текст.
  const boundOrder='Окончание не перенесено: ограничение даты не даёт сохранить длительность. Проверьте даты начала и окончания.';
  assert.equal(h.$('status').textContent,'');assert.equal(h.$('pMessage').textContent,boundOrder);
  // Старый конец сам допустим по max, но больше не допустим относительно начала.
  assert.equal(h.end.reportValidity(),true);
  await h.$('personalForm').fire('submit');
  assert.equal(h.$('status').textContent,boundOrder);
  assert.equal(h.$('review').hidden,true);
 }
};
const cases=new Map([
 ['choose: согласие → новый выбор → отзыв → новое согласие',newPick],
 ['clearPlan: отзыв при pick и manual одновременно',revokeWithManual],
 ['редактор: порядок picked/stalePick и отдельный шлюз RosterUI',editor],
 ['availability: без флага, эталон legacy/planner',code=>availability(code,[])],
 ['availability: false, эталон legacy/planner',code=>availability(code,[false])],
 ['availability: true, RequestedView и working',code=>availability(code,[true])],
 ['availability: ExtensionError до I/O',rejection],
 ['schema: 106 методов, точная сигнатура и default=false для Gecko',schema]
]);
for(const allDay of [false,true])for(const [id,check] of Object.entries(dateChecks))
 cases.set(`личное событие ${allDay?'весь день':'по часам'}: ${id}`,async code=>{
  const h=await personal(code,allDay);await check(h,allDay);assert.deepEqual(h.calls,[]);
 });
for(const [name,check] of cases)test(name,()=>check(source));

// Каждый мутант получает отдельные строки исходников, а каждое исполнение — новую VM.
// Гоняем ту же матрицу целиком: лишнее падение тоже делает контроль красным.
const mutants=[
 ['без сброса manual в choose','planner-ui',s=>substitute(s,'pick={...last,v};manual=false;','pick={...last,v};'),
  [['^choose:',/Новый проверенный выбор/]]],
 ['без сброса manual в clearPlan','planner-ui',s=>substitute(s,'if(pick)manual=false;',''),
  [['^clearPlan:',/Отзыв pick должен погасить/]]],
 ['жёсткий MergedOnly','planner-wire',s=>substitute(s,"${includeWorkingHours===true?'FreeBusyMerged':'MergedOnly'}",'MergedOnly'),
  [['^availability: true,',/RequestedView opt-in/]]],
 ['без обоих ограничивающих вызовов','meetings',s=>substitute(substitute(s,
  'boundedPersonalDate(field,allDay?shifted.toISOString().slice(0,10):formatLocal(shifted),start,allDay,false)',
  'allDay?shifted.toISOString().slice(0,10):formatLocal(shifted)'),
  "boundedPersonalDate(start,allDay?today:today+(start.value||personalStartAnchor||personalDefaultTimes[0]).slice(10),$('pEnd').value,allDay,true)",
  'allDay?today:today+(start.value||personalStartAnchor||personalDefaultTimes[0]).slice(10)'),
  [[': endLimit$',/Перенос окончания соблюдает min/],[': homeLimit$',/Alt\+Home ограничивает начало/],
   [': homeOrder$',/Alt\+Home не пишет начало/],[': endOrder$',/Окончание не перезаписывается/]]]
];
for(const [name,file,mutate,expected] of mutants)test(`Мутация VM: ${name}`,async t=>{
 const code={...source,[file]:mutate(source[file])};
 const failed=[];
 for(const [id,check] of cases){
  const want=expected.find(([pattern])=>new RegExp(pattern).test(id));
  if(!want){await check(code);continue;}
  await assert.rejects(async()=>check(code),{code:'ERR_ASSERTION',message:want[1]},id);
  failed.push(id);
 }
 for(const [pattern] of expected)assert.ok(failed.some(id=>new RegExp(pattern).test(id)),pattern);
 t.diagnostic(`${failed.length} из ${cases.size}: ${failed.join('; ')}`);
});
