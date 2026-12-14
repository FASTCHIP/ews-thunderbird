'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain',inline:false,tooBig:false};
const payload={name:file.name,type:'text/html',size:5,base64:'aGVsbG8='};
const calendar={kind:'calendar',id:'item-1'};
const info=(listed=[file],count=listed.length)=>({subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],attachments:{count,listed}});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

async function harness({where='',transfer=async()=>payload}={}){
 const els=new Map(),calls=[],created=[],revoked=[],events=new Map(),downloads=[];
 let focused=null,observeControls;
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},attrs:{},
  get isConnected(){return this===$('replyPanel')||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){assert.ok(this.parent);item.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,item);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){if(this.parent&&!this.disabled)focused=this;},
  click(){downloads.push(this);},
  set innerHTML(_){assert.fail('Вставка HTML недопустима');}
 });
 const $=id=>{if(!els.has(id))els.set(id,node(id.startsWith('tab')||id==='loadEvent'?'button':'div'));return els.get(id);};
 let controlsHidden=false;
 Object.defineProperty($('controls'),'hidden',{get:()=>controlsHidden,set(value){
  if(controlsHidden!==value&&observeControls)queueMicrotask(observeControls);
  controlsHidden=value;
 }});
 $('replyPanel').append($('details'),$('verbs'),$('replyAttachments'),$('replyCommentRow'));
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),meetList:async()=>[],
  meetContext:async()=>({kind:'reply',key:'A',id:calendar.id}),meetInspect:async()=>info(),
  meetMail:async()=>({key:'A',source:{kind:'request',internetId:'message'},info:info()}),
  meetAttachment(...args){calls.push(args);return transfer(...args);}};
 const ctx=vm.createContext({document:{get activeElement(){return focused;},getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?
  [...els.values()].flatMap(n=>[n,...descendants(n)]).filter(n=>n.tag==='button'):[]},
  location:{hash:where},window:{addEventListener:(name,fn)=>events.set(name,fn)},
  MutationObserver:class{constructor(fn){this.fn=fn;}observe(target,options){
   assert.equal(target,$('controls'));assert.equal(options.attributes,true);
   assert.deepEqual(Array.from(options.attributeFilter),['hidden']);observeControls=this.fn;
  }},
  browser:{ewsReader:api,runtime:{sendMessage:async()=>({account:'test',header:'message'})}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL(blob){const url='blob:fixture-'+created.length;created.push({url,blob});return url;},revokeObjectURL:url=>revoked.push(url)}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('busy',ctx),false);
 return {$,ctx,calls,created,revoked,downloads,focused:()=>focused,leave:()=>events.get('pagehide')(),
  show:(data=info(),source={...calendar})=>ctx.showInfo(data,source),
  buttons:()=>descendants($('replyPanel')).filter(n=>n.tag==='button'&&!n.dataset.action),
  links:()=>descendants($('replyPanel')).filter(n=>n.tag==='a')};
}

test('загрузка только по нажатию; кнопки вложений находятся рядом с действиями RSVP, но не внутри',async()=>{
 const h=await harness();
 h.$('event').value=calendar.id;
 h.$('event').onchange();
 assert.deepEqual(h.calls,[]);
 await h.$('loadEvent').onclick();
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.$('verbs').children.map(b=>b.dataset.action),['accept']);
 const [button]=h.buttons();
 assert.equal(button.parent.parent,h.$('replyAttachments'));
 assert.equal(button.type,'button');
 button.focus();
 await button.onclick();
 assert.deepEqual(h.calls,[['A','item-1','file-1']]);
 const [link]=h.links(),[{blob,url}]=h.created;
 assert.equal(h.focused(),link);
 assert.equal(link.href,url);
 assert.equal(link.download,file.name);
 assert.equal(blob.type,'application/octet-stream');
 assert.deepEqual(Buffer.from(await blob.arrayBuffer()),Buffer.from('hello'));
 assert.deepEqual(h.downloads,[]);
 link.onclick({preventDefault:()=>assert.fail('Ссылка на текущий файл должна работать')});
 assert.equal(h.calls.length,1);
});

