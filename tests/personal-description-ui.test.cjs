'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),before=' \tПлан\n\n<б> ',after=' <x> &\n😀\n ',ok={owner,before,after};
async function page(check,fields={},writeWarning=''){
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(){},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],writes=[],times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({writeWarning,calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...times}))}),
  personalInspect:()=>({...times,owner,revision,description:before,...fields})};
 if(check)api.personalDescriptionCheck=(...args)=>{calls.push(args);return check(...args);};
 for(const op of ['Stage','Confirm','Discard'])api['personalDescription'+op]=()=>writes.push(op);
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);
 const mailbox=value=>{e.owner.value=value;return e.owner.onchange();};
 const open=id=>{e.pCandidate.value=id;e.pCandidate.onchange();return e.pOpen.onclick();};
 await mailbox('a');await e.tabPersonal.onclick();e.pBody.value='Создание';await e.pList.onclick();await open('one');
 function controls(){
  const nodes=e.pBrowse.children.find(n=>!n.hidden&&n.id==='pDescriptionDraft').children;
  const get=id=>nodes.find(n=>n.id===id),edit=get('pEditDescription'),diff=get('pDescriptionDiff');
  return {edit,diff,button:get('pCheckDescription'),change(value){edit.value=value;edit.oninput();},
   compare:nodes.find(n=>n.textContent==='Сравнить описание').onclick,reset:nodes.find(n=>/Сбросить черновик/.test(n.textContent)).onclick};
 }
 return {e,calls,writes,ctx,mailbox,open,controls,...controls()};
}
test('Без метода, ревизии или при запрете TB163+ остаются локальное сравнение и сброс',async()=>{
 for(const p of [await page(),await page(()=>ok,{revision:'x'}),await page(()=>ok,{},'TB163+')]){
  assert.ok(!p.button||p.button.disabled||p.button.hidden);p.change(after);p.compare();assert.ok(p.diff.textContent.includes(after));
  await p.button?.onclick?.();p.reset();assert.equal(p.edit.value,before);assert.equal(p.diff.textContent,'');assert.deepEqual(p.calls,[]);
 }
});
test('Отдельная сверка передаёт пять строк, сохраняет пробелы и явно показывает очистку',async()=>{
 const p=await page((key,id,before,after)=>({owner,before,after}));
 assert.ok(p.button);assert.equal(p.button.tag,'button');assert.equal(p.button.type,'button');assert.equal(p.button.textContent,'Сверить описание');
 await p.button.onclick();for(const bad of ['\r','\u202e','\ud800','😀'.repeat(8000)+'я',null]){p.change(bad);await p.button.onclick();}
 p.change(after);p.compare();assert.deepEqual(p.calls,[]);await p.button.onclick();
 assert.match(p.diff.textContent,/Описание сверено/);assert.ok(p.diff.textContent.includes(`Было:\n${before}\nСтало:\n${after}\n`));
 assert.match(p.diff.textContent,/формат не (проверен|доказан|подтверждён)/i);assert.match(p.diff.textContent,/Ничего не сохранено/);
 assert.equal(p.diff.innerHTML,undefined);p.change('');await p.button.onclick();assert.match(p.diff.textContent,/очистить описание/i);
 assert.deepEqual(p.calls,[after,''].map(v=>['a','one',before,v,revision]));assert.deepEqual(p.writes,[]);assert.equal(p.e.pBody.value,'Создание');
});
test('Отказ и неточный ответ не раскрывают данные',async()=>{
 let value;const p=await page(async()=>{if(!value)throw Error('Чужое');return value;});p.change(after);
 for(value of [null,Object.create(ok),{...ok,token:'Чужое'},{...ok,owner:'Чужое'},{...ok,before:before.trim()},{...ok,after:after.trim()}]){
  await p.button.onclick();assert.match(p.diff.textContent,/не удалось.*не сохранено/is);assert.doesNotMatch(p.diff.textContent,/Чужое|Было:|Описание сверено/);
 }
 assert.deepEqual(p.writes,[]);
});
test('Двойной клик и поздний ответ после правки, сброса, блокировки или смены контекста',async()=>{
 for(const action of ['ввод','сброс','замок','запрет','карточка','ящик','привязка','сравнение']){
  let finish;const pending=new Promise(r=>{finish=r;}),p=await page(()=>pending);p.change(after);
  const run=p.button.onclick,first=run(),second=run();assert.equal(p.calls.length,1);assert.ok(p.button.disabled);
  if(action==='ввод'){p.change('Б');p.change(after);}
  if(action==='сброс'){p.reset();p.change(after);}
  if(action==='замок'){p.ctx.lock(true);p.ctx.lock(false);}
  if(action==='запрет'){p.ctx.applyWriteMode({writeWarning:'TB163+'});p.ctx.applyWriteMode({writeWarning:''});}
  if(action==='карточка'){await p.open('two');await run();assert.equal(p.controls().diff.textContent,'');}
  if(action==='ящик'){await p.mailbox('b');await run();}
  if(action==='привязка')for(const mail of ['b@example.invalid',owner])p.ctx.applyWriteMode({calendars:[{key:'a',mail}]});
  if(action==='сравнение')p.compare();
  const local=p.diff.textContent;finish(ok);await Promise.all([first,second]);assert.equal(p.calls.length,1);
  assert.equal(p.diff.textContent,local);if(action!=='сравнение')assert.equal(local,'');else assert.ok(local.includes(after));
 }
});
