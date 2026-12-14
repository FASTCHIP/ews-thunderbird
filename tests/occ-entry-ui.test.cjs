'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/organizer-ui.js','utf8');
const page=fs.readFileSync('xpi/meetings.js','utf8');
const helpers=[/^function localOffset\(date\)\{\n(?: [^\n]*\n)+\}$/m,
 /^function localInstant\(date\)\{\n(?: [^\n]*\n)+\}$/m,/^function recDate\(value\)\{\n(?: [^\n]*\n)+\}$/m]
 .map(pattern=>{const match=page.match(pattern);assert.ok(match,String(pattern));return match[0];}).join('\n');
const start='2030-07-02T06:30:00Z';
const rows=['recurring','Occurrence','Exception','Single'].map(type=>({id:type,title:type,type,start,startTz:'America/Los_Angeles'}));
rows.push({id:'legacy',title:'Без типа',start});
const day={id:'day',type:'Occurrence',title:'Отпуск',dateOnly:true,start:'2030-07-02'};
rows.push({...day,startTz:'America/Los_Angeles'},{...day,id:'noZone',start:'2030-07-03'},
 {...day,id:'windows',start:'2030-07-04',startTz:'Pacific Standard Time'},
 {...day,id:'badDay',start:'2030-02-30',startTz:'UTC'},
 {...day,id:'timestamp',start,startTz:'UTC'},
 {...rows[0],id:'badTime',start:'invalid'});
rows.push({...rows[0],id:'next',start:'2030-07-09T06:30:00Z'});

test('подсказка даты меняется вместе со строкой серии',async()=>{
 const h=await harness();
 h.choose('recurring');
 assert.equal(h.date.value,'2030-07-01');
 h.choose('next');
 assert.equal(h.date.value,'2030-07-08');
 h.choose('Single');
 assert.equal(h.date.value,'');
});

test('весь день: дата в списке и подсказке не сдвигается накануне',async()=>{
 const {$,choose,date,ctx,calls}=await harness([],true);
 for(const [id,value] of [['day','2030-07-02'],['noZone','2030-07-03'],['windows','2030-07-04']]){
  choose(id);
  const option=$('orgEvent').selectedOptions[0];
  assert.deepEqual([option.textContent,date.value],[`${value} (весь день) — Отпуск`,value]);
  assert.equal(option.dataset.dateOnly,'true');
  assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
 }
 assert.deepEqual(calls,[]);
});

test('весь день: явная дата защищена до отказа от правок',async()=>{
 const {$,choose,date,ctx,calls}=await harness();
 date.value='2030-06-30';choose('day');
 assert.equal(date.value,'2030-06-30');
 assert.ok(ctx.OrganizerUI.unsavedEdit());
 choose('windows');
 assert.equal($('orgEvent').value,'day');
 assert.equal(date.value,'2030-06-30');
 ctx.pendingSwitch.navigate();
 assert.equal(date.value,'2030-07-04');
 assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
 assert.deepEqual(calls,[]);
});

test('неверная дата на весь день не становится временем или подсказкой',async()=>{
 const {$,choose,date,ctx,calls}=await harness();
 choose('recurring');
 for(const id of ['badDay','timestamp']){
  choose(id);
  const option=$('orgEvent').selectedOptions[0];
  assert.deepEqual([option.textContent,date.value],['— (весь день) — Отпуск','']);
  assert.equal(option.dataset.dateOnly,'true');
  assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
 }
 assert.deepEqual(calls,[]);
});

test('встреча по часам: местное время со смещением и исходные данные серии',async()=>{
 const {$,choose,date,ctx,calls}=await harness();
 choose('recurring');
 const option=$('orgEvent').selectedOptions[0];
 assert.equal(option.textContent,ctx.localInstant(new Date(start))+' — recurring');
 assert.equal(option.dataset.start,start);
 assert.equal(option.dataset.startTz,'America/Los_Angeles');
 assert.equal(option.dataset.dateOnly,undefined);
 assert.equal(date.value,'2030-07-01');
 choose('badTime');
 assert.equal($('orgEvent').selectedOptions[0].textContent,'— — recurring');
 assert.equal(date.value,'');
 assert.deepEqual(calls,[]);
});

