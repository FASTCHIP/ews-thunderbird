// DOM-проба запрошенных уведомлений при повторном подтверждении.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/meetings.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const owner='a@dept.invalid',organizer='org@dept.invalid';
const guests=['guest@dept.invalid','room@dept.invalid'];
const start='2030-01-15T09:00',end='2030-01-15T10:00';
const event={id:'event-1',subject:'Планёрка',owner,organizer,
  start:new Date(start).toISOString(),end:new Date(end).toISOString(),actions:['accept']};
const selection={kind:'calendar',id:event.id};
const fields={subject:event.subject,start:event.start,end:event.end,body:'',location:'',busy:'Busy',sensitivity:'Normal',categories:[]};
const createInput={...fields,required:[guests[0]],optional:[],resources:[guests[1]]};
const personalInput={...fields,allDay:false};

async function preview({kind,view,duplicate,verified}){
  const els=new Map(),calls=[];
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},children:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  function $(id){
    if(!els.has(id))els.set(id,el());
    return els.get(id);
  }
  for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
  $('newForm').reset=()=>{$('subject').value='';};
  $('personalForm').reset=()=>{$('pSubject').value='';};
  const methods={
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    meetList:()=>[{...event,title:event.subject}],
    meetInspect:()=>event,
    meetReply:()=>({...event,kind:'reply',action:'accept',token:'reply-token',...view}),
    meetCreate:(key,input)=>({...input,owner:key,kind:'create',token:'create-token',...view}),
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token:'personal-token'}),
    meetConfirm:()=>({accepted:true,duplicate,verified})
  };
  const api=new Proxy(methods,{get(target,name){return async(...args)=>{
    calls.push([name,...args]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  const document={getElementById:$,createElement:el,querySelectorAll:()=>[]};
  const PlannerUI={bind(){},clearResults(){},resetOwner(){},invalidate(){},
    guard:()=>null,manual:()=>false,stale:()=>false,wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  vm.runInNewContext(source,{document,window:{addEventListener(){}},location:{hash:''},
    browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await tick();
  if(kind==='reply'){
    await $('tabReply').onclick();
    $('event').value=event.id;
    await $('loadEvent').onclick();
    await $('verbs').children[0].onclick();
  }else if(kind==='personal'){
    await $('tabPersonal').onclick();
    $('pSubject').value=fields.subject;
    $('pStart').value=start;
    $('pEnd').value=end;
    $('personalForm').onsubmit({preventDefault(){}});
    await tick();
  }else{
    $('subject').value=fields.subject;
    $('start').value=start;
    $('end').value=end;
    $('required').value=guests[0];
    $('resources').value=guests[1];
    $('newForm').onsubmit({preventDefault(){}});
    await tick();
  }
  assert.equal($('review').hidden,false);
  return {$,calls};
}

const repeated='Повторная отправка не выполнялась. Первоначальный результат проверен чтением.';
const unverified='Повторная отправка не выполнялась. Первоначальный результат чтением не подтверждён.';
const cases=[
  {name:'повтор создания с известными получателями',kind:'create',view:{recipients:guests},
    text:repeated+' Запрошенное уведомление: guest@dept.invalid, room@dept.invalid.'},
  {name:'повтор создания с пустым списком',kind:'create',view:{recipients:[],organizer},text:repeated},
  {name:'повтор создания без запроса писем',kind:'create',view:{audience:'SendToNone',recipients:[]},
    text:repeated+' Письма не запрашивались.'},
  {name:'повтор ответа: адрес организатора вместо отсутствующего поля',kind:'reply',verified:false,
    text:unverified+' Запрошенное уведомление: org@dept.invalid.'},
  {name:'повтор ответа с явно пустым списком',kind:'reply',view:{recipients:[]},text:repeated},
  {name:'повтор личного события',kind:'personal',
    text:'Повторная отправка не выполнялась. Для личного события приглашения не отправляются. Первоначальный результат проверен чтением.'},
  {name:'новое создание с известными получателями',kind:'create',duplicate:false,view:{recipients:guests},
    text:'Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: guest@dept.invalid, room@dept.invalid.'}
];

for(const {name,kind,view,duplicate=true,verified=true,text} of cases)test(name,async()=>{
  const {$,calls}=await preview({kind,view,duplicate,verified});
  $('send').onclick();
  $('send').onclick();
  await tick();
  $('send').onclick();
  await tick();

  assert.deepEqual(structuredClone(calls),[['inspect'],...(kind==='reply'?
    [['meetList',owner,true],['meetInspect',owner,selection],['meetReply',owner,selection,'accept',undefined,undefined]]:
    [kind==='create'?['meetCreate',owner,createInput]:['personalCreate',owner,personalInput]]),
    ['meetConfirm',kind+'-token']]);
  assert.equal($('status').textContent,text);
});
