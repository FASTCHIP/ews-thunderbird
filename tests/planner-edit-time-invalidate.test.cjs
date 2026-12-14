'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const files=['roster-ui','planner-ui','organizer-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 let source=readFileSync(filename,'utf8');
 if(name==='organizer-ui'&&process.env.MUTATE_EDIT_TIME_RESET==='1'){
  // Мутация только в копии строки для vm, без изменения файлов приложения.
  const reset="for(const id of ['orgStart','orgEnd'])$(id)?.addEventListener('input',()=>PlannerUI.invalidate());";
  assert.equal(source.split(reset).length,2,'Однозначное место мутации сброса времени');
  source=source.replace(reset,'');
 }
 return {filename,source};
});
const [owner,attendee,added]=['owner','attendee','added'].map(name=>`${name}@example.invalid`);
const day='2030-07-01',wall=time=>`${day}T${time}`,iso=value=>new Date(value).toISOString();
const meeting={id:'meeting',stamp:'version',owner,subject:'Встреча',location:'',
 start:iso(wall('09:00')),end:iso(wall('10:00')),canChange:true,canCancel:true,complete:true,
 att:[{email:attendee,role:'Required'}]};
const series={...meeting,id:'series',kind:'seriesReadOnly',startLocal:wall('09:00'),endLocal:wall('10:00'),startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:day}},exceptions:{modified:0,deleted:0},
 roster:{required:[attendee],addresses:[attendee],resources:[]}};
const descendants=node=>node.children.flatMap(child=>[child,...descendants(child)]);
const formEvent={preventDefault(){}};

async function setup(pending){
 const elements=new Map(),calls=[];
 const document={createElement:el,getElementById:$,querySelectorAll:selector=>selector==='button'
  ?[...new Set([...elements.values()].flatMap(node=>[node,...descendants(node)]))].filter(node=>node.tag==='button'):[]};
 function el(tag){
  const listeners=new Map(),attrs=new Map();
  return {tag,children:[],dataset:{},value:'',textContent:'',checked:false,hidden:false,
   classList:{toggle(){}},append(...nodes){
    for(const node of nodes){node.parentElement?.children.splice(node.parentElement.children.indexOf(node),1);
     node.parentElement=this;this.children.push(node);}
   },replaceChildren(){for(const node of this.children)node.parentElement=null;this.children=[];},
   setAttribute(key,value){attrs.set(key,String(value));},getAttribute:key=>attrs.get(key)??null,
   removeAttribute:key=>attrs.delete(key),addEventListener(name,fn){
    if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);
   },async fire(name,event){
    for(const fn of listeners.get(name)||[])await fn(event);
    return this['on'+name]?.(event);
   },querySelectorAll(selector){
    const match={'button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,'[data-slot]':n=>'slot' in n.dataset}[selector];
    return match?descendants(this).filter(match):[];
   },contains(node){return descendants(this).includes(node);},focus(){document.activeElement=this;},scrollIntoView(){},reset(){}
  };
 }
 function $(id){if(!elements.has(id))elements.set(id,el(id));return elements.get(id);}
 for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
 $('switchNotice').hidden=true;$('switchConfirm').textContent='Переключить и сохранить черновик';
 $('plannerHome').append($('plannerPanel'));
 const create=(key,v)=>({kind:'create',owner:key,...v,recipients:v.required,token:'create'});
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),orgInspect:(_key,id)=>id===series.id?series:meeting,
  availability:(_key,p)=>({start:p.start,count:8,rows:[{email:owner,role:'Organizer',slots:'00000000'}],
   choices:[{index:0,start:p.start,end:new Date(Date.parse(p.start)+p.duration*60000).toISOString(),optionalConflicts:[]}]}),
  plannedCreate:create,meetCreate:create,
  orgPreview:(_key,_id,_stamp,kind,v)=>({kind,owner,old:meeting,...v,token:'edit',recipients:[attendee],resources:[]}),
  meetConfirm:()=>({accepted:true,verified:true}),refresh:()=>({}),occPending:()=>[],
  orgList:()=>({items:[{id:series.id,title:'Серия',start:series.start,startTz:series.startTz,type:'RecurringMaster'},
   {id:meeting.id,title:meeting.subject,start:meeting.start,type:'Single'}],pending:[]}),
  orgMasterRosterPreview:()=>({token:'series-edit',audience:{mode:'SendToAllAndSaveCopy',
   added:[added],removed:[],updates:[attendee],silent:[],moved:[]}}),
  orgMasterConfirm:()=>({verified:true})
 };
 if(pending){
  const list=methods.orgList,occ=pending.kind==='occChange';
  let recovered=false;
  methods.orgList=()=>({...list(),pending:!occ&&!recovered?[pending]:[]});
  methods.occPending=()=>occ&&!recovered?[pending]:[];
  methods.orgRecover=()=>{recovered=true;return {kind:pending.kind,verified:true};};
  methods.occRecover=()=>{recovered=true;return {applied:true};};
 }
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const {filename,source} of files)vm.runInContext(source,ctx,{filename});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 $('start').value=wall('09:00');$('end').value=wall('10:00');
 $('subject').value=meeting.subject;$('required').value=attendee;
 const ui=ctx.PlannerUI,click=id=>$(id).fire('click'),submit=()=> $('newForm').fire('submit',formEvent);
 async function open(id){$('orgEvent').value=id;await ctx.OrganizerUI.open();}
 async function check(from,until){
  for(const [id,value] of Object.entries({planDate:day,planFrom:from,planUntil:until,planDuration:'60'}))$(id).value=value;
  const at=calls.length;await click('planCheck');
  assert.equal(calls.length,at+1);
  const [name,key,p]=calls[at];
  assert.deepEqual([name,key,p.start,p.end,p.duration,p.required],['availability',owner,iso(wall(from)),iso(wall(until)),60,[attendee]]);
 }
 async function pick(){
  const choice=$('planChoices').children[0];assert.ok(choice,$('status').textContent);await choice.fire('click');
  assert.deepEqual(structuredClone(ui.guard()?.spec),calls.at(-1)[2]);
  assert.equal(choice.getAttribute('aria-pressed'),'true');assert.equal($('planSelection').hidden,false);
 }
 function cleared(){
  assert.equal(ui.guard(),null,'Подтверждённый слот должен быть сброшен');
  assert.equal(ui.manual(),false);assert.equal($('planSelection').hidden,true);assert.equal($('planSelection').textContent,'');
  assert.deepEqual($('timeline').children,[]);assert.deepEqual($('planChoices').children,[]);
 }
 async function blocked(preview){
  const at=calls.length;await preview();
  assert.match($('status').textContent,/время больше не проверено/iu);
  assert.equal($('review').hidden,true);await click('send');assert.deepEqual(calls.slice(at),[]);
 }
 return {$,ui,calls,click,submit,open,check,pick,cleared,blocked};
}

