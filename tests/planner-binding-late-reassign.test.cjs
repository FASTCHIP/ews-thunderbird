'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['roster-ui','planner-ui','organizer-ui','meetings'].map(name=>{
 const filename=`xpi/${name}.js`;
 return [readFileSync(filename,'utf8'),{filename}];
});
const owner='owner@example.invalid',guest='guest@example.invalid';
const wall=time=>`2030-01-15T${time}`,iso=time=>new Date(wall(time)).toISOString();
const meeting={id:'meeting',stamp:'version',owner,subject:'Встреча',location:'',
 start:iso('09:00'),end:iso('10:00'),canChange:true,canCancel:true,complete:true,
 att:[{email:guest,role:'Required'}]};

async function setup(edit){
 const elements=new Map(),initial=new Map(),listeners=new Map(),calls=[];
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[],
  addEventListener(type,fn,capture){
   if(!listeners.has(type))listeners.set(type,new Map());
   listeners.get(type).set(fn,capture===true);
  }};
 function element(tag){
  const handlers=new Map(),attrs=new Map();
  return {tag,value:'',textContent:'',children:[],dataset:{},hidden:false,checked:false,isConnected:true,
   focusCount:0,focus(){this.focusCount++;document.activeElement=this;},scrollIntoView(){},
   classList:{toggle(){}},append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},querySelectorAll(){return [];},
   contains(node){return node===this||this.children.some(child=>child.contains(node));},
   setAttribute(key,value){attrs.set(key,value);},getAttribute:key=>attrs.get(key)??null,
   removeAttribute:key=>attrs.delete(key),addEventListener(type,fn,capture){
    if(!handlers.has(type))handlers.set(type,new Map());
    handlers.get(type).set(fn,capture===true);
   },async fire(type,event={}){
    event.type=type;event.target=this;
    for(const [fn,capture] of listeners.get(type)||[])if(capture)fn(event);
    for(const [fn,capture] of handlers.get(type)||[])if(capture)fn(event);
    const result=this['on'+type]?.(event);
    for(const [fn,capture] of handlers.get(type)||[])if(!capture)await fn(event);
    for(const [fn,capture] of listeners.get(type)||[])if(!capture)fn(event);
    return result;
   }};
 }
 function $(id){
  if(!elements.has(id))elements.set(id,element(id));
  return elements.get(id);
 }
 document.body=element('body');document.activeElement=document.body;
 const target=$(edit?'orgChange':'newForm'),type=edit?'click':'submit',prop='on'+type;
 const opener=edit?target:$('previewCreate');
 let handler;
 Object.defineProperty(target,prop,{
  get:()=>handler,set(fn){if(!initial.has(target))initial.set(target,fn);handler=fn;}
 });
 for(const id of ['orgPanel','replyPanel','personalForm','review'])$(id).hidden=true;
 const refuse=async()=>{
  document.activeElement=document.body;
  throw Object.assign(Error('Занятость изменилась.'),{code:'SlotChanged'});
 };
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),orgInspect:()=>meeting,
  availability:(_key,p)=>({start:p.start,count:8,rows:[{email:owner,role:'Organizer',slots:'00000000'}],
   choices:[{index:1,start:iso('09:15'),end:iso('10:15'),optionalConflicts:[]}]}),
  plannedCreate:refuse,
  meetCreate:(key,draft)=>({kind:'create',owner:key,...draft,recipients:[guest]}),
  orgPreview:(key,_id,_stamp,kind,draft,guard)=>guard.spec?refuse():
   {kind,owner:key,old:meeting,...draft,recipients:[guest],resources:[]}
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const [source,options] of scripts)vm.runInContext(source,ctx,options);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 for(const [id,value] of Object.entries({start:wall('09:00'),end:wall('10:00'),required:guest,subject:meeting.subject}))$(id).value=value;
 if(edit){$('orgEvent').value=meeting.id;await ctx.OrganizerUI.open();}
 const ui=ctx.PlannerUI;
 assert.equal(typeof initial.get(target),'function');
 let replaced=0,prevented=0;
 return {$,ui,calls,opener,document,
  replace(){target[prop]=function(event){replaced++;return initial.get(target).call(this,event);};},
  fire:()=>target.fire(type,{preventDefault(){prevented++;}}),counts:()=>({replaced,prevented}),
  async pick(){
   for(const [id,value] of Object.entries({planDate:'2030-01-15',planFrom:'09:00',planUntil:'11:00',planDuration:'60'}))$(id).value=value;
   await $('planCheck').fire('click');await $('planChoices').children[0].fire('click');
  }};
}

for(const edit of [false,true])for(const [scenario,selected,late,rebind] of [
 ['исходный обработчик',true,false,false],
 ['поздняя замена',true,true,false],
 ['поздняя замена после повторной привязки',true,true,true],
 ['поздняя замена без выбранного слота',false,true,false]
])test(`${edit?'Правка':'Создание'}: ${scenario}`,async()=>{
 const h=await setup(edit),{$,ui,calls,opener,document}=h;
 if(rebind)ui.bind();
 if(late)h.replace();
 if(selected)await h.pick();
 const label=$('planSelection'),text=label.textContent,guard=structuredClone(ui.guard());
 if(selected){assert.ok(guard);assert.match(text,/Проверка занятости/u);assert.equal(label.hidden,false);}
 else assert.equal(guard,null);
 const at=calls.length;
 opener.focus();const focusCount=opener.focusCount;
 await h.fire();
 assert.deepEqual(h.counts(),{replaced:Number(late),prevented:Number(!edit)});
 const previews=calls.slice(at);
 assert.deepEqual(previews.map(([name])=>name),[edit?'orgPreview':selected?'plannedCreate':'meetCreate']);
 if(edit||selected)assert.deepEqual(previews[0].at(-1),guard??{});
 assert.equal($('review').hidden,selected);
 if(!selected)return;
 assert.equal($('status').textContent,'Занятость изменилась.');
 assert.equal(ui.guard(),null);
 assert.equal(label.textContent,text,'Отказ не должен стирать подпись проверенного времени');
 assert.equal(label.hidden,false);
 assert.equal(document.activeElement,opener);
 assert.equal(opener.focusCount,focusCount+1);
});
