const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const owner='planner@example.invalid',event={preventDefault(){}};
const files=[
 {name:'повестка.txt',type:'text/plain',size:1,base64:'eA=='},
 {name:'приложение.bin',type:'application/octet-stream',size:2,base64:'eHk='}
];
const selected=files.map(({name,type,base64})=>({name,contentType:type,base64}));
const names=files.map(({name})=>name);
// Размер намеренно отличается от локального: строка должна браться из ответа API.
const valid={count:2,names,bytes:1.25*1024*1024};
const validLine='Вложения (2): повестка.txt, приложение.bin (1,3 МиБ)';
const guard={spec:{duration:60,people:[]},optionalConflicts:[]};

async function harness(withFiles=true){
 const elements=new Map(),calls=[];
 function element(){return {value:'',textContent:'',hidden:false,dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children.length=0;},
  setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;},reset(){this.onreset?.(event);}};}
 function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
 const input=$('outAttachPick'),list=$('outAttachList');
 $('outAttachments').querySelector=()=>element();
 class FileReader{
  readAsDataURL(file){this.result=`data:${file.type};base64,${file.base64}`;queueMicrotask(()=>this.onload());}
 }
 let response;
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  plannedCreate(key,{attachments,...draft}){
   const {token,summary}=response;
   return {...draft,kind:'create',owner:key,token,...(summary===undefined?{}:{attachments:summary})};
  },
  meetConfirm:()=>({accepted:true,verified:true})
 };
 const ewsReader=new Proxy(methods,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 $('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 const context=vm.createContext({document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
  FileReader,browser:{ewsReader},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},resetOwner(){},invalidate(){},wallState:()=>null,
   guard:()=>guard,manual:()=>false,stale:()=>false},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 vm.runInContext(source,context,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,[['inspect']]);
 assert.equal($('review').hidden,true);
 assert.equal($('status').textContent,'');
 $('subject').value='Плановая встреча';
 $('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
 if(withFiles){
  input.files=files;await input.onchange();
  assert.deepEqual(list.children.map(row=>row.children[0].textContent),names);
 }
 return {$,calls,list,
  submit(token,summary){response={token,summary};return $('newForm').onsubmit(event);},
  send:()=>$('send').onclick(),pending:()=>vm.runInContext('pending',context),
  lines:()=>$('reviewText').textContent.split('\n').filter(line=>line.startsWith('Вложения'))};
}

function assertPreviewCall(h,index,attachments){
 const call=h.calls[index];
 assert.equal(call.length,4);
 const [method,key,draft,sentGuard]=call;
 assert.equal(method,'plannedCreate');
 assert.equal(key,owner);
 assert.deepEqual(sentGuard,guard);
 if(attachments===undefined)assert.equal(Object.hasOwn(draft,'attachments'),false);
 else assert.deepEqual(draft.attachments,attachments);
}

function assertReview(h,token,lines){
 assert.equal(h.$('review').hidden,false);
 assert.equal(h.$('controls').hidden,true);
 assert.equal(h.$('status').textContent,'');
 assert.equal(h.pending()?.token,token);
 assert.deepEqual(h.lines(),lines);
}

async function assertConfirmOnce(h,token){
 const before=h.calls.length;
 await h.send();
 await h.send();
 assert.deepEqual(h.calls.slice(before),[['meetConfirm',token]]);
 assert.equal(h.pending(),null);
 assert.match(h.$('status').textContent,/Exchange принял отправку/);
}

test('Плановая встреча: корректная сводка показана и ожидает подтверждения',async()=>{
 const h=await harness(),token='плановый-просмотр';
 await h.submit(token,valid);
 assert.deepEqual(h.calls.map(([method])=>method),['inspect','plannedCreate']);
 assertPreviewCall(h,1,selected);
 assertReview(h,token,[validLine]);
});

for(const [scenario,summary] of [
 ['count без names',{count:2,bytes:valid.bytes}],
 ['список имён короче count',{...valid,names:[names[0]]}],
 ['пропуск в списке имён',{...valid,names:[,names[1]]}],
 ['нестроковое имя',{...valid,names:[names[0],42]}],
 ['отрицательный count',{...valid,count:-1}],
 ['дробный count',{...valid,count:1.5}],
 ['отрицательный bytes',{...valid,bytes:-1}],
 ['бесконечный bytes',{...valid,bytes:Infinity}]
])test(`Плановая встреча: ${scenario} — отказ без отправки, затем подтверждение нового токена`,async()=>{
 const h=await harness(),rows=[...h.list.children];
 await h.submit('отклонённый-просмотр',summary);
 const hidden=['review','controls','newForm'].map(id=>h.$(id).hidden);
 const pending=h.pending(),message=h.$('status').textContent;
 // Вызов напрямую проверяет запрет отправки независимо от видимости кнопки.
 await h.send();
 assert.deepEqual(h.calls.map(([method])=>method),['inspect','plannedCreate']);
 assertPreviewCall(h,1,selected);
 assert.deepEqual(hidden,[true,false,false]);
 assert.equal(pending,null);
 assert.match(message,/сводка о вложениях неполная/i);
 assert.equal(h.list.children.length,rows.length);
 rows.forEach((row,index)=>assert.equal(h.list.children[index],row));

 const token='повторный-плановый-просмотр';
 await h.submit(token,valid);
 assert.deepEqual(h.calls.map(([method])=>method),['inspect','plannedCreate','plannedCreate']);
 assertPreviewCall(h,2,h.calls[1][2].attachments);
 assertReview(h,token,[validLine]);
 await assertConfirmOnce(h,token);
});

test('Плановая встреча без файлов и без сводки подтверждается без строки вложений',async()=>{
 const h=await harness(false),token='плановый-просмотр-без-файлов';
 await h.submit(token);
 assert.deepEqual(h.calls.map(([method])=>method),['inspect','plannedCreate']);
 assertPreviewCall(h,1);
 assertReview(h,token,[]);
 assert.equal(Object.hasOwn(h.pending(),'attachments'),false);
 await assertConfirmOnce(h,token);
});
