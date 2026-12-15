'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const calendars=['a','b'].map(key=>({key,mail:key+'@example.invalid'}));
const owner=calendars[0].mail,items=['private-one','private-two'].map((id,i)=>({id,at:Date.UTC(2031,4,10+i)}));
async function page(overrides={}){
 const e={},calls=[],close=[];
 function element(){return {value:'',textContent:'',children:[],dataset:{},append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars}),personalDeletePending(key){calls.push([key]);return {owner:key+'@example.invalid',items};},
  personalDeleteReconcile(key,id){calls.push([key,id]);return {owner:key+'@example.invalid',verified:false,state:'unchanged'};},...overrides};
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}}};
 await vm.runInNewContext(js,context);
 const change=key=>{e.owner.value=key;return e.owner.onchange();};await change('a');await e.tabPersonal.onclick();
 const {pRecovery:box,pPendingList:list,pPendingChoice:choice,pPendingCheck:check,pPendingStatus:status,pPendingClear:clear}=e;
 assert.ok(box);assert.deepEqual(calls,[]);
 function select(){choice.value=choice.children.at(-1).value;choice.onchange();assert.equal(check.disabled,false);}
 return {api,e,box,list,choice,check,status,clear,select,calls,change,mode:context.applyWriteMode,hide:()=>close.forEach(fn=>fn())};
}
test('Отдельный список без кэша, ручная сверка всех исходов, черновик не меняется',async()=>{
 const form=html.match(/<form id="personalForm"[\s\S]*?<\/form>/)[0];
 for(const id of ['pPendingList','pPendingCheck','pPendingClear'])assert.match(form,new RegExp(`<button id="${id}" type="button">[^<]+</button>`));
 assert.match(form,/id="pPendingStatus" role="status"/);
 const p=await page();assert.equal(p.box.hidden,false);p.e.pSubject.value='Черновик';
 await p.list.onclick();assert.deepEqual(p.calls,[['a']]);assert.equal(p.choice.children.length,3);
 assert.match(p.choice.children[1].textContent,/2031/);assert.doesNotMatch(JSON.stringify(p.choice.children),/private/);
 p.select();p.e.pCandidate.value='other';p.e.pCandidate.onchange();assert.equal(p.calls.length,1);
 for(const [state,pattern] of [['unchanged',/не измен/],['changed',/изменил/],['source-missing',/не найден/]]){
  p.api.personalDeleteReconcile=(...args)=>{assert.deepEqual(args,['a','private-two']);return {owner,state,verified:false};};
  await p.check.onclick();assert.match(p.status.textContent,pattern);assert.match(p.status.textContent,/перенос не подтверждён.*повтор/i);
 }
 assert.equal(p.e.pSubject.value,'Черновик');assert.equal(p.e.pCandidate.value,'other');
});
test('После замены списка старый выбор и отсоединённая кнопка не действуют',async()=>{
 const p=await page();await p.list.onclick();p.select();const stale=p.check.onclick;
 await p.list.onclick();p.select();await stale();p.check.isConnected=false;await p.check.onclick();
 assert.deepEqual(p.calls,[['a'],['a']]);
 p.check.isConnected=true;p.mode({calendars:[{key:'a',mail:'other@example.invalid'}]});
 assert.ok(p.box.hidden);assert.equal(p.choice.children.length,0);
});
test('Запрет, неполный API, чужой ящик и ошибки',async()=>{
 for(const method of ['personalDeletePending','personalDeleteReconcile'])assert.ok((await page({[method]:null})).box.hidden);
 const p=await page();p.mode({writeWarning:'TB163+'});assert.ok(p.box.hidden);p.mode({writeWarning:''});
 p.api.personalDeletePending=()=>({owner:'foreign',items});await p.list.onclick();assert.equal(p.choice.children.length,0);
 p.api.personalDeletePending=()=>({owner,items});await p.list.onclick();p.select();
 for(const result of [{owner:'foreign',state:'changed',verified:false},{owner,state:'changed',verified:true},null]){
  p.api.personalDeleteReconcile=()=>{if(!result)throw Error('private');return result;};await p.check.onclick();
  assert.match(p.status.textContent,/не удалось.*перенос не подтверждён.*повтор/i);assert.doesNotMatch(p.status.textContent,/foreign|private|изменил/);
 }
});
test('Смена ящика, очистка и закрытие отсекают поздние ответы и сохранённые обработчики',async()=>{
 for(const stop of [p=>p.change('b'),p=>p.clear.onclick(),p=>p.hide(),p=>{p.mode({writeWarning:'TB163+'});p.mode({writeWarning:''});}]){
  const p=await page();await p.list.onclick();p.select();let resolve;
  p.api.personalDeleteReconcile=(...args)=>{p.calls.push(args);return new Promise(r=>{resolve=r;});};
  const run=p.check.onclick,oldList=p.list.onclick,first=run();await run();await oldList();assert.equal(p.calls.length,2);
  await stop(p);assert.equal(p.choice.children.length,0);await run();await oldList();assert.equal(p.calls.length,2);
  resolve({owner,state:'changed',verified:false});await first;assert.equal(p.status.textContent,'');
 }
 const p=await page();let resolve;const list=p.api.personalDeletePending;
 p.api.personalDeletePending=key=>{p.calls.push([key]);return new Promise(r=>{resolve=r;});};
 const first=p.list.onclick();await p.list.onclick();await p.change('b');p.api.personalDeletePending=list;await p.list.onclick();p.select();
 resolve({owner,items:[]});await first;await p.check.onclick();assert.deepEqual(p.calls,[['a'],['b'],['b','private-two']]);
});
