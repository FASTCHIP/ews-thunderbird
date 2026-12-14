'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['roster-ui','planner-ui','organizer-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return {filename,source:readFileSync(filename,'utf8')};
});
const [owner,guest,added]=['owner','guest','added'].map(name=>`${name}@example.invalid`);
const day='2030-01-15',wall=time=>`${day}T${time}`,iso=time=>new Date(wall(time)).toISOString();
const clock=time=>new Date(wall(time)).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
const meeting={id:'meeting',stamp:'version',owner,subject:'Встреча',location:'',
 start:iso('08:00'),end:iso('08:15'),canChange:true,canCancel:true,complete:true,
 att:[{email:guest,role:'Required'}]};
const nearestText='Ближайшее подходящее время';
const pickedText='Время подставлено в черновик. Приглашение не отправлено.';
const staleText='Расписание устарело. Проверьте заново.';
const refusal='Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.';
const createBlocked='Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».';
const editBlocked='Ранее выбранное время больше не проверено. Проверьте занятость для текущего состава или явно оставьте время без проверки.';
const summary=(count,options)=>`Проверено адресов: ${count} из 30. ${options?`Доступных вариантов: ${options}. `:'Нет подтверждённого общего свободного времени. '}Это проверка, а не бронирование.`;
const label=(start,end,required)=>`Выбрано ${clock(start)}–${clock(end)}. Время подставлено в черновик. Проверка занятости: организатор — ${owner}; участники и ресурсы — ${required.join(', ')}.`;
const spec=(required=[guest],duration=15)=>({start:iso('09:00'),end:iso('10:30'),duration,required,optional:[],resources:[],rooms:[],includeOptional:false});
const availability=p=>['availability',owner,p];
const guard=p=>({spec:p,optionalConflicts:[]});

