const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync(require.resolve('../xpi/planner-ui.js'),'utf8');
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);

function setup(){
  const elements=new Map(),calls=[];
  let active,busy=false,indices=[3,0,1,1,4,2],respond;
  class Element{
    constructor(tag){
      this.tag=tag;this.children=[];this.dataset={};this.attributes={};this.value='';
      this.index=tag==='button'?0:-1;this.classList={toggle(){}};
    }
    get isConnected(){return this===body||!!this.parentElement?.isConnected;}
    get disabled(){return this.locked===true;}
    set disabled(value){this.locked=value;if(value&&active===this)active=body;}
    contains(other){return this===other||this.children.some(child=>child.contains(other));}
    append(...children){for(const child of children){child.parentElement=this;this.children.push(child);}}
    replaceChildren(...children){
      if(active!==this&&this.contains(active))active=body;
      for(const child of this.children)child.parentElement=null;
      this.children=[];this.append(...children);
    }
    setAttribute(name,value){this.attributes[name]=String(value);}
    addEventListener(name,fn){this['on'+name]=fn;}
    querySelectorAll(selector){
      const match={button:e=>e.tag==='button','button[data-index]':e=>e.tag==='button'&&e.dataset.index!==undefined,
        '[data-slot]':e=>e.dataset.slot!==undefined}[selector];
      assert.ok(match,selector);
      const result=[];
      function visit(node){for(const child of node.children){if(match(child))result.push(child);visit(child);}}
      visit(this);return result;
    }
    focus(){if(this.isConnected&&!this.disabled&&(this.tag==='button'||this.tabIndexSet))active=this;}
    get tabIndex(){return this.index;}
    set tabIndex(value){this.index=value;this.tabIndexSet=true;}
    scrollIntoView(){}
  }
  const body=new Element('body');active=body;
  function $(id){
    if(!elements.has(id))elements.set(id,new Element(id==='planCheck'?'button':id));
    return elements.get(id);
  }
  const panel=$('plannerPanel'),timeline=$('timeline');
  body.append(panel);panel.append($('planCheck'),$('planMessage'),$('planChoices'),timeline,$('planLegend'),$('planSelection'));
  // Model a narrow scroll container; the page itself fits its viewport.
  timeline.clientWidth=160;
  Object.defineProperty(timeline,'scrollWidth',{get(){
    const columns=timeline.children[0]?.children[1]?.children[0]?.children.length??0;
    return Math.max(timeline.clientWidth,columns*48);
  }});
  const document={body,documentElement:{clientWidth:240,scrollWidth:240},
    get activeElement(){return active;},createElement:tag=>new Element(tag)};
  const api=Object.freeze({async availability(key,spec){
    calls.push([key,{...spec}]);
    const iso=minutes=>new Date(Date.parse(spec.start)+minutes*60000).toISOString();
    await new Promise(resolve=>{respond=resolve;});
    return {start:spec.start,count:6,rows:[{email:key,role:'Organizer',slots:'002040'}],
      choices:indices.map(index=>({index,start:iso(index*15),end:iso(index*15+spec.duration),optionalConflicts:[]}))};
  }});
  async function work(fn){
    if(busy)return;
    busy=true;
    for(const button of body.querySelectorAll('button'))button.disabled=true;
    try{return await fn();}
    finally{busy=false;for(const button of body.querySelectorAll('button'))button.disabled=false;}
  }
  const ctx=vm.createContext({$,document,api,work,tell(){},addresses:()=>[],formatLocal});
  vm.runInContext(source,ctx,{filename:'xpi/planner-ui.js'});
  ctx.PlannerUI.bind();
  for(const [id,value] of Object.entries({owner:'owner@example.invalid',start:'2030-01-15T08:00',end:'2030-01-15T08:15',
    planDate:'2030-01-15',planFrom:'09:00',planUntil:'10:30',planDuration:'15'}))$(id).value=value;
  return {$,document,calls,ui:ctx.PlannerUI,query:id=>$(id).querySelectorAll('button[data-index]'),
    async check(next=indices,during=()=>{}){
      indices=next;const done=$('planCheck').onclick();
      try{during();}finally{respond();await done;}
    }};
}

