const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const MiB=1024*1024,event={preventDefault(){}};
const file=(name,bytes=Buffer.from('x'))=>({name,type:'text/plain',size:bytes.length,base64:bytes.toString('base64')});

async function harness({personal=false,summary}={}){
 const elements=new Map(),calls=[];
 function element(){
  return {value:'',textContent:'',hidden:false,dataset:{},children:[],
   append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
   setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;}};
 }
 function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
 for(const id of ['outAttachments','pAttachments'])$(id).querySelector=()=>element();
 class FileReader{
  readAsDataURL(f){this.result=`data:${f.type};base64,${f.base64}`;queueMicrotask(()=>this.onload());}
 }
 function preview(kind,owner,draft){
  calls.push({kind,owner,draft:structuredClone(draft)});
  const {attachments,...fields}=draft;
  return {kind,owner,token:'preview',...fields,...(summary===undefined?{}:{attachments:summary})};
 }
 const api={
  async inspect(){return {calendars:[{key:'a',mail:'a@example.invalid'},{key:'b',mail:'b@example.invalid'}]};},
  async meetCreate(owner,draft){return preview('create',owner,draft);},
  async personalCreate(owner,draft){return preview('personal',owner,draft);}
 };
 $('owner').value='a';$('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 const context=vm.createContext({document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
  FileReader,browser:{ewsReader:api},location:{hash:''},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 vm.runInContext(source,context);
 await new Promise(resolve=>setImmediate(resolve));
 if(personal)await $('tabPersonal').onclick();
 const prefix=personal?'pAttach':'outAttach',input=$(prefix+'Pick');
 return {$,calls,hasDraft:()=>vm.runInContext('hasDraft()',context),
  choose(...files){input.files=files;return input.onchange();},
  names:()=>$(prefix+'List').children.map(row=>row.children[0].textContent),
  submit(){
   for(const [id,value] of [['Subject','Тест'],['Start','2030-01-15T09:00'],['End','2030-01-15T10:00']])
    $(personal?'p'+id:id.toLowerCase()).value=value;
   return $(personal?'personalForm':'newForm').onsubmit(event);
  },
  lines:()=>$('reviewText').textContent.split('\n').filter(line=>line.startsWith('Вложения ('))};
}

test('одно вложение образует черновик новой встречи; «Остаться» сохраняет файл',async()=>{
 const h=await harness();
 for(const id of ['subject','body','location','required','optional','resources','recPattern'])assert.equal(h.$(id).value,'');
 assert.equal(h.hasDraft(),false);
 await h.choose(file('повестка.txt'));
 assert.equal(h.hasDraft(),true);
 h.$('owner').value='b';await h.$('owner').onchange();
 assert.equal(h.$('switchNotice').hidden,false);
 assert.match(h.$('switchText').textContent,/В черновике есть неотправленные данные/);
 assert.equal(h.$('owner').value,'a');
 h.$('switchStay').onclick();
 assert.equal(h.$('switchNotice').hidden,true);
 assert.equal(h.$('owner').value,'a');
 assert.equal(h.hasDraft(),true);
 assert.deepEqual(h.names(),['повестка.txt']);
 assert.deepEqual(h.calls,[]);
});

for(const [personal,form] of [[false,'Встреча'],[true,'Личное событие']]){
 test(`${form}: имя после trim совпадает со сводкой, размер берётся из ответа`,async()=>{
  // Размер в стабе намеренно отличается от локального, чтобы различить источники.
  const h=await harness({personal,summary:{count:1,names:['a.txt'],bytes:1.25*MiB}});
  const selected=file(' a.txt ');await h.choose(selected);await h.submit();
  const [call]=h.calls;
  assert.equal(call.kind,personal?'personal':'create');
  assert.deepEqual(call.draft.attachments,[{name:'a.txt',contentType:selected.type,base64:selected.base64}]);
  assert.deepEqual(h.lines(),[`Вложения (1): ${call.draft.attachments[0].name} (1,3 МиБ)`]);
  assert.deepEqual(h.names(),[]);
 });
}

test('без сводки контроллера используются порядок, имена и размер локальных файлов',async()=>{
 const h=await harness();
 await h.choose(file('z.txt',Buffer.alloc(MiB)),file('b.txt',Buffer.alloc(MiB/2)));
 await h.submit();
 assert.deepEqual(h.lines(),['Вложения (2): z.txt, b.txt (1,5 МиБ)']);
});

test('без локальных файлов и без сводки строка не выводится',async()=>{
 const h=await harness({personal:true});await h.submit();
 assert.equal(Object.hasOwn(h.calls[0].draft,'attachments'),false);
 assert.deepEqual(h.lines(),[]);
});

test('явно пустая сводка не заменяется непустым локальным списком',async()=>{
 const h=await harness({summary:{count:0,names:[],bytes:0}});
 await h.choose(file('a.txt'));await h.submit();
 assert.equal(h.calls[0].draft.attachments.length,1);
 assert.deepEqual(h.lines(),[]);
});
