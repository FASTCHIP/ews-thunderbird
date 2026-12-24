'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain'};
const payload={name:file.name,size:file.size,base64:'aGVsbG8='};
const info={subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:1,listed:[file]}};
const sources={calendar:{kind:'calendar',id:'item-1'},request:{kind:'request',internetId:'<fixture@example.test>'}};
const success='Вложение готово к сохранению: '+file.name;

async function harness(kind='calendar'){
 const els=new Map(),events=new Map(),focusCalls=[],announcements=[],created=[],revoked=[],requests=[];
 let active=null,duringCreate;
 const node=(tag,id)=>({tag,children:[],parent:null,value:'',hidden:false,dataset:{},attrs:{},text:'',
  get disabled(){return !!this.off;},set disabled(value){this.off=value;if(value&&active===this)active=null;},
  get isConnected(){return this===root||!!this.parent?.isConnected;},
  get textContent(){return this.text;},set textContent(text){this.text=text;if(id==='replyAttachmentsStatus'&&text)announcements.push(text);},
  contains(n){return this===n||this.children.some(child=>child.contains(n));},
  closest(selector){return selector.split(',').some(s=>s===this.tag||s==='#'+this.id)?this:this.parent?.closest(selector);},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){assert.ok(this.isConnected);item.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,item);},
  remove(){if(!this.parent)return;if(this.contains(active))active=null;this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;},
  focus(){focusCalls.push(this);if(this.isConnected&&!this.disabled)active=this;}
 });
 const root=node('body'),$=id=>{
  if(!els.has(id)){const item=node(id.startsWith('tab')||id==='cancel'?'button':id==='replyComment'?'textarea':'div',id);els.set(id,item);}
  return els.get(id);
 };
 root.append($('controls'),$('status'),$('tabPersonal'),$('tabReply'),$('cancel'));
 $('controls').append($('replyPanel'));
 $('replyPanel').append($('picker'),$('verbs'),$('replyAttachments'),$('replyComment'));
 $('replyAttachments').append($('replyAttachmentsStatus'));
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const download=(method,args)=>new Promise((resolve,reject)=>requests.push({method,args,resolve,reject}));
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),
  meetList:async()=>[{id:sources.calendar.id,start:info.start,title:info.subject,organizer:info.organizer}],
  meetAttachment:(...args)=>download('meetAttachment',args),meetAttachmentMail:(...args)=>download('meetAttachmentMail',args)};
 const ctx=vm.createContext({document:{get activeElement(){return active;},getElementById:$,createElement:node,
  querySelectorAll:s=>s==='button'?descendants(root).filter(n=>n.tag==='button'):[]},
  location:{hash:''},window:{addEventListener:(name,fn)=>events.set(name,fn)},browser:{ewsReader:api},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL(){const url='blob:fixture-'+created.length;created.push(url);duringCreate?.();return url;},revokeObjectURL:url=>revoked.push(url)}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 await $('tabReply').onclick();
 const show=()=>ctx.showInfo(info,{...sources[kind]});
 show();
 return {$,show,requests,announcements,focusCalls,created,revoked,active:()=>active,
  linkNodes:()=>descendants($('replyAttachments')).filter(n=>n.tag==='a'),
  button:()=>descendants($('replyAttachments')).find(n=>n.tag==='button'),
  cancelPreview(){ctx.review({...info,kind:'reply',action:'accept'});$('cancel').onclick();},
  duringCreate:fn=>{duringCreate=fn;},leave:()=>events.get('pagehide')()};
}

