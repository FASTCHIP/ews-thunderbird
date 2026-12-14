'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const filename='xpi/planner-ui.js';
const source=readFileSync(filename,'utf8');
const organizer='organizer@example.invalid',key='calendar-key';
const [zoe,anna,ben,room,mic]=['zoe','anna','ben','room','mic'].map(name=>`${name}@example.invalid`);
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const emails=text=>text.match(/[a-z0-9._-]+@example\.invalid\b/gi)||[];

function setup(){
 const elements=new Map(),calls=[];
 class Element{
  constructor(tag){
   this.tag=tag;this.children=[];this.dataset={};this.attributes={};
   this.value='';this.textContent='';this.classList={toggle(){}};
  }
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(name,value){this.attributes[name]=String(value);}
  addEventListener(name,fn){this['on'+name]=fn;}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  querySelectorAll(selector){
   const match={ 'button[data-index]':e=>e.tag==='button'&&'index' in e.dataset,
    '[data-slot]':e=>'slot' in e.dataset }[selector];
   assert.ok(match,selector);
   return this.children.flatMap(child=>[...(match(child)?[child]:[]),...child.querySelectorAll(selector)]);
  }
  focus(){document.activeElement=this;}
  scrollIntoView(){}
 }
 function $(id){
  if(!elements.has(id))elements.set(id,new Element(id));
  return elements.get(id);
 }
 const body=new Element('body'),document={body,activeElement:body,createElement:tag=>new Element(tag)};
 const api={async availability(k,p){
  calls.push([k,structuredClone(p)]);
  assert.equal(k,key);
  // PlannerWire возвращает строки в порядке почтовых ящиков запроса, включая optional.
  const rows=[{email:organizer,role:'Organizer',slots:'00'}];
  for(const [field,role] of [['required','Required'],['optional','Optional'],['resources','Resource']]){
   for(const email of p[field])rows.push({email:email.toLowerCase(),role,slots:'00'});
  }
  const end=new Date(Date.parse(p.start)+15*60000).toISOString();
  return {start:p.start,count:2,rows,choices:[{index:0,start:p.start,end,optionalConflicts:[]}]};
 }};
 const ctx=vm.createContext({$,document,api,work:fn=>fn(),tell(){},formatLocal,
  addresses:s=>s.split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean)});
 vm.runInContext(source,ctx,{filename});
 ctx.PlannerUI.bind();
 for(const [id,value] of Object.entries({owner:key,planDate:'2030-01-15',planFrom:'09:00',
  planUntil:'09:30',planDuration:'15',required:`${zoe.toUpperCase()}, ${anna}`,optional:ben,resources:`${room};${mic}`}))$(id).value=value;
 $('includeOptional').checked=false;
 return {$,calls,ui:ctx.PlannerUI,check:()=>$('planCheck').onclick(),
  slot:id=>$(id).querySelectorAll('button[data-index]')[0]};
}

const original=[organizer,zoe,anna,ben,room,mic];
function selection(h,expected){
 const label=h.$('planSelection'),message=h.$('planMessage').textContent;
 assert.equal(label.hidden,false);
 assert.match(label.textContent,/Выбрано .+\. Время подставлено в черновик\./u);
 assert.deepEqual(emails(label.textContent),expected);
 assert.doesNotMatch(label.textContent,/calendar-key/u);
 assert.match(message,/Проверено адресов:/u);
 assert.doesNotMatch(message,/Время подставлено в черновик/u);
 assert.deepEqual(emails(message),[]);
 return label.textContent;
}
function cleared(h){
 assert.equal(h.$('planSelection').hidden,true);
 assert.equal(h.$('planSelection').textContent,'');
 assert.equal(h.ui.guard(),null);
}

test('Подпись слота на линейке перечисляет адреса в порядке запроса занятости',async()=>{
 const h=setup();await h.check();
 assert.equal(h.calls.length,1);
 const [k,p]=h.calls[0];
 assert.equal(k,key);
 assert.deepEqual([p.required,p.optional,p.resources],[[zoe.toUpperCase(),anna],[ben],[room,mic]]);
 assert.equal(p.includeOptional,false);
 await h.slot('timeline').onclick();selection(h,original);
 assert.equal(h.$('start').value,'2030-01-15T09:00');
 assert.equal(h.$('end').value,'2030-01-15T09:15');
});

test('Повторная проверка и выбор того же слота не дописывают адреса',async()=>{
 const h=setup();await h.check();
 const slot=h.slot('planChoices');await slot.onclick();
 const first=selection(h,original);
 await h.check();cleared(h);
 assert.deepEqual(h.calls,[h.calls[0],h.calls[0]]);
 assert.equal(h.slot('planChoices'),slot);
 await slot.onclick();assert.equal(selection(h,original),first);
 await slot.onclick();assert.equal(selection(h,original),first);
});

test('Новый состав заменяет адреса в подписи, сброс удаляет её',async()=>{
 const h=setup();await h.check();await h.slot('timeline').onclick();
 const first=selection(h,original);
 h.$('required').value=ben;h.$('optional').value='';h.$('resources').value=mic;
 h.$('required').oninput();cleared(h);
 await h.check();await h.slot('planChoices').onclick();
 assert.notEqual(selection(h,[organizer,ben,mic]),first);
 h.ui.invalidate();cleared(h);
});