const index=b=>Number(b.dataset.index);

test('checks focus the first slot and identical refreshes retain connected slot nodes',async()=>{
  const h=setup();h.$('planCheck').focus();await h.check();
  const grid=h.query('timeline'),quick=h.query('planChoices'),first=grid[0];
  assert.equal(index(first),0);
  assert.ok(first.isConnected);
  assert.ok(h.document.activeElement===first,'the first timeline slot receives focus');
  await h.check(undefined,()=>assert.ok(first.isConnected));
  assert.ok(h.query('timeline')[0]===first,'the timeline slot is not replaced');
  assert.ok(h.query('planChoices')[0]===quick[0],'the quick slot is not replaced');
  assert.ok(first.isConnected);
  assert.ok(h.document.activeElement===first,'the retained slot keeps focus');
  assert.equal(h.calls.length,2);
  assert.equal(h.calls[0][0],'owner@example.invalid');
  assert.equal(h.calls[0][1].duration,15);
  assert.deepEqual(h.calls[1],h.calls[0]);
  await first.onclick();
  assert.equal(h.ui.guard().spec.start,h.calls[1][1].start);
  assert.equal(h.calls.length,2);
});

test('a removed selected slot hands focus to the message or first remaining slot',async()=>{
  const h=setup();await h.check();
  const selected=h.query('planChoices')[1];
  assert.equal(index(selected),1);
  selected.focus();await selected.onclick();
  assert.equal(selected.attributes['aria-pressed'],'true');
  assert.ok(h.document.activeElement===selected,'selection keeps focus on the quick slot');
  await h.check([3,0]);
  assert.equal(selected.isConnected,false);
  assert.ok(h.document.activeElement.isConnected);
  assert.ok([h.$('planMessage'),h.query('timeline')[0]].includes(h.document.activeElement));
  assert.equal(h.ui.guard(),null);
  assert.equal(h.calls.length,2);
});

test('each surface has one keyboard-focusable button per distinct available index',async()=>{
  const h=setup();await h.check();
  for(const id of ['timeline','planChoices']){
    const buttons=h.query(id);
    const focused=buttons.filter(button=>{button.focus();return h.document.activeElement===button;});
    assert.deepEqual(focused.map(index),[0,1,3]);
    assert.equal(focused.length,new Set(focused.map(index)).size);
    assert.equal(buttons.length,focused.length);
  }
  // The header still contains all intervals, but busy/unknown or unoffered starts have no button.
  const headers=h.$('timeline').children[0].children[1].children[0].children.slice(1);
  assert.equal(headers.length,6);
  for(const i of [2,4,5])assert.equal(headers[i].children.length,0);
});

test('a narrow timeline overflows locally without implying horizontal page overflow',async()=>{
  const h=setup();await h.check();
  const timeline=h.$('timeline');
  assert.ok(timeline.scrollWidth>timeline.clientWidth);
  assert.equal(h.document.documentElement.scrollWidth,h.document.documentElement.clientWidth);
});

test('an empty refresh focuses the connected status message, not a removed button',async()=>{
  const h=setup();await h.check();
  const first=h.query('timeline')[0];first.focus();
  await h.check([]);
  assert.equal(first.isConnected,false);
  assert.deepEqual(h.query('timeline'),[]);
  assert.deepEqual(h.query('planChoices'),[]);
  assert.ok(h.document.activeElement===h.$('planMessage'),'the status message receives focus');
  assert.ok(h.document.activeElement.isConnected);
  assert.match(h.$('planMessage').textContent,/Нет подтверждённого общего свободного времени/);
  assert.equal(h.calls.length,2);
});
