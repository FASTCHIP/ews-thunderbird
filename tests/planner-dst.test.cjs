/* A8/P2: локальное время в период перевода часов и пределы состава ДО запроса.
   Проверяется продукт xpi/planner-ui.js (wallState, localTime, check с лимитом 30)
   и xpi/meetings.js (localIso, ранний отказ при >100 адресатах).
   Часовые зоны задаются явными Intl-форматтерами: результат не зависит от TZ процесса. */
'use strict';
/* Системная зона этого файла = зона формата: страница использует системное местное время,
   поэтому проверка неоднозначности проверяется в реальной DST-зоне, а не подменой Date. */
process.env.TZ='Europe/Berlin';
const {test}=require('node:test');
const a=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const xpi=n=>fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8');

/* Местный форматтер заданной зоны. hourCycle h23 — без сюрприза «24:00» в полночь. */
function zoneFmt(tz){
  const f=new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return ms=>{const p=Object.fromEntries(f.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;};
}
const berlin=zoneFmt('Europe/Berlin'),lordHowe=zoneFmt('Australia/Lord_Howe'),troll=zoneFmt('Antarctica/Troll');

/* Заглушка узла: ровно те свойства, которые используют planner-ui.js и meetings.js. */
function elem(){return{value:'',textContent:'',hidden:false,checked:false,open:false,disabled:false,dataset:{},children:[],selectedOptions:[],
  append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){this['on'+n]=f},
  querySelectorAll(){return[]},classList:{toggle(){}},focus(){},reset(){}};}
