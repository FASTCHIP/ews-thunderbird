// DOM-проба диапазона дат в подтверждении личного события.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const owner='a@dept.invalid',subject='Личное событие';

async function preview({start,end,allDay}){
  const els=new Map(),calls=[];
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},
    append(){},replaceChildren(){}});
  function $(id){
    if(!els.has(id))els.set(id,el());
    return els.get(id);
  }
  $('review').hidden=true;
  const document={getElementById:$,createElement:el,querySelectorAll:()=>[]};
  const api={
    inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:async(key,input)=>{
      calls.push({key,input});
      return {...input,owner:key,kind:'personal',token:'personal-token'};
    }
  };
  const PlannerUI={bind(){},clearResults(){},wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  source.runInNewContext({document,location:{hash:''},browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  $('pSubject').value=subject;
  $('pAllDay').checked=allDay;
  $('pStart').value=start;
  $('pEnd').value=end;
  await $('personalForm').onsubmit({preventDefault(){}});
  assert.equal($('status').textContent,'');
  assert.equal($('review').hidden,false);
  return {calls:structuredClone(calls),text:$('reviewText').textContent};
}

function reviewText(time){
  return [
    `Ящик: ${owner}`,
    'Личное событие в своём календаре',
    'Приглашения не отправляются: участников нет.',
    `Тема: ${subject}`,
    time,
    'Без напоминания',
    'Занятость: Занято',
    'Доступ: Обычный'
  ].join('\n');
}

function apiCalls(start,end,allDay){
  return [{key:owner,input:{subject,body:'',location:'',start,end,allDay,
    busy:'Busy',sensitivity:'Normal',categories:[]}}];
}

test('Однодневное личное событие показывает одну дату и передаёт исключающий конец',async()=>{
  const {calls,text}=await preview({start:'2026-12-15',end:'2026-12-16',allDay:true});
  assert.deepEqual(calls,apiCalls('2026-12-15T00:00:00.000Z','2026-12-16T00:00:00.000Z',true));
  assert.equal(text,reviewText('Весь день: 2026-12-15'));
});

test('Многодневное личное событие показывает последний включённый день',async()=>{
  const {calls,text}=await preview({start:'2026-12-15',end:'2026-12-18',allDay:true});
  assert.deepEqual(calls,apiCalls('2026-12-15T00:00:00.000Z','2026-12-18T00:00:00.000Z',true));
  assert.equal(text,reviewText('Весь день: 2026-12-15 — 2026-12-17'));
});

test('Часовое личное событие сохраняет местное время и пояс',async()=>{
  const start='2026-12-15T09:00',end='2026-12-15T10:00';
  const {calls,text}=await preview({start,end,allDay:false});
  const from=new Date(start),to=new Date(end);
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'локальный пояс';
  assert.deepEqual(calls,apiCalls(from.toISOString(),to.toISOString(),false));
  const formatter=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
  function offset(date){
    const name=formatter.formatToParts(date).find(part=>part.type==='timeZoneName').value;
    return name==='GMT'?'UTC+00:00':name.replace(/^GMT/,'UTC');
  }
  assert.equal(text,reviewText(`${from.toLocaleString()} ${offset(from)} — ${to.toLocaleString()} ${offset(to)} (часовой пояс компьютера: ${zone})`));
});
