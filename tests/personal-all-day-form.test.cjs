'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename='xpi/meetings.js';
const source=readFileSync(filename,'utf8');
const owner='a@dept.invalid',subject='Личное событие',token='personal-preview-token';
const timed=['2030-01-31T09:15','2030-01-31T10:45'];
const midnight=day=>`${day}T00:00:00.000Z`;
const previewCall=(start,end,allDay)=>['personalCreate',owner,{
  subject,body:'',location:'',start,end,allDay,busy:'Busy',sensitivity:'Normal',categories:[]
}];

function element(attrs={},textContent=''){
  const attributes=new Map(Object.entries(attrs)),events=new Map();
  let value=attrs.value??'';
  return {
    textContent,dataset:{},hidden:attributes.has('hidden'),disabled:attributes.has('disabled'),checked:false,
    get type(){return attributes.get('type')??'text';},
    set type(type){attributes.set('type',type);this.value=value;},
    get value(){return value;},
    set value(next){
      // Как у input: невозможная календарная дата становится пустым значением.
      if(this.type==='date'&&next){
        const d=new Date(midnight(next));
        if(!/^\d{4}-\d{2}-\d{2}$/.test(next)||!Number.isFinite(+d)||d.toISOString().slice(0,10)!==next)next='';
      }
      if(this.type==='datetime-local'&&next&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(next))next='';
      value=next;
    },
    getAttribute:name=>attributes.get(name)??null,
    setAttribute:(name,val)=>attributes.set(name,val),
    removeAttribute:name=>attributes.delete(name),
    addEventListener(name,fn){events.set(name,fn);},
    change(){events.get('change')?.();},
    reportValidity(){return this.disabled||!attributes.has('required')||!!value;},
    append(){},replaceChildren(){}
  };
}

