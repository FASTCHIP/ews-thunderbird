// tests/meetings-drafts.test.cjs — черновики по ящику и вкладке (xpi/meetings.js), DOM-проба
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
function harness(opts={}){
  const els=new Map();
  function el(id){return{value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],tBodies:[{replaceChildren(){}}],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){},reset(){if(['subject','body','location','required','optional','resources'].includes(id))this.value=''}}}
  function $(id){if(!els.has(id)){const e=el(id);if(id==='newForm')e.reset=()=>{for(const f of ['subject','body','location','required','optional','resources']){const x=els.get(f);if(x)x.value=''}};els.set(id,e)}return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:selector=>selector==='button'?['previewCreate','pPreview','send'].map($):[],getElementById:$};
  const calls={availability:0,plannedCreate:0,meetCreate:0,meetConfirm:0,meetList:0};
  const preview=(key,v)=>({kind:'create',owner:key,subject:v.subject,start:v.start,end:v.end,location:v.location,required:[...(v.required||[])],optional:[...(v.optional||[])],body:v.body||'',recipients:[...(v.required||[]),...(v.optional||[]),...(v.resources||[])],resources:v.resources||[],token:'tok-1'});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:opts.domains===undefined?['dept.invalid']:opts.domains,auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),
    availability:async(k,p)=>{calls.availability++;calls.lastCheck=[k,p.start,p.end,p.duration];return{rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}},
    plannedCreate:async(k,v)=>{calls.plannedCreate++;return preview(k,v)},meetCreate:async(k,v)=>{calls.meetCreate++;return preview(k,v)},
    meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true}},
    refresh:async()=>{},meetList:async()=>{calls.meetList++;return opts.meetList?opts.meetList():[]},meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>null,
    orgList:async()=>({items:[],pending:[]}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={calls:0,bind(){},reset(){},list:async()=>{OrganizerUI.calls++;return opts.orgList?opts.orgList():[]},isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,tell:()=>{},setTimeout,clearTimeout,addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  if(opts.clock)ctx.Date=class extends Date{
    constructor(...args){super(...(args.length?args:[opts.clock.now]));}
    static now(){return opts.clock.now;}
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const submit=()=>$('newForm').onsubmit({preventDefault(){}});
  const choose=async()=>{await $('planChoices').children[0].onclick();};
  const setup=async(owner='a@dept.invalid')=>{$('owner').value=owner;$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';$('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';await tick();};
  const fill=(o)=>{for(const [k,v] of Object.entries(o))$(k).value=v;};
  return{$,calls,api,submit,choose,setup,fill,preview,review:ctx.review,planner:ctx.PlannerUI,OrganizerUI,token:()=>vm.runInContext('pending?.token',ctx)};
}
test('A→B→A возвращает текст, участников, комнату и время и ничего не отправляет',async()=>{
  const h=harness();await h.setup();
  h.fill({subject:'Планёрка',body:'Повестка',location:'Офис',required:'ivan@dept.invalid',optional:'petr@dept.invalid',resources:'room1@dept.invalid',start:'2030-01-15T11:00',end:'2030-01-15T12:00'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();assert.equal(h.$('switchNotice').hidden,false,'нужно подтверждение при непустом черновике');
  h.$('switchConfirm').onclick();await tick();
  assert.equal(h.$('subject').value,'','B получает пустую форму');assert.equal(h.$('required').value,'');
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('subject').value,'Планёрка');assert.equal(h.$('body').value,'Повестка');assert.equal(h.$('location').value,'Офис');
  assert.equal(h.$('required').value,'ivan@dept.invalid');assert.equal(h.$('optional').value,'petr@dept.invalid');assert.equal(h.$('resources').value,'room1@dept.invalid');
  assert.equal(h.$('start').value,'2030-01-15T11:00');assert.equal(h.$('end').value,'2030-01-15T12:00');
  assert.equal(h.calls.plannedCreate+h.calls.meetCreate+h.calls.meetConfirm,0,'переключение не отправляет');
});
const A='a@dept.invalid',B='b@dept.invalid';
const defaults={busy:'Busy',sensitivity:'Normal',reminder:'',categories:''};
const feb={subject:'Встреча A',start:'2030-02-20T13:00',end:'2030-02-20T14:30'};
async function openPlan(realReset=false){
  const clock={now:new Date(2030,0,15,7,30).getTime()},h=harness({clock}),{$,calls}=h;
  if(realReset)h.OrganizerUI.reset=()=>h.planner.setEdit(null);
  $('owner').value=A;await tick();
  h.fill({...feb,planDate:'2030-02-20',planDuration:'90',planFrom:'09:00',planUntil:'18:00'});
  async function select(owner,button){
    $('owner').value=owner;await $('owner').onchange();await tick();
    assert.equal($('switchNotice').hidden,!button);
    if(button){await $(button).onclick();await tick();}
  }
  let checks=0;
  async function check(owner,{subject,start,end},duration,created=0){
    assert.deepEqual([calls.plannedCreate,calls.meetCreate,calls.meetConfirm],[0,created,created]);
    assert.equal(calls.availability,checks);
    assert.deepEqual(['owner','subject','start','end'].map(id=>$(id).value),[owner,subject,start,end]);
    const day=start.slice(0,10),iso=time=>new Date(day+'T'+time).toISOString();
    assert.equal($('plannerPanel').open,true);
    assert.deepEqual([$('planDate').value,Number($('planDuration').value)],[day,duration]);
    await $('planCheck').onclick();
    assert.equal(calls.availability,++checks);
    assert.deepEqual(calls.lastCheck,[owner,iso('09:00'),iso('18:00'),duration]);
  }
  return {...h,clock,select,check};
}
test('открытый планировщик: отмена, пустой B и возврат в A без раскрытия панели',async()=>{
  const {select,check}=await openPlan();
  await select(B,'switchStay');await check(A,feb,90);
  await select(B,'switchConfirm');await check(B,{subject:'',start:'2030-01-15T08:00',end:'2030-01-15T09:00'},60);
  await select(A);await check(A,feb,90);
});
test('планировщик: оба черновика и возврат из управления с setEdit(null)',async()=>{
  const {$,fill,select,check}=await openPlan(true);
  const march={subject:'Встреча B',start:'2030-03-12T10:00',end:'2030-03-12T10:45'};
  await select(B,'switchConfirm');fill(march);
  await select(A,'switchConfirm');await check(A,feb,90);
  await select(B,'switchConfirm');await check(B,march,45);
  await $('tabOrg').onclick();await tick();await $('tabNew').onclick();await tick();
  await check(B,march,45);
});
for(const end of ['', '2030-03-12T08:00','2030-03-12T17:15']){
  test(`планировщик не наследует длительность при окончании B «${end}»`,async()=>{
    const {fill,select,check}=await openPlan();
    const draft={subject:'Встреча B',start:'2030-03-12T09:00',end};
    await select(B,'switchConfirm');fill(draft);
    await select(A,'switchConfirm');await check(A,feb,90);
    await select(B,'switchConfirm');await check(B,draft,60);
  });
}
test('планировщик после создания берёт новый день из часов формы',async()=>{
  const {$,submit,clock,check}=await openPlan();
  await submit();await tick();clock.now=new Date(2030,0,16,10,30).getTime();
  await $('send').onclick();await tick();
  await check(A,{subject:'',start:'2030-01-16T11:00',end:'2030-01-16T12:00'},60,1);
});
test('удалённый ящик: отмена без проверки, отказ без подмены черновика и повторный выбор',async()=>{
  const {api,$,select,fill,submit,calls}=await openPlan();
  await select(B,'switchConfirm');fill({subject:'Личная встреча B',body:'Только для B'});
  await select(A,'switchConfirm');fill({body:'Правка A'});
  let checks=0;
  api.inspect=async()=>{checks++;return {calendars:[{key:A,mail:A}],writeWarning:'Только чтение'};};
  await select(B,'switchStay');assert.equal(checks,0);
  await select(B,'switchConfirm');assert.equal(checks,1);
  assert.deepEqual(['owner','subject','body'].map(id=>$(id).value),[A,feb.subject,'Правка A']);
  assert.match($('status').textContent,/ящик|календар/i);
  assert.equal($('owner').disabled,false);assert.equal($('previewCreate').disabled,true);
  await submit();await $('send').onclick();
  assert.equal(calls.meetList+calls.meetCreate+calls.plannedCreate+calls.meetConfirm,0);
  api.inspect=async()=>({calendars:[{key:B,mail:B.toUpperCase()},{key:A,mail:A}]});
  await select(B,'switchConfirm');
  assert.deepEqual(['owner','subject','body'].map(id=>$(id).value),[B,'Личная встреча B','Только для B']);
  assert.equal($('previewCreate').disabled,false);
  await select(A,'switchConfirm');assert.equal($('body').value,'Правка A');
});
test('смена адреса B при успешном возврате в A не меняет исходную привязку B',async()=>{
  const {api,$,select,fill}=await openPlan();
  await select(B,'switchConfirm');fill({subject:'Личная встреча B'});
  api.inspect=async()=>({calendars:[{key:A,mail:A},{key:B,mail:'other@dept.invalid'}]});
  await select(A,'switchConfirm');assert.equal($('subject').value,feb.subject);
  await select(B,'switchConfirm');
  assert.equal($('owner').value,A);assert.equal($('subject').value,feb.subject);
  assert.match($('status').textContent,/ящик|календар/i);
});
test('некорректная проверка не открывает входящие другого ящика и не снимает запрет записи',async()=>{
  const {$,api,calls}=harness();$('owner').value=A;await tick();
  await $('tabReply').onclick();assert.equal(calls.meetList,1);
  const b={key:B,mail:B};
  for(const seen of [{calendars:[],writeWarning:'Только чтение'},null,{}, {calendars:{}},
    {calendars:[null]},{calendars:[b,b]},{calendars:[{key:B.toUpperCase(),mail:B}]},
    {calendars:[{key:B,mail:' '}]},{calendars:[{key:B,mail:[B]}]}]){
    api.inspect=async()=>seen;$('owner').value=B;await $('owner').onchange();
    assert.equal($('owner').value,A);assert.equal(calls.meetList,1);
    assert.match($('status').textContent,/ящик|календар/i);
    assert.equal($('writeWarning').textContent,'Только чтение');assert.equal($('send').disabled,true);
  }
});
test('поздняя проверка после смены значения не снимает запрет записи',async()=>{
  const {$,api,submit,calls}=harness();$('owner').value=A;await tick();
  const calendars=[{key:A,mail:A},{key:B,mail:B}];
  api.inspect=async()=>({calendars,writeWarning:'Только чтение'});
  $('owner').value=B;await $('owner').onchange();assert.equal($('owner').value,B);
  let release;api.inspect=()=>new Promise(resolve=>{release=resolve;});
  $('owner').value=A;const switching=$('owner').onchange();
  assert.equal($('owner').disabled,true);
  $('owner').value=B;release({calendars});await switching;
  assert.equal($('owner').disabled,false);assert.equal($('owner').value,B);
  assert.equal($('writeWarning').textContent,'Только чтение');assert.equal($('previewCreate').disabled,true);
  await submit();assert.equal(calls.meetCreate,0);
});
async function metadataForm(){
  const {$,calls}=harness();
  $('owner').value=A;await tick();
  function check(owner,values=defaults,warning=false){
    assert.equal($('switchNotice').hidden,!warning,warning?'нужно предупреждение о черновике':'неожиданное предупреждение');
    assert.equal($('owner').value,owner);
    for(const [id,value] of Object.entries(values))assert.equal($(id).value,value,id);
    for(const key of ['availability','plannedCreate','meetCreate','meetConfirm'])assert.equal(calls[key],0,key);
  }
  async function select(owner){$('owner').value=owner;$('owner').onchange();await tick();}
  check(A);
  return {$,check,select};
}
for(const [field,value] of Object.entries({busy:'Free',sensitivity:'Confidential',reminder:'0',categories:'Проект, Отдел'})){
  test(`новая встреча: только ${field} — отмена, перенос между ящиками и сброс черновика`,async()=>{
    const {$,check,select}=await metadataForm();
    const draft={...defaults,[field]:value};
    $(field).value=value;
    await select(B);check(A,draft,true);
    $('switchStay').onclick();await tick();check(A,draft);
    await select(B);check(A,draft,true);
    $('switchConfirm').onclick();await tick();check(B);
    await select(A);check(A,draft);
    $(field).value=defaults[field];
    await select(B);check(B);
    await select(A);check(A);
  });
}
test('новая встреча: одни пробелы в категориях не создают черновик',async()=>{
  const {$,check,select}=await metadataForm();
  $('categories').value='   ';
  await select(B);check(B);
  await select(A);check(A);
});
test('переключение с непустым черновиком можно отменить',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Черновик A'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();assert.equal(h.$('owner').value,'a@dept.invalid','select возвращён на прежний ящик');
  assert.equal(h.$('switchNotice').hidden,false);
  h.$('switchStay').onclick();await tick();
  assert.equal(h.$('owner').value,'a@dept.invalid');assert.equal(h.$('subject').value,'Черновик A');assert.equal(h.$('switchNotice').hidden,true);
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('subject').value,'Черновик A','тот же ящик не теряет текст');
});
test('черновик привязан к вкладке: новая встреча не смешивается с «Мои встречи»',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Для новой'});
  h.$('tabOrg').onclick();await tick();
  assert.equal(h.$('subject').value,'','на вкладке управления формы новой встречи нет');
  h.$('tabNew').onclick();await tick();
  assert.equal(h.$('subject').value,'Для новой','черновик новой встречи восстановлен');
});
async function manageEdit(){
  const h=harness(),{$,api,OrganizerUI:org}=h;
  $('owner').value=A;await tick();h.fill(feb);await $('tabOrg').onclick();
  const inspect=api.inspect;
  org.edit='card:1';org.resets=0;org.inspects=0;
  org.unsavedEdit=()=>{assert.equal($('orgPanel').hidden,false);return org.edit;};
  org.reset=()=>{org.resets++;org.edit=null;};
  api.inspect=()=>{org.inspects++;return inspect();};
  return h;
}
for(const target of ['tabNew','tabPersonal','tabReply'])test(`управление → ${target}: только после явного отказа от правок`,async()=>{
  const {$,OrganizerUI:org,calls}=await manageEdit();
  await $(target).onclick();assert.equal($('switchNotice').hidden,false);
  assert.match($('switchText').textContent,/несохранённые изменения/i);
  assert.match($('switchConfirm').textContent,/отбросить изменения/i);
  assert.doesNotMatch($('switchText').textContent+$('switchConfirm').textContent,/card:1|сохранить черновик/);
  assert.deepEqual([org.resets,org.calls,org.inspects,calls.meetList],[0,1,0,0]);
  await $('switchConfirm').onclick();assert.equal($('orgPanel').hidden,true);
  assert.equal(org.resets,1);assert.equal(calls.meetList,target==='tabReply'?1:0);
  if(target==='tabNew'){
    assert.equal($('subject').value,feb.subject);
    $('owner').value=B;await $('owner').onchange();
    assert.equal($('switchConfirm').textContent,'Переключить и сохранить черновик');
  }
});
test('управление: повторный клик, отмена и старое подтверждение не сбрасывают редактор и слот',async()=>{
  const {$,OrganizerUI:org,planner}=await manageEdit();
  let clears=0;planner.clearResults=()=>{clears++;};

  await $('tabOrg').onclick();assert.equal($('switchNotice').hidden,true);
  $('owner').value=B;await $('owner').onchange();
  assert.equal($('owner').value,A);assert.equal($('switchNotice').hidden,false);
  $('switchStay').onclick();await $('switchConfirm').onclick();
  assert.equal(clears,0,'слот не сброшен');
  assert.deepEqual([org.resets,org.calls,org.inspects],[0,1,0]);assert.equal($('owner').value,A);
});
test('управление: изменённый или заново открытый редактор и другой контекст не подтверждаются',async()=>{
  const {$,OrganizerUI:org}=await manageEdit();
  for(const change of [()=>org.edit='card:1:edit',()=>org.edit='card:2',()=>$('owner').value=B]){
    $('owner').value=B;await $('owner').onchange();assert.equal($('switchNotice').hidden,false);
    change();await $('switchConfirm').onclick();
    assert.deepEqual([org.resets,org.calls,org.inspects],[0,1,0]);assert.equal($('owner').value,A);
  }
});
test('управление: правка во время проверки ящика отменяет переход',async()=>{
  const {$,OrganizerUI:org,api}=await manageEdit();
  let release;api.inspect=()=>new Promise(resolve=>{release=resolve;});
  $('owner').value=B;await $('owner').onchange();assert.equal(release,undefined);
  const switching=$('switchConfirm').onclick();org.edit='card:2';
  release({calendars:[{key:B,mail:B}],writeWarning:'Только чтение'});await switching;
  assert.equal($('owner').value,A);assert.equal(org.resets,0);assert.equal(org.calls,1);
  assert.equal($('send').disabled,true);assert.match($('status').textContent,/Редактор встречи изменился/);
});
test('управление: проверка ящика после подтверждения, откат и запрет записи',async()=>{
  const {$,OrganizerUI:org,api}=await manageEdit();
  const inspect=api.inspect;api.inspect=async()=>({calendars:[],writeWarning:'Только чтение'});
  $('owner').value=B;await $('owner').onchange();assert.equal($('owner').value,A);
  await $('switchConfirm').onclick();assert.equal($('owner').value,A);
  assert.equal($('send').disabled,true);assert.equal(org.resets,0);
  api.inspect=inspect;$('owner').value=B;await $('owner').onchange();await $('switchConfirm').onclick();
  assert.equal($('owner').value,B);assert.deepEqual([org.resets,org.calls,org.inspects],[1,2,1]);
});
test('управление без правок: скрытые поля новой встречи не требуют подтверждения',async()=>{
  const {$,OrganizerUI:org}=await manageEdit();org.edit=undefined;
  $('subject').value='Скрыто';$('owner').value=B;await $('owner').onchange();
  assert.equal($('switchNotice').hidden,true);assert.equal($('owner').value,B);
  $('owner').value=A;await $('owner').onchange();await $('tabNew').onclick();
  assert.equal($('subject').value,feb.subject);
});
test('проверенность слота не восстанавливается из черновика',async()=>{
  const h=harness({clock:{now:new Date(2030,0,15,7,30).getTime()}}),{$,calls}=h;
  $('owner').value=A;await tick();
  const times=()=>[$('start').value,$('end').value];
  const initial=times(),picked=['2030-01-15T11:00','2030-01-15T12:00'];
  h.fill({planDate:'2030-01-15',planFrom:'11:00',planUntil:'12:00',planDuration:'60'});
  await $('planCheck').onclick();await h.choose();
  assert.equal(calls.availability,1);assert.deepEqual(times(),picked);
  assert.ok(h.planner.guard(),'слот проверен');
  $('owner').value=B;$('owner').onchange();await tick();
  assert.equal($('switchNotice').hidden,false,'выбор времени требует подтверждения');
  assert.equal($('owner').value,A);assert.deepEqual(times(),picked);
  $('switchConfirm').onclick();await tick();
  assert.equal($('owner').value,B);assert.equal($('switchNotice').hidden,true);
  assert.deepEqual(times(),initial);assert.equal(h.planner.guard(),null);
  $('owner').value=A;$('owner').onchange();await tick();
  assert.equal($('owner').value,A);assert.equal($('switchNotice').hidden,true);
  assert.deepEqual(times(),picked);
  assert.equal(h.planner.guard(),null);assert.equal(h.$('review').hidden,true);
  assert.equal(calls.availability,1);assert.equal(calls.plannedCreate+calls.meetCreate+calls.meetConfirm,0);
});
async function pickedDraft(empty=false){
  const h=harness({clock:{now:new Date(2030,0,15,empty?10:7,30).getTime()}}),{$}=h;
  $('owner').value=A;await tick();
  if(empty)assert.deepEqual([$('start').value,$('end').value],['2030-01-15T11:00','2030-01-15T12:00']);
  else h.fill({subject:'Планёрка',required:'ivan@dept.invalid'});
  h.fill({planDate:'2030-01-15',planFrom:'11:00',planUntil:'12:00',planDuration:'60'});
  await $('planCheck').onclick();await h.choose();assert.ok(h.planner.guard());
  return h;
}
function checkPlan(h,stale){
  const {$,planner}=h;
  assert.equal(planner.guard(),null);assert.equal(planner.manual(),false);
  assert.equal(planner.stale(),stale);assert.equal($('planTimeGate').hidden,!stale);
  if(stale)assert.match($('planMessage').textContent,/больше не проверено/);
  else assert.equal($('planMessage').textContent,'');
  assert.equal($('planChoices').children.length,0);
}
async function blocked(h){
  await h.submit();await tick();checkPlan(h,true);
  assert.equal(h.$('review').hidden,true);assert.equal(h.token(),undefined);
  assert.equal(h.calls.availability,1);assert.equal(h.calls.plannedCreate+h.calls.meetCreate+h.calls.meetConfirm,0);
}
test('выбор A переживает отмену, после перехода B чист, а решение требуется только в A',async()=>{
  const h=await pickedDraft(),{$,calls}=h;
  $('owner').value=B;$('owner').onchange();assert.equal($('switchNotice').hidden,false);
  $('switchStay').onclick();assert.equal($('owner').value,A);assert.ok(h.planner.guard());
  assert.equal(h.planner.stale(),false);
  $('owner').value=B;$('owner').onchange();await $('switchConfirm').onclick();await tick();
  assert.equal($('owner').value,B);checkPlan(h,false);
  await $('planManualTime').onclick();checkPlan(h,false); // скрытая кнопка в B не даёт согласия
  $('owner').value=A;await $('owner').onchange();await tick();
  assert.equal($('owner').value,A);assert.equal($('subject').value,'Планёрка');assert.equal($('required').value,'ivan@dept.invalid');
  assert.deepEqual([$('start').value,$('end').value],['2030-01-15T11:00','2030-01-15T12:00']);
  await blocked(h);await blocked(h);
  await $('planManualTime').onclick();await h.submit();await tick();
  assert.equal(calls.meetCreate,1);assert.equal(calls.plannedCreate,0);assert.equal(calls.meetConfirm,0);
  assert.equal(h.token(),'tok-1');assert.equal($('review').hidden,false);
  assert.match($('reviewText').textContent,/вручную без проверки занятости/);
  await $('send').onclick();await tick();assert.equal(calls.meetConfirm,1);checkPlan(h,false);
  $('tabOrg').onclick();await tick();$('tabNew').onclick();await tick();
  checkPlan(h,false);assert.equal($('subject').value,'');assert.equal(h.token(),undefined);
});
test('возврат на вкладку требует нового решения после выбора, устаревания и ручного согласия',async()=>{
  const h=await pickedDraft(),{$}=h;
  for(let i=0;i<3;i++){
    if(i===2){await $('planManualTime').onclick();assert.equal(h.planner.manual(),true);}
    $('tabOrg').onclick();await tick();checkPlan(h,false);
    $('tabNew').onclick();await tick();await blocked(h);
  }
});
test('даже один слот, совпавший с исходным временем, требует перепроверки при возврате',async()=>{
  const h=await pickedDraft(true),{$}=h;
  $('tabOrg').onclick();await tick();checkPlan(h,false);
  $('tabNew').onclick();await tick();h.fill({subject:'Совпадение',required:'ivan@dept.invalid'});
  await blocked(h);
});
test('поздний ответ прежнего контекста не попадает в список',async()=>{
  let release;const h=harness({meetList:()=>new Promise(r=>{release=r})});
  await h.setup();
  h.$('tabReply').onclick();await tick();
  assert.equal(h.$('event').children.length,0,'пока ответ не пришёл, список пуст');
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();await tick();
  release([{id:'x',start:'2030-01-15T09:00:00Z',title:'Устаревшая',organizer:'a@dept.invalid'}]);await tick();await tick();
  assert.equal(h.$('event').children.length,0,'ответ старого контекста отброшен');
});
test('сводка: обязательные, необязательные, внешние и описание отдельно',async()=>{
  const h=harness({domains:['dept.invalid']});await h.setup();
  h.fill({subject:'Сводка',body:'Текст повестки',required:'ivan@dept.invalid',optional:'anna@other.invalid',resources:'room1@dept.invalid'});
  h.submit();await tick();
  const t=h.$('reviewText').textContent;
  const lines=t.split('\n');
  assert.ok(lines.includes('Обязательные: ivan@dept.invalid'),t);
  assert.ok(lines.includes('Необязательные: anna@other.invalid'),t);
  assert.ok(lines.includes('Внешние адреса (вне доменов организации): anna@other.invalid'),t);
  assert.ok(lines.includes('Описание: Текст повестки'),t);
  assert.ok(!lines.some(l=>l.startsWith('Получатели:')),'старая общая строка получателей не дублируется');
});
const longBody='Повестка A: <план> & сроки\n'+'Подробности встречи. '.repeat(15)+'\nКонец A';
function checkReviewBody($,body){
  assert.equal($('reviewBody').hidden,!body,'видимость полного описания');
  assert.equal($('reviewBody').open,false,'полное описание свёрнуто');
  assert.equal($('reviewBodyText').textContent,body,'точный текст полного описания');
}
function checkShortReview($){
  assert.equal($('review').hidden,false);
  assert.match($('reviewText').textContent,/Описание: Кратко B/);
  assert.doesNotMatch($('reviewText').textContent,/Повестка A|Конец A|Встреча A/);
  checkReviewBody($,'');
}
test('сводка A→B→A: полное описание из API очищается и открывается заново только по запросу',async()=>{
  const {$,api,calls,fill,select,submit,token}=await openPlan();
  const draft='Текст черновика A',create=api.meetCreate,requests=[];
  api.meetCreate=async(owner,v)=>{
    requests.push([owner,v.body]);
    const result=await create(owner,v);
    return owner===A?{...result,body:longBody+' №'+requests.length}:result;
  };
  function cleared(){
    assert.equal(token(),undefined);assert.equal($('review').hidden,true);
    checkReviewBody($,'');assert.equal($('reviewText').textContent,'');
  }
  async function previewA(n){
    assert.deepEqual(['owner','subject','body'].map(id=>$(id).value),[A,feb.subject,draft]);
    await submit();await tick();
    assert.equal(calls.meetCreate,n);assert.equal($('review').hidden,false);
    checkReviewBody($,longBody+' №'+n);
  }
  fill({body:draft});await previewA(1);$('reviewBody').open=true;
  await $('cancel').onclick();cleared();
  await select(B,'switchConfirm');cleared();
  assert.equal($('owner').value,B);assert.equal($('body').value,'');
  fill({subject:'Встреча B',body:'Кратко B'});await submit();await tick();checkShortReview($);
  await $('cancel').onclick();await select(A,'switchConfirm');cleared();
  await previewA(3);
  assert.deepEqual(requests,[[A,draft],[B,'Кратко B'],[A,draft]]);
  assert.deepEqual([calls.plannedCreate,calls.meetConfirm],[0,0]);
});
test('сводка: короткое описание заменяет раскрытое длинное без сброса',async()=>{
  const {$,setup,review,preview,calls}=harness();await setup();
  review(preview(A,{...feb,body:longBody}));checkReviewBody($,longBody);
  $('reviewBody').open=true;
  review(preview(B,{...feb,subject:'Встреча B',body:'Кратко B'}));checkShortReview($);
  assert.deepEqual([calls.meetCreate,calls.plannedCreate,calls.meetConfirm],[0,0,0]);
});
test('без списка доменов внешний статус неизвестен, а не «внутренний»',async()=>{
  const h=harness({domains:[]});await h.setup();
  h.fill({subject:'Без доменов',required:'ivan@dept.invalid'});
  h.submit();await tick();
  const t=h.$('reviewText').textContent;
  assert.ok(t.split('\n').some(l=>l.startsWith('Внешние адреса: статус неизвестен')),t);
  assert.ok(!t.includes('Внешних адресов нет'),t);
});
test('после успешной отправки черновик не возвращается',async()=>{
  const clock={now:new Date(2030,0,15,7,30).getTime()},h=harness({clock});
  h.$('owner').value=A;await tick();
  assert.equal(h.$('start').value,'2030-01-15T08:00');
  h.fill({subject:'Отправлено',start:'2030-01-15T11:00',end:'2030-01-15T12:00'});
  h.submit();await tick();clock.now+=3600000;h.$('send').onclick();await tick();
  assert.equal(h.calls.meetConfirm,1);
  assert.equal(h.$('subject').value,'','форма очищена после отправки');
  assert.equal(h.$('start').value,'2030-01-15T09:00');
  assert.equal(h.$('end').value,'2030-01-15T10:00');
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('switchNotice').hidden,true);assert.equal(h.$('owner').value,B);
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('switchNotice').hidden,true);assert.equal(h.$('owner').value,A);
  assert.equal(h.$('subject').value,'','отправленный черновик не восстанавливается');
});
test('подтверждение, оставшееся от прошлой вкладки, не переживает смену вкладки',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Не терять'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();
  assert.equal(h.$('switchNotice').hidden,false);assert.ok(h.$('switchText').textContent.length>10,'текст предупреждения не пуст');
  h.$('tabOrg').onclick();await tick();
  assert.equal(h.$('switchNotice').hidden,true,'баннер снят при уходе на другую вкладку');
  assert.equal(h.$('owner').value,'a@dept.invalid','ящик не сменился');
  h.$('switchConfirm').onclick();await tick();
  assert.equal(h.$('owner').value,'a@dept.invalid','устаревшее подтверждение ничего не переключает');
  h.$('tabNew').onclick();await tick();
  assert.equal(h.$('subject').value,'Не терять','черновик на месте');
  assert.equal(h.calls.meetCreate+h.calls.plannedCreate+h.calls.meetConfirm,0);
});
test('пустой ящик не открывает подтверждение и не портит черновик',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Остаётся'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();
  assert.equal(h.$('switchNotice').hidden,false,'положительный контроль: подтверждение вообще работает');
  h.$('switchStay').onclick();await tick();
  h.$('owner').value='';h.$('owner').onchange();await tick();
  assert.equal(h.$('owner').value,'a@dept.invalid','выбор возвращён на рабочий ящик');
  assert.equal(h.$('switchNotice').hidden,true,'подтверждение для пустого ящика не показывается');
  assert.equal(h.$('subject').value,'Остаётся');
});
test('список входящих из ответа Exchange действительно попадает в #event',async()=>{
  const h=harness({meetList:()=>[{id:'x1',start:'2030-01-15T09:00:00Z',title:'Планёрка',organizer:'a@dept.invalid'},{id:'x2',start:'2030-01-16T09:00:00Z',title:'Разбор',organizer:'a@dept.invalid'}]});
  await h.setup();h.$('tabReply').onclick();await tick();
  assert.equal(h.$('event').children.length,2,'оба элемента отрисованы');
  assert.equal(h.$('event').children[0].value,'x1');
  assert.match(String(h.$('event').children[0].textContent),/Планёрка/);
});
test('повторное нажатие «Переключить» не переключает дважды',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Один раз'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();
  h.$('switchConfirm').onclick();h.$('switchConfirm').onclick();await tick();
  assert.equal(h.$('owner').value,'b@dept.invalid');
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('subject').value,'Один раз','черновик A цел после двойного клика');
});
test('второй клик по «Переключить» после паузы тоже не переключает дважды',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Пауза'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();
  h.$('switchConfirm').onclick();await tick();h.$('switchConfirm').onclick();await tick();
  assert.equal(h.$('owner').value,'b@dept.invalid');
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('subject').value,'Пауза');
});
test('пустой список входящих сообщает об этом без ошибки',async()=>{
  const h=harness({meetList:()=>[]});await h.setup();
  h.$('tabReply').onclick();await tick();
  assert.equal(h.$('event').children.length,0);
  assert.equal(h.$('status').textContent,'В локальной копии нет входящих встреч. Можно также открыть письмо-приглашение и нажать «Ответить через Exchange».');
  assert.ok(!h.$('status').textContent.includes('Ошибка EWS'),h.$('status').textContent);
});
test('на вкладке управления список организатора запрашивается один раз за вход',async()=>{
  const h=harness();await h.setup();
  h.$('tabOrg').onclick();await tick();
  assert.equal(h.calls.meetList,0,'входящие на manage-вкладке не запрашиваются');
  assert.equal(h.OrganizerUI.calls,1,'один запрос списка организатора');
  h.$('tabNew').onclick();await tick();h.$('tabOrg').onclick();await tick();
  assert.equal(h.OrganizerUI.calls,2,'ровно один запрос на каждый вход');
});