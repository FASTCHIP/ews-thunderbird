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
 attachments:{count:1,listed:[file]}};
const payload={name:file.name,size:file.size,base64:'aGVsbG8='};
const ready='Вложение готово к сохранению: '+file.name;
const failure='Не удалось получить вложение или его данные не совпадают со сведениями о встрече.';

async function harness(){
 const els=new Map(),attempts=[],announcements=[],calls=[];
 let active=null,resolve,reject;
 const response=new Promise((yes,no)=>{resolve=yes;reject=no;});
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},
  get isConnected(){return this===body||!!this.parent?.isConnected;},
  contains(item){return this===item||this.children.some(child=>child.contains(item));},
  closest(selector){return selector.split(',').includes(this.tag)?this:this.parent?.closest(selector);},
  setAttribute(){},removeAttribute(){},
  append(...nodes){for(const item of nodes){item.parent=this;this.children.push(item);}},
  replaceChildren(...nodes){for(const item of [...this.children])item.remove();this.append(...nodes);},
  after(item){item.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,item);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}},
  focus(){attempts.push(this);if(this.isConnected&&!this.disabled)active=this;}
 });
 const $=id=>{if(!els.has(id))els.set(id,node('div'));return els.get(id);};
 const body=node('body');
 body.append($('controls'),$('review'));
 for(const id of ['send','cancel'])els.set(id,node('button'));
 $('review').append($('reviewHeading'),$('reviewText'),$('send'),$('cancel'));
 $('controls').append($('replyPanel'));
 $('replyPanel').append($('details'),$('verbs'),$('replyAttachments'),$('replyCommentRow'));
 let announcement='';
 Object.defineProperty($('replyAttachmentsStatus'),'textContent',{
  get:()=>announcement,set(text){announcement=text;announcements.push(text);}
 });
 const descendants=n=>n.children.flatMap(x=>[x,...descendants(x)]);
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),meetList:async()=>[],
  meetAttachment(...args){calls.push(args);return response;}};
 const ctx=vm.createContext({document:{body,get activeElement(){return active;},getElementById:$,createElement:node,
  querySelectorAll:s=>s==='button'?descendants(body).filter(n=>n.tag==='button'):[]},
  location:{hash:''},browser:{ewsReader:api},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},
  OrganizerUI:{bind(){},reset(){},isAction:()=>false},atob,Blob,
  URL:{createObjectURL:()=>'blob:fixture',revokeObjectURL(){}}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 await $('tabReply').onclick();
 ctx.showInfo(info,{...calendar},'A');
 const [box]=$('replyAttachments').children,[button]=box.children,[rsvp]=$('verbs').children;
 return {$,ctx,box,button,rsvp,attempts,announcements,active:()=>active,moveFocus:target=>{active=target;},
  links:()=>box.children.filter(n=>n.tag==='a'),pending:()=>vm.runInContext('pendingAttachmentFocus',ctx),
  start(){const done=button.onclick();assert.deepEqual(calls,[['A',calendar.id,file.id]]);return done;},
  resolve:()=>resolve(payload),reject:()=>reject(Error('Сбой загрузки'))};
}

async function deferFocus(h){
 h.button.focus();
 const done=h.start();
 h.ctx.lock(true);
 h.reject();
 await done;
 assert.equal(h.button.disabled,true);
 assert.equal(h.pending()?.button,h.button);
 assert.deepEqual(h.attempts,[h.button]);
}

test('после перехода к RSVP разблокировка сбрасывает отложенный фокус',async()=>{
 const h=await harness();
 await deferFocus(h);
 // Моделируем смену activeElement отдельно от программных вызовов focus().
 h.moveFocus(h.rsvp);
 h.ctx.lock(false);
 assert.equal(h.active(),h.rsvp);
 assert.deepEqual(h.attempts,[h.button]);
 assert.equal(h.pending(),null);
});