for(const edit of [false,true])for(const startField of [true,false]){
 const [start,end]=edit?['orgStart','orgEnd']:['start','end'],id=startField?start:end;
 test(`${edit?'Правка':'Создание'}: ручной ввод в ${id} отзывает проверенное время`,async()=>{
  const {$,ui,calls,click,submit,open,check,pick,cleared,blocked}=await setup();
  if(edit)await open(meeting.id); // OrganizerUI.open вызывает setEdit с контекстом встречи.
  assert.equal($('plannerPanel').parentElement,$(edit?'orgPlannerHost':'plannerHome'));
  const preview=edit?()=>click('orgChange'):submit;
  await check('11:00','13:00');await pick();
  assert.deepEqual([$(start).value,$(end).value],[wall('11:00'),wall('12:00')]);
  const revised=wall(startField?'10:45':'12:15');$(id).value=revised;await $(id).fire('input');
  cleared();assert.equal($(id).value,revised);
  assert.equal($(edit?'rosterTimeGate':'planTimeGate').hidden,false);
  if(!edit)assert.equal(ui.stale(),true);
  await blocked(preview);
  await check('13:00','15:00');assert.equal(ui.guard(),null);await blocked(preview);

  const at=calls.length;
  await click(edit?'rosterManualTime':'planManualTime');
  assert.equal(ui.guard(),null);
  if(edit)assert.match($('status').textContent,/Будет использовано указанное время без проверки занятости/u);
  else assert.equal(ui.manual(),true);
  await preview();assert.equal($('review').hidden,false);assert.equal(calls.length,at+1);
  const call=calls[at],payload=edit?call[5]:call[2];
  assert.equal(call[0],edit?'orgPreview':'meetCreate');
  if(edit)assert.deepEqual(call[6],{});
  const warning='Время выбрано вручную без проверки занятости.';
  assert.equal($('reviewText').textContent.split('\n').filter(line=>line===warning).length,1,warning);
  assert.deepEqual([payload.start,payload.end],[iso(startField?revised:wall('11:00')),iso(startField?wall('12:00'):revised)]);
  await click('send');assert.deepEqual(calls[at+1],['meetConfirm',edit?'edit':'create']);
 });
}

