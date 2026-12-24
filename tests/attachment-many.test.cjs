'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const calendar={kind:'calendar',id:'item-1'};
const files=Array.from({length:6},(_,i)=>({kind:'file',id:`file-${i+1}`,name:`отчёт-${i+1}.txt`,size:5,type:'text/plain',inline:false,tooBig:false}));
const payload=file=>({name:file.name,size:file.size,type:'text/plain',base64:'aGVsbG8='});

async function harness({listed=files,transfer=async file=>payload(file),meetReply,onURL}={}){
 const els=new Map(),events=new Map(),calls=[],created=[],revoked=[];
 let focused=null;
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},attrs:{},
  get isConnected(){return this===$('replyPanel')||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){assert.ok(this.parent);item.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,item);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){if(this.parent&&!this.disabled)focused=this;},
  set innerHTML(_){assert.fail('Вставка HTML недопустима');}
 });
 const $=id=>{if(!els.has(id))els.set(id,node(id.startsWith('tab')||id==='loadEvent'?'button':'div'));return els.get(id);};
 $('replyPanel').append($('details'),$('verbs'),$('replyAttachments'),$('replyCommentRow'));
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),meetList:async()=>[],
  meetContext:async()=>({kind:'reply',key:'A',id:calendar.id}),
  meetInspect:async()=>({subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
   start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],attachments:{count:listed.length,listed}}),
  meetReply,meetAttachment(...args){calls.push(args);return transfer(listed.find(file=>file.id===args[2]));}
 };
 const ctx=vm.createContext({document:{get activeElement(){return focused;},getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?
  [...els.values()].flatMap(n=>[n,...descendants(n)]).filter(n=>n.tag==='button'):[]},
  location:{hash:'#ctx-fixture'},window:{addEventListener:(name,fn)=>events.set(name,fn)},browser:{ewsReader:api},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){}},atob,Blob,
  URL:{createObjectURL(blob){const url='blob:fixture-'+created.length;created.push({url,blob});onURL?.(created.length-1);return url;},revokeObjectURL:url=>revoked.push(url)}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('busy',ctx),false);
 return {$,calls,created,revoked,focused:()=>focused,leave:()=>events.get('pagehide')(),
  buttons:()=>descendants($('replyAttachments')).filter(n=>n.tag==='button'),
  links:()=>descendants($('replyAttachments')).filter(n=>n.tag==='a')};
}

const attachmentCall=file=>['A',calendar.id,file.id];
const buttonLabels=buttons=>buttons.map(button=>button.textContent);
const expectedLabels=files.map(file=>'Загрузить: '+file.name);
const buttonState=button=>({button,parent:button.parent,onclick:button.onclick,text:button.textContent,
 disabled:button.disabled,dataset:{...button.dataset},attrs:{...button.attrs}});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function readyLink(h,button,file,index){
 assert.equal(h.links().length,1);
 const [link]=h.links(),{blob,url}=h.created[index];
 assert.equal(button.disabled,true);
 assert.equal(button.dataset.unavailable,'yes');
 assert.equal(button.parent.children[button.parent.children.indexOf(button)+1],link);
 assert.equal(link.href,url);
 assert.equal(link.download,file.name);
 assert.equal(link.textContent,'Сохранить: '+file.name);
 assert.equal(blob.size,file.size);
 assert.equal(blob.type,'application/octet-stream');
 assert.equal(h.focused(),link);
 link.onclick({preventDefault:()=>assert.fail('Текущая ссылка должна работать')});
 return link;
}

test('шесть вложений календаря имеют отдельные кнопки и запрашиваются по своим идентификаторам',async()=>{
 const h=await harness(),buttons=h.buttons();
 assert.equal(buttons.length,6);
 assert.equal(new Set(buttons).size,6);
 assert.deepEqual(buttonLabels(buttons),expectedLabels);
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.links(),[]);
 for(const button of buttons){
  assert.equal(button.type,'button');
  assert.equal(button.disabled,false);
  await button.onclick();
 }
 assert.deepEqual(h.calls,files.map(attachmentCall));
});

for(const [name,index,result] of [
 ['сбой транспорта',1,async()=>{throw Error('Соединение прервано');}],
 ['неверное имя',2,async file=>({...payload(file),name:'другой.txt'})],
 ['неверный заявленный размер',3,async file=>({...payload(file),size:4})],
 ['неверная длина base64',4,async file=>({...payload(file),base64:'aGVsbG8hISE='})]
]){
 test(`${name}: восстанавливается только нажатая кнопка среди шести вложений`,async()=>{
  const file=files[index],h=await harness({transfer:f=>f===file?result(f):Promise.resolve(payload(f))});
  const buttons=h.buttons(),button=buttons[index],others=buttons.filter(b=>b!==button);
  assert.equal(buttons.length,6);
  assert.equal(button.disabled,false);
  const before=others.map(buttonState);
  button.focus();
  const click=button.onclick();
  // При загрузке aria-disabled не сбрасывает фокус, в отличие от disabled.
  assert.equal(button.disabled,false);
  assert.equal(button.attrs['aria-disabled'],'true');
  assert.deepEqual(others.map(buttonState),before);
  await click;
  assert.deepEqual(h.calls,[attachmentCall(file)]);
  assert.deepEqual(h.links(),[]);
  assert.equal(h.created.length,0);
  assert.equal(h.revoked.length,0);
  assert.match(h.$('status').textContent,/Не удалось получить вложение/);
  assert.equal(button.disabled,false);
  assert.equal(button.dataset.unavailable,undefined);
  assert.equal(button.attrs['aria-disabled'],undefined);
  assert.equal(h.focused(),button);
  h.buttons().forEach((current,i)=>assert.equal(current,buttons[i]));
  assert.equal(h.buttons().length,6);
  assert.deepEqual(others.map(buttonState),before);
 });
}

