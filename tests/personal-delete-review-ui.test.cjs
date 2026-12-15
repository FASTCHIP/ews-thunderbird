'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const revision='a'.repeat(64),owner='a@example.invalid';
const view={owner,subject:'Планы',start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z',allDay:false};
async function page(mode='default',fields={}){
 const e={},calls=[],drops=[],effects=[],close=[];let focused;
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){focused=this;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const item={...view,revision,location:'Зал',...fields};
 const state={reply:{...view,token:'exact-T',...fields}};
 const adapter={stage(...args){calls.push(args);return state.reply;},discard(token){drops.push(token);}};
 if(mode==='partial')delete adapter.discard;
 const api={inspect:()=>({calendars:[{key:'a',mail:owner}]}),personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),
  personalInspect:()=>item,personalDeleteStage:adapter.stage,personalDeleteDiscard:adapter.discard,
  personalSubjectStage:()=>{effects.push('stage');return {owner,before:view.subject,after:'Новое',token:'edit'};},
  personalSubjectDiscard:t=>effects.push(t),personalSubjectConfirm:t=>{effects.push(['confirm',t]);return state.confirm;}};
 if(mode==='noStage')delete api.personalDeleteStage;
 if(mode==='noDiscard')delete api.personalDeleteDiscard;
 if(mode==='badStage')api.personalDeleteStage=true;
 if(mode==='badDiscard')api.personalDeleteDiscard={};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},adapter,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 const init='const personalBrowser=bindPersonalBrowser();';assert.ok(js.includes(init));
 await vm.runInNewContext(['full','partial'].includes(mode)?js.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,adapter);'):js,context);
 const visible=()=>e.pBrowse.children.filter(n=>!n.hidden),start=()=>visible().find(n=>/предпросмотр.*удалённые/i.test(n.textContent)&&n.type==='button'),
  back=()=>visible().find(n=>n.textContent==='Назад'),text=()=>visible().map(n=>n.textContent).join(' ');
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 select('one');assert.equal(start(),undefined);await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 return Object.assign(state,{e,calls,drops,effects,start,back,text,select,focus:()=>focused,hide:()=>close.forEach(fn=>fn()),
  warning:writeWarning=>context.applyWriteMode({writeWarning})});
}
test('Без обоих методов или ревизии действия нет',async()=>{
 for(const p of [await page('noStage'),await page('noDiscard'),await page('badStage'),await page('badDiscard'),
                 await page('partial'),await page('full',{revision:null}),await page('default',{revision:null})]){
  assert.equal(p.start(),undefined);assert.deepEqual(p.calls,[]);
 }
});
test('Отдельный обзор, сроки и возврат фокуса без записи',async()=>{
 for(const mode of ['default','full'])for(const fields of [{},{allDay:true,start:'2030-01-02',end:'2030-01-04'}]){
  const p=await page(mode,fields),button=p.start();assert.ok(button);await button.onclick();
  assert.deepEqual(p.calls,[['a','one',revision]]);assert.equal(p.focus(),p.back());
  assert.match(p.text(),/Ящик: a@example.invalid.*Тема: Планы/);assert.match(p.text(),/Удалённые.*ничего не удалено/i);
  assert.match(p.text(),fields.allDay?/Весь день: 2 января.*3 января/:/Время: .*2030.*2030/);
  assert.doesNotMatch(p.text(),/exact-T|Подтвердить|Сохранить/);
  const cancel=p.back().onclick;cancel();cancel();p.hide();assert.deepEqual(p.drops,['exact-T']);assert.equal(p.focus(),button);
  assert.deepEqual(p.effects,[]);
 }
});
test('Отказ и несовпадение: отзываем только полученный токен, ответ не показываем',async()=>{
 const p=await page();let i=0;
 for(const bad of [{extra:true},...Object.keys(view).map(k=>({[k]:'подмена'}))]){
  const token='bad-'+(++i);p.reply={...view,...bad,token};await p.start().onclick();
  assert.deepEqual(p.drops.splice(0),[token]);assert.match(p.text(),/не удалось.*ничего не удалено/i);assert.doesNotMatch(p.text(),/подмена|bad-/);
 }
 p.reply={...view,token:' '};await p.start().onclick();assert.equal(p.back(),undefined);assert.deepEqual(p.drops,[]);
});
test('Отмена, смена, запрет и закрытие обезвреживают запоздалый результат',async()=>{
 for(const stop of [p=>p.back().onclick(),p=>p.select('two'),p=>p.warning('Запрет'),p=>p.hide()]){
  const p=await page();let resolve;p.reply=new Promise(r=>{resolve=r;});
  const run=p.start().onclick,first=run();await run();assert.equal(p.calls.length,1);stop(p);
  const before=p.text();resolve({...view,token:'late'});await first;assert.equal(p.text(),before);assert.deepEqual(p.drops,['late']);
 }
 for(const stop of [p=>p.hide(),p=>p.select('two')]){
  const p=await page();await p.start().onclick();stop(p);p.hide();assert.deepEqual(p.drops,['exact-T']);
 }
});
test('Подготовка правки и обзор перемещения взаимно исключаются, черновик остаётся',async()=>{
 const p=await page(),{e}=p,run=p.start().onclick,stage=e.pSubjectActions.children.find(b=>b.textContent==='Подготовить сохранение');
 e.pNewSubject.value='Новое';e.pNewSubject.oninput();await run();assert.ok(stage.disabled);await stage.onclick();assert.deepEqual(p.effects,[]);
 p.back().onclick();assert.equal(e.pNewSubject.value,'Новое');await stage.onclick();await run();assert.equal(p.calls.length,1);
 assert.deepEqual(p.effects,['stage']);assert.deepEqual(p.drops,['exact-T']);
 let finish;p.confirm=new Promise(r=>{finish=r;});
 const save=e.pSubjectActions.children.find(b=>b.textContent==='Сохранить').onclick();
 await run();assert.equal(p.start(),undefined);assert.equal(p.calls.length,1);
 finish(null);await save;assert.equal(p.start(),undefined);assert.deepEqual(p.effects,['stage',['confirm','edit']]);
});
test('Старый запрос и старая кнопка не затрагивают новый обзор',async()=>{
 const p=await page();let resolve;p.reply=new Promise(r=>{resolve=r;});
 const first=p.start().onclick(),cancel=p.back().onclick;
 p.warning('Запрет');p.warning('');assert.equal(p.e.pSubjectDraft.disabled,false);
 p.reply={...view,token:'new'};await p.start().onclick();const text=p.text();
 cancel();resolve({...view,token:'old'});await first;
 assert.deepEqual(p.drops,['old']);assert.equal(p.text(),text);
 p.back().onclick();assert.deepEqual(p.drops,['old','new']);
});