test('Смена состава серии сбрасывает выбранный слот и прежнее подтверждение',async()=>{
 const {$,calls,open,check,pick,cleared,submit,blocked}=await setup();
 await open(series.id);
 const panel=$('orgDetail').children.find(n=>n.id==='orgMasterRoster');assert.ok(panel);
 const nodes=descendants(panel),control=id=>nodes.find(n=>n.id==='orgMasterRoster'+id);
 const editor=nodes.find(n=>n.tag==='textarea'),confirm=control('ConfirmBtn');
 editor.value=`${attendee}\n${added}`;await editor.fire('input');
 await check('11:00','13:00');await pick();
 await control('PreviewBtn').fire('click');assert.equal(calls.at(-1)[0],'orgMasterRosterPreview');
 assert.equal(confirm.disabled,false,control('Message').textContent);
 editor.value=added;await editor.fire('input');
 cleared();assert.equal(confirm.disabled,true);assert.equal(control('Result').hidden,true);
 const at=calls.length;await confirm.fire('click');assert.deepEqual(calls.slice(at),[]);
 await blocked(submit);
});

const opened=[['inspect'],['orgList',owner],['occPending',owner],['orgInspect',owner,meeting.id]];
const newDraft={subject:'Отдельный черновик',location:'Зал А',required:added,start:wall('14:00'),end:wall('15:00')};
async function input($,id,value){$(id).value=value;await $(id).fire('input');}
async function manage(pending){
 const h=await setup(pending),{$,click,open,calls}=h;
 for(const [id,value] of Object.entries(newDraft))await input($,id,value);
 await click('tabOrg');await open(meeting.id);
 assert.deepEqual(calls,opened);assert.equal($('switchNotice').hidden,true);
 assert.equal($('orgPanel').hidden,false);assert.equal($('newForm').hidden,true);
 assert.equal($('orgEdit').hidden,false);assert.equal($('orgSubject').value,meeting.subject);
 return h;
}
function editing($){
 return {fields:['orgSubject','orgLocation','orgStart','orgEnd','orgReason','rosterEmail'].map(id=>$(id).value),
  members:$('rosterMembers').children.map(n=>[n.dataset.email,n.dataset.role])};
}
function returned({$,calls,ui,cleared},trace){
 assert.equal($('switchNotice').hidden,true);assert.equal($('orgPanel').hidden,true);
 assert.equal($('newForm').hidden,false);assert.equal($('orgDetail').hidden,true);
 assert.equal($('plannerPanel').parentElement,$('plannerHome'));cleared();assert.equal(ui.stale(),false);
 for(const [id,value] of Object.entries(newDraft))assert.equal($(id).value,value,id);
 assert.equal($('review').hidden,true);assert.deepEqual(calls,trace);
}
async function stayThenDiscard(h,trace=opened){
 const {$,click,calls,ui}=h,before=editing($),guard=structuredClone(ui.guard());
 function retained(){
  assert.equal($('orgPanel').hidden,false);assert.equal($('newForm').hidden,true);
  assert.equal($('orgDetail').hidden,false);assert.equal($('orgEdit').hidden,false);
  assert.deepEqual(editing($),before);assert.deepEqual(structuredClone(ui.guard()),guard);
  if(guard)assert.equal($('planSelection').hidden,false);
  assert.equal($('review').hidden,true);assert.deepEqual(calls,trace);
 }
 async function request(){
  await click('tabNew');
  assert.equal($('switchNotice').hidden,false,'До смены вкладки нужно подтвердить потерю правок');
  retained();assert.match($('switchText').textContent,/\S/u);
  const label=$('switchConfirm').textContent;
  assert.match(label,/отбросить|сбросить|удалить|потерять|без сохранения|не сохранять|отказаться от|отменить (?:правки|изменения)/iu);
  assert.doesNotMatch(label,/и сохранить черновик/iu);
 }
 await request();await click('switchStay');assert.equal($('switchNotice').hidden,true);retained();
 await request();await click('switchConfirm');returned(h,trace);
}

