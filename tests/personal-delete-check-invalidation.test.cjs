'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'UTC',timeZone:'UTC'};
const before={start:'2030-01-03T10:00:00.000Z',end:'2030-01-03T11:00:00.000Z'};
const after={start:'2030-01-03T12:00:00.000Z',end:'2030-01-03T13:00:00.000Z'};
const right={owner,subject:'Тема',...before,allDay:false};
const item={...right,location:'Зал',revision,startZone:zone,endZone:zone};
const unknown='Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange.';
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(field,change,prepare,save){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],check=deferred(),confirm=deferred();
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 Object.defineProperty(e.pDeleteStatus,'textContent',{get:()=>writes.at(-1)??'',set:value=>writes.push(value)});
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:[{id:'one',...item}]}),personalInspect:()=>item,
  personalDeleteCheck(...args){calls.push(['check',...args]);return check.promise;},
  [`personal${field}Preview`]:()=>change,[`personal${field}Stage`]:()=>({...change,token:'review'}),
  [`personal${field}Discard`]:()=>calls.push(['discard']),
  [`personal${field}Confirm`](token){calls.push(['confirm',token]);return confirm.promise;},
  [`personal${field}Reconcile`](...args){calls.push(['reconcile',...args]);return {owner,state:'unchanged',verified:false};}};
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 const input=e[field==='Time'?'pNewStart':`pNew${field}`];
 if(field==='Time'){input.value=after.start.slice(0,16);e.pNewEnd.value=after.end.slice(0,16);}else input.value=change.after;
 input.oninput();
 const button=label=>e[`p${field}Actions`].children.find(b=>b.textContent===label);
 await button(prepare).onclick();
 const reconcile=field==='Subject'?e.pReconcile:e[`p${field}ReconcileActions`].children[0];
 return {e,calls,writes,check,confirm,reconcile,diff:e[`p${field}Diff`],saveButton:()=>button(save)};
}
for(const [field,change,prepare,save] of [
 ['Subject',{owner,before:item.subject,after:'Планы'},'Подготовить сохранение','Сохранить'],
 ['Location',{owner,before:item.location,after:'Дом'},'Подготовить сохранение места','Сохранить место'],
 ['Time',{owner,zoneId:zone.id,before,after},'Подготовить перенос','Сохранить время']
])for(const timing of ['до сохранения','во время сохранения','после сохранения','после нового просмотра']){
 test(`${save}: ответ о праве на удаление ${timing}`,async()=>{
  const {e,calls,writes,check,confirm,reconcile,diff,saveButton}=await page(field,change,prepare,save);
  const button=e.pCheckDelete,old=button.onclick,click=saveButton().onclick,preview=diff.textContent;
  assert.match(preview,/До:.*После:/);assert.equal(button.hidden,false);
  const pending=old();assert.equal(button.disabled,true);await old();
  const expected=[['check','a','one',revision]];
  assert.deepEqual(calls,expected);
  const answer=async()=>{check.resolve(right);await pending;};
  const verified=timing==='до сохранения';
  if(verified){await answer();assert.match(e.pDeleteStatus.textContent,/Право на удаление подтверждено/);}
  else assert.match(e.pDeleteStatus.textContent,/Проверяем/);
  assert.equal(diff.textContent,preview);assert.equal(saveButton().onclick,click);assert.ok(!saveButton().disabled);
  const count=writes.length;
  function cleared(){
   assert.ok(e.pDetail.hidden&&button.hidden&&button.disabled);assert.equal(button.onclick,null);
   assert.equal(e.pDeleteStatus.textContent,'');assert.deepEqual(writes.slice(count),['']);
  }
  const saving=click();cleared();await click();await old();
  expected.push(['confirm','review']);assert.deepEqual(calls,expected);
  if(timing==='во время сохранения'){await answer();cleared();}
  confirm.resolve(verified?{...change,verified:true}:null);await saving;await old();cleared();
  if(timing==='после сохранения'){await answer();cleared();}
  if(verified)assert.match(e.pBrowseStatus.textContent,/сохранен[ао] и проверен[ао]/);
  else{
   assert.equal(e.pBrowseStatus.textContent,unknown);assert.ok(!reconcile.hidden&&!reconcile.disabled);
   await reconcile.onclick();expected.push(['reconcile','a','one']);cleared();
   assert.equal(e.pBrowseStatus.textContent,unknown);
  }
  await e.pOpen.onclick();assert.ok(!e.pDetail.hidden&&!button.hidden&&!button.disabled);
  if(timing==='после нового просмотра')await answer();
  await old();assert.deepEqual(calls,expected);assert.deepEqual(writes.slice(count),['']);
  await button.onclick();expected.push(['check','a','one',revision]);assert.deepEqual(calls,expected);
  assert.match(e.pDeleteStatus.textContent,/Право на удаление подтверждено/);
 });
}
