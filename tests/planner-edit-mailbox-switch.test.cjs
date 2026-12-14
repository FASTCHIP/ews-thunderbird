'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['roster-ui','planner-ui','organizer-ui'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const first='binding-a',second='binding-b',unready='binding-unready';
const email=key=>`${key}@example.invalid`;
const attendee='required@example.invalid',id='meeting',query='Анна',lateQuery='Борис';
const day='2030-07-15',wallStart=day+'T09:00',wallEnd=day+'T10:00';
const start=new Date(wallStart).toISOString(),end=new Date(wallEnd).toISOString();
const originalStart=new Date(day+'T08:00').toISOString();
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const clock=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
const selection=key=>`Выбрано ${clock(start)}–${clock(end)}. Время подставлено в черновик. Проверка занятости: организатор — ${email(key)}; участники и ресурсы — ${attendee}.`;
const checked='Проверено адресов: 2 из 30. Доступных вариантов: 1. Это проверка, а не бронирование.';
const stale='Ранее выбранное время больше не проверено. Проверьте занятость для текущего состава или явно оставьте время без проверки.';
const unavailable='Выбранный ящик не готов.';
const spec={start,end,duration:60,required:[attendee],optional:[],resources:[],rooms:[],includeOptional:true};
const result=key=>({start,count:4,rows:[{role:'Organizer',email:email(key),slots:'0000'},
 {role:'Required',email:attendee,slots:'0000'}],choices:[{index:0,start,end,optionalConflicts:[]}]});
const hit=(key,name)=>({items:[{name,email:email(key)}],complete:true});
function deferred(){let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};}
const walk=node=>[node,...node.children.flatMap(walk)];

