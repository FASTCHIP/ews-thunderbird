'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const zone='Europe/Berlin',owner='owner@example.invalid',guest='guest@example.invalid';
const previousZone=process.env.TZ;
before(()=>{process.env.TZ=zone;});
after(()=>{if(previousZone===undefined)delete process.env.TZ;else process.env.TZ=previousZone;});

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['core','recurrence','meeting-wire','meeting-controller','planner-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const fields={subject:'Встреча в день перевода часов',body:'Повестка',location:'Комната',
 required:[guest],optional:[],resources:[],busy:'Busy',sensitivity:'Normal',categories:[]};

async function harness(writeWarning=''){
 const elements=new Map(),calls=[];
 function element(){return {value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},
  append(){},replaceChildren(){},setAttribute(){},querySelectorAll(){return [];},
  addEventListener(name,fn){const prior=this['on'+name];this['on'+name]=prior?e=>{prior(e);return fn(e);}:fn;}};}
 const $=id=>elements.get(id)??null;
 for(const [,tag,id] of html.matchAll(/<([a-z][\w-]*)\b[^>]*?\bid="([^"]+)"[^>]*>/g))elements.set(id,{...element(),tag});
 const form=html.match(/<form id="newForm"[^>]*>([\s\S]*?)<\/form>/)[1];
 $('newForm').elements=[...form.matchAll(/<input\b[^>]*?\bid="([^"]+)"[^>]*>/g)].map(([tag,id])=>{
  const field=$(id);field.reportValidity=()=>field.disabled||!/\brequired\b/.test(tag)||!!field.value;
  return field;
 });
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  return [...elements.values()].filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag));
 }};
 function record(method, ...args){calls.push({method,args:structuredClone(args)});}
 const api={async inspect(...args){
   record('inspect',...args);
   return {writeWarning,calendars:[{key:owner,mail:owner}]};
  },
  async meetCreate(key,input){
   record('meetCreate',key,input);
   const draft=ctx.MeetingWire.draft(input,key);
   return {...ctx.MeetingController.prototype.createView(draft,key),token:'preview-token'};
  },
  async plannedCreate(...args){record('plannedCreate',...args);},
  async meetConfirm(...args){record('meetConfirm',...args);}
 };
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls.splice(0),[{method:'inspect',args:[]}]);
 assert.equal($('owner').value,owner);
 assert.equal($('status').textContent,'');
 const fill=values=>{for(const [id,value] of Object.entries(values))$(id).value=value;};
 fill({subject:fields.subject,body:fields.body,location:fields.location,required:guest});
 return {$,calls,fill,
  setDates(start,end){fill({meetingStartDate:start,meetingEndDate:end});},
  toggle(checked){$('allDay').checked=checked;$('allDay').onchange();},
  submit:()=>$('newForm').onsubmit({preventDefault(){}}),
  cancel:()=>$('cancel').onclick()};
}

async function expectPreview(h,range){
 const count=h.calls.length;
 await h.submit();
 assert.deepEqual(h.calls.slice(count),[{method:'meetCreate',args:[owner,{...fields,...range}]}]);
 assert.equal(h.$('review').hidden,false,h.$('status').textContent);
}
function expectDaySummary(h,day){
 assert.deepEqual(h.$('reviewText').textContent.split('\n').slice(3,8),[
  'Весь день',`Дата начала: ${day}`,`Последний день (включительно): ${day}`,
  'Предпросмотр: ничего не сохранено и не отправлено.','Место: Комната'
 ]);
}

for(const {day,next,previous,start,end,hours} of [
 {day:'2026-03-29',next:'2026-03-30',previous:'2026-03-28',start:'2026-03-28T23:00:00.000Z',end:'2026-03-29T22:00:00.000Z',hours:23},
 {day:'2026-10-25',next:'2026-10-26',previous:'2026-10-24',start:'2026-10-24T22:00:00.000Z',end:'2026-10-25T23:00:00.000Z',hours:25}
]){
 test(`Перевод часов (${hours} ч): даты приглашения и неизменный часовой интервал`,async()=>{
  const h=await harness();
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,zone);
  const timed={start:`${day}T00:00`,end:`${next}T00:00`};
  h.fill(timed);
  await expectPreview(h,{start,end});
  const [,interval]=h.calls[0].args;
  assert.equal(Date.parse(interval.end)-Date.parse(interval.start),hours*60*60*1000);
  h.cancel();

  h.toggle(true);
  h.setDates(day,next);
  h.toggle(false);
  assert.equal(h.$('meetingStartDate').disabled,true);
  assert.deepEqual([h.$('start').value,h.$('end').value],[timed.start,timed.end]);
  h.toggle(true);
  assert.equal(h.$('start').disabled,true);
  assert.equal(h.$('zone').hidden,true);
  assert.equal(h.$('meetingStartDate').disabled,false);
  assert.deepEqual([h.$('meetingStartDate').value,h.$('meetingEndDate').value],[day,next]);
  assert.equal(h.calls.length,1);

  // API принимает только календарные даты, не UTC-эквиваленты местных полуночей.
  await expectPreview(h,{start:day,end:next,allDay:true});
  expectDaySummary(h,day);
  h.cancel();
  h.setDates(previous,day);
  assert.equal(h.calls.length,2);
  await expectPreview(h,{start:previous,end:day,allDay:true});
  expectDaySummary(h,previous);
  h.cancel();

  h.toggle(false);
  assert.equal(h.calls.length,3);
  await expectPreview(h,{start,end});
 });
}

test('Предпросмотр на весь день блокируется для неположительного интервала и режима только чтения',async()=>{
 const h=await harness();
 h.toggle(true);
 h.setDates('2026-10-25','2026-10-25');
 await h.submit();
 assert.deepEqual(h.calls,[]);
 assert.equal(h.$('review').hidden,true);
 assert.equal(h.$('status').textContent,'Дата окончания не включается и должна быть позже даты начала.');

 const readOnly=await harness('Запись недоступна.');
 readOnly.toggle(true);
 readOnly.setDates('2026-03-29','2026-03-30');
 assert.equal(readOnly.$('previewCreate').disabled,true);
 await readOnly.submit();
 assert.deepEqual(readOnly.calls,[]);
 assert.equal(readOnly.$('review').hidden,true);
});
