const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const owner='a@dept.invalid',token='personal-token';
const event={preventDefault(){}};

async function confirmPersonal(result){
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
   start:input.start,end:input.end,allDay:input.allDay,attachments:{count:1,names:['заметка.txt'],bytes:1}}),
  meetConfirm:()=>({accepted:true,...result})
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
 });
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();
 $('pSubject').value='Личное событие';
 $('pAllDay').checked=true;
 $('pStart').value='2030-01-15';
 $('pEnd').value='2030-01-16';
 const input=$('pAttachPick');
 input.files=[{name:'заметка.txt',type:'text/plain',size:1,base64:'YQ=='}];
 await input.onchange();
 await $('personalForm').onsubmit(event);
 assert.equal($('review').hidden,false);
 await $('send').onclick();
 assert.equal($('review').hidden,true);
 assert.deepEqual(calls,[
  ['inspect'],
  ['personalCreate',owner,{subject:'Личное событие',body:'',location:'',
   start:'2030-01-15T00:00:00.000Z',end:'2030-01-16T00:00:00.000Z',allDay:true,
   busy:'Busy',sensitivity:'Normal',categories:[],
   attachments:[{name:'заметка.txt',contentType:'text/plain',base64:'YQ=='}]}],
  ['meetConfirm',token]
 ]);
 return $('status').textContent;
}

const pending='Exchange принял запрос. Приглашения не отправлялись. Событие пока не подтверждено чтением. Проверьте календарь.';
for(const [name,result,text] of [
 ['при подтверждённом чтении причина скрыта',
  {verified:true,duplicate:false,verificationReason:'AttachmentCountMismatch'},
  'Событие создано в вашем календаре. Приглашения не отправлялись. Изменение проверено чтением.'],
 ['при дубликате причина скрыта',
  {verified:false,duplicate:true,verificationReason:'AttachmentNameMismatch'},
  'Повторная отправка не выполнялась. Для личного события приглашения не отправляются. Первоначальный результат чтением не подтверждён.'],
 ['число файлов не совпало',
  {verified:false,duplicate:false,verificationReason:'AttachmentCountMismatch'},
  pending+'\nЧисло файлов не совпало.'],
 ['имена файлов не совпали',
  {verified:false,duplicate:false,verificationReason:'AttachmentNameMismatch'},
  pending+'\nИмена файлов не совпали.'],
 ['отсутствие причины сохраняет прежний текст',
  {verified:false,duplicate:false},pending],
 ['пустая причина сохраняет прежний текст',
  {verified:false,duplicate:false,verificationReason:''},pending],
 ['неизвестная причина не раскрывает служебный код',
  {verified:false,duplicate:false,verificationReason:'UnknownAttachmentIssue'},
  pending+'\nВложения не удалось подтвердить.']
])test(name,async()=>assert.equal(await confirmPersonal(result),text));
