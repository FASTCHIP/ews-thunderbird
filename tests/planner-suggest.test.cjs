const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync(require.resolve('../xpi/planner-ui.js'),'utf8');
const zoneNote=vm.runInNewContext(source+'\nPlannerUI.zoneNote');
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const owner='owner@example.invalid',required='required@example.invalid';
const optional='optional@example.invalid',room='room@example.invalid';
const indices=buttons=>buttons.map(b=>Number(b.dataset.index));
const pressed=buttons=>indices(buttons.filter(b=>b.attributes['aria-pressed']==='true'));

function setup({req='000000',opt='000000',res='000000',order=[4,0,3,1,2],includeOptional=false,
  extraOptional=[],conflictsByIndex={}}={}){
  const elements=new Map(),calls={availability:0,meetConfirm:0,meetCreate:0};
  class Element{
    constructor(tag){
      this.tag=tag;this.children=[];this.dataset={};this.attributes={};this.value='';
      this.classList={toggle(){}};
    }
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
    setAttribute(name,value){this.attributes[name]=String(value);}
    addEventListener(name,fn){this['on'+name]=fn;}
    scrollIntoView(){}
    querySelectorAll(selector){
      const match=selector==='button[data-index]'?e=>e.tag==='button'&&e.dataset.index!==undefined:
        selector==='[data-slot]'?e=>e.dataset.slot!==undefined:selector==='button'?e=>e.tag==='button':null;
      assert.ok(match,`unexpected selector: ${selector}`);
      const all=[];
      function visit(el){for(const child of el.children){if(match(child))all.push(child);visit(child);}}
      visit(this);return all;
    }
  }
  function $(id){if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}
  const api={
    async availability(key,p){
      calls.availability++;
      assert.equal(key,owner);
      const iso=minutes=>new Date(Date.parse(p.start)+minutes*60000).toISOString();
      // Deliberately keep every supplied candidate: the UI must not infer that a choice is free.
      return {start:p.start,count:6,rows:[{email:owner,role:'Organizer',slots:'000000'},
        {email:required,role:'Required',slots:req},{email:optional,role:'Optional',slots:opt},
        ...extraOptional,{email:room,role:'Room',slots:res}],choices:order.map(index=>({
        index,start:iso(index*15),end:iso(index*15+p.duration),
        optionalConflicts:conflictsByIndex[index]??(/[1-4]/.test(opt.slice(index,index+2))?[optional]:[])
      }))};
    },
    meetConfirm(){calls.meetConfirm++;assert.fail('unexpected meetConfirm');},
    meetCreate(){calls.meetCreate++;assert.fail('unexpected meetCreate');}
  };
  const ctx=vm.createContext({$,document:{createElement:tag=>new Element(tag)},api,work:fn=>fn(),tell(){},
    addresses:s=>s?s.split(','):[],formatLocal});
  vm.runInContext(source,ctx,{filename:'xpi/planner-ui.js'});
  const ui=ctx.PlannerUI;
  ui.bind();$('includeOptional').checked=includeOptional;
  for(const [id,value] of Object.entries({owner,required,optional:[optional,...extraOptional.map(x=>x.email)].join(','),
    resources:room,start:'2030-01-15T08:00',
    end:'2030-01-15T08:30',planDate:'2030-01-15',planFrom:'09:00',planUntil:'10:30',planDuration:'30'}))$(id).value=value;
  return {$,ui,check:()=>$('planCheck').onclick(),
    quick:()=>$('planChoices').querySelectorAll('button[data-index]'),
    grid:()=>$('timeline').querySelectorAll('button[data-index]'),
    nearest:()=>$('plannerPanel').querySelectorAll('button').filter(b=>b.textContent==='Ближайшее подходящее время'),
    counts:n=>assert.deepEqual(calls,{availability:n,meetConfirm:0,meetCreate:0})};
}

