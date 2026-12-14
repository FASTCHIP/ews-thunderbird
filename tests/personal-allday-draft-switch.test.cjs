'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const page=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const owner='a@dept.invalid';
const timed=['2030-01-31T09:15','2030-01-31T10:45'];
const wholeDay=['2030-01-31','2030-02-01'];
const badRange='Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.';

async function harness(){
  const elements=new Map(),calls=[];
  function element(){
    const events=new Map();
    // Не очищаем неверный ввод: проверяем строгий разбор в коде страницы.
    return {value:'',type:'text',textContent:'',hidden:false,checked:false,dataset:{},
      append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},
      addEventListener(name,fn){events.set(name,fn);},fire(name){events.get(name)?.();}};
  }
  function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
  const fields=['pStart','pEnd'].map($);
  $('personalForm').elements=[$('pSubject'),...fields];
  let now=new Date(2030,0,15,22,30).getTime();
  class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}}
  const api=new Proxy({
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token:'test-token'})
  },{get(target,name){return async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    assert.equal(typeof target[name],'function');
    return target[name](...args);
  };}});
  const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
  const PlannerUI={bind(){},clearResults(){},wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  page.runInNewContext({Date:Clock,document,location:{hash:''},browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  assert.deepEqual(calls.splice(0),[['inspect']]);
  return {$,calls,
    dates:(start,end)=>{fields[0].value=start;fields[1].value=end;},
    values:()=>fields.map(field=>field.value),types:()=>fields.map(field=>field.type),
    allDay:checked=>{$('pAllDay').checked=checked;$('pAllDay').fire('change');},
    advanceDay:()=>{now=new Date(2030,0,16,22,30).getTime();},
    switchBack:async()=>{
      await $('tabNew').onclick();
      assert.equal($('personalForm').hidden,true);
      await $('tabPersonal').onclick();
      assert.equal($('personalForm').hidden,false);
      assert.deepEqual(calls,[]);
    },
    submit:()=>$('personalForm').onsubmit({preventDefault(){}})
  };
}

test('Черновик без темы сохраняет галочку, выбранные даты и исходное время',async()=>{
  const h=await harness();
  h.dates(...timed);
  h.allDay(true);
  h.dates('2030-02-05','2030-02-08');
  await h.switchBack();
  assert.equal(h.$('pSubject').value,'');
  assert.equal(h.$('pAllDay').checked,true);
  assert.deepEqual(h.types(),['date','date']);
  assert.deepEqual(h.values(),['2030-02-05','2030-02-08']);
  h.allDay(false);
  assert.deepEqual(h.types(),['datetime-local','datetime-local']);
  assert.deepEqual(h.values(),timed);
});

test('Галочки достаточно для черновика с календарными датами по умолчанию',async()=>{
  const h=await harness();
  h.allDay(true);
  await h.switchBack();
  assert.equal(h.$('pAllDay').checked,true);
  assert.deepEqual(h.values(),['2030-01-15','2030-01-16']);
});

test('Новые календарные даты сохраняются и без галочки',async()=>{
  const h=await harness();
  h.dates(...timed);
  await h.switchBack();
  assert.equal(h.$('pAllDay').checked,false);
  assert.deepEqual(h.values(),timed);
});

test('Пустая нетронутая форма получает новые значения по умолчанию, а не черновик',async()=>{
  const h=await harness();
  assert.deepEqual(h.values(),['2030-01-15T23:00','2030-01-16T00:00']);
  h.advanceDay();
  await h.switchBack();
  assert.equal(h.$('pSubject').value,'');
  assert.equal(h.$('pAllDay').checked,false);
  assert.deepEqual(h.values(),['2030-01-16T23:00','2030-01-17T00:00']);
});

test('Часовой интервал в одной дате даёт исключающий конец на следующий день',async()=>{
  const h=await harness();
  h.$('pSubject').value='Личное событие';
  h.dates(...timed);
  h.allDay(true);
  await h.submit();
  assert.equal(h.$('status').textContent,'');
  assert.deepEqual(h.values(),wholeDay);
  assert.deepEqual(h.calls,[['personalCreate',owner,{subject:'Личное событие',body:'',location:'',
    start:'2030-01-31T00:00:00.000Z',end:'2030-02-01T00:00:00.000Z',allDay:true,
    busy:'Busy',sensitivity:'Normal',categories:[]}]]);
  h.allDay(false);
  assert.deepEqual(h.values(),timed);
});

for(const [name,start,end,message] of [
  ['дата со временем',wholeDay[0],timed[1],'Недопустимая дата: окончание.'],
  ['обратные даты',wholeDay[1],wholeDay[0],badRange]
])test(`Отказ до personalCreate: ${name}`,async()=>{
  const h=await harness();
  h.$('pSubject').value='Личное событие';
  h.allDay(true);
  h.dates(start,end);
  await h.submit();
  assert.equal(h.$('status').textContent,message);
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual(h.calls,[]);
});