const group=email('north'),otherGroup=email('south');
const groups={items:[{name:'Север',email:group},{name:'Юг',email:otherGroup}],complete:true};
const freshRoom=hit('new-room','Новая'),oldRoom=hit('old-room','Старая');
const meetings=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
function setup({search=hit,availability=result,roomLists=()=>groups,roomSearch=()=>freshRoom,page=false,roster}={}){
 let meeting;
 function element(tag,id=''){
  const listeners=new Map(),attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,parentElement:null,
   append(...nodes){for(const node of nodes){
    if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(n=>n!==node);
    node.parentElement=this;this.children.push(node);
   }},
   replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];text='';if(id==='roomGroup')this.value='';this.append(...nodes);},
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value).slice(0,1);},
   getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,String(value)),
   removeAttribute:name=>attrs.delete(name),
   addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,[]);listeners.get(name).push(fn);},
   fire(name){let result=this['on'+name]?.();for(const fn of listeners.get(name)??[])result=fn()??result;return result;},
   click(){
    for(let n=this;n;n=n.parentElement)assert.ok(!n.hidden&&!n.disabled,`Недоступный элемент: ${this.id||this.textContent}`);
    assert.ok(this.onclick||listeners.has('click'));return this.fire('click');
   },
   querySelectorAll(selector){
    assert.ok(['[data-slot]','button[data-index]'].includes(selector));
    return walk(this).slice(1).filter(n=>selector==='[data-slot]'?'slot' in n.dataset:n.tag==='button'&&'index' in n.dataset);
   },classList:{toggle(){}},scrollIntoView(){}};
 }
 const root=element('main'),$=id=>walk(root).find(n=>n.id===id)??null;
 function put(parent,ids){for(const id of ids.split(' '))$(parent).append(element('div',id));}
 put('','owner status controls addressPickersHome plannerHome');
 put('controls','writeWarning orgEvent orgLoad orgDetail required optional resources start end location');
 put('orgDetail','orgAbout orgWarning orgEdit');
 put('orgEdit','orgSubject orgLocation orgStart orgEnd rosterPanel orgPlannerHost orgChange');
 put('rosterPanel','rosterMembers rosterStatus rosterEmail rosterRole rosterTimeGate rosterUseRoom rosterNotifyAll rosterAudienceOption rosterAdd rosterReset rosterManualTime orgAddressHost');
 put('addressPickersHome','addressPickers');
 put('addressPickers','directoryPanel roomsPanel');
 put('directoryPanel','directoryQuery directorySourceGal directorySourceContacts directoryFind directoryHits directoryMessage');
 put('roomsPanel','roomGroup roomHits roomMessage roomLoad roomFind');
 put('plannerHome','plannerPanel');
 put('plannerPanel','planDate planFrom planUntil planDuration includeOptional planCheck planMessage timeline planLegend planChoices planSelection planTimeGate planManualTime');
 if(page){
  put('','tabNew tabPersonal tabReply tabOrg switchNotice review zone');
  put('switchNotice','switchText switchStay switchConfirm');put('review','reviewText send cancel');
  put('controls','newForm personalForm orgPanel replyPanel subject body reminder categories busy sensitivity details event loadEvent refresh');
  put('orgDetail','orgCancelBox');put('orgCancelBox','orgReason orgCancel');
  for(const name of ['personalForm','orgPanel','replyPanel','review','switchNotice'])$(name).hidden=true;
 }else for(const key of [first,second,unready]){
  const option=element('option');option.value=key;option.textContent=email(key);$('owner').append(option);
 }
 $('directorySourceGal').checked=true;$('includeOptional').checked=true;
 $('planFrom').value='09:00';$('planUntil').value='10:00';
 const trace=[],tell=text=>{$('status').textContent=text;};let busy=false;
 const api={
  async roomLists(key){trace.push(['lists',key]);return roomLists(key);},
  async roomSearch(key,g){trace.push(['rooms',key,g]);return roomSearch(key,g);},
  async orgInspect(key,item){trace.push(['inspect',key,item]);return meeting={owner:email(key),id:item,stamp:'version',
   subject:'Встреча',location:'',start:originalStart,end:start,canChange:true,canCancel:true,complete:true,
   att:roster?.att??[{email:attendee,role:'Required'}]};},
  async directorySearch(key,q,source){trace.push(['search',key,source,q]);return search(key,q,source);},
  async availability(key,request){trace.push(['availability',key,structuredClone(request)]);return availability(key,request);},
  async orgPreview(key,item){trace.push(['preview',key,item]);throw Error('Неожиданный предпросмотр.');}
 };
 const previews=[],unexpected=[];
 const view=(kind,v)=>({kind,old:meeting,owner:meeting.owner,recipients:[attendee],resources:[],token:'preview',...v});
 if(page)Object.assign(api,{
  inspect:async()=>({cfg:{domains:roster?.domains},calendars:[first,second].map(key=>({key,mail:email(key)}))}),
  orgList:async key=>({items:(key===first?[id,'other']:[id]).map(id=>({id,title:'Встреча',start:originalStart,type:'Single'})),pending:[]}),
  occPending:async()=>[],
  async orgPreview(key,item,stamp,kind,v,guard){
   previews.push(structuredClone({key,item,kind,v,guard}));return view(kind,roster?roster.preview(v):v);
  }
 });
 const reader=new Proxy(api,{get:(obj,name)=>obj[name]??(async()=>{unexpected.push(name);throw Error(String(name));})});
 const ctx=vm.createContext(page?{browser:{ewsReader:reader},location:{hash:''},document:{getElementById:$,
  createElement:tag=>element(tag),querySelectorAll:s=>s==='button'?walk(root).filter(n=>n.tag==='button'):[]}}
 :{$,api,document:{createElement:tag=>element(tag)},tell,formatLocal,timedInvitationRange:()=>'',
  addresses:s=>s.split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),
  localIso:input=>new Date(input.value).toISOString(),async work(fn){
   if(busy)return;busy=true;tell('');try{return await fn();}catch(e){tell(e.message);}finally{busy=false;}
  }});
 for(const script of scripts)script.runInContext(ctx);
 const ready=page?meetings.runInContext(ctx):null;
 if(!page)for(const ui of [ctx.RosterUI,ctx.PlannerUI,ctx.OrganizerUI])ui.bind();
 return {$,trace,ready,previews,unexpected,text:id=>$(id).textContent,guard:()=>structuredClone(ctx.PlannerUI.guard()),
  // Точка входа review(p.view) из обработки письма, без сброса открытого редактора.
  proposal(){ctx.review(view('change',{subject:meeting.subject,location:'',start,end,proposal:{from:attendee,start,end}}));},
  setEdit(edit){ctx.PlannerUI.setEdit(edit?meeting:null);},
  async open(){
   $('owner').value=first;$('orgEvent').value=id;await $('orgLoad').click();
   assert.equal($('status').textContent,'');assert.equal($('orgEdit').hidden,false);
   assert.equal($('plannerPanel').parentElement,$('orgPlannerHost'));
   assert.equal($('addressPickers').parentElement,$('orgAddressHost'));
  },
  // Смена селектора до завершения переключения/сброса страницы в meetings.js.
  switchTo(key){$('owner').value=key;$('owner').fire('change');},
  async pick(key){
   await $('planCheck').click();assert.equal($('planMessage').textContent,checked);
   const [choice]=$('planChoices').children;await choice.click();
   assert.equal(choice.getAttribute('aria-pressed'),'true');
   assert.equal($('planSelection').hidden,false);assert.equal($('planSelection').textContent,selection(key));
   assert.equal($('rosterTimeGate').hidden,true);
   assert.equal($('status').textContent,'Время подставлено в черновик. Приглашение не отправлено.');
  },
  find(q){$('directoryQuery').value=q;$('directoryQuery').fire('input');return $('directoryFind').click();},
  hits:()=>$('directoryHits').children.map(n=>n.dataset.email)
 };
}