async function harness(code=source){
  const elements=new Map(),calls=[];
  function readElements(markup){
    const ids=[];
    for(const [,attrs,text] of markup.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>([^<]*)/gi)){
      const props=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
      elements.set(props.id,element(props,text));
      ids.push(props.id);
    }
    return ids;
  }
  const personal=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
  readElements(html.replace(personal,''));
  readElements(personal);
  const $=id=>elements.get(id)??null;
  const form=$('personalForm'),dateFields=[$('pStart'),$('pEnd')];
  const fieldIds=[...personal.matchAll(/<(?:input|select|textarea)\b[^<>]*\bid="([^"]+)"/g)].map(([,id])=>id);
  const recurrence=personal.match(/<fieldset id="pRecurrenceBlock"[\s\S]*?id="pRecSummary"/)[0];
  form.elements=fieldIds.map(id=>{
    const field=$(id);
    field.closest=selector=>selector==='#pRecurrenceBlock'&&recurrence.includes(`id="${id}"`)?$('pRecurrenceBlock'):null;
    return field;
  });
  const api=new Proxy({
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token}),
    meetConfirm:()=>({accepted:true,verified:true})
  },{get(target,name){return async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    assert.equal(typeof target[name],'function',`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  const document={getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]};
  const PlannerUI={bind(){},clearResults(){},wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  class Clock extends Date{constructor(...args){super(...(args.length?args:[2030,0,15,12]));}}
  new vm.Script(code,{filename}).runInNewContext({Date:Clock,document,location:{hash:''},browser:{ewsReader:api},
    PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('status').textContent,'','страница инициализировалась без ошибок');
  await $('tabPersonal').onclick();
  assert.equal(form.hidden,false);
  assert.deepEqual(calls,[['inspect']]);
  $('pSubject').value=subject;
  const h={$,calls,values:()=>dateFields.map(field=>field.value),types:()=>dateFields.map(field=>field.type),
    dates:(start,end)=>{dateFields[0].value=start;dateFields[1].value=end;},
    allDay:checked=>{$('pAllDay').checked=checked;$('pAllDay').change();},
    submit:()=>form.onsubmit({preventDefault(){}}),send:()=>$('send').onclick(),
    reopen:async()=>{
      await $('tabNew').onclick();
      assert.equal(form.hidden,true);
      await $('tabPersonal').onclick();
      assert.equal(form.hidden,false);
    }};
  return h;
}

const labels=h=>['pStartLabel','pEndLabel'].map(id=>h.$(id).textContent);
const dateLine=h=>h.$('reviewText').textContent.split('\n')[4];
const datesOnly='Сводка на весь день показывает только календарные даты';
function checkDatesOnly(h,expected){assert.equal(dateLine(h),`Весь день: ${expected}`,datesOnly);}

test('Выбор даты остаётся доступен, часы скрыты, введённые значения обоих режимов не теряются',async()=>{
  const h=await harness();
  h.dates(...timed);
  h.allDay(true);
  assert.deepEqual(h.types(),['date','date']);
  assert.deepEqual(h.values(),['2030-01-31','2030-02-01']);
  assert.deepEqual(labels(h),['Дата начала','Дата окончания (не включается)']);
  for(const id of ['pStart','pEnd']){
    assert.equal(h.$(id).disabled,false);
    assert.equal(h.$(id).hidden,false);
    assert.equal(h.$(id).getAttribute('aria-describedby'),'pAllDayHint');
  }
  assert.equal(h.$('pAllDayHint').hidden,false);
  assert.equal(h.$('pAllDayHint').textContent,'Укажите даты без времени. Дата окончания не входит в событие.');
  const edited=['2030-02-04','2030-02-06'];
  h.dates(...edited);
  h.allDay(false);
  assert.deepEqual(h.types(),['datetime-local','datetime-local']);
  assert.deepEqual(labels(h),['Начало','Окончание']);
  assert.equal(h.$('pAllDayHint').hidden,true);
  assert.deepEqual(['pStart','pEnd'].map(id=>h.$(id).getAttribute('aria-describedby')),[null,null]);
  assert.deepEqual(h.values(),timed);
  h.allDay(true);
  assert.deepEqual(h.values(),edited,'Введённые даты на весь день переживают выключение режима');
  h.allDay(false);
  await h.reopen();
  h.allDay(true);
  assert.deepEqual(h.values(),edited,'Черновик сохраняет оба диапазона');
  h.allDay(false);
  h.dates('2030-02-08T09:15','2030-02-09T10:45');
  h.allDay(true);
  assert.deepEqual(h.values(),['2030-02-08','2030-02-09'],'Новые даты по часам не заменяются старым диапазоном');
  assert.deepEqual(h.calls,[['inspect']]);
});

for(const [name,end,summary] of [
  ['Один день','2030-02-01','2030-01-31'],
  ['Несколько дней','2030-02-03','2030-01-31 — 2030-02-02']
])test(`${name}: UTC-полуночи, исключающий конец, сводка без времени`,async()=>{
  const h=await harness();
  h.dates(...timed);
  h.allDay(true);
  if(end!=='2030-02-01')h.dates('2030-01-31',end);
  await h.submit();
  assert.equal(h.$('review').hidden,false);
  checkDatesOnly(h,summary);
  assert.deepEqual(h.calls,[['inspect'],previewCall(midnight('2030-01-31'),midnight(end),true)]);
});

test('Обычное событие сохраняет местное время и пояс в сводке',async()=>{
  const h=await harness();
  h.dates(...timed);
  h.allDay(true);
  h.allDay(false);
  await h.submit();
  const [start,end]=timed.map(value=>new Date(value));
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'локальный пояс';
  const offsets=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
  function localTime(date){
    const offset=offsets.formatToParts(date).find(part=>part.type==='timeZoneName').value;
    return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
  }
  assert.equal(dateLine(h),`${localTime(start)} — ${localTime(end)} (часовой пояс компьютера: ${zone})`);
  assert.deepEqual(h.calls,[['inspect'],previewCall(start.toISOString(),end.toISOString(),false)]);
});

test('Личное событие при переходе на летнее время: разные смещения и отказ без подтверждения',async()=>{
  const resolvedZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
  const previous=process.env.TZ,originalZone=resolvedZone();
  try{
    process.env.TZ='America/New_York';
    assert.equal(resolvedZone(),'America/New_York');
    const h=await harness();
    h.dates('2026-03-08T01:30','2026-03-08T03:30');
    await h.submit();
    assert.equal(h.$('review').hidden,false);
    const start='2026-03-08T06:30:00.000Z',end='2026-03-08T07:30:00.000Z';
    const expectedCalls=[['inspect'],previewCall(start,end,false)];
    assert.deepEqual(h.calls,expectedCalls);
    const line=dateLine(h);
    h.$('cancel').onclick();
    assert.equal(h.$('review').hidden,true);
    assert.equal(h.$('status').textContent,'Ничего не отправлено.');
    await h.send();
    assert.deepEqual(h.calls,expectedCalls);
    assert.equal(line,`${new Date(start).toLocaleString()} UTC-05:00 — ${new Date(end).toLocaleString()} UTC-04:00 (часовой пояс компьютера: America/New_York)`);
  }finally{
    process.env.TZ=previous??originalZone;
    if(previous===undefined)delete process.env.TZ;
    assert.equal(resolvedZone(),originalZone);
  }
});

const rangeError='Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.';
for(const [name,start,end,error] of [
  ['одинаковые даты','2030-01-31','2030-01-31',rangeError],
  ['обратный порядок','2030-02-01','2030-01-31',rangeError],
  ['невозможная дата','2030-02-30','2030-03-03','Недопустимая дата: начало.']
])test(`Ошибка видна без обращения к API: ${name}`,async()=>{
  const h=await harness();
  h.allDay(true);
  h.dates(start,end);
  await h.submit();
  assert.equal(h.$('status').hidden,false);
  assert.equal(h.$('status').textContent,error);
  assert.equal(h.$('review').hidden,true);
  await h.send();
  assert.deepEqual(h.calls,[['inspect']]);
});

test('Отказ ничего не записывает; повторное открытие явно показывает восстановленный черновик',async()=>{
  const h=await harness();
  const days=['2030-02-04','2030-02-06'];
  h.allDay(true);
  h.dates(...days);
  await h.submit();
  assert.equal(h.$('review').hidden,false);
  h.$('cancel').onclick();
  assert.equal(h.$('review').hidden,true);
  assert.equal(h.$('controls').hidden,false);
  assert.equal(h.$('status').textContent,'Ничего не отправлено.');
  await h.send();
  await h.reopen();
  await h.send();
  assert.deepEqual(h.calls,[['inspect'],previewCall(...days.map(midnight),true)]);
  assert.equal(h.$('pSubject').value,subject);
  assert.equal(h.$('pAllDay').checked,true);
  assert.deepEqual(h.values(),days);
  assert.equal(h.$('pMessage').hidden,false);
  assert.equal(h.$('pMessage').textContent,'Восстановлен черновик события на весь день.');
});

test('После подтверждения повторное открытие не подставляет созданное событие',async()=>{
  const h=await harness();
  const days=['2030-02-04','2030-02-06'];
  h.allDay(true);
  h.dates(...days);
  await h.submit();
  await h.send();
  await h.reopen();
  await h.send();
  assert.equal(h.$('pSubject').value,'');
  assert.equal(h.$('pAllDay').checked,false);
  assert.deepEqual(h.types(),['datetime-local','datetime-local']);
  assert.deepEqual(h.values(),['2030-01-15T13:00','2030-01-15T14:00']);
  assert.equal(h.$('pMessage').textContent,'');
  assert.deepEqual(h.calls,[['inspect'],previewCall(...days.map(midnight),true),['meetConfirm',token]]);
});

test('Негативный контроль: прежняя сводка со временем и поясом ломает проверку дат',async()=>{
  const branch='v.allDay?personalAllDaySummary(v):timedInvitationRange(v.start,v.end)';
  assert.equal(source.split(branch).length,2,'Мутация должна затронуть только сводку личного события');
  const h=await harness(source.replace(branch,'timedInvitationRange(v.start,v.end)'));
  h.dates(...timed);
  h.allDay(true);
  await h.submit();
  assert.equal(h.$('review').hidden,false);
  assert.throws(()=>checkDatesOnly(h,'2030-01-31'),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.equal(error.message.split('\n')[0],datesOnly);
    assert.equal(error.expected,'Весь день: 2030-01-31');
    assert.match(error.actual,/\d{1,2}:\d{2}.* \(.+\)$/);
    return true;
  });
  assert.deepEqual(h.calls,[['inspect'],previewCall(midnight('2030-01-31'),midnight('2030-02-01'),true)]);
});
