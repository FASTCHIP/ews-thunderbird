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
const resolvedZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const offsets=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
function instant(date){
 const offset=offsets.formatToParts(date).find(part=>part.type==='timeZoneName').value;
 return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}
const reviewBeforeAttachments=[
 `Ящик отправителя: ${owner}`,'Новая встреча',`Тема: ${subject}`,
 `${instant(start)} — ${instant(end)} (часовой пояс компьютера: ${resolvedZone()})`,
 'Место: Кабинет','Получатели: ','Внешние адреса: получателей нет.','Повтор: нет',
].join('\n');

async function harness({holdRead=false,failOnce=false,previewBody,attachments,planned=false}={}){
 const elements=new Map(),calls=[],focusLog=[];
 const document={getElementById:$,createElement:el,querySelectorAll:selector=>selector==='button'?[$('previewCreate'),$('pPreview'),$('send')]:[]};
 for(const id of ['reviewHeading','send','previewCreate','pPreview'])$(id).focus=()=>{
  document.activeElement=$(id);
  focusLog.push([id,$('reviewText').textContent,$('send').disabled,$(id).disabled]);
 };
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
  personalCreate:(key,draft)=>({...draft,kind:'personal',owner:key,token:'personal'}),
  plannedCreate:(key,draft)=>methods.meetCreate(key,draft),
  meetCreate:(key,draft)=>{
   if(failOnce){failOnce=false;throw Error('Предпросмотр недоступен.');}
   const {subject,start,end,location,required,optional,resources}=draft;
   const recipients=[...required,...optional,...resources];
   return {kind:'create',owner:key,token:'preview',subject,start,end,location,recipients,body:previewBody,attachments,
    ...(recipients.length?{required,optional,resources}:{})};
  },
 };
 const ewsReader=new Proxy(methods,{get(target,name){return async (...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const PlannerUI={bind(){},clearResults(){},wallState:()=>null,guard:()=>planned?{}:null,manual:()=>false,stale:()=>false};
 const OrganizerUI={bind(){},reset(){},isAction:()=>false};
 $('owner').value=owner;$('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 $('reviewBody').hidden=true;$('reviewBody').open=false;
 $('outAttachments').append(el('button'));
 const context={document,FileReader,browser:{ewsReader},PlannerUI,OrganizerUI,RosterUI:{bind(){}},location:{hash:''}};
 vm.runInNewContext(source,context);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 $('subject').value=subject;
 $('body').value='Повестка';$('location').value='Кабинет';
 $('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
 const input=$('outAttachPick');
 return {$,calls,focusLog,reset:context.resetReview,unlock:()=>context.lock(false),review:context.review,names:()=>$('outAttachList').children.map(row=>row.children[0].textContent),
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
 assert.deepEqual(h.focusLog,[['reviewHeading',reviewBeforeAttachments+'\nВложения (2): z.txt, a.txt (1,4 МиБ)',false,false]]);
 h.unlock();
 assert.equal(h.focusLog.length,1);
 h.$('cancel').onclick();
 assert.deepEqual(h.focusLog.at(-1),['previewCreate','',false,false]);
});

test('число вложений не совпало со списком: нет фокуса и подтверждения',async()=>{
 const h=await harness({attachments:{count:1,names:[],bytes:1}}),attachment=file('план.txt',Buffer.from('x'));
 await h.choose(attachment);await h.submit();
 assert.equal(h.$('review').hidden,true);
 assert.match(h.$('status').textContent,/Сводка о вложениях неполная/);
 await h.$('send').onclick();
 assert.deepEqual(h.calls,[inspect,createCall(attachment)]);
 assert.deepEqual(h.focusLog,[]);
});

test('Enter при планировании: фокус только из исходного поля и без сброса',async()=>{
 for(const action of ['enter','move','reset']){
  const h=await harness({planned:true}),field=h.$('subject');
  field.form=h.$('newForm');field.focus();
  const waiting=h.submit();
  if(action==='move')h.$('location').focus();
  if(action==='reset')h.reset();
  await waiting;
  assert.equal(h.calls[1][0],'plannedCreate');
  assert.deepEqual(h.focusLog.map(row=>row[0]),action==='enter'?['reviewHeading']:[]);
 }
});

test('личное событие: заголовок и возврат к кнопке после разблокировки',async()=>{
 const h=await harness(),$=h.$;
 await $('tabPersonal').onclick();
 $('pSubject').value=subject;$('pStart').value='2030-01-15T09:00';$('pEnd').value='2030-01-15T10:00';
 $('pPreview').focus();h.focusLog.length=0;
 await $('personalForm').onsubmit(event);
 const text=$('reviewText').textContent;
 assert.match(text,/Личное событие/);
 $('cancel').onclick();
 assert.deepEqual(h.focusLog,[['reviewHeading',text,false,false],['pPreview','',false,false]]);
});

test('полное описание из предпросмотра: раскрытие и отмена без отправки, вложение сохранено',async()=>{
 const prefix=' я'.repeat(99)+'я',previewBody=prefix+'📅\n<b>конец</b>  ';
 const h=await harness({previewBody}),attachment=file('план.txt',Buffer.from('план'));
 await h.choose(attachment);await h.submit();
 const trace=[inspect,createCall(attachment)],summary=h.$('reviewText'),details=h.$('reviewBody'),full=h.$('reviewBodyText');
 assert.deepEqual(h.calls,trace);
 assert.equal(summary.textContent,reviewBeforeAttachments.replace('Повтор: нет',`Описание: ${prefix}…\nПовтор: нет`)+
  '\nВложения (1): план.txt (0,0 МиБ)');
 assert.equal(details.hidden,false);assert.equal(details.open,false);
 details.open=true;
 assert.equal(full.textContent,previewBody);
 assert.deepEqual(h.calls,trace);
 await h.$('cancel').onclick();
 assert.equal(details.open,false);assert.equal(details.hidden,true);
 assert.equal(full.textContent,'');assert.equal(summary.textContent,'');
 assert.equal(h.$('review').hidden,true);assert.equal(h.$('controls').hidden,false);
 assert.deepEqual(h.names(),['план.txt']);assert.deepEqual(h.calls,trace);
});

test('граница описания — 200 единиц UTF-16, пустой текст не показывается',async()=>{
 const exact=' '+'а'.repeat(197)+'📅';
 for(const [previewBody,inline,long] of [[exact,exact,false],[exact+' ',exact+'…',true],[' '.repeat(201),'',false],[123,'',false]]){
  const h=await harness({previewBody});await h.submit();
  assert.deepEqual(h.calls,[inspect,createCall()]);
  assert.equal(h.$('reviewText').textContent,inline?reviewBeforeAttachments.replace('Повтор: нет',`Описание: ${inline}\nПовтор: нет`):reviewBeforeAttachments);
  assert.equal(h.$('reviewBody').hidden,!long);assert.equal(h.$('reviewBody').open,false);
  assert.equal(h.$('reviewBodyText').textContent,long?previewBody:'');
 }
});

test('после личного события ответ закрывает и очищает описание без отмены',async()=>{
 const h=await harness(),details=h.$('reviewBody'),full=h.$('reviewBodyText');
 const view={owner,subject,start:start.toISOString(),end:end.toISOString(),body:'ю'.repeat(201)};
 h.review({...view,kind:'personal',busy:'Busy',sensitivity:'Normal'});
 assert.ok(h.$('reviewText').textContent.endsWith('\nОписание: '+'ю'.repeat(200)+'…'));
 assert.equal(details.hidden,false);assert.equal(details.open,false);assert.equal(full.textContent,view.body);
 details.open=true;
 h.review({...view,kind:'reply',action:'accept',recipients:[],note:'Подтверждаю'});
 assert.equal(details.hidden,true);assert.equal(details.open,false);assert.equal(full.textContent,'');
 assert.match(h.$('reviewText').textContent,/Комментарий к ответу: Подтверждаю$/);
 assert.deepEqual(h.calls,[inspect]);
});

test('без вложений текст предпросмотра остаётся прежним',async()=>{
 const h=await harness();await h.submit();
 assert.deepEqual(h.calls,[inspect,createCall()]);
 assert.equal(h.$('reviewText').textContent,reviewBeforeAttachments);
});

test('переход на зимнее время: предпросмотр с участниками, ресурсом и вложением, отмена без отправки',async()=>{
 const previous=process.env.TZ,originalZone=resolvedZone();
 try{
  process.env.TZ='America/New_York';
  assert.equal(resolvedZone(),'America/New_York');
  const h=await harness(),attachment=file('план.txt',Buffer.from('план'));
  const required='first@example.invalid',optional='second@example.invalid',resource='room@example.invalid';
  h.$('start').value='2026-11-01T00:30';h.$('end').value='2026-11-01T02:30';
  h.$('required').value=required;h.$('optional').value=optional;h.$('resources').value=resource;
  await h.choose(attachment);
  await h.submit();
  const call=createCall(attachment),draft=call[2];
  Object.assign(draft,{start:'2026-11-01T04:30:00.000Z',end:'2026-11-01T07:30:00.000Z',
   required:[required],optional:[optional],resources:[resource]});
  assert.deepEqual(h.calls,[inspect,call]);
  assert.equal(h.$('review').hidden,false);
  assert.equal(h.$('controls').hidden,true);
  const text=h.$('reviewText').textContent;
  await h.$('cancel').onclick();
  assert.equal(h.$('review').hidden,true);
  assert.equal(h.$('controls').hidden,false);
  assert.deepEqual(h.calls,[inspect,call]);
  assert.equal(text,[
   `Ящик отправителя: ${owner}`,'Новая встреча',`Тема: ${subject}`,
   `${new Date(draft.start).toLocaleString()} UTC-04:00 — ${new Date(draft.end).toLocaleString()} UTC-05:00 (часовой пояс компьютера: America/New_York)`,
   'Место: Кабинет',`Обязательные: ${required}`,`Необязательные: ${optional}`,
   'Внешние адреса: статус неизвестен (список доменов организации не задан).',
   `Ресурсы: ${resource} (включены в запрос)`,'Повтор: нет','Вложения (1): план.txt (0,0 МиБ)',
  ].join('\n'));
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(resolvedZone(),originalZone);
 }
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
 assert.deepEqual(h.focusLog,[]);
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
