'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='UTC';
const read=name=>readFileSync(`xpi/${name}`,'utf8');
const source={meetings:read('meetings.js'),planner:read('planner-ui.js')};
const html=read('meetings.html');
const owner='qa@example.invalid', guest='guest@example.invalid';
const warning='Окончание не перенесено: ограничение даты не даёт сохранить длительность. Проверьте даты начала и окончания.';
const notice='Часы показаны, это не бронирование — приглашение не отправлено.';
class Clock extends Date{constructor(...args){super(...(args.length?args:[2030,2,31,9,30]));}}

function dom(){
 let active;
 function element(attrs={},textContent=''){
  const events=new Map();
  return {attrs,value:attrs.value??'',min:attrs.min??'',max:attrs.max??'',type:attrs.type??'',
   checked:'checked' in attrs,hidden:'hidden' in attrs,dataset:{},children:[],textContent,isConnected:true,
   append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
   setAttribute(){},removeAttribute(){},focus(){active=this;},
   reportValidity(){
    if(!this.value)return !Object.hasOwn(attrs,'required');
    const parse=this.type==='number'?Number:String;
    return (!this.min||parse(this.min)<=parse(this.value))&&(!this.max||parse(this.value)<=parse(this.max));
   },
   addEventListener(event,fn){events.set(event,[...(events.get(event)??[]),fn]);},
   fire(event){for(const fn of events.get(event)??[])fn({target:this});}};
 }
 const elements=new Map();
 for(const [,raw,text] of html.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>([^<]*)/gi)){
  const attrs=Object.fromEntries([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  elements.set(attrs.id,element(attrs,text));
 }
 const $=id=>elements.get(id)??null,body=active=element();
 const document={body,get activeElement(){return active;},getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]};
 return {$,document};
}

function tripwire(){
 const writes=[];
 const unexpected=name=>()=>{writes.push(name);throw Error(`Неожиданная операция: ${name}`);};
 const storage=new Proxy({},{get:(_,area)=>new Proxy({},{get:(_,method)=>unexpected(`${area}.${method}`)})});
 const api=methods=>new Proxy(methods,{get:(target,name)=>Object.hasOwn(target,name)?target[name]:unexpected(name)});
 return {api,storage,writes};
}

