'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
process.env.TZ='Asia/Tokyo';
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const event={owner,revision,subject:'Тема',location:'Зал',startZone:zone,endZone:zone,start:'2030-01-03T00:15:00+01:00',end:'2030-01-04T00:15:00Z'};
const before={start:'2030-01-02T23:15:00.000Z',end:'2030-01-04T00:15:00.000Z'};
const after={start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const result={owner,zoneId:zone.id,before,after};
async function page(fields={},methods={}){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],item={...event,...fields};
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:[{id:'one',...item}]}),
  personalInspect:()=>item,personalLocationPreview(){},personalTimePreview(...args){calls.push(args);return result;},...methods};
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 function edit(start='2030-07-01T00:00',end='2030-07-01T01:30'){
  e.pNewStart.value=start;e.pNewStart.oninput();e.pNewEnd.value=end;e.pNewEnd.oninput();
 }
 return {e,calls,edit,check:()=>e.pCheckTime.onclick(),text:()=>e.pTimeDiff.textContent};
}
test('Доступная сверка вне формы создания',()=>{
 const panel=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 const box=panel.match(/<fieldset id="pTimeDraft"[^>]*hidden[^>]*>[\s\S]*?<\/fieldset>/)?.[0];
 assert.ok(box);assert.match(box,/<legend>[^<]+<\/legend>/);
 for(const id of ['pNewStart','pNewEnd']){
  assert.match(box,new RegExp(`<label for="${id}">[^<]+`));
  assert.match(box,new RegExp(`<input id="${id}" type="datetime-local"[^>]*aria-describedby="pTimeHint"`));
 }
 assert.match(box,/id="pCheckTime" type="button"/);assert.match(box,/id="pTimeDiff" role="status"/);
});
test('Зона события, смена смещения и независимые черновики',async()=>{
 const {e,calls,edit,check,text}=await page();assert.equal(new Date(before.start).getHours(),8);
 assert.equal(e.pTimeDraft.hidden,false);assert.match(e.pTimeHint.textContent,/Eastern Standard Time.*America\/New_York/);
 assert.equal(e.pNewStart.value,'2030-01-02T18:15');assert.equal(e.pNewEnd.value,'2030-01-03T19:15');
 e.pNewSubject.value='Другая';e.pNewLocation.value='Дом';const start=e.pStart.value;
 edit();assert.deepEqual(calls,[]);await check();
 assert.deepEqual(calls,[['a','one',event.start,event.end,zone.id,'2030-07-01T00:00','2030-07-01T01:30',revision]]);
 assert.match(text(),/До:.*18:15.*UTC-05:00.*19:15.*UTC-05:00.*После:.*00:00.*UTC-04:00.*01:30.*UTC-04:00.*не сохранено/is);
 assert.equal(e.pNewSubject.value,'Другая');assert.equal(e.pNewLocation.value,'Дом');assert.equal(e.pStart.value,start);
 e.pNewEnd.oninput();assert.equal(text(),'');
});
test('Без метода, ревизии, полных минут или общей зоны сверка скрыта',async()=>{
 for(const fields of [{revision:null},{revision:'x'},{startZone:null},{endZone:{id:zone.id}},
  {endZone:{...zone,id:'Other'}},{endZone:{...zone,timeZone:'UTC'}},
  {startZone:{id:'X',timeZone:'Bad/Zone'},endZone:{id:'X',timeZone:'Bad/Zone'}},
  {start:'2030-01-02T23:15:01Z'},{end:'2030-01-04T00:15:00.0001Z'},
  {allDay:true,start:'2030-01-02',end:'2030-01-03'},{}]){
  const {e}=await page(fields,Object.keys(fields).length?{}:{personalTimePreview:null});
  assert.equal(e.pTimeDraft.hidden,true);assert.ok(!e.pCheckTime.onclick);assert.equal(e.pSubjectDraft.hidden,false);
 }
});
test('Не отправляем неверные даты, секунды и обратный интервал',async()=>{
 const p=await page();for(const start of ['', '2030-02-30T00:00','2030-07-01T00:00:01','2030-07-01T01:30']){
  p.edit(start);await p.check();assert.ok(p.text());
 }assert.deepEqual(p.calls,[]);
});
test('Только точный ответ; пропуск и повтор часа отклоняет API',async()=>{
 let reply=result;const p=await page({},{personalTimePreview(){if(!reply)throw Error('DST');return reply;}});p.edit();
 for(const change of [{owner:'b'},{zoneId:'UTC'},{token:'x'},{before:{...before,end:after.end}},
  {after:{...after,extra:true}},{after:{start:after.end,end:after.start}},{after:{...after,start:'2030-07-01T04:01:00.000Z'}},
  {after:{...after,end:'2030-07-01T05:30:00Z'}},{after:{...after,end:'2030-07-01T05:30:01.000Z'}}]){
  reply={...result,...change};await p.check();assert.match(p.text(),/Не удалось/);assert.doesNotMatch(p.text(),/После:/);
 }
 reply=null;for(const start of ['2030-03-10T02:15','2030-11-03T01:15']){
  p.edit(start,start.slice(0,11)+'04:00');await p.check();assert.match(p.text(),/Не удалось/);assert.doesNotMatch(p.text(),/После:|DST/);
 }
});
function localButton(e,id){return e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id===id);}
async function question(e,source){
 const tab=source==='tabNew';
 if(source==='pCandidate')await e.pCandidate.onchange();else await e[source].onclick();
 if(tab)assert.equal(e.switchNotice.hidden,false);
 const stay=tab?e.switchStay:localButton(e,'pDescriptionStay'),drop=tab?e.switchConfirm:localButton(e,'pDescriptionDrop');
 assert.ok(stay&&!stay.disabled&&!stay.hidden,source);assert.ok(drop&&!drop.disabled&&!drop.hidden,source);
 assert.equal(e.pDetail.hidden,false);return {stay,drop};
}
for(const source of ['pList','tabNew']){
 test(`${source}: очистка одной границы требует согласия`,async()=>{
  const {e,calls}=await page(),start=e.pNewStart.value;
  e.pNewEnd.value='';e.pNewEnd.oninput();const {stay}=await question(e,source);await stay.onclick();
  assert.equal(e.pDetail.hidden,false);assert.equal(e.pNewStart.value,start);assert.equal(e.pNewEnd.value,'');assert.deepEqual(calls,[]);
 });
 test(`${source}: подмена одной границы без события отменяет прежнее согласие`,async()=>{
  const {e,calls}=await page();e.pNewStart.value='2030-01-02T18:30';
  const {drop}=await question(e,source);e.pNewEnd.value='2030-01-03T19:45';await drop.onclick();
  assert.equal(e.pDetail.hidden,false);assert.equal(e.pNewStart.value,'2030-01-02T18:30');assert.equal(e.pNewEnd.value,'2030-01-03T19:45');
  const next=await question(e,source);await next.drop.onclick();assert.equal(e.pDetail.hidden,true);assert.deepEqual(calls,[]);
 });
 test(`${source}: возврат исходных границ не вызывает вопроса`,async()=>{
  const {e,edit,calls}=await page(),start=e.pNewStart.value,end=e.pNewEnd.value;
  edit();edit(start,end);await e[source].onclick();
  assert.equal(localButton(e,'pDescriptionDrop'),undefined);assert.equal(e.switchNotice.hidden,true);
  assert.equal(e.pDetail.hidden,true);assert.equal(e.personalForm.hidden,source==='tabNew');assert.deepEqual(calls,[]);
 });
}
test('Правка, выбор, обновление и уход гасят позднюю сверку',async()=>{
 for(const source of ['pNewStart','pCandidate','pList','tabNew']){
  let finish,n=0;const p=await page({},{personalTimePreview(){n++;return new Promise(r=>{finish=r;});}});
  p.edit();const request=p.check();await p.check();assert.equal(n,1);
  if(source==='pNewStart')p.e.pNewStart.oninput();
  else{const {drop}=await question(p.e,source);await drop.onclick();assert.equal(p.e.pDetail.hidden,true);}
  finish(result);await request;
  assert.equal(p.text(),'');if(p.e.pDetail.hidden){assert.equal(p.e.pTimeDraft.hidden,true);assert.equal(p.e.pNewStart.value,'');assert.equal(p.e.pNewEnd.value,'');assert.equal(p.e.pTimeHint.textContent,'');}
 }
});
