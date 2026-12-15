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
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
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
 p.warning('Запрет');await p.open();await readOnly(p);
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
 const {api,open,stage,click,buttons,e,discarded,confirmed}=await page();
 for(const patch of [{owner:'b'},{before:''},{after:''},{token:' '},{token:1},{extra:true}]){
  api.personalSubjectStage=()=>({...staged,...patch});await stage();assert.ok(!buttons().some(b=>b.textContent==='Сохранить'));
  assert.doesNotMatch(e.pSubjectDiff.textContent,/секрет/);
 }
 assert.deepEqual(discarded,Array.from({length:4},()=>[staged.token]));
 api.personalSubjectStage=()=>staged;
 for(const patch of [null,{verified:1},{verified:false},{owner:'b'},{before:''},{after:''},{extra:true}]){
  await open();let n=0;api.personalSubjectConfirm=()=>{n++;if(!patch)throw Error('секрет');return {...verified,...patch};};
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
  if(change==='выбор'){p.select('two');p.select('one');await p.open();}
  if(change==='ящик'){await p.owner('b');await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();}
  d.resolve(staged);await late;assert.equal(p.e.pSubjectDiff.textContent,'');
  await p.stage();const save=p.click('Сохранить');p.input('Иная');p.input();await save();assert.deepEqual(p.calls,[]);
  assert.deepEqual(p.discarded,[[staged.token],[staged.token]],change);assert.deepEqual(p.confirmed,[]);
 }
});
test('Обработчики прежней карточки не действуют после возврата в тот же ящик',async()=>{
 const p=await page(),oldInput=p.e.pNewSubject.oninput,oldCancel=p.click('Отмена'),oldStage=p.click('Подготовить сохранение');
 await oldStage();const save=p.click('Сохранить'),back=p.click('Назад');
 await p.owner('b');await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();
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
 p.input();await p.stage();p.select('two');await p.open();await p.stage();
 await p.e.pList.onclick();p.select('one');await p.open();await p.stage();
 p.e.pSearch.value='Кэш';p.e.pSearch.oninput();p.select('two');await p.open();await p.stage();
 await p.owner('b');await p.owner('a');await p.e.pList.onclick();p.select('one');await p.open();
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
