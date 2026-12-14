const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const MiB=1024*1024,owner='user@example.invalid',subject='Новая повестка';
const start=new Date('2030-01-15T09:00'),end=new Date('2030-01-15T10:00');
const inspect=['inspect'];
const event={preventDefault(){}};
const file=(name,contents)=>({name,type:'text/plain',size:contents.length,base64:contents.toString('base64')});
function createCall(...files){
 const draft={subject,body:'Повестка',location:'Кабинет',start:start.toISOString(),end:end.toISOString(),
  required:[],optional:[],resources:[],busy:'Busy',sensitivity:'Normal',categories:[]};
 if(files.length)draft.attachments=files.map(({name,type,base64})=>({name,contentType:type,base64}));
 return ['meetCreate',owner,draft];
}
const reviewBeforeAttachments=[
 `Ящик отправителя: ${owner}`,'Новая встреча',`Тема: ${subject}`,
 `${start.toLocaleString()} — ${end.toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
 'Место: Кабинет','Получатели: ','Внешние адреса: получателей нет.','Повтор: нет',
].join('\n');

async function harness({holdRead=false,failOnce=false}={}){
 const elements=new Map(),calls=[];
 const document={getElementById:$,createElement:el,querySelectorAll:()=>[]};
 function el(tag){return {tag,value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  querySelector(tag){return this.children.find(node=>node.tag===tag);},
  setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;},focus(){document.activeElement=this;}};}
 function $(id){if(!elements.has(id))elements.set(id,el(id));return elements.get(id);}
 let release;
 class FileReader{
  readAsDataURL(f){
   const finish=()=>{this.result=`data:${f.type};base64,${f.base64}`;this.onload();};
   if(holdRead)release=finish;else queueMicrotask(finish);
  }
 }
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  meetCreate:(key,draft)=>{
   if(failOnce){failOnce=false;throw Error('Предпросмотр недоступен.');}
   const {subject,start,end,location}=draft;
   return {kind:'create',owner:key,token:'preview',subject,start,end,location,recipients:[]};
  },
 };
 const ewsReader=new Proxy(methods,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const PlannerUI={bind(){},clearResults(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false};
 const OrganizerUI={bind(){},reset(){},isAction:()=>false};
 $('owner').value=owner;$('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 $('outAttachments').append(el('button'));
 vm.runInNewContext(source,{document,FileReader,browser:{ewsReader},PlannerUI,OrganizerUI,RosterUI:{bind(){}},location:{hash:''}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 $('subject').value=subject;
 $('body').value='Повестка';$('location').value='Кабинет';
 $('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
 const input=$('outAttachPick');
 return {$,calls,names:()=>$('outAttachList').children.map(row=>row.children[0].textContent),
  choose(...files){input.files=files;return input.onchange();},release:()=>release(),
  focused:()=>document.activeElement,submit:()=>$('newForm').onsubmit(event)};
}

test('предпросмотр показывает имена в порядке выбора и суммарный размер после повтора',async()=>{
 const h=await harness(),first=file('z.txt',Buffer.alloc(MiB)),second=file('a.txt',Buffer.alloc(400*1024));
 await h.choose(first,second);
 assert.deepEqual(h.names(),['z.txt','a.txt']);
 await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall(first,second)]);
 assert.equal(h.$('reviewText').textContent,reviewBeforeAttachments+'\nВложения (2): z.txt, a.txt (1,4 МиБ)');
});

test('без вложений текст предпросмотра остаётся прежним',async()=>{
 const h=await harness();await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall()]);
 assert.equal(h.$('reviewText').textContent,reviewBeforeAttachments);
});

test('чтение блокирует предпросмотр, объясняет причину и не меняет фокус',async()=>{
 const h=await harness({holdRead:true}),reading=h.choose(file('повестка.txt',Buffer.from('x')));
 const button=h.$('previewCreate');button.focus();
 try{
  await h.submit();
  assert.deepEqual(h.calls,[inspect]);
  assert.equal(h.$('outAttachStatus').textContent,'Идёт чтение вложений. Отправка невозможна до окончания чтения.');
  assert.equal(h.focused(),button);
 }finally{h.release();await reading;}
});

test('отклонённое вложение блокирует предпросмотр, подсказывает выход и не меняет фокус',async()=>{
 const h=await harness();await h.choose({...file('большой.txt',Buffer.alloc(0)),size:50*MiB+1});
 const button=h.$('previewCreate');button.focus();
 await h.submit();
 assert.deepEqual(h.calls,[inspect]);
 // Правка координатора после grid174/P1: точная причина и подсказка выхода больше не заменяются общим текстом.
 assert.equal(h.$('outAttachStatus').textContent,'«большой.txt»: размер файла больше 50 МиБ.\nЧтобы продолжить, выберите файлы заново или уберите ненужное вложение.');
 assert.equal(h.focused(),button);
});

test('ошибка API оставляет файлы и строки, успешная повторная попытка очищает их',async()=>{
 const h=await harness({failOnce:true}),attachment=file('повестка.txt',Buffer.from('повестка'));
 await h.choose(attachment);
 const row=h.$('outAttachList').children[0];
 await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall(attachment)]);
 assert.equal(h.$('status').textContent,'Предпросмотр недоступен.');
 assert.equal(h.$('review').hidden,true);
 assert.deepEqual(h.names(),['повестка.txt']);
 assert.equal(h.$('outAttachList').children[0],row);
 await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall(attachment),createCall(attachment)]);
 assert.equal(h.$('review').hidden,false);
 assert.equal(h.$('reviewText').textContent,reviewBeforeAttachments+'\nВложения (1): повестка.txt (0,0 МиБ)');
 assert.deepEqual(h.names(),[]);
 assert.equal(h.$('outAttachStatus').textContent,'');
 h.$('cancel').onclick();
 // Правка координатора после grid177/S1: «Назад, не отправлять» возвращает список и статус,
 // поэтому повторный предпросмотр снова содержит тот же файл, а не тихо уходит без него.
 assert.deepEqual(h.names(),['повестка.txt']);
 assert.equal(h.$('outAttachStatus').textContent,'Выбрано файлов: 1.');
 await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall(attachment),createCall(attachment),createCall(attachment)]);
});
