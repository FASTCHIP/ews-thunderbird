'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const page=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const wire=vm.createContext({});
for(const name of ['core','meeting-wire']){
  const path=`xpi/${name}.js`;
  vm.runInContext(readFileSync(path,'utf8'),wire,{filename:path});
}
const owner='a@dept.invalid',subject='Личное событие',token='personal-token';

function element(attrs={},textContent=''){
  const attributes=new Map(Object.entries(attrs)),events=new Map();
  let value='';
  return {
    textContent,hidden:attributes.has('hidden'),disabled:false,checked:false,dataset:{},
    get type(){return attributes.get('type')??'text';},
    set type(type){attributes.set('type',type);this.value=value;},
    get value(){return value;},
    set value(next){
      if(this.type==='date'&&next){
        const d=new Date(`${next}T00:00:00.000Z`);
        if(!/^\d{4}-\d{2}-\d{2}$/.test(next)||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==next)next='';
      }
      if(this.type==='datetime-local'&&next&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(next))next='';
      value=next;
    },
    getAttribute:name=>attributes.get(name)??null,
    setAttribute:(name,val)=>attributes.set(name,val),
    removeAttribute:name=>attributes.delete(name),
    addEventListener:(name,fn)=>events.set(name,fn),
    fire(name){events.get(name)?.();this[`on${name}`]?.();},
    reportValidity(){return !attributes.has('required')||!!value;},
    append(){},replaceChildren(){}
  };
}

