'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const filename='xpi/meetings.js';
const source=readFileSync(filename,'utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const [A,B,C]=['box-a','box-b','box-c'];
const calendars=[A,B,C].map(key=>({key,mail:`${key}@example.invalid`}));
const initialCalls=[['inspect',''],['inspect',A]];
const panels=['newForm','personalForm','replyPanel','orgPanel'];
const previewError='Предпросмотр недоступен.';
const previewSubject='Личное событие';

function file(name,text,type='text/plain'){
 const bytes=Buffer.from(text);
 return {name,type,size:bytes.length,base64:bytes.toString('base64')};
}
const first=file('заметка.txt','Содержимое A');
const second=file('таблица.csv','a,b\n1,2','text/csv');
function previewCall(owner,subject,...files){
 return ['personalCreate',owner,{subject,body:'',location:'',
  start:'2030-07-01T00:00:00.000Z',end:'2030-07-02T00:00:00.000Z',
  allDay:true,busy:'Busy',sensitivity:'Normal',categories:[],
  ...(files.length?{attachments:files.map(({name,type,base64})=>({name,contentType:type,base64}))}:{})}];
}

function element(tag,attrs=new Map()){
 return {tag,value:attrs.get('value')??'',hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),
  textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(){this.children.length=0;},
  querySelectorAll(selector){return this.children.filter(node=>node.tag===selector);},
  getAttribute(name){return attrs.get(name)??null;},
  setAttribute(name,value){attrs.set(name,String(value));},removeAttribute(name){attrs.delete(name);},
  addEventListener(name,handler){this['on'+name]=handler;}};
}

async function harness({rejectPreview=false}={}){
 const nodes=new Map(),calls=[];
 for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
 }
 const $=id=>nodes.get(id)??null;
 for(const id of ['pAttachments','outAttachments'])$(id).querySelector=tag=>tag==='button'?element(tag):null;
 const input=$('pAttachPick'),list=$('pAttachList');
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  if(selector==='button')return [...nodes.values(),...$('verbs').children].filter(node=>node.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return [...nodes.values()].filter(node=>node!==$('owner')&&['input','select','textarea'].includes(node.tag));
 }};
 class FileReader{
  readAsDataURL(f){queueMicrotask(()=>{
   this.result=`data:${f.type};base64,${f.base64}`;this.onload();
  });}
 }
 const handlers={
  inspect:()=>({calendars}),
  personalCreate(owner,draft){
   if(rejectPreview)throw Error(previewError);
   // Заглушка повторяет фактический контракт контроллера: сводка {count,names,bytes} или null, а не массив файлов.
   const files=draft.attachments||[];
   return {kind:'personal',owner,token:'preview',...draft,attachments:files.length?{
    count:files.length,names:files.map(({name})=>name),
    bytes:files.reduce((total,{base64})=>total+base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),0)}:null};
  },
  meetList:()=>[]
 };
 // Незнакомый вызов тоже попадёт в журнал, даже если work() перехватит ошибку.
 const api=new Proxy(handlers,{get(target,name){return async(...args)=>{
  calls.push([name,...(name==='inspect'?[$('owner').value]:[]),...structuredClone(args)]);
  return target[name](...args);
 };}});
 vm.runInNewContext(source,{document,FileReader,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}},
 {filename});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual($('owner').children.map(option=>option.value),[A,B,C]);
 function select(owner){$('owner').value=owner;return $('owner').onchange();}
 await select(A);
 await $('tabPersonal').onclick();
 assert.deepEqual(calls,initialCalls);
 const h={$,calls,select,click:id=>$(id).onclick(),
  choose(...files){input.files=files;return input.onchange();},
  names:()=>list.children.map(row=>row.children[0].textContent),
  async preview(subject=previewSubject){
   $('pSubject').value=subject;$('pAllDay').checked=true;
   $('pStart').value='2030-07-01';$('pEnd').value='2030-07-02';
   let prevented=false;
   await $('personalForm').onsubmit({preventDefault(){prevented=true;}});
   assert.equal(prevented,true);
  }
 };
 context(h,A,'personalForm');noWarning(h);assert.deepEqual(h.names(),[]);
 return h;
}

function context({$},owner,panel){
 assert.equal($('owner').value,owner);
 assert.deepEqual(panels.map(id=>[id,$(id).hidden]),panels.map(id=>[id,id!==panel]));
}
function warning({$},stayLabel){
 assert.equal($('switchNotice').hidden,false);
 assert.match($('switchText').textContent,/вложения[^.]*не сохранятся/i);
 assert.equal($('switchStay').getAttribute('aria-label'),stayLabel);
}
const ownerWarning=h=>warning(h,'Остаться в текущем почтовом ящике');
const tabWarning=h=>warning(h,'Остаться на текущей вкладке');
// Выбранный режим «весь день» с датами — тоже неотправленные данные, поэтому переключение ящика
// предупреждает о них точным текстом, а не молча теряет черновик (правка координатора после grid170/J1).
function draftWarning({$},prev){
 assert.equal($('switchNotice').hidden,false);
 assert.equal($('switchText').textContent,'В черновике есть неотправленные данные для «'+prev+'». Переключение сохранит черновик только в памяти этой страницы.');
 assert.equal($('switchStay').getAttribute('aria-label'),'Остаться в текущем почтовом ящике');
}
function noWarning({$}){
 assert.equal($('switchNotice').hidden,true);
 assert.equal($('switchText').textContent,'');
}

