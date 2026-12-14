'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename='xpi/meetings.js';
const script=new vm.Script(readFileSync(filename,'utf8'),{filename});
const zone='Europe/Moscow',previousZone=process.env.TZ;
const resolvedZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const originalZone=resolvedZone();
before(()=>{process.env.TZ=zone;assert.equal(resolvedZone(),zone);});
after(()=>{
 process.env.TZ=previousZone??originalZone;
 if(previousZone===undefined)delete process.env.TZ;
 assert.equal(resolvedZone(),originalZone);
});

const organizer='organizer@example.invalid';
const start='2030-07-31T00:00:00Z',end='2030-08-03T00:00:00Z';
const midnight={start,end};
const timed={start:'2030-08-06T09:30:00Z',end:'2030-08-06T10:45:00Z'};
const invitations={
 a:{day:{subject:'На весь день',...midnight,allDay:true,allDayDates:{start:'2030-07-31',end:'2030-08-03'}},legacy:{subject:'Без флага',...midnight},
  fold:{subject:'Повтор часа',start:'2026-11-01T05:30:00Z',end:'2026-11-01T06:30:00Z',allDay:false}},
 b:{day:{subject:'По часам',...timed}}
};
const mail=key=>`${key}@example.invalid`;

function el(tag,hidden=false){
 return {tag,hidden,value:'',textContent:'',disabled:false,checked:false,dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];this.value='';},
  querySelectorAll(tag){return this.children.filter(node=>node.tag===tag);}};
}
async function harness(actions=['accept']){
 const nodes=new Map(),calls=[];
 for(const [,tag,attrs,id] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)){
  nodes.set(id,el(tag,/(?:^|\s)hidden(?:\s|$)/.test(attrs)));
 }
 const $=id=>nodes.get(id)??null;
 const document={getElementById:$,createElement:el,querySelectorAll(selector){
  const elements=[...nodes.values(),...$('verbs').children];
  return elements.filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag)&&e!==$('owner'));
 }};
 const focus=[];
 document.body=el('body');document.activeElement=document.body;
 function track(node){
  node.focus=()=>{
   document.activeElement=node;
   focus.push([node,$('review').hidden,$('controls').hidden,node.disabled,$('cancel').disabled,$('reviewText').textContent]);
  };
  return node;
 }
 for(const node of nodes.values())track(node);
 document.createElement=tag=>track(el(tag));
 const details=(key,id)=>({...invitations[key][id],owner:mail(key),organizer,actions});
 const methods={inspect:()=>({calendars:Object.keys(invitations).map(key=>({key,mail:mail(key)}))}),
  meetList:key=>Object.entries(invitations[key]).map(([id,v])=>({id,start:v.start,title:v.subject,organizer})),
  meetInspect:(key,{id})=>details(key,id),
  meetReply:(key,{id},action)=>({...details(key,id),kind:'reply',action,recipients:[organizer],token:'preview'})};
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный запрос API: ${String(name)}`);
  return target[name](...args);
 };}});
 script.runInNewContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await settle();
 // Точный список запросов учитывает и попытки записи, даже если обработчик поймал исключение.
 const check=(...expected)=>assert.deepEqual(calls.splice(0),expected);
 check(['inspect']);
 const select=async key=>{$('owner').value=key;await $('owner').onchange();};
 await select('a');check(['inspect']);
 await $('tabReply').onclick();check(['meetList','a',true]);
 return {$,check,select,document,focus,methods,
  async load(key,id){
   $('event').value=id;$('event').onchange();
   assert.equal($('details').textContent,'');check();
   await $('loadEvent').onclick();check(['meetInspect',key,{kind:'calendar',id}]);
  },
  async preview(key,id){
   const button=$('verbs').children.find(b=>b.dataset.action==='accept');
   assert.ok(button,$('status').textContent);
   await button.onclick();check(['meetReply',key,{kind:'calendar',id},'accept',undefined,undefined]);
   assert.equal($('review').hidden,false,$('status').textContent);
  }
 };
}

function expectDetails(h,key,id,line){
 assert.equal(h.$('details').textContent,[invitations[key][id].subject,`Организатор: ${organizer}`,line,`Отвечает: ${mail(key)}`].join('\n'));
}
function expectPreview(h,key,id,line){
 assert.deepEqual(h.$('reviewText').textContent.split('\n'),[
  `Ящик отправителя: ${mail(key)}`,'Ответ: Принять',`Тема: ${invitations[key][id].subject}`,line,
  `Получатели: ${organizer}`,'Внешние адреса: статус неизвестен (список доменов организации не задан).'
 ]);
}
const localRange=({start,end})=>`${new Date(start).toLocaleString()} UTC+03:00 — ${new Date(end).toLocaleString()} UTC+03:00 (часовой пояс компьютера: ${resolvedZone()})`;
const dayLine='2030-07-31 — 2030-08-02 (весь день)';

test('Ответ на весь день: после разблокировки — заголовок, назад — к выбранной кнопке',async()=>{
 const h=await harness(['decline','accept','tentative']),{$,focus}=h;
 await h.load('a','day');
 const button=$('verbs').children[1];h.document.activeElement=button;
 await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 const text=$('reviewText').textContent;
 assert.deepEqual(focus,[[$('reviewHeading'),false,true,false,false,text]]);
 focus.length=0;$('cancel').onclick();
 assert.deepEqual(focus,[[button,true,false,false,false,text]]);
 await $('send').onclick();h.check();
});

test('Назад не фокусирует недоступную, заменённую или чужую кнопку',async()=>{
 for(const change of ['disabled','removed','owner','source']){
  const h=await harness(),{$,focus}=h;
  await h.load('a','day');await h.preview('a','day');
  assert.equal(focus.length,1);assert.equal(focus[0][0],$('reviewHeading'));focus.length=0;
  if(change==='disabled')$('verbs').children[0].disabled=true;
  if(change==='removed')$('verbs').replaceChildren();
  if(change==='owner')$('owner').value='b';
  if(change==='source')$('event').onchange();
  $('cancel').onclick();assert.deepEqual(focus,[],change);h.check();
 }
});

test('Отказ, сброс и устаревшие ответы не дают подтверждения и не меняют фокус',async()=>{
 for(const change of ['error','reset','owner','source']){
  const h=await harness(),{$,methods}=h;
  await h.load('a','day');
  if(change==='error')methods.meetReply=()=>{throw Error('Отказ');};
  const result=$('verbs').children[0].onclick();
  if(change==='reset')$('cancel').onclick();
  if(change==='owner')$('owner').value='b';
  if(change==='source')$('event').onchange();
  await result;h.check(['meetReply','a',{kind:'calendar',id:'day'},'accept',undefined,undefined]);
  if(change==='error')assert.equal($('status').textContent,'Отказ');
  assert.equal($('review').hidden,true,change);assert.equal($('controls').hidden,false);
  await $('send').onclick();$('cancel').onclick();h.check();assert.deepEqual(h.focus,[],change);
 }
});

test('Переход к другой кнопке во время ожидания учитывается до скрытия панели',async()=>{
 const h=await harness(['accept','decline']),{$,document}=h;
 await h.load('a','day');
 let hidden=false;
 Object.defineProperty($('controls'),'hidden',{get:()=>hidden,set(value){hidden=value;if(value)document.activeElement=document.body;}});
 document.activeElement=$('verbs').children[0];
 const result=h.preview('a','day');document.activeElement=$('verbs').children[1];
 await result;expectPreview(h,'a','day',dayLine);assert.deepEqual(h.focus,[]);
 $('cancel').onclick();h.check();
});

test('Список ответов: календарные даты не сдвигаются, полночь UTC показывается по местному времени',async()=>{
 try{
  process.env.TZ='America/Los_Angeles';
  assert.equal(resolvedZone(),'America/Los_Angeles');
  assert.equal(new Date(start).getDate(),30);
  assert.equal(new Date(start).getTimezoneOffset(),420);
  const shifted='2030-01-15T09:45:00+05:30';
  assert.equal(new Date(shifted).getTimezoneOffset(),480);
  const {methods,select,check,$}=await harness();
  methods.meetList=()=>['2030-07-31','2030-02-30',undefined,'ошибка','2032-02-29',start,'2030-07-31T25:00:00Z',shifted]
   .map((start,i)=>({id:`id${i}`,title:`Тема ${i}`,organizer,start}));
  await select('b');check(['inspect'],['meetList','b',true]);
  const dates=[`${new Date(2030,6,31).toLocaleDateString()} (весь день)`,'—','—','—',
   `${new Date(2032,1,29).toLocaleDateString()} (весь день)`,`${new Date(start).toLocaleString()} UTC-07:00`,'—',
   `${new Date(shifted).toLocaleString()} UTC-08:00`];
  assert.deepEqual($('event').children.map(o=>[o.value,o.textContent]),
   dates.map((date,i)=>[`id${i}`,`${date} — Тема ${i} (${organizer})`]));
 }finally{process.env.TZ=zone;}
});

test('Полночь UTC: в карточке и ответе только даты включённых дней',async()=>{
 assert.equal(new Date(start).getHours(),3);
 const h=await harness();
 await h.load('a','day');expectDetails(h,'a','day',dayLine);
 await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 for(const id of ['details','reviewText'])assert.doesNotMatch(h.$(id).textContent,/\d{1,2}:\d{2}/);
 h.$('cancel').onclick();h.check();
});

test('Без допустимой пары дат карточка и ответ не подставляют даты UTC',async()=>{
 for(const pair of [null,undefined,{start:'2030-02-30',end:'2030-03-02'},
  {start:'2030-07-31',end:'2030-08-32'},{start,end},{start:'2030-07-31',end:'2030-07-31'}]){
  const h=await harness();
  for(const name of ['meetInspect','meetReply']){
   const original=h.methods[name];
   h.methods[name]=(...args)=>({...original(...args),allDayDates:pair});
  }
  await h.load('a','day');expectDetails(h,'a','day','— (весь день)');
  await h.preview('a','day');expectPreview(h,'a','day','— (весь день)');
  h.$('cancel').onclick();h.check();
 }
});

test('Без allDay карточка и предпросмотр показывают местное время со смещениями',async()=>{
 const h=await harness(),line=localRange(midnight);
 await h.load('a','legacy');expectDetails(h,'a','legacy',line);
 await h.preview('a','legacy');expectPreview(h,'a','legacy',line);
 h.$('cancel').onclick();h.check();
});

test('Пометка не переходит к другому приглашению или в другой ящик',async()=>{
 const h=await harness();
 await h.load('a','day');await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 h.$('cancel').onclick();h.check();
 await h.load('a','legacy');expectDetails(h,'a','legacy',localRange(midnight));
 await h.preview('a','legacy');expectPreview(h,'a','legacy',localRange(midnight));
 h.$('cancel').onclick();h.check();
 await h.load('a','day');await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 await h.select('b');h.check(['inspect'],['meetList','b',true]);
 assert.equal(h.$('details').textContent,'');
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();h.check();
 await h.load('b','day');expectDetails(h,'b','day',localRange(timed));
 await h.preview('b','day');expectPreview(h,'b','day',localRange(timed));
 h.$('cancel').onclick();h.check();
});

test('При переводе часов в Нью-Йорке карточка и ответ различают два одинаковых местных времени',async()=>{
 try{
  process.env.TZ='America/New_York';
  assert.equal(resolvedZone(),'America/New_York');
  const {start,end}=invitations.a.fold,clock=new Date(start).toLocaleString();
  assert.equal(new Date(end).toLocaleString(),clock);
  const line=`${clock} UTC-04:00 — ${clock} UTC-05:00 (часовой пояс компьютера: ${resolvedZone()})`;
  const h=await harness();
  await h.load('a','fold');
  const card=h.$('details').textContent.split('\n')[2];
  await h.preview('a','fold');
  const review=h.$('reviewText').textContent.split('\n')[3];
  h.$('cancel').onclick();h.check();
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual([card,review],[line,line]);
 }finally{
  process.env.TZ=zone;
  assert.equal(resolvedZone(),zone);
 }
});
