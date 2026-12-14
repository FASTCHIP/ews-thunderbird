const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// Граница UI/API: ответ чтения задаётся заглушкой, а не вычисляется из байтов файла.
const filename='xpi/meetings.js';
const source=readFileSync(filename,'utf8');
const owner='a@dept.invalid',token='personal-token';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function confirmPersonal(result,withAttachment){
  const els=new Map(),calls=[];
  const element=()=>({value:'',textContent:'',hidden:false,checked:false,dataset:{},
    append(){},replaceChildren(){},setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;}});
  function $(id){if(!els.has(id))els.set(id,element());return els.get(id);}
  for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
  $('personalForm').reset=()=>$('personalForm').onreset();
  const picker=element();
  $('pAttachments').querySelector=tag=>tag==='button'?picker:null;
  class FileReader{
    readAsDataURL(file){this.result=`data:${file.type};base64,${file.base64}`;this.onload();}
  }
  const methods={
    inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:(key,input)=>({kind:'personal',owner:key,token,subject:input.subject,
      start:input.start,end:input.end,allDay:input.allDay,
      ...(withAttachment?{attachments:{count:1,names:['заметка.txt'],bytes:1}}:{})}),
    meetConfirm:()=>({accepted:true,verified:false,duplicate:false,...result})
  };
  const api=new Proxy(methods,{get(target,name){return async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  vm.runInNewContext(source,{
    document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
    location:{hash:''},FileReader,
    browser:{ewsReader:api,runtime:{sendMessage:api.sendMessage},tabs:{create:api.tabsCreate,update:api.tabsUpdate}},
    PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},RosterUI:{bind(){}}
  },{filename});
  await tick();
  await $('tabPersonal').onclick();
  $('pSubject').value='Личное событие';
  $('pAllDay').checked=true;
  $('pStart').value='2030-01-15';
  $('pEnd').value='2030-01-16';
  if(withAttachment){
    const input=$('pAttachPick');
    input.files=[{name:'заметка.txt',type:'text/plain',size:1,base64:'YQ=='}];
    await input.onchange();
  }
  await $('personalForm').onsubmit({preventDefault(){}});
  assert.equal($('review').hidden,false);
  await $('send').onclick();
  await tick();
  assert.equal($('review').hidden,true);
  assert.deepEqual(calls,[
    ['inspect'],
    ['personalCreate',owner,{subject:'Личное событие',body:'',location:'',
      start:'2030-01-15T00:00:00.000Z',end:'2030-01-16T00:00:00.000Z',allDay:true,
      busy:'Busy',sensitivity:'Normal',categories:[],
      ...(withAttachment?{attachments:[{name:'заметка.txt',contentType:'text/plain',base64:'YQ=='}]}:{})}],
    ['meetConfirm',token]
  ]);
  return $('status').textContent;
}

const pending='Exchange принял запрос. Приглашения не отправлялись. Событие пока не подтверждено чтением. Проверьте календарь.';
const duplicate='Повторная отправка не выполнялась. Для личного события приглашения не отправляются.';
const mismatch={verificationReason:'AttachmentSizeMismatch'};

for(const [name,result,text] of [
  ['подтверждение события с вложением сообщает только о чтении',
    {verified:true,...mismatch},
    'Событие создано в вашем календаре. Приглашения не отправлялись. Изменение проверено чтением.'],
  ['повтор подтверждённого события показывает исходный статус без причины',
    {duplicate:true,verified:true,...mismatch},duplicate+' Первоначальный результат проверен чтением.'],
  ['повтор неподтверждённого события показывает исходный статус без причины',
    {duplicate:true,...mismatch},duplicate+' Первоначальный результат чтением не подтверждён.'],
  ['расхождение числа файлов',
    {verificationReason:'AttachmentCountMismatch'},pending+'\nЧисло файлов не совпало.'],
  ['расхождение имён файлов',
    {verificationReason:'AttachmentNameMismatch'},pending+'\nИмена файлов не совпали.'],
  ['расхождение размеров файлов',mismatch,pending+'\nРазмер файлов не совпал.'],
  ['другой непустой код даёт общий текст',
    {verificationReason:'UnknownAttachmentIssue'},pending+'\nВложения не удалось подтвердить.']
])test(name,async()=>assert.equal(await confirmPersonal(result,true),text));

test('событие без вложений не получает строки о вложениях',async()=>{
  assert.equal(await confirmPersonal({},false),pending);
});