test('одно личное вложение предупреждает о потере и блокирует смену ящика до подтверждения',async()=>{
 const h=await harness();
 assert.equal(h.$('pSubject').value,'');
 await h.choose(first);
 assert.deepEqual(h.names(),[first.name]);
 await h.select(B);
 ownerWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.calls,initialCalls);
 await h.click('switchConfirm');
 noWarning(h);context(h,B,'personalForm');
 assert.deepEqual(h.calls,[...initialCalls,['inspect',B]]);
});

test('подтверждение использует сохранённые ящик и режим, а не изменённые селектор и вкладку',async()=>{
 const h=await harness();
 await h.choose(first);await h.select(B);
 ownerWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.calls,initialCalls);
 // Только DOM: обработчик вкладки заменил бы ожидающее подтверждение.
 h.$('owner').value=C;h.$('personalForm').hidden=true;h.$('replyPanel').hidden=false;
 context(h,C,'replyPanel');
 await h.click('switchConfirm');
 noWarning(h);context(h,B,'personalForm');
 assert.deepEqual(h.calls,[...initialCalls,['inspect',B]]);
});

test('«Остаться» восстанавливает #owner, оставляет те же строки и все байты вложений',async()=>{
 const h=await harness();
 await h.choose(first,second);
 const rows=h.$('pAttachList').children.slice();
 assert.deepEqual(h.names(),[first.name,second.name]);
 await h.select(B);
 ownerWarning(h);context(h,A,'personalForm');
 h.$('owner').value=B;
 await h.click('switchStay');
 noWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.names(),[first.name,second.name]);
 rows.forEach((row,i)=>assert.equal(h.$('pAttachList').children[i],row));
 await h.click('switchConfirm'); // Отменённая заявка больше не исполняется.
 context(h,A,'personalForm');
 assert.deepEqual(h.calls,initialCalls);
 await h.preview();
 assert.equal(h.$('review').hidden,false);
 assert.deepEqual(h.calls,[...initialCalls,previewCall(A,previewSubject,first,second)]);
});

test('personal → new: отмена сохраняет вложение, подтверждение очищает его и открывает новую встречу',async()=>{
 const h=await harness({rejectPreview:true});
 await h.choose(first);
 assert.deepEqual(h.names(),[first.name]);
 await h.click('tabNew');
 tabWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.calls,initialCalls);
 await h.click('switchStay');
 noWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.names(),[first.name]);
 assert.deepEqual(h.calls,initialCalls);
 // Проверяем байты через API, не давая успешному предпросмотру очистить список.
 await h.preview();
 const afterPreview=[...initialCalls,previewCall(A,previewSubject,first)];
 assert.deepEqual(h.calls,afterPreview);
 assert.equal(h.$('status').textContent,previewError);
 assert.deepEqual(h.names(),[first.name]);
 h.$('pSubject').value='';
 await h.click('tabNew');
 tabWarning(h);context(h,A,'personalForm');
 await h.click('switchConfirm');
 noWarning(h);context(h,A,'newForm');
 assert.deepEqual(h.names(),[]);
 assert.equal(h.$('pAttachStatus').textContent,'');
 await h.click('tabPersonal');
 context(h,A,'personalForm');assert.deepEqual(h.names(),[]);
 assert.deepEqual(h.calls,afterPreview);
 await h.preview();
 assert.deepEqual(h.calls,[...afterPreview,previewCall(A,previewSubject)]);
});

test('A → B → A: файлы A не уходят в B и не возвращаются вместе с текстом черновика A',async()=>{
 const h=await harness(),subjectA='Черновик A';
 h.$('pSubject').value=subjectA;
 await h.choose(first);
 assert.deepEqual(h.names(),[first.name]);
 await h.select(B);
 ownerWarning(h);context(h,A,'personalForm');
 assert.deepEqual(h.calls,initialCalls);
 await h.click('switchConfirm');
 noWarning(h);context(h,B,'personalForm');
 assert.deepEqual(h.names(),[]);assert.equal(h.$('pSubject').value,'');
 await h.preview('Проверка B');
 assert.equal(h.$('review').hidden,false);
 const afterB=[...initialCalls,['inspect',B],previewCall(B,'Проверка B')];
 assert.deepEqual(h.calls,afterB);
 await h.click('cancel');
 h.$('pSubject').value='';
 await h.select(A);
 draftWarning(h,B);context(h,B,'personalForm');
 await h.click('switchConfirm');
 noWarning(h);context(h,A,'personalForm');
 assert.equal(h.$('pSubject').value,subjectA);
 assert.deepEqual(h.names(),[]);
 await h.preview(subjectA);
 assert.equal(h.$('review').hidden,false);
 assert.deepEqual(h.calls,[...afterB,['inspect',A],previewCall(A,subjectA)]);
});

test('без вложений смена ящика и вкладки проходит без предупреждения и подтверждения',async()=>{
 const h=await harness();
 assert.deepEqual(h.names(),[]);
 const switching=h.select(B);
 noWarning(h);assert.equal(h.$('owner').value,B);
 await switching;
 noWarning(h);context(h,B,'personalForm');
 const afterB=[...initialCalls,['inspect',B]];
 assert.deepEqual(h.calls,afterB);
 await h.click('tabNew');
 noWarning(h);context(h,B,'newForm');
 assert.deepEqual(h.calls,afterB);
});