async function harness(missing=[],west=false){
 const el=()=>({value:'',dataset:{},children:[],listeners:{},
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);},
  fire(type){for(const fn of this.listeners[type]??[])fn();}});
 const ids=['owner','orgEvent','orgPending','orgDetail','orgEdit','orgCancelBox','orgReason','orgWarning',
  'orgAbout','orgRoster','orgLoad','orgRefresh','orgChange','orgCancel','orgStart','orgEnd','occBox','occDate',
  'occStart','occEnd','occAudience','orgPanel','status'];
 const nodes=new Map(ids.filter(id=>!missing.includes(id)).map(id=>[id,el()]));
 const $=id=>nodes.get(id)??null;
 $('owner').value='organizer';
 const select=$('orgEvent'),box=$('occBox'),date=$('occDate'),calls=[];
 if(select)Object.defineProperty(select,'selectedOptions',{get(){return this.children.filter(n=>n.value===this.value);}});
 if(box)Object.assign(box,{hidden:true,open:false});
 let focused=null;
 if(date)date.focus=()=>{focused=date;};
 if($('orgRoster'))$('orgRoster').tBodies=[el()];
 const api=new Proxy({orgList:()=>({items:rows,pending:[]}),occPending:()=>[]},{get(target,name){
  return (...args)=>{calls.push([name,...args]);assert.ok(Object.hasOwn(target,name),String(name));return target[name](...args);};
 }});
 const ctx=vm.createContext({$,api,document:{createElement:el},RosterUI:{clear(){}},PlannerUI:{setEdit(){}},
  bound:'organizer|manage',epoch:1,busy:false,pendingSwitch:null,hideSwitch(){},work:fn=>fn(),
  warnSwitch(next,text){ctx.pendingSwitch={...next,text};},previewListedOccurrence:async()=>{}});
 if(west)vm.runInContext(`Date.prototype.toLocaleString=function(){
  return this.toLocaleDateString('en-US',{timeZone:'America/Los_Angeles'});
 }`,ctx);
 vm.runInContext(helpers,ctx,{filename:'meetings.js'});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 await ctx.OrganizerUI.list();
 calls.length=0;
 function choose(id){select.value=id;select.onchange();}
 return {$,ctx,box,date,choose,calls,get focused(){return focused;}};
}

const draft={occDate:'2030-07-03',occStart:'2030-07-03T10:00',occEnd:'2030-07-03T11:00',occAudience:'SendToNone'};
test('до открытия карточки каждое поле экземпляра защищено; возврат к подсказке чистый',async()=>{
 const {$,ctx,choose}=await harness();
 choose('Exception');
 assert.equal($('orgDetail').hidden,true);
 for(const [id,value] of Object.entries(draft)){
  const field=$(id),initial=field.value;
  field.value=value;field.fire('input');
  const edit=ctx.OrganizerUI.unsavedEdit();
  assert.ok(edit);
  ctx.busy=true;field.disabled=true;
  assert.equal(ctx.OrganizerUI.unsavedEdit(),edit);
  choose('next');
  assert.equal($('orgEvent').value,'Exception');
  ctx.busy=false;field.disabled=false;
  choose('next');
  assert.equal($('orgEvent').value,'Exception');
  assert.match(ctx.pendingSwitch.text,/экземпляр/iu);
  const stale=ctx.pendingSwitch.navigate;
  field.value=initial;field.fire('change');
  assert.equal(ctx.pendingSwitch,null);
  assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
  field.value=value;field.fire('change');stale();
  assert.equal($('orgEvent').value,'Exception');
  field.value=initial;field.fire('input');
 }
 choose('next');
 assert.equal($('orgEvent').value,'next');
 assert.equal(ctx.pendingSwitch,null);
});

test('новый предпросмотр отзывает согласие, после отказа от правок остаётся только новая подсказка',async()=>{
 const {$,ctx,choose,calls}=await harness();
 choose('recurring');
 for(const [id,value] of Object.entries(draft)){$(id).value=value;$(id).fire('change');}
 for(const id of ['orgLoad','orgRefresh']){
  await $(id).onclick();assert.ok(ctx.pendingSwitch);assert.match(ctx.pendingSwitch.text,/экземпляр/iu);
 }
 choose('next');
 const stale=ctx.pendingSwitch.navigate;
 await ctx.previewListedOccurrence('occurrence');
 assert.equal(ctx.pendingSwitch,null);
 stale();assert.equal($('orgEvent').value,'recurring');
 choose('next');ctx.pendingSwitch.navigate();
 assert.equal($('orgEvent').value,'next');
 assert.deepEqual(Object.keys(draft).map(id=>$(id).value),['2030-07-08','','','']);
 assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
 for(const [id,value] of Object.entries(draft))$(id).value=value;
 ctx.OrganizerUI.reset();
 assert.deepEqual(Object.keys(draft).map(id=>$(id).value),['','','','']);
 assert.deepEqual(calls,[]);
});

