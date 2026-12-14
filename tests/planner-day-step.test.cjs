const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

process.env.TZ='Europe/Berlin';
const planner=fs.readFileSync(require.resolve('../xpi/planner-ui.js'),'utf8');
const roster=fs.readFileSync(require.resolve('../xpi/roster-ui.js'),'utf8');
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const previous='Предыдущий день',next='Следующий день';
const owner='owner@example.invalid';
const attendees=[{role:'Required',email:'required@example.invalid'},
  {role:'Optional',email:'optional@example.invalid'},{role:'Resource',email:'room@example.invalid'}];

function setup(){
  const elements=new Map(),requests=[];
  let active,workCalls=0,focusCalls=0;
  class Element{
    constructor(tag){
      this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.value='';
      this.listeners=new Map();this.classList={toggle(){}};
    }
    insert(index,child){
      const parent=child.parentElement;
      if(parent)parent.children.splice(parent.children.indexOf(child),1);
      child.parentElement=this;this.children.splice(index,0,child);
    }
    append(...children){for(const child of children)this.insert(this.children.length,child);}
    after(...siblings){
      const parent=this.parentElement;
      let index=parent.children.indexOf(this)+1;
      for(const sibling of siblings)parent.insert(index++,sibling);
    }
    replaceChildren(...children){
      for(const child of this.children){if(active===child)active=null;child.parentElement=null;}
      this.children=[];this.append(...children);
    }
    setAttribute(name,value){this.attributes[name]=String(value);}
    addEventListener(type,listener){
      if(!this.listeners.has(type))this.listeners.set(type,new Set());
      this.listeners.get(type).add(listener);
    }
    dispatchEvent(event){
      this['on'+event.type]?.(event);
      for(const listener of this.listeners.get(event.type)||[])listener(event);
      if(event.bubbles)this.parentElement?.dispatchEvent(event);
    }
    querySelectorAll(selector){
      const match={button:e=>e.tagName==='BUTTON','button[data-index]':e=>e.tagName==='BUTTON'&&e.dataset.index!==undefined,
        '[data-slot]':e=>e.dataset.slot!==undefined}[selector];
      assert.ok(match,selector);
      return this.children.flatMap(e=>[...(match(e)?[e]:[]),...e.querySelectorAll(selector)]);
    }
    matches(selector){assert.equal(selector,':disabled');return !!(this.disabled||this.fieldsetDisabled);}
    focus(){active=this;focusCalls++;}
    scrollIntoView(){}
  }
  function $(id){if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}
  const date=new Element('input'),label=new Element('label'),row=new Element('div');
  elements.set('planDate',date);date.type='date';label.append(date);row.append(label);$('plannerPanel').append(row);
  $('plannerHome').append($('plannerPanel'));
  for(const [id,value] of Object.entries({owner,required:attendees[0].email,optional:attendees[1].email,
    resources:attendees[2].email,start:'2030-01-31T08:00',end:'2030-01-31T08:30',
    orgStart:'2030-01-31T08:00',orgEnd:'2030-01-31T08:30',planDate:'2030-01-31',
    planFrom:'09:00',planUntil:'11:00',planDuration:'45'}))$(id).value=value;
  $('includeOptional').checked=true;
  const api=new Proxy({async availability(key,p){
    requests.push({key,...p});
    const end=new Date(Date.parse(p.start)+p.duration*60000).toISOString();
    return {start:p.start,count:3,rows:[{role:'Organizer',email:key,slots:'000'}],
      choices:[{index:0,start:p.start,end,optionalConflicts:[]}]};
  }},{get(target,method){assert.ok(Object.hasOwn(target,method),`unexpected API call: ${method}`);return target[method];}});
  const ctx=vm.createContext({$,document:{createElement:tag=>new Element(tag)},Event,api,busy:false,
    work:fn=>{workCalls++;return fn();},tell(){},addresses:s=>s?s.split(','):[],formatLocal});
  vm.runInContext(roster,ctx,{filename:'xpi/roster-ui.js'});
  vm.runInContext(planner,ctx,{filename:'xpi/planner-ui.js'});
  const ui=ctx.PlannerUI;
  ui.bind();
  const name=b=>b.attributes['aria-label']||b.textContent;
  const controls=()=>$('plannerPanel').querySelectorAll('button').filter(b=>[previous,next].includes(name(b)));
  const step=title=>{
    const b=controls().find(b=>name(b)===title);
    assert.ok(b,`missing button: ${title}`);b.dispatchEvent(new Event('click',{bubbles:true}));
    return b;
  };
  return {$,ui,ctx,date,row,label,name,controls,step,requests,active:()=>active,focusCalls:()=>focusCalls,
    workCalls:()=>workCalls,check:()=>$('planCheck').onclick()};
}

const preserved=['planDuration','planFrom','planUntil','includeOptional','required','optional','resources','start','end','orgStart','orgEnd'];
const values=h=>preserved.map(id=>[h.$(id).value,h.$(id).checked]);
function pick(button){
  const handlers=[...button.listeners.get('click')];
  assert.equal(handlers.length,1);
  return handlers[0]();
}