function base(fmt,extra){
  const els=new Map(),$=id=>{if(!els.has(id))els.set(id,elem());return els.get(id)};
  const ctx=vm.createContext({$,document:{createElement:elem,querySelectorAll:()=>[],getElementById:$},work:fn=>fn(),tell(){},
    addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:fmt,...extra});
  return {ctx,$,els};
}
function plannerCtx(fmt){
  let calls=0;
  const api={availability:async(k,p)=>{calls++;return{start:p.start,rows:[],count:4,choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}}};
  const b=base(fmt,{api});
  vm.runInContext(xpi('planner-ui.js'),b.ctx);b.ctx.PlannerUI.bind();
  b.$('owner').value='me@dept.invalid';b.$('planDate').value='2030-01-15';b.$('planFrom').value='09:00';b.$('planUntil').value='10:00';b.$('planDuration').value='60';
  return {...b,ui:b.ctx.PlannerUI,calls:()=>calls};
}
const tick=()=>new Promise(r=>setTimeout(r,0));
function meetingsCtx(){
  const told=[],calls={created:0,planned:0};
  const preview=v=>({kind:'create',owner:'me@dept.invalid',subject:v.subject,start:v.start,end:v.end,location:v.location,
    required:[...v.required],optional:[...v.optional],resources:[...v.resources],body:v.body||'',recipients:[...v.required,...v.optional,...v.resources],token:'tok'});
  const api={inspect:async()=>({cfg:{domains:['dept.invalid']},calendars:[{key:'me@dept.invalid',mail:'me@dept.invalid'}]}),meetCreate:async(k,v)=>{calls.created++;return preview(v)},
    plannedCreate:async(k,v)=>{calls.planned++;return preview(v)},meetConfirm:async()=>({accepted:true}),refresh:async()=>{},
    meetList:async()=>[],meetInspect:async()=>({}),meetMail:async()=>({}),meetContext:async()=>null,orgList:async()=>({items:[],pending:[]}),
    directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]}),availability:async()=>({rows:[],choices:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={bind(){},reset(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const b=base(berlin,{api,RosterUI,OrganizerUI,location:{hash:''},browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},
    work:async fn=>{try{await fn()}catch(e){told.push(e&&e.message||String(e))}}});
  vm.runInContext(xpi('planner-ui.js'),b.ctx);
  vm.runInContext(xpi('meetings.js'),b.ctx);
  b.ctx.formatLocal=berlin;
  b.$('owner').value='me@dept.invalid';b.$('subject').value='Планёрка';b.$('start').value='2030-01-15T09:00';b.$('end').value='2030-01-15T10:00';
  const ready=async()=>{for(let i=0;i<6;i++)await tick();};
  const submit=async()=>{b.$('status').textContent='';b.$('newForm').onsubmit({preventDefault(){}});for(let i=0;i<6;i++)await tick();};
  return {...b,calls,ready,submit};
}

test('wallState экспортирован и различает ok/ambiguous/invalid по переданному формату',()=>{
  const {ui}=plannerCtx(berlin);
  a.equal(typeof ui.wallState,'function','PlannerUI.wallState обязан быть функцией');
  a.equal(ui.wallState('2030-10-27T02:30',Date.parse('2030-10-27T00:30:00Z'),berlin),'ambiguous','первый проход повторяющегося часа');
  a.equal(ui.wallState('2030-10-27T02:30',Date.parse('2030-10-27T01:30:00Z'),berlin),'ambiguous','второй проход повторяющегося часа');
  a.equal(ui.wallState('2030-10-27T04:00',Date.parse('2030-10-27T03:00:00Z'),berlin),'ok','обычное время после перевода');
  a.equal(ui.wallState('2030-03-31T02:30',Date.parse('2030-03-31T01:30:00Z'),berlin),'invalid','несуществующее время весной');
});

test('переход 30 минут и 2 часа тоже распознаётся, а не только час',()=>{
  const {ui}=plannerCtx(berlin);
  a.equal(ui.wallState('2030-04-07T01:45',Date.parse('2030-04-06T14:45:00Z'),lordHowe),'ambiguous','Lord Howe: повтор 30 минут');
  a.equal(ui.wallState('2030-04-07T03:00',Date.parse('2030-04-06T16:30:00Z'),lordHowe),'ok','Lord Howe: положительный контроль вне повтора');
  a.equal(ui.wallState('2030-10-27T01:30',Date.parse('2030-10-27T01:30:00Z'),troll),'ambiguous','Troll: повтор 2 часа');
});

test('мусор и чужая зона не дают ложного ok',()=>{
  const {ui}=plannerCtx(berlin);
  for(const v of [null,undefined,'','2030-13-01T99:99','2030-10-27T02:30:00','27.10.2030 02:30'])a.equal(ui.wallState(v,Date.parse('2030-10-27T00:00:00Z'),berlin),'invalid','мусор: '+String(v));
  a.equal(ui.wallState('2030-10-27T02:30',NaN,berlin),'invalid','NaN-момент');
  const always=()=>'2030-10-27T02:30';
  a.equal(ui.wallState('2030-10-27T02:30',Date.parse('2030-10-27T00:30:00Z'),always),'ambiguous','проверка должна идти по fmt, а не по константе');
  const utc=zoneFmt('UTC');
  a.equal(ui.wallState('2030-10-27T02:30',Date.parse('2030-10-27T02:30:00Z'),utc),'ok','в UTC перевода часов нет');
  a.equal(ui.wallState('2030-03-31T01:59',Date.parse('2030-03-31T00:59:00Z'),berlin),'ok','граница до пропуска: время существует');
  a.equal(ui.wallState('2030-03-31T03:01',Date.parse('2030-03-31T01:01:00Z'),berlin),'ok','граница после пропуска: время существует');
});

test('проверка занятости: неоднозначное местное время останавливается до запроса',async()=>{
  const h=plannerCtx(berlin);
  h.$('planDate').value='2030-10-27';h.$('planFrom').value='02:30';h.$('planUntil').value='04:00';
  await a.rejects(h.$('planCheck').onclick(),/дважды/,'должен быть явный отказ, а не молчаливый выбор одного из двух моментов');
  a.equal(h.calls(),0,'запрос занятости не отправляется');
});

test('проверка занятости: обычное время — один запрос и счётчик состава в тексте',async()=>{
  const h=plannerCtx(berlin);
  await h.$('planCheck').onclick();
  a.equal(h.calls(),1);
  a.match(h.$('planMessage').textContent,/из 30/,'пользователь видит предел до отправки');
});

test('проверка занятости: 31 адрес блокируется без запроса, 30 — разрешён',async()=>{
  const over=plannerCtx(berlin);
  over.$('required').value=Array.from({length:30},(_,i)=>`u${i}@dept.invalid`).join(', ');
  await over.$('planCheck').onclick();
  a.equal(over.calls(),0,'31 адрес вместе с организатором: запрос не отправляется');
  a.match(over.$('planMessage').textContent,/31/);a.match(over.$('planMessage').textContent,/предел 30/);
  const edge=plannerCtx(berlin);
  edge.$('required').value=Array.from({length:29},(_,i)=>`u${i}@dept.invalid`).join(', ');
  await edge.$('planCheck').onclick();
  a.equal(edge.calls(),1,'ровно 30 вместе с организатором — запрос разрешён');
  const dup=plannerCtx(berlin);
  dup.$('required').value='A@dept.invalid, a@dept.invalid';dup.$('optional').value='a@dept.invalid';
  await dup.$('planCheck').onclick();
  a.equal(dup.calls(),1,'дубликаты и регистр не раздувают состав');
  a.match(dup.$('planMessage').textContent,/Проверено адресов: 2 из 30/);
});

test('черновик: неоднозначное время и >100 адресов отклоняются до отправки',async()=>{
  const amb=meetingsCtx();await amb.ready();
  amb.$('start').value='2030-10-27T02:30';amb.$('end').value='2030-10-27T04:00';
  await amb.submit();
  a.equal(amb.calls.created+amb.calls.planned,0,'ничего не отправлено');
  a.match(amb.$('status').textContent,/дважды/,'пользователь получает объяснение про повторяющийся час');
  const endAmb=meetingsCtx();await endAmb.ready();
  endAmb.$('start').value='2030-10-27T01:00';endAmb.$('end').value='2030-10-27T02:30';
  await endAmb.submit();
  a.equal(endAmb.calls.created+endAmb.calls.planned,0,'неоднозначное окончание тоже блокирует отправку');
  a.match(endAmb.$('status').textContent,/дважды/,'окончание объясняется тем же текстом');
  const many=meetingsCtx();await many.ready();
  many.$('required').value=Array.from({length:101},(_,i)=>`u${i}@dept.invalid`).join(', ');
  await many.submit();
  a.equal(many.calls.created+many.calls.planned,0,'101 адресат: запрос не отправляется');
  a.match(many.$('status').textContent,/101/);a.match(many.$('status').textContent,/100/,'сообщение называет фактическое число и предел 100');
  const fine=meetingsCtx();await fine.ready();
  fine.$('required').value=Array.from({length:100},(_,i)=>`u${i}@dept.invalid`).join(', ');
  await fine.submit();
  a.equal(fine.calls.created,1,'100 адресатов — прежнее поведение');
  a.equal(fine.calls.planned,0,'маршрут без проверенного слота, а не plannedCreate');
});

test('localIso: положительный контроль возвращает UTC-момент',()=>{
  const h=meetingsCtx();
  const iso=h.ctx.localIso({value:'2030-01-15T09:00'});
  a.equal(iso,new Date('2030-01-15T09:00').toISOString());
  a.throws(()=>h.ctx.localIso({value:'2030-03-31T02:30'}),/Недопустимое местное время/,'несуществующее время по-прежнему отвергается');
});