test('откат ящика отзывает поздний и уже показанный предпросмотр, но сохраняет ввод до подтверждения',async()=>{
 const nodes=new Map(),el=()=>({value:'',textContent:'',dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value);},
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},setAttribute(){}});
 const $=id=>{if(!nodes.has(id))nodes.set(id,el());return nodes.get(id);};
 $('orgRoster').tBodies=[el()];$('review').hidden=true;
 const fields=Object.keys(draft).map($);
 const document={getElementById:$,createElement:el,querySelectorAll:s=>s.includes('#controls')?fields:[]};
 const calendars=['first','other'].map(key=>({key,mail:key+'@example.invalid'}));
 let release,started,fail=false,writes=0;
 const waiting=new Promise(resolve=>{started=resolve;});
 const api={inspect:()=>{if(fail)throw Error('Ошибка проверки');return {calendars};},
  orgList:()=>({items:[rows[0],rows.at(-1)],pending:[]}),occPending:()=>[],refresh:async()=>{},
  orgInspect:()=>({kind:'seriesReadOnly',id:'master',stamp:'version',canChange:true,
   recurrence:{type:'Daily',interval:1,range:{start:'2030-07-01'}},exceptions:{},roster:{addresses:[],resources:[]}}),
  occCancelPreview:async(owner,id,{date,audience})=>{
   if(!release)await new Promise(resolve=>{release=resolve;started();});
   return {kind:'occCancel',owner,date,audience,old:{start,end:start},token:'temporary',index:1};
  },meetConfirm(){writes++;}};
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},setEdit(){},wallState:()=> 'valid'}});
 vm.runInContext(source,ctx);vm.runInContext(fs.readFileSync('xpi/meetings.js','utf8'),ctx);
 await new Promise(resolve=>setImmediate(resolve));
 $('owner').value='first';await $('tabOrg').onclick();
 $('orgEvent').value='recurring';await $('orgEvent').onchange();
 await $('orgLoad').onclick();
 assert.equal(ctx.OrganizerUI.unsavedEdit(),null);
 $('orgMasterSubject').value='Тема серии';
 for(const [id,value] of Object.entries(draft))$(id).value=value;
 await $('tabNew').onclick();
 assert.match($('switchText').textContent,/серии и экземпляра/iu);
 $('switchStay').onclick();
 $('orgMasterSubject').value='';
 const change=()=>{$('owner').value='other';return $('owner').onchange();};
 const preview=$('occCancelPreview').onclick();
 await waiting;await change();release();await preview;
 assert.equal($('owner').value,'first');assert.equal($('review').hidden,true);
 await $('occCancelPreview').onclick();assert.equal($('review').hidden,false);
 await change();assert.equal($('review').hidden,true);assert.match($('switchText').textContent,/экземпляр/iu);
 await $('send').onclick();assert.equal(writes,0);
 $('switchStay').onclick();assert.equal($('owner').value,'first');
 fail=true;await change();await $('switchConfirm').onclick();
 assert.equal($('owner').value,'first');assert.deepEqual(fields.map(f=>f.value),Object.values(draft));
 fail=false;await change();await $('switchConfirm').onclick();
 assert.equal($('owner').value,'other');assert.deepEqual(fields.map(f=>f.value),['','','','']);
});

test('выбор строки серии раскрывает форму и подставляет дату в поясе серии без вызовов API',async()=>{
 for(const type of ['recurring','Occurrence','Exception']){
  const h=await harness();
  h.choose(type);
  assert.equal(h.box.hidden,false);
  assert.equal(h.box.open,true);
  assert.equal(h.date.value,'2030-07-01');
  assert.equal(h.focused,h.date);
  assert.deepEqual(h.calls,[]);
 }
});

test('выбор разовой встречи оставляет форму серии закрытой',async()=>{
 const h=await harness();
 h.choose('Single');
 assert.equal(h.box.open,false);
 h.choose('legacy');
 assert.equal(h.box.hidden,true);
 assert.equal(h.box.open,false);
 assert.equal(h.date.value,'');
 assert.equal(h.focused,null);
 assert.deepEqual(h.calls,[]);
});

test('указанная дата экземпляра сохраняется',async()=>{
 const h=await harness();
 h.date.value='2030-06-30';
 h.choose('Exception');
 assert.equal(h.box.open,true);
 assert.equal(h.date.value,'2030-06-30');
 assert.equal(h.focused,h.date);
 assert.deepEqual(h.calls,[]);
});

test('отсутствующие элементы и пустой выбор не вызывают ошибок',async()=>{
 for(const missing of [[],['occBox'],['occDate'],['occBox','occDate','orgRoster','orgDetail'],['orgEvent','orgLoad','orgStart']]){
  const h=await harness(missing);
  if(!missing.includes('orgEvent')){
   assert.doesNotThrow(()=>h.choose(''));
   assert.doesNotThrow(()=>h.choose('Occurrence'));
  }
  assert.deepEqual(h.calls,[]);
 }
});
