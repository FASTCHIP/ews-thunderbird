'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['core','recurrence','meeting-wire','meeting-controller','planner-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const form=html.match(/<form id="newForm"[^>]*>([\s\S]*?)<\/form>/)[1];
const guest='guest@example.invalid';

async function harness(owner,writeWarning=''){
 const elements=new Map(),calls=[];
 function element(){return {value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},
  append(){},replaceChildren(){},setAttribute(){},querySelectorAll(){return [];},
  addEventListener(name,fn){const prior=this['on'+name];this['on'+name]=prior?e=>{prior(e);return fn(e);}:fn;}};}
 const $=id=>elements.get(id)??null;
 for(const [,tag,id] of html.matchAll(/<([a-z][\w-]*)\b[^>]*?\bid="([^"]+)"[^>]*>/g))elements.set(id,{...element(),tag});
 $('newForm').elements=[...form.matchAll(/<input\b[^>]*?\bid="([^"]+)"[^>]*>/g)].map(([tag,id])=>{
  const field=$(id);field.reportValidity=()=>field.disabled||!/\brequired\b/.test(tag)||!!field.value;
  return field;
 });
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  return [...elements.values()].filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag));
 }};
 const api=new Proxy({
  inspect:()=>({writeWarning,calendars:[{key:owner,mail:owner}]}),
  meetCreate(key,input){
   const draft=ctx.MeetingWire.draft(input,key);
   return {...ctx.MeetingController.prototype.createView(draft,key),token:'preview-token'};
  }
 },{get(target,method){return async(...args)=>{
  calls.push({method,args:structuredClone(args)});
  assert.ok(Object.hasOwn(target,method),`Неожиданный вызов API: ${String(method)}`);
  return target[method](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls.splice(0),[{method:'inspect',args:[]}]);
 assert.equal($('owner').value,owner);
 assert.equal($('status').textContent,'');
 $('subject').value='Планёрка';$('required').value=guest;
 return {$,calls,
  toggle(checked){$('allDay').checked=checked;$('allDay').onchange();},
  setDates(start,end){$('meetingStartDate').value=start;$('meetingEndDate').value=end;},
  submit:()=>$('newForm').onsubmit({preventDefault(){}}),
  send:()=>$('send').onclick()};
}

async function expectPreview(h,owner,range){
 await h.submit();
 assert.deepEqual(h.calls.splice(0),[{method:'meetCreate',args:[owner,{
  subject:'Планёрка',body:'',location:'',required:[guest],optional:[],resources:[],
  busy:'Busy',sensitivity:'Normal',categories:[],...range
 }]}]);
 assert.equal(h.$('review').hidden,false,h.$('status').textContent);
}

// inspect не сообщает зону ящика. Моделируем локальный пояс пользователя каждого
// ящика, не добавляя вымышленное поле API. Проверяем контракт UI, не поведение Exchange.
for(const [zone,mailbox,day,next,start,end] of [
 ['Europe/Berlin','berlin','2026-03-29','2026-03-30','2026-03-28T23:00:00.000Z','2026-03-29T22:00:00.000Z'],
 ['Europe/Moscow','moscow','2026-03-29','2026-03-30','2026-03-28T21:00:00.000Z','2026-03-29T21:00:00.000Z'],
 ['Asia/Vladivostok','vladivostok','2026-03-29','2026-03-30','2026-03-28T14:00:00.000Z','2026-03-29T14:00:00.000Z'],
 ['Europe/Berlin','berlin','2026-10-25','2026-10-26','2026-10-24T22:00:00.000Z','2026-10-25T23:00:00.000Z']
]){
 test(`${zone}, ${day}: даты на весь день и точный часовой интервал`,async()=>{
  const previousZone=process.env.TZ;
  process.env.TZ=zone;
  try{
   const owner=`${mailbox}@example.invalid`,h=await harness(owner);
   assert.equal(h.$('zone').textContent,`Часовой пояс этого компьютера: ${zone}`);
   const localStart=`${day}T00:00`,localEnd=`${next}T00:00`;
   h.$('start').value=localStart;h.$('end').value=localEnd;
   h.toggle(true);h.setDates(day,next);
   h.toggle(false);
   assert.equal(h.$('meetingDateRow').hidden,true);
   assert.deepEqual([h.$('start').value,h.$('end').value],[localStart,localEnd]);
   h.toggle(true);
   assert.equal(h.$('meetingDateRow').hidden,false);
   assert.deepEqual([h.$('meetingStartDate').value,h.$('meetingEndDate').value],[day,next]);
   assert.deepEqual(h.calls,[]);

   await expectPreview(h,owner,{start:day,end:next,allDay:true});
   assert.deepEqual(h.$('reviewText').textContent.split('\n').slice(3,6),[
    'Весь день',`Дата начала: ${day}`,`Последний день (включительно): ${day}`
   ]);
   h.$('cancel').onclick();h.toggle(false);
   assert.deepEqual(h.calls,[]);
   assert.deepEqual([h.$('start').value,h.$('end').value],[localStart,localEnd]);
   await expectPreview(h,owner,{start,end});
  }finally{
   if(previousZone===undefined)delete process.env.TZ;else process.env.TZ=previousZone;
  }
 });
}

for(const [reason,writeWarning,end] of [
 ['режим только чтения','Запись недоступна.','2026-03-30'],
 ['пустой интервал','','2026-03-29']
]){
 test(`Весь день: ${reason} блокирует предпросмотр и отправку без вызовов API`,async()=>{
  const h=await harness('berlin@example.invalid',writeWarning);
  h.toggle(true);h.setDates('2026-03-29',end);
  await h.submit();await h.send();
  assert.deepEqual(h.calls,[]);
  assert.equal(h.$('review').hidden,true);
  if(writeWarning)assert.equal(h.$('previewCreate').disabled,true);
  else assert.equal(h.$('status').textContent,'Дата окончания не включается и должна быть позже даты начала.');
 });
}
