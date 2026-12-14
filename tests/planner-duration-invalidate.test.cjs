'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['roster-ui','planner-ui','organizer-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 let source=readFileSync(filename,'utf8');
 // Негативная проба меняет только строковую копию скрипта в памяти.
 if(name==='planner-ui'&&process.env.MUTATE_PLANNER_PICK_RESET==='1'){
  const reset='pick=null;last=null;generation++;';
  assert.equal(source.split(reset).length,2);
  source=source.replace(reset,'last=null;generation++;');
 }
 return {filename,source};
});
const owner='owner@example.invalid',attendee='guest@example.invalid';
const day='2030-01-15',wall=time=>`${day}T${time}`,iso=time=>new Date(wall(time)).toISOString();
const meeting={id:'meeting',stamp:'version',owner,subject:'Встреча',location:'',
 start:iso('09:00'),end:iso('10:00'),canChange:true,canCancel:true,complete:true,
 att:[{email:attendee,role:'Required'}]};
const createBlocked='Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».';
const editBlocked='Ранее выбранное время больше не проверено. Проверьте занятость для текущего состава или явно оставьте время без проверки.';
const checked='Проверено адресов: 2 из 30. Доступных вариантов: 1. Это проверка, а не бронирование.';
const token='manual-preview';

async function setup(edit){
 const elements=new Map(),calls=[];
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
 const descendants=n=>n.children.flatMap(child=>[child,...descendants(child)]);
 function element(tag){
  const listeners=new Map(),attrs=new Map();
  return {tag,value:'',textContent:'',children:[],dataset:{},hidden:false,checked:false,
   classList:{toggle(){}},
   append(...nodes){for(const node of nodes){
    if(node.parentElement){const siblings=node.parentElement.children;siblings.splice(siblings.indexOf(node),1);}
    this.children.push(node);node.parentElement=this;
   }},
   replaceChildren(...nodes){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...nodes);},
   setAttribute(key,value){attrs.set(key,String(value));},getAttribute:key=>attrs.get(key)??null,
   removeAttribute:key=>attrs.delete(key),addEventListener(name,fn){listeners.set(name,fn);},
   fire(name,event){return (listeners.get(name)??this['on'+name])(event);},
   contains(node){return node===this||descendants(this).includes(node);},
   querySelectorAll(selector){const match={
    button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,
    '[data-slot]':n=>'slot' in n.dataset
   }[selector];return descendants(this).filter(match);},
   focus(){document.activeElement=this;},scrollIntoView(){}};
 }
 function $(id){if(!elements.has(id))elements.set(id,element(id));return elements.get(id);}
 document.body=element('body');document.activeElement=document.body;
 $('plannerHome').append($('plannerPanel'));
 const fields=['planDate','planFrom','planUntil','planDuration','includeOptional'].map($);
 $('plannerPanel').append(...fields,$('planTimeGate'));
 $('planTimeGate').append($('planManualTime'));
 $('rosterTimeGate').append($('rosterManualTime'));
 $('orgRoster').tBodies=[element('tbody')];
 $('newForm').reset=()=>{};

 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgInspect:()=>meeting,
  orgList:()=>({items:[],pending:[]}),
  occPending:()=>[],
  availability:(_key,p)=>{
   const count=(Date.parse(p.end)-Date.parse(p.start))/900000;
   const start=Date.parse(p.start)+900000;
   return {start:p.start,count,rows:[{email:owner,role:'Organizer',slots:'0'.repeat(count)},
    {email:attendee,role:'Required',slots:'0'.repeat(count)}],
    choices:[{index:1,start:new Date(start).toISOString(),end:new Date(start+p.duration*60000).toISOString(),optionalConflicts:[]}]};
  },
  meetCreate:(key,v)=>({kind:'create',owner:key,...v,recipients:[attendee],token}),
  plannedCreate:()=>assert.fail('Ручное время не должно уходить с подтверждённым слотом'),
  orgPreview:(key,_id,_stamp,kind,v)=>({kind,owner:key,old:meeting,...v,recipients:[attendee],resources:[],token}),
  meetConfirm:()=>({accepted:true,verified:true})
 };
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const {filename,source} of scripts)vm.runInContext(source,ctx,{filename});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 for(const [id,value] of Object.entries({start:wall('09:00'),end:wall('10:00'),required:attendee,subject:meeting.subject}))$(id).value=value;
 if(edit){$('orgEvent').value=meeting.id;await ctx.OrganizerUI.open();}
 assert.equal($('status').textContent,'');
 const host=$(edit?'orgPlannerHost':'plannerHome');
 assert.equal($('plannerPanel').parentElement,host);
 assert.equal($(edit?'plannerHome':'orgPlannerHost').contains($('plannerPanel')),false);
 for(const field of fields)assert.ok(host.contains(field));
 for(const [id,value] of Object.entries({planDate:day,planFrom:'09:00',planUntil:'11:00',planDuration:'60'}))$(id).value=value;
 return {$,ui:ctx.PlannerUI,calls,
  submit:()=>edit?$('orgChange').fire('click'):$('newForm').fire('submit',{preventDefault(){}})};
}