async function harness(){
  const els=new Map(),calls=[],soap=[];
  for(const [,attrs,text] of html.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>([^<]*)/gi)){
    const props=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    els.set(props.id,element(props,text));
  }
  function $(id){if(!els.has(id))els.set(id,element());return els.get(id);}
  $('personalForm').elements=['pSubject','pStart','pEnd'].map($);
  let draft;
  const api={
    inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
    personalCreate:async(key,input)=>{
      calls.push([key,structuredClone(input)]);
      draft=wire.MeetingWire.personalDraft(input);
      return {...draft,owner:key,kind:'personal',token};
    },
    meetConfirm:async value=>{
      assert.equal(value,token);
      soap.push(wire.MeetingWire.personal('cal',draft,'b'.repeat(64)));
      return {accepted:true,verified:true};
    }
  };
  const document={getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]};
  const PlannerUI={bind(){},clearResults(){},wallState:()=>null};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  page.runInNewContext({document,location:{hash:''},browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  $('pSubject').value=subject;
  const dates=(start,end)=>{$('pStart').value=start;$('pEnd').value=end;};
  const allDay=checked=>{$('pAllDay').checked=checked;$('pAllDay').fire('change');};
  return {$,calls,soap,dates,allDay,submit:()=>$('personalForm').onsubmit({preventDefault(){}}),confirm:()=>$('send').onclick()};
}

const startTime='2026-12-15T23:30',endTime='2026-12-16T08:45';
const startDay='2026-12-15',endDay='2026-12-16';
const types=h=>['pStart','pEnd'].map(id=>h.$(id).type);
const values=h=>['pStart','pEnd'].map(id=>h.$(id).value);
const descriptions=h=>['pStart','pEnd'].map(id=>h.$(id).getAttribute('aria-describedby'));
const labels=h=>['pStartLabel','pEndLabel'].map(id=>h.$(id).textContent);

test('Режим дат меняет типы, подписи и подсказку; возврат восстанавливает время',async()=>{
  const h=await harness();
  h.dates(startTime,endTime);
  assert.deepEqual(types(h),['datetime-local','datetime-local']);
  assert.deepEqual(labels(h),['Начало','Окончание']);
  assert.deepEqual(descriptions(h),[null,null]);
  assert.equal(h.$('pAllDayHint').hidden,true);
  h.allDay(true);
  assert.deepEqual(types(h),['date','date']);
  assert.deepEqual(values(h),[startDay,endDay]);
  assert.deepEqual(labels(h),['Дата начала','Дата окончания (не включается)']);
  assert.deepEqual(descriptions(h),['pAllDayHint','pAllDayHint']);
  assert.equal(h.$('pAllDayHint').hidden,false);
  assert.equal(h.$('pAllDayHint').textContent,'Укажите даты без времени. Дата окончания не входит в событие.');
  h.dates('2026-12-25','2026-12-28');
  h.allDay(false);
  assert.deepEqual(types(h),['datetime-local','datetime-local']);
  assert.deepEqual(values(h),[startTime,endTime]);
  assert.deepEqual(labels(h),['Начало','Окончание']);
  assert.deepEqual(descriptions(h),[null,null]);
  assert.equal(h.$('pAllDayHint').hidden,true);
});

test('Черновик сохраняет выбранные даты и исходное время при смене вкладки',async()=>{
  const h=await harness();
  h.dates(startTime,endTime);
  h.allDay(true);
  h.dates('2026-12-25','2026-12-28');
  await h.$('tabNew').onclick();
  await h.$('tabPersonal').onclick();
  assert.equal(h.$('pAllDay').checked,true);
  assert.deepEqual(types(h),['date','date']);
  assert.deepEqual(values(h),['2026-12-25','2026-12-28']);
  h.allDay(false);
  assert.deepEqual(values(h),[startTime,endTime]);
});

test('API и SOAP получают UTC-полуночи календарных дат, конец не включается, повтора нет',async()=>{
  const h=await harness();
  h.dates(startTime,endTime);
  h.$('pRecPattern').value='Daily';
  h.$('pRecPattern').fire('change');
  assert.equal(h.$('pRecPattern').disabled,false);
  h.allDay(true);
  assert.equal(h.$('pRecPattern').disabled,true);
  assert.equal(h.$('pRecOptions').hidden,true);
  assert.equal(h.$('pRecMessage').textContent,'Повтор недоступен для событий на весь день.');
  h.dates(startDay,'2026-12-18');
  const start='2026-12-15T00:00:00.000Z',end='2026-12-18T00:00:00.000Z';
  await h.submit();
  assert.deepEqual(h.calls,[[owner,{subject,body:'',location:'',start,end,allDay:true,busy:'Busy',sensitivity:'Normal',categories:[]}]]);
  assert.equal(h.$('status').textContent,'');
  assert.equal(h.$('reviewText').textContent.split('\n')[4],'Весь день: 2026-12-15 — 2026-12-17');
  assert.deepEqual(h.soap,[]);
  await h.confirm();
  assert.equal(h.soap.length,1);
  assert.deepEqual(h.soap[0].match(/<t:(Start|End|IsAllDayEvent)>[^<]+<\/t:\1>/g),[
    `<t:Start>${start}</t:Start>`,`<t:End>${end}</t:End>`,'<t:IsAllDayEvent>true</t:IsAllDayEvent>'
  ]);
  assert.doesNotMatch(h.soap[0],/<t:Recurrence>/);
  assert.equal(h.$('pAllDay').checked,false);
  assert.deepEqual(types(h),['datetime-local','datetime-local']);
  assert.equal(h.$('pAllDayHint').hidden,true);
});

const badRange='Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.';
for(const [name,start,end,message] of [
  ['невозможная дата начала','2026-02-29',endDay,'Недопустимая дата: начало.'],
  ['время в поле окончания',startDay,endTime,'Недопустимая дата: окончание.'],
  ['одинаковые даты',startDay,startDay,badRange],
  ['обратный порядок дат',endDay,startDay,badRange]
])test(`Отказ без API и SOAP: ${name}`,async()=>{
  const h=await harness();
  h.allDay(true);
  h.dates(start,end);
  await h.submit();
  assert.equal(h.$('status').textContent,message);
  assert.equal(h.$('review').hidden,true);
  await h.confirm();
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.soap,[]);
});
