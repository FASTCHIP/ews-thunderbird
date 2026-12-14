const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const MiB=1024*1024,event={preventDefault(){}};
const hint='Чтобы продолжить, выберите файлы заново или уберите ненужное вложение.';
function file(name,bytes,type='text/plain'){
 const buffer=Buffer.from(bytes);
 return {name,type,size:buffer.length,base64:buffer.toString('base64')};
}
const attachment=({name,type,base64})=>({name:name.trim(),contentType:type,base64});

async function harness(personal){
 const elements=new Map(),calls=[],reads=[];
 function element(tag){return {tag,value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children.length=0;},
  querySelector(tag){return this.children.find(node=>node.tag===tag);},
  setAttribute(){},addEventListener(key,fn){this['on'+key]=fn;},reset(){this.onreset?.(event);}};}
 function $(id){if(!elements.has(id))elements.set(id,element(id));return elements.get(id);}
 let aborts=0;
 class FileReader{
  readAsDataURL(f){
   reads.push(f.name);
   const finish=()=>{
    if(this.aborted)return;
    if(f.unreadable){this.onerror();return;}
    this.result=`data:${f.type};base64,${f.base64}`;this.onload();
   };
   if(f.hold)f.hold(finish);else queueMicrotask(finish);
  }
  abort(){aborts++;this.aborted=true;this.onabort();}
 }
 const owner='test@example.invalid',previewMethod=personal?'personalCreate':'meetCreate';
 const methods={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  [previewMethod]:(key,draft)=>({kind:personal?'personal':'create',owner:key,token:'preview',...draft,attachments:null}),
  meetConfirm:()=>({accepted:true,verified:true})};
 const api=new Proxy(methods,{get(target,method){return async (...args)=>{
  calls.push([method,...structuredClone(args)]);return target[method](...args);
 };}});
 $('owner').value=owner;
 $('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 $('outAttachments').append(element('button'));$('pAttachments').append(element('button'));
 vm.runInNewContext(source,{document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
  FileReader,browser:{ewsReader:api},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false,resetOwner(){}},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await new Promise(resolve=>setImmediate(resolve));
 if(personal)await $('tabPersonal').onclick();
 const prefix=personal?'p':'out',input=$(prefix+'AttachPick'),list=$(prefix+'AttachList');
 $(personal?'pSubject':'subject').value='Проверка вложений';
 $(personal?'pStart':'start').value='2030-01-15T09:00';
 $(personal?'pEnd':'end').value='2030-01-15T10:00';
 return {$,calls,reads,previewMethod,status:$(prefix+'AttachStatus'),get aborts(){return aborts;},
  choose(...files){input.files=files;return input.onchange();},
  names:()=>list.children.map(row=>row.children[0].textContent),
  submit:()=>$(personal?'personalForm':'newForm').onsubmit(event),send:()=>$('send').onclick()};
}

async function assertBlocked(h){
 await h.submit();await h.send();
 assert.equal(h.$('review').hidden,true);
 assert.deepEqual(h.calls,[['inspect']]);
}

for(const [form,personal] of [['Встреча',false],['Личное событие',true]]){
 test(`${form}: превышение лимита откатывает даже удачную замену`,async()=>{
  const h=await harness(personal),first=file('z.bin',[0,255,1],'application/octet-stream'),second=file('a.txt','исходное');
  const replacement=file(' z.bin ','замена','text/csv'),oversize={...file('большой.bin',''),size:50*MiB+1};
  await h.choose(first,second);
  await h.choose(replacement,oversize);
  assert.deepEqual(h.names(),[first.name,second.name]);
  assert.deepEqual(h.reads,[first.name,second.name,replacement.name]);
  assert.equal(h.status.textContent,`«большой.bin»: размер файла больше 50 МиБ.\n${hint}`);
  await assertBlocked(h);
  const retry=file('повтор.txt','');
  await h.choose(retry);await h.submit();
  assert.deepEqual(h.calls.map(([method])=>method),['inspect',h.previewMethod]);
  assert.deepEqual(h.calls[1][2].attachments,[first,second,retry].map(attachment));
 });

 test(`${form}: ошибка чтения откатывает оба новых файла`,async()=>{
  const h=await harness(personal),first=file('z.txt','первый'),second=file('a.txt','второй');
  await h.choose(first,second,{...file('ошибка.txt',''),unreadable:true});
  assert.deepEqual(h.names(),[]);
  assert.deepEqual(h.reads,[first.name,second.name,'ошибка.txt']);
  assert.equal(h.status.textContent,`«ошибка.txt»: не удалось прочитать файл.\n${hint}`);
  await assertBlocked(h);
  const retry=file('повтор.txt','');
  await h.choose(retry);await h.submit();
  assert.deepEqual(h.calls[1][2].attachments,[attachment(retry)]);
 });

 test(`${form}: успешная порция целиком восстанавливает предпросмотр и отправку`,async()=>{
  const h=await harness(personal),original=file('z.txt','старый'),other=file('a.bin',Buffer.alloc(MiB,255));
  const first=file('c.txt',Buffer.alloc(MiB/4,42)),replacement=file(' z.txt ',Buffer.alloc(MiB/2,1)),last=file('b.txt',Buffer.alloc(MiB/4,2));
  await h.choose(original,other);
  await h.choose({...file('ошибка.txt',''),unreadable:true});
  await assertBlocked(h);
  await h.choose(first,replacement,last);
  assert.deepEqual(h.names(),[original.name,other.name,first.name,last.name]);
  assert.equal(h.status.textContent,'«z.txt»: прежнее вложение заменено.\nВыбрано файлов: 4.');
  await h.send();assert.deepEqual(h.calls,[['inspect']]);
  await h.submit();
  assert.deepEqual(h.calls.map(([method])=>method),['inspect',h.previewMethod]);
  const {attachments}=h.calls[1][2];
  assert.deepEqual(attachments,[replacement,other,first,last].map(attachment));
  assert.equal(attachments.reduce((n,f)=>n+Buffer.from(f.base64,'base64').length,0),2*MiB);
  assert.match(h.$('reviewText').textContent,/Вложения \(4\): z\.txt, a\.bin, c\.txt, b\.txt \(2,0 МиБ\)/);
  await h.send();
  assert.deepEqual(h.calls.map(([method])=>method),['inspect',h.previewMethod,'meetConfirm']);
  assert.deepEqual(h.calls[2],['meetConfirm','preview']);
 });

 test(`${form}: причины ошибок чтения и лимитов идут в порядке выбора`,async()=>{
  const h=await harness(personal);
  await h.choose({...file('не читается.txt',''),unreadable:true},
   {...file('большой.bin',''),size:50*MiB+1},{...file('снова ошибка.txt',''),unreadable:true});
  assert.deepEqual(h.reads,['не читается.txt','снова ошибка.txt']);
  assert.equal(h.status.textContent,[
   '«не читается.txt»: не удалось прочитать файл.','«большой.bin»: размер файла больше 50 МиБ.',
   '«снова ошибка.txt»: не удалось прочитать файл.',hint].join('\n'));
 });

 test(`${form}: смена вкладки во время чтения отменяет всю порцию`,async()=>{
  const h=await harness(personal),first=file('первый.txt','первый');
  let release,started;
  const paused=new Promise(resolve=>{started=resolve;});
  const reading=h.choose(first,{...file('второй.txt','второй'),hold(finish){release=finish;started();}});
  await paused;
  assert.deepEqual(h.names(),[]);
  await h.$(personal?'tabNew':'tabPersonal').onclick();
  // Правка координатора после grid177/S1: незавершённое чтение больше не отменяется молча —
  // смена вкладки сначала показывает перечень и ждёт подтверждения.
  assert.equal(h.$('switchNotice').hidden,false);
  assert.equal(h.$('switchText').textContent,'Сменить вкладку? Остальной черновик останется в памяти этой страницы. Вложения не сохранятся: «первый.txt», «второй.txt».');
  await h.$('switchConfirm').onclick();
  release();await reading;
  await h.$(personal?'tabPersonal':'tabNew').onclick();
  assert.equal(h.aborts,1);
  assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
  assert.deepEqual(h.calls,[['inspect']]);
 });
}