test('непригодные записи среди шести обычных вложений не получают кнопок',async()=>{
 const invalid=[{id:'item',kind:'item'},{id:'inline',inline:true},{id:'flagged',tooBig:true},
  {id:'duplicate'},{id:'duplicate'},{id:'oversize',size:50*1024*1024+1}]
  .map((fields,i)=>({...files[0],name:`непригодный-${i+1}.txt`,...fields}));
 const h=await harness({listed:files.flatMap((file,i)=>[invalid[i],file])});
 assert.equal(h.buttons().length,6);
 assert.deepEqual(buttonLabels(h.buttons()),expectedLabels);
 assert.deepEqual(h.calls,[]);
});

test('смена ссылки отзывает только предыдущий Blob URL, а pagehide — оставшийся',async()=>{
 const h=await harness(),buttons=h.buttons();
 const first=buttons[0],second=buttons[5];
 await first.onclick();
 assert.equal(h.created.length,1);
 assert.equal(h.revoked.length,0);
 assert.equal(h.links().length,1);
 const [oldLink]=h.links();
 assert.equal(oldLink.href,h.created[0].url);
 assert.equal(oldLink.download,files[0].name);
 second.focus();
 await second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(files[0]),attachmentCall(files[5])]);
 assert.equal(h.created.length,2);
 assert.notEqual(h.created[0].url,h.created[1].url);
 assert.equal(h.revoked.length,1);
 assert.deepEqual(h.revoked,[h.created[0].url]);
 assert.equal(oldLink.parent,null);
 assert.equal(h.links().length,1);
 const [newLink]=h.links();
 assert.equal(newLink.href,h.created[1].url);
 assert.equal(newLink.download,files[5].name);
 assert.equal(h.focused(),newLink);
 assert.equal(first.disabled,false);
 h.leave();
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.buttons(),[]);
 assert.equal(h.created.length,2);
 assert.equal(h.revoked.length,2);
 assert.deepEqual(h.revoked,h.created.map(({url})=>url));
});

test('выбор второго файла во время загрузки не прерывает первый и не ставится в очередь',async()=>{
 const d=deferred(),[firstFile,secondFile]=files;
 const h=await harness({transfer:async file=>file===firstFile?d.promise:payload(file)});
 const [first,second]=h.buttons(),before=buttonState(second);
 h.$('cancel').onclick();
 const status=h.$('status').textContent;
 assert.equal(status,'Ничего не отправлено.');
 first.focus();
 const loading=first.onclick(),firstPending=buttonState(first);
 // aria-disabled оставляет кнопку в порядке Tab, guard по-прежнему блокирует повтор.
 assert.equal(first.disabled,false);
 assert.equal(first.attrs['aria-disabled'],'true');
 assert.equal(second.disabled,false);
 const ignored=second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 await ignored;
 assert.deepEqual(buttonState(first),firstPending);
 assert.deepEqual(buttonState(second),before);
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.created,[]);
 assert.deepEqual(h.revoked,[]);
 assert.equal(h.$('status').textContent,status);

 d.resolve(payload(firstFile));
 await loading;
 await new Promise(setImmediate);
 assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 const link=readyLink(h,first,firstFile,0);
 assert.equal(await h.created[0].blob.text(),'hello');
 assert.deepEqual(buttonState(second),before);
 assert.equal(h.$('status').textContent,status);

 second.focus();
 await second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 assert.equal(h.created.length,2);
 assert.deepEqual(h.revoked,[link.href]);
 assert.equal(link.parent,null);
 assert.equal(first.disabled,false);
 assert.equal(first.dataset.unavailable,undefined);
 readyLink(h,second,secondFile,1);
 assert.equal(h.$('status').textContent,status);
 h.leave();
 assert.deepEqual(h.revoked,h.created.map(({url})=>url));
});

