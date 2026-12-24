'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('xpi/meetings.js','utf8');
const calendar={kind:'calendar',id:'item-1'};
const file={kind:'file',id:'file-1',name:'отчёт.txt',size:5,type:'text/plain'};
const info={subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:2,listed:[file,{...file,id:'file-2',name:'протокол.txt'}]}};

async function harness(){
 const els=new Map(),events=new Map(),attempts=[],focused=[],requests=[];
 let observeControls,active=null;
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},
  get isConnected(){return this===$('controls')||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  closest(selector){return selector.split(',').some(s=>s===this.tag||s==='#'+this.id)?this:this.parent?.closest(selector);},
  setAttribute(){},removeAttribute(){},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){attempts.push(this);if(this.parent&&!this.disabled&&!$('controls').hidden){active=this;focused.push(this);}}
 });
 const $=id=>{if(!els.has(id))els.set(id,node('div'));return els.get(id);};
 let controlsHidden=false;
 Object.defineProperty($('controls'),'hidden',{get:()=>controlsHidden,set(value){
  if(controlsHidden!==value&&observeControls)queueMicrotask(observeControls);
  controlsHidden=value;
 }});
 $('controls').append($('replyPanel'));
 $('replyPanel').append($('details'),$('verbs'),$('replyAttachments'),$('replyCommentRow'));
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),meetList:async()=>[],
  meetAttachment(){return new Promise((_,reject)=>requests.push(reject));}};
 const ctx=vm.createContext({document:{get activeElement(){return active;},getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?
  descendants($('controls')).filter(n=>n.tag==='button'):[]},
  location:{hash:''},window:{addEventListener:(name,fn)=>events.set(name,fn)},
  MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observeControls=this.fn;}},
  browser:{ewsReader:api},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL(){assert.fail('Неожиданный Blob URL');},revokeObjectURL(){assert.fail('Неожиданный отзыв URL');}}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 await $('tabReply').onclick();
 assert.equal(vm.runInContext('busy',ctx),false);
 const show=()=>ctx.showInfo(info,{...calendar});
 show();
 return {$,ctx,show,attempts,focused,requests,leave:()=>events.get('pagehide')(),
  buttons:()=>descendants($('replyAttachments')).filter(n=>n.tag==='button'),
  async failWhileBusy(button){
   // Отложенный возврат допустим только пока фокус остаётся в блоке вложений.
   active=button.parent;
   const fetch=button.onclick();
   ctx.lock(true);
   requests.at(-1)(Error('Вложение недоступно'));
   await fetch;
   assert.match($('status').textContent,/Не удалось/);
   assert.equal(button.disabled,true);
   assert.deepEqual(focused,[]);
  }};
}

test('после снятия блокировки фокус один раз возвращается на кнопку того же файла',async()=>{
 const h=await harness(),[,button]=h.buttons();
 await h.failWhileBusy(button);
 assert.deepEqual(h.attempts,[]);
 h.ctx.lock(false);
 assert.equal(button.disabled,false);
 h.ctx.lock(false);
 assert.deepEqual(h.focused,[button]);
 assert.deepEqual(h.attempts,[button]);
});

test('снятие блокировки не забирает фокус из комментария',async()=>{
 const h=await harness(),[button]=h.buttons();
 await h.failWhileBusy(button);
 const comment=h.$('replyCommentRow');
 comment.focus();
 h.ctx.lock(false);
 assert.deepEqual(h.attempts,[comment]);
 assert.equal(h.ctx.document.activeElement,comment);
});

test('скрытые элементы управления не получают отложенный фокус',async()=>{
 const h=await harness(),[button]=h.buttons();
 await h.failWhileBusy(button);
 h.$('controls').hidden=true;
 h.ctx.lock(false);
 h.$('controls').hidden=false;
 h.ctx.lock(false);
 assert.deepEqual(h.attempts,[]);
});

test('повторно открытая встреча не получает фокус с прежнего вида',async()=>{
 const h=await harness(),[button]=h.buttons();
 await h.failWhileBusy(button);
 h.show();
 assert.notEqual(h.buttons()[0],button);
 h.ctx.lock(false);
 assert.deepEqual(h.attempts,[]);
});

for(const [name,reset] of Object.entries({
 'сброс вложений':h=>h.ctx.resetAttachments(),
 'уход со страницы':h=>h.leave(),
 'очистка сохранения':h=>h.ctx.clearCurrentAttachmentSave(),
 'переход в предпросмотр':h=>{
  h.ctx.review({...info,kind:'reply',action:'accept'});
  h.ctx.resetReview();
 }
}))test(`${name} удаляет цель отложенного фокуса`,async()=>{
 const h=await harness(),[button]=h.buttons();
 await h.failWhileBusy(button);
 assert.equal(vm.runInContext('pendingAttachmentFocus?.button',h.ctx),button);
 reset(h);
 assert.equal(vm.runInContext('pendingAttachmentFocus',h.ctx),null);
 h.ctx.lock(false);
 assert.deepEqual(h.attempts,[]);
});

test('вторая ошибка не повторяет предыдущий перенос фокуса',async()=>{
 const h=await harness(),[first,second]=h.buttons();
 await h.failWhileBusy(first);
 await second.onclick();
 assert.equal(h.requests.length,1);
 h.ctx.lock(false);
 assert.deepEqual(h.focused,[first]);
 h.focused.length=0;
 await h.failWhileBusy(second);
 assert.equal(h.requests.length,2);
 h.ctx.lock(false);
 h.ctx.lock(false);
 assert.deepEqual(h.focused,[second]);
 assert.deepEqual(h.attempts,[first,second]);
});
