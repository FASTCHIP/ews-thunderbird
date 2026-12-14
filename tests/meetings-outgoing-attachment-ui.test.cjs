const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const MiB=1024*1024;
const file=(name,text='',type='text/plain')=>({name,type,size:Buffer.byteLength(text),base64:Buffer.from(text).toString('base64')});
const draftFile=({name,type,base64})=>({name,contentType:type||'application/octet-stream',base64});
const event={preventDefault(){}};

async function harness({planned=false,hold=false,failPreview=false}={}){
 const els=new Map(),calls=[],reads=[];
 const document={getElementById:$,createElement:tag=>element(tag),querySelectorAll:()=>[]};
 function element(tag){
  return {tag,value:'',textContent:'',hidden:false,disabled:false,dataset:{},attrs:{},children:[],
   append(...children){for(const child of children){child.parent=this;this.children.push(child);}},
   replaceChildren(){for(const child of [...this.children])child.remove();},
   remove(){const p=this.parent;p.children.splice(p.children.indexOf(this),1);this.parent=null;},
   get nextElementSibling(){return this.parent?.children[this.parent.children.indexOf(this)+1];},
   get lastElementChild(){return this.children.at(-1);},
   querySelector(tag){return this.children.find(child=>child.tag===tag);},
   setAttribute(key,value){this.attrs[key]=value;},addEventListener(key,fn){this['on'+key]=fn;},
   focus(){document.activeElement=this;},reset(){this.onreset?.(event);}};
 }
 function $(id){if(!els.has(id))els.set(id,element(id));return els.get(id);}
 const input=$('outAttachPick'),list=$('outAttachList'),status=$('outAttachStatus'),pick=element('button');
 let opened=0,release,aborts=0;
 input.click=()=>{opened++;};
 $('outAttachments').append(pick,input,status,list);
 class FileReader{
  readAsDataURL(f){
   reads.push(f.name);
   const finish=()=>{
    if(this.aborted)return;
    if(f.unreadable){this.onerror();return;}
    this.result=`data:${f.type||'application/octet-stream'};base64,${f.base64}`;this.onload();
   };
   if(hold)release=finish;else queueMicrotask(finish);
  }
  abort(){aborts++;this.aborted=true;this.onabort();}
 }
 function preview(method,key,draft){
  calls.push({method,key,draft:structuredClone(draft)});
  if(failPreview)throw Error('Предпросмотр недоступен.');
  // Сводка по контракту контроллера: {count,names,bytes} или null, а не массив файлов.
  const files=draft.attachments||[];
  return {kind:'create',owner:key,token:'preview',...draft,attachments:files.length?{
   count:files.length,names:files.map(({name})=>name),
   bytes:files.reduce((total,{base64})=>total+base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),0)}:null};
 }
 const api={
  async inspect(){calls.push({method:'inspect'});return {calendars:[{key:'a',mail:'a@example.invalid'},{key:'b',mail:'b@example.invalid'}]};},
  async meetCreate(key,draft){return preview('meetCreate',key,draft);},
  async plannedCreate(key,draft){return preview('plannedCreate',key,draft);},
  async meetConfirm(token){calls.push({method:'meetConfirm',token});return {accepted:true,verified:true};}
 };
 const PlannerUI={bind(){},clearResults(){},resetOwner(){},wallState:()=>null,
  guard:()=>planned?{slot:0}:null,manual:()=>false,stale:()=>false,invalidate(){}};
 const OrganizerUI={bind(){},reset(){},isAction:()=>false};
 $('owner').value='a';$('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 vm.runInNewContext(source,{document,FileReader,browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}},location:{hash:''}});
 await new Promise(resolve=>setImmediate(resolve));
 calls.length=0;
 $('subject').value='Тестовая встреча';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
 return {$,list,status,pick,calls,reads,release:()=>release(),get opened(){return opened;},get aborts(){return aborts;},
  focused:()=>document.activeElement,
  choose(...files){input.files=files;return input.onchange();},
  names:()=>list.children.map(row=>row.children[0].textContent),
  removeButton:index=>list.children[index].lastElementChild,
  submit:()=>$('newForm').onsubmit(event)};
}

