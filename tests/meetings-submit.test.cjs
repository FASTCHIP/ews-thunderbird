// tests/meetings-submit.test.cjs — маршрутизация подтверждения встречи в xpi/meetings.js (DOM-проба)
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
function harness(){
  const els=new Map();
  function el(){return{value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  const focuses=[],buttons=['previewCreate','planCheck','planManualTime','send','cancel'];
  const body=el(),document={body,activeElement:body,createElement:()=>el(),getElementById:$,
    querySelectorAll:s=>s==='button'?buttons.map($):s==='#controls input,#controls select,#controls textarea'?[$('subject')]:[]};
  function $(id){
    if(els.has(id))return els.get(id);
    const node=el();els.set(id,node);node.id=id;
    if(buttons.includes(id)){
      let disabled=false;
      Object.defineProperty(node,'disabled',{get:()=>disabled,set(value){
        disabled=!!value;
        if(disabled&&document.activeElement===node)document.activeElement=body;
      }});
    }
    node.focus=()=>{
      focuses.push({id,unlocked:[...buttons,'subject'].every(k=>!$(k).disabled),
        review:!$('review').hidden&&!$('reviewText').hidden,form:!$('controls').hidden&&!$('newForm').hidden,
        summary:$('reviewText').textContent});
      if(!node.disabled)document.activeElement=node;
    };
    return node;
  }
  // При Enter поле сохраняет фокус даже во время блокировки, в отличие от кнопки.
  const form=$('newForm');form.contains=node=>[form,$('subject'),$('previewCreate')].includes(node);
  const calls={availability:0,plannedCreate:0,meetCreate:0,meetConfirm:0};
  const owners={availability:[],plannedCreate:[],meetCreate:[]};
  const preview=(key,v)=>({kind:'create',owner:key,subject:v.subject,start:v.start,end:v.end,location:v.location,recipients:[...(v.required||[]),...(v.optional||[])],resources:v.resources||[],token:'tok-1'});
  const api={inspect:async()=>({calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),
    availability:async(k,p)=>{calls.availability++;owners.availability.push(k);return{rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}},
    plannedCreate:async(k,v)=>{calls.plannedCreate++;owners.plannedCreate.push(k);return preview(k,v)},
    meetCreate:async(k,v)=>{calls.meetCreate++;owners.meetCreate.push(k);return preview(k,v)},
    meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true}},refresh:async()=>{},meetList:async()=>[],meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>({}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){}};
  const OrganizerUI={bind(){},reset(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,work:fn=>fn(),tell:()=>{},setTimeout,addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  const ready=vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const submit=()=>form.onsubmit({target:form,currentTarget:form,submitter:$('previewCreate'),preventDefault(){}});
  const choose=async()=>{await $('planChoices').children[0].onclick();};
  const setup=async()=>{await ready;$('owner').value='a@dept.invalid';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';$('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';$('subject').value='Тема';};
  return{$,calls,owners,api,submit,choose,setup,document,focuses,planner:ctx.PlannerUI};
}
async function focusDraft(planned){
  const h=harness(),{$}=h;await h.setup();
  $('recPattern').value='Daily';$('recInterval').value='2';$('recEndKind').value='count';$('recCount').value='4';
  if(planned){await $('planCheck').onclick();await h.choose();assert.ok(h.planner.guard());}
  h.document.activeElement=$(planned?'subject':'previewCreate');
  h.focuses.length=0;
  return h;
}
function previewOnly(h,planned){
  assert.deepEqual(h.calls,{availability:planned?1:0,plannedCreate:planned?1:0,meetCreate:planned?0:1,meetConfirm:0});
}
for(const planned of [false,true]){
  test((planned?'Enter в поле после выбора времени':'Щелчок при ручном вводе')+': фокус на готовой сводке, затем на проверке',async()=>{
    const h=await focusDraft(planned),{$,document,focuses}=h;
    const result=h.submit();
    assert.equal(document.activeElement,planned?$('subject'):document.body);
    await result;previewOnly(h,planned);
    const summary=$('reviewText').textContent;
    assert.match(summary,/Тема: Тема\n/);assert.match(summary,/\nПовтор: каждые 2 дн\.; число встреч: 4$/);
    const active=document.activeElement,focusCount=focuses.length;
    document.activeElement=$('cancel');await $('cancel').onclick();previewOnly(h,planned);
    assert.deepEqual(focuses.map(f=>f.id),['reviewHeading','previewCreate']);
    assert.equal(focusCount,1);assert.equal(active,$('reviewHeading'));
    assert.deepEqual(focuses[0],{id:'reviewHeading',unlocked:true,review:true,form:false,summary});
    assert.equal(focuses[1].form,true);assert.equal(focuses[1].review,false);assert.equal(focuses[1].unlocked,true);
    assert.equal($('review').hidden,true);assert.equal($('previewCreate').disabled,false);
    assert.equal(document.activeElement,$('previewCreate'));
  });
}
test('поздняя сводка не забирает фокус после ухода с формы',async()=>{
  const h=await focusDraft(false),{$,document,focuses}=h;
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const create=h.api.meetCreate;
  h.api.meetCreate=async(...args)=>{const response=create(...args);await gate;return response;};
  const result=h.submit();previewOnly(h,false);
  assert.equal($('previewCreate').disabled,true);assert.equal(document.activeElement,document.body);
  assert.equal($('review').hidden,true);
  document.activeElement=$('outside');release();await result;
  previewOnly(h,false);assert.equal($('review').hidden,false);assert.equal($('previewCreate').disabled,false);
  assert.deepEqual(focuses,[]);assert.equal(document.activeElement,$('outside'));
});
test('отказ plannedCreate не переводит фокус',async()=>{
  const h=await focusDraft(true),{$}=h,create=h.api.plannedCreate;
  h.api.plannedCreate=async(...args)=>{await create(...args);throw Error('SlotChanged');};
  await h.submit();previewOnly(h,true);
  assert.match($('status').textContent,/SlotChanged/);assert.equal($('review').hidden,true);
  assert.deepEqual(h.focuses,[]);assert.equal(h.document.activeElement,$('subject'));
});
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
const A='a@dept.invalid',B='b@dept.invalid',day='2030-01-15';
const draftA=['Встреча A','ivan@dept.invalid',day+'T11:00',day+'T12:00'];
const fields=$=>['subject','required','start','end'].map(id=>$(id).value);
function input($,id,value){$(id).value=value;$(id).oninput?.();}
async function switchDraft($,from,to){
  const before=fields($);
  assert.equal($('owner').value,from);assert.equal($('switchNotice').hidden,true);
  $('owner').value=to;await $('owner').onchange();
  assert.equal($('switchNotice').hidden,false);assert.ok($('switchText').textContent);
  assert.equal($('owner').value,from);assert.deepEqual(fields($),before);
  await $('switchConfirm').onclick();
  assert.equal($('owner').value,to);assert.equal($('switchNotice').hidden,true);
  assert.equal($('switchText').textContent,'');assert.equal($('review').hidden,true);
}
async function checkTime(h,from,until,owners){
  const {$}=h;
  for(const [id,value] of Object.entries({planDate:day,planFrom:from,planUntil:until,planDuration:'60'})){
    if(String($(id).value)!==value)input($,id,value);
  }
  await $('planCheck').onclick();
  assert.deepEqual(h.owners.availability,owners);
  assert.equal($('planChoices').children.length,1);assert.equal(h.planner.guard(),null);
}
function planState({$,planner}){
  return {gate:!$('planTimeGate').hidden,stale:planner.stale(),manual:planner.manual(),guard:planner.guard()};
}
const blocked={gate:true,stale:true,manual:false,guard:null};
function noPreview(h){
  assert.deepEqual(h.owners.meetCreate,[],'meetCreate');assert.deepEqual(h.owners.plannedCreate,[],'plannedCreate');
  assert.equal(h.calls.plannedCreate,0);assert.equal(h.calls.meetCreate,0);assert.equal(h.calls.meetConfirm,0);
  assert.equal(h.$('review').hidden,true);
}
async function openB(){
  const h=harness(),{$}=h;
  await new Promise(r=>setTimeout(r,0));
  $('owner').value=A;await $('owner').onchange();
  const defaults=fields($).slice(2);
  input($,'subject',draftA[0]);input($,'required',draftA[1]);
  input($,'start',day+'T09:00');input($,'end',day+'T10:00');
  await checkTime(h,'11:00','12:00',[A]);await h.choose();
  assert.ok(h.planner.guard());assert.deepEqual(fields($),draftA);
  await switchDraft($,A,B);
  assert.deepEqual(fields($),['','',...defaults]);noPreview(h);
  return h;
}
test('чистый B не наследует выбор, предупреждение или ручной режим A',async()=>{
  const h=await openB();
  assert.deepEqual(planState(h),{gate:false,stale:false,manual:false,guard:null});
});
async function useManual(h){
  const {$}=h;
  assert.equal($('planTimeGate').hidden,false);assert.equal($('planManualTime').hidden,false);
  assert.equal($('planManualTime').disabled,false);await $('planManualTime').onclick();
  assert.deepEqual(planState(h),{gate:false,stale:false,manual:true,guard:null});
}
async function refused(h){
  h.$('status').textContent='';await h.submit();
  noPreview(h);assert.match(h.$('status').textContent,/не проверено|Проверьте занятость/i);
  assert.deepEqual(planState(h),blocked);
}
for(const ownChoice of [false,true]){
  test('смена ящика A→B→A не отправляет и не переносит проверку: '+(ownChoice?'собственный ручной режим B':'пустой план B'),async()=>{
    const h=await openB(),{$}=h;
    if(ownChoice){
      input($,'subject','Встреча B');input($,'required','petr@dept.invalid');
      await checkTime(h,'14:00','15:00',[A,B]);await h.choose();
      assert.deepEqual(fields($),['Встреча B','petr@dept.invalid',day+'T14:00',day+'T15:00']);
      assert.ok(h.planner.guard());assert.equal(h.planner.stale(),false);
      assert.equal($('planTimeGate').hidden,true);assert.equal(h.planner.manual(),false);
      input($,'planDuration','90');assert.deepEqual(planState(h),blocked);
      await useManual(h);
    }else{
      // Если A оставил кнопку в B, воспроизводим обход до проверки возврата.
      if(!$('planTimeGate').hidden&&!$('planManualTime').hidden)await useManual(h);
      input($,'subject','Черновик B');
    }
    await switchDraft($,B,A);assert.deepEqual(fields($),draftA);
    noPreview(h);assert.equal(h.planner.guard(),null);
    const restored=planState(h);
    await refused(h);assert.deepEqual(restored,blocked);await refused(h);
    await checkTime(h,'11:00','12:00',ownChoice?[A,B,A]:[A,A]);
    assert.deepEqual(planState(h),blocked);await refused(h);
    await h.choose();assert.ok(h.planner.guard());assert.equal(h.planner.stale(),false);
    assert.equal(h.planner.manual(),false);assert.equal($('planTimeGate').hidden,true);
    assert.deepEqual(fields($),draftA);noPreview(h);await h.submit();
    assert.deepEqual(h.owners.plannedCreate,[A]);assert.deepEqual(h.owners.meetCreate,[]);
    assert.equal(h.calls.plannedCreate,1);assert.equal(h.calls.meetCreate,0);assert.equal(h.calls.meetConfirm,0);
    assert.equal($('review').hidden,false);
  });
}
