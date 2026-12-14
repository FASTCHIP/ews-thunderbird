'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const filename='xpi/meetings.js';
const source=readFileSync(filename,'utf8');
const html=readFileSync('xpi/meetings.html','utf8');
const owner='a@dept.invalid',subject='Личное событие',token='personal-preview-token';
const midnight=day=>`${day}T00:00:00.000Z`;
const preview=(start,end,allDay)=>['personalCreate',owner,{
  subject,body:'',location:'',start,end,allDay,busy:'Busy',sensitivity:'Normal',categories:[]
}];

function element(attrs={}){
  const events=new Map();
  return {value:attrs.value??'',type:attrs.type??'text',hidden:Object.hasOwn(attrs,'hidden'),checked:false,
    dataset:{},textContent:'',append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},
    reportValidity(){return !Object.hasOwn(attrs,'required')||!!this.value;},
    addEventListener(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},
    emit(name,props={}){
      const event={target:this,currentTarget:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...props};
      for(const listener of events.get(name)??[])listener(event);
      return event;
    }};
}

async function harness(code=source){
  const elements=new Map(),calls=[];
  for(const [,attrs] of html.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>/gi)){
    const props=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    elements.set(props.id,element(props));
  }
  const $=id=>elements.get(id)??null;
  const markup=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
  const form=$('personalForm');
  form.elements=[...markup.matchAll(/<(?:input|select|textarea)\b[^<>]*\bid="([^"]+)"/g)].map(([,id])=>{
    const field=$(id);
    field.closest=selector=>selector==='#pRecurrenceBlock'&&id.startsWith('pRec')?$('pRecurrenceBlock'):null;
    return field;
  });
  const stubs={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token}),
    meetConfirm:()=>({accepted:true,verified:true})};
  const api=Object.fromEntries(Object.entries(stubs).map(([name,fn])=>[name,async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    return fn(...args);
  }]));
  class Clock extends Date{constructor(...args){super(...(args.length?args:[2026,2,28,9,30]));}}
  new vm.Script(code,{filename}).runInNewContext({Date:Clock,
    document:{getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]},
    location:{hash:''},browser:{ewsReader:api},RosterUI:{bind(){}},
    PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('status').textContent,'');
  await $('tabPersonal').onclick();
  assert.deepEqual(calls.splice(0),[['inspect']]);
  assert.equal(form.hidden,false);
  $('pSubject').value=subject;
  function edit(id,value,events=['input','change']){
    const field=$(id);
    field.value=value;
    for(const name of events)field.emit(name);
  }
  return {$,calls,edit,values:()=>[$('pStart').value,$('pEnd').value],
    allDay:()=>{$('pAllDay').checked=true;$('pAllDay').emit('change');},
    submit:()=>form.onsubmit({preventDefault(){}}),send:()=>$('send').onclick(),
    async reopen(){await $('tabNew').onclick();await $('tabPersonal').onclick();}};
}

const defaults=['2026-03-28T10:00','2026-03-28T11:00'];
const preservedEnd='Окончание переносится с сохранением длительности';
function checkEnd(h,expected){assert.equal(h.values()[1],expected,preservedEnd);}

test('Обычное событие: время, переход на летнее время и граница месяца',async()=>{
  const h=await harness();
  assert.deepEqual(h.values(),defaults);
  h.edit('pStart','2026-03-28T10:30',['input']);
  checkEnd(h,'2026-03-28T11:30');
  h.edit('pStart','2026-03-29T10:30',['change']);
  checkEnd(h,'2026-03-29T11:30');
  h.edit('pStart','2026-04-01T10:30');
  checkEnd(h,'2026-04-01T11:30');
  await h.send();
  assert.deepEqual(h.calls,[]);
  await h.submit();
  const request=preview('2026-04-01T08:30:00.000Z','2026-04-01T09:30:00.000Z',false);
  assert.deepEqual(h.calls,[request]);
  const {start,end}=request[2];
  assert.equal((Date.parse(end)-Date.parse(start))/60000,60);
  assert.notEqual(new Date(defaults[0]).getTimezoneOffset(),new Date(start).getTimezoneOffset());
  assert.equal(h.$('review').hidden,false);
  await h.send();
  assert.deepEqual(h.calls,[request,['meetConfirm',token]]);
});

test('Если сам интервал пересекает перевод часов, сохраняются прошедшие минуты',async()=>{
  const h=await harness();
  h.edit('pStart','2026-03-28T01:30');
  checkEnd(h,'2026-03-28T02:30');
  h.edit('pStart','2026-03-29T01:30');
  checkEnd(h,'2026-03-29T03:30');
  assert.deepEqual(h.calls,[]);
  await h.submit();
  assert.deepEqual(h.calls,[preview('2026-03-29T00:30:00.000Z','2026-03-29T01:30:00.000Z',false)]);
});

