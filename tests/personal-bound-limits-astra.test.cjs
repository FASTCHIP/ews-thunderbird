'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const filename='xpi/meetings.js';
const page=new vm.Script(readFileSync(filename,'utf8'),{filename});
const html=readFileSync('xpi/meetings.html','utf8');
const warning='Окончание не перенесено: ограничение даты не даёт сохранить длительность. Проверьте даты начала и окончания.';

function element(){
 const events=new Map();
 return {value:'',min:'',max:'',checked:false,dataset:{},textContent:'',
  append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},closest:()=>null,
  addEventListener(name,fn){events.set(name,[...(events.get(name)||[]),fn]);},
  fire(name){for(const fn of events.get(name)||[])fn({target:this});}};
}
async function form(allDay){
 const fields=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,element()]));
 const $=id=>fields.get(id)??null;
 const markup=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
 $('personalForm').elements=[...markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(([,id])=>$(id));
 const owner='test@example.invalid';
 page.runInNewContext({document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},location:{hash:''},
  browser:{ewsReader:{inspect:async()=>({calendars:[{key:owner,mail:owner}]})}},RosterUI:{bind(){}},
  PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();
 const start=$('pStart'),end=$('pEnd'),message=$('pMessage');
 start.value='2030-04-01T10:00';end.value='2030-04-01T11:00';
 $('pAllDay').checked=true;$('pAllDay').fire('change');
 if(!allDay){$('pAllDay').checked=false;$('pAllDay').fire('change');}
 return {start,end,message};
}

for(const allDay of [false,true]){
 const type=allDay?'date':'datetime-local';
 const [before,from,to,after]=allDay?['01','02','03','04'].map(d=>'2030-04-'+d):
  ['09','10','11','12'].map(h=>'2030-04-02T'+h+':00');
 test(`${type}: предупреждение сохраняется до исправления обеих границ`,async()=>{
  const {start,end,message}=await form(allDay);
  assert.equal(start.type,type);assert.equal(end.type,type);
  end.max=from;start.value=from;start.fire('input');
  assert.equal(message.textContent,warning);
  end.value=from;end.fire('change');assert.equal(message.textContent,warning);
  end.value=to;end.fire('input');assert.equal(message.textContent,warning,'окончание выше max');
  end.max=after;end.min=after;end.fire('change');assert.equal(message.textContent,warning,'окончание ниже min');
  end.min=to;start.min=to;start.fire('input');assert.equal(message.textContent,warning,'начало ниже min');
  start.min=before;start.max=before;start.fire('change');assert.equal(message.textContent,warning,'начало выше max');
  start.max=from;end.max=to;start.fire('input');
  assert.equal(message.textContent,'');
  assert.deepEqual([start.value,end.value],[from,to]);
  message.textContent='Другое сообщение.';end.fire('change');
  assert.equal(message.textContent,'Другое сообщение.');
 });
}