const manualLine='Время выбрано вручную без проверки занятости.';
async function select(h,name,value){
 const el=h.$(name);assert.equal(!!el.disabled,false);
 assert.ok(el.children.some(o=>o.value===value),h.text('status'));
 el.value=value;await el.fire('input');await el.fire('change');
}
async function editor(t,roster){
 const h=setup({page:true,roster});t.after(()=>assert.deepEqual(h.unexpected,[]));
 await h.ready;assert.equal(h.text('status'),'');
 await select(h,'owner',first);await h.$('tabOrg').click();
 await select(h,'orgEvent',id);await h.$('orgLoad').click();
 assert.deepEqual(h.trace,[inspected]);return h;
}
async function manualEdit(h){
 const {$}=h;await h.pick(first);assert.deepEqual(h.guard(),{spec,optionalConflicts:[]});
 $('orgStart').value=day+'T09:15';$('orgStart').fire('input');
 assert.equal(h.guard(),null);assert.equal($('rosterTimeGate').hidden,false);
 await $('orgChange').click();assert.equal(h.text('status'),stale);assert.deepEqual(h.previews,[]);
 await $('rosterManualTime').click();assert.equal($('rosterTimeGate').hidden,true);
 assert.equal(h.text('status'),'Будет использовано указанное время без проверки занятости.');
}
function reviewLines(h,key,title){
 assert.equal(h.$('review').hidden,false,h.text('status'));assert.equal(h.$('controls').hidden,true);
 const lines=h.text('reviewText').split('\n');assert.equal(lines[0],title);
 assert.ok(lines.includes('Ящик организатора: '+email(key)));return lines;
}
async function changeReview(h,key,item){
 const before=h.previews.length;await h.$('orgChange').click();
 const lines=reviewLines(h,key,'Обновление существующей встречи');
 assert.equal(h.previews.length,before+1);
 const p=h.previews.at(-1);assert.deepEqual([p.key,p.item,p.kind,p.guard],[key,item,'change',{}]);
 return lines;
}
const added='new@outside.invalid',removed='old@outside.invalid',guest='guest@partner.invalid',room='room@rooms.invalid';
const external='Внешние адреса (вне доменов организации): ';
for(const [name,domains,expected] of [
 ['смешанный регистр',['ExAmPlE.INVALID'],[external+added+', '+removed,external+[added,removed,guest,room].join(', ')]],
 ['только внутренние получатели',['Example.Invalid','Outside.Invalid'],['Внешних адресов нет: все получатели в доменах организации.']],
 ['домены неизвестны',[],['Внешние адреса: статус неизвестен (список доменов организации не задан).']]
])test('Изменение состава: '+name,async t=>{
 const kept=[guest,attendee,room];
 const h=await editor(t,{domains,att:[{email:removed,role:'Required'},{email:attendee,role:'Required'},
  {email:guest,role:'Optional'},{email:room,role:'Resource'}],
  preview({members,notifyAll,...fields}){
   const audience={mode:notifyAll?'SendToAllAndSaveCopy':'SendToChangedAndSaveCopy',added:[added],removed:[removed],
    updates:notifyAll?kept:[],silent:notifyAll?[]:kept,moved:[]};
   return {...fields,audience,recipients:[...audience.added,...audience.removed,...audience.updates],resources:members.resources};
  }}),{$}=h;
 await $('rosterMembers').children.find(n=>n.dataset.email===removed).children.find(n=>n.dataset.remove).click();
 $('rosterEmail').value=added;await $('rosterAdd').click();
 const actual=[];
 for(const [i] of expected.entries()){
  if(i){$('rosterNotifyAll').checked=true;await $('rosterNotifyAll').fire('change');}
  const lines=await changeReview(h,first,id);
  assert.ok(lines.includes((i?'Обновление: ':'Без письма: ')+kept.join(', ')));
  assert.ok(lines.includes('Ресурсы: '+room));
  actual.push(lines.filter(line=>line.startsWith('Внешн')));
  await $('cancel').click();assert.equal($('review').hidden,true);assert.equal($('controls').hidden,false);
 }
 assert.deepEqual(actual,expected.map(line=>[line]));
});

