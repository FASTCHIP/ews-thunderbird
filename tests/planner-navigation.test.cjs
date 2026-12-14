const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync(require.resolve('../xpi/planner-ui.js'),'utf8');
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const scrollOptions={block:'nearest',inline:'nearest'};

function setup(indices=[8,2,1,6,5,7]){
  const elements=new Map(),scrolls=[],messages=[];
  let focused,focusCalls=0,result;
  class Element{
    constructor(tag){
      this.tag=tag;this.children=[];this.dataset={};this.attributes={};this.value='';
      this.tabIndex=tag==='button'?0:-1;
      const classes=new Set();
      this.classList={toggle:(name,on)=>on?classes.add(name):classes.delete(name),contains:name=>classes.has(name)};
    }
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
    setAttribute(name,value){this.attributes[name]=String(value);}
    addEventListener(name,fn){this['on'+name]=fn;}
    querySelectorAll(selector){
      const match=selector==='button[data-index]'?e=>e.tag==='button'&&e.dataset.index!==undefined:
        selector==='[data-slot]'?e=>e.dataset.slot!==undefined:null;
      assert.ok(match,`unexpected selector: ${selector}`);
      const all=[];
      function visit(el){for(const child of el.children){if(match(child))all.push(child);visit(child);}}
      visit(this);return all;
    }
    focus(){focused=this;focusCalls++;this.onfocus?.();}
    scrollIntoView(options){scrolls.push([Number(this.dataset.index),{...options}]);}
  }
  function $(id){if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}
  const document={createElement:tag=>new Element(tag),get activeElement(){return focused;}};
  const api={availability:async(k,p)=>{
    const iso=minutes=>new Date(Date.parse(p.start)+minutes*60000).toISOString();
    const optional='optional@example.invalid';
    result={start:p.start,count:10,rows:[{email:k,role:'Organizer',slots:'2000200000'},
      {email:optional,role:'Optional',slots:'0000000400'}],choices:indices.map(index=>({
      index,start:iso(index*15),end:iso(index*15+p.duration),optionalConflicts:index===6||index===7?[optional]:[]
    }))};
    return result;
  }};
  const ctx=vm.createContext({$,document,api,work:fn=>fn(),tell:text=>messages.push(text),addresses:()=>[],formatLocal});
  vm.runInContext(source,ctx,{filename:'xpi/planner-ui.js'});
  const ui=ctx.PlannerUI;
  ui.bind();$('timeline').tabIndex=0;
  for(const [id,value] of Object.entries({owner:'owner@example.invalid',start:'2030-01-15T08:00',end:'2030-01-15T08:30',
    planDate:'2030-01-15',planFrom:'09:00',planUntil:'11:30',planDuration:'30'}))$(id).value=value;
  return {$,ui,document,scrolls,messages,focusCalls:()=>focusCalls,result:()=>result,check:()=>$('planCheck').onclick(),
    grid:()=>$('timeline').querySelectorAll('button[data-index]'),quick:()=>$('planChoices').querySelectorAll('button[data-index]')};
}

const indices=buttons=>buttons.map(b=>Number(b.dataset.index));
const pressed=buttons=>indices(buttons.filter(b=>b.attributes['aria-pressed']==='true'));
const tabbable=buttons=>indices(buttons.filter(b=>b.tabIndex===0));
function key(button,key,modifiers={}){
  let prevented=false;
  button.onkeydown({key,...modifiers,preventDefault(){prevented=true;}});
  return prevented;
}

test('shows the three earliest choices without losing later starts or adding buttons to unavailable columns',async()=>{
  const h=setup();
  const checkButton=h.$('planCheck');checkButton.focus();
  await h.check();
  assert.deepEqual(indices(h.quick()),[1,2,5]);
  assert.deepEqual(indices(h.grid()),[1,2,5,6,7,8]);
  assert.deepEqual(h.result().choices.map(v=>v.index),[8,2,1,6,5,7]);
  const headings=h.$('timeline').children[0].children[1].children[0].children;
  assert.equal(headings.length,11);
  for(const i of [0,3,4,9]){
    assert.equal(headings[i+1].children.length,0);
    assert.ok(headings[i+1].textContent);
  }
  assert.deepEqual(tabbable(h.grid()),[1]);
  assert.equal(h.$('timeline').tabIndex,-1);
  assert.deepEqual(pressed(h.grid()),[]);
  assert.equal(h.document.activeElement,checkButton);
  assert.equal(h.focusCalls(),1);
  assert.deepEqual(h.scrolls,[]);
  assert.match(h.$('planMessage').textContent,/Доступных вариантов: 6/);
});