test('при отказе загрузки во время RSVP фокус получает только заголовок, а затем исходная кнопка по «Назад»',async()=>{
 const h=await harness(),{$,ctx,rsvp,button,attempts}=h;
 const {body}=ctx.document,heading=$('reviewHeading'),send=$('send');
 const replies=[],confirms=[],focusState=[];
 let resolvePreview,disabled=rsvp.disabled;
 const preview=new Promise(resolve=>{resolvePreview=resolve;});
 ctx.browser.ewsReader.meetReply=(key,source,action)=>{replies.push([key,source,action]);return preview;};
 ctx.browser.ewsReader.meetConfirm=token=>{confirms.push(token);};
 // Как в браузере, отключение активной кнопки переводит фокус на body.
 Object.defineProperty(rsvp,'disabled',{get:()=>disabled,set(value){
  disabled=value;
  if(value&&h.active()===rsvp)h.moveFocus(body);
 }});
 const focus=heading.focus;
 heading.focus=()=>{focusState.push([send.disabled,$('review').hidden]);focus.call(heading);};
 button.focus();
 const download=h.start();
 rsvp.focus();
 assert.equal(h.active(),rsvp);
 const review=rsvp.onclick();
 assert.deepEqual(replies,[['A',calendar,'accept']]);
 assert.equal(rsvp.disabled,true);
 assert.equal(send.disabled,true);
 assert.equal(h.active(),body);
 h.reject();
 await download;
 assert.equal($('status').textContent,failure);
 assert.equal(button.disabled,true);
 assert.equal(h.pending(),null);
 assert.equal(h.active(),body);
 assert.deepEqual(attempts,[button,rsvp]);

 resolvePreview({...info,kind:'reply',action:'accept',token:'reply-1'});
 await review;
 assert.equal($('review').hidden,false);
 assert.equal($('controls').hidden,true);
 assert.equal(send.disabled,false);
 assert.equal(h.pending(),null);
 assert.deepEqual(confirms,[]);
 assert.deepEqual(focusState,[[false,false]]);
 assert.deepEqual(attempts,[button,rsvp,heading]);
 assert.equal(h.active(),heading);
 ctx.lock(false);
 assert.deepEqual(attempts,[button,rsvp,heading]);
 assert.equal(h.active(),heading);
 await $('cancel').onclick();
 assert.equal($('controls').hidden,false);
 assert.equal($('review').hidden,true);
 assert.equal(rsvp.disabled,false);
 assert.equal(h.active(),rsvp);
 assert.deepEqual(attempts,[button,rsvp,heading,rsvp]);
 assert.deepEqual(confirms,[]);
});

test('показ ответа снимает уже отложенный фокус вложения до разблокировки',async()=>{
 const h=await harness(),{$,ctx,button,rsvp}=h;
 let release,confirms=0;
 ctx.browser.ewsReader.meetReply=()=>new Promise(resolve=>{release=resolve;});
 ctx.browser.ewsReader.meetConfirm=()=>{confirms++;};
 const download=h.start();
 h.moveFocus(rsvp);
 const review=rsvp.onclick();
 h.moveFocus(h.box);
 h.reject();await download;
 assert.equal(h.pending()?.button,button);
 let atUnlock;
 const unlock=ctx.lock;
 ctx.lock=on=>{if(!on)atUnlock=h.pending();unlock(on);};
 release({...info,kind:'reply',action:'accept',token:'reply-2'});
 await review;
 assert.equal(atUnlock,null);
 assert.equal($('review').hidden,false);
 assert.deepEqual(h.attempts,[]);
 await $('cancel').onclick();
 assert.deepEqual(h.attempts,[rsvp]);assert.equal(confirms,0);
});

test('если пользователь остался на кнопке, разблокировка возвращает фокус ровно один раз',async()=>{
 const h=await harness();
 await deferFocus(h);
 h.ctx.lock(false);
 assert.equal(h.button.disabled,false);
 assert.equal(h.pending(),null);
 h.ctx.lock(false);
 assert.equal(h.active(),h.button);
 assert.deepEqual(h.attempts,[h.button,h.button]);
});

test('разблокировка сбрасывает цель, удалённую из документа',async()=>{
 const h=await harness();
 await deferFocus(h);
 h.button.remove();
 h.moveFocus(h.box);
 h.ctx.lock(false);
 assert.equal(h.pending(),null);
 assert.equal(h.active(),h.box);
 assert.deepEqual(h.attempts,[h.button]);
});

for(const [from,to,label] of [['button','rsvp','с кнопки к RSVP'],['button','box','с кнопки в блок вложений'],
 ['rsvp','box','с RSVP в блок вложений']]){
 test(`календарный успех не перехватывает фокус после перехода ${label}`,async()=>{
  const h=await harness();
  h[from].focus();
  const done=h.start();
  h[to].focus();
  h.resolve();
  await done;
  assert.equal(h.links().length,1);
  assert.equal(h.links()[0].download,file.name);
  assert.deepEqual(h.announcements,[ready]);
  assert.equal(h.active(),h[to]);
  assert.deepEqual(h.attempts,[h[from],h[to]]);
 });
}

for(const [where,label] of [['button','кнопки'],['box','блока вложений']]){
 test(`календарный успех переводит неизменившийся фокус с ${label} на ссылку`,async()=>{
  const h=await harness();
  h[where].focus();
  const done=h.start();
  h.resolve();
  await done;
  assert.equal(h.links().length,1);
  const [link]=h.links();
  assert.equal(h.active(),link);
  assert.deepEqual(h.attempts,[h[where],link]);
  assert.deepEqual(h.announcements,[ready]);
 });
}

test('после отказа сообщение остаётся, а фокус не возвращается с RSVP',async()=>{
 const h=await harness();
 h.button.focus();
 const done=h.start();
 h.rsvp.focus();
 h.reject();
 await done;
 assert.equal(h.$('status').textContent,failure);
 assert.equal(h.active(),h.rsvp);
 assert.deepEqual(h.attempts,[h.button,h.rsvp]);
 assert.deepEqual(h.links(),[]);
 assert.equal(h.pending(),null);
});
