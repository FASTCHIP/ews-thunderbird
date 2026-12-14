// DOM-проба контракта результата подтверждения в xpi/meetings.js.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const owner='a@dept.invalid';
const event={id:'event-1',subject:'Планёрка',owner,organizer:'b@dept.invalid',
  start:'2030-01-15T09:00:00Z',end:'2030-01-15T10:00:00Z',actions:['accept']};
const unknown='Результат отправки неизвестен. Повторная отправка не выполняется. Проверьте календарь и папку «Отправленные» в Exchange.';

async function harness(confirm){
  const els=new Map(),calls=[],navigation=[],resetStatuses=[];
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  function $(id){
    if(!els.has(id))els.set(id,el());
    return els.get(id);
  }
  for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
  $('newForm').reset=()=>{$('subject').value='';};
  const document={getElementById:$,createElement:el,
    querySelectorAll:selector=>selector==='button'?[$('send')]:[]};
  const record=method=>(...args)=>{navigation.push([method,...args]);};
  const location=new Proxy({hash:'',href:'moz-extension://test/meetings.html',
    assign:record('assign'),replace:record('replace'),reload:record('reload')},{
    set(target,key,value){navigation.push([key,value]);return Reflect.set(target,key,value);}
  });
  const window={get location(){return location;},set location(value){navigation.push(['window.location',value]);},
    addEventListener(){},open:record('open'),close:record('close')};
  const script={
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    meetList:()=>[{...event,title:event.subject}],
    meetInspect:()=>event,
    meetReply:()=>({...event,kind:'reply',action:'accept',token:'reply-token'}),
    meetCreate:(key,input)=>({...input,owner:key,kind:'create',token:'create-token'}),
    meetConfirm:confirm
  };
  const api=new Proxy(script,{get(target,name){return async(...args)=>{
    calls.push([name,...args]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  const browser={ewsReader:api,runtime:{sendMessage:api.sendMessage},tabs:{create:api.tabsCreate,update:api.tabsUpdate}};
  const PlannerUI={bind(){},clearResults(){},resetOwner(){},invalidate(){},
    guard:()=>null,manual:()=>false,stale:()=>false,wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  vm.runInNewContext(fs.readFileSync('xpi/meetings.js','utf8'),
    {document,window,location,browser,PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await tick();
  return {$,calls,navigation,resetStatuses,watchReset(){
    const review=$('review');
    let hidden=review.hidden;
    Object.defineProperty(review,'hidden',{
      get:()=>hidden,
      set(value){if(value&&!hidden)resetStatuses.push($('status').textContent);hidden=value;}
    });
  }};
}

const cases=[
  {name:'нет accepted',result:{},text:unknown},
  {name:'accepted не логический',result:{accepted:'true'},text:unknown},
  {name:'accepted: false',result:{accepted:false},text:unknown},
  {name:'результат null',result:null,text:unknown},
  {name:'результат не объект',result:'accepted',text:unknown},
  {name:'повтор ответа',reply:true,result:{accepted:true,duplicate:true},
    text:'Повторная отправка не выполнялась. Первоначальный результат чтением не подтверждён. Запрошенное уведомление: b@dept.invalid.'},
  {name:'создание с проверкой',result:{accepted:true,verified:true},clearsDraft:true,
    text:'Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: адреса получателей неизвестны.'},
  {name:'исключение из подтверждения',error:'Тестовая ошибка EWS',text:'Тестовая ошибка EWS'}
];
for(const {name,result,reply,clearsDraft,error,text} of cases)test(name,async()=>{
  const {$,calls,navigation,resetStatuses,watchReset}=await harness(()=>{
    if(error)throw new Error(error);
    return result;
  });
  if(reply){
    await $('tabReply').onclick();
    $('event').value=event.id;
    await $('loadEvent').onclick();
    await $('verbs').children[0].onclick();
  }else{
    $('subject').value=event.subject;
    $('start').value='2030-01-15T09:00';
    $('end').value='2030-01-15T10:00';
    $('newForm').onsubmit({preventDefault(){}});
    await tick();
  }
  assert.equal($('review').hidden,false);
  assert.equal($('controls').hidden,true);
  watchReset();
  $('send').onclick();
  $('send').onclick();
  await tick();
  $('send').onclick();
  await tick();

  assert.equal($('status').textContent,text);
  if(!error)assert.deepEqual(resetStatuses,[text]);
  assert.equal($('review').hidden,true);
  assert.equal($('controls').hidden,false);
  assert.equal($('send').disabled,false);
  if(!reply)assert.equal($('subject').value,clearsDraft?'':event.subject);
  assert.deepEqual(navigation,[]);
  assert.deepEqual(calls.map(([method])=>method),reply
    ?['inspect','meetList','meetInspect','meetReply','meetConfirm']
    :['inspect','meetCreate','meetConfirm']);
  assert.deepEqual(calls.at(-1),['meetConfirm',reply?'reply-token':'create-token']);
});
