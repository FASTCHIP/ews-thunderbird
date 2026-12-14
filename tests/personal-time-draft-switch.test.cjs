'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const page=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const owner='a@dept.invalid',otherOwner='b@dept.invalid';
const defaults=['2030-01-15T10:00','2030-01-15T11:00'];
const nextDefaults=['2030-01-15T11:00','2030-01-15T12:00'];
const textFields=['pSubject','pBody','pLocation','pCategories','pReminder'];

async function harness(){
  const elements=new Map(),calls=[];
  function element(){
    return {value:'',type:'text',textContent:'',hidden:false,checked:false,dataset:{},
      append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},addEventListener(){}};
  }
  function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
  const fields=['pStart','pEnd'].map($);
  $('personalForm').elements=[...textFields.map($),...fields];
  $('owner').value=owner;
  let now=new Date(2030,0,15,9,30).getTime();
  class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}}
  const api=new Proxy({inspect:()=>({calendars:[owner,otherOwner].map(key=>({key,mail:key}))})},
    {get(target,name){return async(...args)=>{
      calls.push([name,...args]);
      assert.equal(typeof target[name],'function');
      return target[name](...args);
    };}});
  const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
  const PlannerUI={bind(){},clearResults(){}};
  const OrganizerUI={bind(){},reset(){},isAction:()=>false};
  page.runInNewContext({Date:Clock,document,location:{hash:''},browser:{ewsReader:api},PlannerUI,OrganizerUI,RosterUI:{bind(){}}});
  await new Promise(resolve=>setImmediate(resolve));
  await $('tabPersonal').onclick();
  assert.deepEqual(calls.splice(0),[['inspect']]);
  assert.equal($('personalForm').hidden,false);
  return {$,calls,fields,values:()=>fields.map(field=>field.value),
    advanceHour:()=>{now=new Date(2030,0,15,10,30).getTime();},
    async switchBack(){
      await $('tabNew').onclick();
      assert.equal($('newForm').hidden,false);
      assert.equal($('personalForm').hidden,true);
      await $('tabPersonal').onclick();
      assert.equal($('newForm').hidden,true);
      assert.equal($('personalForm').hidden,false);
      assert.deepEqual(calls,[]);
    }
  };
}

for(const [name,index,value,expected] of [
  ['начала',0,'2030-01-15T10:15',['2030-01-15T10:15','2030-01-15T11:00']],
  ['окончания',1,'2030-01-15T11:15',['2030-01-15T10:00','2030-01-15T11:15']]
])test(`Только время ${name} сохраняется при смене вкладки`,async()=>{
  const h=await harness();
  assert.deepEqual(h.values(),defaults);
  h.fields[index].value=value;
  await h.switchBack();
  for(const id of textFields)assert.equal(h.$(id).value,'');
  assert.equal(h.$('pAllDay').checked,false);
  assert.deepEqual(h.values(),expected);
});

test('Нетронутая форма после возврата получает актуальные значения по умолчанию',async()=>{
  const h=await harness();
  assert.deepEqual(h.values(),defaults);
  h.advanceHour();
  await h.switchBack();
  assert.deepEqual(h.values(),nextDefaults);
});

test('Нетронутая форма не предупреждает при смене ящика даже после хода часов',async()=>{
  const h=await harness();
  assert.deepEqual(h.values(),defaults);
  h.advanceHour();
  h.$('owner').value=otherOwner;
  await h.$('owner').onchange();
  assert.equal(h.$('owner').value,otherOwner);
  assert.equal(h.$('switchNotice').hidden,true);
  assert.equal(h.$('switchText').textContent,'');
  assert.deepEqual(h.values(),nextDefaults);
  assert.deepEqual(h.calls,[['inspect']]);
});
