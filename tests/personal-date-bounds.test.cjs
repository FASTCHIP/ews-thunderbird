'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const filename='xpi/meetings.js';
const page=new vm.Script(readFileSync(filename,'utf8'),{filename});
const html=readFileSync('xpi/meetings.html','utf8');
class Clock extends Date{constructor(...args){super(...(args.length?args:[2030,2,31,9,30]));}}

function element(attrs={}){
  const events=new Map();
  return {value:attrs.value??'',type:attrs.type??'text',min:attrs.min??'',max:attrs.max??'',
    hidden:Object.hasOwn(attrs,'hidden'),checked:false,dataset:{},textContent:'',
    append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},
    addEventListener(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},
    fire(name,props={}){
      const e={target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...props};
      for(const fn of events.get(name)??[])fn(e);
      return e;
    }};
}

async function harness(t,allDay){
  const elements=new Map(),calls=[];
  for(const [,attrs] of html.matchAll(/<[a-z][\w-]*\b([^<>]*\bid="[^"<>]+"[^<>]*)>/gi)){
    const props=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    elements.set(props.id,element(props));
  }
  const $=id=>elements.get(id)??null;
  const api=new Proxy({inspect:async()=>({calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'}]})},{
    get(target,name){return target[name]??(async()=>{calls.push(name);throw Error(`Вызов API: ${name}`);});}
  });
  page.runInNewContext({Date:Clock,document:{getElementById:$,createElement:()=>element(),querySelectorAll:()=>[]},
    location:{hash:''},browser:{ewsReader:api},RosterUI:{bind(){}},
    PlannerUI:{bind(){},clearResults(){},wallState:()=>null},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  assert.equal($('status').textContent,'');
  assert.equal($('personalForm').hidden,false);
  const start=$('pStart'),end=$('pEnd'),toggle=$('pAllDay');
  if(allDay){toggle.checked=true;toggle.fire('change');}
  const edit=(field,value)=>{field.value=value;field.fire('input');field.fire('change');};
  t.after(()=>{
    assert.deepEqual(calls,[]);
    assert.equal(toggle.checked,allDay);
    assert.deepEqual([start.type,end.type],Array(2).fill(allDay?'date':'datetime-local'));
  });
  return {start,end,edit,home:(props={altKey:true,key:'Home'})=>start.fire('keydown',props).defaultPrevented,
    values:()=>[start.value,end.value],async reopen(){await $('tabNew').onclick();await $('tabPersonal').onclick();}};
}

for(const allDay of [false,true]){
  const mode=allDay?'весь день':'по часам';
  const date=(day,time='10:00')=>`2030-${day}${allDay?'':`T${time}`}`;
  const today=date('03-31'),next=date('04-01'),later=date('04-02');
  const initialEnd=allDay?next:date('03-31','11:00');
  const nextEnd=allDay?later:date('04-01','11:00');
  const laterEnd=allDay?date('04-03'):date('04-02','11:00');

  test(`${mode}: без min/max сохраняются длительность, черновик и Alt+Home`,async t=>{
    const h=await harness(t,allDay);
    for(const field of [h.start,h.end])assert.deepEqual([field.min,field.max],['','']);
    assert.deepEqual(h.values(),[today,initialEnd]);
    h.edit(h.start,later);
    assert.deepEqual(h.values(),[later,laterEnd]);
    await h.reopen();
    for(const keys of [{key:'Home'},{altKey:true,key:'End'},{altKey:true,shiftKey:true,key:'Home'}]){
      assert.equal(h.home(keys),false);
      assert.deepEqual(h.values(),[later,laterEnd]);
    }
    assert.equal(h.home(),true);
    assert.deepEqual(h.values(),[today,initialEnd]);
    const manualEnd=date('04-03','12:00');
    h.edit(h.end,manualEnd);
    await h.reopen();
    h.edit(h.start,next);
    assert.deepEqual(h.values(),[next,allDay?date('04-04'):manualEnd]);
  });

  for(const limit of ['max','min'])test(`${mode}: перенос окончания соблюдает ${limit}`,async t=>{
    const h=await harness(t,allDay);
    const edge=limit==='max'?(allDay?later:date('04-01','10:30')):date('04-03');
    if(allDay&&limit==='max')h.edit(h.end,later);
    h.end[limit]=edge;
    h.edit(h.start,next);
    assert.deepEqual(h.values(),[next,edge]);
  });

  for(const limit of ['min','max'])test(`${mode}: Alt+Home соблюдает ${limit} начала`,async t=>{
    const h=await harness(t,allDay);
    const edge=limit==='min'?next:date('03-30');
    h.edit(h.start,later);
    h.start[limit]=edge;
    assert.equal(h.home(),true);
    assert.deepEqual(h.values(),[edge,limit==='min'?nextEnd:allDay?today:date('03-30','11:00')]);
  });

  test(`${mode}: ограниченное окончание не записывается, если оно не позже начала`,async t=>{
    const h=await harness(t,allDay);
    h.end.max=allDay?today:next;
    h.edit(h.start,next);
    assert.deepEqual(h.values(),[next,initialEnd]);
  });

  test(`${mode}: ограниченное начало не записывается, если оно не раньше окончания`,async t=>{
    const h=await harness(t,allDay);
    h.edit(h.start,later);
    h.start.min=laterEnd;
    assert.equal(h.home(),true);
    assert.deepEqual(h.values(),[later,laterEnd]);
  });

  test(`${mode}: неверные границы игнорируются`,async t=>{
    const h=await harness(t,allDay);
    h.end.max=date('02-30');
    h.edit(h.start,next);
    assert.deepEqual(h.values(),[next,nextEnd]);
    h.start.min=allDay?'2030-04-04T10:00':'2030-04-04';
    assert.equal(h.home(),true);
    assert.deepEqual(h.values(),[today,initialEnd]);
  });
}