test('Активная автоматика переживает восстановление черновика и переход на сегодня',async()=>{
  const h=await harness();
  h.edit('pStart','2026-04-01T14:15');
  await h.reopen();
  assert.deepEqual(h.values(),['2026-04-01T14:15','2026-04-01T15:15']);
  assert.equal(h.$('pStart').emit('keydown',{altKey:true,key:'Home'}).defaultPrevented,true);
  assert.deepEqual(h.values(),['2026-03-28T14:15','2026-03-28T15:15']);
  assert.deepEqual(h.calls,[]);
});

test('Ручное окончание переживает восстановление черновика; сброс возвращает автоматику',async()=>{
  const h=await harness();
  h.edit('pEnd','2026-03-28T11:45',['input']);
  await h.reopen();
  h.edit('pStart','2026-03-28T12:00');
  const invalid=['2026-03-28T12:00','2026-03-28T11:45'];
  assert.deepEqual(h.values(),invalid);
  await h.submit();
  await h.send();
  assert.deepEqual(h.calls,[]);
  assert.equal(h.$('status').textContent,'Окончание должно быть позже начала.');
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual(h.values(),invalid);
  h.edit('pStart','2026-03-28T10:30');
  assert.equal(h.values()[1],invalid[1]);
  await h.submit();
  await h.send();
  assert.deepEqual(h.calls,[preview('2026-03-28T09:30:00.000Z','2026-03-28T10:45:00.000Z',false),['meetConfirm',token]]);
  assert.deepEqual(h.values(),defaults);
  h.edit('pStart','2026-03-28T10:30');
  checkEnd(h,'2026-03-28T11:30');
});

for(const [name,initialEnd,shiftedEnd,todayEnd] of [
  ['Один день','2026-03-29','2026-04-01','2026-03-29'],
  ['Несколько дней','2026-03-31','2026-04-03','2026-03-31']
])test(`${name}: сдвиг целыми днями и исключающее окончание`,async()=>{
  const h=await harness();
  h.allDay();
  if(initialEnd!==h.values()[1])h.edit('pEnd',initialEnd);
  assert.deepEqual(h.values(),['2026-03-28',initialEnd]);
  h.edit('pStart','2026-03-31');
  checkEnd(h,shiftedEnd);
  assert.equal(h.$('pStart').emit('keydown',{altKey:true,key:'Home'}).defaultPrevented,true);
  assert.deepEqual(h.values(),['2026-03-28',todayEnd]);
  h.edit('pStart','2026-03-31');
  assert.deepEqual(h.calls,[]);
  await h.submit();
  assert.deepEqual(h.calls,[preview(midnight('2026-03-31'),midnight(shiftedEnd),true)]);
});

test('Некорректный диапазон на весь день не нормализуется и не передаётся в API',async()=>{
  const h=await harness();
  h.allDay();
  h.edit('pEnd','2026-03-28');
  h.edit('pStart','2026-03-30');
  await h.submit();
  await h.send();
  assert.deepEqual(h.values(),['2026-03-30','2026-03-28']);
  assert.equal(h.$('status').textContent,'Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.');
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual(h.calls,[]);
});

test('Несуществующее местное время остаётся видимым и не ломает следующий сдвиг',async()=>{
  const h=await harness();
  h.edit('pStart','2026-03-29T02:30');
  await h.submit();
  assert.deepEqual(h.values(),['2026-03-29T02:30',defaults[1]]);
  assert.equal(h.$('status').textContent,'Недопустимое местное время (возможен переход часов).');
  assert.deepEqual(h.calls,[]);
  h.edit('pStart','2026-03-29T03:30');
  checkEnd(h,'2026-03-29T04:30');
});

test('Негативный контроль: прежнее поведение ломает проверку переноса окончания',async()=>{
  const assignment="$('pEnd').value=allDay?shifted.toISOString().slice(0,10):formatLocal(shifted);";
  assert.equal(source.split(assignment).length,2,'Мутация отключает только присвоение окончания');
  const h=await harness(source.replace(assignment,''));
  h.edit('pStart','2026-03-27T10:00');
  h.edit('pStart','2026-03-27T10:30');
  assert.throws(()=>checkEnd(h,'2026-03-27T11:30'),{
    code:'ERR_ASSERTION',actual:defaults[1],expected:'2026-03-27T11:30',message:new RegExp(preservedEnd)
  });
  assert.deepEqual(h.calls,[]);
  await h.submit();
  assert.deepEqual(h.calls,[preview('2026-03-27T09:30:00.000Z','2026-03-28T10:00:00.000Z',false)]);
});
