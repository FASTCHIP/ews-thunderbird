'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['planner-ui','meetings'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const owner='a@example.invalid',otherOwner='b@example.invalid';
const dateFields=['meetingStartDate','meetingEndDate'];
const timeFields=['start','end'];
const dates=['2030-02-05','2030-02-08'];
const recurrenceFields=['recPattern','recInterval','recDayOfMonth','recEndKind','recCount','recEndDate',
  'recMonday','recTuesday','recWednesday','recThursday','recFriday','recSaturday','recSunday'];

async function harness(){
  function element(){
    return {value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},
      append(){},replaceChildren(){},setAttribute(){},removeAttribute(){},
      addEventListener(name,fn){
        const prior=this['on'+name];
        this['on'+name]=prior?e=>{prior(e);return fn(e);}:fn;
      }};
  }
  const has=(attrs,name)=>new RegExp(`\\s${name}(?:\\s|=|$)`).test(attrs);
  const elements=new Map([...html.matchAll(/<([a-z][\w-]*)\b([^>]*?\sid="([^"]+)"[^>]*)>/g)].map(([,tag,attrs,id])=>{
    const el={...element(),tag,hidden:has(attrs,'hidden'),disabled:has(attrs,'disabled'),
      value:attrs.match(/\svalue="([^"]*)"/)?.[1]??''};
    if(has(attrs,'required'))el.reportValidity=()=>el.disabled||!!el.value;
    return [id,el];
  }));
  const $=id=>elements.get(id)??null;
  const formMarkup=html.match(/<form id="newForm"[^>]*>([\s\S]*?)<\/form>/)[1];
  $('newForm').elements=[...formMarkup.matchAll(/<(?:input|select|textarea)\b[^>]*?\sid="([^"]+)"/g)].map(([,id])=>$(id));
  const document={getElementById:$,createElement:element,querySelectorAll(selector){
    const tags=selector==='button'?['button']:['input','select','textarea'];
    return [...elements.values()].filter(el=>tags.includes(el.tag));
  }};
  const calls=[];
  const api=new Proxy({inspect:()=>({calendars:[owner,otherOwner].map(key=>({key,mail:key}))})},
    {get(target,name){return async(...args)=>{
      calls.push(name);
      assert.equal(typeof target[name],'function',`Неожиданный вызов API: ${String(name)}`);
      return target[name](...args);
    };}});
  let now=new Date(2030,0,15,9,30).getTime();
  class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}}
  $('owner').value=owner;
  const ctx=vm.createContext({Date:Clock,document,location:{hash:''},browser:{ewsReader:api},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  for(const script of scripts)script.runInContext(ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.splice(0),['inspect']);
  assert.equal($('newForm').hidden,false);
  assert.equal($('status').textContent,'');
  const fill=(ids,values)=>ids.forEach((id,i)=>{$(id).value=values[i];});
  return {$,calls,fill,values:ids=>ids.map(id=>$(id).value),
    allDay(checked){$('allDay').checked=checked;$('allDay').onchange();},
    selectPattern(pattern){$('recPattern').value=pattern;$('recPattern').onchange();},
    advanceHour(){now=new Date(2030,0,15,10,30).getTime();},
    async switchBack(){
      await $('tabPersonal').onclick();
      assert.equal($('personalForm').hidden,false);
      assert.equal($('newForm').hidden,true);
      await $('tabNew').onclick();
      assert.equal($('personalForm').hidden,true);
      assert.equal($('newForm').hidden,false);
      assert.deepEqual(calls,[]);
    },
    submit:()=>$('newForm').onsubmit({preventDefault(){}})
  };
}

const assertRecurrenceDisabled=(h,expected)=>assert.deepEqual(
  Object.fromEntries(recurrenceFields.map(id=>[id,h.$(id).disabled])),
  Object.fromEntries(recurrenceFields.map(id=>[id,expected])));

test('«Весь день» выключает каждое поле повтора, возврат к часам включает их',async()=>{
  const h=await harness();
  assertRecurrenceDisabled(h,false);
  h.selectPattern('Weekly');
  h.allDay(true);
  assertRecurrenceDisabled(h,true);
  assert.equal(h.$('recOptions').hidden,true);
  await h.switchBack();
  assert.equal(h.$('allDay').checked,true);
  assertRecurrenceDisabled(h,true);
  h.allDay(false);
  assertRecurrenceDisabled(h,false);
  assert.equal(h.$('recPattern').value,'Weekly');
  assert.equal(h.$('recOptions').hidden,false);
});

test('Причина видима даже без выбранного шаблона и исчезает в часовом режиме',async()=>{
  const h=await harness(),message=h.$('recMessage');
  assert.equal(h.$('recPattern').value,'');
  assert.equal(message.textContent,'');
  h.allDay(true);
  assertRecurrenceDisabled(h,true);
  assert.equal(h.$('recurrenceBlock').hidden,false);
  assert.equal(message.hidden,false);
  assert.match(message.textContent,/Повтор недоступен для встречи на весь день/);
  assert.equal(h.$('recSummary').hidden,true);
  h.allDay(false);
  assert.equal(message.textContent,'');
  assert.equal(h.$('recSummary').hidden,false);
});

test('Черновик только с календарными датами переживает переключение без вызовов API',async()=>{
  const h=await harness(),times=h.values(timeFields);
  h.allDay(true);
  h.fill(dateFields,dates);
  h.advanceHour();
  await h.switchBack();
  assert.equal(h.$('subject').value,'');
  assert.equal(h.$('recPattern').value,'');
  assert.equal(h.$('allDay').checked,true);
  assert.equal(h.$('meetingDateRow').hidden,false);
  assert.deepEqual(h.values(dateFields),dates);
  h.allDay(false);
  assert.equal(h.$('meetingTimeRow').hidden,false);
  assert.deepEqual(h.values(timeFields),times);
});

test('Нетронутая встреча не сохраняется как черновик и не требует подтверждения смены ящика',async()=>{
  const h=await harness();
  assert.deepEqual(h.values(timeFields),['2030-01-15T10:00','2030-01-15T11:00']);
  h.advanceHour();
  await h.switchBack();
  assert.deepEqual(h.values(timeFields),['2030-01-15T11:00','2030-01-15T12:00']);
  h.$('owner').value=otherOwner;
  await h.$('owner').onchange();
  assert.equal(h.$('owner').value,otherOwner);
  assert.equal(h.$('switchNotice').hidden,true);
  assert.deepEqual(h.calls,['inspect']);
});

test('Выбранный до включения «Весь день» повтор не доходит до предпросмотра',async()=>{
  const h=await harness();
  h.fill(['subject','required'],['Планёрка','guest@example.invalid']);
  h.selectPattern('Daily');
  h.allDay(true);
  h.fill(dateFields,dates);
  assert.equal(h.$('recPattern').value,'Daily');
  await h.submit();
  assert.match(h.$('recMessage').textContent,/Повтор недоступен для встречи на весь день/);
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual(h.calls,[]);
});