test('steps both ways with a bubbling input, without moving focus or checking availability',async()=>{
  const h=setup(),[back,forward]=h.controls(),before=values(h),events=[];
  assert.deepEqual(h.controls().map(h.name),[previous,next]);
  assert.deepEqual(h.row.children,[h.label,back,forward]);
  for(const b of [back,forward])assert.equal(b.type,'button');
  h.row.addEventListener('input',()=>events.push(h.date.value));
  forward.focus();h.step(next);
  assert.equal(h.date.value,'2030-02-01');
  assert.equal(h.active(),forward);
  assert.equal(h.focusCalls(),1);
  back.focus();h.step(previous);
  assert.equal(h.date.value,'2030-01-31');
  assert.equal(h.active(),back);
  assert.equal(h.focusCalls(),2);
  assert.deepEqual(events,['2030-02-01','2030-01-31']);
  assert.deepEqual(values(h),before);
  assert.equal(h.workCalls(),0);
  assert.deepEqual(h.requests,[]);
  await h.check();
  assert.equal(h.requests.length,1);
  assert.equal(formatLocal(new Date(h.requests[0].start)),'2030-01-31T09:00');
});

test('calendar boundaries include leap days, year rollover and both DST changes',()=>{
  const h=setup();
  for(const [from,to] of [['2024-02-28','2024-02-29'],['2024-02-29','2024-03-01'],
    ['2100-02-28','2100-03-01'],['2024-12-31','2025-01-01'],
    ['2030-03-31','2030-04-01'],['2030-10-27','2030-10-28'],['0099-12-31','0100-01-01']]){
    h.date.value=from;
    h.step(next);assert.equal(h.date.value,to);
    h.step(previous);assert.equal(h.date.value,from);
  }
  assert.notEqual(new Date('2030-03-31T00:00').getTimezoneOffset(),new Date('2030-04-01T00:00').getTimezoneOffset());
  assert.notEqual(new Date('2030-10-27T00:00').getTimezoneOffset(),new Date('2030-10-28T00:00').getTimezoneOffset());
});

test('invalid, out-of-range and locked steps do not dispatch input',()=>{
  const h=setup();let events=0;
  h.date.addEventListener('input',()=>events++);
  for(const value of ['','2030-2-01','2030-02-29','2030-04-31','0000-01-01','2030-00-01']){
    h.date.value=value;h.step(next);h.step(previous);assert.equal(h.date.value,value);
  }
  h.date.value=h.date.min='2030-01-31';h.date.max='2030-02-01';
  h.step(previous);assert.equal(h.date.value,h.date.min);
  h.ctx.busy=true;h.step(next);assert.equal(h.date.value,h.date.min);h.ctx.busy=false;
  for(const el of [h.date,h.controls()[1]]){
    el.disabled=true;h.step(next);assert.equal(h.date.value,h.date.min);el.disabled=false;
  }
  h.date.fieldsetDisabled=true;h.step(next);assert.equal(h.date.value,h.date.min);h.date.fieldsetDisabled=false;
  assert.equal(events,0);
  h.step(next);assert.equal(h.date.value,h.date.max);
  h.step(next);assert.equal(h.date.value,h.date.max);
  h.step(previous);assert.equal(h.date.value,h.date.min);
  assert.equal(events,2);
  assert.equal(h.workCalls(),0);
});

test('a picked slot is cleared and stays stale after returning to its day',async()=>{
  const h=setup();await h.check();
  const choice=h.$('planChoices').children[0];await pick(choice);
  assert.ok(h.ui.guard());assert.equal(h.$('planSelection').hidden,false);
  const before=values(h);
  h.step(next);h.step(previous);
  assert.equal(h.ui.guard(),null);
  assert.equal(h.ui.stale(),true);
  assert.equal(h.ui.manual(),false);
  assert.equal(h.$('planTimeGate').hidden,false);
  assert.equal(h.$('planSelection').hidden,true);
  assert.equal(h.$('planSelection').textContent,'');
  assert.equal(h.$('planLegend').hidden,true);
  assert.deepEqual(h.$('planChoices').children,[]);
  assert.deepEqual(h.$('timeline').children,[]);
  assert.ok(!h.$('plannerPanel').querySelectorAll('button').some(b=>h.name(b)==='Ближайшее подходящее время'));
  assert.deepEqual(values(h),before);
  assert.equal(h.requests.length,1);
  await assert.rejects(pick(choice),/Расписание устарело/);
  h.step(next);
  await h.check();
  assert.equal(h.requests.length,2);
  assert.equal(formatLocal(new Date(h.requests[1].start)),'2030-02-01T09:00');
  assert.equal(h.ui.stale(),true);
  assert.equal(h.ui.guard(),null);
});

test('existing controls move with the planner and the organizer roster keeps its roles and stale gate',async()=>{
  const h=setup(),buttons=h.controls();
  h.ctx.RosterUI.start({owner,canChange:true,att:attendees});
  h.ui.setEdit({owner});h.ui.bind();h.ui.bind();
  assert.equal(h.$('plannerPanel').parentElement,h.$('orgPlannerHost'));
  assert.deepEqual(h.controls(),buttons);
  h.$('planDuration').value='45';
  await h.check();
  await pick(h.$('planChoices').children[0]);
  const before=values(h),members=[...h.$('rosterMembers').children];
  h.step(next);
  assert.equal(h.date.value,'2030-02-01');
  assert.deepEqual(h.$('rosterMembers').children,members);
  for(const {role,email} of attendees)assert.deepEqual(Array.from(h.ctx.RosterUI.list(role)),[email]);
  assert.deepEqual(values(h),before);
  assert.equal(h.ui.guard(),null);
  assert.equal(h.$('rosterTimeGate').hidden,false);
  assert.throws(()=>h.ctx.RosterUI.draft(),/больше не проверено/);
  assert.equal(h.requests.length,1);
  h.ui.setEdit(null);h.ui.bind();
  assert.equal(h.$('plannerPanel').parentElement,h.$('plannerHome'));
  assert.deepEqual(h.controls(),buttons);
});
