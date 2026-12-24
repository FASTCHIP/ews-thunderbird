'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const source={kind:'request',internetId:'<fixture@example.test>'};
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain'};
const payload={name:file.name,size:file.size,base64:'aGVsbG8='};
const info={subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:1,listed:[file]}};

async function harness(){
 const els=new Map(),events=new Map(),calls=[],created=[],revoked=[],insertedLinks=[],announcements=[],focusCalls=[];
 let active=null,duringCreate,resolve;
 const transfer=new Promise(done=>{resolve=done;});
 const node=(tag,id)=>({tag,children:[],parent:null,value:'',hidden:false,dataset:{},attrs:{},text:'',
  get disabled(){return !!this.off;},set disabled(value){this.off=value;if(value&&active===this)active=null;},
  get isConnected(){return this===root||!!this.parent?.isConnected;},
  get textContent(){return this.text;},set textContent(text){this.text=text;if(id==='replyAttachmentsStatus'&&text)announcements.push(text);},
  contains(n){return this===n||this.children.some(child=>child.contains(n));},
  closest(selector){return selector.split(',').some(s=>s===this.tag||s==='#'+this.id)?this:this.parent?.closest(selector);},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  insert(item,index){item.parent=this;this.children.splice(index,0,item);if(item.tag==='a')insertedLinks.push(item);},
  append(...nodes){for(const item of nodes)this.insert(item,this.children.length);},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){const parent=this.parent;parent.insert(item,parent.children.indexOf(this)+1);},
  remove(){if(!this.parent)return;if(this.contains(active))active=null;this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;},
  focus(){focusCalls.push(this);if(this.isConnected&&!this.disabled)active=this;}
 });
 const root=node('body'),$=id=>{
  if(!els.has(id))els.set(id,node(id==='replyComment'?'textarea':'div',id));
  return els.get(id);
 };
 root.append($('controls'),$('status'));
 $('controls').append($('replyPanel'));
 $('replyPanel').append($('verbs'),$('replyAttachments'),$('replyComment'));
 const status=$('replyAttachmentsStatus');
 $('replyAttachments').append(status);
 const descendants=n=>n.children.flatMap(child=>[child,...descendants(child)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:info.owner}]}),
  meetMail:async()=>({key:'A',source:{...source},info}),
  meetAttachmentMail:(...args)=>{calls.push(args);return transfer;}};
 const ctx=vm.createContext({document:{get activeElement(){return active;},getElementById:$,createElement:node,
  querySelectorAll:s=>s==='button'?descendants(root).filter(n=>n.tag==='button'):[]},
  location:{hash:'#mail-fixture'},window:{addEventListener:(name,fn)=>events.set(name,fn)},
  browser:{ewsReader:api,runtime:{sendMessage:async()=>({account:'fixture',header:'message'})}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL(){const url='blob:fixture-'+created.length;created.push(url);duringCreate?.();return url;},
   revokeObjectURL:url=>revoked.push(url)}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 const attachments=()=>$('replyAttachments');
 const button=descendants(attachments()).find(n=>n.tag==='button');
 assert.ok(button,'Кнопка загрузки вложения письма');
 return {button,comment:$('replyComment'),status,created,revoked,insertedLinks,announcements,focusCalls,
  active:()=>active,links:()=>descendants(attachments()).filter(n=>n.tag==='a'),
  duringCreate:fn=>{duringCreate=fn;},leave:()=>events.get('pagehide')(),
  start(){button.focus();const loading=button.onclick();assert.deepEqual(calls,[['A',source.internetId,file.id]]);return loading;},
  respond:()=>resolve(payload)};
}

test('письмо: pagehide во время создания Blob URL отзывает его без публикации и переноса фокуса',async()=>{
 const h=await harness(),loading=h.start();
 h.duringCreate(()=>{h.leave();h.comment.focus();});
 assert.equal(h.button.isConnected,true);
 assert.deepEqual(h.created,[]);
 h.respond();
 await loading;
 assert.equal(h.button.isConnected,false);
 assert.equal(h.created.length,1,'createObjectURL вызван ровно один раз');
 assert.equal(h.revoked.length,1,'revokeObjectURL вызван ровно один раз');
 assert.equal(h.revoked[0],h.created[0]);
 assert.deepEqual(h.links(),[]);
 assert.deepEqual(h.insertedLinks,[]);
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.announcements,[]);
 assert.equal(h.active(),h.comment);
 assert.deepEqual(h.focusCalls,[h.button,h.comment]);
});

test('письмо: на неизменном виде Blob URL остаётся опубликованным и доступным по ссылке',async()=>{
 const h=await harness(),loading=h.start();
 h.respond();
 await loading;
 assert.equal(h.created.length,1);
 assert.deepEqual(h.revoked,[]);
 const links=h.links();
 assert.equal(links.length,1);
 const [link]=links;
 assert.equal(link.isConnected,true);
 assert.equal(link.href,h.created[0]);
 let prevented=false;
 link.onclick({preventDefault(){prevented=true;}});
 assert.equal(prevented,false);
 assert.deepEqual(h.links(),[link]);
 assert.deepEqual(h.revoked,[]);
});