test('два файла в исходном порядке попадают в черновик, предпросмотр очищает форму',async()=>{
 const h=await harness(),first=file('z.txt','первый'),second=file('a.bin','второй','');
 h.pick.onclick();assert.equal(h.opened,1);
 await h.choose(first,second);
 assert.deepEqual(h.names(),[first.name,second.name]);
 assert.deepEqual(h.reads,[first.name,second.name]);assert.deepEqual(h.calls,[]);
 await h.submit();
 assert.equal(h.calls[0].method,'meetCreate');
 assert.deepEqual(h.calls[0].draft.attachments,[draftFile(first),draftFile(second)]);
 assert.equal(h.calls.length,1);assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.$('send').onclick();
 assert.deepEqual(h.calls[1],{method:'meetConfirm',token:'preview'});
 assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
});

test('файл больше 50 МиБ не читается, а отказ блокирует вызов API',async()=>{
 const h=await harness();await h.choose({...file('большой.bin'),size:50*MiB+1});
 assert.match(h.status.textContent,/большой\.bin.*50 МиБ/);
 assert.deepEqual(h.names(),[]);assert.deepEqual(h.reads,[]);
 await h.submit();assert.deepEqual(h.calls,[]);
});

test('повтор имени заменяет вложение без изменения порядка, в том числе в плановом черновике',async()=>{
 const h=await harness({planned:true}),other=file('другой.txt','другой'),latest=file('повтор.txt','новый','text/csv');
 await h.choose(file(latest.name,'старый'),other);await h.choose(latest);
 assert.match(h.status.textContent,/повтор\.txt.*заменено/);
 assert.deepEqual(h.names(),[latest.name,other.name]);assert.deepEqual(h.calls,[]);
 await h.submit();assert.equal(h.calls[0].method,'plannedCreate');
 assert.deepEqual(h.calls[0].draft.attachments,[draftFile(latest),draftFile(other)]);
});

test('имя с пробелами по краям заменяет вложение и передаётся после trim',async()=>{
 const h=await harness(),latest=file(' отчёт.txt ','новый');
 await h.choose(file('отчёт.txt','старый'));await h.choose(latest);
 assert.deepEqual(h.names(),['отчёт.txt']);assert.match(h.status.textContent,/отчёт\.txt.*заменено/);
 await h.submit();assert.deepEqual(h.calls[0].draft.attachments,[draftFile({...latest,name:'отчёт.txt'})]);
});

test('«Убрать» переводит фокус на следующую строку, затем на выбор файлов и очищает черновик',async()=>{
 const h=await harness();await h.choose(file('первый.txt'),file('второй.txt'));
 const first=h.removeButton(0),second=h.removeButton(1);
 assert.equal(first.textContent,'Убрать');assert.equal(first.attrs['aria-label'],'Убрать: первый.txt');
 assert.equal(second.attrs['aria-label'],'Убрать: второй.txt');
 first.focus();first.onclick();assert.equal(h.focused(),second);
 second.onclick();assert.equal(h.focused(),h.pick);
 assert.deepEqual(h.names(),[]);assert.deepEqual(h.calls,[]);
 await h.submit();assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
});

test('изначально пустой список не даёт поля attachments',async()=>{
 const h=await harness();await h.submit();
 assert.equal(h.calls.length,1);assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
});

test('reset очищает список, статус и блокировку после отказа',async()=>{
 const h=await harness();await h.choose(file('прежний.txt'));
 await h.choose(file('маленький.txt'),{...file('большой.bin'),size:50*MiB+1});
 assert.deepEqual(h.names(),['прежний.txt']);assert.match(h.status.textContent,/50 МиБ/);
 h.$('newForm').reset();assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.submit();assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
});