test('arrow and boundary keys rove between feasible starts without choosing a time',async()=>{
  const h=setup();await h.check();
  const [first,second,third,,penultimate,last]=h.grid();
  first.focus();
  for(const [from,code,to,index] of [[first,'ArrowLeft',first,1],[first,'ArrowRight',second,2],
    [second,'ArrowRight',third,5],[third,'End',last,8],[last,'ArrowRight',last,8],
    [last,'ArrowLeft',penultimate,7],[penultimate,'Home',first,1]]){
    assert.equal(key(from,code),true);
    assert.equal(h.document.activeElement,to);
    assert.deepEqual(tabbable(h.grid()),[index]);
    assert.deepEqual(h.scrolls.at(-1),[index,scrollOptions]);
  }
  const scrollCount=h.scrolls.length;
  for(const code of ['Enter',' ','Tab','ArrowDown'])assert.equal(key(first,code),false);
  assert.equal(key(first,'ArrowLeft',{altKey:true}),false);
  assert.equal(h.scrolls.length,scrollCount);
  assert.equal(h.ui.guard(),null);
  assert.equal(h.$('start').value,'2030-01-15T08:00');
  assert.deepEqual(pressed(h.grid()),[]);
  assert.deepEqual(pressed(h.quick()),[]);
});

test('grid and quick picks update the same draft, selection and stale guard without shifting focus',async()=>{
  const h=setup();await h.check();
  const gridPick=h.grid().find(b=>Number(b.dataset.index)===6),quickPick=h.quick()[1];
  gridPick.focus();await gridPick.onclick();
  assert.deepEqual(pressed(h.grid()),[6]);
  assert.deepEqual(pressed(h.quick()),[]);
  assert.deepEqual(tabbable(h.grid()),[6]);
  assert.equal(h.document.activeElement,gridPick);
  assert.deepEqual(Array.from(h.ui.guard().optionalConflicts),['optional@example.invalid']);
  assert.match(h.messages.at(-1),/optional@example\.invalid/);
  quickPick.focus();const before=h.focusCalls();await quickPick.onclick();
  assert.equal(h.focusCalls(),before);
  assert.equal(h.document.activeElement,quickPick);
  assert.deepEqual(pressed(h.grid()),[2]);
  assert.deepEqual(pressed(h.quick()),[2]);
  assert.deepEqual(tabbable(h.grid()),[2]);
  assert.deepEqual(h.scrolls,[[6,scrollOptions],[2,scrollOptions]]);
  assert.equal(h.$('start').value,'2030-01-15T09:30');
  assert.equal(h.$('end').value,'2030-01-15T10:00');
  assert.equal(h.$('planSelection').hidden,false);
  assert.deepEqual([...new Set(h.$('timeline').querySelectorAll('[data-slot]')
    .filter(c=>c.classList.contains('picked')).map(c=>Number(c.dataset.slot)))],[2,3]);
  assert.equal(h.ui.guard().spec.duration,30);
  h.$('planDuration').oninput();
  assert.equal(h.ui.stale(),true);
  assert.equal(h.ui.guard(),null);
  assert.equal(h.$('planTimeGate').hidden,false);
  await h.check();
  await assert.rejects(gridPick.onclick(),/Расписание устарело/);
  await assert.rejects(quickPick.onclick(),/Расписание устарело/);
  assert.equal(h.ui.stale(),true);
  assert.equal(h.ui.guard(),null);
  assert.deepEqual(pressed(h.grid()),[]);
  assert.equal(h.scrolls.length,2);
});

test('no feasible starts leaves the timeline readable and offers no picks',async()=>{
  const h=setup([]);await h.check();
  assert.deepEqual(h.grid(),[]);
  assert.deepEqual(h.quick(),[]);
  assert.equal(h.$('timeline').tabIndex,0);
  assert.equal(h.focusCalls(),0);
  assert.match(h.$('planMessage').textContent,/Нет подтверждённого общего свободного времени/);
});
