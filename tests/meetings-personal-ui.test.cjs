// tests/meetings-personal-ui.test.cjs — вкладка «Личное событие» (xpi/meetings.js), DOM-проба
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
function harness(opts={}){
  const els=new Map(),last={input:null,seen:[]};
  function el(id){return{value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],tBodies:[{replaceChildren(){}}],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  function $(id){if(!els.has(id)){const e=el(id);if(id==='newForm'||id==='personalForm')e.reset=()=>{const names=id==='newForm'?['subject','body','location','required','optional','resources','start','end']:['pSubject','pBody','pLocation','pCategories','pReminder','pStart','pEnd'];for(const f of names){const x=els.get(f);if(x)x.value=''}for(const c of ['pAllDay']){const x=els.get(c);if(x)x.checked=false}};els.set(id,e)}return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={personalCreate:0,meetCreate:0,plannedCreate:0,meetConfirm:0,meetList:0};
  const pview=(key,v)=>({kind:'personal',owner:key,subject:v.subject,start:v.start,end:v.end,allDay:v.allDay,busy:v.busy,sensitivity:v.sensitivity,location:v.location,reminder:v.reminder===undefined?{set:false,minutes:0}:{set:true,minutes:v.reminder},categories:[...(v.categories||[])],body:v.body||'',token:'tok-p'});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),
    personalCreate:async(k,v)=>{calls.personalCreate++;last.input={key:k,input:v};last.seen.push({key:k,input:v});if(opts.personalCreate)return opts.personalCreate(k,v);return pview(k,{...v,body:opts.previewBody??v.body})},
    meetCreate:async(k,v)=>{calls.meetCreate++;return{kind:'create',owner:k,subject:v.subject,start:v.start,end:v.end,required:v.required,optional:v.optional,body:v.body,recipients:[...v.required,...v.optional],token:'tok-1'}},
    plannedCreate:async(k,v)=>{calls.plannedCreate++;return{kind:'create',owner:k,subject:v.subject,start:v.start,end:v.end,required:v.required,optional:v.optional,body:v.body,recipients:[...v.required,...v.optional],token:'tok-2'}},
    availability:async(k,p)=>({rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}),
    meetConfirm:async()=>{calls.meetConfirm++;return opts.confirm?opts.confirm():{accepted:true,verified:true,duplicate:false}},
    refresh:async()=>{},meetList:async()=>{calls.meetList++;return[]},meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>null,
    orgList:async()=>({items:[],pending:[]}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={calls:0,bind(){},reset(){},list:async()=>{OrganizerUI.calls++;return[]},isAction:()=>false,review(){throw Error('сводка организатора для личного события не вызывается')},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const setup=async(owner='a@dept.invalid')=>{$('owner').value=owner;$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';$('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';await tick();};
  const personal=async(fields={})=>{$('tabPersonal').onclick();await tick();$('pSubject').value='Личное';$('pStart').value='2030-01-15T09:00';$('pEnd').value='2030-01-15T10:00';for(const [k,v] of Object.entries(fields))$(k).value=v;};
  const preview=async(fields={})=>{await personal(fields);$('personalForm').onsubmit({preventDefault(){}});await tick();};
  return{$,calls,api,setup,preview,personal,last,OrganizerUI,document};
}
const draft={pSubject:'Консультация',pLocation:'Кабинет',pBody:'Заметка',pReminder:'15',pCategories:'Проект',
  pStart:'2030-01-15T11:30',pEnd:'2030-01-15T12:45',pBusy:'OOF',pSensitivity:'Private'};
async function keyboardForm(opts){
  const h=harness(opts),{$,document}=h,focus=[];
  const fields=Object.keys(draft).map($),buttons=['pPreview','send','cancel'].map($);
  document.body=document.createElement('body');document.activeElement=document.body;
  document.querySelectorAll=s=>s==='button'?buttons:s==='#controls input,#controls select,#controls textarea'?fields:[];
  for(const field of [...fields,...buttons]){
    let disabled=field.disabled;
    Object.defineProperty(field,'disabled',{get:()=>disabled,set(value){
      disabled=!!value;
      if(disabled&&document.activeElement===field)document.activeElement=document.body;
    }});
  }
  const values=()=>Object.fromEntries(Object.keys(draft).map(id=>[id,$(id).value]));
  for(const id of ['reviewHeading','send','cancel','pPreview']){
    const target=$(id);
    target.focus=()=>{
      const form=!$('controls').hidden&&!$('personalForm').hidden;
      const visible=!target.hidden&&(id==='pPreview'?form:!$('review').hidden);
      focus.push({id,visible,form,review:!$('review').hidden,controlsHidden:$('controls').hidden,
        unlocked:[...fields,...buttons].every(e=>!e.disabled),summary:$('reviewText').textContent,
        label:$('send').textContent,values:values()});
      if(visible&&!target.disabled)document.activeElement=target;
    };
  }
  await h.setup();await h.personal(draft);
  const form=$('personalForm');
  function enter(){
    // Неявная отправка по Enter: фокус остаётся в поле до блокировки формы.
    assert.equal($('pSubject').disabled,false);assert.equal($('pPreview').disabled,false);
    document.activeElement=$('pSubject');
    let prevented=false;
    const result=form.onsubmit({target:form,currentTarget:form,submitter:$('pPreview'),preventDefault(){prevented=true}});
    assert.equal(prevented,true);assert.ok([...fields,...buttons].every(e=>e.disabled));
    assert.equal(document.activeElement,document.body);
    return result;
  }
  return {...h,enter,focus,values};
}
function onlyPreview({calls}){
  assert.equal(calls.personalCreate,1);assert.equal(calls.meetConfirm,0);
  assert.equal(calls.meetCreate,0);assert.equal(calls.plannedCreate,0);
}
test('Enter: фокус один раз на заголовке готовой сводки после разблокировки, не на отправке',async()=>{
  const h=await keyboardForm(),{$,api,focus,document}=h,create=api.personalCreate;
  // Строка вложений добавляется после основной части сводки.
  api.personalCreate=async(...args)=>({...await create(...args),attachments:{count:1,names:['План.txt'],bytes:12}});
  await h.enter();await tick();onlyPreview(h);
  assert.deepEqual(focus.map(e=>e.id),['reviewHeading']);
  const [at]=focus;
  assert.ok(at.visible&&at.controlsHidden&&at.unlocked);assert.equal(at.label,'Создать событие');
  assert.equal(at.summary,$('reviewText').textContent);
  assert.match(at.summary,/Приглашения не отправляются.*\nТема: Консультация/);
  assert.match(at.summary,/Описание: Заметка\nВложения \(1\): План\.txt/);
  assert.equal(document.activeElement,$('reviewHeading'));
});
test('Назад после Enter: фокус на доступной кнопке проверки восстановленной формы',async()=>{
  const h=await keyboardForm(),{$,document,focus}=h;
  await h.enter();await tick();
  assert.equal($('review').hidden,false);assert.equal($('cancel').disabled,false);
  assert.ok(focus.every(e=>e.id==='reviewHeading'));
  document.activeElement=$('cancel');const before=focus.length;
  $('cancel').onclick();await tick();onlyPreview(h);
  assert.deepEqual(focus.slice(before).map(e=>e.id),['pPreview']);
  const at=focus[before];
  assert.ok(at.visible&&at.form&&at.unlocked&&!at.review);assert.deepEqual(at.values,draft);
  assert.equal(document.activeElement,$('pPreview'));assert.equal($('pPreview').disabled,false);
  assert.equal($('controls').hidden,false);assert.equal($('personalForm').hidden,false);
  assert.equal($('review').hidden,true);assert.deepEqual(h.values(),draft);
});
test('Enter: поздняя успешная сводка не забирает фокус со ссылки настроек',async()=>{
  const h=await keyboardForm(),{$,api,document}=h,create=api.personalCreate;
  let release;const gate=new Promise(resolve=>{release=resolve});
  api.personalCreate=async(...args)=>{const result=await create(...args);await gate;return result};
  const pending=h.enter();await tick();onlyPreview(h);
  assert.equal($('review').hidden,true);assert.equal($('pPreview').disabled,true);
  const link=document.createElement('a');document.activeElement=link;
  release();await pending;await tick();onlyPreview(h);
  assert.equal($('review').hidden,false);assert.match($('reviewText').textContent,/Тема: Консультация/);
  assert.equal($('send').disabled,false);assert.deepEqual(h.focus,[]);assert.equal(document.activeElement,link);
});
test('Enter: отказ API не переводит фокус на заголовок или кнопки',async()=>{
  const h=await keyboardForm({personalCreate:async()=>{throw Error('Отказ API')}}),{$}=h;
  await h.enter();await tick();onlyPreview(h);
  assert.match($('status').textContent,/Отказ API/);assert.equal($('review').hidden,true);
  assert.equal($('controls').hidden,false);assert.equal($('personalForm').hidden,false);
  assert.equal($('pPreview').disabled,false);assert.deepEqual(h.focus,[]);
});
test('вкладка «Личное событие» показывает свою форму и прячет остальные',async()=>{
  const h=harness();await h.setup();await h.personal();
  assert.equal(h.$('personalForm').hidden,false);assert.equal(h.$('newForm').hidden,true);
  assert.equal(h.$('orgPanel').hidden,true);assert.equal(h.$('replyPanel').hidden,true);
  assert.ok(h.$('pNoInvites'),'предупреждение об отсутствии приглашений присутствует в форме');
  h.$('tabNew').onclick();await tick();assert.equal(h.$('personalForm').hidden,true,'уход на другую вкладку скрывает форму');
});
test('предпросмотр личного события ничего не отправляет и не содержит участников',async()=>{
  const h=harness();await h.setup();await h.preview();
  assert.equal(h.calls.personalCreate,1);assert.equal(h.calls.meetConfirm,0);
  const i=h.last.input;assert.equal(i.key,'a@dept.invalid');
  assert.equal(i.input.subject,'Личное');
  for(const k of ['required','optional','resources'])assert.ok(!(k in i.input),'поля участников нет: '+k);
  // Ввод местный: в UTC могут измениться и минуты, и календарный день.
  assert.equal(i.input.start,new Date(2030,0,15,9,0).toISOString());
  assert.equal(i.input.end,new Date(2030,0,15,10,0).toISOString());
  assert.ok(Date.parse(i.input.end)>Date.parse(i.input.start));
  assert.equal(i.input.allDay,false);assert.equal(i.input.busy,'Busy');assert.equal(i.input.sensitivity,'Normal');
  assert.ok(!('reminder' in i.input),'пустое напоминание не передаётся');
});
test('сводка личного события говорит об отсутствии приглашений и меняет кнопку',async()=>{
  const h=harness();await h.setup();await h.preview();
  const t=h.$('reviewText').textContent,lines=t.split('\n');
  assert.ok(t.includes('Приглашения не отправляются'),t);
  assert.ok(!lines.some(l=>l.startsWith('Обязательные')),'участников в сводке нет');
  assert.ok(!lines.some(l=>l.startsWith('Ресурсы')),'ресурсов в сводке нет');
  assert.ok(lines.some(l=>l==='Тема: Личное'),t);
  assert.equal(h.$('send').textContent,'Создать событие');assert.equal(h.$('review').hidden,false);
});
async function bodyPreview(previewBody){
  const h=harness({previewBody}),pBody='Исходный текст формы';
  await h.setup();await h.preview({pBody});
  assert.equal(h.calls.personalCreate,1);assert.equal(h.last.input.input.body,pBody);
  assert.equal(h.$('review').hidden,false);assert.equal(h.calls.meetConfirm,0);
  assert.ok(!h.$('reviewText').textContent.includes(pBody));
  return h;
}
function noDisclosure(h){
  assert.equal(h.$('reviewBody').hidden,true);
  assert.equal(h.$('reviewBody').open,false);
  assert.equal(h.$('reviewBodyText').textContent,'');
}
const prefix199='📅 <b>Текст</b>\nСтрока & ещё'.padEnd(199,'я'),prefix200=prefix199+'Ю';
const longBody=(prefix200+'\n\n<i>Не разметка</i> & текст\n').padEnd(15999,'л')+'!';
function exactBody(h,body){
  assert.ok(h.$('reviewBodyText').textContent===body,'полный текст ответа API без изменений');
}
for(const [name,body,inline] of [
  ['пустое','',null],['только пробелы',' \n\t ',null],['короткое','Заметка','Заметка'],
  ['200 единиц UTF-16',prefix200,prefix200],
  ['201 единица UTF-16',prefix200+'!',prefix200+'…'],
  ['201 единица UTF-16, пара на границе',prefix199+'📅',prefix199+'…'],
  ['16000 единиц UTF-16',longBody,prefix200+'…'],
  ['16000 единиц UTF-16, пара на границе',prefix199+'📅'+longBody.slice(201),prefix199+'…']
])test('описание личного события из ответа API: '+name,async()=>{
  const h=await bodyPreview(body),summary=h.$('reviewText').textContent;
  if(inline===null)assert.ok(!summary.includes('Описание:'));
  else assert.deepEqual(summary.split('\nОписание: ').slice(1),[inline]);
  if(body.length<=200)return noDisclosure(h);
  assert.equal(h.$('reviewBody').hidden,false);
  assert.equal(h.$('reviewBody').open,false);
  exactBody(h,body);
});
for(const confirm of [false,true])test('полное описание очищается: '+(confirm?'подтверждение':'отмена'),async()=>{
  const h=await bodyPreview(longBody),details=h.$('reviewBody');
  details.open=true;details.ontoggle?.({target:details});await tick();
  assert.equal(h.calls.meetConfirm,0,'раскрытие описания не подтверждает событие');
  assert.equal(details.hidden,false);exactBody(h,longBody);
  if(confirm){h.$('send').onclick();h.$('send').onclick();}
  else h.$('cancel').onclick();
  await tick();assert.equal(h.calls.meetConfirm,confirm?1:0);
  assert.equal(h.$('review').hidden,true);noDisclosure(h);
  assert.equal(h.$('reviewText').textContent,'');
});
test('подтверждение создаёт событие, очищает форму и не отправляет повторно',async()=>{
  const h=harness();await h.setup();await h.preview();
  h.$('send').onclick();await tick();
  assert.equal(h.calls.meetConfirm,1);
  assert.equal(h.$('pSubject').value,'','форма очищена');
  assert.match(h.$('status').textContent,/Приглашения не отправлялись/);
  assert.match(h.$('status').textContent,/проверено чтением/);
  h.$('send').onclick();await tick();
  assert.equal(h.calls.meetConfirm,1,'повторный клик без нового предпросмотра не отправляет');
});
test('дубликат и непроверенная запись сообщаются разными текстами',async()=>{
  const h=harness({confirm:()=>({accepted:true,duplicate:true,verified:true})});await h.setup();await h.preview();
  h.$('send').onclick();await tick();assert.match(h.$('status').textContent,/Повторная отправка не выполнялась/);
  const h2=harness({confirm:()=>({accepted:true,duplicate:false,verified:false})});await h2.setup();await h2.preview();
  h2.$('send').onclick();await tick();assert.match(h2.$('status').textContent,/не подтверждено чтением/);
});
test('пустая тема и обратный порядок времени не доходят до API',async()=>{
  const h=harness();await h.setup();await h.personal();h.$('pSubject').value='   ';h.$('personalForm').onsubmit({preventDefault(){}});await tick();
  assert.equal(h.calls.personalCreate,0);assert.equal(h.last.input,null,'ввод не дошёл до API');assert.match(h.$('status').textContent,/тему/i);
  assert.equal(h.$('review').hidden,true,'сводка при ошибке не показывается');
  h.$('send').onclick();await tick();assert.equal(h.calls.meetConfirm,0,'без предпросмотра подтверждение невозможно');
  const h2=harness();await h2.setup();await h2.preview();h2.$('pEnd').value='2030-01-15T08:00';h2.$('personalForm').onsubmit({preventDefault(){}});await tick();
  assert.equal(h2.calls.personalCreate,1,'первый предпросмотр учтён');
  assert.match(h2.$('status').textContent,/позже начала/);assert.equal(h2.calls.personalCreate,1,'вторая попытка не дошла до API');
});
test('событие на весь день требует целых суток и даёт UTC-полночь',async()=>{
  const h=harness();await h.setup();await h.personal();h.$('pAllDay').checked=true;h.$('pStart').value='2030-01-15';h.$('pEnd').value='2030-01-15';
  h.$('personalForm').onsubmit({preventDefault(){}});await tick();
  assert.equal(h.calls.personalCreate,0,'окончание в тот же день не создаёт событие');assert.match(h.$('status').textContent,/целые дни/);
  const h2=harness();await h2.setup();await h2.personal();h2.$('pAllDay').checked=true;h2.$('pStart').value='2030-01-15';h2.$('pEnd').value='2030-01-17';
  h2.$('personalForm').onsubmit({preventDefault(){}});await tick();
  assert.equal(h2.calls.personalCreate,1);const i=h2.last.input.input;
  assert.equal(i.allDay,true);assert.equal(i.start,'2030-01-15T00:00:00.000Z');assert.equal(i.end,'2030-01-17T00:00:00.000Z');
});
test('напоминание: границы, пустое значение и передача числа',async()=>{
  const bad=harness();await bad.setup();await bad.preview({pReminder:'20101'});
  assert.equal(bad.calls.personalCreate,0,'недопустимое напоминание не доходит до API');assert.match(bad.$('status').textContent,/0 до 20100/);
  const h=harness();await h.setup();await h.preview({pReminder:'15'});assert.equal(h.last.input.input.reminder,15);
  const h2=harness();await h2.setup();await h2.preview({pReminder:'0'});assert.equal(h2.last.input.input.reminder,0);
  const frac=harness();await frac.setup();await frac.preview({pReminder:'1.5'});
  assert.equal(frac.calls.personalCreate,0,'дробное напоминание отклоняется');assert.match(frac.$('status').textContent,/0 до 20100/);
  const top=harness();await top.setup();await top.preview({pReminder:'20100'});assert.equal(top.calls.personalCreate,1,'верхняя граница напоминания принимается');assert.equal(top.last.input.input.reminder,20100);
});
test('категории: обрезка, порядок, дедупликация по регистру и лимит 20',async()=>{
  const h=harness();await h.setup();await h.preview({pCategories:' Проект, проект ,Отчёт;Проект '});
  assert.equal(JSON.stringify(h.last.input.input.categories),JSON.stringify(['Проект','Отчёт']));
  const h1=harness();await h1.setup();await h1.preview({pCategories:' Проект ,,  ,   ;Отчёт , '});
  assert.equal(JSON.stringify(h1.last.input.input.categories),JSON.stringify(['Проект','Отчёт']),'пустые сегменты отброшены');
  const many=Array.from({length:21},(_,i)=>'K'+i).join(',');
  const h2=harness();await h2.setup();await h2.preview({pCategories:many});
  assert.equal(h2.calls.personalCreate,0,'21 категория не доходит до API');assert.match(h2.$('status').textContent,/не больше 20/);
});
test('A→B→A сохраняет черновик личного события и не смешивает его с встречей',async()=>{
  const h=harness();await h.setup();await h.personal({pSubject:'Личное A',pCategories:'Проект',pReminder:'30',pStart:'2030-01-15T11:30',pEnd:'2030-01-15T12:45'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();assert.equal(h.$('switchNotice').hidden,false);
  h.$('switchConfirm').onclick();await tick();assert.equal(h.$('pSubject').value,'','B получает пустую форму');
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('pSubject').value,'Личное A');assert.equal(h.$('pCategories').value,'Проект');assert.equal(h.$('pReminder').value,'30');
  assert.equal(h.$('pStart').value,'2030-01-15T11:30','введённое начало не теряется');assert.equal(h.$('pEnd').value,'2030-01-15T12:45');
  assert.equal(h.$('subject').value,'','черновик встречи не подставлен в личную форму');
  assert.equal(h.calls.personalCreate+h.calls.meetCreate+h.calls.meetConfirm,0,'переключение ничего не отправляет');
});
test('черновики встречи и личного события живут раздельно',async()=>{
  const h=harness();await h.setup();
  h.$('subject').value='Планёрка';h.$('required').value='ivan@dept.invalid';
  h.$('tabPersonal').onclick();await tick();assert.equal(h.$('pSubject').value,'');
  h.$('pSubject').value='Личное';h.$('tabNew').onclick();await tick();
  assert.equal(h.$('subject').value,'Планёрка','черновик встречи вернулся');assert.equal(h.$('required').value,'ivan@dept.invalid');
  h.$('tabPersonal').onclick();await tick();assert.equal(h.$('pSubject').value,'Личное','черновик личного вернулся');
  assert.equal(h.calls.personalCreate+h.calls.meetCreate+h.calls.meetConfirm,0);
});
test('сводка строится из текущей формы, а не из прошлого предпросмотра',async()=>{
  const h=harness();await h.setup();await h.preview({pBusy:'OOF'});
  assert.match(h.$('reviewText').textContent,/Нет на месте/);
  h.$('pSensitivity').value='Private';h.$('personalForm').onsubmit({preventDefault(){}});await tick();
  assert.equal(h.calls.personalCreate,2);assert.match(h.$('reviewText').textContent,/Частный/);
  assert.equal(h.last.seen[0].input.busy,'OOF','первый предпросмотр сохранил свою занятость');
  assert.equal(h.last.seen[0].input.sensitivity,'Normal');assert.equal(h.last.seen[1].input.sensitivity,'Private','второй не унаследовал данные первого');
  assert.equal(h.calls.meetConfirm,0);
});