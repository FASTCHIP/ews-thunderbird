// DOM-проба результата подтверждения личного события в xpi/meetings.js.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/meetings.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const owner='a@dept.invalid',token='personal-token';

async function harness(result){
  const els=new Map(),calls=[],navigation=[];
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},
    append(){},replaceChildren(){}});
  function $(id){
    if(!els.has(id))els.set(id,el());
    return els.get(id);
  }
  for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
  $('personalForm').reset=()=>{$('pSubject').value='';};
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
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token}),
    meetConfirm:()=>result
  };
  const api=new Proxy(script,{get(target,name){return async(...args)=>{
    calls.push([name,...args]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  const browser={ewsReader:api,runtime:{sendMessage:api.sendMessage},tabs:{create:api.tabsCreate,update:api.tabsUpdate}};
  const PlannerUI={bind(){},clearResults(){},wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  vm.runInNewContext(source,{document,window,location,browser,PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await tick();
  await $('tabPersonal').onclick();
  $('pSubject').value='Личное событие';
  $('pStart').value='2030-01-15T09:00';
  $('pEnd').value='2030-01-15T10:00';
  $('personalForm').onsubmit({preventDefault(){}});
  await tick();
  assert.equal($('review').hidden,false);
  assert.deepEqual(calls.map(([method])=>method),['inspect','personalCreate']);
  return {$,calls,navigation};
}

const cases=[
  {name:'личное событие подтверждено чтением',verified:true,duplicate:false,
    text:'Событие создано в вашем календаре. Приглашения не отправлялись. Изменение проверено чтением.'},
  {name:'личное событие не подтверждено чтением',verified:false,duplicate:false,
    text:'Exchange принял запрос. Приглашения не отправлялись. Событие пока не подтверждено чтением. Проверьте календарь.'},
  {name:'повтор подтверждённого личного события',verified:true,duplicate:true,
    text:'Повторная отправка не выполнялась. Для личного события приглашения не отправляются. Первоначальный результат проверен чтением.'},
  {name:'повтор неподтверждённого личного события',verified:false,duplicate:true,
    text:'Повторная отправка не выполнялась. Для личного события приглашения не отправляются. Первоначальный результат чтением не подтверждён.'}
];
const pending=cases.find(c=>!c.verified&&!c.duplicate);
for(const c of cases.slice()){
  if(c!==pending)cases.push({...c,name:c.name+' — причина игнорируется',verificationReason:'PersonalLocationMismatch'});
}
for(const [verificationReason,detail] of [
  ['PersonalLocationMismatch','Не удалось подтвердить место события.'],
  ['PersonalCategoriesMismatch','Не удалось подтвердить категории события.'],
  ['PersonalReminderMismatch','Не удалось подтвердить напоминание.'],
  ['AttachmentCountMismatch','Число файлов не совпало.'],
  ['AttachmentNameMismatch','Имена файлов не совпали.'],
  ['AttachmentSizeMismatch','Размер файлов не совпал.'],
  ['UnknownReason','Вложения не удалось подтвердить.']
])cases.push({...pending,name:verificationReason,verificationReason,text:pending.text+'\n'+detail});
for(const {name,text,...result} of cases)test(name,async()=>{
  const {$,calls,navigation}=await harness({accepted:true,...result});
  $('send').onclick();
  $('send').onclick();
  await tick();
  $('send').onclick();
  await tick();

  assert.deepEqual(calls.map(([method])=>method),['inspect','personalCreate','meetConfirm']);
  assert.deepEqual(calls.at(-1),['meetConfirm',token]);
  assert.deepEqual(navigation,[]);
  assert.equal($('personalForm').hidden,false);
  assert.equal($('review').hidden,true);
  assert.equal($('status').textContent,text);
});