test('После отзыва проверенного слота и явного согласия сводка изменения предупреждает о ручном времени',async t=>{
 const h=await editor(t);await manualEdit(h);
 const lines=await changeReview(h,first,id);
 assert.equal(h.previews[0].v.start,new Date(day+'T09:15').toISOString());
 assert.ok(lines.includes(manualLine),manualLine);
});

for(const cancel of [true,false]){
 test(`${cancel?'Отмена':'Предложение из письма'} не наследует ручное время открытой карточки`,async t=>{
  const h=await editor(t);await manualEdit(h);
  if(cancel){
   h.$('orgCancelBox').open=true;h.$('orgReason').value='Перенос';h.$('orgReason').fire('input');
   await h.$('orgCancel').click();
   assert.deepEqual(h.previews.map(p=>[p.key,p.item,p.kind]),[[first,id,'cancel']]);
   assert.ok(!reviewLines(h,first,'Отмена встречи для всех участников').includes(manualLine));
  }else{
   h.proposal();
   const lines=reviewLines(h,first,'Обновление существующей встречи');
   assert.ok(lines.includes('Предложил участник: '+attendee));assert.ok(!lines.includes(manualLine));
   assert.deepEqual(h.previews,[]);
  }
 });
}

for(const target of ['первая правка','другая карточка','другой ящик']){
 test(`Без предупреждения о ручном времени: ${target}`,async t=>{
  const h=await editor(t),{$}=h,mailbox=target==='другой ящик';
  const key=mailbox?second:first,item=target==='другая карточка'?'other':id;
  if(target!=='первая правка'){
   await manualEdit(h);
   const field=mailbox?'owner':'orgEvent';await select(h,field,mailbox?key:item);
   assert.equal($(field).value,mailbox?first:id);assert.equal($('switchNotice').hidden,false);
   assert.match(h.text('switchConfirm'),/Отбросить/i);await $('switchConfirm').click();
   assert.equal($('switchNotice').hidden,true);assert.equal($('owner').value,key);
   if(mailbox)await select(h,'orgEvent',item);
   assert.equal($('orgEvent').value,item);await $('orgLoad').click();
   assert.deepEqual(h.trace,[inspected,check(first),['inspect',key,item]]);
  }
  $('orgSubject').value='Новая тема';$('orgSubject').fire('input');
  assert.deepEqual(h.previews,[]);
  const lines=await changeReview(h,key,item);
  assert.ok(lines.includes('Тема: Новая тема'));assert.equal(h.previews[0].v.start,originalStart);
  assert.ok(!lines.includes(manualLine));
 });
}

const inspected=['inspect',first,id];
const check=key=>['availability',key,spec];
const gal=(key,q=query)=>['search',key,'directory',q];
function cleared(h){
 assert.equal(h.$('orgEdit').hidden,false);
 assert.equal(h.guard(),null);
 for(const box of ['timeline','planChoices'])assert.equal(h.$(box).children.length,0);
 assert.equal(h.$('planSelection').hidden,true);assert.equal(h.text('planSelection'),'');
 assert.equal(h.text('planMessage'),'');assert.equal(h.$('rosterTimeGate').hidden,false);
 assert.deepEqual(h.hits(),[]);assert.equal(h.text('directoryMessage'),'');
}

