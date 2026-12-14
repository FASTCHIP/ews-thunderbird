'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const buttons=['orgChange','orgCancel','occPreview','occCancelPreview','rosterAdd','rosterReset','rosterManualTime'];
const warning='В Thunderbird 163 запись в Exchange отключена.';
const owner='box-1',other='box-2',single='meeting-1',series='series-1';
const start='2030-07-01T09:00:00Z',end='2030-07-01T10:00:00Z';
const items=[{id:single,title:'Разовая встреча',start},{id:series,title:'Еженедельная встреча',start,type:'RecurringMaster',startTz:'UTC'}];

function el(){
 const attrs=new Map();
 return {value:'',textContent:'',disabled:false,hidden:false,open:false,dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  setAttribute(name,value){attrs.set(name,value);},getAttribute(name){return attrs.get(name)??null;},removeAttribute(name){attrs.delete(name);}};
}
function harness({describe=()=>({writeWarning:warning}),omit=[],startupWarning}={}){
 const calls=[],writes=[],messages=[],ranges=[];
 const ids=['owner','status','orgEvent','orgPending','orgLoad','orgAbout','orgDetail','orgRoster','orgWarning',
  'orgEdit','orgCancelBox','orgSubject','orgLocation','orgStart','orgEnd','occBox','occDate',...buttons];
 const nodes=Object.fromEntries(ids.filter(id=>!omit.includes(id)).map(id=>[id,el()]));
 const $=id=>nodes[id]??null;
 $('owner').value=owner;
 $('orgDetail').hidden=true;
 $('orgRoster').tBodies=[el()];
 if($('orgWarning'))$('orgWarning').parentElement=$('orgDetail');
 $('orgDetail').before=node=>{node.parentElement=null;};
 if(startupWarning!==undefined)nodes.writeWarning={textContent:startupWarning};
 const pending=[{id:single,kind:'change'}],occPending=[{id:series,kind:'occChange',index:1,date:'2030-07-01'}];
 const methods={inspect:()=>describe($('owner').value),orgList:()=>({items,pending}),occPending:()=>occPending,
  orgInspect:(box,id)=>id===series?{
   kind:'seriesReadOnly',subject:items[1].title,owner:box,startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
   recurrence:{type:'Weekly',interval:1,days:['Monday'],range:{kind:'none',start:'2030-07-01'}},
   exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}
  }:{id,subject:items[0].title,owner:box,start,end,location:'',complete:true,canChange:true,canCancel:true,
   att:[{email:'guest@example.invalid',role:'Required',status:'Accept'}]}};
 for(const name of ['orgPreview','occPreview','occCancelPreview','meetConfirm','orgRecover','occRecover','saveJournal']){
  methods[name]=()=>{writes.push(name);assert.fail(`Недопустимый вызов ${name}`);};
 }
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...args]);assert.ok(Object.hasOwn(target,name),String(name));return target[name](...args);
 };}});
 const tell=text=>messages.push(text);
 const ctx=vm.createContext({$,api,document:{createElement:el},tell,busy:false,
  async work(fn){ctx.busy=true;for(const id of buttons)if($(id))$(id).disabled=true;
   try{return await fn();}finally{
   ctx.busy=false;
   // Как lock(false) на странице, в том числе после открытия карточки.
   for(const node of Object.values(nodes))node.disabled=node.dataset?.unavailable==='yes';
  }},
  timedInvitationRange(...args){ranges.push(args);return 'Время приглашения';},
  formatLocal:d=>d.toISOString(),localInstant:d=>d.toLocaleString(),RosterUI:{clear(){},start(){}},PlannerUI:{setEdit(){}},
  previewListedOccurrence:kind=>api[kind==='occCancel'?'occCancelPreview':'occPreview'](),
  review:()=>api.meetConfirm()});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 return {$,calls,writes,messages,ranges,ui:ctx.OrganizerUI,
  async choose(id){$('orgEvent').value=id;await $('orgEvent').onchange();},
  async tryWrites(){
   // Прямые вызовы обходят disabled, чтобы отдельно проверить защиту обработчиков.
   await $('orgChange').onclick();await $('orgCancel').onclick();
   await ctx.previewListedOccurrence('occurrence');await ctx.previewListedOccurrence('occCancel');
  },
  assertMode(readonly,reason=readonly?warning:''){
   for(const id of buttons.filter(id=>$(id))){
    assert.equal($(id).disabled,readonly,id);
    assert.equal($(id).getAttribute('aria-disabled'),readonly?'true':null,id);
   }
   if($('orgWarning'))assert.equal($('orgWarning').textContent,reason);
  }};
}

