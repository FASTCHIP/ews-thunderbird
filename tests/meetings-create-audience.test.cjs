// DOM-проба запрошенных получателей и повторов подтверждения в xpi/meetings.js.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/meetings.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const owner='a@dept.invalid',organizer='org@dept.invalid';
const event={id:'event-1',subject:'Планёрка',owner,organizer,
  start:'2030-01-15T09:00:00Z',end:'2030-01-15T10:00:00Z',actions:['accept'],proposable:true};

async function preview({reply,recipients,replyOrganizer=organizer,proposal,result}){
  const els=new Map(),calls=[];
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},children:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  function $(id){
    if(!els.has(id))els.set(id,el());
    return els.get(id);
  }
  for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
  $('newForm').reset=()=>{for(const id of ['subject','required','optional','resources'])$(id).value='';};
  const document={getElementById:$,createElement:el,querySelectorAll:()=>[]};
  const location={hash:''},window={addEventListener(){}};
  const methods={
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    meetList:()=>[{...event,title:event.subject}],
    meetInspect:()=>event,
    meetReply:(key,src,action,p)=>({...event,owner:key,organizer:replyOrganizer,kind:'reply',action,
      ...(recipients===undefined?{}:{recipients}),proposal:p,token:'reply-token'}),
    meetCreate:(key,input)=>({...input,owner:key,kind:'create',recipients:recipients||[],token:'create-token'}),
    meetConfirm:()=>result
  };
  const api=new Proxy(methods,{get(target,name){return async(...args)=>{
    calls.push([name,...args]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  const PlannerUI={bind(){},clearResults(){},resetOwner(){},invalidate(){},
    guard:()=>null,manual:()=>false,stale:()=>false,wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  vm.runInNewContext(source,{document,window,location,browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await tick();
  if(reply){
    await $('tabReply').onclick();
    $('event').value=event.id;
    await $('loadEvent').onclick();
    if(proposal){
      $('proposeOn').checked=true;
      $('proposeStart').value='2030-01-15T11:00';
      $('proposeEnd').value='2030-01-15T12:00';
    }
    await $('verbs').children[0].onclick();
    assert.equal(Boolean(calls.at(-1)[4]),Boolean(proposal));
  }else{
    $('subject').value=event.subject;
    $('start').value='2030-01-15T09:00';
    $('end').value='2030-01-15T10:00';
    $('required').value='guest@dept.invalid';
    $('optional').value='optional@dept.invalid';
    $('resources').value='room@dept.invalid';
    $('newForm').onsubmit({preventDefault(){}});
    await tick();
  }
  assert.equal($('review').hidden,false);
  return {$,calls};
}

const cases=[
  {name:'создание: запрошенные участники и ресурс',recipients:['guest@dept.invalid','optional@dept.invalid','room@dept.invalid'],
    result:{accepted:true,verified:true},
    text:'Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: guest@dept.invalid, optional@dept.invalid, room@dept.invalid.'},
  {name:'ответ: явные получатели без подтверждения чтением',reply:true,recipients:['reply@dept.invalid'],
    result:{accepted:true,verified:false},
    text:'Exchange принял отправку. Изменение в календаре пока не подтверждено повторным чтением. Запрошенное уведомление: reply@dept.invalid.'},
  {name:'ответ: адрес организатора вместо отсутствующего списка',reply:true,
    result:{accepted:true,verified:true},
    text:'Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: org@dept.invalid.'},
  {name:'ответ: адрес получателя неизвестен',reply:true,recipients:[],replyOrganizer:null,
    result:{accepted:true,verified:false},
    text:'Exchange принял отправку. Изменение в календаре пока не подтверждено повторным чтением. Запрошенное уведомление: адреса получателей неизвестны.'},
  {name:'повтор создания с проверкой',result:{accepted:true,duplicate:true,verified:true},
    text:'Повторная отправка не выполнялась. Первоначальный результат проверен чтением.'},
  {name:'повтор ответа без проверки',reply:true,result:{accepted:true,duplicate:true,verified:false},
    text:'Повторная отправка не выполнялась. Первоначальный результат чтением не подтверждён. Запрошенное уведомление: org@dept.invalid.'},
  {name:'повтор предложения без проверки',reply:true,proposal:true,result:{accepted:true,duplicate:true,verified:false},
    text:'Повторная отправка не выполнялась. Прежнее предложение другого времени было запросом; решение остаётся за организатором. Первоначальный результат чтением не подтверждён. Запрошенное уведомление: org@dept.invalid.'},
  {name:'новое предложение без проверки',reply:true,proposal:true,result:{accepted:true,verified:false},
    text:'Exchange принял запрос на другое время вместе с ответом; решение остаётся за организатором. Exchange принял отправку. Изменение в календаре пока не подтверждено повторным чтением. Запрошенное уведомление: org@dept.invalid.'}
];

for(const c of cases)test(c.name,async()=>{
  const {$,calls}=await preview(c);
  $('send').onclick();
  $('send').onclick();
  await tick();
  $('send').onclick();
  await tick();
  assert.equal($('status').textContent,c.text);
  assert.deepEqual(calls.map(([method])=>method),c.reply
    ?['inspect','meetList','meetInspect','meetReply','meetConfirm']
    :['inspect','meetCreate','meetConfirm']);
  assert.deepEqual(calls.at(-1),['meetConfirm',c.reply?'reply-token':'create-token']);
});
