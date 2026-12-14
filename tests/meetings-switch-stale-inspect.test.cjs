'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const A='box-a',B='box-b';
const warningA='Ящик A доступен только для чтения.';
const warningB='Ящик B доступен только для чтения.';
const calendars=[A,B].map(key=>({key,mail:key+'@example.invalid'}));
const actions=['accept','tentative','decline'];
const invite={id:'invite',subject:'Встреча',title:'Встреча',organizer:'sender@example.invalid',
 start:'2030-07-01T09:00:00Z',end:'2030-07-01T10:00:00Z',actions};

function element(tag,attrs=new Map()){
 return {tag,id:attrs.get('id'),value:'',textContent:'',disabled:attrs.has('disabled'),hidden:attrs.has('hidden'),
  checked:attrs.has('checked'),dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},
  querySelectorAll(selector){return this.children.filter(node=>node.tag===selector);},
  getAttribute(name){return attrs.get(name)??null;},
  setAttribute(name,value){attrs.set(name,String(value));},removeAttribute(name){attrs.delete(name);}};
}

async function harness(){
 const nodes=new Map(),requests=[];
 for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
 }
 const $=id=>nodes.get(id)??null;
 const replies=()=>$('verbs').querySelectorAll('button');
 const document={getElementById:$,createElement:tag=>element(tag),querySelectorAll(selector){
  const elements=[...nodes.values(),...replies()];
  if(selector==='button')return elements.filter(node=>node.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return elements.filter(node=>node!==$('owner')&&['input','select','textarea'].includes(node.tag));
 }};
 let boot=true;
 const api={inspect(){
  if(boot){boot=false;return Promise.resolve({calendars});}
  return new Promise((resolve,reject)=>requests.push({owner:$('owner').value,resolve,reject}));
 },meetList:async()=>[invite],meetInspect:async owner=>({...invite,owner})};
 const context=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){}}});
 vm.runInContext(source,context,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('owner').disabled,false,'инициализация завершилась');
 assert.equal($('status').textContent,'');
 assert.deepEqual($('owner').children.map(node=>node.value),[A,B]);

 function request(owner,start){
  const index=requests.length;
  const done=start();
  assert.deepEqual(requests.slice(index).map(entry=>entry.owner),[owner],'запущен ровно один inspect');
  const entry=requests[index];
  return {async resolve(result={}){entry.resolve({calendars,...result});await done;},
   async reject(message){entry.reject(new Error(message));await done;}};
 }
 return {$,replies,
  // work() сериализует события DOM. Для гонки вызываем реальный switchTo в vm,
  // не меняя busy, привязку ящика или код проверки поколений.
  switchTo(owner,mode='new'){
   return request(owner,()=>vm.runInContext(`switchTo(${JSON.stringify(owner)},${JSON.stringify(mode)},true)`,context));
  },
  changeOwner(owner){return request(owner,()=>{$('owner').value=owner;return $('owner').onchange();});},
  async loadInvite(){
   assert.deepEqual($('event').children.map(node=>node.value),[invite.id]);
   $('event').value=invite.id;
   await $('loadEvent').onclick();
   assert.deepEqual(replies().map(node=>node.dataset.action),actions);
  }};
}

function assertButtons(buttons,blocked){
 assert.ok(buttons.length,'есть кнопки для проверки');
 assert.deepEqual(buttons.map(button=>[button.id??button.dataset.action,
  button.getAttribute('aria-disabled'),button.disabled]),
 buttons.map(button=>[button.id??button.dataset.action,blocked?'true':null,blocked]));
}

function assertWriteMode(h,warning='',buttons=[h.$('previewCreate'),h.$('pPreview')]){
 assertButtons(buttons,!!warning);
 const notice=h.$('writeWarning');
 assert.deepEqual({hidden:notice.hidden,text:notice.textContent},{hidden:!warning,text:warning});
}

test('(1) позднее разрешение A не снимает ограничение B, в том числе при возврате на A до нового ответа',async()=>{
 for(const returnToA of [false,true]){
  const h=await harness();
  assertWriteMode(h);
  const stale=h.switchTo(A);
  await h.switchTo(B).resolve({writeWarning:warningB});
  assert.equal(h.$('owner').value,B);
  assertWriteMode(h,warningB);

  // При возврате значение select снова совпадает со старым запросом A,
  // но режим записи до ответа актуального inspect остаётся от B.
  const latest=returnToA?h.switchTo(A):null;
  await stale.resolve();
  assert.equal(h.$('owner').value,returnToA?A:B);
  assertWriteMode(h,warningB);
  if(latest){await latest.resolve();assertWriteMode(h);}
 }
});

test('(2) позднее ограничение A не блокирует уже разрешённый B',async()=>{
 const h=await harness();
 const stale=h.switchTo(A);
 await h.switchTo(B).resolve();
 assertWriteMode(h);
 await stale.resolve({writeWarning:warningA});
 assert.equal(h.$('owner').value,B);
 assertWriteMode(h);
});

test('(3) устаревший отказ не откатывает выбор и не объявляется; актуальный — откатывает и объявляется',async()=>{
 const h=await harness();
 await h.changeOwner(B).resolve({writeWarning:warningB});
 const stale=h.changeOwner(A);
 // Та же цель: сравнения только по значению #owner для защиты от отката недостаточно.
 await h.switchTo(A).resolve({writeWarning:warningA});
 await stale.reject('Устаревший отказ inspect.');
 const selection=()=>({owner:h.$('owner').value,status:h.$('status').textContent});
 assert.deepEqual(selection(),{owner:A,status:''});
 assertWriteMode(h,warningA);

 const current=h.changeOwner(B);
 assert.deepEqual(selection(),{owner:B,status:''});
 await current.reject('Актуальный отказ inspect.');
 assert.deepEqual(selection(),{owner:A,status:'Актуальный отказ inspect.'});
 assertWriteMode(h,warningA);
});

test('(4) из трёх inspect A→B→A применяется только ответ последнего A',async()=>{
 const h=await harness();
 const first=h.switchTo(A),middle=h.switchTo(B),latest=h.switchTo(A);
 assertWriteMode(h);
 await latest.resolve({writeWarning:warningA});
 assertWriteMode(h,warningA);
 await middle.resolve();
 assert.equal(h.$('owner').value,A);
 assertWriteMode(h,warningA);
 await first.resolve({writeWarning:'Устаревшее предупреждение A.'});
 assert.equal(h.$('owner').value,A);
 assertWriteMode(h,warningA);
});

for(const [mode,panel,tab,preview] of [
 ['new','newForm','tabNew','previewCreate'],
 ['personal','personalForm','tabPersonal','pPreview'],
 ['reply','replyPanel','tabReply',null]
]){
 test(`(5/${mode}) позднее разрешение прежнего ящика не включает действия`,async()=>{
  const h=await harness();
  await h.$(tab).onclick();
  assert.equal(h.$(panel).hidden,false);
  const stale=h.switchTo(A,mode);
  await h.switchTo(B,mode).resolve({writeWarning:warningB});
  if(mode==='reply')await h.loadInvite();
  const buttons=()=>preview?[h.$(preview)]:h.replies();
  const before=buttons();
  assertWriteMode(h,warningB,before);
  await stale.resolve();
  assert.equal(h.$('owner').value,B);
  assert.equal(h.$(panel).hidden,false);
  // switchTo перестраивает список приглашений. Проверяем и старые кнопки
  // (чтобы не пропустить их включение перед удалением), и открытые заново.
  assertWriteMode(h,warningB,before);
  if(mode==='reply')await h.loadInvite();
  assertWriteMode(h,warningB,buttons());
 });
}
