'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

process.env.TZ='UTC';
const filename='xpi/meetings.js';
const page=new vm.Script(readFileSync(filename,'utf8'),{filename});
const html=readFileSync('xpi/meetings.html','utf8');
const owner='a@dept.invalid';
const warning='Окончание не перенесено: ограничение даты не даёт сохранить длительность. Проверьте даты начала и окончания.';
class Clock extends Date{constructor(...args){super(...(args.length?args:[2030,2,31,9,30]));}}

function element(attrs={}){
  const events=new Map();
  return {value:attrs.value??'',type:attrs.type??'text',min:attrs.min??'',max:attrs.max??'',
    hidden:Object.hasOwn(attrs,'hidden'),checked:false,dataset:{},textContent:'',
    append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},
    reportValidity(){
      if(!this.value)return !Object.hasOwn(attrs,'required');
      const parse=this.type==='number'?Number:String;
      return (!this.min||parse(this.value)>=parse(this.min))&&(!this.max||parse(this.value)<=parse(this.max));
    },
    addEventListener(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},
    fire(name){for(const fn of events.get(name)??[])fn({target:this});}};
}

async function harness(allDay){
  const elements=new Map(),calls=[],writes=[];
  for(const [,attrs] of html.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>/gi)){
    const props=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    elements.set(props.id,element(props));
  }
  const $=id=>elements.get(id)??null;
  const form=$('personalForm'),markup=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
  form.elements=[...markup.matchAll(/<(?:input|select|textarea)\b[^<>]*\bid="([^"]+)"/g)].map(([,id])=>{
    const field=$(id);
    field.closest=selector=>selector==='#pRecurrenceBlock'&&id.startsWith('pRec')?$('pRecurrenceBlock'):null;
    return field;
  });
  const api=new Proxy({inspect:()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:(key,input)=>({...input,owner:key,kind:'personal',token:'preview'}),
    meetConfirm:()=>{writes.push('meetConfirm');return {accepted:true,verified:true};}
  },{get(target,name){return async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    if(!Object.hasOwn(target,name))throw Error(`Неожиданный вызов API: ${name}`);
    return target[name](...args);
  };}});
  const storage=new Proxy({},{get:(_,area)=>new Proxy({},{get:(_,method)=>async()=>{
    writes.push(`${area}.${method}`);
  }})});
  page.runInNewContext({Date:Clock,document:{getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]},
    location:{hash:''},browser:{ewsReader:api,storage},RosterUI:{bind(){}},
    PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  assert.deepEqual(calls.splice(0),[['inspect']]);
  assert.equal(form.hidden,false);
  assert.equal($('status').textContent,'');
  $('pSubject').value='Личное событие';
  if(allDay){$('pAllDay').checked=true;$('pAllDay').fire('change');}
  const start=$('pStart'),end=$('pEnd');
  return {$,start,end,calls,writes,values:()=>[start.value,end.value],edit(field,value){
    field.value=value;field.fire('input');field.fire('change');
  },submit:()=>form.onsubmit({preventDefault(){}})};
}

for(const allDay of [false,true]){
  const mode=allDay?'весь день':'по часам';
  const date=(day,time='10:00')=>`2030-${day}${allDay?'':`T${time}`}`;
  const start=date('04-02');
  test(`${mode}: невозможный перенос виден сразу, отправка проходит только после исправления`,async()=>{
    const h=await harness(allDay);
    const initialEnd=allDay?date('04-01'):date('03-31','11:00');
    assert.deepEqual(h.values(),[date('03-31'),initialEnd]);
    h.end.max=start;
    h.edit(h.start,start);
    assert.deepEqual(h.values(),[start,initialEnd]);
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.writes,[]);
    assert.equal(h.$('pMessage').textContent,warning,'Сообщение видно до отправки');
    // Повторный ввод с тем же нарушением оставляет предупреждение (обратный контроль к очистке).
    h.edit(h.start,start);
    assert.equal(h.$('pMessage').textContent,warning,'Нарушенный порядок держит предупреждение');
    assert.equal(h.end.reportValidity(),true,'Нативная проверка не обнаруживает обратный порядок');

    await h.submit();
    assert.equal(h.$('status').textContent,warning);
    assert.equal(h.$('pMessage').textContent,warning);
    assert.equal(h.$('review').hidden,true);
    assert.deepEqual(h.values(),[start,initialEnd]);
    await h.$('send').onclick();
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.writes,[]);

    // При max === start подходящего окончания нет: разрешаем более позднее значение.
    const corrected=allDay?date('04-03'):date('04-02','11:30');
    h.end.max=corrected;
    h.edit(h.end,corrected);
    assert.equal(h.$('pMessage').textContent,'','Исправленный интервал снимает предупреждение до отправки');
    await h.submit();
    const wire=value=>new Date(allDay?`${value}T00:00:00Z`:value).toISOString();
    assert.deepEqual(h.calls,[['personalCreate',owner,{subject:'Личное событие',body:'',location:'',
      start:wire(start),end:wire(corrected),allDay,busy:'Busy',sensitivity:'Normal',categories:[]}]]);
    assert.deepEqual(h.writes,[]);
    assert.equal(h.$('review').hidden,false);
    assert.equal(h.$('pMessage').textContent,'');
  });

  test(`${mode}: grid193 — перенос упирается в допустимый max без сообщения`,async()=>{
    const h=await harness(allDay);
    const cap=allDay?date('04-03'):date('04-02','10:30');
    h.end.max=cap;
    if(allDay)h.edit(h.end,date('04-02'));
    h.edit(h.start,start);
    assert.deepEqual(h.values(),[start,cap]);
    assert.equal(h.end.reportValidity(),true);
    assert.equal(h.$('pMessage').textContent,'');
    assert.equal(h.$('status').textContent,'');
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.writes,[]);
  });
}