async function setup(edit){
 const elements=new Map(),trace=[];
 let active,indices=[3,1,0];
 class Element{
  constructor(tag){
   Object.assign(this,{tag,children:[],dataset:{},attrs:new Map(),listeners:new Map(),value:'',textContent:'',hidden:false,checked:false});
   this.picked=false;this.classList={toggle:(name,on)=>{assert.equal(name,'picked');this.picked=on;}};
  }
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  get disabled(){return this.locked===true;}
  set disabled(value){this.locked=!!value;if(value&&active===this)active=body;}
  contains(node){return node===this||this.children.some(child=>child.contains(node));}
  append(...nodes){for(const node of nodes){
   if(node.parentElement){const siblings=node.parentElement.children;siblings.splice(siblings.indexOf(node),1);}
   node.parentElement=this;this.children.push(node);
  }}
  replaceChildren(...nodes){
   if(active!==this&&this.contains(active))active=body;
   for(const node of this.children)node.parentElement=null;
   this.children=[];this.append(...nodes);
  }
  setAttribute(name,value){this.attrs.set(name,String(value));}
  getAttribute(name){return this.attrs.get(name)??null;}
  removeAttribute(name){this.attrs.delete(name);}
  addEventListener(name,fn){const listeners=this.listeners.get(name)||[];listeners.push(fn);this.listeners.set(name,listeners);}
  async fire(name,event){for(const fn of this.listeners.get(name)||[])await fn.call(this,event);return this['on'+name]?.(event);}
  querySelectorAll(selector){
   const match={button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,
    '[data-slot]':n=>'slot' in n.dataset}[selector];
   if(!match)return [];
   return this.children.flatMap(n=>[...(match(n)?[n]:[]),...n.querySelectorAll(selector)]);
  }
  focus(){if(this.isConnected&&!this.disabled)active=this;}
  scrollIntoView(){}
 }
 const body=new Element('body');active=body;
 const buttons=['planCheck','previewCreate','orgChange','rosterAdd','planManualTime','rosterManualTime'];
 function $(id){if(!elements.has(id))elements.set(id,new Element(buttons.includes(id)?'button':id));return elements.get(id);}
 const document={body,get activeElement(){return active;},getElementById:$,createElement:tag=>new Element(tag),
  querySelectorAll:selector=>body.querySelectorAll(selector)};
 body.append(...['plannerHome','orgPlannerHost','addressPickersHome','orgAddressHost','status',...buttons.slice(1)].map($));
 $('plannerHome').append($('plannerPanel'));
 $('plannerPanel').append(...['planCheck','planMessage','planLegend','timeline','planChoices','planSelection'].map($));
 $('orgRoster').tBodies=[new Element('tbody')];
 for(const id of ['orgPanel','replyPanel','personalForm','review','planSelection'])$(id).hidden=true;
 const refuse=()=>{throw Object.assign(new Error(refusal),{code:'SlotChanged'});};
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),orgInspect:()=>meeting,
  availability:(_key,p)=>{
   const at=minutes=>new Date(Date.parse(p.start)+minutes*60000).toISOString();
   return {start:p.start,count:6,rows:[{email:owner,role:'Organizer',slots:'200000'},
    ...p.required.map(email=>({email,role:'Required',slots:email===added?'020000':'000000'}))],
    choices:indices.map(index=>({index,start:at(index*15),end:at(index*15+p.duration),optionalConflicts:[]}))};
  },plannedCreate:refuse,orgPreview:refuse
 };
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  trace.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const {filename,source} of scripts)vm.runInContext(source,ctx,{filename});
 await new Promise(resolve=>setImmediate(resolve));
 $('start').value=wall('08:00');$('end').value=wall('08:15');
 $('required').value=guest;$('subject').value=meeting.subject;$('busy').value='Busy';$('sensitivity').value='Normal';
 if(edit){$('orgEvent').value=meeting.id;await ctx.OrganizerUI.open();}
 assert.equal($('status').textContent,'');
 assert.deepEqual(trace,[['inspect'],...(edit?[['orgInspect',owner,meeting.id]]:[])]);trace.length=0;
 assert.equal($('plannerPanel').parentElement,$(edit?'orgPlannerHost':'plannerHome'));
 for(const [id,value] of Object.entries({planDate:day,planFrom:'09:00',planUntil:'10:30',planDuration:'15'}))$(id).value=value;
 const click=button=>{button.focus();return button.fire('click');};
 const opener=$(edit?'orgChange':'previewCreate');
 return {$,trace,ui:ctx.PlannerUI,document,opener,click,
  check:(next=indices)=>{indices=next;return $('planCheck').fire('click');},
  grid:()=>$('timeline').querySelectorAll('button[data-index]'),
  nearest:()=>$('plannerPanel').querySelectorAll('button').filter(b=>b.textContent===nearestText),
  times:()=> (edit?['orgStart','orgEnd']:['start','end']).map(id=>$(id).value),
  submit:()=>{opener.focus();return edit?opener.fire('click'):$('newForm').fire('submit',{submitter:opener,preventDefault(){}});},
  async changeRoster(){if(edit){$('rosterEmail').value=added;await click($('rosterAdd'));}
   else{$('required').value=`${guest}, ${added}`;await $('required').fire('input');}}
 };
}

const pressed=buttons=>buttons.filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>Number(b.dataset.index));
function selection(h,index,start,end,p){
 assert.deepEqual(pressed(h.grid()),[index]);
 assert.deepEqual(pressed(h.$('planChoices').querySelectorAll('button[data-index]')),[index]);
 assert.equal(h.$('planSelection').hidden,false);
 assert.equal(h.$('planSelection').textContent,label(start,end,p.required));
 assert.equal(h.$('status').textContent,pickedText);
 assert.deepEqual(h.times(),[wall(start),wall(end)]);
 assert.deepEqual(structuredClone(h.ui.guard()),guard(p));
 const selected=h.grid().find(b=>Number(b.dataset.index)===index);
 assert.equal(selected.tabIndex,0);
 assert.equal(selected.getAttribute('aria-label'),`Выбрать ${clock(start)}–${clock(end)}`);
}
function noSelection(h){
 assert.equal(h.ui.guard(),null);
 assert.equal(h.$('planSelection').hidden,true);
 assert.equal(h.$('planSelection').textContent,'');
}