test('в письме, без идентификатора встречи и при непригодных метаданных нет календарной загрузки',async()=>{
 const h=await harness({where:'#mail-fixture'});
 // Модель DOM теперь поддерживает aria-label: отрисована только почтовая, не календарная кнопка.
 assert.deepEqual(h.buttons().map(button=>button.textContent),['Загрузить вложение письма: '+file.name]);
 assert.deepEqual(h.calls,[]);
 h.show(info(),{kind:'calendar'});
 assert.deepEqual(h.buttons(),[]);
 const rejected=[{kind:'item'},{id:''},{size:undefined},{size:null},{size:'5'},{size:-1},{size:1.5},
  {size:50*1024*1024+1},{inline:true},{tooBig:true}].map((x,i)=>({...file,id:'bad-'+i,...x}));
 rejected.push({...file,kind:'item'});
 h.show(info(rejected));
 assert.deepEqual(h.buttons(),[]);
 // С grid61 элемент с тем же Id не блокирует однозначный файл: кнопка ровно одна и ведёт к файлу,
 // а элемент по-прежнему не получает кнопки (проверка закреплена в tests/attachment-mixed-id-ui.test.cjs).
 h.show(info([file,{...file,kind:'item'}]));
 assert.deepEqual(h.buttons().map(button=>button.textContent),['Загрузить: '+file.name]);
 assert.deepEqual(h.calls,[]);
 h.show(info([file],0));
 assert.deepEqual(h.buttons(),[]);
 assert.deepEqual(h.calls,[]);
 h.show(info([{...file,size:0},{...file,id:'max',size:50*1024*1024}],3));
 assert.equal(h.buttons().length,2);
});

test('прямая ссылка на календарную встречу работает без элемента в списке',async()=>{
 const h=await harness({where:'#ctx-fixture'});
 assert.deepEqual(h.calls,[]);
 assert.equal(h.$('event').value,'');
 await h.buttons()[0].onclick();
 assert.deepEqual(h.calls,[['A','item-1','file-1']]);
 assert.equal(h.links().length,1);
});

test('повторные нажатия до и после ответа не запрашивают файл дважды',async()=>{
 const d=deferred(),h=await harness({transfer:()=>d.promise});
 h.show();
 const [button]=h.buttons(),first=button.onclick();
 // Во время загрузки aria-disabled сохраняет фокус, а повтор блокирует guard.
 assert.equal(button.attrs['aria-disabled'],'true');
 assert.equal(button.disabled,false);
 await button.onclick();
 assert.equal(h.calls.length,1);
 d.resolve(payload);
 await first;
 await button.onclick();
 assert.equal(h.calls.length,1);
 assert.equal(h.links().length,1);
});

test('несовпадение имени, заявленного размера или содержимого не создаёт ссылку или Blob URL',async t=>{
 for(const [name,delta] of Object.entries({имя:{name:'other.txt'},размер:{size:4},
  'длина после декодирования':{base64:'aGVsbG8A'},'не base64':{base64:'!!!!!!!!'},'лишние байты':{base64:'aGVsbG8hISE='}})){
  await t.test(name,async()=>{
   const h=await harness({transfer:async()=>({...payload,...delta})});
   h.show();
   h.buttons()[0].focus();
   await h.buttons()[0].onclick();
   assert.deepEqual(h.links(),[]);
   assert.deepEqual(h.created,[]);
   assert.match(h.$('status').textContent,/Не удалось/);
   assert.equal(h.buttons()[0].disabled,false);
   assert.equal(h.focused(),h.buttons()[0]);
  });
 }
});