for(const kind of Object.keys(sources)){
 for(const target of ['кнопка RSVP','комментарий'])test(`${kind}: загрузка не забирает фокус — ${target}`,async()=>{
  const h=await harness(kind),button=h.button();
  const next=target==='комментарий'?h.$('replyComment'):h.$('verbs').children[0];
  button.focus();
  const loading=button.onclick();
  assert.equal(h.active(),button);
  assert.deepEqual(h.focusCalls,[button]);
  next.focus();
  h.requests[0].resolve(payload);
  await loading;
  assert.equal(h.linkNodes().length,1);
  assert.equal(h.active(),next);
  assert.deepEqual(h.focusCalls,[button,next]);
 });

 test(`${kind}: успех создаёт одну ссылку и одно объявление`,async()=>{
  const h=await harness(kind),button=h.button();
  button.focus();
  const loading=button.onclick();
  assert.deepEqual(h.focusCalls,[button]);
  assert.deepEqual(h.announcements,[]);
  h.requests[0].resolve(payload);
  await loading;
  assert.equal(h.linkNodes().length,1);
  const [link]=h.linkNodes();
  assert.equal(link.href,h.created[0]);
  assert.deepEqual(h.announcements,[success]);
  assert.equal(h.$('replyAttachmentsStatus').textContent,success);
  assert.equal(h.$('status').textContent,'');
  assert.equal(h.active(),kind==='calendar'?link:button);
 });

 test(`${kind}: AttachmentUnavailable объявляется один раз, фокус остаётся на кнопке`,async()=>{
  const h=await harness(kind),button=h.button();
  button.focus();
  const loading=button.onclick();
  assert.deepEqual(h.focusCalls,[button]);
  h.requests[0].reject(kind==='calendar'?Object.assign(Error('fixture'),{code:'AttachmentUnavailable'}):
   Error('Не удалось выполнить операцию EWS: AttachmentUnavailable'));
  await loading;
  assert.deepEqual(h.announcements,['Вложение недоступно.']);
  assert.equal(h.$('status').textContent,'');
  assert.deepEqual(h.linkNodes(),[]);
  assert.deepEqual(h.created,[]);
  assert.equal(h.active(),button);
  assert.deepEqual(h.focusCalls,[button,button]);
 });
}

for(const invalidate of ['отмена предпросмотра','pagehide'])for(const duringBlob of [false,true]){
 test(`календарь: ${invalidate} ${duringBlob?'при создании Blob URL':'до ответа'}`,async()=>{
  const h=await harness(),button=h.button(),comment=h.$('replyComment');
  button.focus();
  const loading=button.onclick();
  const leave=()=>{
   if(invalidate==='pagehide')h.leave();else h.cancelPreview();
   comment.focus();
  };
  if(duringBlob)h.duringCreate(leave);else leave();
  h.requests[0].resolve(payload);
  await loading;
  assert.deepEqual(h.linkNodes(),[]);
  assert.equal(h.active(),comment);
  assert.deepEqual(h.focusCalls,[button,comment]);
  assert.deepEqual(h.created,duringBlob?['blob:fixture-0']:[]);
  assert.deepEqual(h.revoked,h.created);
  assert.equal(h.$('replyAttachmentsStatus').textContent,'');
  assert.deepEqual(h.announcements,[]);
 });
}

test('календарь: повтор после смены вкладки оставляет только новую ссылку',async()=>{
 const h=await harness(),old=h.button().onclick();
 await h.$('tabPersonal').onclick();
 await h.$('tabReply').onclick();
 h.show();
 const button=h.button();
 button.focus();
 const retry=button.onclick();
 assert.deepEqual(h.requests.map(r=>[r.method,...r.args]),[
  ['meetAttachment','A','item-1','file-1'],['meetAttachment','A','item-1','file-1']]);
 h.requests[1].resolve(payload);
 await retry;
 const [link]=h.linkNodes();
 assert.ok(link);
 h.requests[0].resolve(payload);
 await old;
 await button.onclick();
 assert.equal(h.requests.length,2);
 assert.deepEqual(h.linkNodes(),[link]);
 assert.equal(h.active(),link);
 assert.deepEqual(h.focusCalls,[button,link]);
 assert.deepEqual(h.created,[link.href]);
 assert.deepEqual(h.announcements,[success]);
});
