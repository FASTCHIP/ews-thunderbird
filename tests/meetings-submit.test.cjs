// tests/meetings-submit.test.cjs — маршрутизация подтверждения встречи в xpi/meetings.js (DOM-проба)
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
function harness(){
  const els=new Map();
  function el(){return{value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  function $(id){if(!els.has(id))els.set(id,el());return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={availability:0,plannedCreate:0,meetCreate:0,meetConfirm:0};
  const preview=(key,v)=>({kind:'create',owner:key,subject:v.subject,start:v.start,end:v.end,location:v.location,recipients:[...(v.required||[]),...(v.optional||[])],resources:v.resources||[],token:'tok-1'});
  const api={inspect:async()=>({calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),availability:async(k,p)=>{calls.availability++;return{rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}},plannedCreate:async(k,v)=>{calls.plannedCreate++;return preview(k,v)},meetCreate:async(k,v)=>{calls.meetCreate++;return preview(k,v)},meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true}},refresh:async()=>{},meetList:async()=>[],meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>({}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){}};
  const OrganizerUI={bind(){},reset(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,work:fn=>fn(),tell:()=>{},setTimeout,addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const submit=()=>$('newForm').onsubmit({preventDefault(){}});
  const choose=async()=>{await $('planChoices').children[0].onclick();};
  const setup=async()=>{$('owner').value='a@dept.invalid';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';$('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';$('subject').value='Тема';await new Promise(r=>setTimeout(r,0));};
  return{$,$:$,calls,api,submit,choose,setup,planner:ctx.PlannerUI};
}
test('свежий выбор уходит в plannedCreate, письмо не отправляется',async()=>{
  const h=harness();await h.setup();await h.$('planCheck').onclick();await h.choose();h.submit();await new Promise(r=>setTimeout(r,0));
  assert.equal(h.calls.plannedCreate,1);assert.equal(h.calls.meetCreate,0);assert.equal(h.calls.meetConfirm,0);assert.equal(h.$('review').hidden,false);
});
test('после отказа повторная отправка не идёт в meetCreate',async()=>{
  const h=harness();await h.setup();h.api.plannedCreate=async()=>{throw new Error('SlotChanged')};
  await h.$('planCheck').onclick();await h.choose();h.submit();await new Promise(r=>setTimeout(r,0));
  h.submit();await new Promise(r=>setTimeout(r,0));
  assert.equal(h.calls.meetCreate,0);assert.ok(/не проверено|Проверьте занятость/i.test(h.$('status').textContent),'status: '+h.$('status').textContent);
});
test('повторный предпросмотр сам по себе не разрешает отправку',async()=>{
  const h=harness();await h.setup();h.api.plannedCreate=async()=>{throw new Error('SlotChanged')};
  await h.$('planCheck').onclick();await h.choose();h.submit();await new Promise(r=>setTimeout(r,0));
  const a0=h.calls.availability;await h.$('planCheck').onclick();assert.equal(h.calls.availability,a0+1);
  h.submit();await new Promise(r=>setTimeout(r,0));assert.equal(h.calls.meetCreate,0);
});
test('явный ручной режим показан в сводке',async()=>{
  const h=harness();await h.setup();h.api.plannedCreate=async()=>{throw new Error('SlotChanged')};
  await h.$('planCheck').onclick();await h.choose();h.submit();await new Promise(r=>setTimeout(r,0));
  const p0=h.calls.plannedCreate;await h.$('planManualTime').onclick();h.submit();await new Promise(r=>setTimeout(r,0));
  assert.equal(h.calls.meetCreate,1);assert.equal(h.calls.plannedCreate,p0);assert.equal(h.$('review').hidden,false);
  assert.ok(h.$('reviewText').textContent.includes('без проверки занятости'),'summary: '+h.$('reviewText').textContent);
});
test('изменение длительности после выбора блокирует отправку',async()=>{
  const h=harness();await h.setup();await h.$('planCheck').onclick();await h.choose();assert.ok(h.planner.guard());
  h.$('planDuration').value='90';h.$('planDuration').oninput();
  assert.equal(h.planner.guard(),null);h.submit();await new Promise(r=>setTimeout(r,0));
  assert.equal(h.calls.meetCreate,0);assert.equal(h.calls.plannedCreate,0);
});
test('смена ящика A→B→A не отправляет и не переносит проверку',async()=>{
  const h=harness();await h.setup();await h.$('planCheck').onclick();await h.choose();
  h.$('owner').value='b@dept.invalid';await h.$('owner').onchange();
  h.$('owner').value='a@dept.invalid';await h.$('owner').onchange();
  assert.equal(h.calls.plannedCreate,0);assert.equal(h.calls.meetCreate,0);assert.equal(h.planner.guard(),null);
  h.submit();await new Promise(r=>setTimeout(r,0));assert.equal(h.calls.plannedCreate,0);
});