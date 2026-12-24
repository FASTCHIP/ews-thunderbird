'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const source={kind:'request',internetId:'<invite@example.test>'};
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain',inline:false,tooBig:false};
const payload={name:file.name,size:5,type:'text/html',base64:'aGVsbG8='};
const info=listed=>({subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:listed.length,listed,omitted:0,invalid:0,unparsed:false,bytes:5}});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

async function harness({listed=[file],transfer=async()=>payload,available=true}={}){
 const els=new Map(),events=new Map(),calls=[],otherCalls=[],created=[],revoked=[];
 let focused=null;
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',hidden:false,dataset:{},attrs:{},
  get disabled(){return !!this.isDisabled;},
  set disabled(value){this.isDisabled=value;if(value&&focused===this)focused=null;},
  get isConnected(){return this===$('replyPanel')||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  closest(selector){return selector.split(',').some(s=>s===this.tag||s==='#'+this.id)?this:this.parent?.closest(selector);},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){assert.ok(this.parent);item.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,item);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){if(this.parent&&!this.disabled)focused=this;},
  set innerHTML(_){assert.fail('Вставка HTML недопустима');}
 });
 const $=id=>{if(!els.has(id))els.set(id,node(id.startsWith('tab')?'button':'div'));return els.get(id);};
 $('replyPanel').append($('verbs'),$('replyAttachments'));
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),
  meetMail:async()=>({key:'A',source:{...source},info:info(listed)}),
  meetAttachment(...args){otherCalls.push(args);},meetReply(...args){otherCalls.push(args);}};
 if(available)api.meetAttachmentMail=(...args)=>{calls.push(args);return transfer(...args);};
 const ctx=vm.createContext({document:{get activeElement(){return focused;},getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?
  [...els.values()].flatMap(n=>[n,...descendants(n)]).filter(n=>n.tag==='button'):[]},
  location:{hash:'#mail-fixture'},window:{addEventListener:(name,fn)=>events.set(name,fn)},
  browser:{ewsReader:api,runtime:{sendMessage:async()=>({account:'test',header:'message'})}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL(blob){const url='blob:fixture-'+created.length;created.push({url,blob});return url;},revokeObjectURL:url=>revoked.push(url)}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('busy',ctx),false);
 const byTag=tag=>descendants($('replyAttachments')).filter(n=>n.tag===tag);
 return {$,ctx,calls,otherCalls,created,revoked,focused:()=>focused,leave:()=>events.get('pagehide')(),
  show:(data=info(listed),s={...source})=>ctx.showInfo(data,s),buttons:()=>byTag('button'),links:()=>byTag('a')};
}

test('письмо: один вызов по явному нажатию, безопасный Blob и фокус на выбранной пользователем кнопке',async()=>{
 const d=deferred(),h=await harness({listed:[file,{...file,id:'file-2'}],transfer:()=>d.promise});
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.links(),[]);
 const [button,other]=h.buttons();
 assert.ok(button.id&&other.id);
 assert.notEqual(button.id,other.id);
 assert.equal(button.type,'button');
 assert.equal(button.textContent,'Загрузить вложение письма: отчёт.txt');
 assert.equal(button.attrs['aria-label'],button.textContent);
 button.focus();
 const first=button.onclick();
 assert.equal(button.attrs['aria-disabled'],'true');
 assert.equal(h.focused(),button);
 await button.onclick();
 await other.onclick();
 assert.deepEqual(h.calls,[['A',source.internetId,file.id]]);
 assert.deepEqual(h.otherCalls,[]);
 assert.deepEqual(h.created,[]);
 other.focus();
 assert.equal(h.focused(),other);
 d.resolve(payload);
 await first;
 assert.equal(button.attrs['aria-disabled'],undefined);
 const [link]=h.links(),[{url,blob}]=h.created;
 assert.equal(link.href,url);
 assert.equal(link.download,file.name);
 assert.equal(blob.type,'application/octet-stream');
 assert.equal(await blob.text(),'hello');
 // Переход на другую кнопку вложения не отменяется по завершении загрузки.
 assert.equal(h.focused(),other);
 assert.equal(h.calls.length,1);
});

test('inline, tooBig, превышение 50 МиБ и не-файлы отключены; Message-ID берётся только из source',async()=>{
 const listed=[{inline:true},{tooBig:true},{size:50*1024*1024+1},{kind:'item'},{size:50*1024*1024}]
  .map((extra,i)=>({...file,id:'id-'+i,...extra}));
 const h=await harness({listed});
 const buttons=h.buttons();
 assert.equal(buttons.length,5);
 assert.equal(new Set(buttons.map(b=>b.id)).size,5);
 assert.deepEqual(buttons.map(b=>b.disabled),[true,true,true,true,false]);
 for(const button of buttons.slice(0,4))await button.onclick?.();
 h.show({...info(listed),internetId:source.internetId},{kind:'request'});
 assert.deepEqual(h.buttons(),[]);
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.otherCalls,[]);
});

