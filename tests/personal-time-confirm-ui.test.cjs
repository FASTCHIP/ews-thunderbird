'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const item={owner,revision,subject:'Тема',location:'Зал',startZone:zone,endZone:zone,start:'2030-01-03T10:00:00+00:00',end:'2030-01-03T11:00:00Z'};
const before={start:'2030-01-03T10:00:00.000Z',end:'2030-01-03T11:00:00.000Z'};
const after={start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const view={owner,zoneId:zone.id,before,after},staged={...view,token:'test-token'},verified={...view,verified:true};
const args=['a','one',item.start,item.end,zone.id,'2030-07-01T00:00','2030-07-01T01:30',revision];
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(methods={}){
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[];
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:[{id:'one',...item}]}),personalInspect:()=>item,
  personalTimePreview:()=>view,personalTimeStage:()=>staged,personalTimeConfirm:()=>verified,personalTimeDiscard(){},
  personalTimeReconcile:()=>({owner,state:'target-present',verified:false}),personalLocationPreview(){},
  personalLocationStage:()=>({owner,before:'Зал',after:'Дом',token:'l'}),personalLocationConfirm(){},personalLocationDiscard(){},
  personalSubjectStage:()=>({owner,before:'Тема',after:'Иная',token:'s'}),personalSubjectConfirm(){},personalSubjectDiscard(){},...methods};
 for(const [name,fn] of Object.entries(api))if(fn&&/Stage|Confirm|Discard|Reconcile|TimePreview/.test(name))api[name]=(...a)=>{calls.push([name,...a]);return fn(...a);};
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pTimeDraft.hidden,false);
 e.pStart.value='2031-02-01T10:00';e.pNewStart.value=args[5];e.pNewEnd.value=args[6];e.pNewStart.oninput();
 e.pNewSubject.value='Иная';e.pNewLocation.value='Дом';
 function button(label,box=e.pTimeActions){const b=box?.children.find(x=>x.textContent===label);assert.ok(b,label);assert.equal(b.type,'button');return b;}
 return {e,calls,button,stage:()=>button('Подготовить перенос').onclick(),save:()=>button('Сохранить время').onclick,
  check:()=>button('Проверить сохранение времени',e.pTimeReconcileActions),warn:writeWarning=>ctx.applyWriteMode({writeWarning})};
}
test('Сверка и перенос: одинаковые аргументы, обе границы, один confirm после снятия редакторов',async()=>{
 let hidden;const p=await page({personalTimeConfirm(){hidden=[e.pTimeDraft,e.pLocationDraft,e.pSubjectDraft].every(x=>x.hidden);return verified;}}),{e}=p;
 await e.pCheckTime.onclick();await p.stage();assert.match(e.pTimeDiff.textContent,/a@example.invalid.*Eastern Standard Time.*До:.*05:00 UTC-05:00.*06:00 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00.*Без приглашений.*других полей/i);
 assert.equal(p.button('Сохранить время')['aria-describedby'],'pTimeDiff');const click=p.save();await Promise.all([click(),click()]);
 assert.ok(hidden);assert.match(e.pBrowseStatus.textContent,/Время сохранено и проверено/);assert.equal(e.pStart.value,'2031-02-01T10:00');
 assert.deepEqual(p.calls,[['personalTimePreview',...args],['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
});
test('Назад, изменение окончания и запрет отзывают обзор, старые кнопки не работают',async()=>{
 const p=await page(),{e}=p;await p.stage();const old=p.save();p.button('Назад').onclick();await p.stage();await old();
 e.pNewEnd.value='2030-07-01T02:00';e.pNewEnd.onchange();e.pNewEnd.value=args[6];await p.stage();const save=p.save();p.warn('Запрет');await save();
 assert.equal(e.pTimeActions.children.length,0);assert.ok(p.check().hidden);await e.pCheckTime.onclick();assert.match(e.pTimeDiff.textContent,/Сверено/);
 assert.deepEqual(p.calls.map(c=>c[0]),[...Array(3).fill(['personalTimeStage','personalTimeDiscard']).flat(),'personalTimePreview']);
});
test('Поздний токен после ввода, смены, сброса или краткого запрета отзывается',async()=>{
 for(const reset of [p=>p.e.pNewStart.oninput(),p=>p.e.pCandidate.onchange(),p=>p.e.pList.onclick(),p=>p.e.tabNew.onclick(),p=>{p.warn('Стоп');p.warn('');}]){
  const d=deferred(),p=await page({personalTimeStage:()=>d.promise}),late=p.stage();await reset(p);d.resolve(staged);await late;
  assert.deepEqual(p.calls,[['personalTimeStage',...args],['personalTimeDiscard',staged.token]]);assert.equal(p.e.pTimeDiff.textContent,'');
 }
});
test('Подготовка и обзор взаимно исключают тему, место и время',async()=>{
 for(const [box,label,name] of [['pSubjectActions','Подготовить сохранение','personalSubjectStage'],['pLocationActions','Подготовить сохранение места','personalLocationStage']]){
  const d=deferred(),p=await page({personalTimeStage:()=>d.promise}),other=p.button(label,p.e[box]).onclick,late=p.stage();
  await p.stage();await other();d.resolve(staged);await late;await other();await p.e.pCheckTime.onclick();p.button('Назад').onclick();await other();await p.stage();
  assert.deepEqual(p.calls.map(c=>c[0]),['personalTimeStage','personalTimeDiscard',name]);
 }
});
test('Отбрасываем неверный обзор и не подтверждаем неизвестный результат',async()=>{
 for(const patch of [{owner:'чужой'},{zoneId:'UTC'},{extra:true},{after:{...after,end:before.end}}]){
  const p=await page({personalTimeStage:()=>({...staged,...patch})});await p.stage();assert.deepEqual(p.calls[1],['personalTimeDiscard',staged.token]);
  assert.doesNotMatch(p.e.pTimeDiff.textContent,/чужой|test-token|После:/);
 }
 for(const reply of [null,{...verified,verified:false},{...verified,after:before},{...verified,extra:true}]){
  const p=await page({personalTimeConfirm(){if(!reply)throw Error('секрет');return reply;}});await p.stage();await p.save()();
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);await p.check().onclick();
  assert.match(p.e.pTimeReconcileStatus.textContent,/Время соответствует.*не подтверждено.*Не повторяйте/);
  assert.deepEqual(p.calls.slice(1),[['personalTimeConfirm',staged.token],['personalTimeReconcile','a','one']]);
 }
});
test('Сверка после открытия без повторной записи; поздний ответ не меняет новую карточку',async()=>{
 const d=deferred(),p=await page({personalTimeReconcile:()=>d.promise}),click=p.check().onclick,late=click();await click();await p.stage();
 await p.e.pOpen.onclick();d.resolve({owner,state:'target-present',verified:false});await late;assert.equal(p.e.pTimeReconcileStatus.textContent,'');
 assert.deepEqual(p.calls,[['personalTimeReconcile','a','one']]);
 const q=await page({personalTimeReconcile:()=>({owner,state:'target-present',verified:true})});await q.check().onclick();assert.match(q.e.pTimeReconcileStatus.textContent,/Не удалось/);
});
test('Пока идёт подтверждение, новая карточка не запускает обзоры и не принимает старый результат',async()=>{
 const d=deferred(),p=await page({personalTimeConfirm:()=>d.promise}),{e}=p;await p.stage();const late=p.save()();
 await e.pOpen.onclick();const status=e.pBrowseStatus.textContent;
 e.pNewSubject.value='Иная';e.pNewLocation.value='Дом';e.pNewStart.value=args[5];e.pNewEnd.value=args[6];
 await p.stage();await p.button('Подготовить сохранение',e.pSubjectActions).onclick();await p.button('Подготовить сохранение места',e.pLocationActions).onclick();
 d.resolve(verified);await late;assert.equal(e.pBrowseStatus.textContent,status);assert.equal(e.pTimeDraft.hidden,false);
 assert.deepEqual(p.calls,[['personalTimeStage',...args],['personalTimeConfirm',staged.token]]);
});
test('При неполном адаптере остаётся простая сверка',async()=>{
 for(const name of ['personalTimeStage','personalTimeConfirm','personalTimeDiscard']){
  const {e}=await page({[name]:null});assert.equal(e.pTimeActions.children.length,0);await e.pCheckTime.onclick();assert.match(e.pTimeDiff.textContent,/Сверено/);
 }
 assert.ok((await page({personalTimeReconcile:null})).check().hidden);
});
