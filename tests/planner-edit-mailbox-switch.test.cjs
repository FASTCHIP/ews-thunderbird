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

function setup({search=hit,availability=result}={}){
 function element(tag,id=''){
  const listeners=new Map(),attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,parentElement:null,
   append(...nodes){for(const node of nodes){
    if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(n=>n!==node);
    node.parentElement=this;this.children.push(node);
   }},
   replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];text='';this.append(...nodes);},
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
 for(const key of [first,second,unready]){
  const option=element('option');option.value=key;option.textContent=email(key);$('owner').append(option);
 }
 $('directorySourceGal').checked=true;$('includeOptional').checked=true;
 $('planFrom').value='09:00';$('planUntil').value='10:00';
 const trace=[],tell=text=>{$('status').textContent=text;};let busy=false;
 const api={
  async orgInspect(key,item){trace.push(['inspect',key,item]);return {owner:email(key),id:item,stamp:'version',
   subject:'Встреча',location:'',start:originalStart,end:start,canChange:true,canCancel:true,complete:true,
   att:[{email:attendee,role:'Required'}]};},
  async directorySearch(key,q,source){trace.push(['search',key,source,q]);return search(key,q,source);},
  async availability(key,request){trace.push(['availability',key,structuredClone(request)]);return availability(key,request);},
  async orgPreview(key,item){trace.push(['preview',key,item]);throw Error('Неожиданный предпросмотр.');}
 };
 const ctx=vm.createContext({$,api,document:{createElement:tag=>element(tag)},tell,formatLocal,dates:()=>'',
  localIso:input=>new Date(input.value).toISOString(),async work(fn){
   if(busy)return;busy=true;tell('');try{return await fn();}catch(e){tell(e.message);}finally{busy=false;}
  }});
 for(const script of scripts)script.runInContext(ctx);
 for(const ui of [ctx.RosterUI,ctx.PlannerUI,ctx.OrganizerUI])ui.bind();
 return {$,trace,text:id=>$(id).textContent,guard:()=>structuredClone(ctx.PlannerUI.guard()),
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
