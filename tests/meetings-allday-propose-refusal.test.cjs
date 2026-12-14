'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename='xpi/meetings.js';
const script=new vm.Script(readFileSync(filename,'utf8'),{filename});
const previousZone=process.env.TZ;
before(()=>{process.env.TZ='Europe/Moscow';});
after(()=>{if(previousZone===undefined)delete process.env.TZ;else process.env.TZ=previousZone;});

const reason='Для встречи на весь день предложить другое время нельзя: ответ уйдёт без нового времени.';
const organizer='organizer@example.invalid';
const midnight={start:'2030-07-31T00:00:00Z',end:'2030-08-01T00:00:00Z'};
const timed={subject:'По часам',start:'2030-08-06T09:30:00Z',end:'2030-08-06T10:45:00Z',allDay:false};
const invitations={
 a:{day:{subject:'На весь день',...midnight,allDay:true},timed,legacy:{subject:'Без флага',...midnight}},
 b:{timed}
};
const mail=key=>`${key}@example.invalid`;
const calendar=id=>({kind:'calendar',id});

function el(tag,hidden=false){
 return {tag,hidden,value:'',textContent:'',disabled:false,checked:false,dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];this.value='';},
  querySelectorAll(tag){return this.children.filter(node=>node.tag===tag);}};
}
async function harness(){
 const nodes=new Map(),calls=[];
 for(const [,tag,attrs,id] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)){
  nodes.set(id,el(tag,/(?:^|\s)hidden(?:\s|$)/.test(attrs)));
 }
 const $=id=>nodes.get(id)??null;
 assert.equal($('proposeAllDayNote')?.hidden,true,'подсказка скрыта в разметке');
 const document={getElementById:$,createElement:el,querySelectorAll(selector){
  const elements=[...nodes.values(),...$('verbs').children];
  return elements.filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag)&&e!==$('owner'));
 }};
 const details=(key,id)=>({...invitations[key][id],owner:mail(key),organizer,actions:['accept'],proposable:true});
 const methods={inspect:()=>({calendars:Object.keys(invitations).map(key=>({key,mail:mail(key)}))}),
  meetList:key=>Object.entries(invitations[key]).map(([id,v])=>({id,start:v.start,title:v.subject,organizer})),
  meetInspect:(key,{id})=>details(key,id),
  meetReply:(key,{id},action,proposal,note)=>({...details(key,id),kind:'reply',action,proposal,note,recipients:[organizer],token:'preview'}),
  meetConfirm:()=>({accepted:true,verified:true})};
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный запрос API: ${String(name)}`);
  return target[name](...args);
 };}});
 script.runInNewContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){},wallState:()=>''},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await settle();
 const check=(...expected)=>assert.deepEqual(calls.splice(0),expected);
 check(['inspect']);
 const select=async key=>{$('owner').value=key;await $('owner').onchange();};
 await select('a');check(['inspect']);
 await $('tabReply').onclick();check(['meetList','a',true]);
 const choose=id=>{$('event').value=id;$('event').onchange();check();};
 const open=async(key,id)=>{await $('loadEvent').onclick();check(['meetInspect',key,calendar(id)]);};
 return {$,check,select,choose,open,async load(key,id){choose(id);await open(key,id);},
  async reply(){
   const button=$('verbs').children.find(b=>b.dataset.action==='accept');
   assert.ok(button,$('status').textContent);await button.onclick();
  }};
}

function expectAllDay($){
 assert.equal($('proposeBox').hidden,true);
 assert.equal($('proposeAllDayNote').hidden,false);
 assert.equal($('proposeAllDayNote').textContent,reason);
 assert.equal($('proposeOn').checked,false);
 for(const id of ['proposeStart','proposeEnd','proposeComment'])assert.equal($(id).value,'',id);
 assert.equal($('replyCommentRow').hidden,false);
 assert.equal($('commentNote').hidden,false);
}

test('Ответ на встречу на весь день отправляется без предложения, но с комментарием',async()=>{
 const h=await harness(),{$}=h;
 await h.load('a','timed');
 $('proposeOn').checked=true;$('proposeComment').value='Старое предложение';
 await h.load('a','day');expectAllDay($);
 $('replyComment').value='  Приду  ';
 await h.reply();h.check(['meetReply','a',calendar('day'),'accept',undefined,'Приду']);
 assert.equal($('review').hidden,false);
 await $('send').onclick();h.check(['meetConfirm','preview']);
 assert.equal($('review').hidden,true);
});

for(const [id,start,end] of [['timed','2030-08-06T12:30','2030-08-06T13:45'],['legacy','2030-07-31T03:00','2030-08-01T03:00']]){
 test(`Прежнее предложение времени работает: ${id}`,async()=>{
  const h=await harness(),{$}=h;
  await h.load('a',id);
  assert.equal($('proposeBox').hidden,false);
  assert.equal($('proposeAllDayNote').hidden,true);
  assert.equal($('proposeOn').checked,false);
  assert.equal($('proposeStart').value,start);assert.equal($('proposeEnd').value,end);
  $('proposeOn').checked=true;$('proposeOn').onchange();
  assert.equal($('replyCommentRow').hidden,true);
  $('proposeComment').value='  Перенесём  ';
  await h.reply();h.check(['meetReply','a',calendar(id),'accept',{
   start:new Date(start).toISOString(),end:new Date(end).toISOString(),comment:'Перенесём'
  },undefined]);
  assert.equal($('review').hidden,false);
 });
}

test('Программная отметка для встречи на весь день: явный отказ без запросов',async()=>{
 const h=await harness(),{$}=h;
 await h.load('a','day');
 $('proposeOn').checked=true;$('proposeOn').onchange();
 $('proposeStart').value='2030-07-31T12:00';$('proposeEnd').value='2030-07-31T13:00';
 assert.equal($('replyCommentRow').hidden,false);
 assert.equal($('commentNote').hidden,false);
 await h.reply();h.check();
 assert.equal($('status').textContent,reason);
 assert.equal($('review').hidden,true);
 await $('send').onclick();h.check();
});

test('Причина исчезает при смене приглашения, ящика и вкладки',async()=>{
 const h=await harness(),{$}=h;
 await h.load('a','day');expectAllDay($);
 h.choose('timed');assert.equal($('proposeAllDayNote').hidden,true);
 await h.open('a','timed');assert.equal($('proposeAllDayNote').hidden,true);
 await h.load('a','day');expectAllDay($);
 await h.select('b');h.check(['inspect'],['meetList','b',true]);
 assert.equal($('proposeAllDayNote').hidden,true);
 await h.load('b','timed');assert.equal($('proposeAllDayNote').hidden,true);
 await h.select('a');h.check(['inspect'],['meetList','a',true]);
 await h.load('a','day');expectAllDay($);
 await $('tabPersonal').onclick();h.check();
 assert.equal($('proposeAllDayNote').hidden,true);
 await $('tabReply').onclick();h.check(['meetList','a',true]);
 assert.equal($('proposeAllDayNote').hidden,true);
});
