// tests/meetings-drafts.test.cjs — черновики по ящику и вкладке (xpi/meetings.js), DOM-проба
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
function harness(opts={}){
  const els=new Map();
  function el(id){return{value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],selectedOptions:[],tBodies:[{replaceChildren(){}}],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){const prev=this['on'+n];this['on'+n]=prev?function(e){const a=prev.call(this,e),b=f.call(this,e);if(a&&typeof a.then==='function')return a;if(b&&typeof b.then==='function')return b;return b!==undefined?b:a}:f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){},reset(){if(['subject','body','location','required','optional','resources'].includes(id))this.value=''}}}
  function $(id){if(!els.has(id)){const e=el(id);if(id==='newForm')e.reset=()=>{for(const f of ['subject','body','location','required','optional','resources']){const x=els.get(f);if(x)x.value=''}};els.set(id,e)}return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={availability:0,plannedCreate:0,meetCreate:0,meetConfirm:0,meetList:0};
  const preview=(key,v)=>({kind:'create',owner:key,subject:v.subject,start:v.start,end:v.end,location:v.location,required:[...(v.required||[])],optional:[...(v.optional||[])],body:v.body||'',recipients:[...(v.required||[]),...(v.optional||[]),...(v.resources||[])],resources:v.resources||[],token:'tok-1'});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:opts.domains===undefined?['dept.invalid']:opts.domains,auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'},{key:'b@dept.invalid',mail:'b@dept.invalid'}]}),
    availability:async(k,p)=>{calls.availability++;return{rows:[],choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}},
    plannedCreate:async(k,v)=>{calls.plannedCreate++;return preview(k,v)},meetCreate:async(k,v)=>{calls.meetCreate++;return preview(k,v)},
    meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true}},
    refresh:async()=>{},meetList:async()=>{calls.meetList++;return opts.meetList?opts.meetList():[]},meetInspect:async()=>({}),meetReply:async()=>({}),meetMail:async()=>({}),meetContext:async()=>null,
    orgList:async()=>({items:[],pending:[]}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={calls:0,bind(){},reset(){},list:async()=>{OrganizerUI.calls++;return opts.orgList?opts.orgList():[]},isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,tell:()=>{},setTimeout,clearTimeout,addresses:s=>String(s||'').split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const submit=()=>$('newForm').onsubmit({preventDefault(){}});
  const choose=async()=>{await $('planChoices').children[0].onclick();};
  const setup=async(owner='a@dept.invalid')=>{$('owner').value=owner;$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';$('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';await tick();};
  const fill=(o)=>{for(const [k,v] of Object.entries(o))$(k).value=v;};
  return{$,calls,api,submit,choose,setup,fill,planner:ctx.PlannerUI,OrganizerUI};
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
test('проверенность слота не восстанавливается из черновика',async()=>{
  const h=harness();await h.setup();await h.$('planCheck').onclick();await h.choose();
  assert.ok(h.planner.guard(),'слот проверен');
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();await tick();
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
  assert.equal(h.planner.guard(),null);assert.equal(h.$('review').hidden,true);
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
test('без списка доменов внешний статус неизвестен, а не «внутренний»',async()=>{
  const h=harness({domains:[]});await h.setup();
  h.fill({subject:'Без доменов',required:'ivan@dept.invalid'});
  h.submit();await tick();
  const t=h.$('reviewText').textContent;
  assert.ok(t.split('\n').some(l=>l.startsWith('Внешние адреса: статус неизвестен')),t);
  assert.ok(!t.includes('Внешних адресов нет'),t);
});
test('после успешной отправки черновик не возвращается',async()=>{
  const h=harness();await h.setup();h.fill({subject:'Отправлено'});
  h.submit();await tick();h.$('send').onclick();await tick();
  assert.equal(h.calls.meetConfirm,1);
  assert.equal(h.$('subject').value,'','форма очищена после отправки');
  h.$('owner').value='b@dept.invalid';h.$('owner').onchange();await tick();
  h.$('owner').value='a@dept.invalid';h.$('owner').onchange();await tick();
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
  assert.match(h.$('status').textContent,/нет входящих встреч/);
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