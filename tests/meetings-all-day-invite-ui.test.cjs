'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const a='a@example.invalid',b='b@example.invalid',guest='guest@example.invalid';
const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['core','recurrence','meeting-wire','meeting-controller','planner-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
function formMarkup(id){return html.match(new RegExp(`<form id="${id}"[^>]*>([\\s\\S]*?)</form>`))[1];}
async function harness({writeWarning='',previewChanges={}}={}){
 const elements=new Map(),calls=[];
 function el(){return {value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,
  dataset:{},children:[],selectedOptions:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},setAttribute(){},querySelectorAll(){return [];},
  addEventListener(name,fn){const prior=this['on'+name];this['on'+name]=prior?function(e){const a=prior.call(this,e),b=fn.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:fn;}};}
 function $(id){if(!elements.has(id))elements.set(id,el());return elements.get(id);}
 for(const [,tag,id] of html.matchAll(/<([a-z][\w-]*)\b[^>]*?\bid="([^"]+)"[^>]*>/g))$(id).tag=tag;
 $('newForm').elements=[...formMarkup('newForm').matchAll(/<input\b[^>]*?\bid="([^"]+)"[^>]*>/g)].map(([tag,id])=>{
  const field=$(id),required=/\brequired\b/.test(tag);
  field.reportValidity=()=>field.disabled||!required||!!field.value;
  return field;
 });
 const document={getElementById:id=>elements.get(id)??null,createElement:el,querySelectorAll(selector){
  if(selector==='button')return [...elements.values()].filter(e=>e.tag==='button');
  return [...elements.values()].filter(e=>['input','select','textarea'].includes(e.tag));
 }};
 function preview(method,key,input,guard){
  calls.push({method,key,input:JSON.parse(JSON.stringify(input)),guard});
  const draft=ctx.MeetingWire.draft(input,key);
  return {...ctx.MeetingController.prototype.createView(draft,key),token:'preview-token',...previewChanges};
 }
 const api={inspect:async()=>({writeWarning,calendars:[{key:a,mail:a},{key:b,mail:b}]}),
  meetCreate:async(...args)=>preview('meetCreate',...args),plannedCreate:async(...args)=>preview('plannedCreate',...args),
  meetConfirm:async(token)=>calls.push({method:'meetConfirm',token}),
  availability:async(_owner,p)=>({rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]})};
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(resolve=>setImmediate(resolve));
 const fill=values=>{for(const [id,value] of Object.entries(values))$(id).value=value;};
 await switchOwner(a);
 fill({start:'2032-02-28T09:30',end:'2032-02-28T11:15',required:guest,subject:'Планёрка'});
 async function switchOwner(owner){
  $('owner').value=owner;await $('owner').onchange();
  if(!$('switchNotice').hidden)await $('switchConfirm').onclick();
 }
 function toggle(checked=true){$('allDay').checked=checked;$('allDay').onchange();}
 function setDates(start='2032-02-28',end='2032-03-01'){fill({meetingStartDate:start,meetingEndDate:end});}
 async function pick(){
  fill({planDate:'2032-02-28',planFrom:'09:30',planUntil:'11:15',planDuration:'105'});
  await $('planCheck').onclick();await $('planChoices').children[0].onclick();
  assert.ok(ctx.PlannerUI.guard());
 }
 return {$,calls,fill,toggle,setDates,switchOwner,pick,planner:ctx.PlannerUI,
  submit:()=>$('newForm').onsubmit({preventDefault(){}})};
}

test('переключатель и подписанные поля дат принадлежат только новой встрече',()=>{
 const form=formMarkup('newForm');
 assert.match(form,/<label[^>]+for="allDay"[^>]*><input id="allDay" type="checkbox"[^>]*> Весь день<\/label>/);
 assert.match(form,/<label for="meetingStartDate">Дата начала<input id="meetingStartDate" type="date"/);
 assert.match(form,/<label for="meetingEndDate">Дата окончания \(не включается\)<input id="meetingEndDate" type="date"/);
 assert.doesNotMatch(formMarkup('personalForm'),/id="(?:allDay|meetingStartDate|meetingEndDate)"/);
});

test('предпросмотр передаёт полуоткрытые даты и показывает последний день без местного времени',async()=>{
 const h=await harness();h.toggle();h.setDates();
 h.fill({start:'',end:''});
 assert.equal(h.$('meetingDateRow').hidden,false);assert.equal(h.$('meetingTimeRow').hidden,true);
 assert.equal(h.$('start').disabled,true);assert.equal(h.$('meetingStartDate').disabled,false);
 await h.submit();
 assert.equal(h.calls.length,1);const [{method,key,input}]=h.calls;
 assert.equal(method,'meetCreate');assert.equal(key,a);assert.equal(input.allDay,true);
 assert.equal(input.start,'2032-02-28');assert.equal(input.end,'2032-03-01');
 assert.equal(h.$('review').hidden,false);
 const text=h.$('reviewText').textContent;
 assert.match(text,/^Дата начала: 2032-02-28$/m);
 assert.match(text,/^Последний день \(включительно\): 2032-02-29$/m);
 assert.doesNotMatch(text,/2032-03-01|Часовой пояс/);
 assert.match(text,/Предпросмотр: ничего не сохранено и не отправлено/);
 assert.equal(h.$('send').textContent,'Отправить приглашение');
 h.$('cancel').onclick();assert.equal(h.calls.length,1);
 assert.equal(h.$('meetingStartDate').value,'2032-02-28');assert.equal(h.$('meetingEndDate').value,'2032-03-01');
});

