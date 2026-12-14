'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const read=name=>readFileSync(`xpi/${name}`,'utf8');
const planner=read('planner-ui.js'),meetings=read('meetings.js'),html=read('meetings.html');
const owner='qa@example.invalid',key=`${owner}|personal`;
const walk=node=>[node,...node.children.flatMap(walk)];
const replaceOnce=(code,from,to)=>{
 assert.equal(code.split(from).length,2,`Ожидалось ровно одно место для мутации: ${from}`);
 return code.replace(from,to);
};
const withoutKeepManual=()=>replaceOnce(planner,'if(!keepManual)manual=false;','manual=false;');

function dom(){
 let active,body;
 const accepts=(el,selector)=>{
  const [,tag,attr]=/^([\w-]*)(?:\[data-([\w-]+)\])?$/.exec(selector)??[];
  assert.notEqual(tag,undefined,`Неизвестный селектор: ${selector}`);
  return (!tag||el.tag===tag)&&(!attr||Object.hasOwn(el.dataset,attr));
 };
 class Element{
  constructor(tag,attrs={}){
   this.tag=tag;this.tagName=tag.toUpperCase();this.attrs=attrs;this.id=attrs.id;
   this.type=attrs.type;this.value=attrs.value??'';this.min=attrs.min??'';this.max=attrs.max??'';
   this.dataset={};this.children=[];this.handlers=new Map();this.classList={toggle(){}};
   for(const flag of ['hidden','checked','open','disabled'])this[flag]=Object.hasOwn(attrs,flag);
   this.text='';
  }
  get disabled(){return this.locked;}
  set disabled(value){this.locked=value;if(value&&active===this)active=body;}
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  get visible(){return !this.hidden&&(!this.parentElement||this.parentElement.visible);}
  get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(value){this.replaceChildren();this.text=String(value);}
  get elements(){return this.querySelectorAll('input,select,textarea,button');}
  append(...nodes){for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);}}
  remove(){if(!this.parentElement)return;const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);this.parentElement=null;}
  replaceChildren(...nodes){if(active!==this&&this.contains(active))active=body;for(const child of [...this.children])child.remove();this.text='';this.append(...nodes);}
  contains(node){return walk(this).includes(node);}
  querySelectorAll(selectors){return walk(this).slice(1).filter(el=>selectors.split(',').some(s=>accepts(el,s)));}
  closest(selector){for(let el=this;el;el=el.parentElement){if(selector.startsWith('#')?el.id===selector.slice(1):accepts(el,selector))return el;}return null;}
  matches(selector){assert.equal(selector,':disabled');return this.disabled;}
  getAttribute(name){return this.attrs[name]??null;}
  setAttribute(name,value){this.attrs[name]=String(value);if(name==='min'||name==='max')this[name]=String(value);}
  removeAttribute(name){delete this.attrs[name];if(name==='min'||name==='max')this[name]='';}
  reportValidity(){return this.disabled||((!Object.hasOwn(this.attrs,'required')||!!this.value)&&(!this.value||!this.min||this.value>=this.min)&&(!this.value||!this.max||this.value<=this.max));}
  reset(){for(const el of this.elements){el.checked=Object.hasOwn(el.attrs,'checked');el.value=el.attrs.value??'';}this.emit('reset');}
  focus(){if(this.visible&&this.isConnected&&!this.disabled)active=this;}
  scrollIntoView(){}
  addEventListener(type,fn){if(!this.handlers.has(type))this.handlers.set(type,new Set());this.handlers.get(type).add(fn);}
  emit(type,props={}){
   const event={type,target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...props};
   for(const fn of capture.handlers.get(type)??[])fn(event);
   const results=[];
   for(let el=this;el;el=(['input','change','click','keydown','submit'].includes(type)?el.parentElement:null)){
    event.currentTarget=el;
    for(const fn of el.handlers.get(type)??[])results.push(fn(event));
    if(el[`on${type}`])results.push(el[`on${type}`](event));
   }
   return {event,done:Promise.all(results)};
  }
  click(){assert.ok(this.visible&&!this.disabled,`Кнопка ${this.id} недоступна`);this.focus();return this.emit('click').done;}
 }
 // Нужная подмножина HTML: реальные id, родители, атрибуты и варианты select.
 const root=new Element('root'),capture=new Element('document'),stack=[root];
 for(const token of html.match(/<[^>]+>|[^<]+/g)){
  if(token.startsWith('<!'))continue;
  if(token.startsWith('</')){assert.equal(stack.pop().tag,token.slice(2,-1));continue;}
  const tag=/^<([\w-]+)/.exec(token)?.[1],parent=stack.at(-1);
  if(!tag){parent.text+=token;continue;}
  const attrs=Object.fromEntries([...token.slice(tag.length+1,-1).matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const el=new Element(tag,attrs);parent.append(el);
  if(!/^(meta|link|input|br|hr|img)$/.test(tag))stack.push(el);
 }
 body=walk(root).find(n=>n.tag==='body');active=body;
 for(const el of body.querySelectorAll('select'))el.value=(el.children.find(n=>Object.hasOwn(n.attrs,'selected'))??el.children[0])?.value??'';
 const $=id=>walk(body).find(n=>n.id===id)??null;
 const document={body,get activeElement(){return active;},getElementById:$,createElement:n=>new Element(n),
  addEventListener:(...args)=>capture.addEventListener(...args),querySelectorAll:s=>s.startsWith('#controls ')?$('controls').querySelectorAll(s.replaceAll('#controls ','')):body.querySelectorAll(s)};
 return {$,document};
}

async function harness({plannerCode=planner,meetingCode=meetings,now='2030-03-30T23:30:00Z'}={}){
 const {$,document}=dom(),calls=[],requests=[];
 let availability,previewError,confirmError;
 class Clock extends Date{
  constructor(...args){super(...(args.length?args:[now]));}
  static now(){return Date.parse(now);}
 }
 const preview=(kind,k,v)=>({...v,owner:k,kind,token:`test.${kind}`});
 const api={
  inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:async()=>({items:[],pending:[]}),
  availability:async(k,p)=>{
   assert.equal(k,owner);requests.push(structuredClone(p));
   if(availability)await availability();
   const end=new Date(Date.parse(p.start)+p.duration*60000).toISOString();
   return {start:p.start,count:4,rows:[{email:owner,role:'Organizer',slots:'0000'}],choices:[{index:0,start:p.start,end,optionalConflicts:[]}]};
  },
  directorySearch:async()=>({complete:true,items:[{name:'Тест',email:'guest@example.invalid'}]}),
  plannedCreate:async(k,v,g)=>{calls.push(['plannedCreate',k,structuredClone(v),structuredClone(g)]);if(previewError)throw previewError;return preview('create',k,v);},
  meetCreate:async(k,v)=>{calls.push(['meetCreate',k,structuredClone(v)]);return preview('create',k,v);},
  personalCreate:async(k,v)=>{calls.push(['personalCreate',k,structuredClone(v)]);return preview('personal',k,v);},
  meetConfirm:async token=>{calls.push(['meetConfirm',token]);if(confirmError)throw confirmError;return {accepted:true,verified:true};}
 };
 const ctx=vm.createContext({document,location:{hash:''},browser:{ewsReader:api},Date:Clock});
 const run=(code,filename)=>vm.runInContext(code,ctx,{filename});
 for(const file of ['roster-ui.js','organizer-ui.js'])run(read(file),`xpi/${file}`);
 run(plannerCode,'xpi/planner-ui.js');run(meetingCode,'xpi/meetings.js');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');assert.equal($('owner').value,owner);
 $('subject').value='VM: встреча';
 const edit=(id,value,event='input')=>{$(id).value=value;return $(id).emit(event).done;};
 const click=id=>$(id).click();
 return {$,document,ctx,ui:ctx.PlannerUI,calls,requests,edit,click,
  submit:(form='newForm')=>$(form).emit('submit').done,
  async check(day){if(day)$('planDate').value=day;await click('planCheck');},
  async choose(){const b=$('planChoices').children[0];assert.ok(b,$('status').textContent);await b.click();assert.ok(ctx.PlannerUI.guard());},
  hold(){let release;const p=new Promise(resolve=>{release=resolve;});availability=()=>p;return ()=>{availability=null;release();};},
  offline(){availability=()=>{throw Error('VM: нет ответа о занятости');};},
  refusePreview(){previewError=Error('VM: слот уже занят');},
  refuseConfirm(){confirmError=Error('VM: подтверждение отклонено');},
  async reopen(){await click('tabNew');await click('tabPersonal');},
  times:()=>[$('pStart').value,$('pEnd').value],
  allDay:()=>{$('pAllDay').checked=true;return $('pAllDay').emit('change').done;},
  draft:()=>structuredClone(run(`personalDrafts.get(${JSON.stringify(key)})`,'qa: чтение черновика'))
 };
}

const selected=h=>({guard:!!h.ui.guard(),manual:h.ui.manual(),stale:h.ui.stale(),gate:!h.$('planTimeGate').hidden,label:!h.$('planSelection').hidden});
const none=(manual=false,stale=true)=>({guard:false,manual,stale,gate:stale,label:false});
const noSlot='Сдвиг отзывает выбранный слот';
const manualKept='Сдвиг сохраняет явный ручной режим';
const endShift='Перенос сохраняет длительность';
function noSelection(h){assert.equal(!!h.ui.guard(),false,noSlot);assert.equal(h.$('planSelection').hidden,true);}
async function step(h,id,day,start,end){
 const count=h.requests.length;
 await h.click(id);
 noSelection(h);
 assert.equal(h.$('planDate').value,day);
 assert.equal(h.requests.length-count,1);
 assert.deepEqual([h.requests.at(-1).start,h.requests.at(-1).end],[start,end]);
 assert.deepEqual([h.$('planFrom').value,h.$('planUntil').value],['09:15','11:30']);
 assert.equal(h.document.activeElement,h.$(id));
}
function windowAt(h){h.$('planFrom').value='09:15';h.$('planUntil').value='11:30';}

test('Статичный nav: по одному запросу на переход в обе стороны через март/апрель и летнее/зимнее время',async()=>{
 const h=await harness();windowAt(h);
 assert.deepEqual(h.$('planDayNav').querySelectorAll('button').map(b=>b.id),['planPrevDay','planNextDay','planToday']);
 for(const [from,id,to,utc] of [
  ['2030-03-31','planNextDay','2030-04-01','07:15/09:30'],['2030-04-01','planPrevDay','2030-03-31','07:15/09:30'],
  ['2030-03-30','planNextDay','2030-03-31','07:15/09:30'],['2030-03-31','planPrevDay','2030-03-30','08:15/10:30'],
  ['2030-10-26','planNextDay','2030-10-27','08:15/10:30'],['2030-10-27','planPrevDay','2030-10-26','07:15/09:30'],
  ['2030-04-02','planToday','2030-03-31','07:15/09:30']
 ]){
  await h.check(from);await h.choose();
  await step(h,id,to,...utc.split('/').map(time=>`${to}T${time}:00.000Z`));
  assert.deepEqual(selected(h),none());
 }
 await h.click('planToday');assert.equal(h.requests.length,14);assert.deepEqual(h.calls,[]);
});

test('Ожидание ответа: повтор того же клика не сдвигает дату; с отказом проверки предпросмотр и отправка блокируются',async()=>{
 const h=await harness();await h.check('2030-03-31');await h.choose();
 const release=h.hold(),button=h.$('planNextDay'),pending=h.click(button.id);
 try{
  noSelection(h);assert.equal(button.disabled,true);assert.equal(h.document.activeElement,h.document.body);
  assert.equal(h.$('planDate').value,'2030-04-01');assert.equal(h.requests.length,2);
  await button.emit('click').done;assert.equal(h.requests.length,2);assert.equal(h.$('planDate').value,'2030-04-01');
 }finally{release();await pending;}
 assert.equal(h.document.activeElement,button);
 h.offline();await h.click('planPrevDay');assert.equal(h.requests.length,3);assert.match(h.$('status').textContent,/нет ответа/);
 await h.submit();assert.match(h.$('status').textContent,/больше не проверено/);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').emit('click').done;
 assert.deepEqual(h.calls,[]);
});

test('Границы min/max планировщика: допустимые края, выход за них и «Сегодня» вне интервала',async()=>{
 const h=await harness(),date=h.$('planDate');
 Object.assign(date,{value:'2030-04-02',min:'2030-04-02',max:'2030-04-03'});
 await h.click('planPrevDay');await h.click('planToday');assert.equal(date.value,'2030-04-02');assert.equal(h.requests.length,0);
 await h.click('planNextDay');await h.click('planNextDay');assert.equal(date.value,'2030-04-03');assert.equal(h.requests.length,1);
 await h.click('planPrevDay');assert.equal(date.value,'2030-04-02');assert.equal(h.requests.length,2);
});

async function manualShift(h,id='planPrevDay'){
 await h.check('2030-03-31');await h.choose();await h.click('planNextDay');
 await h.click('planManualTime');assert.deepEqual(selected(h),none(true,false));
 await h.click(id);noSelection(h);
 assert.equal(h.ui.manual(),true,manualKept);
 assert.deepEqual(selected(h),none(true,false));assert.equal(h.requests.length,3);
}
const manualWarning=/Время выбрано вручную без проверки занятости/;

test('Ручное согласие на прежнее время сохраняется, а отправка требует явно помеченный предпросмотр и отдельное подтверждение',async()=>{
 const h=await harness();await manualShift(h);
 assert.deepEqual(h.calls,[]);await h.$('send').emit('click').done;assert.deepEqual(h.calls,[]);
 await h.submit();assert.equal(h.$('review').hidden,false);assert.match(h.$('reviewText').textContent,manualWarning);
 assert.deepEqual(h.calls.map(([op])=>op),['meetCreate']);
 assert.equal(h.calls[0][2].start,'2030-03-31T07:00:00.000Z');
 await h.click('cancel');await h.$('send').emit('click').done;
 assert.deepEqual(h.calls.map(([op])=>op),['meetCreate']);
});

test('Закрыто: после нового проверенного выбора отзыв слота блокирует предпросмотр до нового согласия',async()=>{
 const h=await harness();await manualShift(h,'planNextDay');
 const accepted=h.$('start').value;await h.choose();const newTime=h.$('start').value;
 assert.equal(accepted,'2030-03-31T09:00');assert.equal(newTime,'2030-04-02T09:00');
 assert.deepEqual(selected(h),{guard:true,manual:false,stale:false,gate:false,label:true});
 h.offline();await h.click('planNextDay');assert.equal(h.requests.length,4);
 assert.match(h.$('status').textContent,/нет ответа о занятости/);
 assert.deepEqual(selected(h),none());
 assert.equal(h.$('start').value,newTime);
 await h.submit();assert.match(h.$('status').textContent,/больше не проверено/);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').emit('click').done;assert.deepEqual(h.calls,[]);
 await h.click('planManualTime');assert.deepEqual(selected(h),none(true,false));
 await h.submit();assert.deepEqual(h.calls.map(([op])=>op),['meetCreate']);
 assert.equal(h.calls[0][2].start,'2030-04-02T07:00:00.000Z');
 assert.equal(h.$('review').hidden,false);assert.match(h.$('reviewText').textContent,manualWarning);
 await h.click('send');assert.deepEqual(h.calls.map(([op])=>op),['meetCreate','meetConfirm']);
});

const paths=[
 ['planInput',h=>h.edit('planFrom','09:30')],
 ['добавление из справочника',async h=>{await h.click('directoryFind');await h.$('directoryHits').children[0].children[1].click();}],
 ['guard только читает',h=>assert.ok(h.ui.guard())],
 ['invalidate()',h=>h.ui.invalidate()],
 ['invalidate(false)',h=>h.ui.invalidate(false)],
 ['смена режима на весь день',h=>{h.$('allDay').checked=true;return h.$('allDay').emit('change').done;}],
 ['ошибка plannedCreate',async h=>{h.refusePreview();await h.submit();assert.match(h.$('status').textContent,/слот уже занят/);}],
 ['ошибка подтверждения',async h=>{h.refuseConfirm();await h.submit();await h.click('send');assert.match(h.$('status').textContent,/подтверждение отклонено/);}],
 ['повторный planCheck',h=>h.check()],
 ['clearResults()',h=>h.ui.clearResults()],
 ['setEdit(null)',h=>h.ui.setEdit(null)],
 ['resetOwner()',h=>h.ui.resetOwner()]
];

test('Все ветви сброса по умолчанию совпадают с безусловным прежним сбросом; guard ничего не сбрасывает',async()=>{
 for(const [name,act] of paths){
  for(const polarity of [false,true]){
   const states=[];
   for(const plannerCode of [planner,withoutKeepManual()]){
    const h=await harness({plannerCode});await h.check('2030-03-31');await h.choose();
    // Уравниваем входы двух версий через обработчик (не пользовательский клик по скрытой кнопке).
    if(polarity)await h.$('planManualTime').onclick();
    const before=selected(h),node=h.$('timeline').children[0];
    assert.deepEqual(before,{guard:true,manual:polarity,stale:false,gate:false,label:true},name);
    await act(h);
    const after=selected(h);
    const expected=none(false,!['resetOwner()','invalidate(false)'].includes(name));
    if(name==='ошибка plannedCreate')expected.label=true; // bindPreview восстанавливает только подпись.
    assert.deepEqual(after,name==='guard только читает'?before:expected,name);
    const sameNode=node===h.$('timeline').children[0];
    assert.equal(sameNode,['guard только читает','повторный planCheck'].includes(name),name);
    states.push({after,sameNode});
   }
   assert.deepEqual(states[0],states[1],name);
  }
 }
});

test('Отзыв во время запроса: поздний ответ не возвращает выбор и не снимает stale даже после invalidate(false)',async()=>{
 const h=await harness();await h.check('2030-03-31');await h.choose();
 const release=h.hold(),pending=h.click('planNextDay');
 try{
  assert.equal(h.requests.length,2);
  h.ui.invalidate(false);assert.deepEqual(selected(h),none());
 }finally{release();await pending;}
 assert.deepEqual(selected(h),none());assert.equal(h.$('planChoices').children.length,0);
 await h.submit();assert.match(h.$('status').textContent,/больше не проверено/);assert.deepEqual(h.calls,[]);
 h.ui.resetOwner();assert.deepEqual(selected(h),none(false,false));
});

test('Редактирование: статичный nav и смена ящика отзывают слот через настоящий RosterUI',async()=>{
 const h=await harness();const {$,ctx,ui}=h;
 $('newForm').hidden=true;$('orgPanel').hidden=false;
 $('orgDetail').hidden=false;$('orgEdit').hidden=false;
 Object.assign($('orgStart'),{value:'2030-03-31T09:00'});Object.assign($('orgEnd'),{value:'2030-03-31T10:00'});
 ctx.RosterUI.start({owner,canChange:true,att:[]});ui.setEdit({});
 for(const act of [()=>h.click('planNextDay'),()=>h.edit('orgStart','2030-04-02T09:00'),()=>{
  $('owner').value='other@example.invalid';return $('owner').emit('change').done;
 }]){
  await h.check('2030-03-31');await h.choose();const done=act();
  try{
   noSelection(h);assert.equal($('rosterTimeGate').hidden,false);assert.throws(()=>ctx.RosterUI.draft(),/больше не проверено/);
  }finally{await done;}
 }
 assert.equal(h.requests.length,4);assert.deepEqual(h.calls,[]);
});

async function personal(h,allDay=false){await h.click('tabPersonal');if(allDay)await h.allDay();}
function keydown(h,props){return h.$('pStart').emit('keydown',props).event.defaultPrevented;}
function endIs(h,end){assert.equal(h.times()[1],end,endShift);}

test('Обычное событие: минуты через DST, фильтр Alt+Home и восстановление последнего валидного startAnchor',async()=>{
 const h=await harness();await personal(h);
 await h.edit('pStart','2030-03-30T01:30');endIs(h,'2030-03-30T02:30');
 await h.edit('pStart','2030-03-31T01:30','change');endIs(h,'2030-03-31T03:30');
 await h.edit('pStart','2030-04-02T01:30');endIs(h,'2030-04-02T02:30');
 const before=h.times();
 for(const props of [{key:'Home'},{key:'End',altKey:true},...['ctrlKey','metaKey','shiftKey','defaultPrevented'].map(flag=>({key:'Home',altKey:true,[flag]:true}))]){
  assert.equal(keydown(h,props),!!props.defaultPrevented);assert.deepEqual(h.times(),before);
 }
 assert.equal(h.$('pEnd').emit('keydown',{key:'Home',altKey:true}).event.defaultPrevented,false);
 assert.deepEqual(h.times(),before);
 await h.edit('pStart','');await h.reopen();
 assert.equal(h.draft().startAnchor,before[0]);assert.equal(h.draft().endEdited,false);
 assert.equal(keydown(h,{key:'Home',altKey:true}),true);assert.deepEqual(h.times(),['2030-03-31T01:30','2030-03-31T03:30']);
 assert.deepEqual(h.calls,[]);
});

test('Весь день: ручной конец определяет длительность в днях и не отключает перенос; конец исключающий',async()=>{
 const h=await harness();await personal(h,true);
 await h.edit('pEnd','2030-04-03');await h.edit('pStart','2030-10-26');endIs(h,'2030-10-29');
 await h.reopen();assert.equal(h.draft().startAnchor,'2030-10-26');assert.equal(h.draft().endEdited,false);
 assert.equal(keydown(h,{key:'Home',altKey:true}),true);assert.deepEqual(h.times(),['2030-03-31','2030-04-03']);
 h.$('pSubject').value='Целые дни';await h.submit('personalForm');
 assert.deepEqual(h.calls.map(([op,,v])=>[op,v.start,v.end,v.allDay]),[['personalCreate','2030-03-31T00:00:00.000Z','2030-04-03T00:00:00.000Z',true]]);
});

test('Личный черновик: пустой не сохраняется; endEdited без других данных сохраняется; после создания не воскресает',async()=>{
 const h=await harness();await personal(h);const [start,end]=h.times();
 await h.reopen();assert.equal(h.draft(),undefined);
 await h.edit('pEnd','2030-04-02T12:00');await h.edit('pEnd',end,'change');
 assert.deepEqual(h.times(),[start,end]);await h.reopen();
 assert.equal(h.draft().endEdited,true);assert.equal(h.draft().startAnchor,start);
 await h.edit('pStart','2030-04-02T08:30');endIs(h,end);
 h.$('pSubject').value='Ручной конец';await h.edit('pEnd','2030-04-02T11:00');
 await h.reopen();assert.equal(h.draft().endEdited,true);assert.equal(h.draft().startAnchor,'2030-04-02T08:30');
 await h.submit('personalForm');await h.click('send');assert.equal(h.draft(),undefined);
 await h.reopen();assert.equal(h.draft(),undefined);assert.equal(h.$('pSubject').value,'');assert.deepEqual(h.times(),[start,end]);
 await h.edit('pStart','2030-04-02T08:30');endIs(h,'2030-04-02T09:30');
 assert.deepEqual(h.calls.map(([op])=>op),['personalCreate','meetConfirm']);
});

for(const allDay of [false,true])test(`Личное событие (${allDay?'весь день':'по часам'}): перенос окончания и Alt+Home упираются в добавленные min/max (закрыто в grid193)`,async()=>{
 const h=await harness();await personal(h,allDay);const {$}=h,cap=allDay?'2030-04-03':'2030-04-02T10:30';
 for(const id of ['pStart','pEnd']){assert.equal($(id).min,'');assert.equal($(id).max,'');}
 $('pEnd').max=cap;
 if(allDay)await h.edit('pEnd','2030-04-02');
 await h.edit('pStart',`2030-04-02${allDay?'':'T10:00'}`);
 assert.equal($('pEnd').value,cap,'Автоперенос обязан остановиться на max');
 assert.equal($('pEnd').reportValidity(),true,'Автоперенос не может вывести окончание за max');
 assert.ok($('pEnd').value>$('pStart').value,'Окончание обязано остаться позже начала');
 $('pStart').min=`2030-04-01${allDay?'':'T10:00'}`;
 assert.equal(keydown(h,{key:'Home',altKey:true}),true);
 assert.equal($('pStart').value,`2030-04-01${allDay?'':'T10:00'}`,'Alt+Home обязан остановиться на min');
 assert.equal($('pStart').reportValidity(),true);
 assert.ok($('pEnd').value>$('pStart').value);
 assert.deepEqual(h.calls,[]);
});

test('Негативный контроль 1: убрать перепроверку — проверка отзыва слота краснеет',async()=>{
 const h=await harness({plannerCode:replaceOnce(planner,'await work(()=>refresh(true));','await Promise.resolve();')});
 windowAt(h);await h.check('2030-03-31');await h.choose();
 await assert.rejects(step(h,'planNextDay','2030-04-01','2030-04-01T07:15:00.000Z','2030-04-01T09:30:00.000Z'),
  {code:'ERR_ASSERTION',message:new RegExp(noSlot),actual:true,expected:false});
 assert.equal(h.requests.length,1);
});

test('Негативный контроль 2: безусловный сброс — проверка сохранения ручного режима краснеет',async()=>{
 const h=await harness({plannerCode:withoutKeepManual()});
 await assert.rejects(manualShift(h),{code:'ERR_ASSERTION',message:new RegExp(manualKept),actual:false,expected:true});
 assert.equal(h.requests.length,3);
});

test('Негативный контроль 3: убрать присваивание конца — проверка длительности краснеет',async()=>{
 const code=replaceOnce(meetings,"$('pEnd').value=allDay?shifted.toISOString().slice(0,10):formatLocal(shifted);",'');
 const h=await harness({meetingCode:code});await personal(h);const initial=h.times()[1];
 await h.edit('pStart','2030-03-30T01:30');
 assert.throws(()=>endIs(h,'2030-03-30T02:30'),{code:'ERR_ASSERTION',message:new RegExp(endShift),actual:initial,expected:'2030-03-30T02:30'});
 assert.equal(initial,'2030-03-31T03:00');
});

test('Негативный контроль 4: без ограничения min/max перенос и «сегодня» выходят за границы',async()=>{
 const code=replaceOnce(replaceOnce(meetings,'if(value!==null)field.value=value;','field.value=allDay?shifted.toISOString().slice(0,10):formatLocal(shifted);'),
  'if(value===null)return;\n start.value=value;','start.value=allDay?today:today+(start.value||personalStartAnchor||personalDefaultTimes[0]).slice(10);');
 const h=await harness({meetingCode:code});await personal(h);const {$}=h;
 $('pEnd').max='2030-04-02T10:30';
 await h.edit('pStart','2030-04-02T10:00');
 assert.throws(()=>assert.equal($('pEnd').value,'2030-04-02T10:30'),{code:'ERR_ASSERTION',actual:$('pEnd').value});
 assert.equal($('pEnd').value,'2030-04-02T11:00');
 $('pStart').min='2030-04-01T10:00';
 assert.equal(keydown(h,{key:'Home',altKey:true}),true);
 assert.equal($('pStart').value,'2030-03-31T10:00');
});
