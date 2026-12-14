// tests/meetings-fields-ui.test.cjs — необязательные поля встречи в форме «Новая встреча»
// (xpi/meetings.js, DOM-проба на реальном файле): напоминание, занятость, приватность, категории.
// Проверяется фактический ввод, уходящий в api.meetCreate, сводка предпросмотра и сохранение черновика.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
const DEFAULTS={busy:'Busy',sensitivity:'Normal'};

function harness(opts={}){
  const els=new Map();
  function el(id){return{value:DEFAULTS[id]||'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  function $(id){if(!els.has(id)){const e=el(id);els.set(id,e)}return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={availability:0,plannedCreate:0,meetCreate:0,meetConfirm:0};
  const seen=[];
  const preview=(key,v)=>({kind:'create',owner:key,subject:v.subject,start:v.start,end:v.end,location:v.location,required:[...(v.required||[])],optional:[...(v.optional||[])],resources:v.resources||[],recipients:[...(v.required||[]),...(v.optional||[]),...(v.resources||[])],body:v.body||'',...(v.reminder!==undefined?{reminder:v.reminder}:{}),busy:v.busy,sensitivity:v.sensitivity,...(v.categories&&v.categories.length?{categories:v.categories}:{}),token:'tok-1'});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),
    availability:async(k,p)=>{calls.availability++;return{rows:[],choices:[]}},
    plannedCreate:async(k,v)=>{calls.plannedCreate++;seen.push(v);return preview(k,v)},
    meetCreate:async(k,v)=>{calls.meetCreate++;seen.push(v);return preview(k,v)},
    meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true,verified:true,duplicate:false}},
    refresh:async()=>{},meetList:async()=>[],meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>null,
    orgList:async()=>({items:[],pending:[]}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={bind(){},reset(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,tell:()=>{},setTimeout,clearTimeout,addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const submit=()=>$('newForm').onsubmit({preventDefault(){}});
  const setup=async(owner='a@dept.invalid')=>{$('owner').value=owner;await tick();/* init() успевает выставить значения по умолчанию — поля заполняем после него */$('subject').value='Тема';$('required').value='ivan@dept.invalid';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';await tick();};
  const fill=o=>{for(const [k,v] of Object.entries(o))$(k).value=v;};
  return{$,calls,seen,api,submit,setup,fill,planner:ctx.PlannerUI};
}

test('новые поля уходят в предпросмотр вместе с прежними',async()=>{
  const h=harness();await h.setup();
  h.fill({reminder:'15',busy:'Tentative',sensitivity:'Private',categories:'Проект, Отчётность'});
  h.submit();await tick();
  assert.equal(h.calls.meetCreate,1);
  const v=h.seen[0];
  assert.equal(v.reminder,15);assert.equal(v.busy,'Tentative');assert.equal(v.sensitivity,'Private');
  assert.equal(JSON.stringify(v.categories),JSON.stringify(['Проект','Отчётность']));
  assert.equal(v.subject,'Тема');assert.equal(JSON.stringify(v.required),JSON.stringify(['ivan@dept.invalid']));
  assert.equal(h.calls.meetConfirm,0,'предпросмотр не отправляет приглашение');
});

test('пустое напоминание не передаётся вовсе',async()=>{
  const h=harness();await h.setup();
  h.fill({reminder:'   '});
  h.submit();await tick();
  assert.equal(h.calls.meetCreate,1);
  assert.equal(Object.hasOwn(h.seen[0],'reminder'),false);
  assert.equal(h.seen[0].busy,'Busy');assert.equal(h.seen[0].sensitivity,'Normal');
});

test('недопустимое напоминание останавливает отправку до сети',async()=>{
  for(const bad of ['abc','-5','20101','1.5','1e3']){
    const h=harness();await h.setup();h.fill({reminder:bad});h.submit();await tick();
    assert.equal(h.calls.meetCreate+h.calls.plannedCreate,0,'значение '+bad+' не должно уходить');
    assert.ok(/Напоминание/.test(h.$('status').textContent),'сообщение для '+bad+': '+h.$('status').textContent);
  }
});

test('категории: trim, точка с запятой, дубли без учёта регистра и пустые сегменты',async()=>{
  const h=harness();await h.setup();h.fill({categories:'  Проект , отчётность;ПРОЕКТ,, '});
  h.submit();await tick();
  assert.equal(JSON.stringify(h.seen[0].categories),JSON.stringify(['Проект','отчётность']));
});

test('больше 20 категорий не отправляется',async()=>{
  const h=harness();await h.setup();h.fill({categories:Array.from({length:21},(_,i)=>'c'+i).join(',')});
  h.submit();await tick();
  assert.equal(h.calls.meetCreate+h.calls.plannedCreate,0);
  assert.ok(/не больше 20/.test(h.$('status').textContent),h.$('status').textContent);
});

test('сводка показывает напоминание, занятость, доступ и категории',async()=>{
  const h=harness();await h.setup();
  h.fill({reminder:'30',busy:'OOF',sensitivity:'Confidential',categories:'Проект'});
  h.submit();await tick();
  const lines=h.$('reviewText').textContent.split('\n');
  assert.ok(lines.includes('Напоминание: 30 мин до начала'),h.$('reviewText').textContent);
  assert.ok(lines.includes('Занятость: Нет на месте'));
  assert.ok(lines.includes('Доступ: Конфиденциальный'));
  assert.ok(lines.includes('Категории: Проект'));
  assert.equal(h.$('review').hidden,false);
});

test('без напоминания и категорий в сводке нет пустых строк',async()=>{
  const h=harness();await h.setup();h.submit();await tick();
  const lines=h.$('reviewText').textContent.split('\n');
  assert.equal(lines.some(l=>l.startsWith('Напоминание')),false);
  assert.equal(lines.some(l=>l.startsWith('Категории')),false);
  assert.ok(lines.includes('Занятость: Занято'),'занятость по умолчанию видна');
  assert.ok(lines.includes('Доступ: Обычный'));
});

test('черновик A→B→A возвращает напоминание, занятость, доступ и категории и ничего не отправляет',async()=>{
  const h=harness();await h.setup();
  h.fill({subject:'Планёрка',reminder:'45',busy:'Free',sensitivity:'Personal',categories:'Проект, Итоги'});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();
  assert.equal(h.$('switchNotice').hidden,false,'нужно подтверждение при непустом черновике');
  h.$('switchConfirm').onclick();await tick();
  assert.equal(h.$('reminder').value,'','B получает пустую форму');
  assert.equal(h.$('busy').value,'Busy');assert.equal(h.$('sensitivity').value,'Normal');
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('reminder').value,'45');assert.equal(h.$('busy').value,'Free');
  assert.equal(h.$('sensitivity').value,'Personal');assert.equal(h.$('categories').value,'Проект, Итоги');
  assert.equal(h.calls.meetCreate+h.calls.plannedCreate+h.calls.meetConfirm,0,'переключение не отправляет');
});
test('после отказа валидатора форма разблокирована и поле снова редактируется',async()=>{
  const h=harness();await h.setup();h.fill({reminder:'20101'});
  h.submit();await tick();
  assert.equal(h.calls.meetCreate+h.calls.plannedCreate,0);
  assert.equal(h.$('owner').disabled,false,'форма не должна остаться заблокированной');
  h.fill({reminder:'20'});h.submit();await tick();
  assert.equal(h.calls.meetCreate,1,'после исправления отправка проходит');
  assert.equal(h.seen[0].reminder,20);
});

test('20 категорий переживают черновик без потерь и дублей',async()=>{
  const cats=Array.from({length:20},(_,i)=>'кат'+i);
  const h=harness();await h.setup();
  h.fill({subject:'Полный набор',categories:cats.join(', ')});
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();h.$('switchConfirm').onclick();await tick();
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.$('categories').value,cats.join(', '));
  h.submit();await tick();
  assert.equal(h.calls.meetCreate,1);
  assert.equal(JSON.stringify(h.seen[0].categories),JSON.stringify(cats));
});
