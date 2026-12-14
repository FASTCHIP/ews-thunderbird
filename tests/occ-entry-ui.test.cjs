'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/organizer-ui.js','utf8');
const start='2030-07-02T06:30:00Z';
const rows=['recurring','Occurrence','Exception','Single'].map(type=>({id:type,title:type,type,start,startTz:'America/Los_Angeles'}));
rows.push({id:'legacy',title:'Без типа',start});

async function harness(missing=[]){
 const el=()=>({value:'',dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){}});
 const ids=['owner','orgEvent','orgPending','orgDetail','orgEdit','orgCancelBox','orgReason','orgWarning',
  'orgAbout','orgRoster','orgLoad','orgRefresh','orgChange','orgCancel','orgStart','orgEnd','occBox','occDate'];
 const nodes=new Map(ids.filter(id=>!missing.includes(id)).map(id=>[id,el()]));
 const $=id=>nodes.get(id)??null;
 $('owner').value='organizer';
 const select=$('orgEvent'),box=$('occBox'),date=$('occDate'),calls=[];
 if(select)Object.defineProperty(select,'selectedOptions',{get(){return this.children.filter(n=>n.value===this.value);}});
 if(box)Object.assign(box,{hidden:true,open:false});
 let focused=null;
 if(date)date.focus=()=>{focused=date;};
 if($('orgRoster'))$('orgRoster').tBodies=[el()];
 const api=new Proxy({orgList:()=>({items:rows,pending:[]}),occPending:()=>[]},{get(target,name){
  return (...args)=>{calls.push([name,...args]);assert.ok(Object.hasOwn(target,name),String(name));return target[name](...args);};
 }});
 const ctx=vm.createContext({$,api,document:{createElement:el},RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 await ctx.OrganizerUI.list();
 calls.length=0;
 function choose(id){select.value=id;select.onchange();}
 return {box,date,choose,calls,get focused(){return focused;}};
}

test('выбор строки серии раскрывает форму и подставляет дату в поясе серии без вызовов API',async()=>{
 for(const type of ['recurring','Occurrence','Exception']){
  const h=await harness();
  h.choose(type);
  assert.equal(h.box.hidden,false);
  assert.equal(h.box.open,true);
  assert.equal(h.date.value,'2030-07-01');
  assert.equal(h.focused,h.date);
  assert.deepEqual(h.calls,[]);
 }
});

test('выбор разовой встречи оставляет форму серии закрытой',async()=>{
 const h=await harness();
 h.choose('Single');
 assert.equal(h.box.open,false);
 h.choose('legacy');
 assert.equal(h.box.hidden,true);
 assert.equal(h.box.open,false);
 assert.equal(h.date.value,'');
 assert.equal(h.focused,null);
 assert.deepEqual(h.calls,[]);
});

test('указанная дата экземпляра сохраняется',async()=>{
 const h=await harness();
 h.date.value='2030-06-30';
 h.choose('Exception');
 assert.equal(h.box.open,true);
 assert.equal(h.date.value,'2030-06-30');
 assert.equal(h.focused,h.date);
 assert.deepEqual(h.calls,[]);
});

test('отсутствующие элементы и пустой выбор не вызывают ошибок',async()=>{
 for(const missing of [[],['occBox'],['occDate'],['occBox','occDate','orgRoster','orgDetail'],['orgEvent','orgLoad','orgStart']]){
  const h=await harness(missing);
  if(!missing.includes('orgEvent')){
   assert.doesNotThrow(()=>h.choose(''));
   assert.doesNotThrow(()=>h.choose('Occurrence'));
  }
  assert.deepEqual(h.calls,[]);
 }
});
