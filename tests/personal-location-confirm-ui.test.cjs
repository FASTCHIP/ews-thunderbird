'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before='Зал',after='<Офис>',token='test-token';
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'},view={owner,before,after};
const prepare='Подготовить сохранение места',save='Сохранить место',subject='Подготовить сохранение';
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};}
async function page(methods={}){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,checked:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],api={inspect:async()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:[{...times,id:'one'}]}),
  personalInspect:()=>({...times,owner,subject:'Тема',location:before,revision}),personalLocationPreview:()=>view,
  personalLocationStage(...args){calls.push(['stage',...args]);return {...view,after:args[3],token};},
  personalLocationConfirm(t){calls.push(['confirm',t]);return {...view,verified:true};},personalLocationDiscard(t){calls.push(['discard',t]);},
  personalLocationReconcile(...args){calls.push(['check',...args]);return {owner,state:'target-present',verified:false};},
  personalSubjectStage(){calls.push(['subject']);return {owner,before:'Тема',after:'Иная',token:'s'};},personalSubjectDiscard(){},personalSubjectConfirm(){},...methods};
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pLocation.value='Черновик';e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 const input=value=>{e.pNewLocation.value=value;e.pNewLocation.oninput();};input(' '+after+' ');e.pNewSubject.value='Иная';e.pNewSubject.oninput();
 function button(label,box=e.pLocationActions){const b=box?.children.find(x=>x.textContent===label);assert.ok(b,label);assert.equal(b.type,'button');return b;}
 return {e,calls,input,button,stage:()=>button(prepare).onclick(),check:()=>button('Проверить сохранение места',e.pLocationReconcileActions),warn:writeWarning=>ctx.applyWriteMode({writeWarning})};
}
test('Обзор, отмена, ввод и однократное подтверждение',async()=>{
 const d=deferred(),p=await page({personalLocationConfirm(t){p.calls.push(['confirm',t]);return d.promise;}}),{e,button}=p;
 await p.stage();assert.match(e.pLocationDiff.textContent,/Ящик: a@example.invalid.*До: Зал.*После: <Офис>.*Без приглашений.*тем/i);
 const old=button(save).onclick;button('Назад').onclick();await p.stage();p.input(after);await p.stage();await old();
 const click=button(save).onclick,late=click();await click();assert.ok(e.pSubjectDraft.hidden&&e.pLocationDraft.hidden&&e.pDetail.hidden);
 d.resolve({...view,verified:true});await late;assert.match(e.pBrowseStatus.textContent,/сохранено.*проверено/i);assert.equal(e.pLocation.value,'Черновик');
 const args=['stage','a','one',before,after,revision];assert.deepEqual(p.calls,[args,['discard',token],args,['discard',token],args,['confirm',token]]);
});
test('Поздний токен после ввода, сброса или запрета отзывается',async()=>{
 for(const reset of [p=>p.input(after),p=>p.e.pCandidate.onchange(),p=>{p.warn('Запрет');p.warn('');}]){
  const d=deferred(),p=await page({personalLocationStage:()=>d.promise});const late=p.stage();reset(p);d.resolve({...view,token});await late;
  assert.deepEqual(p.calls,[['discard',token]]);assert.equal(p.e.pLocationDiff.textContent,'');
 }
});
test('Подготовка и обзор исключают параллельную запись обоих полей',async()=>{
 const d=deferred(),p=await page({personalLocationStage(){p.calls.push(['stage']);return d.promise;}});
 const theme=p.button(subject,p.e.pSubjectActions).onclick,place=p.button(prepare).onclick,late=place();await place();await theme();
 d.resolve({...view,token});await late;await theme();p.button('Назад').onclick();await theme();await place();
 assert.deepEqual(p.calls,[['stage'],['discard',token],['subject']]);
});
test('Очистка только по галке; неизвестность и отдельная проверка без повтора',async()=>{
 const p=await page(),{e}=p;assert.equal(p.check().hidden,false);p.input(' ');await p.stage();assert.deepEqual(p.calls,[]);
 e.pClearLocation.checked=true;e.pClearLocation.onchange();await p.stage();assert.match(e.pLocationDiff.textContent,/очистить/i);
 await p.button(save).onclick();assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
 await p.check().onclick();assert.match(e.pLocationReconcileStatus.textContent,/место соответствует запрошенному изменению.*не подтверждено.*Не повторяйте/i);
 assert.deepEqual(p.calls,[['stage','a','one',before,'',revision],['confirm',token],['check','a','one']]);
});
test('Запрет отзывает обзор, но оставляет простую сверку',async()=>{
 const p=await page();await p.stage();const old=p.button(save).onclick;p.warn('Запрет');await old();assert.ok(p.check().hidden);
 assert.equal(p.e.pLocationActions.children.length,0);await p.e.pCheckLocation.onclick();assert.match(p.e.pLocationDiff.textContent,/НЕ сохранены/);
 assert.deepEqual(p.calls.map(c=>c[0]),['stage','discard']);
});
test('Без полного набора методов записи остаётся простая сверка',async()=>{
 for(const name of ['personalLocationStage','personalLocationDiscard','personalLocationConfirm']){
  const p=await page({[name]:undefined});assert.equal(p.e.pLocationActions.children.length,0);
  await p.e.pCheckLocation.onclick();assert.match(p.e.pLocationDiff.textContent,/НЕ сохранены/);
 }
 assert.ok((await page({personalLocationReconcile:null})).check().hidden);
});
test('После открытия проверка не повторяет запись и не обновляет другую карточку',async()=>{
 const d=deferred(),p=await page({personalLocationReconcile(...args){p.calls.push(args);return d.promise;}});
 const check=p.check().onclick,late=check();await check();await p.stage();await p.button(subject,p.e.pSubjectActions).onclick();
 await p.e.pOpen.onclick();d.resolve({owner,state:'target-present',verified:false});await late;await check();
 assert.deepEqual(p.calls,[['a','one']]);assert.equal(p.e.pLocationReconcileStatus.textContent,'');
});
test('Позднее подтверждение не меняет новую карточку и блокирует подготовку темы',async()=>{
 const d=deferred(),p=await page({personalLocationConfirm:()=>d.promise});await p.stage();const late=p.button(save).onclick();
 await p.e.pOpen.onclick();p.e.pNewSubject.value='Иная';p.e.pNewSubject.oninput();await p.button(subject,p.e.pSubjectActions).onclick();
 const status=p.e.pBrowseStatus.textContent;d.resolve({...view,verified:true});await late;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls.map(c=>c[0]),['stage']);
});
test('Чужой обзор отзывается, неподходящий ответ проверки не раскрывается',async()=>{
 const p=await page({personalLocationStage:()=>({...view,owner:'чужой',token}),personalLocationReconcile:()=>({owner,state:'target-present',verified:true})});
 await p.stage();assert.deepEqual(p.calls,[['discard',token]]);assert.doesNotMatch(p.e.pLocationDiff.textContent,/чужой|test-token/);
 await p.check().onclick();assert.match(p.e.pLocationReconcileStatus.textContent,/Не удалось/);
});