async function personal(code,allDay=false){
 const {$,document}=dom(),{api,storage,writes}=tripwire(),previews=[];
 const form=$('personalForm'),markup=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
 form.elements=[...markup.matchAll(/<(?:input|select|textarea)\b[^<>]*\bid="([^"]+)"/g)].map(([,id])=>{
  const field=$(id);field.closest=selector=>selector==='#pRecurrenceBlock'&&id.startsWith('pRec')?$('pRecurrenceBlock'):null;
  return field;
 });
 const ctx=vm.createContext({document,Date:Clock,location:{hash:''},browser:{storage,ewsReader:api({
  inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
  personalCreate:async(key,v)=>{previews.push([key,v.start,v.end]);return {...v,kind:'personal',owner:key,token:'vm'};}
 })},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 vm.runInContext(code.meetings,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();
 assert.equal($('owner').value,owner);
 assert.equal($('status').textContent,'');
 $('pSubject').value='Проверка';
 if(allDay){$('pAllDay').checked=true;$('pAllDay').fire('change');}
 const start=$('pStart'),end=$('pEnd'),message=$('pMessage');
 const date=(day,time='10:00')=>`2030-04-${day}${allDay?'':`T${time}`}`;
 return {$,start,end,date,message,previews,writes,input:()=>vm.runInContext('personalInput()',ctx),
  bound:vm.runInContext('boundedPersonalDate',ctx),
  edit(field,value,event='input'){field.value=value;field.fire(event);},submit:()=>form.onsubmit({preventDefault(){}})};
}

function planner(code,{hold=Promise.resolve(),fail=false}={}){
 const {$,document}=dom(),{api,storage,writes}=tripwire(),trace=[];
 const values={owner,required:guest,planDate:'2030-04-02'};
 for(const [id,value] of Object.entries(values))$(id).value=value;
 $('owner').selectedOptions=[{textContent:owner}];
 let busy=false;
 const tell=text=>{$('status').textContent=text;};
 const ctx=vm.createContext({$,document,tell,browser:{storage},
  addresses:value=>value.split(',').filter(Boolean),formatLocal:d=>d.toISOString().slice(0,16),
  api:api({async availability(...args){
   trace.push(['availability',structuredClone(args),busy]);await hold;
   if(fail)throw Error('VM: графики недоступны.');
   return {rows:[{email:owner,working:{days:[2],start:'09:00',end:'18:00',timeZone:'UTC'}},null]};
  }}),async work(fn,report=tell){
   if(busy)return;
   busy=true;trace.push(['work:enter']);document.body.focus();tell('');report('');
   try{await fn();}catch(e){report(e.message);}finally{busy=false;trace.push(['work:exit']);}
  }});
 vm.runInContext(code.planner,ctx,{filename:'xpi/planner-ui.js'});
 ctx.PlannerUI.bind();
 const button=$('planHours'),box=$('planHoursRows');
 return {$,button,box,trace,writes,document,click:()=>button.onclick(),rows:()=>box.children.map(n=>n.textContent)};
}

function ordered(text,...parts){
 let at=0;
 for(const part of parts){
  const index=text.indexOf(part,at);
  assert.ok(index>=0,`Вне порядка или отсутствует: ${part}`);
  at=index+part.length;
 }
}
const cases=new Map([
 ['Исходник: порядок личных проверок и чтение часов внутри work',code=>{
  const start=code.meetings.split('function changePersonalStart(){')[1].split('function personalStartToday')[0];
  ordered(start,'boundedPersonalDate(', 'message.textContent=personalBoundOrderMessage','if(value!==null)field.value=value;',
   'personalStartAnchor=start;', 'clearPersonalBoundOrderMessage();', 'refreshPersonalRecurrence();');
  const input=code.meetings.split('function personalInput(){')[1].split("$('personalForm').onsubmit")[0];
  assert.equal((input.match(/personalOrderMessage\(/g)??[]).length,2);
  ordered(input,"start=allDayDate($('pStart'),'начало');","end=allDayDate($('pEnd'),'окончание');",'if(!(span>=86400000)||span%86400000!==0)', 'personalOrderMessage(allDay,',
   "start=localIso($('pStart'));","end=localIso($('pEnd'));",'if(end<=start)', 'personalOrderMessage(allDay,','const reminder=','return v;');
  const panel=code.planner.split('async function checkHours(){')[1].split('const dayControls')[0];
  assert.deepEqual(panel.match(/\bapi\.\w+\(/g),['api.availability(']);
  ordered(panel,'await work(async()=>{','const k=owner(),p=inputs();','api.availability(k,p,true);','if(!current())return;','box.replaceChildren(...r.rows.map', '},report);');
 }],
 ['Личное: min/max ограничивают перенос, но не ценой обратного порядка',async code=>{
  for(const allDay of [false,true]){
   const {bound,date,previews,writes}=await personal(code,allDay);
   const min=date('02'),max=date('04'),field={min,max},before=date('01'),after=date('05');
   assert.equal(bound({},before,after,allDay,true),before);
   assert.equal(bound(field,date('03'),after,allDay,true),date('03'));
   assert.equal(bound(field,before,after,allDay,true),min);
   assert.equal(bound(field,before,min,allDay,true),null);
   assert.equal(bound(field,after,before,allDay,false),max);
   assert.equal(bound(field,after,max,allDay,false),null);
   assert.equal(bound({min:max,max:min},date('03'),before,allDay,false),null);
   assert.deepEqual([previews,writes],[[],[]]);
  }
 }],
 ['Личное: отказ переноса, снятие предупреждения началом',async code=>{
  const h=await personal(code),{start,end,date,message}=h,old=end.value;
  end.max=date('02');h.edit(start,end.max);
  assert.equal(end.value,old);assert.equal(message.textContent,warning);
  h.edit(start,'');assert.equal(message.textContent,warning);
  h.edit(start,'2030-03-31T10:30','change');
  assert.equal(end.value,old);assert.equal(message.textContent,'','Начало исправлено: снять предупреждение');
  assert.deepEqual([h.previews,h.writes],[[],[]]);
 }],
 ['Личное: окончание input/change снимает только своё предупреждение',async code=>{
  for(const [allDay,event] of [[false,'input'],[true,'change']]){
   const h=await personal(code,allDay),{start,end,date,message}=h;
   end.max=date('02');h.edit(start,end.max);
   assert.equal(message.textContent,warning);
   h.edit(end,start.value,event);assert.equal(message.textContent,warning);
   end.max=date('03');h.edit(end,end.max,event);assert.equal(message.textContent,'');
   message.textContent='Другое сообщение.';
   h.edit(end,end.max,event);assert.equal(message.textContent,'Другое сообщение.');
   assert.deepEqual([h.previews,h.writes],[[],[]]);
  }
 }],
 ['Личное: разбор дат → порядок → остальные поля; точные ошибки',async code=>{
  for(const allDay of [false,true]){
   const h=await personal(code,allDay),{start,end,date}=h;
   start.value=date('02');end.max=start.value;h.$('pReminder').value='-1';
   end.value='';assert.throws(h.input,{message:allDay?'Недопустимая дата: окончание.':'Недопустимое местное время (возможен переход часов).'});
   end.value=start.value;assert.throws(h.input,{message:warning});
   end.max=date('03');assert.throws(h.input,{message:allDay?'Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.':'Окончание должно быть позже начала.'});
   end.value=end.max;assert.throws(h.input,{message:'Напоминание: целое число минут от 0 до 20100.'});
   h.$('pReminder').value='';
   end.max=end.value=start.value;
   await h.submit();assert.equal(h.$('status').textContent,warning);
   assert.equal(h.$('review').hidden,true);assert.deepEqual([h.previews,h.writes],[[],[]]);
   end.max=end.value=date('03');
   await h.submit();
   const wire=s=>new Date(allDay?`${s}T00:00Z`:s).toISOString();
   assert.deepEqual(h.previews,[[owner,wire(start.value),wire(end.value)]]);assert.deepEqual(h.writes,[]);
  }
 }],
 ['Личное: окончание за max не снимает предупреждение даже при верном порядке дат',async code=>{
  const h=await personal(code),{start,end,date,message}=h;
  end.max=date('02');h.edit(start,end.max);
  assert.equal(message.textContent,warning);
  h.edit(end,date('02','11:00'));
  assert.ok(end.value>start.value&&end.value>end.max);
  assert.equal(end.reportValidity(),false);
  assert.equal(message.textContent,warning,'Нельзя снимать предупреждение за пределом max');
  await h.submit();assert.deepEqual([h.previews,h.writes],[[],[]]);
 }],
 ['Часы: разметка, единственный вызов, точные тексты, фокус и отсутствие записей',async code=>{
  const h=planner(code),{$,button,box}=h;
  assert.equal(button.attrs.type,'button');assert.equal(button.textContent,'Рабочие часы');
  assert.equal($(button.attrs['aria-describedby']).textContent,'Графики запрашиваются отдельно. Время местное для каждого адресата.');
  assert.equal(box.attrs.role,'status');assert.equal(box.attrs['aria-live'],'polite');
  assert.deepEqual([h.trace,h.rows()],[[],[]]);
  button.focus();const pending=h.click();await h.click();await pending;
  const spec={start:'2030-04-02T09:00:00.000Z',end:'2030-04-02T18:00:00.000Z',duration:60,
   required:[guest],optional:[],resources:[],rooms:[],includeOptional:true};
  assert.deepEqual(h.trace,[['work:enter'],['availability',[owner,spec,true],true],['work:exit']]);
  assert.deepEqual(h.rows(),[`${owner} — Вт 09:00–18:00 (местное время участника)`,`${guest} — нет данных о рабочих часах`]);
  assert.equal($('planMessage').textContent,notice);assert.equal(h.document.activeElement,button);
  assert.equal($('timeline').children.length,0);assert.deepEqual(h.writes,[]);
  const failed=planner(code,{fail:true});await failed.click();
  assert.equal(failed.$('planMessage').textContent,'VM: графики недоступны.');
  assert.equal(failed.$('status').textContent,'');assert.deepEqual([failed.rows(),failed.writes],[[],[]]);
 }],
 ...['generation','owner'].map(change=>[`Часы: устаревший ответ при смене ${change}`,async code=>{
  for(const fail of [false,true]){
   let release;const hold=new Promise(resolve=>{release=resolve;});
   const h=planner(code,{hold,fail}),{$,button}=h;
   button.focus();const pending=h.click();
   assert.equal(h.trace[1]?.[0],'availability');
   if(change==='generation')$('planDate').fire('input');else $('owner').value='other@example.invalid';
   $('planMessage').textContent='Новый контекст.';
   release();await pending;
   assert.deepEqual(h.rows(),[],`Страж ${change}: не рисовать устаревшие строки`);
   assert.equal($('planMessage').textContent,'Новый контекст.');
   assert.equal(h.document.activeElement,h.document.body);assert.deepEqual(h.writes,[]);
  }
 }])
]);
for(const [name,check] of cases)test(name,()=>check(source));

const mutations=[
 ['meetings',' clearPersonalBoundOrderMessage();\n refreshPersonalRecurrence();',' refreshPersonalRecurrence();',[
  ['Исходник: порядок личных проверок и чтение часов внутри work',/Вне порядка или отсутствует: clearPersonalBoundOrderMessage/],
  ['Личное: отказ переноса, снятие предупреждения началом',/Начало исправлено: снять предупреждение/]]],
 ['planner',"const current=()=>gen===generation&&key===$('owner').value;","const current=()=>key===$('owner').value;",[
  ['Часы: устаревший ответ при смене generation',/Страж generation/]]],
 ['planner',"const current=()=>gen===generation&&key===$('owner').value;","const current=()=>gen===generation;",[
  ['Часы: устаревший ответ при смене owner',/Страж owner/]]]
];
for(const [file,before,after,expected] of mutations)test(`Мутация VM: ${expected.at(-1)[0]}`,async t=>{
 assert.equal(source[file].split(before).length,2,'Место мутации должно быть единственным');
 const mutant={...source,[file]:source[file].replace(before,()=>after)},failed=[];
 const want=new Map(expected);
 for(const [name,check] of cases){
  if(!want.has(name)){await check(mutant);continue;}
  await assert.rejects(async()=>check(mutant),{code:'ERR_ASSERTION',message:want.get(name)},name);
  failed.push(name);
 }
 assert.deepEqual(failed,[...want.keys()]);
 t.diagnostic(`${failed.length} из ${cases.size}: ${failed.join('; ')}`);
});
