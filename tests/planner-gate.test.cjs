const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');

test('lost preview, repeated check and tab switch cannot silently switch to manual time',async()=>{
  const elements=new Map();
  function element(){
    return {value:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes)},
      replaceChildren(...nodes){this.children=nodes},setAttribute(){},addEventListener(name,fn){this['on'+name]=fn},querySelectorAll(){return []}};
  }
  function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id)}
  const api={availability:async(k,p)=>({start:p.start,rows:[],count:1,
    choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]})};
  const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),tell(){},
    addresses:()=>[],formatLocal:d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  const ui=ctx.PlannerUI;
  ui.bind();$('owner').value='A';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
  $('planDate').value='2030-01-15';$('planFrom').value='09:00';$('planUntil').value='10:00';$('planDuration').value='60';
  const choose=()=>$('planChoices').children[0].onclick();
  assert.equal(ui.stale(),false);
  await $('planCheck').onclick();await choose();assert.ok(ui.guard());
  ui.invalidate();assert.equal(ui.guard(),null);assert.equal(ui.stale(),true);
  ui.clearResults();assert.equal(ui.stale(),true);assert.equal($('planTimeGate').hidden,false);
  const good=api.availability;api.availability=async()=>{throw Error('offline')};
  await assert.rejects($('planCheck').onclick(),/offline/);assert.equal(ui.stale(),true);
  api.availability=good;await $('planCheck').onclick();assert.equal(ui.stale(),true);
  await choose();assert.equal(ui.stale(),false);assert.ok(ui.guard());
  await $('planCheck').onclick();assert.equal(ui.stale(),true);
  await $('planManualTime').onclick();assert.equal(ui.stale(),false);assert.equal(ui.guard(),null);
});
