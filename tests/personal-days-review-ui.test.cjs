'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const js=fs.readFileSync('xpi/meetings.js','utf8'),html=fs.readFileSync('xpi/meetings.html','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const before={start:'2032-02-28',end:'2032-03-01'},after={start:'2032-03-14',end:'2032-03-16'};
const check={owner,zoneId:zone.id,before,after},token='opaque:42',staged={...check,token},verified={...check,verified:true};
async function page(options={}){
 const e={},calls=[],close=[];
 function element(tag){return {tag,value:'',textContent:'',children:[],dataset:{},attrs:{},
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}},
  remove(){this.parent.children=this.parent.children.filter(n=>n!==this);this.isConnected=false;},
  replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},
  getAttribute(k){return this.attrs[k];},addEventListener(){},querySelectorAll(){return [];},focus(){this.focused=true;}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const item={owner,subject:'Дни',location:'Зал',revision,allDay:true,startZone:zone,endZone:zone,...before};
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),personalList:key=>({key,rows:[{id:'one',...item}]}),
  personalInspect:()=>item,personalLocationPreview(){},personalDaysCheck(){calls.push('check');return check;},
  personalDaysStage(){calls.push('api');},personalDaysDiscard(){calls.push('api');},personalDaysConfirm(){calls.push('api');}};
 const adapter={stage(...args){calls.push(['stage',...args]);return options.stage?options.stage():staged;},
  discard(...args){calls.push(['discard',...args]);},confirm(...args){calls.push(['confirm',...args]);return options.confirm?options.confirm():verified;}};
 if(options.stock){
  api.personalDaysStage=(...args)=>adapter.stage(...args);
  api.personalDaysConfirm=(...args)=>adapter.confirm(...args);
  api.personalDaysDiscard=(...args)=>adapter.discard(...args);
  if(options.missing)delete api[options.missing];
 }
 if(options.read)api.personalDaysReconcile=(...args)=>{calls.push(['read',...args]);return options.read();};
 const ui={bind(){},clearResults(){},reset(){}},context={document,adapter,location:{hash:''},browser:{ewsReader:api},
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 const init='const personalBrowser=bindPersonalBrowser();';assert.ok(js.includes(init));
 await vm.runInNewContext(options.stock?js:js.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,adapter);'),context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();
 const box=e.pBrowse.children.find(n=>n.tag==='fieldset'),[first,last]=box.children.filter(n=>n.type==='date');
 const button=re=>box.children.find(n=>n.tag==='button'&&!n.hidden&&re.test(n.textContent));
 const diff=box.children.find(n=>n.id==='pDaysDiff');
 if(!options.lastOnly){first.value=after.start;first.oninput();}
 last.value='2032-03-15';last.onchange();
 const stage=button(/^Подготовить/);if(!options.stock)assert.ok(stage,'Отдельная подготовка дат');
 return {api,box,e,first,last,diff,stage,button,calls,hide:()=>close.forEach(f=>f()),block:()=>context.applyWriteMode({writeWarning:'Стоп'}),
  save:()=>button(/^Сохранить/),back:()=>button(/^Назад$/)};
}
const lastOnly={...check,after:{start:before.start,end:after.end}};
const stageCall=['stage','a','one',before.start,before.end,zone.id,before.start,'2032-03-15',revision];
async function dates(review=false,stage=()=>({...lastOnly,token})){
 const p=await page({stock:true,lastOnly:true,stage,confirm:()=>({...lastOnly,verified:true})});
 retained(p);
 if(review){
  await p.stage.onclick();assert.deepEqual(p.calls,[stageCall]);
  assert.match(p.diff.textContent,/После:.*2032-02-28.*2032-03-15/);
  p.summary=p.diff.textContent;p.saved=p.save().onclick;
 }
 return p;
}
function retained(p,last='2032-03-15'){
 const {e}=p;
 assert.equal(e.owner.value,'a');assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);
 assert.ok(e.pBrowse.children.includes(p.box)&&!p.box.hidden);
 assert.deepEqual([p.first.value,p.last.value,e.pNewSubject.value,e.pNewLocation.value],[before.start,last,'Дни','Зал']);
}
function keptDays(p){
 assert.ok(p.e.pBrowse.children.includes(p.box)&&!p.box.hidden&&!p.box.disabled);
 assert.deepEqual([p.first.value,p.last.value],[before.start,'2032-03-15']);
}
async function dirtySubject(){
 const p=await dates(),{e}=p;
 assert.ok(!p.stage.disabled&&!e.pSubjectDraft.hidden);
 e.pNewSubject.value='Другая тема';e.pNewSubject.oninput();
 assert.equal(p.stage.disabled,true);await p.stage.onclick();assert.deepEqual(p.calls,[]);
 return p;
}
function cancelSubject(p){
 const {e}=p,cancel=e.pSubjectActions.children.find(b=>b.textContent==='Отмена');
 assert.ok(cancel&&!cancel.hidden&&!cancel.disabled);cancel.onclick();
 assert.equal(e.pSubjectDraft.hidden,true);assert.equal(e.pNewSubject.value,'');
 keptDays(p);assert.deepEqual(p.calls,[]);
}
async function reviewAfterCancel(){
 const p=await dirtySubject();cancelSubject(p);
 assert.equal(p.button(/^Подготовить/),p.stage);
 assert.equal(p.stage.disabled,false,'Сразу после «Отмены» темы даты можно подготовить без повторного ввода');
 await p.stage.onclick();assert.deepEqual(p.calls,[stageCall]);keptDays(p);
 assert.match(p.diff.textContent,/После:.*2032-02-28.*2032-03-15 включительно/);
 assert.ok(!p.diff.hidden&&!p.save().disabled&&!p.back().disabled);
 return p;
}
test('Штатно: после отмены темы сохраняем только даты ровно один раз',async()=>{
 const p=await reviewAfterCancel(),save=p.save().onclick;
 await Promise.all([save(),save()]);await save();
 assert.deepEqual(p.calls,[stageCall,['confirm',token]]);
 assert.match(p.e.pBrowseStatus.textContent,/Даты сохранены и проверены/);
});
test('Штатно: Назад после отмены темы сохраняет ввод и отзывает обзор дат',async()=>{
 const p=await reviewAfterCancel(),save=p.save().onclick;
 await p.back().onclick();keptDays(p);assert.ok(!p.stage.disabled);assert.equal(p.save(),undefined);
 await save();assert.deepEqual(p.calls,[stageCall,['discard',token]]);
});
test('Штатно: отмена темы не снимает блокировку из-за правки места',async()=>{
 const p=await dirtySubject(),place=p.e.pNewLocation;
 place.value='Другой зал';place.oninput();cancelSubject(p);
 assert.equal(place.value,'Другой зал');assert.equal(p.stage.disabled,true);
 await p.stage.onclick();assert.deepEqual(p.calls,[]);
});
test('Штатно: скрытие и очистка темы без Отмены не разрешают подготовку дат',async()=>{
 const p=await dirtySubject(),{e}=p;
 e.pSubjectDraft.hidden=true;e.pNewSubject.value='';e.pNewSubject.oninput=null;
 e.pNewLocation.oninput();assert.equal(p.stage.disabled,true);
 await p.stage.onclick();assert.deepEqual(p.calls,[]);
});
test('Штатно: подмена узла темы сразу после Отмены блокирует Stage',async()=>{
 const p=await dirtySubject();cancelSubject(p);
 p.e.pNewSubject={...p.e.pNewSubject};await p.stage.onclick();
 assert.deepEqual(p.calls,[]);assert.equal(p.save(),undefined);
});
for(const [what,tamper] of [
 ['подмена узла темы',e=>{e.pNewSubject={...e.pNewSubject};}],
 ['изменение скрытой темы без события',e=>{e.pNewSubject.value='Другая тема';}]
])test(`Штатно: ${what} после отмены темы исключает подтверждение дат`,async()=>{
 const p=await reviewAfterCancel(),save=p.save().onclick;
 tamper(p.e);await save();await save();assert.deepEqual(p.calls,[stageCall,['discard',token]]);
});
function local(e,id){
 return e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id===id&&!n.hidden);
}
function navigate(e,to){
 if(to==='список')return e.pList.onclick();
 if(to==='вкладка')return e.tabNew.onclick();
 e.owner.value='b';return e.owner.onchange();
}
function closed(e){
 assert.ok(e.switchNotice.hidden);assert.equal(local(e,'pDescriptionDrop'),undefined);
}
async function ask(p,to){
 const {e}=p;await navigate(e,to);
 const list=to==='список';
 const stay=list?local(e,'pDescriptionStay'):e.switchStay,drop=list?local(e,'pDescriptionDrop'):e.switchConfirm;
 assert.ok(list?stay&&drop:!e.switchNotice.hidden,'Нет вопроса о потере дат');
 assert.ok(!stay.disabled&&!drop.disabled&&!stay.hidden&&!drop.hidden);retained(p);
 return {stay:stay.onclick,drop:drop.onclick};
}
function left(e,to){
 closed(e);assert.equal(e.pDetail.hidden,true);
 assert.equal(e.owner.value,to==='ящик'?'b':'a');assert.equal(e.personalForm.hidden,to==='вкладка');
 if(to==='вкладка')assert.equal(e.newForm.hidden,false);
 if(to==='список')assert.match(e.pBrowseStatus.textContent,/Выберите запись/);
}
async function saveOnce(p){
 retained(p);closed(p.e);assert.deepEqual(p.calls,[stageCall]);
 assert.equal(p.diff.textContent,p.summary);assert.ok(!p.diff.hidden&&!p.box.disabled&&!p.save().disabled);
 await p.saved();await p.saved();assert.deepEqual(p.calls,[stageCall,['confirm',token]]);
 assert.match(p.e.pBrowseStatus.textContent,/Даты сохранены и проверены/);
}
for(const to of ['список','вкладка','ящик']){
 test(`${to}: только последний день, остаться и затем уйти без обзора`,async()=>{
  const p=await dates();await (await ask(p,to)).stay();closed(p.e);retained(p);
  await (await ask(p,to)).drop();left(p.e,to);assert.deepEqual(p.calls,[]);
 });
 test(`${to}: готовый обзор, сохранение только после «Остаться»`,async()=>{
  const p=await dates(true),q=await ask(p,to);
  await p.saved();assert.deepEqual(p.calls,[stageCall]);await q.stay();await saveOnce(p);
 });
 test(`${to}: явный уход отзывает ровно один токен`,async()=>{
  const p=await dates(true),q=await ask(p,to);assert.deepEqual(p.calls,[stageCall]);
  await q.drop();left(p.e,to);assert.deepEqual(p.calls,[stageCall,['discard',token]]);
  await p.saved();assert.deepEqual(p.calls,[stageCall,['discard',token]]);
 });
 test(`${to}: подмена последнего дня без события отзывает согласие`,async()=>{
  const p=await dates(),q=await ask(p,to);p.last.value='2032-03-17';await q.drop();
  retained(p,'2032-03-17');assert.deepEqual(p.calls,[]);
 });
 test(`${to}: после возврата исходных дат вопрос не нужен`,async()=>{
  const p=await dates();p.button(/^Вернуть/).onclick();retained(p,'2032-02-29');
  await navigate(p.e,to);left(p.e,to);assert.deepEqual(p.calls,[]);
 });
 for(const stay of [true,false])test(`${to}: поздний Stage после ${stay?'«Остаться»':'ухода'}`,async()=>{
  let finish;const p=await dates(false,()=>new Promise(resolve=>{finish=resolve;}));
  const pending=p.stage.onclick(),q=await ask(p,to);await (stay?q.stay():q.drop());
  finish({...lastOnly,token});await pending;
  assert.deepEqual(p.calls,[stageCall,['discard',token]]);assert.equal(p.save(),undefined);
  if(stay){closed(p.e);retained(p);assert.ok(!p.stage.disabled);}else left(p.e,to);
 });
}
test('Ошибка inspect при смене ящика сохраняет даты, обзор и возможность записи',async()=>{
 const p=await dates(true);let attempts=0;
 p.api.inspect=async()=>{attempts++;throw Error('private');};
 const q=await ask(p,'ящик');assert.equal(attempts,0);await q.drop();assert.equal(attempts,1);
 await saveOnce(p);
});
test('Штатный режим только сравнивает при отсутствии любого метода записи',async()=>{
 for(const missing of ['personalDaysStage','personalDaysDiscard','personalDaysConfirm']){
  const p=await page({stock:true,missing});assert.equal(p.stage,undefined);await p.button(/^Сравнить/).onclick();
  assert.match(p.diff.textContent,/После:/);assert.deepEqual(p.calls,['check']);assert.equal(p.save(),undefined);
  assert.ok(!p.box.children.some(n=>n.id==='pDaysReconcile'));
 }
});
function controls(p){
 const group=p.e.pBrowse.children.find(n=>n.tag==='fieldset'&&!n.hidden);
 const byId=id=>group.children.find(n=>n.id===id);
 const button=byId('pDaysReconcile'),status=byId('pDaysReconcileStatus');
 assert.equal(button.type,'button');assert.equal(button.attrs['aria-describedby'],status.id);assert.equal(status.attrs.role,'status');
 return {button,status};
}
const match={owner,state:'target-present',verified:false};
test('Штатно: Назад, неопределённость, повторное открытие и сверка без повтора записи',async()=>{
 let attempt=0;
 const p=await page({stock:true,confirm(){throw Error('private');},read(){if(!attempt++)throw Error('private');return match;}});
 assert.ok(p.stage);await p.stage.onclick();await p.back().onclick();await p.stage.onclick();await p.save().onclick();
 assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);
 await p.e.pOpen.onclick();const {button,status}=controls(p);assert.ok(!button.disabled);
 await button.onclick();assert.match(status.textContent,/Не удалось/);assert.doesNotMatch(status.textContent,/private/);
 await button.onclick();assert.match(status.textContent,/Даты.*соответствуют.*не подтверждено.*не повторяйте/i);
 const stage=['stage','a','one',before.start,before.end,zone.id,after.start,'2032-03-15',revision];
 assert.deepEqual(p.calls,[stage,['discard',token],stage,['confirm',token],['read','a','one'],['read','a','one']]);
});
test('Сверка принимает только наблюдения контроллера дат из своего ящика',async()=>{
 for(const [result,re] of [[{...match,state:'unchanged'},/не изменилась/],[{...match,state:'changed'},/иначе/],
  ...[{owner:'b'},{verified:true},{token},{state:'source-missing'}].map(change=>[{...match,...change},/Не удалось/])]){
  const p=await page({stock:true,read:()=>result});p.button(/^Вернуть/).onclick();const {button,status}=controls(p);
  await button.onclick();assert.match(status.textContent,re);assert.match(status.textContent,/не подтверждено.*не повторяйте/i);
 }
});
test('Сверка блокируется правками и обзором, поздний ответ не переносится',async()=>{
 for(const revoke of [p=>p.block(),p=>p.e.pOpen.onclick(),p=>{p.e.owner.value='b';},p=>p.hide(),p=>p.first.oninput()]){
  let finish;const p=await page({stock:true,read:()=>new Promise(resolve=>{finish=resolve;})});
  const {button,status}=controls(p),run=button.onclick;assert.ok(button.disabled);await run();
  await p.stage.onclick();await run();await p.back().onclick();p.button(/^Вернуть/).onclick();
  p.e.pNewSubject.value='Правка';p.e.pNewSubject.oninput();await run();p.e.pNewSubject.value='Дни';p.e.pNewSubject.oninput();
  const pending=run();await run();await revoke(p);const text=status.textContent;finish(match);await pending;
  assert.equal(status.textContent,text);assert.deepEqual(p.calls.slice(1),[['discard',token],['read','a','one']]);
 }
});
test('Штатное подтверждение исключает сверку старой карточки',async()=>{
 let finish;const p=await page({stock:true,read:()=>match,confirm:()=>new Promise(resolve=>{finish=resolve;})});
 const run=controls(p).button.onclick;await p.stage.onclick();const pending=p.save().onclick();
 await run();finish(verified);await pending;await run();
 assert.deepEqual(p.calls.slice(1),[['confirm',token]]);assert.match(p.e.pBrowseStatus.textContent,/Даты сохранены и проверены/);
});
test('Включённые даты, отдельное подтверждение и защита от повтора',async()=>{
 const p=await page();p.e.pSubject.value='Черновик';const stage=p.stage.onclick;await stage();await stage();
 assert.deepEqual(p.calls,[['stage','a','one',before.start,before.end,zone.id,after.start,'2032-03-15',revision]]);
 assert.match(p.diff.textContent,/a@example.invalid.*Eastern Standard Time.*До:.*2032-02-28.*2032-02-29.*включ.*После:.*2032-03-14.*2032-03-15.*включ/i);
 assert.doesNotMatch(p.diff.textContent,/opaque|2032-03-16|2032-03-01/);assert.equal(p.diff.attrs.role,'status');
 for(const b of [p.save(),p.back()]){assert.equal(b.type,'button');assert.equal(b.attrs['aria-describedby'],p.diff.id);}
 assert.ok(p.back().focused);const save=p.save().onclick;await Promise.all([save(),save()]);await save();
 assert.deepEqual(p.calls.slice(1),[['confirm',token]]);assert.match(p.e.pBrowseStatus.textContent,/Даты сохранены и проверены/);
 assert.equal(p.e.pSubject.value,'Черновик');
});
test('Отзыв и подмена сводки или формы не допускают запись',async()=>{
 async function leave(p,action){
  await action();const drop=local(p.e,'pDescriptionDrop');assert.ok(drop&&!drop.disabled);
  assert.deepEqual(p.calls.slice(1),[]);await drop.onclick();assert.ok(p.box.hidden);
 }
 for(const revoke of [p=>p.back().onclick(),p=>p.hide(),p=>p.block(),p=>p.first.oninput(),p=>leave(p,()=>p.e.pCandidate.onchange()),
  p=>{p.diff.hidden=true;},p=>{p.diff.textContent+='!';},p=>p.diff.remove(),p=>p.first.remove(),p=>{p.last.value=before.start;},
  p=>p.save().removeAttribute('aria-describedby'),p=>{p.diff.style={display:'none'};},p=>{p.e.pDaysFirst={};},
  p=>{p.e.owner.value='b';},p=>{p.e.personalForm={};},p=>{p.e.pCandidate.value='two';},p=>leave(p,()=>p.e.pOpen.onclick())]){
  const p=await page();await p.stage.onclick();const save=p.save().onclick;await revoke(p);
  await save();await save();
  assert.deepEqual(p.calls.slice(1),[['discard',token]]);
 }
});
test('Тема, место и очистка места блокируют подготовку и отзывают обзор',async()=>{
 for(const [id,key,event] of [['pNewSubject','value','oninput'],['pNewLocation','value','oninput'],['pClearLocation','checked','onchange']]){
  const p=await page(),field=p.e[id],original=field[key],stage=p.stage.onclick;
  field[key]=key==='checked'?true:'Правка';field[event]();await stage();assert.deepEqual(p.calls,[]);
  field[key]=original;field[event]();await p.stage.onclick();const save=p.save().onclick;
  field[key]=key==='checked'?true:'Правка';field[event]();assert.deepEqual(p.calls.slice(1),[['discard',token]]);
  await save();assert.deepEqual(p.calls.slice(1),[['discard',token]]);assert.notEqual(field[key],original);
 }
});
test('Поздний токен отзывается, начатая запись — нет',async()=>{
 let finish;const wait=()=>new Promise(resolve=>{finish=resolve;});
 const p=await page({stage:wait}),stage=p.stage.onclick,request=stage();await stage();p.first.oninput();finish(staged);await request;
 assert.deepEqual(p.calls.slice(1),[['discard',token]]);assert.equal(p.save(),undefined);
 const q=await page({confirm:wait});await q.stage.onclick();const save=q.save().onclick,back=q.back().onclick,pending=save();
 back();await q.e.pOpen.onclick();const text=q.e.pBrowseStatus.textContent;finish(verified);await pending;
 assert.equal(q.e.pBrowseStatus.textContent,text);assert.deepEqual(q.calls.slice(1),[['confirm',token]]);
});
test('Строгая схема обоих ответов, ошибки и неопределённость без повтора',async()=>{
 for(const bad of [null,'',' bad','x\ny',42]){
  const p=await page({stage:()=>({...staged,token:bad})});await p.stage.onclick();assert.equal(p.save(),undefined);
  assert.deepEqual(p.calls.slice(1),[]);assert.match(p.diff.textContent,/Не удалось/);
 }
 for(const change of [{owner:'b'},{zoneId:'UTC'},{before:{...before,x:1}},{after:{...after,end:'2032-03-15'}},{extra:1}]){
  const p=await page({stage:()=>({...staged,...change})});await p.stage.onclick();assert.equal(p.save(),undefined);
  assert.deepEqual(p.calls.slice(1),[['discard',token]]);
 }
 for(const confirm of [()=>{throw Error('private');},()=>({...verified,verified:1}),()=>({...verified,token}),()=>({...verified,after:before})]){
  const p=await page({confirm});await p.stage.onclick();const save=p.save().onclick;await save();await save();
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);assert.doesNotMatch(p.e.pBrowseStatus.textContent,/private|opaque/);
  assert.deepEqual(p.calls.slice(1),[['confirm',token]]);
 }
});