test('несовпадение дат в ответе предпросмотра не открывает подтверждение',async()=>{
 const h=await harness({previewChanges:{end:'2032-03-02'}});h.toggle();h.setDates();await h.submit();
 assert.equal(h.$('review').hidden,true);
 assert.match(h.$('status').textContent,/Предпросмотр не подтвердил даты/);
 await h.$('send').onclick();assert.deepEqual(h.calls.map(c=>c.method),['meetCreate']);
});

test('некорректная, пустая или неположительная пара дат не доходит до API',async()=>{
 const h=await harness();h.toggle();
 for(const [start,end] of [['2032-02-30','2032-03-02'],['2032-02-29T00:00','2032-03-02'],
  ['','2032-03-02'],['2032-02-29','2032-02-29'],['2032-03-01','2032-02-29']]){
  h.setDates(start,end);await h.submit();
  assert.equal(h.calls.length,0,`${start} — ${end}`);assert.equal(h.$('review').hidden,true);
 }
 await h.$('send').onclick();assert.equal(h.calls.length,0);
});

test('даты и режим хранятся по ящикам; возврат к часам восстанавливает точный старый вызов',async()=>{
 const h=await harness();h.fill({subject:'',required:''});h.toggle();h.setDates();
 h.$('owner').value=b;await h.$('owner').onchange();
 assert.equal(h.$('switchNotice').hidden,false,'одних дат достаточно для черновика');
 await h.$('switchConfirm').onclick();
 assert.equal(h.$('allDay').checked,false);assert.equal(h.$('meetingStartDate').value,'');
 h.toggle();h.setDates('2033-01-01','2033-01-02');
 await h.switchOwner(a);
 assert.equal(h.$('allDay').checked,true);
 assert.equal(h.$('meetingStartDate').value,'2032-02-28');assert.equal(h.$('meetingEndDate').value,'2032-03-01');
 await h.$('tabPersonal').onclick();assert.equal(h.$('pAllDay').checked,false);
 await h.$('tabNew').onclick();assert.equal(h.$('allDay').checked,true);
 h.toggle(false);assert.equal(h.$('meetingEndDate').disabled,true);
 assert.equal(h.$('start').value,'2032-02-28T09:30');assert.equal(h.$('end').value,'2032-02-28T11:15');
 h.fill({subject:'По часам',required:guest});await h.submit();
 assert.deepEqual(h.calls,[{method:'meetCreate',key:a,guard:undefined,input:{subject:'По часам',body:'',location:'',
  start:new Date('2032-02-28T09:30').toISOString(),end:new Date('2032-02-28T11:15').toISOString(),
  required:[guest],optional:[],resources:[],busy:'Busy',sensitivity:'Normal',categories:[]}}]);
});

test('проверенный и устаревший интервалы блокируют предпросмотр до ручного отказа',async()=>{
 const h=await harness();await h.pick();h.toggle();h.setDates();
 assert.equal(h.$('planTimeGate').hidden,false);assert.equal(h.planner.stale(),true);
 for(let attempt=0;attempt<2;attempt++){
  await h.submit();assert.equal(h.calls.length,0);assert.equal(h.$('review').hidden,true);
  assert.match(h.$('status').textContent,/Оставить время без проверки занятости/);
 }
 await h.pick();await h.submit();assert.equal(h.calls.length,0,'новый часовой слот тоже несовместим');
 await h.$('planManualTime').onclick();await h.submit();
 assert.deepEqual(h.calls.map(c=>c.method),['meetCreate']);
 assert.match(h.$('reviewText').textContent,/без проверки занятости/);
});

test('повтор нельзя молча потерять; выключение режима возвращает повтор',async()=>{
 const h=await harness();h.fill({recPattern:'Daily',recInterval:'2'});h.toggle();h.setDates();
 await h.submit();assert.equal(h.calls.length,0);assert.match(h.$('recMessage').textContent,/Повтор недоступен/);
 assert.equal(h.$('recPattern').value,'Daily');assert.equal(h.$('recInterval').value,'2');
 h.toggle(false);await h.submit();
 assert.deepEqual(h.calls[0].input.recurrence,{type:'Daily',interval:2,range:{kind:'none'}});
 assert.equal(Object.hasOwn(h.calls[0].input,'allDay'),false);
 assert.equal(h.$('review').hidden,false);
});

test('режим только чтения блокирует предпросмотр встречи на весь день',async()=>{
 const h=await harness({writeWarning:'Запись недоступна.'});h.toggle();h.setDates();await h.submit();
 assert.equal(h.$('previewCreate').disabled,true);assert.equal(h.$('review').hidden,true);
 assert.equal(h.calls.length,0);
});