test('при блокировке формы выбор другого файла не меняет готовую ссылку',async()=>{
 const d=deferred(),[firstFile,secondFile]=files;
 let replies=0;
 const h=await harness({meetReply:()=>{replies++;return d.promise;}});
 const [first,second]=h.buttons();
 first.focus();
 await first.onclick();
 const link=readyLink(h,first,firstFile,0);
 const preview=h.$('verbs').children[0].onclick();
 assert.equal(replies,1);
 assert.equal(h.$('owner').disabled,true);
 assert.equal(second.disabled,true);
 const before=h.buttons().map(buttonState),status=h.$('status').textContent;
 const ignored=second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 await ignored;
 assert.deepEqual(h.buttons().map(buttonState),before);
 assert.equal(readyLink(h,first,firstFile,0),link);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 assert.equal(h.$('status').textContent,status);

 d.reject(Error('Предпросмотр недоступен'));
 await preview;
 assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 assert.equal(second.disabled,false);
 assert.equal(readyLink(h,first,firstFile,0),link);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 assert.equal(h.$('status').textContent,'Предпросмотр недоступен');
 second.focus();
 await second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 assert.equal(h.created.length,2);
 assert.deepEqual(h.revoked,[link.href]);
 readyLink(h,second,secondFile,1);
 assert.equal(h.$('status').textContent,'Предпросмотр недоступен');
 h.leave();
 assert.deepEqual(h.revoked,h.created.map(({url})=>url));
});

test('после смены встречи поздний ответ первого файла не заменяет готовое второе вложение',async()=>{
 const d=deferred(),[firstFile,secondFile]=files;
 const h=await harness({transfer:async file=>file===firstFile?d.promise:payload(file)});
 const [first]=h.buttons(),loading=first.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 h.$('event').value='item-2';
 h.$('event').onchange();
 await h.$('loadEvent').onclick();
 const [newFirst,second]=h.buttons();
 assert.notEqual(newFirst,first);
 second.focus();
 await second.onclick();
 assert.equal(h.created.length,1);
 const link=readyLink(h,second,secondFile,0),status=h.$('status').textContent;
 const before=h.buttons().map(buttonState);

 d.resolve(payload(firstFile));
 await loading;
 assert.deepEqual(h.calls,[attachmentCall(firstFile),['A','item-2',secondFile.id]]);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 assert.equal(readyLink(h,second,secondFile,0),link);
 assert.deepEqual(h.buttons().map(buttonState),before);
 assert.equal(h.$('status').textContent,status);
 h.leave();
 assert.deepEqual(h.revoked,[link.href]);
});

test('pagehide во время второй загрузки не оставляет действующих ссылок и не отзывает URL повторно',async()=>{
 const d=deferred(),[firstFile,secondFile]=files;
 const h=await harness({transfer:async file=>file===secondFile?d.promise:payload(file)});
 const [first,second]=h.buttons();
 first.focus();
 await first.onclick();
 const link=readyLink(h,first,firstFile,0),status=h.$('status').textContent;
 const loading=second.onclick();
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 // Во время загрузки доступность обозначает aria-disabled, не снимая фокус.
 assert.equal(second.disabled,false);
 assert.equal(second.attrs['aria-disabled'],'true');
 assert.deepEqual(h.links(),[]);
 assert.equal(link.parent,null);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[link.href]);

 h.leave();
 assert.deepEqual(h.buttons(),[]);
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.revoked,[link.href]);
 d.resolve(payload(secondFile));
 await loading;
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 assert.deepEqual(h.buttons(),[]);
 assert.deepEqual(h.links(),[]);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,h.created.map(({url})=>url));
 assert.equal(h.$('status').textContent,status);
});

// Повторное открытие того же ID создаёт новый вид. Пока запрос выполняется
// в прежнем виде, второй клик на другом файле по-прежнему не разрешён.
test('поздний ответ вытесненного файла в той же встрече',async()=>{
 const d=deferred(),[firstFile,secondFile]=files;
 const h=await harness({transfer:async file=>file===firstFile?d.promise:payload(file)});
 const [old,ignored]=h.buttons(),pending=old.onclick();
 await ignored.onclick();assert.deepEqual(h.calls,[attachmentCall(firstFile)]);
 h.$('event').value=calendar.id;await h.$('loadEvent').onclick();
 const [fresh,second]=h.buttons();assert.notEqual(fresh,old);
 second.focus();await second.onclick();
 const link=readyLink(h,second,secondFile,0),status=h.$('status').textContent;
 d.resolve(payload(firstFile));await pending;
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 assert.equal(h.created.length,1);assert.deepEqual(h.revoked,[]);
 assert.equal(readyLink(h,second,secondFile,0),link);assert.equal(h.$('status').textContent,status);
 h.leave();assert.deepEqual(h.revoked,[link.href]);
});

// Первая ссылка уже отозвана. В этот момент создан URL второго ответа,
// но он ещё не передан в DOM. Проверяем выход непосредственно на этой границе.
test('pagehide отзывает ещё действующий URL во время второй загрузки',async()=>{
 const [firstFile,secondFile]=files;
 let left=false;
 const h=await harness({onURL:index=>{if(index===1){left=true;h.leave();}}});
 const [first,second]=h.buttons();first.focus();await first.onclick();
 const link=readyLink(h,first,firstFile,0);await second.onclick();
 assert.equal(left,true);assert.equal(h.created.length,2);
 assert.deepEqual(h.calls,[attachmentCall(firstFile),attachmentCall(secondFile)]);
 assert.deepEqual(h.revoked,[link.href,h.created[1].url]);
 assert.deepEqual(h.links(),[]);assert.deepEqual(h.buttons(),[]);
 h.leave();assert.deepEqual(h.revoked,h.created.map(c=>c.url));
});