test('Тот же ящик сохраняет слот и GAL; другой ящик очищает их и требует проверки',async()=>{
 const h=setup();await h.open();await h.pick(first);await h.find(query);
 const choice=h.$('planChoices').children[0];
 h.switchTo(first);
 assert.equal(h.$('planChoices').children[0],choice);
 assert.equal(choice.getAttribute('aria-pressed'),'true');assert.equal(h.text('planSelection'),selection(first));
 assert.deepEqual(h.guard(),{spec,optionalConflicts:[]});
 assert.deepEqual(h.hits(),[email(first)]);assert.equal(h.text('directoryMessage'),'Корпоративный справочник: 1 совпадений.');
 h.switchTo(second);cleared(h);
 assert.equal(h.$('orgStart').value,wallStart);assert.equal(h.$('orgEnd').value,wallEnd);
 await h.$('orgChange').click();assert.equal(h.text('status'),stale);
 await h.find(query);
 assert.deepEqual(h.hits(),[email(second)]);assert.equal(h.text('directoryMessage'),'Корпоративный справочник: 1 совпадений.');
 h.switchTo(first);cleared(h);
 assert.deepEqual(h.trace,[inspected,check(first),gal(first),gal(second)]);
 await h.find(query);assert.deepEqual(h.hits(),[email(first)]);
 await h.pick(first);
 assert.deepEqual(h.trace,[inspected,check(first),gal(first),gal(second),gal(first),check(first)]);
});

test('Запоздалый результат GAL не возвращается даже после смены ящика туда и обратно',async()=>{
 const late=deferred(),h=setup({search:(key,q)=>q===lateQuery?late.promise:hit(key,q)});
 await h.open();await h.pick(first);
 const pending=h.find(lateQuery);assert.equal(h.text('directoryMessage'),'Поиск…');
 h.switchTo(second);cleared(h);h.switchTo(first);
 late.resolve(hit(first,lateQuery));await pending;cleared(h);
 assert.equal(h.text('status'),'');
 assert.deepEqual(h.trace,[inspected,check(first),gal(first,lateQuery)]);
});

test('Запоздалая занятость не возвращает варианты даже после смены ящика туда и обратно',async()=>{
 const late=deferred();let count=0;
 const h=setup({availability:key=>++count===2?late.promise:result(key)});
 await h.open();await h.pick(first);await h.find(query);
 const pending=h.$('planCheck').click();
 assert.equal(h.$('planChoices').children.length,1);
 h.switchTo(second);cleared(h);h.switchTo(first);
 late.resolve(result(first));await pending;cleared(h);
 assert.equal(h.text('status'),'');
 assert.deepEqual(h.trace,[inspected,check(first),gal(first),check(first)]);
});

test('Пустой селектор и ошибка в новом ящике не оставляют подтверждённого времени',async()=>{
 const h=setup({availability:key=>{if(key===unready)throw Error(unavailable);return result(key);}});
 await h.open();await h.pick(first);await h.find(query);
 h.switchTo('');cleared(h);
 await h.$('planCheck').click();assert.equal(h.text('status'),'Сначала выберите рабочий ящик.');cleared(h);
 h.switchTo(first);cleared(h);await h.pick(first);await h.find(query);
 h.switchTo(unready);cleared(h);
 await h.$('planCheck').click();assert.equal(h.text('status'),unavailable);cleared(h);
 await h.$('orgChange').click();assert.equal(h.text('status'),stale);
 assert.deepEqual(h.trace,[inspected,check(first),gal(first),check(first),gal(first),check(unready)]);
});

for(const source of ['directory','contacts'])for(const edit of [false,true]){
 for(const [field,role] of [['required','Required'],['optional','Optional']]){
  test(`${source}: старая кнопка ${role} — ${edit?'повторное открытие':'новая встреча'}`,async()=>{
   const h=setup({search:()=>hit('participant','Candidate')});await h.open();
   h.$('directorySourceGal').checked=source==='directory';
   h.$('directorySourceContacts').checked=source==='contacts';
   const button=()=>h.$('directoryHits').children[0].children.find(n=>n.dataset.add===field);
   const roster=()=>h.$('rosterMembers').children.map(n=>[n.dataset.email,n.dataset.role]);
   await h.find(query);const old=button();
   h.setEdit(false);
   if(edit){h.setEdit(true);await h.find(query);await h.pick(first);}
   else h.$('status').textContent='Новая встреча';
   const status=h.text('status'),gate=h.$('planTimeGate').hidden,rosterStatus=h.text('rosterStatus');
   await old.click();
   assert.equal(h.$('required').value,'');assert.equal(h.$('optional').value,'');
   assert.deepEqual(roster(),[[attendee,'Required']]);assert.equal(h.text('rosterStatus'),rosterStatus);
   assert.equal(h.text('status'),status);assert.equal(h.$('planTimeGate').hidden,gate);
   if(edit){
    assert.deepEqual(h.guard(),{spec,optionalConflicts:[]});assert.equal(h.$('rosterTimeGate').hidden,true);
    assert.equal(h.text('planSelection'),selection(first));
   }else await h.find(query);
   assert.deepEqual(h.hits(),[email('participant')]);await button().click();
   assert.deepEqual(roster(),edit?[[attendee,'Required'],[email('participant'),role]]:[[attendee,'Required']]);
   assert.equal(h.$(field).value,edit?'':email('participant'));
  });
 }
}

