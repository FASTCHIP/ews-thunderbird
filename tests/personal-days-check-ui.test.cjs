'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const before={start:'2032-02-28',end:'2032-03-01'},after={start:'2032-03-14',end:'2032-03-15'};
const result={owner,zoneId:zone.id,before,after};
async function page(fields={},methods={},writeWarning=''){
 const e={},calls=[],close=[],effects=[];
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],attrs:{},
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}},
  remove(){this.parent.children=this.parent.children.filter(n=>n!==this);this.isConnected=false;},
  replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},
  addEventListener(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const item={owner,subject:'Дни',revision,allDay:true,startZone:zone,endZone:zone,...before,...fields};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}],writeWarning}),personalList:key=>({key,rows:[{id:'one',...item}]}),
  personalInspect:()=>item,personalDaysCheck(...args){calls.push(args);return result;},
  personalDeleteStage:()=>({owner,subject:item.subject,allDay:true,...before,token:'delete'}),personalDeleteDiscard(){},
  personalDaysStage:()=>effects.push('stage'),personalDaysConfirm:()=>effects.push('confirm'),personalDaysDiscard:()=>effects.push('discard'),...methods};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 const box=()=>e.pBrowse.children.find(n=>n.tag==='fieldset'&&!n.hidden);
 function controls(){
  const nodes=box().children,[first,last]=nodes.filter(n=>n.type==='date'),button=nodes.find(n=>n.tag==='button');
  const status=nodes.find(n=>n.attrs.role==='status');
  function edit(a=after.start,b=a){first.value=a;first.oninput();last.value=b;last.onchange();}
  return {first,last,button,edit,check:button.onclick,text:()=>status.textContent};
 }
 return {e,calls,effects,box,controls,warning:writeWarning=>context.applyWriteMode({writeWarning}),hide:()=>close.forEach(fn=>fn())};
}
async function editable(methods={}){
 const stages=[];
 const stage=field=>(key,id,before,after,rev)=>{stages.push([field,key,id,before,after,rev]);return {owner,before,after,token:field};};
 const p=await page({location:'Зал'},{personalSubjectStage:stage('subject'),personalSubjectConfirm(){},personalSubjectDiscard(){},
  personalLocationPreview(){},personalLocationStage:stage('location'),personalLocationConfirm(){},personalLocationDiscard(){},...methods});
 const {e}=p;
 function buttons(){
  e.pNewSubject.value='Встреча';e.pNewSubject.oninput();e.pNewLocation.value='Парк';e.pNewLocation.oninput();
  return [e.pSubjectActions,e.pLocationActions].map(a=>a.children.find(n=>/^Подготовить/.test(n.textContent)));
 }
 return {...p,stages,buttons,restore:()=>p.box().children.find(n=>n.tag==='button'&&/вернуть исходные даты/i.test(n.textContent))};
}
test('Правка любой даты блокирует обе подготовки, возврат без записи разрешает каждую',async()=>{
 for(const field of ['subject','location']){
  const p=await editable(),c=p.controls(),buttons=p.buttons(),saved=buttons.map(b=>b.onclick);
  assert.ok(buttons.every(b=>!b.disabled));
  c.first.value='2032-02-27';c.first.oninput();
  assert.ok(buttons.every(b=>b.disabled));
  for(const click of saved)await click();
  assert.deepEqual(p.stages,[]);assert.equal(c.first.value,'2032-02-27');
  const reset=p.restore();assert.equal(reset.type,'button');assert.ok(!reset.hidden&&!reset.disabled);
  const notice=p.box().children.find(n=>n.id===reset.attrs['aria-describedby']);
  assert.equal(notice.attrs.role,'status');assert.match(notice.textContent,/даты не будут сохранены/i);
  assert.match(notice.textContent,/тем/i);assert.match(notice.textContent,/мест/i);
  c.first.value=before.start;c.first.oninput();assert.ok(buttons.every(b=>!b.disabled));
  c.last.value='';c.last.onchange();assert.ok(buttons.every(b=>b.disabled));
  for(const click of saved)await click();
  assert.equal(c.last.value,'');assert.deepEqual(p.stages,[]);
  c.edit();await c.check();assert.ok(notice.textContent);assert.ok(buttons.every(b=>b.disabled));
  reset.onclick();assert.equal(c.first.value,before.start);assert.equal(c.last.value,'2032-02-29');
  assert.equal(c.text(),'');assert.equal(notice.textContent,'');assert.ok(reset.hidden||reset.disabled);
  assert.deepEqual(p.stages,[]);assert.deepEqual(p.effects,[]);assert.ok(buttons.every(b=>!b.disabled));
  const subject=field==='subject';await buttons[subject?0:1].onclick();
  assert.deepEqual(p.stages,[[field,'a','one',subject?'Дни':'Зал',subject?'Встреча':'Парк',revision]]);
 }
});
test('Сброс отменяет сверку, старые кнопки не действуют после повторного открытия',async()=>{
 let finish;const p=await editable({personalDaysCheck:()=>new Promise(resolve=>{finish=resolve;})});
 const c=p.controls(),saved=p.buttons().map(b=>b.onclick);c.edit();const pending=c.check(),reset=p.restore().onclick;
 reset();finish(result);await pending;assert.equal(c.text(),'');assert.ok(!c.button.disabled);
 assert.equal(c.first.value,before.start);assert.equal(c.last.value,'2032-02-29');
 c.edit();await p.e.pOpen.onclick();const fresh=p.controls(),buttons=p.buttons();fresh.edit();reset();
 assert.equal(fresh.first.value,after.start);assert.ok(buttons.every(b=>b.disabled));
 p.restore().onclick();assert.ok(buttons.every(b=>!b.disabled));
 for(const click of saved)await click();assert.deepEqual(p.stages,[]);
});
test('В карточке — только сверка, последний день включён, черновик не меняется',async()=>{
 const p=await page(),{e}=p;assert.ok(p.box());const c=p.controls();
 assert.equal(e.pTimeDraft.hidden,true);assert.equal(c.button.type,'button');assert.ok(c.button.textContent);
 for(const [field,label] of [[c.first,/начал/i],[c.last,/включ/i]]){
  assert.ok(field.id);assert.match(p.box().children.find(n=>n.tag==='label'&&n.htmlFor===field.id).textContent,label);
 }
 assert.equal(c.first.value,before.start);assert.equal(c.last.value,'2032-02-29');
 e.pSubject.value='Черновик';const start=e.pStart.value;c.edit();await c.check();
 assert.deepEqual(p.calls,[['a','one',before.start,before.end,zone.id,after.start,after.start,revision]]);
 assert.match(c.text(),/До:.*2032-02-28.*2032-02-29.*После:.*2032-03-14.*ничего не сохранено/i);
 assert.doesNotMatch(c.text(),/2032-03-01|2032-03-15/);assert.match(c.text(),/a@example.invalid/);assert.match(c.text(),/Eastern Standard Time/);
 assert.equal(e.pStart.value,start);assert.equal(e.pSubject.value,'Черновик');assert.deepEqual(p.effects,[]);
 c.last.onchange();assert.equal(c.text(),'');
});
test('Перенос через Новый год передаёт включённый день, но сверяет исключающий конец',async()=>{
 const calls=[],first='2032-12-30',last='2032-12-31';
 const p=await page({},{personalDaysCheck(...args){calls.push(args);return {...result,after:{start:first,end:'2033-01-01'}};}});
 const c=p.controls();c.edit(first,last);await c.check();
 assert.deepEqual(calls,[['a','one',before.start,before.end,zone.id,first,last,revision]]);
 assert.match(c.text(),/После:.*2032-12-30.*2032-12-31/);assert.doesNotMatch(c.text(),/2033-01-01/);
});
test('Только весь день с ревизией, общей известной зоной и доступным методом',async()=>{
 const bad={...zone,timeZone:'Bad/Zone'};
 for(const fields of [{allDay:false,start:'2032-03-14T00:00:00Z',end:'2032-03-15T00:00:00Z'},
  {revision:'bad'},{revision:null},{startZone:null},{endZone:{id:zone.id}},{endZone:{...zone,id:'UTC'}},
  {endZone:{...zone,timeZone:'UTC'}},{startZone:bad,endZone:bad}])assert.equal((await page(fields)).box(),undefined);
 assert.equal((await page({},{personalDaysCheck:null})).box(),undefined);
 assert.equal((await page({},{},'Только чтение')).box(),undefined);
});
test('Без запроса для неизменённых, невозможных и обратных дат',async()=>{
 const p=await page(),c=p.controls();await c.check();
 for(const args of [[''],['2031-02-29'],['0000-01-01'],['2032-03-15','2032-03-14'],['9999-12-31']]){
  c.edit(...args);await c.check();assert.ok(c.text());
 }assert.deepEqual(p.calls,[]);
});
test('Точная схема и обе исключающие границы; ошибки не раскрываются',async()=>{
 let reply=result;const c=(await page({},{personalDaysCheck(){if(!reply)throw Error('private');return reply;}})).controls();c.edit();
 for(const change of [{owner:'b'},{zoneId:'UTC'},{token:'private'},{before:{...before,end:'2032-02-29'}},
  {before:{...before,extra:1}},{after:{...after,start:before.start}},{after:{...after,end:after.start}},
  {after:{...after,end:after.end+'T00:00:00Z'}},{after:{...after,extra:true}},null]){
  reply=change&&{...result,...change};await c.check();assert.match(c.text(),/Не удалось/);assert.doesNotMatch(c.text(),/После:|private/);
 }
});
test('Повтор, правка и старый ответ при возврате к тем же датам',async()=>{
 const queue=[],c=(await page({},{personalDaysCheck:()=>new Promise(resolve=>queue.push(resolve))})).controls();
 c.edit();const old=c.check();await c.check();assert.equal(queue.length,1);
 c.edit('2032-05-01');c.edit();const fresh=c.check();queue[1](result);await fresh;assert.match(c.text(),/После:/);
 queue[0](null);await old;assert.match(c.text(),/После:/);c.first.oninput();assert.equal(c.text(),'');
});
test('Смена контекста, запрет и обзор удаления гасят запрос и старую кнопку',async()=>{
 for(const reset of [p=>p.e.pCandidate.onchange(),p=>p.e.pList.onclick(),p=>p.e.tabNew.onclick(),p=>p.e.pOpen.onclick(),
  p=>p.hide(),p=>{p.warning('Стоп');assert.ok(!p.box());p.warning('');},async p=>{
   await p.e.pBrowse.children.find(n=>/предпросмотр.*удалённые/i.test(n.textContent)).onclick();
   await p.e.pBrowse.children.find(n=>n.textContent==='Назад').onclick();
  }]){
  let finish,n=0;const p=await page({},{personalDaysCheck(){n++;return new Promise(resolve=>{finish=resolve;});}}),c=p.controls();
  c.edit();const request=c.check();await reset(p);finish(result);await request;assert.equal(c.text(),'');
  c.check();assert.equal(n,1);
 }
});
