'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const read=name=>readFileSync(`xpi/${name}`,'utf8');
const html=read('meetings.html'),source=read('planner-ui.js'),roster=read('roster-ui.js');
const key='selected-mailbox',mail=name=>`${name}@example.invalid`,day='2030-07-15';
const organizer=mail('owner'),required=[mail('zeta'),mail('alpha')],optional=[mail('guest')],resources=[mail('room')];
const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const spec={start:new Date(day+'T09:00').toISOString(),end:new Date(day+'T18:00').toISOString(),duration:60,
 required,optional,resources,rooms:[],includeOptional:true};
const period=(start,end)=>({days:[1,2,3,4,5],start,end,timeZone:'Europe/Berlin'});
const notice='Часы показаны, это не бронирование — приглашение не отправлено.';
const noData='нет данных о рабочих часах';
const walk=node=>[node,...node.children.flatMap(walk)];

function setup({planner=source,hold,fail=false,extraRows=0}={}){
 let active,busy=false;
 class Element {
  constructor(tag,attrs={}){
   this.tag=tag;this.attrs=attrs;this.id=attrs.id;this.value=attrs.value??'';this.checked='checked' in attrs;
   this.open='open' in attrs;this.hidden='hidden' in attrs;this.children=[];this.dataset={};this.text='';this.listeners={};
   this.classList={toggle(){}};
  }
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(value){this.replaceChildren();this.text=value;}
  get isConnected(){return this===body||!!this.parentElement?.isConnected;}
  get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);}
  get available(){return !this.hidden&&!this.disabled&&(!this.parentElement||this.parentElement.available)&&
   (this.tag!=='details'||this.open);}
  append(...nodes){for(const node of nodes){
   if(node.parentElement){const siblings=node.parentElement.children;siblings.splice(siblings.indexOf(node),1);}
   this.children.push(node);node.parentElement=this;
  }}
  replaceChildren(...nodes){for(const node of this.children)node.parentElement=null;this.children=[];this.text='';this.append(...nodes);}
  contains(node){return walk(this).includes(node);}
  setAttribute(name,value){this.attrs[name]=String(value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
  async fire(name){await Promise.all([this['on'+name]?.(),...(this.listeners[name]??[]).map(fn=>fn())]);}
  click(){assert.ok(this.isConnected&&this.available,this.id);return this.fire('click');}
  focus(){if(this.isConnected&&this.available)active=this;}
  scrollIntoView(){}
  querySelectorAll(selector){
   const match={'button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,'[data-slot]':n=>'slot' in n.dataset}[selector];
   assert.ok(match,selector);return walk(this).slice(1).filter(match);
  }
 }
 // Минимальная модель DOM на основе фактической разметки, включая перенос панели в редактор.
 const stack=[new Element('root')];
 for(const token of html.match(/<[^>]+>|[^<]+/g)){
  if(token.startsWith('<!'))continue;
  if(token.startsWith('</')){stack.pop();continue;}
  const tag=/^<([\w-]+)/.exec(token)?.[1],parent=stack.at(-1);
  if(!tag){parent.text+=token;continue;}
  const attrs=Object.fromEntries([...token.slice(tag.length+1,-1).matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const node=new Element(tag,attrs);parent.append(node);
  if(!/^(meta|link|input|br)$/.test(tag))stack.push(node);
 }
 const body=walk(stack[0]).find(n=>n.tag==='body');active=body;
 const $=id=>walk(body).find(n=>n.id===id)??null;
 const values={owner:key,planDate:day,start:day+'T09:00',end:day+'T10:00',orgStart:day+'T09:00',orgEnd:day+'T10:00',
  required:required.join(', '),optional:optional.join(', '),resources:resources.join(', ')};
 for(const [id,value] of Object.entries(values))$(id).value=value;
 $('newForm').hidden=false;
 const option=new Element('option',{value:key});option.textContent=organizer;$('owner').append(option);
 const calls=[],writes=[],tell=text=>{$('status').textContent=text;};
 const api=new Proxy({async availability(...args){
  calls.push(structuredClone(args));
  const [,p,withHours]=args;
  if(hold)await hold;
  if(fail)throw Error('Не удалось получить графики.');
  const count=(Date.parse(p.end)-Date.parse(p.start))/900000;
  const row=(email,role)=>({email,role,slots:'0'.repeat(count)});
  const rows=[row(organizer,'Organizer'),...p.required.map(email=>row(email,'Required')),
   ...p.optional.map(email=>row(email,'Optional')),...p.resources.map(email=>row(email,'Resource'))];
  if(withHours===true){
   rows[0].working=period('09:00','18:00');
   rows[1].working=[period('08:00','12:00'),period('13:00','17:00')];
   rows[2].working=null;
   // Необязательный участник без свойства working, ресурс без строки ответа.
   rows[4]=null;
  }
  for(let i=0;i<extraRows;i++)rows.push(null);
  return {start:p.start,count,rows,choices:[{index:0,start:p.start,
   end:new Date(Date.parse(p.start)+3600000).toISOString(),optionalConflicts:[]}]};
 }},{get(target,name){return target[name]??(()=>{writes.push(name);throw Error(`Неожиданный вызов API: ${name}`);});}});
 const document={body,get activeElement(){return active;},createElement:tag=>new Element(tag)};
 const lock=on=>{
  busy=on;
  for(const node of walk(body).filter(n=>n.tag==='button')){
   node.disabled=on;if(on&&active===node)active=body;
  }
 };
 const ctx=vm.createContext({$,api,document,tell,formatLocal,addresses:value=>value.split(',').map(s=>s.trim()).filter(Boolean),
  get busy(){return busy;},async work(fn,report=tell){
   if(busy)return;
   lock(true);tell('');if(report!==tell)report('');
   try{await fn();}catch(e){report(e.message||'Ошибка EWS');}finally{lock(false);}
  }});
 vm.runInContext(roster,ctx,{filename:'xpi/roster-ui.js'});
 vm.runInContext(planner,ctx,{filename:'xpi/planner-ui.js'});
 ctx.PlannerUI.bind();
 return {$,ctx,calls,writes,document};
}

const rows=h=>h.$('planHoursRows').children.map(n=>n.textContent);
function assertFlag(calls){
 assert.equal(calls.length,1);
 assert.equal(calls[0].length,3,'третий аргумент должен быть передан');
 assert.equal(calls[0][2],true,'третий аргумент должен быть true');
}

test('По умолчанию кнопка и контейнер доступны, запросов нет; занятость и перепроверка используют два аргумента',async()=>{
 const h=setup(),{$,calls,writes}=h,button=$('planHours'),box=$('planHoursRows');
 assert.ok(button.available&&box.available);
 assert.equal(button.attrs.type,'button');assert.equal(button.textContent,'Рабочие часы');
 assert.ok($(button.attrs['aria-describedby']).textContent);
 assert.equal(box.attrs.role,'status');assert.equal(box.attrs['aria-live'],'polite');
 assert.equal(button.parentElement.children[button.parentElement.children.indexOf(button)-1],$('planCheck'));
 assert.deepEqual(calls,[]);assert.deepEqual(rows(h),[]);
 await $('planCheck').click();
 assert.deepEqual(calls,[[key,spec]]);assert.deepEqual(rows(h),[]);
 await $('planChoices').children[0].click();
 assert.ok(h.ctx.PlannerUI.guard(),'Свободный час доступен для выбора');
 await $('planCheck').click();
 assert.deepEqual(calls,[[key,spec],[key,spec]]);assert.deepEqual(writes,[]);
});

test('Третий аргумент: true; один запрос через work и возврат фокуса',async()=>{
 let release;const hold=new Promise(resolve=>{release=resolve;});
 const h=setup({hold}),{$,calls,writes,document}=h,button=$('planHours');
 button.focus();const pending=button.click();
 try{
  assert.ok(button.disabled&&$('planCheck').disabled);
  assert.equal(document.activeElement,document.body);
  await button.fire('click');
  assertFlag(calls);
  assert.deepEqual(calls,[[key,spec,true]]);
 }finally{release();await pending;}
 assert.equal(document.activeElement,button);
 assert.deepEqual(rows(h),[`${organizer} — Пн, Вт, Ср, Чт, Пт 09:00–18:00 (местное время участника)`,
  `${required[0]} — Пн, Вт, Ср, Чт, Пт 08:00–12:00; Пн, Вт, Ср, Чт, Пт 13:00–17:00 (местное время участника)`,
  `${required[1]} — ${noData}`,`${optional[0]} — ${noData}`,`${resources[0]} — ${noData}`]);
 assert.equal($('planMessage').textContent,notice);
 assert.equal($('timeline').children.length,0);assert.equal(h.ctx.PlannerUI.guard(),null);
 assert.deepEqual(writes,[]);
});

test('В редакторе запрос сохраняет порядок RosterUI, его узлы и выбранный слот',async()=>{
 const h=setup(),{$,ctx,calls,writes}=h;
 for(const id of ['orgPanel','orgDetail','orgEdit'])$(id).hidden=false;
 const att=[{email:mail('edit-guest'),role:'Optional'},{email:mail('edit-zeta'),role:'Required'},
  {email:mail('edit-room'),role:'Resource'},{email:mail('edit-alpha'),role:'Required'}];
 ctx.RosterUI.start({owner:organizer,canChange:true,att});ctx.PlannerUI.setEdit({});
 assert.equal($('plannerPanel').parentElement,$('orgPlannerHost'));
 const before=$('rosterMembers').children.slice();
 assert.deepEqual(before.map(n=>n.dataset.email),att.map(n=>n.email));
 const request={...spec,required:[att[1].email,att[3].email],optional:[att[0].email],resources:[att[2].email]};
 await $('planCheck').click();const choice=$('planChoices').children[0];await choice.click();
 const guard=structuredClone(ctx.PlannerUI.guard());
 assert.ok(guard);assert.equal(ctx.RosterUI.draft(),null);
 await $('planHours').click();
 assert.deepEqual(calls,[[key,request],[key,request,true]]);
 assert.deepEqual(rows(h).map(line=>line.split(' — ')[0]),[organizer,...request.required,...request.optional,...request.resources]);
 assert.ok(before.every((node,i)=>node===$('rosterMembers').children[i]));
 assert.equal(ctx.RosterUI.draft(),null);
 assert.deepEqual(structuredClone(ctx.PlannerUI.guard()),guard);assert.equal($('planChoices').children[0],choice);
 assert.deepEqual(writes,[]);
});

test('Ошибка запроса часов попадает только в planMessage',async()=>{
 const h=setup({fail:true}),{$,writes}=h;
 await $('planHours').click();assertFlag(h.calls);
 assert.equal($('planMessage').textContent,'Не удалось получить графики.');
 assert.equal($('status').textContent,'');assert.deepEqual(rows(h),[]);assert.deepEqual(writes,[]);
});

test('Лишняя строка ответа без адреса не ломает панель',async()=>{
 const h=setup({extraRows:1}),{$,writes}=h;
 await $('planHours').click();assertFlag(h.calls);
 const lines=rows(h);
 assert.equal(lines.length,6);
 assert.equal(lines[5],'адресат без адреса — нет данных о рабочих часах');
 assert.equal($('planMessage').textContent,notice);assert.deepEqual(writes,[]);
});

test('Негативный контроль: без true проверка третьего аргумента падает (2 вместо 3)',async()=>{
 const mutant=source.replace('api.availability(k,p,true)','api.availability(k,p)');
 assert.notEqual(mutant,source);
 const h=setup({planner:mutant});await h.$('planHours').click();
 assert.throws(()=>assertFlag(h.calls),{code:'ERR_ASSERTION',message:/третий аргумент должен быть передан/});
 assert.equal(h.calls[0].length,2);assert.deepEqual(h.writes,[]);
});