for(const edit of [false,true]){
 const form=edit?'Правка':'Создание';
 test(`${form}: ближайшая кнопка и линейка выбирают тот же проверенный слот`,async()=>{
  for(const shortcut of [true,false]){
   const h=await setup(edit);await h.check();
   assert.deepEqual(h.trace,[availability(spec())]);
   assert.equal(h.$('planMessage').textContent,summary(2,2));
   const [nearest]=h.nearest();assert.equal(h.nearest().length,1);
   const button=shortcut?nearest:h.grid().find(b=>Number(b.dataset.index)===1);
   for(let i=0;i<2;i++){
    await h.click(button);selection(h,1,'09:15','09:30',spec());
    assert.equal(h.document.activeElement,button);
    assert.deepEqual(h.trace,[availability(spec())]);
   }
  }
 });

 test(`${form}: перепроверка заменяет пропавший вариант, а при пустом ответе убирает кнопку`,async()=>{
  const h=await setup(edit);await h.check();
  const [old]=h.nearest();await h.click(old);
  await h.check([3]);noSelection(h);
  assert.equal(old.isConnected,false);
  assert.equal(h.$('planMessage').textContent,summary(2,1));
  assert.equal(h.document.activeElement,h.grid()[0]);
  const [replacement]=h.nearest();await h.click(replacement);
  selection(h,3,'09:45','10:00',spec());
  await h.check([]);
  assert.deepEqual(h.nearest(),[]);assert.deepEqual(h.grid(),[]);noSelection(h);
  assert.equal(replacement.isConnected,false);
  assert.equal(h.$('planMessage').textContent,summary(2,0));
  assert.equal(h.document.activeElement,h.$('planMessage'));
  await old.fire('click');assert.equal(h.$('status').textContent,staleText);
  assert.deepEqual(h.times(),[wall('09:45'),wall('10:00')]);
  assert.deepEqual(h.trace,[availability(spec()),availability(spec()),availability(spec())]);
 });

 for(const roster of [true,false])test(`${form}: смена ${roster?'состава':'длительности'} требует новой проверки`,async()=>{
  const h=await setup(edit);await h.check();
  const [old]=h.nearest();await h.click(old);
  if(roster)await h.changeRoster();
  else{h.$('planDuration').value='30';await h.$('planDuration').fire('input');}
  const gate=h.$(edit?'rosterTimeGate':'planTimeGate');
  assert.equal(gate.hidden,false);assert.deepEqual(h.nearest(),[]);noSelection(h);
  await old.fire('click');assert.equal(h.$('status').textContent,staleText);
  assert.deepEqual(h.times(),[wall('09:15'),wall('09:30')]);
  await h.submit();assert.equal(h.$('status').textContent,edit?editBlocked:createBlocked);
  assert.deepEqual(h.trace,[availability(spec())]);
  const current=roster?spec([guest,added]):spec([guest],30);
  await h.check();noSelection(h);assert.equal(gate.hidden,false);
  assert.equal(h.$('planMessage').textContent,roster?summary(3,1):summary(2,2));
  const [nearest]=h.nearest();assert.ok(nearest&&nearest!==old);
  await old.fire('click');assert.equal(h.$('status').textContent,staleText);noSelection(h);
  await h.click(nearest);
  if(roster)selection(h,3,'09:45','10:00',current);else selection(h,1,'09:15','09:45',current);
  assert.equal(gate.hidden,true);
  assert.deepEqual(h.trace,[availability(spec()),availability(current)]);
 });

 test(`${form}: SlotChanged на предпросмотре отзывает проверку, но сохраняет подпись и фокус`,async()=>{
  for(const shortcut of [true,false]){
   const h=await setup(edit);await h.check();
   await h.click(shortcut?h.nearest()[0]:h.grid()[0]);
   selection(h,1,'09:15','09:30',spec());
   const common={subject:meeting.subject,location:'',start:iso('09:15'),end:iso('09:30')};
   const preview=edit?['orgPreview',owner,meeting.id,meeting.stamp,'change',common,guard(spec())]:
    ['plannedCreate',owner,{...common,body:'',required:[guest],optional:[],resources:[],busy:'Busy',sensitivity:'Normal',categories:[]},guard(spec())];
   await h.submit();
   assert.deepEqual(h.trace,[availability(spec()),preview]);
   assert.equal(h.$('status').textContent,refusal);
   assert.equal(h.$('review').hidden,true);
   assert.equal(h.ui.guard(),null);assert.deepEqual(h.nearest(),[]);
   assert.equal(h.$('planSelection').hidden,false);
   assert.equal(h.$('planSelection').textContent,label('09:15','09:30',[guest]));
   assert.equal(h.document.activeElement,h.opener);
   assert.deepEqual(h.times(),[wall('09:15'),wall('09:30')]);
   await h.submit();assert.equal(h.$('status').textContent,edit?editBlocked:createBlocked);
   await h.click(h.$(edit?'rosterManualTime':'planManualTime'));noSelection(h);
   assert.deepEqual(h.trace,[availability(spec()),preview]);
  }
 });
}