test('сборка без метода показывает сообщение и не выполняет запасной вызов',async()=>{
 const h=await harness({available:false}),[button]=h.buttons();
 await button.onclick();
 assert.equal(h.$('status').textContent,'Вложение письма недоступно в этой сборке');
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.otherCalls,[]);
 assert.deepEqual(h.created,[]);
 assert.equal(button.disabled,false);
 assert.equal(button.attrs['aria-disabled'],undefined);
 // Вызов без предварительного фокуса не должен фокусировать кнопку.
 assert.equal(h.focused(),null);
});

test('отказ и недостоверный ответ не создают URL и не забирают фокус у действия RSVP',async t=>{
 for(const [name,result] of Object.entries({отказ:null,имя:{name:'другой.txt'},размер:{size:4},
  'длина base64':{base64:'aGVs'},'длина данных':{base64:'aGVsbG8A'},'не base64':{base64:'!!!!!!!!'}}))await t.test(name,async()=>{
  const d=deferred(),h=await harness({transfer:()=>d.promise}),[button]=h.buttons();
  const first=button.onclick();
  h.$('verbs').children[0].focus();
  assert.notEqual(h.focused(),button);
  if(result)d.resolve({...payload,...result});else d.reject(Error('fixture'));
  await first;
  assert.match(h.$('status').textContent,/Не удалось получить вложение письма/);
  assert.deepEqual(h.created,[]);
  assert.deepEqual(h.links(),[]);
  // После ухода на действие RSVP автоматического возврата нет.
  assert.equal(h.focused(),h.$('verbs').children[0]);
  assert.equal(button.disabled,false);
 });
});

test('URL отзывается при новой загрузке, сбросе, смене вкладки и pagehide',async()=>{
 const d=deferred();let count=0;
 const h=await harness({transfer:()=>++count===2?d.promise:Promise.resolve(payload)});
 const [button]=h.buttons();
 await button.onclick();
 const [oldLink]=h.links();
 const second=button.onclick();
 assert.deepEqual(h.revoked,[oldLink.href]);
 assert.deepEqual(h.links(),[]);
 let prevented=false;
 oldLink.onclick({preventDefault(){prevented=true;}});
 assert.equal(prevented,true);
 d.resolve(payload);
 await second;
 const resets=[()=>h.$('event').onchange(),()=>h.$('tabPersonal').onclick(),()=>h.leave()];
 for(const [i,reset] of resets.entries()){
  const [link]=h.links();
  await reset();
  assert.deepEqual(h.links(),[]);
  assert.deepEqual(h.buttons(),[]);
  assert.equal(h.revoked.at(-1),link.href);
  if(i<resets.length-1){await h.$('tabReply').onclick();h.show();await h.buttons()[0].onclick();}
 }
 assert.deepEqual(h.revoked,h.created.map(x=>x.url));
 assert.equal(h.calls.length,4);
});

test('поздний ответ не заменяет ссылку или фокус после повторного открытия письма',async()=>{
 const d=deferred();let count=0;
 const h=await harness({transfer:()=>++count===1?d.promise:Promise.resolve(payload)});
 const [oldButton]=h.buttons(),first=oldButton.onclick();
 await h.$('tabPersonal').onclick();
 await h.$('tabReply').onclick();
 h.show();
 const [button]=h.buttons();
 assert.notEqual(button.id,oldButton.id);
 button.focus();
 await button.onclick();
 const [link]=h.links();
 d.resolve(payload);
 await first;
 assert.deepEqual(h.links(),[link]);
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 assert.equal(h.focused(),button);
 assert.equal(h.calls.length,2);
});

test('поздний ответ после pagehide или предпросмотра не создаёт Blob URL',async t=>{
 for(const [name,invalidate] of Object.entries({pagehide:h=>h.leave(),предпросмотр:h=>{
  h.ctx.review({...info([file]),kind:'reply',action:'accept'});
  h.$('cancel').onclick();
 }}))await t.test(name,async()=>{
  const d=deferred(),h=await harness({transfer:()=>d.promise});
  const first=h.buttons()[0].onclick();
  invalidate(h);
  d.resolve(payload);
  await first;
  assert.deepEqual(h.created,[]);
  assert.deepEqual(h.links(),[]);
  assert.equal(h.calls.length,1);
 });
});