test('устаревшие ответы не создают URL и не меняют текущий вид',async t=>{
 const changes={
  ящик:h=>{h.$('owner').value='B';},
  выбор:h=>{h.$('event').value='item-2';},
  'скрытие элементов управления':h=>{h.$('controls').hidden=true;},
  источник:h=>{h.show(info(),{kind:'request',id:calendar.id});},
  'тот же элемент открыт снова':h=>{h.show();},
  'сброс при смене встречи':h=>{h.$('event').onchange();},
  'уход со страницы':h=>{h.leave();}
 };
 for(const [name,change] of Object.entries(changes))await t.test(name,async()=>{
  const d=deferred(),h=await harness({transfer:()=>d.promise});
  h.show();
  const [button]=h.buttons(),first=button.onclick();
  change(h);
  await button.onclick();
  d.resolve(payload);
  await first;
  assert.deepEqual(h.links(),[]);
  assert.deepEqual(h.created,[]);
  assert.equal(h.calls.length,1);
  assert.doesNotMatch(h.$('status').textContent,/Не удалось/);
  // Устаревший ответ не получает право на фокус, даже если кнопка ещё на странице.
  assert.equal(h.focused(),null);
 });
});

test('после смены встречи старый ответ не заменяет ссылку нового вложения',async()=>{
 const d=deferred(),h=await harness({transfer:(key,id)=>id===calendar.id?d.promise:Promise.resolve(payload)});
 h.show();
 const old=h.buttons()[0].onclick();
 h.$('event').value='item-2';
 h.$('event').onchange();
 h.show();
 assert.deepEqual(h.buttons(),[]);
 h.show(info(),{kind:'calendar',id:'item-2'});
 h.buttons()[0].focus();
 await h.buttons()[0].onclick();
 const [link]=h.links();
 d.resolve(payload);
 await old;
 assert.deepEqual(h.links(),[link]);
 assert.equal(h.focused(),link);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
});

test('имя сверяется до очистки; URL отзывается при сбросе, смене вкладки и уходе',async()=>{
 const name='..\\каталог/\u202eC\u0000ON.txt. ';
 const h=await harness({transfer:async()=>({...payload,name})});
 const data=info([{...file,name}]);
 for(const leave of [()=>h.$('event').onchange(),()=>h.$('tabPersonal').onclick(),()=>h.leave()]){
  h.show(data);
  await h.buttons()[0].onclick();
  const [link]=h.links();
  assert.equal(link.download,'_CON.txt');
  await leave();
  assert.deepEqual(h.links(),[]);
  assert.deepEqual(h.buttons(),[]);
  assert.equal(h.revoked.at(-1),link.href);
  let prevented=false;
  link.onclick({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
 }
 assert.deepEqual(h.revoked,h.created.map(x=>x.url));
 assert.deepEqual(h.downloads,[]);
 const mismatch=await harness({transfer:async()=>({...payload,name:'_CON.txt'})});
 mismatch.show(data);
 await mismatch.buttons()[0].onclick();
 assert.deepEqual(mismatch.created,[]);
});

test('если ссылка не вставилась, URL отзывается и та же кнопка снова доступна',async()=>{
 const h=await harness();
 h.show(info([file,{...file,id:'file-2'}]));
 const [,button]=h.buttons(),after=button.after;
 button.after=()=>{throw Error('Ссылка не вставлена');};
 button.focus();
 await button.onclick();
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[h.created[0].url]);
 assert.deepEqual(h.links(),[]);
 assert.equal(button.disabled,false);
 assert.equal(button.dataset.unavailable,undefined);
 assert.equal(h.focused(),button);
 button.after=after;
 await button.onclick();
 assert.equal(h.links().length,1);
 assert.deepEqual(h.calls.map(args=>args[2]),['file-2','file-2']);
});

test('предпросмотр и скрытие элементов управления освобождают текущую ссылку',async()=>{
 const h=await harness();
 h.show();
 const [button]=h.buttons();
 await button.onclick();
 h.ctx.review({...info(),kind:'reply',action:'accept'});
 assert.equal(h.$('review').hidden,false);
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.revoked,[h.created[0].url]);
 assert.equal(button.disabled,false);
 assert.equal(button.dataset.unavailable,undefined);
 h.$('cancel').onclick();
 await button.onclick();
 assert.equal(h.links().length,1);
 h.$('controls').hidden=true;
 await Promise.resolve();
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.revoked,h.created.map(x=>x.url));
 assert.equal(button.disabled,false);
 assert.equal(button.dataset.unavailable,undefined);
});
