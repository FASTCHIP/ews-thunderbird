'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const label='Подготовить изменения темы, места и времени',check='Сверить тему, место и время с Exchange',local='Сравнить тему, место и время';
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const before={subject:'Планы',location:'Зал',start:'2030-01-02T23:15:00.000Z',end:'2030-01-04T00:15:00.000Z'};
const after={subject:'Обед',location:'Дом',start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const item={owner,revision,...before,start:'2030-01-02T23:15:00+00:00',busy:'Busy',startZone:zone,endZone:zone};
const checked={owner,zoneId:zone.id,before,after},reply={...checked,token:'Exact-T'};
const args=['a','one','Планы','Зал',item.start,item.end,zone.id,'Обед','Дом','2030-07-01T00:00','2030-07-01T01:30',revision];
async function page(missing){
 function element(tag){return {tag,value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},querySelectorAll(){return [];},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];}};}
 const e={},calls=[],close=[];
 for(const [tag,name,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(name),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({writeWarning:missing==='TB163+'?missing:'',calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalTimePreview(){},personalBusyCheck(){},personalScheduleCheck:()=>checked,
  personalScheduleStage:()=>reply,personalScheduleDiscard(){},personalScheduleConfirm(){},
  personalSubjectStage:()=>({owner,before:before.subject,after:after.subject,token:'S'}),personalSubjectConfirm(){},personalSubjectDiscard(){}};
 if(missing)delete api[missing];
 const reader=new Proxy(api,{get(obj,k){if(typeof obj[k]==='function')return (...a)=>{if(/Stage|Discard|Confirm|Check|Preview/.test(k))calls.push([k,...a]);return obj[k](...a);};}});
 const ui={bind(){},reset(){},clearResults(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}}});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 async function open(id){e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);}
 await open('one');
 function edit(id,value){e[id].value=value;e[id].oninput();}
 ['pNewSubject','pNewLocation','pNewStart','pNewEnd'].forEach((id,i)=>edit(id,args[7+i]));
 const buttons=()=>e.pTimeDraft.children.filter(n=>!n.hidden&&n.tag==='button');
 const button=(name=label)=>buttons().find(n=>n.textContent===name);
 function control(name=label){
  const b=button(name);assert.ok(b,name);assert.equal(b.type,'button');assert.ok(!b.disabled);
  const status=e.pTimeDraft.children.find(n=>n.id&&n.id===b['aria-describedby']&&!n.hidden);
  assert.equal(status?.role,'status');return {run:b.onclick,status,text:()=>status.textContent};
 }
 return {e,api,calls,control,button,buttons,edit,open,back:()=>button('Назад'),close:()=>close.forEach(fn=>fn()),
  switchOwner:()=>{e.owner.value='b';return e.owner.onchange();}};
}
const stage=['personalScheduleStage',...args],discard=['personalScheduleDiscard',reply.token];
test('Три независимых действия, точная разница, двойной клик и старый Назад',async()=>{
 const p=await page(),{e,control,calls,api}=p;e.pSubject.value='Черновик';const start=e.pStart.value;
 const a=control(local),b=control(check),c=control();assert.equal(new Set([a.status,b.status,c.status]).size,3);
 await a.run();await b.run();const diff=b.text();assert.match(diff,/Сверено с Exchange/);
 await Promise.all([c.run(),c.run()]);assert.deepEqual(calls,[['personalScheduleCheck',...args],stage]);
 assert.match(a.text(),/Локальное/);assert.equal(b.text(),diff);
 for(const s of [owner,zone.id,'Планы','Обед','Зал','Дом','Ничего не сохранено'])assert.ok(c.text().includes(s),s);
 assert.match(c.text(),/До:.*18:15 UTC-05:00.*19:15 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00/s);
 assert.doesNotMatch(c.text(),/Exact-T/);assert.ok(!p.buttons().some(n=>/Сохранить|Подтвердить/.test(n.textContent)));
 const back=control('Назад').run;back();back();assert.equal(c.text(),'');assert.deepEqual(calls.slice(1),[stage,discard]);
 api.personalScheduleStage=()=>({...reply,token:'New'});await control().run();back();assert.ok(p.back());p.back().onclick();
 assert.deepEqual(calls.slice(3),[stage,['personalScheduleDiscard','New']]);assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pStart.value,start);
});
test('Правка, закрытие, смена события или ящика отзывают и поздний токен',async()=>{
 for(const action of [p=>p.edit('pNewSubject','Б'),p=>p.edit('pNewLocation','В'),p=>p.edit('pNewEnd',args[10]),
  p=>p.edit('pNewBusy','Free'),p=>p.open('two'),p=>p.switchOwner(),p=>p.close()])for(const late of [false,true]){
  const p=await page(),c=p.control();let finish;if(late)p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});
  const pending=c.run();if(!late)await pending;await action(p);finish?.(reply);await pending;
  assert.deepEqual(p.calls,[stage,discard]);assert.equal(c.text(),'');assert.equal(p.back(),undefined);
 }
});
test('Отказ проверки нового ящика не равен смене ящика',async()=>{
 const p=await page();await p.control().run();p.api.inspect=()=>({calendars:[]});await p.switchOwner();
 assert.equal(p.e.owner.value,'a');assert.deepEqual(p.calls,[stage]);p.back().onclick();assert.deepEqual(p.calls,[stage,discard]);
});
test('Запоздалый ответ не заменяет новый обзор',async()=>{
 const p=await page();let finish;p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});const first=p.control().run();
 p.edit('pNewStart',args[9]);p.api.personalScheduleStage=()=>({...reply,token:'New'});await p.control().run();
 const back=p.back();finish(reply);await first;assert.equal(p.back(),back);back.onclick();
 assert.deepEqual(p.calls,[stage,stage,discard,['personalScheduleDiscard','New']]);
});
test('Подмена и отказ: не показывать данные, отзывать только пригодный токен',async()=>{
 const p=await page();for(const change of [{owner:'b'},{zoneId:'UTC'},{extra:true},...['before','after'].flatMap(k=>[
  {extra:true},{subject:'Нет'},{location:''},{start:reply[k].end},{end:reply[k].end.replace('.000Z','Z')}
 ].map(patch=>({[k]:{...reply[k],...patch}}))),{token:' '},{token:42},null]){
  p.calls.length=0;p.api.personalScheduleStage=()=>{if(!change)throw Error('приватное');return {...reply,...change};};
  const c=p.control();await c.run();assert.deepEqual(p.calls,change&&!('token' in change)?[stage,discard]:[stage]);
  assert.equal(p.back(),undefined);assert.match(c.text(),/Не удалось.*Ничего не сохранено/s);assert.doesNotMatch(c.text(),/После:|приватное|Exact-T/);
 }
});
test('Запрет записи, неполный API, чужие правки и взаимоисключение обзоров',async()=>{
 for(const mode of ['TB163+','personalScheduleStage','personalScheduleDiscard','personalScheduleCheck']){
  const p=await page(mode);assert.equal(p.button(),undefined);await p.control(local).run();assert.deepEqual(p.calls,[]);
 }
 const p=await page(),run=p.control().run,subject=p.e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 p.edit('pNewBusy','Free');await run();p.edit('pNewBusy','Busy');p.edit('pNewSubject','Планы');await run();assert.deepEqual(p.calls,[]);
 p.edit('pNewSubject','Обед');await p.control().run();await subject.onclick();assert.deepEqual(p.calls,[stage]);p.back().onclick();
 await subject.onclick();await run();assert.deepEqual(p.calls.map(c=>c[0]),['personalScheduleStage','personalScheduleDiscard','personalSubjectStage']);
 p.e.pSubjectActions.children.find(b=>b.textContent==='Назад').onclick();await p.control().run();assert.ok(p.back());
});
test('Правка прерывает сверку, очистка места передаётся явно, подмена поля гасит ответ',async()=>{
 const p=await page();let finish;p.api.personalScheduleCheck=()=>new Promise(r=>{finish=r;});
 const checking=p.control(check).run();await p.button().onclick();assert.deepEqual(p.calls,[['personalScheduleCheck',...args]]);
 p.e.pClearLocation.checked=true;p.e.pClearLocation.onchange();finish(checked);await checking;
 const cleared={...reply,after:{...after,location:''}};p.api.personalScheduleStage=()=>cleared;
 const c=p.control();await c.run();assert.match(c.text(),/Стало: очистить/);assert.equal(p.calls.at(-1)[9],'');
 p.back().onclick();p.api.personalScheduleStage=()=>new Promise(r=>{finish=r;});const pending=p.control().run();
 p.e.pNewStart={...p.e.pNewStart};finish(cleared);await pending;
 assert.deepEqual(p.calls.at(-1),discard);assert.equal(c.text(),'');assert.equal(p.back(),undefined);
});