test('zone note formats fixed offsets without a warning',()=>{
  const start=Date.parse('2030-01-15T09:00:00Z'),end=Date.parse('2030-01-15T10:30:00Z');
  assert.equal(zoneNote(start,end,'Europe/Moscow'),'UTC+03:00');
  assert.equal(zoneNote(start,end,'America/Lima'),'UTC−05:00');
  assert.equal(zoneNote(start,end,'Asia/Kolkata'),'UTC+05:30');
  assert.equal(zoneNote(start,end,'UTC'),'UTC+00:00');
});

test('zone note warns about Berlin clock changes and orders both offsets in spring and autumn',()=>{
  for(const [date,from,to] of [['2030-03-31','UTC+01:00','UTC+02:00'],['2030-10-27','UTC+02:00','UTC+01:00']]){
    const start=Date.parse(date+'T00:30:00Z'),end=Date.parse(date+'T01:30:00Z');
    assert.equal(zoneNote(start,end,'Europe/Berlin'),`${from} → ${to} · В интервале переход на летнее/зимнее время`);
  }
});

test('zone note rejects empty or invalid zones and nonnumeric boundaries',()=>{
  for(const zone of ['', ' ', undefined, 'Europe/Invalid'])assert.throws(()=>zoneNote(0,900000,zone),{name:'RangeError'});
  for(const value of [NaN, Infinity, '0', null]){
    assert.throws(()=>zoneNote(value,900000,'UTC'),{name:'RangeError'});
    assert.throws(()=>zoneNote(0,value,'UTC'),{name:'RangeError'});
  }
});

