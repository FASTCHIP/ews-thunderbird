'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const files=['roster-ui','planner-ui','organizer-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return {filename,source:readFileSync(filename,'utf8')};
});
const [owner,anna,ben]=['owner','anna','ben'].map(name=>`${name}@example.invalid`);
const day='2030-07-01',start=`${day}T09:00`,end=`${day}T10:00`;
const meeting={id:'meeting',stamp:'version',subject:'Встреча',location:'',owner,
 start:start+':00Z',end:end+':00Z',canChange:true,canCancel:true,complete:true,
 att:[{email:anna,role:'Required'}]};
const series={...meeting,id:'series',kind:'seriesReadOnly',startLocal:start,endLocal:end,startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:day,count:3}},
 exceptions:{modified:0,deleted:0},roster:{required:[anna],addresses:[anna],resources:[]}};
const formEvent={preventDefault(){}};
const writes=new Set(['meetCreate','plannedCreate','personalCreate','orgSubmit','orgPreview','meetConfirm','orgMasterConfirm']);
const descendants=node=>node.children.flatMap(child=>[child,...descendants(child)]);

async function setup(){
 const elements=new Map(),calls=[];
 const document={querySelectorAll:selector=>selector==='button'?
  [...elements.values()].flatMap(node=>node.querySelectorAll(selector)):[],getElementById:$,createElement:el};
 function el(tag){
  const listeners=new Map(),attrs=new Map();
  return {tag,children:[],dataset:{},value:'',textContent:'',checked:false,hidden:false,
   classList:{toggle(){}},append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},
   setAttribute(key,value){attrs.set(key,String(value));},getAttribute:key=>attrs.get(key)??null,
   removeAttribute:key=>attrs.delete(key),addEventListener(name,fn){listeners.set(name,fn);},
   async fire(name,event){await listeners.get(name)?.(event);return this['on'+name]?.(event);},
   contains(node){return descendants(this).includes(node);},
   querySelectorAll(selector){
    const match={button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,
     '[data-slot]':n=>'slot' in n.dataset}[selector];
    return match?descendants(this).filter(match):[];
   },focus(){document.activeElement=this;},scrollIntoView(){}};
 }
 function $(id){
  if(!elements.has(id))elements.set(id,el(id));
  return elements.get(id);
 }
 $('orgRoster').tBodies=[el('tbody')];
 for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
 const create=(key,v)=>({kind:'create',owner:key,...v,recipients:v.required,token:'create'});
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgInspect:(_key,id)=>id===series.id?series:meeting,
  availability:(_key,p)=>({start:p.start,count:4,rows:[{email:owner,role:'Organizer',slots:'0000'}],
   choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}),
  meetCreate:create,plannedCreate:create,
  orgPreview:(_key,_id,_stamp,kind,v)=>({kind,owner,old:meeting,...v,token:'edit',recipients:[anna,ben],resources:[]}),
  orgMasterRosterPreview:()=>({token:'series-edit',audience:{mode:'SendToAllAndSaveCopy',
   added:[ben],removed:[],updates:[anna],silent:[],moved:[]}}),
  meetConfirm:token=>api.orgSubmit(token),
  orgMasterConfirm:token=>api.orgSubmit(token),
  orgSubmit:token=>({accepted:true,verified:token==='edit'}),
  orgList:()=>({items:[],pending:[]}),occPending:()=>[],
 };
 // Каждая граница API записывается, даже если вызов не предусмотрен сценарием.
 const api=new Proxy(methods,{get(target,name){
  if(!Object.hasOwn(target,name)&&!writes.has(name))return undefined;
  return async(...args)=>{calls.push([name,...structuredClone(args)]);
   assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);return target[name](...args);};
 }});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const {filename,source} of files)vm.runInContext(source,ctx,{filename});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 const ui=ctx.PlannerUI;
 function time(){
  for(const [id,value] of Object.entries({start,end,required:anna,subject:meeting.subject,
   planDate:day,planFrom:'09:00',planUntil:'10:00',planDuration:'60'}))$(id).value=value;
 }
 async function open(id){$('orgEvent').value=id;await ctx.OrganizerUI.open();time();}
 async function pick(){
  await $('planCheck').fire('click');
  assert.ok($('planChoices').children[0],$('status').textContent);
  await $('planChoices').children[0].fire('click');
  assert.ok(ui.guard());assert.equal($('planSelection').hidden,false);
 }
 function cleared(){
  assert.equal(ui.guard(),null,'Подтверждённый слот должен быть сброшен');
  assert.equal(ui.manual(),false);assert.equal($('planSelection').hidden,true);
  assert.deepEqual($('timeline').children,[]);assert.deepEqual($('planChoices').children,[]);
 }
 const since=from=>calls.slice(from).map(([name])=>name);
 async function blocked(submit){
  const from=calls.length;
  await submit();
  assert.deepEqual(since(from),[]);
  assert.match($('status').textContent,/время больше не проверено/iu);
  assert.equal($('review').hidden,true);
 }
 return {$,ui,calls,open,pick,cleared,since,blocked};
}

