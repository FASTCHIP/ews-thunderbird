const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const MiB=1024*1024,event={preventDefault(){}};
function file(name,text='',type='text/plain'){
 const bytes=Buffer.from(text);
 return {name,type,size:bytes.length,base64:bytes.toString('base64')};
}
const attachment=({name,type,base64})=>({name:name.trim(),contentType:type||'application/octet-stream',base64});

async function harness(){
 const els=new Map(),reads=[],calls=[];
 function element(){
  return {value:'',textContent:'',hidden:false,dataset:{},children:[],
   append(...children){this.children.push(...children);},replaceChildren(){this.children.length=0;},
   setAttribute(){},addEventListener(key,fn){this['on'+key]=fn;}};
 }
 function $(id){if(!els.has(id))els.set(id,element());return els.get(id);}
 const input=$('pAttachPick'),list=$('pAttachList'),status=$('pAttachStatus'),button=element();
 $('pAttachments').querySelector=tag=>tag==='button'?button:null;
 let opened=0,fail=false;
 input.click=()=>{opened++;};
 class FileReader{
  readAsDataURL(f){reads.push(f.name);queueMicrotask(()=>{
   this.result=`data:${f.type||'application/octet-stream'};base64,${f.base64}`;this.onload();
  });}
 }
 const api={
  async inspect(){return {calendars:[{key:'a',mail:'a@example.invalid'},{key:'b',mail:'b@example.invalid'}]};},
  async personalCreate(owner,draft){
   calls.push({owner,draft:structuredClone(draft)});
   if(fail)throw Error('Предпросмотр недоступен.');
   // Сводка по контракту контроллера: {count,names,bytes} или null, а не массив файлов.
   const files=draft.attachments||[];
   return {kind:'personal',owner,token:'preview',...draft,attachments:files.length?{
    count:files.length,names:files.map(({name})=>name),
    bytes:files.reduce((total,{base64})=>total+base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),0)}:null};
  }
 };
 $('owner').value='a';$('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 vm.runInNewContext(source,{document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
  FileReader,browser:{ewsReader:api},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();
 return {$,reads,calls,status,button,get opened(){return opened;},failPreview(value){fail=value;},
  choose(...files){input.files=files;return input.onchange();},
  names:()=>list.children.map(row=>row.children[0].textContent),
  submit(){ $('pSubject').value='Личное событие';return $('personalForm').onsubmit(event); }};
}

test('личная форма содержит свой блок выбора файлов с подсказкой и живым статусом',()=>{
 const html=readFileSync('xpi/meetings.html','utf8');
 const form=html.match(/<form id="personalForm"[^>]*>([\s\S]*?)<\/form>/);
 assert.ok(form);
 const block=form[1].match(/<fieldset id="pAttachments" aria-describedby="pAttachHint">([\s\S]*?)<\/fieldset>/);
 assert.ok(block);assert.match(block[1],/<legend>Вложения личного события<\/legend>/);
 assert.match(block[1],/<p id="pAttachHint"[^>]*>До 20 файлов, до 50 МиБ на файл и до 100 МиБ всего\./);
 assert.match(block[1],/<button type="button" aria-label="Выбрать файлы для личного события" aria-describedby="pAttachHint">Выбрать файлы<\/button>/);
 assert.match(block[1],/<input id="pAttachPick" type="file" multiple hidden /);
 assert.match(block[1],/<p id="pAttachStatus" role="status" aria-live="polite" aria-atomic="true">/);
 assert.match(block[1],/<ul id="pAttachList"/);
});

test('два файла читаются и передаются в api.personalCreate; успешный предпросмотр очищает форму',async()=>{
 const h=await harness(),first=file('z.txt','первый'),second=file('a.bin','второй','');
 h.button.onclick();assert.equal(h.opened,1);
 await h.choose(first,second);
 assert.deepEqual(h.names(),[first.name,second.name]);assert.deepEqual(h.reads,[first.name,second.name]);
 assert.deepEqual(h.calls,[]);
 await h.submit();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].owner,'a');
 assert.deepEqual(h.calls[0].draft.attachments,[attachment(first),attachment(second)]);
 assert.match(h.$('reviewText').textContent,/Вложения \(2\): z\.txt, a\.bin/);
 assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
});

