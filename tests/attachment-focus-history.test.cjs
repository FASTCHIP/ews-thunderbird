'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain'};
const info={subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:1,listed:[file]}};

async function harness(source){
 const els=new Map(),events=new Map(),attempts=[],requests=[];
 let active=null;
 // Фокус пользователя и программный вызов focus() учитываются отдельно.
 const moveFocus=target=>{
  const previous=active;
  if(previous===target)return;
  if(previous)events.get('focusout')?.({target:previous,relatedTarget:target});
  active=target;
 };
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},
  get isConnected(){return this===$('controls')||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  closest(selector){return selector.split(',').includes(this.tag)?this:this.parent?.closest(selector);},
  setAttribute(){},removeAttribute(){},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){attempts.push(this);if(this.isConnected&&!this.disabled)moveFocus(this);}
 });
 const $=id=>{if(!els.has(id))els.set(id,node('div'));return els.get(id);};
 const comment=node('textarea');
 $('controls').append($('replyPanel'));
 $('replyPanel').append($('details'),$('verbs'),$('replyAttachments'),$('replyCommentRow'));
 $('replyCommentRow').append(comment);
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const fetch=()=>new Promise((_,reject)=>requests.push(reject));
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),meetList:async()=>[],
  meetAttachment:fetch,meetAttachmentMail:fetch};
 const win={addEventListener:(name,fn)=>events.set(name,fn)};
 const ctx=vm.createContext({document:{get activeElement(){return active;},getElementById:$,createElement:node,
  querySelectorAll:s=>s==='button'?descendants($('controls')).filter(n=>n.tag==='button'):[]},
  location:{hash:''},window:win,browser:{ewsReader:api},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 await $('tabReply').onclick();
 ctx.showInfo(info,{...source});
 const [box]=$('replyAttachments').children,[button]=box.children;
 const inside=node('div');box.append(inside);
 return {box,button,inside,comment,attempts,moveFocus,active:()=>active,unlock:()=>ctx.lock(false),
  blur:()=>events.get('blur')?.({target:win}),
  async deferFocus(){
   moveFocus(box);
   const count=requests.length,done=button.onclick();
   assert.equal(requests.length,count+1);
   ctx.lock(true);
   requests.at(-1)(Error('Вложение недоступно'));
   await done;
   assert.equal(button.disabled,true);
   assert.equal(vm.runInContext('pendingAttachmentFocus?.button',ctx),button);
  }};
}

for(const [kind,source] of [
 ['Календарь',{kind:'calendar',id:'item-1'}],
 ['Письмо',{kind:'request',internetId:'<request@example.test>'}]
]){
 test(`${kind}: уход и возврат в блок до разблокировки отменяют перенос`,async()=>{
  const h=await harness(source);
  await h.deferFocus();
  h.moveFocus(null);
  h.moveFocus(h.box);
  h.unlock();
  assert.equal(h.active(),h.box);
  assert.deepEqual(h.attempts,[]);
 });

 test(`${kind}: разблокировка не забирает фокус из комментария`,async()=>{
  const h=await harness(source);
  await h.deferFocus();
  h.moveFocus(h.comment);
  h.unlock();
  assert.equal(h.active(),h.comment);
  assert.deepEqual(h.attempts,[]);
 });

 test(`${kind}: перемещение внутри блока разрешает ровно один перенос`,async()=>{
  const h=await harness(source);
  await h.deferFocus();
  h.moveFocus(h.inside);
  h.unlock();
  h.unlock();
  assert.equal(h.active(),h.button);
  assert.deepEqual(h.attempts,[h.button]);
 });

 test(`${kind}: потеря фокуса окном без pagehide отменяет перенос`,async()=>{
  const h=await harness(source);
  await h.deferFocus();
  h.blur();
  assert.equal(h.active(),h.box);
  h.unlock();
  assert.equal(h.active(),h.box);
  assert.deepEqual(h.attempts,[]);
 });

 test(`${kind}: новая загрузка может вернуть фокус после отмены прежней цели`,async()=>{
  const h=await harness(source);
  await h.deferFocus();
  h.moveFocus(h.comment);
  h.moveFocus(h.box);
  h.unlock();
  assert.deepEqual(h.attempts,[]);
  await h.deferFocus();
  h.unlock();
  h.unlock();
  assert.equal(h.active(),h.button);
  assert.deepEqual(h.attempts,[h.button]);
 });
}
