const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',MiB=1024*1024,event={preventDefault(){}};
const file={name:'повестка.txt',type:'text/plain',size:1,base64:'eA=='};
const selected=[{name:file.name,contentType:file.type,base64:file.base64}];
const valid={count:1,names:[file.name],bytes:1.25*MiB};
const validLine='Вложения (1): повестка.txt (1,3 МиБ)';

async function harness(personal){
 const elements=new Map(),calls=[];
 function element(){return {value:'',textContent:'',hidden:false,dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children.length=0;},
  setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;},reset(){this.onreset?.(event);}};}
 function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
 const prefix=personal?'pAttach':'outAttach',method=personal?'personalCreate':'meetCreate';
 const input=$(prefix+'Pick'),list=$(prefix+'List');
 $(personal?'pAttachments':'outAttachments').querySelector=()=>element();
 class FileReader{
  readAsDataURL(f){this.result=`data:${f.type};base64,${f.base64}`;queueMicrotask(()=>this.onload());}
 }
 let summary,attempt=0;
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  [method](key,{attachments,...draft}){
   return {...draft,owner:key,kind:personal?'personal':'create',token:`просмотр-${++attempt}`,
    ...(summary===undefined?{}:{attachments:summary})};
  },
  meetConfirm:()=>({accepted:true,verified:true})
 };
 const ewsReader=new Proxy(methods,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 $('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 vm.runInNewContext(source,{document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
  FileReader,browser:{ewsReader},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},resetOwner(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await new Promise(resolve=>setImmediate(resolve));
 if(personal)await $('tabPersonal').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('status').textContent,'');
 for(const [id,value] of [['Subject','Тест'],['Start','2030-01-15T09:00'],['End','2030-01-15T10:00']])
  $(personal?'p'+id:id.toLowerCase()).value=value;
 input.files=[file];await input.onchange();
 assert.deepEqual(list.children.map(row=>row.children[0].textContent),[file.name]);
 return {$,calls,method,list,
  submit(value){summary=value;return $(personal?'personalForm':'newForm').onsubmit(event);},
  send:()=>$('send').onclick(),
  lines:()=>$('reviewText').textContent.split('\n').filter(line=>line.startsWith('Вложения'))};
}

function assertPreviewCall(h,index){
 const [method,key,draft]=h.calls[index];
 assert.equal(method,h.method);
 assert.equal(key,owner);
 assert.deepEqual(draft.attachments,selected);
}

async function assertConfirmable(h,index,lines){
 assert.equal(h.calls.length,index+1);
 assertPreviewCall(h,index);
 assert.equal(h.$('review').hidden,false);
 assert.equal(h.$('controls').hidden,true);
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.lines(),lines);
 assert.deepEqual(h.list.children,[]);
 // Тот же обработчик должен отправить подтверждение, когда предпросмотр открыт.
 await h.send();
 assert.deepEqual(h.calls.slice(index+1),[['meetConfirm',`просмотр-${index}`]]);
 assert.match(h.$('status').textContent,/проверен/);
}

for(const [personal,form] of [[false,'Встреча'],[true,'Личное событие']]){
 for(const [scenario,summary] of [
  ['нет списка имён',{count:1,bytes:1}],
  ['список имён равен null',{...valid,names:null}],
  ['список имён не массив',{...valid,names:file.name}],
  ['список имён короче указанного числа',{...valid,count:2}],
  ['список имён содержит не строку',{...valid,names:[42]}],
  ['в списке имён есть пропуск',{...valid,names:Array(1)}],
  ['отрицательное число файлов',{...valid,count:-1}],
  ['дробное число файлов',{...valid,count:1.5}],
  ['нет размера',{count:1,names:[file.name]}],
  ['отрицательный размер',{...valid,bytes:-1}],
  ['бесконечный размер',{...valid,bytes:Infinity}]
 ])test(`${form}: ${scenario} — подтверждение закрывается, повтор с тем же файлом работает`,async()=>{
  const h=await harness(personal),[row]=h.list.children;
  await h.submit(summary);
  assert.equal(h.calls.length,2);
  assertPreviewCall(h,1);
  // Вызываем обработчик напрямую даже при скрытой кнопке, чтобы проверить сброс подтверждения.
  const visible={review:h.$('review').hidden,controls:h.$('controls').hidden,status:h.$('status').hidden};
  const message=h.$('status').textContent;
  await h.send();
  assert.deepEqual(h.calls.map(([method])=>method),['inspect',h.method]);
  assert.deepEqual(visible,{review:true,controls:false,status:false});
  assert.match(message,/сводка о вложениях неполная/i);
  assert.doesNotMatch(message,/[a-z]/i);
  assert.deepEqual(h.list.children,[row]);
  assert.equal(h.list.children[0],row);
  await h.submit(valid);
  await assertConfirmable(h,2,[validLine]);
 });

 for(const [scenario,summary,lines] of [
  ['ноль файлов',{count:0,names:[],bytes:0},[]],
  ['поле сводки отсутствует',undefined,['Вложения (1): повестка.txt (0,0 МиБ)']],
  ['сводка равна null',null,['Вложения (1): повестка.txt (0,0 МиБ)']],
  ['корректная сводка',valid,[validLine]]
 ])test(`${form}: ${scenario} — подтверждение открыто, локальный список очищен`,async()=>{
  const h=await harness(personal);
  await h.submit(summary);
  await assertConfirmable(h,1,lines);
 });
}