for(const edit of [false,true])for(const [field,value,changed] of [
 ['planDuration','90',{duration:90}],
 ['planFrom','08:45',{start:iso('08:45')}],
 ['planUntil','10:45',{end:iso('10:45')}]
])test(`${edit?'Правка':'Создание'}: ${field} отзывает подтверждённый слот`,async()=>{
 const {$,ui,calls,submit}=await setup(edit);
 const gate=$(edit?'rosterTimeGate':'planTimeGate'),selection=$('planSelection'),message=$('planMessage');
 const spec={start:iso('09:00'),end:iso('11:00'),duration:60,required:[attendee],optional:[],resources:[],rooms:[],includeOptional:false};
 const since=from=>calls.slice(from);
 async function check(expected){
  const from=calls.length;
  await $('planCheck').fire('click');
  assert.deepEqual(since(from),[['availability',owner,expected]]);
  assert.equal(message.textContent,checked);
 }
 function unselected(){
  assert.equal(ui.guard(),null,'Подтверждённый слот должен быть сброшен');
  assert.equal(ui.manual(),false);
  assert.equal(selection.hidden,true);
  assert.equal(selection.textContent,'');
  assert.equal(gate.hidden,false);
 }
 async function blocked(){
  const from=calls.length;
  await submit();
  assert.equal($('status').textContent,edit?editBlocked:createBlocked);
  assert.equal($('review').hidden,true);
  await $('send').fire('click');
  assert.deepEqual(since(from),[]);
 }
 await check(spec);
 await $('planChoices').children[0].fire('click');
 assert.deepEqual(structuredClone(ui.guard()),{spec,optionalConflicts:[]});
 assert.equal(selection.hidden,false);
 const clock=time=>new Date(wall(time)).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
 assert.equal(selection.textContent,`Выбрано ${clock('09:15')}–${clock('10:15')}. Время подставлено в черновик. Проверка занятости: организатор — ${owner}; участники и ресурсы — ${attendee}.`);
 assert.equal(gate.hidden,true);
 const savedStart=$(edit?'orgStart':'start'),savedEnd=$(edit?'orgEnd':'end');
 assert.equal(savedStart.value,wall('09:15'));
 assert.equal(savedEnd.value,wall('10:15'));
 if(edit){
  assert.equal($('start').value,wall('09:00'));
  assert.equal($('end').value,wall('10:00'));
 }

 const beforeInput=calls.length;
 $(field).value=value;
 await $(field).fire('input');
 assert.deepEqual(since(beforeInput),[]);
 unselected();
 assert.deepEqual($('timeline').children,[]);
 assert.deepEqual($('planChoices').children,[]);
 assert.equal(message.textContent,edit?'':createBlocked);
 await blocked();

 await check({...spec,...changed});
 assert.equal($('planChoices').children.length,1);
 unselected();
 await blocked();
 assert.equal(savedStart.value,wall('09:15'));
 assert.equal(savedEnd.value,wall('10:15'));

 const from=calls.length;
 await $(edit?'rosterManualTime':'planManualTime').fire('click');
 assert.equal(gate.hidden,true);
 assert.equal(ui.guard(),null);
 assert.equal(ui.manual(),!edit);
 if(edit)assert.equal($('status').textContent,'Будет использовано указанное время без проверки занятости.');
 else assert.equal(message.textContent,'Время будет использовано без проверки занятости. Приглашение не отправлено.');
 assert.deepEqual(since(from),[]);
 await submit();
 assert.equal($('status').textContent,'');
 assert.equal($('review').hidden,false);
 const previews=since(from);
 assert.equal(previews.length,1);
 const [[method,key,...args]]=previews;
 assert.equal(method,edit?'orgPreview':'meetCreate');
 assert.equal(key,owner);
 if(edit)assert.deepEqual(args,[meeting.id,meeting.stamp,'change',{
  subject:meeting.subject,location:'',start:iso('09:15'),end:iso('10:15')
 },{}]);
 else{
  assert.equal(args.length,1);
  assert.equal(args[0].start,iso('09:15'));
  assert.equal(args[0].end,iso('10:15'));
  assert.equal($('reviewText').textContent.split('\n').at(-2),'Время выбрано вручную без проверки занятости.');
 }
 await $('send').fire('click');
 assert.deepEqual(since(from+1),edit?
  [['meetConfirm',token],['orgList',owner],['occPending',owner]]:[['meetConfirm',token]]);
 assert.equal($('review').hidden,true);
 assert.equal(calls.filter(([name])=>name==='availability').length,2);
});

test('Правка: после смены длительности только выбор нового слота снимает предупреждение',async()=>{
 const {$,ui,calls,submit}=await setup(true);
 const from=calls.length,warning='Время выбрано вручную без проверки занятости.';
 async function review(guard){
  const before=calls.length;
  await submit();
  assert.equal($('review').hidden,false);
  assert.deepEqual(calls.slice(before).map(call=>call[0]),['orgPreview']);
  assert.deepEqual(calls.at(-1).at(-1),guard);
  const lines=$('reviewText').textContent.split('\n').filter(line=>line===warning);
  await $('cancel').fire('click');
  assert.equal($('review').hidden,true);
  return lines;
 }
 await $('planCheck').fire('click');
 await $('planChoices').children[0].fire('click');
 assert.equal(ui.guard().spec.duration,60);
 $('planDuration').value='90';await $('planDuration').fire('input');
 assert.equal($('rosterTimeGate').hidden,false);
 await $('rosterManualTime').fire('click');
 const manual=await review({});
 await $('planCheck').fire('click');
 const spec=calls.at(-1)[2];
 assert.equal(spec.duration,90);
 assert.equal(ui.guard(),null);
 const rechecked=await review({});
 await $('planChoices').children[0].fire('click');
 const picked=await review({spec,optionalConflicts:[]});
 assert.deepEqual(calls.slice(from).map(call=>call[0]),['availability','orgPreview','availability','orgPreview','orgPreview']);
 assert.deepEqual({manual,rechecked,picked},{manual:[warning],rechecked:[warning],picked:[]});
});