test('при выборе в режиме чтения кнопки отключены, показана причина; попытки правки не вызывают API',async()=>{
 const h=harness({startupWarning:warning});
 await h.choose(single);
 h.assertMode(true);
 assert.deepEqual(h.calls,[]);
 await h.tryWrites();
 h.assertMode(true);
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.writes,[]);
});

test('при writeWarning разовая встреча показывает время приглашения без возможности записи',async()=>{
 const h=harness();
 await h.choose(single);
 h.assertMode(true);
 assert.deepEqual(h.ranges,[]);
 await h.$('orgLoad').onclick();
 assert.deepEqual(h.ranges,[[start,end]]);
 assert.equal(h.$('orgAbout').textContent,`Разовая встреча\nОрганизатор: ${owner}\nВремя приглашения`);
 h.assertMode(true);
 assert.equal(h.$('orgDetail').hidden,false);
 assert.equal(h.$('orgEdit').hidden,true);
 assert.equal(h.$('orgCancelBox').hidden,true);
 const reads=[['inspect'],['inspect'],['orgInspect',owner,single]];
 assert.deepEqual(h.calls,reads);
 await h.tryWrites();
 h.assertMode(true);
 assert.deepEqual(h.calls,reads);
 assert.deepEqual(h.writes,[]);
});

for(const [label,description] of [['пустом writeWarning',{writeWarning:''}],['отсутствии writeWarning',{}]]){
 test(`при ${label} кнопки активны, предупреждения нет`,async()=>{
  const h=harness({describe:()=>description});
  await h.choose(single);await h.$('orgLoad').onclick();
  h.assertMode(false);
  assert.equal(h.$('orgEdit').hidden,false);
 });
}

test('повторное открытие в другом ящике пересчитывает режим, в том числе без поля writeWarning',async()=>{
 const h=harness({startupWarning:warning,describe:box=>box===owner?{writeWarning:warning}:{}});
 await h.ui.list();h.assertMode(true);
 assert.equal(h.$('orgDetail').hidden,true);
 assert.notEqual(h.$('orgWarning').parentElement,h.$('orgDetail'));
 h.$('orgEvent').value=single;
 h.$('owner').value=other;
 await h.$('orgLoad').onclick();h.assertMode(false);
 h.$('owner').value=owner;
 await h.$('orgLoad').onclick();h.assertMode(true);
 assert.deepEqual(h.calls,[['orgList',owner],['occPending',owner],['inspect'],['orgInspect',other,single],['inspect'],['orgInspect',owner,single]]);
});

test('нет предупреждения и отдельных кнопок в DOM: выбор и открытие не падают',async()=>{
 const h=harness({omit:['orgWarning','occPreview','rosterAdd']});
 await h.choose(single);await h.$('orgLoad').onclick();
 h.assertMode(true);
 assert.deepEqual(h.messages,[]);
});

test('запоздавший режим предыдущего ящика не перезаписывает текущий',async()=>{
 let resolve;
 const reply=new Promise(yes=>{resolve=yes;});
 const h=harness({describe:box=>box===owner?reply:{writeWarning:''}});
 const stale=h.choose(single);
 h.$('owner').value=other;
 await h.choose(single);
 resolve({writeWarning:warning});await stale;
 h.assertMode(false);
});

test('режим чтения сохраняет список, ответы и карточку серии без записей',async()=>{
 const h=harness({startupWarning:warning});
 await h.ui.list();
 assert.deepEqual(h.$('orgEvent').children.map(n=>n.value),[single,series]);
 for(const row of h.$('orgPending').children){
  const button=row.children[0];assert.equal(button.disabled,true);
  await button.onclick();
 }
 await h.choose(single);await h.$('orgLoad').onclick();
 const [reply]=h.$('orgRoster').tBodies[0].children;
 assert.equal(h.$('orgRoster').hidden,false);
 assert.equal(reply.children[2].textContent,'Принял');
 assert.equal(h.$('orgEdit').hidden,true);
 await h.choose(series);
 assert.equal(h.$('occBox').open,true);
 await h.$('orgLoad').onclick();
 assert.equal(h.$('orgDetail').hidden,false);
 assert.match(h.$('orgAbout').textContent,/Мастер серии.*только чтение/);
 assert.match(h.$('orgAbout').textContent,/Понедельник/);
 h.assertMode(true,warning+' Состав серии может быть неполным. Это не список рассылки.');
 assert.deepEqual(h.calls,[['orgList',owner],['occPending',owner],['orgInspect',owner,single],['orgInspect',owner,series]]);
 assert.deepEqual(h.writes,[]);
});
