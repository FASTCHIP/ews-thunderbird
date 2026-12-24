const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const archive=process.env.EWS_SERIES_XPI_DIR;
if(archive!==undefined)assert.ok(archive.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const read=name=>readFileSync(require('node:path').join(archive??'xpi',name),'utf8');
const html=read('meetings.html'),script=read('meetings.js');
const key='calendar@example.invalid';
const dates=['2028-02-29','2028-03-01','2028-03-02','2028-03-03'];

async function openPage(method,create,availability){
 const personal=method==='personalCreate',els=new Map(),calls=[];
 const element=()=>({value:'',checked:false,textContent:'',dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},querySelectorAll(){return [];},
  listeners:{},addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);},
  emit(type){return Promise.all((this.listeners[type]||[]).map(fn=>fn.call(this,{type,target:this})));}});
 for(const [tag,id] of html.matchAll(/<[a-z]+\b[^>]*\bid="([^"]+)"[^>]*>/g))
  els.set(id,{...element(),value:tag.match(/\bvalue="([^"]*)"/)?.[1]||'',hidden:tag.includes(' hidden')});
 const $=id=>els.get(id),buttons=Array.from(html.matchAll(/<button\b[^>]*\bid="([^"]+)"/g),m=>$(m[1]));
 const document={getElementById:$,createElement:element,querySelectorAll:selector=>selector==='button'?buttons:[]};
 const api=new Proxy({},{get:(_,name)=>async(owner,draft,guard)=>{
  calls.push(name);
  if(name==='inspect')return {calendars:[{key,mail:key}]};
  if(availability&&name==='availability')return availability(owner,draft);
  assert.equal(name,method);
  return create(owner,draft,guard);
 }});
 const scope=vm.createContext({document,location:{hash:''},browser:{ewsReader:api},RosterUI:{bind(){}},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 if(availability)vm.runInContext(read('planner-ui.js'),scope,{filename:'planner-ui.js'});
 else scope.PlannerUI={bind(){},clearResults(){},wallState:()=>'unique',
  guard:()=>method==='plannedCreate'?{spec:{}}:null,manual:()=>false,stale:()=>false};
 vm.runInContext(script,scope,{filename:'meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 if(personal)await $('tabPersonal').onclick();
 assert.deepEqual(calls.splice(0),['inspect']);
 $(personal?'pSubject':'subject').value='Проверка';
 $(personal?'pStart':'start').value='2028-02-29T10:00';
 $(personal?'pEnd':'end').value='2028-02-29T11:00';
 return {$,calls};
}

async function page(method){
 const personal=method==='personalCreate';
 let response;
 const {$,calls}=await openPage(method,(owner,draft)=>({
  ...draft,owner,kind:personal?'personal':'create',token:'preview',...response
 }));
 return async(data,repeat=true,keep=false)=>{
  response=data;
  $(personal?'pRecPattern':'recPattern').value=repeat?'Daily':'';
  await $(personal?'personalForm':'newForm').onsubmit({preventDefault(){}});
  assert.equal($('review').hidden,false);
  const text=$('reviewText').textContent;
  assert.match(text,/Проверка/);
  if(!keep){
   $('cancel').onclick();
   assert.equal($('reviewText').textContent,'');
  }
  assert.deepEqual(calls.splice(0),[method]);
  return text;
 };
}

for(const method of ['meetCreate','plannedCreate','personalCreate'])test(method+': прогноз только для текущего повтора',async()=>{
 const preview=await page(method),base=await preview({});
 assert.match(base,/Повтор/);
 assert.doesNotMatch(base,/исключений сервера/);
 for(const n of [4,1,2,3]){
  const text=await preview({recurrenceDates:dates.slice(0,n)});
  assert.ok(text.startsWith(base));
  const forecast=text.slice(base.length);
  assert.deepEqual(forecast.match(/\d{4}-\d{2}-\d{2}/g),dates.slice(0,Math.min(n,3)));
  assert.match(forecast,/по правилу.*без учёта исключений сервера/i);
 }
 for(const recurrenceDates of [null,[],dates[0],[dates[0],'2027-02-29'],['2028-04-31'],['2028-2-01'],['2028-03-01T00:00Z'],[null],[dates[0],dates[0]],[dates[1],dates[0]]])
  assert.equal(await preview({recurrenceDates}),base);
 assert.equal(await preview({recurrenceDates:dates},false),await preview({},false));
 assert.match(await preview({recurrenceDates:dates},true,true),/исключений сервера/);
 assert.equal(await preview({}),base);
});

function controllerRuntime(){
 const scope=vm.createContext({URL});
 if(archive===undefined){
  for(const name of ['core','recurrence','meeting-wire','planner-wire','meeting-controller','organizer-controller','occurrence-controller'])
   vm.runInContext(read(name+'.js'),scope,{filename:name+'.js'});
  return scope;
 }
 // Выполняем только фабрику из сборки, без запуска Thunderbird.
 const api=read('api.js');
 const start=api.indexOf('function makeEwsRuntime(URL){');
 const end=api.indexOf('return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};',start);
 assert.ok(start>=0&&end>start,'В api.js не найдена фабрика makeEwsRuntime');
 const runtime=api.slice(start,api.indexOf(';',end)+1)+'\n}';
 return vm.runInContext(`(${runtime})(URL)`,scope,{filename:'api.js'});
}

// Синтетический DOM ответа Exchange: организатор и участник свободны весь день UTC.
function freeBusyParser({soap,m,t}){
 const node=(namespaceURI,localName,...children)=>({namespaceURI,localName,children});
 const row=()=>node(m,'FreeBusyResponse',
  {...node(m,'ResponseMessage',{...node(m,'ResponseCode'),textContent:'NoError'}),
   getAttribute:name=>name==='ResponseClass'?'Success':null},
  node(m,'FreeBusyView',{...node(t,'FreeBusyViewType'),textContent:'MergedOnly'},
   {...node(t,'MergedFreeBusy'),textContent:'0'.repeat(96)}));
 return {parseFromString(reply){
  assert.equal(reply,'local-free-busy');
  return {documentElement:node(soap,'Envelope',node(soap,'Body',
   node(m,'GetUserAvailabilityResponse',node(m,'FreeBusyResponseArray',row(),row()))))};
 }};
}

async function controllerPage(method,day){
 const personal=method==='personalCreate',form=personal?'personalForm':'newForm';
 const {OccurrenceController:Controller,Ews}=controllerRuntime(),reads=[],views=[],drafts=[];
 const planned=method==='plannedCreate',guards=[];
 const b={key,email:key,ready:true,gen:1,c:{getProperty:()=>false}};
 let seq=0;
 const ctl=new Controller({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:x=>x===b,
  credentials:async binding=>{reads.push(['credentials',binding.key]);return {};},
  parser:()=>planned?freeBusyParser(Ews):null,uuid:()=>`local-${++seq}`,
  async call(binding,auth,op,body){
   reads.push([op,body]);
   assert.equal(binding,b);
   if(planned&&op==='GetUserAvailability')return 'local-free-busy';
   assert.equal(op,'GetFolder');
   return {id:'local-calendar'};
  }});
 // Черновик, выбор доступных интервалов и прогноз обрабатывает контроллер.
 ctl.W={...ctl.W,parseFolder:(_,reply)=>reply.id};
 ctl.confirm=()=>{reads.push(['confirm']);assert.fail('Предпросмотр не должен подтверждать запись');};
 const prefix=[['credentials',key],['GetFolder',ctl.W.folderRequest('calendar','')],
  ['GetFolder',ctl.W.folderRequest('calendar',key)]];
 const {$,calls}=await openPage(method,async(owner,draft,guard)=>{
  assert.equal(owner,key);
  drafts.push(structuredClone(draft));
  if(planned)guards.push(structuredClone(guard));
  const view=planned?await ctl.previewPlanned(owner,draft,guard):
   personal?await ctl.previewPersonal(owner,draft):await ctl.previewCreate(owner,draft);
  views.push(structuredClone(view));
  return view;
 },planned?ctl.availability.bind(ctl):undefined);
 // datetime-local: сохраняем дату начала правила по UTC при любом смещении.
 for(const [id,hour] of [[personal?'pStart':'start','10'],[personal?'pEnd':'end','11']]){
  const d=new Date(`${day}T${hour}:00Z`);
  $(id).value=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
 }
 $(personal?'pBusy':'busy').value='Busy';$(personal?'pSensitivity':'sensitivity').value='Normal';
 async function submit(pattern){
  assert.equal($('controls').hidden,false);
  assert.equal($(form).hidden,false);
  if(pattern!==undefined)$(personal?'pRecPattern':'recPattern').value=pattern;
  await $(form).onsubmit({preventDefault(){}});
  assert.equal($('review').hidden,false,$('message')?.textContent);
  return $('reviewText').textContent;
 }
 return {$,submit,drafts,views,calls,reads,prefix,guards};
}
const personalPage=day=>controllerPage('personalCreate',day);

test('Личное событие: прогноз из формы на границе февраля и марта',async()=>{
 const {$,submit,drafts,views,calls,reads,prefix}=await personalPage('2028-02-29');
 const text=await submit('Daily');
 assert.deepEqual(drafts[0].recurrence,{type:'Daily',interval:1,range:{kind:'none'}});
 assert.deepEqual(views[0].recurrenceDates,dates.slice(0,3));
 assert.match(text,/Первые даты: 2028-02-29, 2028-03-01, 2028-03-02 \(расчёт по правилу, без учёта исключений сервера\)/);
 assert.deepEqual(reads,prefix);
 await $('cancel').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('reviewText').textContent,'');
 assert.deepEqual(calls,['personalCreate']);
 assert.deepEqual(reads,prefix);
 $('pSubject').value='Без серии';
 const next=await submit('');
 assert.match(next,/Без серии/);
 assert.doesNotMatch(next,/Первые даты|исключений сервера|2028-03-01|2028-03-02|Повтор:/);
 assert.equal(Object.hasOwn(drafts[1],'recurrence'),false);
 assert.equal(Object.hasOwn(views[1],'recurrenceDates'),false);
 assert.deepEqual(calls,['personalCreate','personalCreate']);
 assert.deepEqual(reads,[...prefix,...prefix]);
});

test('Личное событие: локальный прогноз на 31-е число и сокращение серии',async()=>{
 const {$,submit,drafts,views,calls,reads,prefix}=await personalPage('2028-01-31');
 function change(id,value,event){
  const field=$(id);
  assert.equal(field.hidden,false,id);
  assert.ok(!field.disabled,id);
  field.value=value;
  field.emit(event);
 }
 assert.equal($('personalForm').hidden,false);
 change('pRecPattern','AbsoluteMonthly','change');
 assert.equal($('pRecOptions').hidden,false);
 assert.equal($('pRecDayOfMonthRow').hidden,false);
 change('pRecDayOfMonth','31','input');
 change('pRecEndKind','count','change');
 async function forecast(count,expected){
  assert.equal($('pRecCountRow').hidden,false);
  change('pRecCount',String(count),'input');
  const text=await submit();
  assert.deepEqual(calls.splice(0),['personalCreate']);
  assert.deepEqual(reads.splice(0),prefix);
  const draft=drafts.at(-1);
  assert.equal(draft.start,'2028-01-31T10:00:00.000Z');
  assert.equal(draft.end,'2028-01-31T11:00:00.000Z');
  assert.deepEqual(draft.recurrence,{type:'AbsoluteMonthly',interval:1,dayOfMonth:31,range:{kind:'count',count}});
  assert.deepEqual(views.at(-1).recurrenceDates,expected);
  assert.deepEqual(text.split('\n').filter(line=>line.includes('Первые даты:')),
   [`Первые даты: ${expected.join(', ')} (расчёт по правилу, без учёта исключений сервера).`]);
  return text;
 }
 // Пропуск коротких месяцев проверяем только для местного расчёта, не для Exchange.
 await forecast(3,['2028-01-31','2028-03-31','2028-05-31']);
 await $('cancel').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('reviewText').textContent,'');
 assert.deepEqual(calls,[]);
 assert.deepEqual(reads,[]);
 const shorter=await forecast(2,['2028-01-31','2028-03-31']);
 assert.doesNotMatch(shorter,/2028-05-31/);
});

function weeklyFields($,rec){
 const week=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
 function field(id){
  const el=$(id);
  assert.equal(el.hidden,false,id);
  assert.ok(!el.disabled,id);
  return el;
 }
 function change(id,value,event='change'){
  const el=field(id);
  el.value=value;
  el.emit(event);
 }
 function select(days){
  field(rec+'Days');
  for(const day of week){
   const box=field(rec+day);
   assert.equal(box.value,day);
   if(box.checked!==days.includes(day)){
    box.checked=days.includes(day);
    box.emit('change');
   }
  }
  assert.deepEqual(week.filter(day=>$(rec+day).checked),days);
 }
 field(rec==='rec'?'recurrenceBlock':'pRecurrenceBlock');
 for(const [id,value] of [[rec+'Pattern','Weekly'],[rec+'EndKind','date']]){
  const options=html.match(new RegExp(`<select\\b[^>]*\\bid="${id}"[^>]*>(.*?)</select>`,'s'));
  assert.ok(options,id);
  assert.match(options[1],new RegExp(`<option\\b[^>]*\\bvalue="${value}"`));
 }
 function input(id,type){
  const tag=html.match(new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`));
  assert.ok(tag,id);
  assert.match(tag[0],new RegExp(`\\btype="${type}"`));
 }
 input(rec+'EndDate','date');
 for(const day of week)input(rec+day,'checkbox');
 change(rec+'Pattern','Weekly');
 field(rec+'Options');
 assert.equal(field(rec+'Interval').value,'1');
 select(['Tuesday','Friday']);
 change(rec+'EndKind','date');
 function until(end){
  field(rec+'EndDateRow');
  change(rec+'EndDate',end,'input');
 }
 until('2028-03-07');
 return {field,select,until,change};
}

test('Встреча: еженедельный прогноз до указанной даты включительно и возврат к форме',async()=>{
 const {$,submit,drafts,views,calls,reads,prefix}=await controllerPage('meetCreate','2028-02-29');
 const guest='guest@example.invalid';
 const {field,change,until}=weeklyFields($,'rec');
 change('required',guest,'input');
 function idle(){
  field('controls');field('newForm');field('previewCreate');
  assert.equal($('review').hidden,true);
  assert.equal($('reviewText').textContent,'');
  assert.deepEqual(calls,[]);
  assert.deepEqual(reads,[]);
  assert.deepEqual(drafts,[]);
  assert.deepEqual(views,[]);
 }
 async function forecast(end,label,expected){
  idle();
  assert.equal(field('required').value,guest);
  assert.equal(field('recMessage').textContent,'');
  const summary=`Повтор: еженедельно — вторник, пятница; до ${label} включительно`;
  assert.ok(field('recSummary').textContent.includes(summary));
  const text=await submit();
  assert.deepEqual(calls.splice(0),['meetCreate']);
  assert.deepEqual(reads.splice(0),prefix);
  assert.deepEqual(drafts.splice(0),[{
   subject:'Проверка',body:'',location:'',busy:'Busy',sensitivity:'Normal',categories:[],
   required:[guest],optional:[],resources:[],start:'2028-02-29T10:00:00.000Z',end:'2028-02-29T11:00:00.000Z',
   recurrence:{type:'Weekly',interval:1,days:['Tuesday','Friday'],range:{kind:'date',end}}
  }]);
  assert.equal(views.length,1);
  const view=views.shift();
  assert.equal(view.kind,'create');
  assert.equal(view.owner,key);
  assert.deepEqual(view.required,[guest]);
  assert.deepEqual(view.recurrenceDates,expected);
  assert.ok(text.includes(`Обязательные: ${guest}`));
  assert.ok(text.includes(summary));
  assert.deepEqual(text.split('\n').filter(line=>line.includes('Первые даты:')),
   [`Первые даты: ${expected.join(', ')} (расчёт по правилу, без учёта исключений сервера).`]);
  await field('cancel').onclick();
  idle();
  return text;
 }
 await forecast('2028-03-07','07.03.2028',['2028-02-29','2028-03-03','2028-03-07']);
 until('2028-03-03');
 const shorter=await forecast('2028-03-03','03.03.2028',['2028-02-29','2028-03-03']);
 assert.doesNotMatch(shorter,/2028-03-07|07\.03\.2028/);
});

test('Планировщик: выбранный слот допускает повтор, возврат не подтверждает встречу',async()=>{
 const day='2096-02-29',guest='guest@example.invalid';
 const {$,submit,drafts,views,calls,reads,prefix,guards}=await controllerPage('plannedCreate',day);
 // Окно целиком в одном дне и по местному времени, и по UTC.
 const east=new Date(day+'T12:00').getTimezoneOffset()<0;
 const from=east?'16:00':'08:00',until=east?'17:00':'09:00';
 const start=new Date(day+'T'+from).toISOString(),end=new Date(day+'T'+until).toISOString();
 for(const [id,value] of Object.entries({required:guest,planDate:day,planFrom:from,planUntil:until,planDuration:'60'})){
  $(id).value=value;await $(id).emit('input');
 }
 await $('planCheck').onclick();
 assert.deepEqual(calls.splice(0),['availability'],$('status').textContent);
 assert.equal($('planChoices').children.length,1,$('status').textContent);
 const check=reads.at(-1);
 assert.deepEqual(reads.splice(0),[...prefix,check]);
 assert.equal(check[0],'GetUserAvailability');
 assert.ok(check[1].includes(guest)&&check[1].includes(key));
 await $('planChoices').children[0].emit('click');
 assert.equal($('start').value,day+'T'+from);
 assert.equal($('end').value,day+'T'+until);
 const guard={spec:{start,end,duration:60,required:[guest],optional:[],resources:[],rooms:[],
  includeOptional:$('includeOptional').checked},optionalConflicts:[]};
 for(const pattern of ['Daily','']){
  assert.equal($('recurrenceBlock').hidden,false);
  assert.ok(!$('recPattern').disabled);
  $('recPattern').value=pattern;await $('recPattern').emit('change');
  assert.equal($('recMessage').textContent,'');
  assert.ok(!$('previewCreate').disabled);
  const text=await submit();
  assert.deepEqual(guards.splice(0),[guard]);
  const draft=drafts.shift(),view=views.shift();
  assert.equal(draft.start,start);assert.equal(draft.end,end);
  assert.deepEqual(draft.required,[guest]);
  assert.equal(view.kind,'create');assert.deepEqual(view.optionalConflicts,[]);
  if(pattern){
   assert.deepEqual(draft.recurrence,{type:'Daily',interval:1,range:{kind:'none'}});
   assert.deepEqual(view.recurrenceDates,['2096-02-29','2096-03-01','2096-03-02']);
   assert.match(text,/Повтор: ежедневно/);
   assert.match(text,/Первые даты: 2096-02-29, 2096-03-01, 2096-03-02 \(расчёт по правилу, без учёта исключений сервера\)/);
  }else{
   assert.equal(Object.hasOwn(draft,'recurrence'),false);
   assert.equal(Object.hasOwn(view,'recurrenceDates'),false);
   assert.deepEqual(text.split('\n').filter(line=>line.startsWith('Повтор:')),['Повтор: нет']);
   assert.doesNotMatch(text,/ежедневно|Первые даты|исключений сервера|2096-03-0[12]/);
  }
  await $('cancel').onclick();
  assert.equal($('review').hidden,true);assert.equal($('reviewText').textContent,'');
  assert.equal($('controls').hidden,false);assert.equal($('newForm').hidden,false);
  assert.deepEqual(calls.splice(0),['plannedCreate']);
  assert.deepEqual(reads.splice(0),[...prefix,check]);
 }
});

async function weeklyPage(){
 const {$,submit,drafts,views,calls,reads,prefix}=await personalPage('2028-02-29');
 const {field,select,until}=weeklyFields($,'pRec');
 field('personalForm');
 function idle(){
  assert.deepEqual(calls,[]);
  assert.deepEqual(reads,[]);
  assert.deepEqual(drafts,[]);
  assert.deepEqual(views,[]);
  assert.equal($('controls').hidden,false);
  assert.equal($('personalForm').hidden,false);
  assert.equal($('review').hidden,true);
  assert.equal($('reviewText').textContent,'');
 }
 async function forecast(days,end,expected){
  assert.equal(field('pRecMessage').textContent,'');
  field('pRecSummary');
  const text=await submit();
  assert.deepEqual(calls.splice(0),['personalCreate']);
  assert.deepEqual(reads.splice(0),prefix);
  assert.deepEqual(drafts.splice(0),[{
   subject:'Проверка',body:'',location:'',allDay:false,busy:'Busy',sensitivity:'Normal',categories:[],
   start:'2028-02-29T10:00:00.000Z',end:'2028-02-29T11:00:00.000Z',
   recurrence:{type:'Weekly',interval:1,days,range:{kind:'date',end}}
  }]);
  assert.deepEqual(views.splice(0).map(view=>view.recurrenceDates),[expected]);
  assert.deepEqual(text.split('\n').filter(line=>line.includes('Первые даты:')),
   [`Первые даты: ${expected.join(', ')} (расчёт по правилу, без учёта исключений сервера).`]);
  return text;
 }
 async function back(){
  await $('cancel').onclick();
  idle();
 }
 return {$,select,until,forecast,back,idle};
}

test('Личное событие: вторник и пятница, прогноз до выбранной даты включительно',async()=>{
 const {forecast,back,until}=await weeklyPage();
 const days=['Tuesday','Friday'];
 const first=await forecast(days,'2028-03-07',['2028-02-29','2028-03-03','2028-03-07']);
 assert.match(first,/Повтор: еженедельно — вторник, пятница; до 07\.03\.2028 включительно/);
 await back();
 until('2028-03-03');
 const shorter=await forecast(days,'2028-03-03',['2028-02-29','2028-03-03']);
 assert.doesNotMatch(shorter,/2028-03-07|07\.03\.2028/);
 await back();
});

test('Личное событие: без дней недели предпросмотр запрещён до исправления',async()=>{
 const {$,select,forecast,back,idle}=await weeklyPage();
 await forecast(['Tuesday','Friday'],'2028-03-07',['2028-02-29','2028-03-03','2028-03-07']);
 await back();
 select([]);
 const error='Выберите хотя бы один день недели.';
 assert.equal($('pRecMessage').textContent,error);
 await $('personalForm').onsubmit({preventDefault(){}});
 idle();
 assert.equal($('pRecMessage').hidden,false);
 assert.equal($('pRecMessage').textContent,error);
 assert.equal($('pRecSummary').hidden,true);
 assert.equal($('pRecSummary').textContent,'');
 select(['Tuesday']);
 const corrected=await forecast(['Tuesday'],'2028-03-07',['2028-02-29','2028-03-07']);
 assert.doesNotMatch(corrected,/2028-03-03|пятница|Выберите хотя бы один день недели/);
 await back();
});
