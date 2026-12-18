'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
const revision='a'.repeat(64),view={owner:'a@example.invalid',before:'Старая',after:'<Новая>'};
const staged={...view,token:'personal-edit:секрет'},verified={...view,verified:true};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(overrides={},inject=true,discard=()=>{}){
 function element(tag){return {tag,value:'',hidden:false,disabled:false,dataset:{},textContent:'',children:[],
  append(...nodes){this.children.push(...nodes);for(const n of nodes)n.remove=()=>{this.children=this.children.filter(x=>x!==n);};},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},
  attrs:{},setAttribute(k,v){this.attrs[k]=String(v);},getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},
  addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id]??descendants(e.pBrowse).find(n=>n.id===id),createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],api={inspect:async()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:async key=>({key,rows:['one','two'].map(id=>({...times,id,title:'Кэш'}))}),
  personalInspect:async()=>({...times,owner:view.owner,subject:view.before,revision}),
  personalSubjectStage:async(...args)=>{calls.push(args);return staged;},
  personalSubjectConfirm:async(...args)=>{calls.push(args);return verified;},...overrides};
 const ui={bind(){},clearResults(){},reset(){}};
 const discarded=[],confirmed=[];
 const editor={get stage(){return api.personalSubjectStage;},
  get confirm(){return api.personalSubjectConfirm&&((...args)=>{confirmed.push(args);return api.personalSubjectConfirm(...args);});},
  discard:discard&&((...args)=>{discarded.push(args);return discard(...args);})};
 const init='const personalBrowser=bindPersonalBrowser();';
 assert.equal(js.split(init).length,2);
 const source=inject?js.replace(init,'const personalBrowser=bindPersonalBrowser(editor);'):js;
 const context={document,location:{hash:''},browser:{ewsReader:api},editor,PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(source,context);
 const warning=writeWarning=>context.applyWriteMode({writeWarning});
 const owner=key=>{e.owner.value=key;return e.owner.onchange();};
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};
 const input=(value=' '+view.after+' ')=>{e.pNewSubject.value=value;e.pNewSubject.oninput();};
 const open=async()=>{await e.pOpen.onclick();input();};
 const buttons=()=>e.pSubjectActions.children;
 function click(label){const b=buttons().find(x=>x.textContent===label);assert.ok(b,label);assert.equal(b.type,'button');assert.ok(!b.id);return b.onclick;}
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('one');await open();
 return {e,api,calls,discarded,confirmed,owner,select,input,open,buttons,click,warning,stage:()=>click('Подготовить сохранение')()};
}
function descendants(root,live=false){
 if(live&&(root.hidden||root.inert||root.getAttribute('aria-hidden')==='true'))return [];
 return [root,...root.children.flatMap(n=>descendants(n,live))];
}
function partial(e,expected=true){
 const nodes=descendants(e.pBrowse,true).filter(n=>/^pPartial(Warning|Stay|Save)$/.test(n.id));
 assert.equal(nodes.length,expected?3:0,'Вопрос о потере места внутри pBrowse');
 if(!expected)return;
 const warning=nodes.find(n=>n.id==='pPartialWarning');
 assert.equal(warning.getAttribute('role'),'alert');
 assert.equal(warning.textContent,'Несохранённые изменения места будут потеряны. Сохранить только тему?');
 function action(id,label){
  const b=nodes.find(n=>n.id===id);assert.ok(b&&!b.disabled,id);
  assert.equal(b.tag,'button');assert.equal(b.type,'button');assert.equal(b.textContent,label);
  assert.equal(b.getAttribute('aria-describedby'),warning.id);assert.equal(typeof b.onclick,'function');return b.onclick;
 }
 return {stay:action('pPartialStay','Остаться'),accept:action('pPartialSave','Сохранить только тему')};
}
function question(e,external=false){
 const nodes=e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children);
 const find=id=>nodes.find(n=>n.id===id);
 const stay=external?e.switchStay:find('pDescriptionStay'),drop=external?e.switchConfirm:find('pDescriptionDrop');
 if(external)assert.equal(e.switchNotice.hidden,false);
 assert.ok(stay&&drop&&!stay.hidden&&!drop.hidden&&!stay.disabled&&!drop.disabled,'Нет выбора при уходе из карточки');
 assert.match((external?e.switchText:find('pDescriptionWarning')).textContent,/\S/);
 assert.equal(e.owner.value,'a');assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);
 return {stay,drop};
}
async function changeOwner(p){
 await p.owner('b');await question(p.e,true).drop.onclick();
 assert.equal(p.e.owner.value,'b');assert.ok(p.e.pDetail.hidden);
}
async function changeSelection(p){
 p.select('two');const {drop}=question(p.e);assert.equal(p.e.pCandidate.value,'one');await drop.onclick();
 assert.equal(p.e.pCandidate.value,'two');assert.ok(p.e.pDetail.hidden);
}
async function reopen(p){
 await p.e.pOpen.onclick();await question(p.e).drop.onclick();
 assert.equal(p.e.pNewSubject.value,view.before);assert.equal(p.e.pDetail.hidden,false);p.input();
}
async function subjectOnly(){
 const zone={id:'UTC',timeZone:'UTC'};
 const p=await page({personalTimePreview(){},personalLocationPreview(){},
  personalInspect:()=>({...times,startZone:zone,endZone:zone,owner:view.owner,subject:view.before,location:'Зал',revision})});
 p.input(view.after);assert.equal(p.e.pNewLocation.value,'Зал');
 assert.equal(p.e.pNewStart.value,'2030-03-04T10:00');assert.equal(p.e.pNewEnd.value,'2030-03-04T11:00');
 return p;
}
const subjectStage=['a','one',view.before,view.after,revision];
async function partialSubject(clear=false){
 const p=await subjectOnly(),{e}=p;
 assert.ok(!e.pLocationDraft.hidden&&!e.pLocationDraft.disabled);
 if(clear){e.pClearLocation.checked=true;e.pClearLocation.onchange();}
 else {e.pNewLocation.value='Кабинет';e.pNewLocation.oninput();}
 await p.stage();partial(e,false);
 const review=e.pSubjectDiff.textContent,save=p.click('Сохранить');assert.match(review,/После: <Новая>/);
 await save();const q=partial(e);
 function intact(){
  assert.deepEqual(p.calls,[subjectStage]);assert.deepEqual(p.discarded,[]);assert.deepEqual(p.confirmed,[]);
  assert.ok(!e.pDetail.hidden&&!e.pSubjectDraft.hidden);assert.equal(e.pSubjectDiff.textContent,review);
  assert.equal(e.pNewSubject.value,view.after);assert.equal(e.pNewLocation.value,clear?'Зал':'Кабинет');
  assert.equal(e.pClearLocation.checked,clear);
 }
 intact();return {p,e,save,q,intact};
}
for(const clear of [false,true])test(`Тема: ${clear?'очистка':'правка'} места требует нового согласия`,async()=>{
 const {p,e,save,q,intact}=await partialSubject(clear);
 await save();intact();assert.equal(partial(e).accept,q.accept);
 await q.stay();partial(e,false);await q.accept();intact();
 assert.ok(p.buttons().some(b=>b.textContent==='Сохранить'&&!b.disabled&&!b.hidden));
 await p.click('Сохранить')();const fresh=partial(e);intact();
 await q.accept();intact();assert.equal(partial(e).accept,fresh.accept);
 const pending=fresh.accept();await fresh.accept();await pending;await save();partial(e,false);
 assert.deepEqual(p.confirmed,[[staged.token]]);assert.deepEqual(p.discarded,[]);
 assert.deepEqual(p.calls,[subjectStage,[staged.token]]);
});
for(const clear of [false,true])test(`Тема: подмена ${clear?'галки очистки':'места'} без события отменяет согласие`,async()=>{
 const {p,e,q}=await partialSubject(clear);
 if(clear)e.pClearLocation.checked=false;else e.pNewLocation.value='Другой зал';
 await q.accept();assert.deepEqual(p.confirmed,[]);assert.deepEqual(p.calls,[subjectStage]);
});
for(const back of [true,false])test(`Тема: ${back?'Назад':'смена карточки'} отзывает обзор и согласие`,async()=>{
 const {p,e,q,save}=await partialSubject();
 if(back){await p.click('Назад')();p.click('Подготовить сохранение');}
 else {await changeSelection(p);await p.open();}
 partial(e,false);await p.stage();await q.accept();await save();
 assert.deepEqual(p.discarded,[[staged.token]]);assert.deepEqual(p.confirmed,[]);
 assert.deepEqual(p.calls,[subjectStage,['a',back?'one':'two',view.before,view.after,revision]]);
});
test('Тема без правки места сохраняется без вопроса',async()=>{
 const p=await subjectOnly();await p.stage();partial(p.e,false);
 await p.click('Сохранить')();partial(p.e,false);assert.deepEqual(p.confirmed,[[staged.token]]);
});
for(const route of ['выбор','ящик','вкладка'])for(const stay of [true,false]){
 test(`Только тема, ${route}: ${stay?'остаться и сохранить':'отбросить'}`,async()=>{
  const p=await subjectOnly(),{e}=p;await p.stage();const save=p.click('Сохранить');
  assert.deepEqual(p.calls,[['a','one',view.before,view.after,revision]]);
  if(route==='выбор')p.select('two');else if(route==='ящик')await p.owner('b');else await e.tabNew.onclick();
  const q=question(e,route!=='выбор');await save();
  assert.deepEqual(p.confirmed,[]);assert.deepEqual(p.discarded,[]);
  assert.equal(e.pCandidate.value,'one');assert.equal(e.pNewSubject.value,view.after);
  await (stay?q.stay:q.drop).onclick();assert.deepEqual(p.confirmed,[]);
  if(stay){
   assert.equal(e.owner.value,'a');assert.equal(e.personalForm.hidden,false);assert.equal(e.pDetail.hidden,false);
   assert.equal(e.pCandidate.value,'one');assert.equal(p.click('Сохранить'),save);
  }else{
   assert.ok(e.pDetail.hidden);
   if(route==='выбор')assert.equal(e.pCandidate.value,'two');
   if(route==='ящик')assert.equal(e.owner.value,'b');
   if(route==='вкладка')assert.ok(e.personalForm.hidden&&!e.newForm.hidden);
   assert.deepEqual(p.discarded,[[staged.token]]);
  }
  await save();await save();assert.deepEqual(p.confirmed,stay?[[staged.token]]:[]);
  assert.deepEqual(p.discarded,stay?[]:[[staged.token]]);
 });
}
test('Только тема: после «Остаться» поздний токен отзывается, новый обзор сохраняется',async()=>{
 const p=await subjectOnly(),d=deferred();let count=0;
 p.api.personalSubjectStage=()=>++count===1?d.promise:staged;
 const late=p.stage();assert.equal(count,1);p.select('two');await question(p.e).stay.onclick();assert.equal(p.e.pCandidate.value,'one');
 d.resolve({...staged,token:'late'});await late;assert.deepEqual(p.discarded,[['late']]);assert.deepEqual(p.confirmed,[]);
 await p.stage();assert.equal(count,2);await p.click('Сохранить')();
 assert.deepEqual(p.confirmed,[[staged.token]]);assert.deepEqual(p.discarded,[['late']]);
});
async function standard(overrides={}){
 const log=[];
 const p=await page({
  personalSubjectStage(...args){log.push(['stage',this===p.api,...args]);return staged;},
  personalSubjectDiscard(...args){log.push(['discard',this===p.api,...args]);},
  personalSubjectConfirm(...args){log.push(['confirm',this===p.api,...args]);return verified;},
  personalSubjectPreview:()=>view,...overrides
 },false);
 return {...p,log};
}
async function readOnly(p){
 assert.deepEqual(p.buttons().map(b=>b.textContent),['Сравнить','Отмена','Сверить с Exchange']);
 assert.match(p.e.pBrowseStatus.textContent,/Только просмотр/);
 p.click('Сравнить')();assert.match(p.e.pSubjectDiff.textContent,/После: <Новая>/);
 await p.click('Сверить с Exchange')();assert.match(p.e.pSubjectDiff.textContent,/Сверено с Exchange/);
}
test('Штатная карточка вызывает три метода API с исходным this',async()=>{
 const p=await standard(),args=['stage',true,'a','one',view.before,view.after,revision];
 await p.stage();p.click('Назад')();await p.stage();await p.click('Сохранить')();
 assert.deepEqual(p.log,[args,['discard',true,staged.token],args,['confirm',true,staged.token]]);
 assert.match(p.e.pBrowseStatus.textContent,/сохранена.*проверена/i);
});
test('Без любого из трёх методов штатная карточка только читает',async()=>{
 for(const name of ['personalSubjectStage','personalSubjectConfirm','personalSubjectDiscard']){
  const p=await standard({[name]:undefined});await readOnly(p);assert.deepEqual(p.log,[]);
 }
});
test('Запрет до обзора отключает даже сохранённый обработчик подготовки',async()=>{
 const p=await standard(),prepare=p.click('Подготовить сохранение');
 p.warning('Запрет');await prepare();await readOnly(p);p.warning('');await prepare();assert.deepEqual(p.log,[]);
 p.warning('Запрет');await reopen(p);await readOnly(p);
});
test('Запрет после обзора отзывает токен и не возвращает старой кнопке право записи',async()=>{
 const p=await standard();await p.stage();const save=p.click('Сохранить');
 p.warning('Запрет');await save();await readOnly(p);p.warning('');await p.stage();await save();
 assert.deepEqual(p.log.map(x=>x[0]),['stage','discard','stage']);assert.deepEqual(p.log[1],['discard',true,staged.token]);
 await p.click('Сохранить')();assert.deepEqual(p.log[3],['confirm',true,staged.token]);
});
test('Даже краткий запрет во время подготовки отзывает поздний токен',async()=>{
 const d=deferred(),p=await standard({personalSubjectStage:()=>d.promise});
 const late=p.stage();p.warning('Запрет');await readOnly(p);p.warning('');d.resolve(staged);await late;
 assert.deepEqual(p.log,[['discard',true,staged.token]]);p.click('Подготовить сохранение');
});
test('Запрет не отменяет начатое подтверждение',async()=>{
 const d=deferred(),p=await standard({personalSubjectConfirm:()=>d.promise});
 await p.stage();const saving=p.click('Сохранить')();p.warning('Запрет');d.resolve(verified);await saving;
 assert.deepEqual(p.log.map(x=>x[0]),['stage']);assert.match(p.e.pBrowseStatus.textContent,/сохранена.*проверена/i);
});
test('Штатный запуск без отзыва не включает редактор',async()=>{
 const p=await page({},false);
 assert.deepEqual(p.buttons().map(b=>b.textContent),['Сравнить','Отмена','Сверить с Exchange']);
 assert.match(p.e.pBrowseStatus.textContent,/Только просмотр/);
 assert.deepEqual(p.calls,[]);
});
test('Без полного адаптера или ревизии нет подготовки',async()=>{
 const incomplete=await page({},true,null);
 assert.deepEqual(incomplete.buttons().map(b=>b.textContent),['Сравнить','Отмена','Сверить с Exchange']);
 for(const name of ['personalSubjectStage','personalSubjectConfirm']){
  const p=await page({[name]:null});assert.deepEqual(p.buttons().map(b=>b.textContent),['Сравнить','Отмена','Сверить с Exchange']);
 }
 const p=await page({personalInspect:()=>({...times,owner:view.owner,subject:view.before})});assert.equal(p.buttons().length,2);
});
test('Обзор, возврат и однократное сохранение не меняют черновик создания',async()=>{
 const {e,calls,click,stage,input}=await page();e.pSubject.value='Черновик';
 input('a\nb');await stage();assert.deepEqual(calls,[]);input();await stage();
 assert.deepEqual(calls,[['a','one',view.before,view.after,revision]]);
 const text=e.pSubjectDiff.textContent;
 for(const re of [/Ящик: a@example.invalid/,/До: Старая/,/После: <Новая>/,/без приглашений/i,/не сохранен/i])assert.match(text,re);
 assert.doesNotMatch(text,/секрет/);assert.equal(e.pSubjectDiff.innerHTML,undefined);
 const stale=click('Сохранить'),back=click('Назад');back();const prepare=click('Подготовить сохранение');await prepare();back();await stale();assert.equal(calls.length,2);
 const save=click('Сохранить');await save();await save();await prepare();
 assert.deepEqual(calls.slice(2),[[staged.token]]);assert.match(e.pBrowseStatus.textContent,/сохранена.*проверена/i);
 assert.ok(e.pSubjectDraft.hidden&&e.pDetail.hidden&&e.review.hidden);assert.equal(e.pSubject.value,'Черновик');
});
test('Строгие ответы и неопределённый исход без повтора',async()=>{
 const p=await page(),{api,open,stage,click,buttons,e,discarded,confirmed}=p;
 for(const patch of [{owner:'b'},{before:''},{after:''},{token:' '},{token:1},{extra:true}]){
  api.personalSubjectStage=()=>({...staged,...patch});await stage();assert.ok(!buttons().some(b=>b.textContent==='Сохранить'));
  assert.doesNotMatch(e.pSubjectDiff.textContent,/секрет/);
 }
 assert.deepEqual(discarded,Array.from({length:4},()=>[staged.token]));
 api.personalSubjectStage=()=>staged;
 for(const patch of [null,{verified:1},{verified:false},{owner:'b'},{before:''},{after:''},{extra:true}]){
  if(patch===null)await reopen(p);else await open();
  let n=0;api.personalSubjectConfirm=()=>{n++;if(!patch)throw Error('секрет');return {...verified,...patch};};
  const prepare=click('Подготовить сохранение');await prepare();const save=click('Сохранить');await save();await save();await prepare();
  assert.equal(n,1);assert.ok(e.pSubjectDraft.hidden);assert.match(e.pBrowseStatus.textContent,/неизвест|неопредел/i);
  assert.doesNotMatch(e.pBrowseStatus.textContent,/секрет|сохранен[аоы]/i);
 }
 assert.deepEqual(discarded,Array.from({length:4},()=>[staged.token]));
 assert.deepEqual(confirmed,Array.from({length:7},()=>[staged.token]));
});
test('Ввод, отмена, выбор и ящик сбрасывают обзор и позднюю подготовку',async()=>{
 for(const change of ['ввод','отмена','выбор','ящик']){
  const d=deferred(),p=await page();let n=0;p.api.personalSubjectStage=()=>++n===1?d.promise:staged;
  const prepare=p.click('Подготовить сохранение'),late=prepare();prepare();assert.equal(n,1);
  if(change==='ввод'){p.input('Иная');p.input();}
  if(change==='отмена'){p.click('Отмена')();await p.open();}
  if(change==='выбор'){await changeSelection(p);p.select('one');await p.open();}
  if(change==='ящик'){await changeOwner(p);await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();}
  d.resolve(staged);await late;assert.equal(p.e.pSubjectDiff.textContent,'');
  await p.stage();const save=p.click('Сохранить');p.input('Иная');p.input();await save();assert.deepEqual(p.calls,[]);
  assert.deepEqual(p.discarded,[[staged.token],[staged.token]],change);assert.deepEqual(p.confirmed,[]);
 }
});
test('Обработчики прежней карточки не действуют после возврата в тот же ящик',async()=>{
 const p=await page(),oldInput=p.e.pNewSubject.oninput,oldCancel=p.click('Отмена'),oldStage=p.click('Подготовить сохранение');
 await oldStage();const save=p.click('Сохранить'),back=p.click('Назад');
 await changeOwner(p);await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();
 await p.stage();const review=p.e.pSubjectDiff.textContent;
 oldInput();oldCancel();await oldStage();back();await save();
 assert.equal(p.calls.length,2);assert.equal(p.e.pSubjectDiff.textContent,review);
 await p.click('Сохранить')();assert.deepEqual(p.calls.slice(2),[[staged.token]]);
});
test('Поздние сверка и подтверждение не перезаписывают новый экран',async()=>{
 const check=deferred(),confirm=deferred();let n=0;
 const p=await page({personalSubjectPreview:()=>check.promise,personalSubjectConfirm:()=>{n++;return confirm.promise;}});
 const pending=p.click('Сверить с Exchange')();await p.stage();const review=p.e.pSubjectDiff.textContent;
 check.resolve(view);await pending;assert.equal(p.e.pSubjectDiff.textContent,review);
 const save=p.click('Сохранить'),late=save();save();assert.equal(n,1);
 p.select('two');await p.open();p.click('Сравнить')();const status=p.e.pBrowseStatus.textContent,text=p.e.pSubjectDiff.textContent;
 confirm.resolve(verified);await late;await save();assert.equal(n,1);assert.equal(p.e.pBrowseStatus.textContent,status);assert.equal(p.e.pSubjectDiff.textContent,text);
 assert.deepEqual(p.discarded,[]);assert.deepEqual(p.confirmed,[[staged.token]]);
});
test('Сброс отзывает только текущий обзор, старые кнопки не трогают следующий',async()=>{
 let n=0;
 const p=await page({personalSubjectStage:()=>({...view,token:`t${++n}`})});
 await p.stage();const back=p.click('Назад'),save=p.click('Сохранить');back();
 await p.stage();back();await save();assert.deepEqual(p.discarded,[['t1']]);
 p.input();await p.stage();await changeSelection(p);await p.open();await p.stage();
 await p.e.pList.onclick();await question(p.e).drop.onclick();assert.ok(p.e.pDetail.hidden);assert.equal(p.e.pCandidate.value,'');
 assert.ok(p.e.pCandidate.children.some(n=>n.value==='one'));p.select('one');await p.open();await p.stage();
 p.e.pSearch.value='Кэш';p.e.pSearch.oninput();await question(p.e).drop.onclick();
 assert.equal(p.e.pSearch.value,'Кэш');assert.ok(p.e.pDetail.hidden);p.select('two');await p.open();await p.stage();
 await changeOwner(p);await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();
 await p.stage();await p.click('Сохранить')();
 assert.deepEqual(p.discarded,[['t1'],['t2'],['t3'],['t4'],['t5'],['t6']]);
 assert.deepEqual(p.confirmed,[['t7']]);
});
test('Поздний непригодный ответ после отмены не забирает новый обзор',async()=>{
 const d=deferred(),p=await page({personalSubjectStage:()=>d.promise});
 const late=p.stage();p.click('Отмена')();await p.open();
 p.api.personalSubjectStage=()=>staged;await p.stage();
 d.resolve({token:'старый'});await late;
 assert.deepEqual(p.discarded,[['старый']]);await p.click('Сохранить')();
 assert.deepEqual(p.confirmed,[[staged.token]]);assert.deepEqual(p.discarded,[['старый']]);
});
test('Отзыв не ждёт ответа, не раскрывает ошибки и не берёт чужие токены',async()=>{
 const p=await page({},true,token=>{
  if(token==='первый')throw Error('секрет');
  if(token==='второй')return Promise.reject(Error('секрет'));
  return deferred().promise;
 });
 for(const result of [Object.create(staged),{token:'a b'},{token:'первый'},{token:'второй'},{token:'третий'}]){
  p.api.personalSubjectStage=()=>result;await p.stage();
  assert.doesNotMatch(p.e.pSubjectDiff.textContent+p.e.pBrowseStatus.textContent,/секрет/);
 }
 assert.deepEqual(p.discarded,[['первый'],['второй'],['третий']]);assert.deepEqual(p.confirmed,[]);
});
