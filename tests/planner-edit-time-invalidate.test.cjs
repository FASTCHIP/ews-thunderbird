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

async function setup(){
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
 $('plannerHome').append($('plannerPanel'));
 const create=(key,v)=>({kind:'create',owner:key,...v,recipients:v.required,token:'create'});
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),orgInspect:(_key,id)=>id===series.id?series:meeting,
  availability:(_key,p)=>({start:p.start,count:8,rows:[{email:owner,role:'Organizer',slots:'00000000'}],
   choices:[{index:0,start:p.start,end:new Date(Date.parse(p.start)+p.duration*60000).toISOString(),optionalConflicts:[]}]}),
  plannedCreate:create,meetCreate:create,
  orgPreview:(_key,_id,_stamp,kind,v)=>({kind,owner,old:meeting,...v,token:'edit',recipients:[attendee],resources:[]}),
  meetConfirm:()=>({accepted:true,verified:true}),orgList:()=>({items:[],pending:[]}),
  orgMasterRosterPreview:()=>({token:'series-edit',audience:{mode:'SendToAllAndSaveCopy',
   added:[added],removed:[],updates:[attendee],silent:[],moved:[]}}),
  orgMasterConfirm:()=>({verified:true})
 };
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
  else assert.match($('reviewText').textContent,/Время выбрано вручную без проверки занятости/u);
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