test('RosterUI: добавление, роль, удаление и только notifyAll требуют нового выбора',async()=>{
 const {$,ui,calls,open,pick,cleared,since,blocked}=await setup();
 await open(meeting.id);
 const submit=()=>$('orgChange').fire('click');
 const row=email=>$('rosterMembers').children.find(n=>n.dataset.email===email);
 const add=()=>{$('rosterEmail').value=ben;return $('rosterAdd').fire('click');};
 const notify=()=>{$('rosterNotifyAll').checked=true;return $('rosterNotifyAll').fire('change');};
 for(const edit of [add,()=>{
  const role=row(ben).children.find(n=>n.tag==='select');role.value='Optional';return role.fire('change');
 },()=>row(ben).children.find(n=>n.dataset.remove==='yes').fire('click'),add,notify]){
  await pick();await edit();cleared();
  assert.equal($('rosterTimeGate').hidden,false);
  await blocked(submit);
 }
 let from=calls.length;
 await $('rosterManualTime').fire('click');
 assert.equal(ui.guard(),null);assert.equal($('rosterTimeGate').hidden,true);
 await submit();assert.deepEqual(since(from),['orgPreview']);
 assert.equal($('review').hidden,false);
 assert.deepEqual(calls.at(-1).at(-1),{});
 assert.equal(calls.at(-1)[5].notifyAll,true);
 await $('cancel').fire('click');
 from=calls.length;
 await pick();await submit();
 assert.deepEqual(calls[from][2].required,[anna,ben]);
 assert.deepEqual(calls.at(-1).at(-1).spec,calls[from][2]);
 assert.equal($('review').hidden,false);
 await $('send').fire('click');
 assert.deepEqual(since(from),['availability','orgPreview','meetConfirm','orgSubmit','orgList','occPending']);
 assert.deepEqual(calls.slice(from+4),[['orgList',owner],['occPending',owner]]);
 assert.deepEqual(calls[from+3],['orgSubmit','edit']);
});

test('RosterUI: скрытая кнопка ручного времени не отзывает слот для нового состава',async()=>{
 const {$,ui,calls,open,pick,since}=await setup();
 await open(meeting.id);
 const from=calls.length;
 await pick();
 $('rosterEmail').value=ben;await $('rosterAdd').fire('click');
 assert.equal($('rosterTimeGate').hidden,false);
 await $('rosterManualTime').fire('click');
 await pick();
 const spec=calls.at(-1)[2],guard={spec,optionalConflicts:[]};
 assert.deepEqual(spec.required,[anna,ben]);
 assert.deepEqual(structuredClone(ui.guard()),guard);
 assert.equal($('rosterTimeGate').hidden,true);
 await $('rosterManualTime').fire('click');
 assert.deepEqual(structuredClone(ui.guard()),guard);
 assert.equal($('rosterTimeGate').hidden,true);
 await $('orgChange').fire('click');
 assert.equal($('review').hidden,false);
 assert.deepEqual(calls.at(-1).at(-1),guard);
 assert.equal($('reviewText').textContent.includes('Время выбрано вручную без проверки занятости.'),false);
 await $('cancel').fire('click');
 assert.deepEqual(since(from),['availability','availability','orgPreview']);
});

test('#orgMasterRoster: правка адресов и только notifyAll сбрасывают слот и токен',async()=>{
 const {$,ui,calls,open,pick,cleared,since,blocked}=await setup();
 await open(series.id);
 const panel=$('orgDetail').children.find(n=>n.id==='orgMasterRoster');
 const control=id=>descendants(panel).find(n=>n.id==='orgMasterRoster'+id);
 const [required]=descendants(panel).filter(n=>n.tag==='textarea');
 const notify=control('NotifyAll'),preview=()=>control('PreviewBtn').fire('click');
 const confirm=()=>control('ConfirmBtn').fire('click');
 const submit=()=>$('newForm').fire('submit',formEvent);
 for(const edit of [()=>{required.value=`${anna}\n${ben}`;return required.fire('input');},
  ()=>{notify.checked=true;return notify.fire('change');}]){
  await pick();await preview();assert.equal(control('Result').hidden,false);
  assert.equal(control('ConfirmBtn').disabled,false);
  await edit();cleared();
  assert.equal(control('Result').hidden,true);assert.equal(control('ConfirmBtn').disabled,true);
  const from=calls.length;
  await confirm();assert.deepEqual(since(from),[]);
  await blocked(submit);
 }
 let from=calls.length;
 await $('planManualTime').fire('click');
 assert.equal(ui.manual(),true);assert.equal(ui.stale(),false);assert.equal(ui.guard(),null);
 await submit();assert.deepEqual(since(from),['meetCreate']);
 assert.equal($('review').hidden,false);
 assert.match($('reviewText').textContent,/время выбрано вручную/iu);
 await $('cancel').fire('click');
 from=calls.length;
 await pick();await submit();
 assert.deepEqual(since(from),['availability','plannedCreate']);
 assert.deepEqual(calls.at(-1).at(-1).spec,calls[from][2]);
 assert.equal($('review').hidden,false);
 assert.equal(ui.manual(),false);
 await $('cancel').fire('click');
 from=calls.length;
 await preview();await confirm();
 assert.deepEqual(since(from),['orgMasterRosterPreview','orgMasterConfirm','orgSubmit','orgList','occPending']);
 assert.deepEqual(calls.slice(from+1),[['orgMasterConfirm','series-edit'],['orgSubmit','series-edit'],['orgList',owner],['occPending',owner]]);
 assert.match(control('Message').textContent,/не подтверждено/iu);
 assert.equal(control('ConfirmBtn').disabled,true);
 assert.equal($('orgEvent').value,series.id);
 await confirm();assert.equal(calls.length,from+5);
 assert.deepEqual(calls[from].at(-1),{members:{required:[anna,ben],optional:[],resources:[]},notifyAll:true});
});