test('timeline caption keeps one local offset after clearing and checking again',async()=>{
  const h=setup(),grid=h.$('timeline');
  const caption=()=>{
    assert.equal(grid.children.length,1);
    const captions=grid.children[0].children.filter(el=>el.tag==='caption');
    assert.equal(captions.length,1);
    return captions[0].textContent;
  };
  await h.check();h.counts(1);
  const first=caption(),offset=zoneNote(+new Date('2030-01-15T09:00'),+new Date('2030-01-15T10:30'),Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok(first.endsWith(` ${offset}.`));
  assert.deepEqual(first.match(/UTC[+−]\d\d:\d\d/g),[offset]);
  h.ui.invalidate();h.counts(1);
  assert.equal(grid.children.length,0);
  await h.check();h.counts(2);
  assert.equal(caption(),first);
});

test('all free: three earliest times and the nearest shortcut select through the draft guard',async()=>{
  const h=setup();await h.check();h.counts(1);
  assert.deepEqual(indices(h.quick()),[0,1,2]);
  for(const b of h.quick())assert.match(b.textContent,/ · Всем подходит$/);
  assert.equal(h.nearest().length,1);
  assert.equal(h.ui.guard(),null);
  assert.deepEqual(pressed(h.quick()),[]);
  const nearest=h.nearest()[0];await nearest.onclick();h.counts(1);
  assert.equal(h.$('start').value,'2030-01-15T09:00');
  assert.equal(h.$('end').value,'2030-01-15T09:30');
  assert.equal(h.ui.guard().spec.duration,30);
  assert.deepEqual(pressed(h.quick()),[0]);
  assert.deepEqual(pressed(h.grid()),[0]);
  h.$('optional').oninput();
  assert.equal(h.ui.guard(),null);
  assert.equal(h.ui.stale(),true);
  assert.equal(h.nearest().length,0);
  await h.check();h.counts(2);
  assert.equal(h.nearest().length,1);
  await assert.rejects(nearest.onclick(),/Расписание устарело/);
  h.counts(2);
});

test('free precedes earlier optional conflicts and missing data; order is independent of response order',async()=>{
  for(const order of [[4,0,3,1,2],[2,1,3,0,4]]){
    const h=setup({opt:'201400',order});await h.check();h.counts(1);
    assert.deepEqual(indices(h.quick()),[4,0,1]);
    assert.match(h.quick()[0].textContent,/Всем подходит/);
    assert.match(h.quick()[1].textContent,/есть конфликт: optional@example\.invalid/);
    assert.doesNotMatch(h.quick()[1].textContent,/Всем подходит/);
    await h.nearest()[0].onclick();
    assert.deepEqual(pressed(h.quick()),[4]);
    await h.quick()[1].onclick();
    assert.deepEqual(pressed(h.quick()),[0]);
    assert.deepEqual(pressed(h.grid()),[0]);
    assert.deepEqual(Array.from(h.ui.guard().optionalConflicts),[optional]);
    h.counts(1);
  }
});

test('optional code 4 is disclosed, never called free, and has no nearest shortcut when all starts lack data',async()=>{
  const h=setup({opt:'444444'});await h.check();h.counts(1);
  assert.deepEqual(indices(h.quick()),[0,1,2]);
  for(const b of h.quick()){
    assert.match(b.textContent,/нет данных: optional@example\.invalid/);
    assert.doesNotMatch(b.textContent,/Всем подходит/);
  }
  assert.equal(h.nearest().length,0);
  assert.match(h.$('planMessage').textContent,/Нет подтверждённого общего свободного времени/);
});

test('timeline labels name each optional attendee once in server order and distinguish missing data',async()=>{
  const second='second@example.invalid';
  const h=setup({opt:'222400',extraOptional:[{email:second,role:'Optional',slots:'222200'}],
    conflictsByIndex:{0:[second,optional],1:[second,optional,second],2:[second,optional],3:[optional,second]}});
  await h.check();h.counts(1);
  const grid=h.grid();
  const time=i=>new Date(2030,0,15,9,i*15).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  assert.deepEqual(grid.map(b=>b.textContent),[0,1,2,3,4].map(time));
  assert.deepEqual(grid.map(b=>b.attributes['aria-label']),[
    `Выбрать ${time(0)}–${time(2)} (есть конфликт: ${second}; есть конфликт: ${optional})`,
    `Выбрать ${time(1)}–${time(3)} (есть конфликт: ${second}; есть конфликт: ${optional})`,
    `Выбрать ${time(2)}–${time(4)} (есть конфликт: ${second}; есть конфликт и нет данных: ${optional})`,
    `Выбрать ${time(3)}–${time(5)} (нет данных: ${optional}; есть конфликт: ${second})`,
    `Выбрать ${time(4)}–${time(6)}`
  ]);
});

test('optional conflicts remain excluded when the optional-attendee setting requires it',async()=>{
  const h=setup({opt:'222222',includeOptional:true});await h.check();h.counts(1);
  assert.deepEqual(h.quick(),[]);
  assert.deepEqual(h.grid(),[]);
  assert.equal(h.nearest().length,0);
});

for(const [label,overrides,notice] of [
  ['required conflict',{req:'020000'}],
  ['required code 4',{req:'040000'},/без данных: required@example\.invalid/],
  ['busy room',{res:'020000'},/у переговорных или ресурсов: room@example\.invalid/],
  ['room code 4',{res:'040000'},/без данных: room@example\.invalid/]
]){
  test(`${label} in the second interval excludes overlapping starts from both surfaces`,async()=>{
    const h=setup(overrides);await h.check();h.counts(1);
    assert.deepEqual(indices(h.quick()),[2,3,4]);
    assert.deepEqual(indices(h.grid()),[2,3,4]);
    if(notice)assert.match(h.$('planMessage').textContent,notice);
    await h.nearest()[0].onclick();h.counts(1);
    assert.deepEqual(pressed(h.quick()),[2]);
  });
}

test('no feasible starts: message and readable timeline without a selection button',async()=>{
  const h=setup({req:'444444'});await h.check();h.counts(1);
  assert.deepEqual(h.quick(),[]);
  assert.deepEqual(h.grid(),[]);
  assert.equal(h.nearest().length,0);
  assert.match(h.$('planMessage').textContent,/Нет подтверждённого общего свободного времени/);
  assert.equal(h.$('timeline').tabIndex,0);
  assert.equal(h.ui.guard(),null);
});