for(const [id,value] of Object.entries({orgSubject:'Другая тема',orgLocation:'Зал Б',orgStart:wall('09:15'),
 orgEnd:wall('10:15'),orgReason:'Перенос',rosterEmail:added})){
 test(`Управление: остаться и затем явно отбросить ввод в ${id}`,async()=>{
  const h=await manage(),{$}=h;
  if(id==='orgReason')$('orgCancelBox').open=true;
  assert.notEqual($(id).value,value);await input($,id,value);assert.equal($(id).value,value);
  await stayThenDiscard(h);
 });
}
test('Управление: остаться и затем отбросить изменение состава',async()=>{
 const h=await manage(),{$,click}=h;
 await input($,'rosterEmail',added);await click('rosterAdd');
 assert.equal($('rosterEmail').value,'');assert.deepEqual(editing($).members,[[attendee,'Required'],[added,'Required']]);
 await stayThenDiscard(h);
});
test('Управление: проверенный слот сохраняется при отказе от перехода, но не переносится в создание',async()=>{
 const h=await manage(),{$,check,pick}=h;
 await check('11:00','13:00');await pick();
 assert.deepEqual([$('orgStart').value,$('orgEnd').value],[wall('11:00'),wall('12:00')]);
 const trace=[...opened,['availability',owner,{start:iso(wall('11:00')),end:iso(wall('13:00')),duration:60,
  required:[attendee],optional:[],resources:[],rooms:[],includeOptional:false}]];
 assert.deepEqual(h.calls,trace);await stayThenDiscard(h,trace);
});
for(const revert of [false,true])test(`Управление: выход без предупреждения ${revert?'после возврата исходной темы':'без правок'}`,async()=>{
 const h=await manage(),{$,click}=h;
 if(revert){await input($,'orgSubject','Временная тема');await input($,'orgSubject',meeting.subject);}
 await click('tabNew');returned(h,opened);
});
test('Повторный щелчок по активной вкладке управления не теряет правки',async()=>{
 const {$,click,calls}=await manage();await input($,'orgSubject','Новая тема');
 const before=editing($);await click('tabOrg');
 assert.equal($('orgPanel').hidden,false);assert.equal($('orgDetail').hidden,false,'Карточка должна остаться открытой');
 assert.equal($('orgEdit').hidden,false);assert.deepEqual(editing($),before);assert.deepEqual(calls,opened);
});

for(const kind of ['change','masterChange','occChange']){
 test(`Управление: проверка ${kind} требует согласия на потерю выбранного времени`,async()=>{
  const occ=kind==='occChange',id=`pending-${kind}`;
  const pending={kind,id,title:'Другая встреча',...(occ?{index:4,date:day}:{start:meeting.start})};
  const {$,click,check,pick,ui,calls,cleared}=await manage(pending);
  assert.deepEqual(editing($).fields.slice(2,4),[wall('09:00'),wall('10:00')]);
  await check('11:00','13:00');await pick();
  const before=editing($),guard=structuredClone(ui.guard()),trace=structuredClone(calls);
  const selection=$('planSelection').textContent;
  assert.deepEqual(before.fields.slice(2,4),[wall('11:00'),wall('12:00')]);
  assert.ok(guard);assert.match(selection,/\S/u);
  function retained(notice){
   assert.equal($('switchNotice').hidden,!notice,`${kind}: ожидалось предупреждение=${notice}; вызовы после выбора: ${JSON.stringify(calls.slice(trace.length))}`);
   assert.deepEqual(calls,trace);assert.deepEqual(editing($),before);
   assert.equal($('orgEvent').value,meeting.id);assert.equal($('owner').value,owner);
   for(const key of ['orgPanel','orgDetail','orgEdit','planSelection'])assert.equal($(key).hidden,false,key);
   assert.deepEqual(structuredClone(ui.guard()),guard);
   assert.equal($('planSelection').textContent,selection);
   assert.equal($('planChoices').children[0].getAttribute('aria-pressed'),'true');
  }
  async function request(){
   const buttons=descendants($('orgPending')).filter(n=>n.tag==='button'&&/^Проверить/u.test(n.textContent));
   assert.equal(buttons.length,1);
   const [button]=buttons;assert.ok(!button.disabled);
   for(let node=button;node;node=node.parentElement)assert.equal(node.hidden,false);
   await button.fire('click');retained(true);
   assert.match($('switchText').textContent,/\S/u);
   assert.match($('switchConfirm').textContent,/(?:отбросить|сбросить|отменить) (?:изменения|правки) и проверить/iu);
  }
  retained(false);await request();
  const stale=$('switchConfirm').onclick;
  await click('switchStay');retained(false);
  await stale();retained(false);
  await request();await stale();retained(true);
  await click('switchConfirm');
  const recover=occ?['occRecover',owner,id,4,day]:['orgRecover',owner,id];
  assert.deepEqual(calls,[...trace,recover,['orgList',owner],['occPending',owner]]);
  assert.equal($('switchNotice').hidden,true);cleared();
 });
}