test('смена ящика и вкладки очищает вложения без восстановления при возврате',async()=>{
 const h=await harness();await h.choose(file('для ящика a'));
 h.$('owner').value='b';await h.$('owner').onchange();assert.equal(h.$('switchNotice').hidden,false);
 await h.$('switchConfirm').onclick();assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 h.$('owner').value='a';await h.$('owner').onchange();assert.deepEqual(h.names(),[]);
 await h.choose(file('для вкладки'));await h.$('tabPersonal').onclick();
 // Правка координатора после grid177/S1: файлы не теряются молча — смена вкладки сначала
 // требует подтверждения с перечнем, и только подтверждение очищает список.
 assert.equal(h.$('switchNotice').hidden,false);
 assert.equal(h.$('switchText').textContent,'Сменить вкладку? Остальной черновик останется в памяти этой страницы. Вложения не сохранятся: «для вкладки».');
 assert.deepEqual(h.names(),['для вкладки']);assert.equal(h.status.textContent,'Выбрано файлов: 1.');
 await h.$('switchConfirm').onclick();
 assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.$('tabNew').onclick();assert.deepEqual(h.names(),[]);
 assert.deepEqual(h.calls.map(call=>call.method),['inspect','inspect']);
});

test('лимит общего размера учитывает замену и не читает файл сверх 100 МиБ',async()=>{
 const h=await harness();
 // Стаб не выделяет содержимое больших файлов: размеры проверяются по File.size при выборе.
 const large={...file('1.bin'),size:50*MiB};
 await h.choose(large,{...large,name:'2.bin'},{...large},{...file('3.bin','x')});
 assert.deepEqual(h.names(),[]);assert.deepEqual(h.reads,['1.bin','2.bin','1.bin']);
 assert.match(h.status.textContent,/3\.bin.*100 МиБ/);
 await h.submit();assert.deepEqual(h.calls,[]);
});

test('21-й файл отклоняется, замена на пределе допустима',async()=>{
 const h=await harness(),files=Array.from({length:21},(_,i)=>file(`${i}.txt`));
 await h.choose(...files);assert.equal(h.list.children.length,0);assert.equal(h.reads.length,20);
 assert.match(h.status.textContent,/20\.txt.*20 файлов/);
 await h.submit();assert.deepEqual(h.calls,[]);
 await h.choose(...files.slice(0,20));assert.equal(h.list.children.length,20);
 await h.choose(file('0.txt','новый'));assert.match(h.status.textContent,/заменено/);
 await h.submit();assert.equal(h.calls[0].draft.attachments.length,20);
});

test('незавершённое чтение блокирует предпросмотр, reset отменяет чтение',async()=>{
 const h=await harness({hold:true});const reading=h.choose(file('не дочитан.txt','x'));
 await h.submit();assert.deepEqual(h.calls,[]);
 h.$('newForm').reset();h.release();await reading;
 assert.equal(h.aborts,1);assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.submit();assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
});

test('ошибка чтения не заменяет прежний файл и блокирует предпросмотр',async()=>{
 const h=await harness();const original=file('отчёт.txt','старый');
 await h.choose(original);await h.choose({...file(original.name,'новый'),unreadable:true});
 assert.match(h.status.textContent,/не удалось прочитать/);assert.deepEqual(h.names(),[original.name]);
 await h.submit();assert.deepEqual(h.calls,[]);
 await h.choose(file('дополнение.txt'));await h.submit();
 assert.deepEqual(h.calls[0].draft.attachments[0],draftFile(original));
});

test('ошибка предпросмотра оставляет выбранные файлы в форме',async()=>{
 const h=await harness({failPreview:true});await h.choose(file('повестка.txt'));
 await h.submit();assert.equal(h.calls.length,1);
 assert.deepEqual(h.names(),['повестка.txt']);assert.match(h.$('status').textContent,/недоступен/);
});
