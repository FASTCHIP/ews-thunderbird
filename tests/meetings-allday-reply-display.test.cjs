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
before(()=>{process.env.TZ=zone;});
after(()=>{if(previousZone===undefined)delete process.env.TZ;else process.env.TZ=previousZone;});

const organizer='organizer@example.invalid';
const start='2030-07-31T00:00:00Z',end='2030-08-03T00:00:00Z';
const midnight={start,end};
const timed={start:'2030-08-06T09:30:00Z',end:'2030-08-06T10:45:00Z'};
const invitations={
 a:{day:{subject:'На весь день',...midnight,allDay:true},legacy:{subject:'Без флага',...midnight}},
 b:{day:{subject:'По часам',...timed}}
};
const mail=key=>`${key}@example.invalid`;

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
 const document={getElementById:$,createElement:el,querySelectorAll(selector){
  const elements=[...nodes.values(),...$('verbs').children];
  return elements.filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag)&&e!==$('owner'));
 }};
 const details=(key,id)=>({...invitations[key][id],owner:mail(key),organizer,actions:['accept']});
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
 await $('tabReply').onclick();check(['meetList','a']);
 return {$,check,select,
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
const localRange=({start,end})=>`${new Date(start).toLocaleString()} — ${new Date(end).toLocaleString()}`;
const dayLine='2030-07-31 — 2030-08-02 (весь день)';

test('Полночь UTC: в карточке и ответе только даты включённых дней',async()=>{
 assert.equal(new Date(start).getHours(),3);
 const h=await harness();
 await h.load('a','day');expectDetails(h,'a','day',dayLine);
 await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 for(const id of ['details','reviewText'])assert.doesNotMatch(h.$(id).textContent,/\d{1,2}:\d{2}/);
 h.$('cancel').onclick();h.check();
});

test('Старый контроллер без allDay сохраняет местное время и прежний предпросмотр',async()=>{
 const h=await harness(),line=localRange(midnight);
 await h.load('a','legacy');expectDetails(h,'a','legacy',line);
 await h.preview('a','legacy');expectPreview(h,'a','legacy',`${line} (${zone})`);
 h.$('cancel').onclick();h.check();
});

test('Пометка не переходит к другому приглашению или в другой ящик',async()=>{
 const h=await harness();
 await h.load('a','day');await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 h.$('cancel').onclick();h.check();
 await h.load('a','legacy');expectDetails(h,'a','legacy',localRange(midnight));
 await h.preview('a','legacy');expectPreview(h,'a','legacy',`${localRange(midnight)} (${zone})`);
 h.$('cancel').onclick();h.check();
 await h.load('a','day');await h.preview('a','day');expectPreview(h,'a','day',dayLine);
 await h.select('b');h.check(['inspect'],['meetList','b']);
 assert.equal(h.$('details').textContent,'');
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();h.check();
 await h.load('b','day');expectDetails(h,'b','day',localRange(timed));
 await h.preview('b','day');expectPreview(h,'b','day',`${localRange(timed)} (${zone})`);
 h.$('cancel').onclick();h.check();
});