for(const [action,reads] of Object.entries({orgLoad:[['orgInspect',owner,meeting.id]],
 orgRefresh:[['refresh',owner],['orgList',owner],['occPending',owner]]})){
 function completed({$,calls,cleared},trace){
  assert.deepEqual(calls,[...trace,...reads]);assert.equal($('switchNotice').hidden,true);
  assert.equal($('orgPanel').hidden,false);assert.equal($('review').hidden,true);cleared();
  assert.deepEqual($('orgEvent').children.map(o=>o.value),[series.id,meeting.id]);
  assert.equal($('orgDetail').hidden,action==='orgRefresh');
  if(action==='orgLoad'){
   assert.equal($('orgEdit').hidden,false);assert.equal($('orgEvent').value,meeting.id);
   assert.deepEqual(editing($).fields.slice(0,4),[meeting.subject,meeting.location,wall('09:00'),wall('10:00')]);
  }
 }
 test(`Управление: ${action} требует нового согласия на потерю правок и выбранного времени`,async()=>{
  const h=await manage(),{$,click,check,pick,ui,calls}=h;
  await check('11:00','13:00');await pick();
  const guard=structuredClone(ui.guard()),trace=structuredClone(calls);
  await input($,'orgSubject','Новая тема');
  const before=editing($);
  assert.deepEqual(before.fields.slice(0,4),['Новая тема',meeting.location,wall('11:00'),wall('12:00')]);
  function retained(){
   assert.deepEqual(calls,trace);assert.equal($('owner').value,owner);
   assert.equal($('orgEvent').value,meeting.id);
   assert.deepEqual($('orgEvent').children.map(o=>o.value),[series.id,meeting.id]);
   for(const id of ['orgPanel','orgDetail','orgEdit','planSelection'])assert.equal($(id).hidden,false,id);
   assert.deepEqual(editing($),before);assert.deepEqual(structuredClone(ui.guard()),guard);
  }
  async function request(){
   await click(action);
   assert.equal($('switchNotice').hidden,false,`${action}: нужно предупредить о потере правок`);
   assert.match($('switchText').textContent,/\S/u);
   assert.match($('switchConfirm').textContent,/отбросить|сбросить|удалить|потерять|без сохранения|не сохранять|отказаться от|отменить (?:правки|изменения)/iu);
   assert.doesNotMatch($('switchConfirm').textContent,/и сохранить черновик/iu);retained();
  }
  retained();await request();await click('switchStay');assert.equal($('switchNotice').hidden,true);retained();
  await click('switchConfirm');assert.equal($('switchNotice').hidden,true);retained();
  await request();before.fields[0]='Ещё одна тема';await input($,'orgSubject',before.fields[0]);retained();
  await click('switchConfirm');assert.equal($('switchNotice').hidden,true);retained();
  await request();await click('switchConfirm');completed(h,trace);
  await click('switchConfirm');completed(h,trace);
 });
 for(const revert of [false,true])test(`Управление: ${action} без предупреждения ${revert?'после возврата темы':'без правок'}`,async()=>{
  const h=await manage(),{$,click}=h;
  if(revert){await input($,'orgSubject','Временная тема');await input($,'orgSubject',meeting.subject);}
  await click(action);completed(h,opened);
 });
}

const masterTrace=[['inspect'],['orgList',owner],['occPending',owner],['orgInspect',owner,series.id]];
const otherPending={kind:'masterChange',id:'other-series',title:'Другая серия',start:series.start};
const masterDraft={orgMasterSubject:'Новая тема серии',orgMasterLocation:'Зал Б',orgMasterAudience:'SendToNone'};
const masterEmpty={orgMasterSubject:'',orgMasterLocation:'',orgMasterAudience:''};
const masterValues=$=>Object.fromEntries(Object.keys(masterEmpty).map(id=>[id,$(id).value]));
const listReads=[['orgList',owner],['occPending',owner]];
const listed=[['inspect'],...listReads],hint=series.start.slice(0,10); // startTz — UTC.
const occInitial={occDate:hint,occStart:'',occEnd:'',occAudience:''};
const occValues=$=>Object.fromEntries(Object.keys(occInitial).map(id=>[id,$(id).value]));
const pendingOcc={kind:'occChange',id:'other-occ',index:4,date:day,title:'Другая серия'};
const occReads={orgEvent:[],tabNew:[],orgLoad:[['orgInspect',owner,series.id]],
 orgRefresh:[['refresh',owner],...listReads],
 orgPending:[['occRecover',owner,pendingOcc.id,pendingOcc.index,pendingOcc.date],...listReads]};