const load=['lists',first],findRooms=['rooms',first,group];
function chooseGroup(h,value){
 const select=h.$('roomGroup');
 assert.ok(select.children.some(o=>o.value===value));select.value=value;select.fire('change');
}
async function loadGroups(h){
 h.$('roomsPanel').open=true;await h.$('roomLoad').click();
 assert.deepEqual(h.$('roomGroup').children.map(o=>o.value),[group,otherGroup]);
 chooseGroup(h,group);
}
function roomState(h){
 return {groups:h.$('roomGroup').children.map(o=>[o.value,o.textContent]),selected:h.$('roomGroup').value,
  hits:h.$('roomHits').children.map(li=>[li.dataset.email,li.textContent]),message:h.text('roomMessage'),
  status:h.text('status'),roster:h.text('rosterMembers'),rosterStatus:h.text('rosterStatus'),
  resources:h.$('resources').value,location:h.$('location').value,orgLocation:h.$('orgLocation').value};
}
async function roomButton(h,room){
 await h.$('roomFind').click();
 const rows=h.$('roomHits').children;
 assert.deepEqual(rows.map(li=>li.dataset.email),[room.items[0].email]);
 assert.equal(h.text('roomMessage'),'Переговорных: 1.');
 return rows[0].children.find(n=>n.tag==='button');
}
async function addFresh(h,button,edit){
 await button.click();
 assert.deepEqual(h.$('rosterMembers').children.map(n=>n.dataset.email),edit?[attendee,email('new-room')]:[attendee]);
 assert.equal(h.$('resources').value,edit?'':email('new-room'));
 assert.equal(h.$('location').value,edit?'':'Новая');
}

for(const method of ['roomLists','roomSearch'])for(const failed of [false,true]){
 test(`${method}: после повторного открытия встречи игнорируется ${failed?'старая ошибка':'старый ответ'}`,async()=>{
  const late=deferred(),lists=method==='roomLists';let calls=0;
  const h=setup({[method]:()=>++calls===1?late.promise:lists?groups:freshRoom});
  await h.open();h.$('roomsPanel').open=true;
  if(!lists)await loadGroups(h);
  const pending=h.$(lists?'roomLoad':'roomFind').click();
  const initial=lists?[inspected,load]:[inspected,load,findRooms];
  assert.deepEqual(h.trace,initial);
  // Пока work занят, меняется только контекст, без повторного нажатия кнопок.
  h.setEdit(false);h.setEdit(true);
  const reset=roomState(h);
  assert.deepEqual(reset.groups,[]);assert.deepEqual(reset.hits,[]);assert.equal(reset.message,'');
  late.resolve(failed?Promise.reject(Error('Ошибка старого запроса')):lists?hit('old-group','Архив'):oldRoom);
  await pending;
  const settled=roomState(h);
  await loadGroups(h);await addFresh(h,await roomButton(h,freshRoom),true);
  assert.deepEqual(h.trace,[...initial,load,findRooms]);assert.deepEqual(settled,reset);
 });
}

for(const transition of ['повторное открытие','смена группы туда и обратно','новая встреча']){
 test(`Старая кнопка добавления переговорной: ${transition}`,async()=>{
  let calls=0;const h=setup({roomSearch:()=>++calls===1?oldRoom:freshRoom});
  await h.open();await loadGroups(h);const old=await roomButton(h,oldRoom);
  const edit=transition!=='новая встреча',changeGroup=transition==='смена группы туда и обратно';
  if(changeGroup){chooseGroup(h,otherGroup);chooseGroup(h,group);}
  else{h.setEdit(false);if(edit)h.setEdit(true);await loadGroups(h);}
  assert.equal(h.$('roomHits').children.length,0);assert.equal(h.text('roomMessage'),'');
  const current=await roomButton(h,freshRoom),before=roomState(h);
  await old.click();assert.deepEqual(roomState(h),before);
  await addFresh(h,current,edit);
  assert.deepEqual(h.trace,[inspected,load,findRooms,...(changeGroup?[]:[load]),findRooms]);
 });
}