test('после trim имя хранится один раз, замена сохраняет порядок',async()=>{
 const h=await harness(),other=file('другой.txt','другой'),latest=file(' a.txt ','новый','text/csv');
 await h.choose(file('a.txt','старый'),other);await h.choose(latest);
 assert.deepEqual(h.names(),['a.txt',other.name]);assert.match(h.status.textContent,/a\.txt.*заменено/);
 await h.submit();assert.deepEqual(h.calls[0].draft.attachments,[attachment(latest),attachment(other)]);
});

const large={...file('большой.bin'),size:50*MiB};
for(const [limit,accepted,refused] of [
 ['50 МиБ',[],{...large,size:large.size+1}],
 ['100 МиБ',[large,{...large,name:'второй.bin'}],file('лишний.txt','x')],
 ['20 файлов',Array.from({length:20},(_,i)=>file(`${i}.txt`)),file('лишний.txt')]
])test(`превышение лимита ${limit}: файл не читается, причина видна и API не вызывается`,async()=>{
 const h=await harness(),names=accepted.map(f=>f.name);
 await h.choose(...accepted,refused);
 assert.deepEqual(h.reads,names);assert.deepEqual(h.names(),[]);
 const reason=new RegExp(limit);
 assert.match(h.status.textContent,reason);assert.ok(h.status.textContent.includes(refused.name));
 await h.submit();assert.deepEqual(h.calls,[]);assert.match(h.status.textContent,reason);
});

test('ошибка предпросмотра оставляет строки и содержимое для повтора',async()=>{
 const h=await harness(),original=file('заметка.txt','содержимое');
 await h.choose(original);h.failPreview(true);await h.submit();
 assert.deepEqual(h.names(),[original.name]);assert.match(h.$('status').textContent,/недоступен/);
 h.failPreview(false);await h.submit();
 assert.equal(h.calls.length,2);
 for(const {draft} of h.calls)assert.deepEqual(draft.attachments,[attachment(original)]);
 assert.deepEqual(h.names(),[]);
});

test('без файлов в объекте нет поля attachments; reset очищает список, отказ и статус',async()=>{
 const h=await harness();await h.submit();
 assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
 await h.$('cancel').onclick();
 await h.choose(file('прежняя.txt'));
 await h.choose(file('заметка.txt'),{...large,size:large.size+1});
 assert.deepEqual(h.names(),['прежняя.txt']);assert.match(h.status.textContent,/50 МиБ/);
 h.$('personalForm').onreset(event);
 assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.submit();assert.equal(h.calls.length,2);assert.equal(Object.hasOwn(h.calls[1].draft,'attachments'),false);
});

test('одно вложение без других полей требует подтверждения смены ящика или вкладки',async()=>{
 const h=await harness();assert.equal(h.$('pSubject').value,'');
 await h.choose(file('заметка.txt'));
 h.$('owner').value='b';await h.$('owner').onchange();
 assert.equal(h.$('owner').value,'a');assert.equal(h.$('switchNotice').hidden,false);
 assert.match(h.$('switchText').textContent,/вложения.*не сохранятся/i);
 await h.$('switchStay').onclick();assert.deepEqual(h.names(),['заметка.txt']);
 h.$('owner').value='b';await h.$('owner').onchange();await h.$('switchConfirm').onclick();
 assert.equal(h.$('owner').value,'b');assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 await h.choose(file('другая.txt'));await h.$('tabNew').onclick();
 assert.equal(h.$('personalForm').hidden,false);assert.equal(h.$('switchNotice').hidden,false);
 assert.match(h.$('switchText').textContent,/вложения.*не сохранятся/i);
 await h.$('switchStay').onclick();assert.deepEqual(h.names(),['другая.txt']);
 await h.$('tabNew').onclick();await h.$('switchConfirm').onclick();
 assert.equal(h.$('personalForm').hidden,true);assert.equal(h.$('newForm').hidden,false);
 await h.$('tabPersonal').onclick();assert.deepEqual(h.names(),[]);assert.equal(h.status.textContent,'');
 assert.deepEqual(h.calls,[]);
});