async function listedSeries(action){
 const h=await setup(action==='orgPending'?pendingOcc:undefined),{$,click,calls}=h,select=$('orgEvent');
 Object.defineProperty(select,'selectedOptions',{get(){return this.children.filter(o=>o.value===this.value);}});
 for(const [id,value] of Object.entries(newDraft))await input($,id,value);
 await click('tabOrg');assert.equal($('occDate').value,'');
 select.value=series.id;await select.fire('change');
 const [row]=select.selectedOptions;assert.equal(row.dataset.startTz,'UTC');
 function retained(expected,notice){
  assert.equal($('switchNotice').hidden,!notice,`${action}: ожидалось предупреждение=${notice}; вызовы: ${JSON.stringify(calls.slice(listed.length))}`);
  assert.deepEqual(calls,listed);assert.equal($('owner').value,owner);
  assert.equal(select.value,series.id);assert.equal(select.selectedOptions[0],row);
  assert.equal($('orgPanel').hidden,false);assert.equal($('newForm').hidden,true);
  assert.equal($('orgDetail').hidden,true);assert.equal($('review').hidden,true);
  assert.equal($('occBox').hidden,false);assert.equal($('occBox').open,true);
  assert.deepEqual(occValues($),expected);
 }
 async function navigate(){
  if(action==='orgEvent'){select.value=meeting.id;return select.fire('change');}
  if(action==='orgPending'){
   const buttons=descendants($('orgPending')).filter(n=>n.tag==='button'&&/^Проверить/u.test(n.textContent));
   assert.equal(buttons.length,1);assert.ok(!buttons[0].disabled);
   return buttons[0].fire('click');
  }
  return click(action);
 }
 function completed(){
  const trace=[...listed,...occReads[action]];
  assert.deepEqual(calls,trace);assert.equal($('switchNotice').hidden,true);
  assert.equal($('review').hidden,true);assert.equal($('owner').value,owner);
  const {occDate,...fields}=occValues($);
  assert.deepEqual(fields,{occStart:'',occEnd:'',occAudience:''});
  if(action==='orgEvent'||action==='tabNew')assert.equal(occDate,'');
  if(action==='tabNew')return returned(h,trace);
  assert.equal($('orgPanel').hidden,false);assert.equal($('newForm').hidden,true);
  assert.equal(select.value,action==='orgEvent'?meeting.id:series.id);
  assert.equal($('orgDetail').hidden,action!=='orgLoad');
  if(action==='orgLoad')assert.equal($('orgMasterEdit').hidden,false);
  if(action==='orgPending')assert.equal($('orgPending').children.length,0);
 }
 retained(occInitial,false);return {$,click,retained,navigate,completed};
}
for(const [action,id,value,event] of [
 ['orgEvent','occDate','2030-07-03','input'],['orgLoad','occStart',wall('11:00'),'input'],
 ['orgRefresh','occEnd',wall('12:00'),'change'],['tabNew','occAudience','SendToNone','change'],
 ['orgPending','occDate','','change']
])test(`Экземпляр до открытия карточки: ${action}, ${value?'':'очистка '}${id} — нужно новое согласие`,async()=>{
 const {$,click,retained,navigate,completed}=await listedSeries(action),draft={...occInitial,[id]:value};
 async function edit(v){$(id).value=v;await $(id).fire(event);}
 async function request(){
  await navigate();retained(draft,true);
  assert.match($('switchText').textContent,/экземпляр/iu);
  assert.match($('switchConfirm').textContent,/отбросить|сбросить|удалить|без сохранения|отменить (?:изменения|правки)/iu);
  assert.ok(!$('switchConfirm').disabled);return $('switchConfirm').onclick;
 }
 await edit(value);retained(draft,false);
 const cancelled=await request();await click('switchStay');retained(draft,false);
 await cancelled();retained(draft,false);
 const stale=await request();await edit(occInitial[id]);await edit(value);
 await stale();retained(draft,false);
 const fresh=await request();await stale();retained(draft,true);
 await click('switchConfirm');completed();await fresh();completed();
});
test('Экземпляр: автоматическая подсказка даты не мешает открыть серию',async()=>{
 const {navigate,completed}=await listedSeries('orgLoad');await navigate();completed();
});
test('Экземпляр: возврат к подсказанной дате разрешает смену строки без предупреждения',async()=>{
 const {$,retained,navigate,completed}=await listedSeries('orgEvent');
 await input($,'occDate','2030-07-03');await input($,'occDate',hint);retained(occInitial,false);
 await navigate();completed();
});

const initialRoster={required:attendee,optional:'',resources:'',notifyAll:false};
const rosterCases={
 orgLoad:[{required:`${attendee}\n${added}`}],orgRefresh:[{required:''}],
 orgEvent:[{optional:added},{optional:added,orgMasterSubject:masterDraft.orgMasterSubject}],
 tabNew:[{notifyAll:true},{notifyAll:true,orgMasterSubject:masterDraft.orgMasterSubject}],
 orgPending:[{resources:added}]
};
function rosterPanel($){return $('orgDetail').children.find(n=>n.id==='orgMasterRoster');}
function rosterControls($){
 const panel=rosterPanel($);assert.ok(panel&&!panel.hidden);
 const nodes=descendants(panel),areas=nodes.filter(n=>n.tag==='textarea');
 assert.deepEqual(areas.map(n=>n.parentElement.textContent),['Обязательные участники','Необязательные участники','Ресурсы']);
 const [required,optional,resources]=areas,notifyAll=nodes.find(n=>n.id==='orgMasterRosterNotifyAll');
 assert.equal(notifyAll.type,'checkbox');
 return {required,optional,resources,notifyAll};
}
function rosterValues($){
 const {required,optional,resources,notifyAll}=rosterControls($);
 return {required:required.value,optional:optional.value,resources:resources.value,notifyAll:notifyAll.checked};
}
async function editSeries($,field,value){
 if(field==='orgMasterSubject')return input($,field,value);
 const node=rosterControls($)[field];
 if(field==='notifyAll'){node.checked=value;await node.fire('change');}
 else{node.value=value;await node.fire('input');}
}
for(const [action,reads] of Object.entries({
 orgLoad:[['orgInspect',owner,series.id]],orgRefresh:[['refresh',owner],...listReads],
 orgEvent:[],tabNew:[],orgPending:[['orgRecover',owner,otherPending.id],...listReads]
})){
 async function startSeries(){
  const h=await setup(action==='orgPending'?otherPending:undefined),{$,click,open}=h;
  for(const [id,value] of Object.entries(newDraft))await input($,id,value);
  await click('tabOrg');await open(series.id);
  retained(h,masterEmpty,false);assert.deepEqual(rosterValues($),initialRoster);return h;
 }
 function retained({$,calls},expected,notice){
  assert.deepEqual(calls,masterTrace);assert.equal($('switchNotice').hidden,!notice);
  assert.equal($('owner').value,owner);assert.equal($('orgEvent').value,series.id);
  assert.deepEqual($('orgEvent').children.map(o=>o.value),[series.id,meeting.id]);
  for(const id of ['orgPanel','orgDetail','orgMasterEdit'])assert.equal($(id).hidden,false,id);
  for(const id of ['newForm','orgEdit','review'])assert.equal($(id).hidden,true,id);
  assert.deepEqual(masterValues($),expected);
 }
 async function navigate({$,click}){
  if(action==='orgEvent'){
   $('orgEvent').value=meeting.id;return $('orgEvent').fire('change');
  }
  if(action==='orgPending'){
   const buttons=descendants($('orgPending')).filter(n=>n.tag==='button'&&n.dataset.item===otherPending.id);
   assert.equal(buttons.length,1);const [button]=buttons;
   assert.match(button.textContent,/^Проверить/u);assert.ok(!button.disabled);
   for(let n=button;n;n=n.parentElement)assert.equal(n.hidden,false);
   return button.fire('click');
  }
  return click(action);
 }
 function completed(h){
  const {$,calls,cleared}=h,trace=[...masterTrace,...reads];
  assert.deepEqual(calls,trace);assert.equal($('owner').value,owner);
  assert.equal($('switchNotice').hidden,true);assert.equal($('review').hidden,true);
  assert.deepEqual(masterValues($),masterEmpty);assert.equal($('orgMasterConfirmBtn').hidden,true);
  assert.equal($('orgMasterEdit').hidden,action!=='orgLoad');assert.equal($('orgEdit').hidden,true);
  if(action==='orgLoad')assert.deepEqual(rosterValues($),initialRoster);
  else{
   const panel=rosterPanel($);
   if(panel){assert.equal(panel.hidden,true);assert.equal(panel.children.length,0);}
  }
  if(action==='tabNew')return returned(h,trace);
  cleared();assert.equal($('orgPanel').hidden,false);assert.equal($('newForm').hidden,true);
  assert.equal($('orgDetail').hidden,action!=='orgLoad');
  assert.deepEqual($('orgEvent').children.map(o=>o.value),[series.id,meeting.id]);
  assert.equal($('orgEvent').value,action==='orgEvent'?meeting.id:series.id);
  if(action==='orgPending')assert.equal($('orgPending').children.length,0);
 }
 function warning($){
  const text=$('switchText').textContent,label=$('switchConfirm').textContent;
  assert.match(text,/сер(?:ии|ию|ия|ией|ий)/iu);
  assert.match(text,/несохран[её]н|потер|отброс|сброс|утрач|не сохранят/iu);
  assert.match(label,/(?:отбросить|сбросить|отменить|удалить) (?:несохран[её]нные )?(?:изменения|правки)|без сохранения/iu);
  assert.doesNotMatch(label,/и сохранить черновик/iu);
  assert.doesNotMatch([text,label,$('switchStay').textContent].join(' '),/@/u);
  assert.ok(!$('switchConfirm').disabled);return $('switchConfirm').onclick;
 }
 for(const draft of rosterCases[action]){
  const name=draft.required===''?'очистка required':Object.keys(draft).join(' + ');
  test(`Состав серии: ${action}, ${name} — возврат значения не восстанавливает согласие`,async()=>{
   const h=await startSeries(),{$,click}=h;
   const {orgMasterSubject='',...changes}=draft,expected={...initialRoster,...changes};
   function check(notice){
    retained(h,{...masterEmpty,orgMasterSubject},notice);
    assert.deepEqual(rosterValues($),expected);
   }
   async function request(){
    await navigate(h);
    assert.equal($('switchNotice').hidden,false,`Нет предупреждения серии; вызовы: ${JSON.stringify(h.calls.slice(masterTrace.length))}`);
    check(true);return warning($);
   }
   for(const [field,value] of Object.entries(draft))await editSeries($,field,value);
   check(false);
   const cancelled=await request();await click('switchStay');check(false);
   await cancelled();check(false);
   for(const [field,value] of Object.entries(draft)){
    const stale=await request();
    // Даже при неизменной теме правка состава должна отозвать согласие.
    await editSeries($,field,field==='orgMasterSubject'?'Ещё одна тема':initialRoster[field]);
    await editSeries($,field,value);
    await stale();check(false);
    await request();await stale();check(true);
    await click('switchStay');check(false);
   }
   const fresh=await request();await click('switchConfirm');completed(h);
   await fresh();completed(h);
  });
 }
 test(`Состав серии: ${action} без предупреждения после возврата состава и уведомления`,async()=>{
  const h=await startSeries(),{$}=h;
  const changed={required:'',optional:added,resources:'room@example.invalid',notifyAll:true};
  for(const [field,value] of Object.entries(changed))await editSeries($,field,value);
  assert.deepEqual(rosterValues($),changed);
  for(const [field,value] of Object.entries(initialRoster))await editSeries($,field,value);
  assert.deepEqual(rosterValues($),initialRoster);retained(h,masterEmpty,false);
  await navigate(h);completed(h);
 });
 for(const field of [...Object.keys(masterDraft),'все поля']){
  test(`Серия: ${action}, ${field} — только новое согласие разрешает потерю правок`,async()=>{
   const h=await startSeries(),{$,click}=h;
   const draft=field==='все поля'?masterDraft:{[field]:masterDraft[field]};
   for(const [id,value] of Object.entries(draft))await input($,id,value);
   const expected={...masterEmpty,...draft};
   async function request(){
    await navigate(h);
    assert.equal($('switchNotice').hidden,false,`Нужно предупредить о потере правок серии; вызовы: ${JSON.stringify(h.calls.slice(masterTrace.length))}`);
    retained(h,expected,true);
    return warning($);
   }
   retained(h,expected,false);
   const cancelled=await request();await click('switchStay');retained(h,expected,false);
   await cancelled();retained(h,expected,false);
   const stale=await request();
   const id=field==='все поля'?'orgMasterSubject':field;
   expected[id]=id==='orgMasterAudience'?'SendToAllAndSaveCopy':expected[id]+' ещё';
   await input($,id,expected[id]);await stale();retained(h,expected,false);
   await request();await stale();retained(h,expected,true);
   await click('switchConfirm');completed(h);
   await click('switchConfirm');completed(h);
  });
 }
 for(const revert of [false,true])test(`Серия: ${action} без предупреждения ${revert?'после возврата всех полей':'без правок'}`,async()=>{
  const h=await startSeries(),{$}=h;
  if(revert){
   for(const [id,value] of Object.entries(masterDraft))await input($,id,value);
   retained(h,masterDraft,false);
   for(const id of Object.keys(masterEmpty))await input($,id,'');
   retained(h,masterEmpty,false);
  }
  await navigate(h);completed(h);
 });
}
