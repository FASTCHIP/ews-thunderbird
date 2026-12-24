'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
const rows=[{id:'one',title:'<b>Кэш</b>',start,end},{id:'two',title:'Вторая',start,end}];
const info={owner:'A@example.invalid',subject:'<i>Сервер</i>',start,end,location:'Зал',busy:'Free',sensitivity:'Private'};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function page(t,writeWarning='',intl=Intl){
 function element(tag){return {tag,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;this.value='';},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 if(e.pSearch)e.pSearch.addEventListener=(type,listener)=>{if(type==='compositionend')e.pSearch.finishComposition=listener;};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],unexpected=[];
 const api={inspect:async()=>({writeWarning,calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),list:()=>rows,detail:()=>info,
  copy:{from:Date.parse(start),to:Date.parse(end),last:Date.now()-60000,state:'complete',stale:false},
  personalList:async(...args)=>{
   calls.push(args);const [key,extended]=args,copy=api.copy;
   return extended===true?{key:api.replyKey??key,copy,rows:await api.list()}:api.list();
  },personalInspect:async(...args)=>{calls.push(args);return api.detail();}};
 const reader=new Proxy(api,{get(obj,key){return obj[key]??(()=>{unexpected.push(key);throw Error(key);});}});
 t.after(()=>assert.deepEqual(unexpected,[]));
 class FileReader{readAsDataURL(){this.result='data:text/plain;base64,YQ==';this.onload();}}
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,FileReader,Intl:intl,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 const change=(field,value)=>{field.value=value;return field.onchange();};
 const owner=value=>change(e.owner,value),select=value=>change(e.pCandidate,value);
 await owner('a');await e.tabPersonal.onclick();assert.deepEqual(calls,[]);assert.ok(e.pBrowse,'область просмотра');assert.equal(e.pBrowse.hidden,false);
 return {e,api,calls,owner,select,list:()=>e.pList.onclick(),open:()=>e.pOpen.onclick()};
}
function filter(e,value,isComposing=false){
 assert.ok(e.pSearch,'Поле поиска по теме');e.pSearch.value=value;
 e.pSearch.oninput({target:e.pSearch,isComposing});
}
function results(e,ids,total){
 assert.equal(e.pCount.textContent,`Найдено: ${ids.length} из ${total}`);
 assert.equal(e.pSearch.disabled,!total);assert.equal(e.pCandidate.disabled,!ids.length);
 assert.deepEqual(e.pCandidate.children.map(x=>x.value),ids.length?['',...ids]:[]);
 assert.equal(e.pCandidate.value,'');assert.ok(e.pOpen.disabled&&e.pDetail.hidden);assert.equal(e.pDetail.textContent,'');
}
function cleared(e){
 assert.equal(e.pSearch.value,'');assert.ok(e.pSearch.disabled);assert.equal(e.pCount.textContent,'');
 assert.equal(e.pCandidate.children.length,0);assert.equal(e.pCandidate.value,'');
 assert.ok(e.pCandidate.disabled&&e.pOpen.disabled&&e.pDetail.hidden);assert.equal(e.pDetail.textContent,'');
 assert.ok(e.pCoverage,'pCoverage');assert.equal(e.pCoverage.textContent,'');
}
const complete='Период загружен полностью',partial='Копия неполная',unknown='Полнота неизвестна',stale='Копия устарела';
const noPeriod='Период копии неизвестен',noLast='Время публикации неизвестно';
const period=(a,b)=>`Период копии: с ${a} до ${b} (не включая)`;
function instant(ms){
 const d=new Date(ms),offset=-d.getTimezoneOffset(),hhmm=new Date(Math.abs(offset)*60000).toISOString().slice(11,16);
 return `${d.toLocaleString()} UTC${offset<0?'-':'+'}${hhmm}`;
}
function boundary(ms){
 const d=new Date(ms),fraction=d.getMilliseconds()?d.toISOString().slice(19,23):'';
 return `${d.toLocaleDateString('ru-RU')} ${d.toLocaleTimeString('en-GB')}${fraction} ${instant(ms).slice(-9)}`;
}
function coverage(e,...parts){
 assert.ok(e.pCoverage,'pCoverage');assert.equal(e.pCoverage.hidden,false);
 assert.equal(e.pCoverage.textContent,parts.join(' · '));assert.equal(e.pCoverage.innerHTML,undefined);
}
function useZone(t,tz){
 const previous=process.env.TZ,originalZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 t.after(()=>{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(process.env.TZ,previous);
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,originalZone);
 });
 process.env.TZ=tz;
 assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,new Intl.DateTimeFormat('en',{timeZone:tz}).resolvedOptions().timeZone);
}
test('Период копии: в UTC различимы границы интервала в 1 мс',async t=>{
 useZone(t,'UTC');
 const {api,e,list}=await page(t),base=Date.parse('2024-06-01T18:09:07Z');
 for(const [delta,first,last] of [[0,'07','07.001'],[7,'07.007','07.008'],[999,'07.999','08']]){
  api.copy={...api.copy,from:base+delta,to:base+delta+1};await list();
  const match=e.pCoverage.textContent.match(/^Период копии: с (.*?) до (.*?) \(не включая\)/);
  assert.ok(match);assert.notEqual(match[1],match[2]);
  coverage(e,period(`01.06.2024 18:09:${first} UTC+00:00`,`01.06.2024 18:09:${last} UTC+00:00`),'Публикация: '+instant(api.copy.last),complete);
 }
});
test('Период копии: отдельный статус в области просмотра',async t=>{
 const {e}=await page(t),block=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 assert.match(block,/<[^>]*\bid="pCoverage"[^>]*>/);
 assert.match(block.match(/<[^>]*\bid="pCoverage"[^>]*>/)[0],/\brole="status"/);cleared(e);
});
test('Период копии: границы, публикация и полнота проверяются независимо',async t=>{
 const {api,e,list,calls}=await page(t),base=api.copy,{from,to,last}=base;
 const range=period(boundary(from),boundary(to)),published='Публикация: '+instant(last);
 async function check(copy,...expected){
  api.copy=copy;await list();assert.deepEqual(calls.splice(0),[['a',true]]);results(e,['one','two'],2);coverage(e,...expected);
 }
 await check(base,range,published,complete);
 await check({...base,from:-1000,to:0},period(boundary(-1000),boundary(0)),published,complete);
 for(const bounds of [{from:null,to:null},{from:null},{to:null},{from:to},{from:to,to:from},{from:String(from)},
  {to:String(to)},{from:from+0.5},{to:to+0.5},{from:-8640000000000001},{to:8640000000000001},{from:NaN},{to:Infinity}])
  await check({...base,...bounds},noPeriod,published,unknown);
 for(const bad of [null,undefined,0,-1,last+0.5,String(last),NaN,Infinity,Date.now()+86400000])
  await check({...base,last:bad},range,noLast,unknown);
 for(const bad of [{state:'unknown'},{state:'<b>complete</b>'},{stale:null},{stale:undefined},{stale:0},{stale:'false'}])
  await check({...base,...bad},range,published,unknown);
 await check({...base,stale:true},range,published,unknown,stale);
 await check({...base,state:'partial',stale:true},range,published,partial,stale);
 await check({from:null,to:null,last:null,state:'partial',stale:false},noPeriod,noLast,partial);
 for(const copy of [null,undefined,{}])await check(copy,noPeriod,noLast,unknown);
});
test('Период копии сохраняется при поиске и проверке, сбрасывается вместе со списком',async t=>{
 const {api,e,list,calls,select,open}=await page(t),{from,to,last}=api.copy;
 const range=period(boundary(from),boundary(to)),published='Публикация: '+instant(last);
 await list();coverage(e,range,published,complete);const text=e.pCoverage.textContent;
 const unchanged=()=>{assert.equal(e.pCoverage.textContent,text);assert.equal(e.pCoverage.hidden,false);};
 filter(e,'нет темы');results(e,[],2);unchanged();filter(e,'кэш');select('one');unchanged();
 const checking=open();unchanged();await checking;assert.equal(e.pDetail.hidden,false);unchanged();
 api.detail=()=>{throw Error('raw');};await open();assert.ok(e.pDetail.hidden);unchanged();
 api.detail=()=>({...info,end:'2030-03-04T12:00:00Z'});await open();checkChanged(e);cleared(e);
 assert.deepEqual(calls.splice(0),[['a',true],['a','one'],['a','one'],['a','one']]);
 api.list=()=>[];api.copy={...api.copy,state:'partial'};await list();results(e,[],0);coverage(e,range,published,partial);
 const wait=deferred();api.list=()=>wait.promise;const loading=list();cleared(e);
 wait.reject(Error('raw'));await loading;cleared(e);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 api.list=()=>rows;await list();coverage(e,range,published,partial);await e.tabNew.onclick();cleared(e);
 assert.deepEqual(calls,[['a',true],['a',true],['a',true]]);
});
test('Чужой ключ ответа: ни записей, ни периода копии, ни проверки',async t=>{
 const {api,e,list,calls,select,open}=await page(t);
 await list();results(e,['one','two'],2);api.replyKey='b';await list();
 assert.match(e.pBrowseStatus.textContent,/не удалось/i);cleared(e);
 filter(e,'кэш');select('one');await open();assert.ok(e.pOpen.disabled);assert.equal(e.pCoverage.textContent,'');
 assert.deepEqual(calls,[['a',true],['a',true]]);
});
for(const error of [false,true])test(`Период копии A→B→A: поздний ответ (${error?'ошибка':'успех'})`,async t=>{
 const {api,e,list,calls,owner}=await page(t),wait=deferred();
 api.list=()=>wait.promise;const late=list();await owner('b');cleared(e);
 api.list=()=>[rows[1]];api.copy={from:null,to:null,last:null,state:'unknown',stale:false};
 await list();coverage(e,noPeriod,noLast,unknown);await owner('a');cleared(e);
 api.copy={...api.copy,state:'partial'};await list();coverage(e,noPeriod,noLast,partial);
 const status=e.pBrowseStatus.textContent;
 if(error)wait.reject(Error('late'));else wait.resolve(rows);await late;
 results(e,['two'],1);coverage(e,noPeriod,noLast,partial);assert.equal(e.pBrowseStatus.textContent,status);
 assert.deepEqual(calls,[['a',true],['b',true],['a',true]]);
});
test('Поиск только по теме: буквальный текст, порядок, пустая тема, Escape и черновик',async t=>{
 const {e,api,calls,list,select,open}=await page(t,'Только чтение');
 const block=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 assert.ok(e.pSearch&&e.pCount);cleared(e);
 assert.match(block,/<input\b[^>]*\bid="pSearch"/);
 for(const id of ['pCount','pBrowseStatus'])assert.match(block.match(new RegExp(`<[^>]+id="${id}"[^>]*>`))[0],/role="status"/);
 e.pSubject.value='Черновик';e.pBody.value='Текст';e.pAttachPick.files=[{name:'мой.txt',size:1}];await e.pAttachPick.onchange();
 const attached=e.pAttachList.children[0],before=e.pStart.value;assert.ok(attached);
 api.list=()=>[rows[0],{...rows[1],location:'Кэш',description:'Скрыто'}, {id:'z',title:'Ещё кэш.*',start,end},{id:'a',title:'',start,end}];
 const all=['one','two','z','a'];await list();results(e,all,4);
 filter(e,'  кЭШ  ');results(e,['one','z'],4);
 const option=e.pCandidate.children[1];assert.ok(option.textContent.endsWith(rows[0].title));assert.equal(option.innerHTML,undefined);
 for(const [query,id] of [['.*','z'],['<B>к','one'],['ЕЗ ТЕМ','a']]){filter(e,query);results(e,[id],4);}
 assert.match(e.pCandidate.children[1].textContent,/Без темы/);
 for(const query of ['2030','UTC','two','Скрыто','К.ш']){
  filter(e,query);results(e,[],4);assert.match(e.pBrowseStatus.textContent,/Нет совпадений по теме/);
 }
 filter(e,'   ');results(e,all,4);assert.doesNotMatch(e.pBrowseStatus.textContent,/Нет совпадений/);
 filter(e,'втор');results(e,['two'],4);select('two');await open();assert.equal(e.pDetail.hidden,false);
 const status=e.pBrowseStatus.textContent,detail=e.pDetail.textContent;
 filter(e,'кэш',true);assert.equal(e.pCandidate.value,'two');assert.equal(e.pDetail.textContent,detail);
 filter(e,'торая');results(e,['two'],4);assert.notEqual(e.pBrowseStatus.textContent,status);
 select('two');const escape=isComposing=>e.pSearch.onkeydown({key:'Escape',isComposing,preventDefault(){}});
 escape(true);assert.equal(e.pSearch.value,'торая');assert.equal(e.pCandidate.value,'two');
 escape(false);assert.equal(e.pSearch.value,'');results(e,all,4);
 filter(e,'кэш',true);results(e,all,4);e.pSearch.finishComposition();results(e,['one','z'],4);
 e.pSearch.onkeydown({key:'Enter'});results(e,['one','z'],4);
 assert.deepEqual(calls,[['a',true],['a','two']]);assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pBody.value,'Текст');
 assert.equal(e.pStart.value,before);assert.deepEqual(e.pAttachList.children,[attached]);
});
test('Поиск по теме на весь день: дата не часть темы, при сдвиге сбрасывается и снимок',async t=>{
 const {e,api,list,select,open,calls}=await page(t);
 const day={id:'day',title:'План [1]',allDay:true,start:'2030-01-01',end:'2030-01-03'};
 api.list=()=>[day,rows[0]];await list();filter(e,'Весь день');results(e,[],2);
 filter(e,'план [1]');results(e,['day'],2);select('day');
 api.detail=()=>({...info,...day,end:'2030-01-04'});await open();checkChanged(e);cleared(e);
 assert.deepEqual(calls,[['a',true],['a','day']]);
});
test('Фильтр использует снимок списка и не открывает скрытый Id',async t=>{
 const {e,api,list,select,open,calls}=await page(t),source=rows.map(x=>({...x}));
 api.list=()=>source;await list();const label=e.pCandidate.children[1].textContent;
 Object.assign(source[0],{id:'new',title:'Другая',end:'2030-03-04T12:00:00Z'});source.pop();
 filter(e,'кэш');results(e,['one'],2);assert.equal(e.pCandidate.children[1].textContent,label);
 select('one');e.pCandidate.value='two';await open();assert.deepEqual(calls,[['a',true]]);
 select('two');assert.ok(e.pOpen.disabled);await open();assert.deepEqual(calls,[['a',true]]);
 select('one');await open();assert.equal(e.pDetail.hidden,false);assert.deepEqual(calls,[['a',true],['a','one']]);
 filter(e,'');results(e,['one','two'],2);
});
test('Повторная загрузка сбрасывает поиск; пустой кэш и ошибка не возвращают старые записи',async t=>{
 const {e,api,list,select,open,calls}=await page(t);
 await list();filter(e,'кэш');select('one');await open();
 api.list=()=>[rows[1]];await list();assert.equal(e.pSearch.value,'');results(e,['two'],1);
 filter(e,'втор');api.list=()=>[];await list();results(e,[],0);assert.equal(e.pSearch.value,'');
 assert.match(e.pBrowseStatus.textContent,/кэше нет/i);assert.doesNotMatch(e.pBrowseStatus.textContent,/Нет совпадений по теме/);
 api.list=()=>rows;await list();filter(e,'кэш');api.list=()=>[rows[0],{...rows[1],id:'one'}];await list();
 cleared(e);assert.match(e.pBrowseStatus.textContent,/не удалось/i);filter(e,'');select('one');await open();
 assert.ok(e.pOpen.disabled);assert.equal(e.pCandidate.children.length,0);
 assert.deepEqual(calls,[['a',true],['a','one'],['a',true],['a',true],['a',true],['a',true]]);
});
for(const error of [false,true])test(`Фильтр туда и обратно: поздний ответ (${error?'ошибка':'успех'}) для того же Id`,async t=>{
 const {e,api,list,select,open,calls}=await page(t),wait=deferred();
 await list();filter(e,'кэш');select('one');api.detail=()=>wait.promise;const late=open();
 assert.equal(e.pSearch.disabled,false);filter(e,'втор');results(e,['two'],2);assert.doesNotMatch(e.pBrowseStatus.textContent,/Проверяем/);
 filter(e,'кэш');results(e,['one'],2);select('one');assert.equal(e.pOpen.disabled,false);
 const status=e.pBrowseStatus.textContent;if(error)wait.reject(Error('late'));else wait.resolve(info);await late;
 assert.equal(e.pBrowseStatus.textContent,status);assert.equal(e.pDetail.textContent,'');assert.ok(e.pDetail.hidden);
 assert.equal(e.pCandidate.value,'one');assert.deepEqual(calls,[['a',true],['a','one']]);
});
test('Смена ящика A→B→A очищает поиск и отбрасывает запоздалую карточку',async t=>{
 const {e,api,list,owner,select,open,calls}=await page(t),wait=deferred();
 await list();filter(e,'кэш');select('one');api.detail=()=>wait.promise;const late=open();
 await owner('b');cleared(e);await list();filter(e,'втор');results(e,['two'],2);await owner('a');cleared(e);
 const status=e.pBrowseStatus.textContent;wait.resolve(info);await late;cleared(e);
 assert.equal(e.pBrowseStatus.textContent,status);assert.deepEqual(calls,[['a',true],['a','one'],['b',true]]);
});
test('Просмотр вне формы, явный выбор, только чтение, черновик и вложение не меняются',async t=>{
 const {e,calls,list,select,open}=await page(t,'Только чтение');
 const block=html.match(/<section id="pBrowse"[\s\S]*?<\/section>/)[0];
 assert.ok(html.replace(/<form\b[\s\S]*?<\/form>/g,'').includes(block));
 assert.deepEqual([...block.matchAll(/<button id="([^"]+)" type="button"/g)].map(m=>m[1]),['pList','pOpen','pCheckDelete','pReconcile','pCheckLocation','pCheckDetails','pCheckBusy','pCheckReminder','pCheckSensitivity','pCheckCategories','pCheckTime']);assert.equal(block.match(/<button\b/g).length,11);assert.match(block,/for="pCandidate"/);assert.match(block,/role="status"/);
 e.pSubject.value='Черновик';const before=e.pStart.value;
 e.pAttachPick.files=[{name:'a.txt',size:1}];await e.pAttachPick.onchange();
 await list();assert.equal(e.pOpen.disabled,true);assert.equal(e.pCandidate.value,'');
 const text=e.pCandidate.children.find(x=>x.value==='one').textContent;
 assert.match(text,/<b>Кэш<\/b>/);assert.ok(text.includes(new Date(start).toLocaleString()));
 select('one');assert.deepEqual(calls,[['a',true]]);await open();assert.deepEqual(calls,[['a',true],['a','one']]);
 for(const value of [info.owner,info.subject,info.location,'Свободно','Частный',new Date(end).toLocaleString(),Intl.DateTimeFormat().resolvedOptions().timeZone])assert.ok(e.pDetail.textContent.includes(value),value);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pStart.value,before);assert.equal(e.pAttachList.children.length,1);assert.ok(e.pPreview.disabled&&e.review.hidden);
 select('two');assert.equal(e.pDetail.textContent,'');await open();await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);assert.equal(e.pDetail.textContent,'');assert.equal(e.pCandidate.children.length,0);
});
test('Карточка: категории и напоминание только из текущей проверки, без изменений черновика',async t=>{
 const {api,e,list,select,open,owner}=await page(t);
 e.pCategories.value='Личное';e.pReminder.value='45';
 const names=['<b>Дом</b>','Работа','Планы'];
 for(const day of [{},{allDay:true,start:'2028-02-29',end:'2028-03-01'}]){
  api.list=()=>[{...rows[0],...day}];await list();select('one');
  for(const [fields,categories,reminder] of [
   [{categories:names,reminderSet:true,reminderMinutes:17},names.join(', '),'за 17 мин'],
   [{categories:[],reminderSet:false,reminderMinutes:17},'нет','выключено'],
   [{reminderMinutes:17},'нет данных','нет данных'],
   [{},'нет данных','нет данных'],
   [{reminderSet:true},'нет данных','включено (интервал неизвестен)'],
   [{categories:names,reminderSet:true,reminderMinutes:0},names.join(', '),'в момент начала']
  ]){
   api.detail=()=>({...info,...day,...fields});await open();assert.equal(e.pDetail.hidden,false);
   const parts=e.pDetail.textContent.split(' · ');
   assert.ok(parts.includes('Категории: '+categories),e.pDetail.textContent);
   assert.ok(parts.includes('Напоминание: '+reminder),e.pDetail.textContent);
   if(!fields.reminderSet)assert.doesNotMatch(e.pDetail.textContent,/17 мин/);
   assert.equal(e.pCategories.value,'Личное');assert.equal(e.pReminder.value,'45');
  }
 }
 await owner('b');assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);
});
test('Описание только из проверки: переносы, буквальный текст, пустое поле и очистка',async t=>{
 const {api,e,list,select,open,owner}=await page(t);
 const draft='Мой черновик',description='Первая строка\n\n  <b>Текст</b> & https://example.invalid/';
 e.pBody.value=draft;
 api.list=()=>[{...rows[0],description:'Из списка'}];await list();select('one');
 assert.doesNotMatch(e.pCandidate.children.at(-1).textContent,/Из списка/);
 await open();const base=e.pDetail.textContent;
 assert.doesNotMatch(base,/Описание:|Из списка|Мой черновик/);
 for(const [fields,suffix] of [[{description},'\nОписание: '+description],[{description:''},'\nОписание: нет'],[{},''],[{description:42},'']]){
  api.detail=()=>({...info,...fields});await open();
  assert.equal(e.pDetail.textContent,base+suffix);assert.equal(e.pDetail.hidden,false);
  assert.equal(e.pDetail.innerHTML,undefined);assert.equal(e.pDetail.children.length,0);
  assert.equal(e.pBody.value,draft);
 }
 const checked=()=>({...info,description});
 for(const reset of [()=>{api.detail=()=>{throw Error('raw');};return open();},()=>owner('b')]){
  api.detail=checked;await open();assert.ok(e.pDetail.textContent.endsWith(description));
  await reset();assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);assert.equal(e.pBody.value,draft);
 }
});
test('Вложения: буквальный текст перед описанием и очистка при повторной проверке',async t=>{
 const {api,e,list,select,open}=await page(t);
 const files=[{name:'<b>отчёт</b>.txt',size:42,id:'hidden-id'},{name:'два.txt',size:7}];
 const label='1. <b>отчёт</b>.txt (42 байт)\n2. два.txt (7 байт)';
 e.pBody.value='Черновик';e.pAttachPick.files=[{name:'мой.txt',size:1}];await e.pAttachPick.onchange();
 const attached=e.pAttachList.children[0];
 for(const day of [{},{allDay:true,start:'2028-02-29',end:'2028-03-01'}]){
  api.list=()=>[{...rows[0],...day}];await list();select('one');
  for(const [attachmentInfo,text] of [[{files,partial:false},'\n'+label],[undefined,' нет данных'],[{files,partial:true},'\n'+label+'\nсписок неполный'],[{files:[],partial:true},' список неполный'],[{files:[],partial:false},' нет']]){
   api.detail=()=>({...info,...day,attachmentInfo,description:'Текст'});
   const checking=open();assert.equal(e.pDetail.textContent,'');await checking;
   assert.ok(e.pDetail.textContent.endsWith(`Напоминание: нет данных · Вложения:${text}\nОписание: Текст`),e.pDetail.textContent);
   assert.doesNotMatch(e.pDetail.textContent,/hidden-id/);assert.equal(e.pDetail.hidden,false);
   assert.equal(e.pDetail.innerHTML,undefined);assert.equal(e.pDetail.children.length,0);
   assert.equal(e.pBody.value,'Черновик');assert.deepEqual(e.pAttachList.children,[attached]);
  }
 }
});
test('Успешная проверка с вложениями после смены ящика игнорируется',async t=>{
 const {api,e,list,select,open,owner}=await page(t),wait=deferred();
 await list();select('one');api.detail=()=>wait.promise;const late=open();
 await owner('b');await owner('a');await list();select('one');api.detail=()=>info;await open();
 const current=e.pDetail.textContent;assert.ok(current);
 wait.resolve({...info,subject:'Старая',attachmentInfo:{partial:false,files:[{name:'старое.txt',size:1}]}});
 await late;assert.equal(e.pDetail.textContent,current);assert.equal(e.pDetail.hidden,false);
});
test('Пустой список, ошибки чтения и чужой владелец',async t=>{
 const {api,e,list,select,open}=await page(t);const fail=()=>{throw Error('raw');};
 api.list=()=>[];await list();assert.match(e.pBrowseStatus.textContent,/нет|не найден/i);
 api.list=fail;await list();assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 api.list=()=>rows;await list();select('one');await open();
 for(const detail of [fail,()=>({...info,owner:'b@example.invalid'})]){api.detail=detail;await open();assert.equal(e.pDetail.textContent,'');assert.match(e.pBrowseStatus.textContent,/не удалось/i);}
});
test('Поздние ответы после смены ящика, вкладки и выбора A→B→A',async t=>{
 const {api,e,list,select,open,owner}=await page(t);
 for(const mode of ['owner','tab','selection'])for(const error of [false,true]){
  const wait=deferred();api.list=()=>rows;api.detail=()=>wait.promise;
  if(mode==='owner')api.list=()=>wait.promise;
  else{await list();select('one');}
  const late=mode==='owner'?list():open();
  if(mode==='owner'){await owner('b');await owner('a');}
  if(mode==='tab'){await e.tabNew.onclick();assert.ok(e.pBrowse.hidden);await e.tabPersonal.onclick();}
  if(mode==='selection'){select('two');select('one');}
  else assert.equal(e.pCandidate.children.length,0);
  const status=e.pBrowseStatus.textContent;
  if(error)wait.reject(Error('late'));else wait.resolve(mode==='owner'?rows:info);
  await late;assert.equal(e.pBrowseStatus.textContent,status);assert.equal(e.pDetail.textContent,'');
  if(mode==='owner')assert.equal(e.pCandidate.children.length,0);
 }
});
test('Ожидание решения по черновику и повторной проверки ящика',async t=>{
 const {api,e,list,select,open,owner,calls}=await page(t);e.pSubject.value='Текст';await list();select('one');await open();
 await owner('b');assert.equal(e.switchNotice.hidden,false);assert.equal(e.pCandidate.children.length,0);assert.equal(e.pDetail.textContent,'');await list();assert.equal(calls.length,2);
 e.switchStay.onclick();await list();select('two');await open();await owner('b');
 const wait=deferred(),inspect=api.inspect;api.inspect=()=>wait.promise;const switching=e.switchConfirm.onclick();
 assert.ok(e.pList.disabled);assert.equal(e.pCandidate.children.length,0);await list();assert.equal(calls.length,4);
 wait.resolve(await inspect());await switching;assert.equal(e.owner.value,'b');await list();assert.deepEqual(calls.at(-1),['b',true]);
});
for(const [name,tz,start,end,from,to,first,last] of [
 ['Полночь','Asia/Kathmandu','2024-06-01T18:00:00Z','2024-06-01T18:30:00Z','+05:45','+05:45','01.06.2024 23:45:00','02.06.2024 00:15:00'],
 ['Повтор часа','America/New_York','2024-11-03T05:30:00Z','2024-11-03T06:30:00Z','-04:00','-05:00','03.11.2024 01:30:00','03.11.2024 01:30:00']
])test(name+': местный интервал в списке и карточке',async t=>{
 useZone(t,tz);
 const {api,e,list,select,open}=await page(t);
 api.copy={...api.copy,from:Date.parse(start),to:Date.parse(end)};
 api.list=()=>[{...rows[0],start,end}];api.detail=()=>({...info,start,end});
 await list();select('one');await open();
 const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 assert.equal(zone,new Intl.DateTimeFormat('en',{timeZone:tz}).resolvedOptions().timeZone);
 const label=`${new Date(start).toLocaleString()} UTC${from} — ${new Date(end).toLocaleString()} UTC${to} (${zone})`;
 assert.equal(e.pCandidate.children.find(x=>x.value==='one').textContent,`${label} — ${rows[0].title}`);
 assert.ok(e.pDetail.textContent.split(' · ').includes('Время: '+label),e.pDetail.textContent);
 coverage(e,period(`${first} UTC${from}`,`${last} UTC${to}`),'Публикация: '+instant(api.copy.last),complete);
});
test('Exchange: повтор часа, независимые зоны и очистка при повторном открытии',async t=>{
 const {api,e,list,select,open}=await page(t);
 const eastern={id:'Eastern Standard Time',timeZone:'America/New_York'},utc={id:'UTC',timeZone:'UTC'};
 const bounds={start:'2024-11-03T05:30:00Z',end:'2024-11-03T06:30:00Z'};
 api.list=()=>[{...rows[0],...bounds,startZone:eastern}];await list();select('one');
 assert.doesNotMatch(e.pCandidate.children.at(-1).textContent,/Exchange|Eastern Standard Time/);
 const first='03.11.2024 01:30:00 UTC-04:00 (Eastern Standard Time)',missing='зона не указана';
 for(const [startZone,endZone,a,b] of [
  [eastern,eastern,first,'03.11.2024 01:30:00 UTC-05:00 (Eastern Standard Time)'],
  [undefined,utc,missing,'03.11.2024 06:30:00 UTC+00:00 (UTC)'],
  [eastern,{id:'<b>UTC</b>'},first,'неизвестная зона (<b>UTC</b>)'],
  [{id:'UTC',timeZone:'Bad/Zone'},undefined,'неизвестная зона (UTC)',missing],
  [undefined,undefined,missing,missing]
 ]){
  api.detail=()=>({...info,...bounds,startZone,endZone});const pending=open();assert.equal(e.pDetail.textContent,'');await pending;
  const parts=e.pDetail.textContent.split(' · ');assert.match(parts[2],/^Время: /);
  assert.deepEqual(parts.slice(3,6),['Начало в Exchange: '+a,'Конец в Exchange: '+b,'Место: Зал']);
  assert.equal(e.pDetail.innerHTML,undefined);
 }
});
test('Exchange: полночь в разных поясах',async t=>{
 const {api,e,list,select,open}=await page(t);
 const bounds={start:'2024-06-01T04:00:00Z',end:'2024-06-01T18:15:00Z'};
 api.list=()=>[{...rows[0],...bounds}];await list();select('one');
 api.detail=()=>({...info,...bounds,startZone:{id:'Eastern Standard Time',timeZone:'America/New_York'},endZone:{id:'Asia/Kathmandu',timeZone:'Asia/Kathmandu'}});
 await open();assert.deepEqual(e.pDetail.textContent.split(' · ').slice(3,5),[
  'Начало в Exchange: 01.06.2024 00:00:00 UTC-04:00 (Eastern Standard Time)',
  'Конец в Exchange: 02.06.2024 00:00:00 UTC+05:45 (Asia/Kathmandu)']);
});
test('Событие со временем: отсутствующие и неверные границы не показываются',async t=>{
 const {api,e,list,select,open}=await page(t);
 for(const bad of [{end:undefined},{end:null},{end:'oops'},{end:'2030-03-05T11:00:00+14:01'},{start:'2030-03-03T10:00:00-15:00'},{end:'2030-04-31T12:00:00Z'},{end:'2030-03-05'},{end:start},{start:end},{start:null},{start:'oops'}]){
  api.list=()=>[{...rows[0],...bad}];await list();
  assert.equal(e.pCandidate.children.length,0);assert.ok(e.pCandidate.disabled&&e.pOpen.disabled);
  api.list=()=>rows;await list();select('one');api.detail=()=>info;await open();assert.equal(e.pDetail.hidden,false);
  api.detail=()=>({...info,...bad});await open();assert.equal(e.pDetail.textContent,'');assert.ok(e.pDetail.hidden);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 }
});
test('Весь день: календарные даты в списке и при открытии не зависят от пояса',async t=>{
 const intl={DateTimeFormat:function(locale,options){return new Intl.DateTimeFormat(locale,{timeZone:'Pacific/Honolulu',...options});}};
 const {api,e,list,select,open,calls}=await page(t,'Только чтение',intl);
 const draft=()=>[e.pSubject.value,e.pStart.value,e.pEnd.value,e.pAllDay.checked];
 e.pSubject.value='Черновик';const before=draft();
 const day={allDay:true,start:'2028-02-29',end:'2028-03-01'};
 for(const end of ['2028-03-01','2028-03-03']){
  api.list=()=>[{...rows[0],...day,end},rows[1]];api.detail=()=>({...info,...day,end});
  await list();const text=e.pCandidate.children.find(x=>x.value==='one').textContent;
  select('one');await open();assert.equal(e.pDetail.hidden,false);
  for(const s of [text,e.pDetail.textContent]){
   assert.match(s,/Весь день/);assert.doesNotMatch(s,/Honolulu|UTC|\d+:\d+|2028-0/);
   assert.deepEqual(s.match(/\d+ [а-я]+ 2028/g),end===day.end?['29 февраля 2028']:['29 февраля 2028','2 марта 2028']);
  }
  assert.deepEqual(draft(),before);
 }
 assert.deepEqual(calls,[['a',true],['a','one'],['a',true],['a','one']]);
});
test('Весь день: неверные границы не попадают в список и карточку',async t=>{
 const {api,e,list,select,open}=await page(t);
 const day={allDay:true,start:'2028-02-29',end:'2028-03-01'};
 for(const bad of [{start:'2027-02-29'},{end:'2028-02-30'},{start},{end:undefined},{end:day.start},{end:'2028-02-28'}]){
  api.list=()=>[{...rows[0],...day,...bad}];await list();assert.ok(e.pCandidate.disabled&&e.pOpen.disabled);
  api.list=()=>[{...rows[0],...day}];await list();select('one');assert.equal(e.pOpen.disabled,false);
  api.detail=()=>({...info,...day,...bad});await open();assert.ok(e.pDetail.hidden);assert.equal(e.pDetail.textContent,'');assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 }
});
function checkChanged(e){
 assert.equal(e.pDetail.hidden,true);assert.equal(e.pDetail.textContent,'');
 assert.equal(e.pCandidate.children.length,0);assert.equal(e.pCandidate.value,'');
 assert.ok(e.pCandidate.disabled&&e.pOpen.disabled);assert.equal(e.pList.disabled,false);
 assert.equal(e.pBrowseStatus.textContent,'Время события изменилось. Обновите список и выберите запись заново.');
}
test('Изменение объекта списка после выбора не меняет показанные границы',async t=>{
 const {api,e,list,select,open,calls}=await page(t),row={...rows[0]};
 api.list=()=>[row];await list();select(row.id);
 row.end='2030-03-04T11:00:00.001Z';api.detail=()=>({...info,end:row.end});
 await open();assert.deepEqual(calls,[['a',true],['a','one']]);checkChanged(e);
});
for(const id of ['one',''])test(`Список отклонён: ${id?'повторяющийся':'пустой'} Id`,async t=>{
 const {api,e,list,open,calls}=await page(t);
 api.list=()=>[rows[0],{...rows[1],id}];await list();
 assert.equal(e.pCandidate.children.length,0);assert.equal(e.pCandidate.value,'');
 assert.ok(e.pCandidate.disabled&&e.pOpen.disabled);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 await open();assert.deepEqual(calls,[['a',true]]);
});
for(const mode of ['ящика','выбора'])test(`Позднее расхождение времени после смены ${mode} не стирает новую карточку`,async t=>{
 const {api,e,list,select,open,owner}=await page(t),wait=deferred();
 await list();select('one');api.detail=()=>wait.promise;const late=open();
 if(mode==='ящика'){await owner('b');await owner('a');await list();}else select('two');
 select('one');api.detail=()=>({...info,subject:'Новая проверка'});await open();
 const state=()=>[e.pCandidate.value,e.pCandidate.children.map(x=>x.value),e.pCandidate.disabled,e.pOpen.disabled,e.pDetail.hidden,e.pDetail.textContent,e.pBrowseStatus.textContent];
 const before=state();assert.equal(e.pCandidate.value,'one');assert.equal(e.pDetail.hidden,false);assert.match(e.pDetail.textContent,/Новая проверка/);
 wait.resolve({...info,start:'2030-03-04T10:15:00Z'});await late;assert.deepEqual(state(),before);
});
test('Кнопка → Experiment → контроллер → SOAP: только свой календарь, ровно три чтения',async t=>{
 const {e,api,list,open,select}=await page(t,'Только чтение');
 const env=vm.createContext({URL,Intl,Services:{appinfo:{version:'163.0'},vc:{compare:()=>0}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
 const read=name=>fs.readFileSync(`xpi/${name}.js`,'utf8');
 const helpers=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller','roster-wire','organizer-wire','organizer-controller','occurrence-controller'];
 vm.runInContext(read('api').replace('/* @ews:static-helpers */',()=>helpers.map(read).join('\n;\n')),env);
 const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
 const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
 const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap),email='a@example.invalid';
 const b={key:'a',email,gen:1,ready:true,c:{getProperty:()=>false},rows:[{id:'one',ck:'v',a:start,b:end,itemType:'Single',title:'Копия',dateOnly:false,cancelled:false,guests:[],organizer:null}]};
 let meeting='false',allDay=false,zone='Eastern Standard Time',minutes='25',getItem;const trace=[];
 let bodyType,description,itemStart=start,itemEnd=end,attachments=[],timedZones=[];
 let dayStart='2024-03-10T05:00:00Z',dayEnd='2024-03-12T04:00:00+00:00';
 const parser={parseFromString(op){
  const id=T('ItemId',[],{Id:'one',ChangeKey:itemVersion});
  const data=op==='GetFolder'?M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'cal'})])]):
   op==='FindItem'?M('RootFolder',[T('Items',[T('CalendarItem',[id])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'}):M('Items',[T('CalendarItem',[
   id,T('ParentFolderId',[],{Id:'cal'}),T('CalendarItemType','Single'),T('IsMeeting',meeting),T('IsRecurring','false'),
   T('IsCancelled','false'),T('IsAllDayEvent',String(allDay)),T('Subject','Проверено'),
   ...attachments,
   ...(bodyType?[T('Body',description,{BodyType:bodyType})]:[]),
   T('Categories',[T('String','Работа'),T('String','Звонки')]),T('ReminderIsSet','true'),T('ReminderMinutesBeforeStart',minutes),
   T('Start',allDay?dayStart:itemStart),T('End',allDay?dayEnd:itemEnd),
   ...(allDay?[T('StartTimeZone',[],{Id:zone}),T('EndTimeZone',[],{Id:zone})]:timedZones),T('Organizer',[T('Mailbox',[T('EmailAddress',email)])])])]);
  const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
  return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
 }};
 let auth=0,itemVersion='v';
 const meet=new OccurrenceController({binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>{auth++;return {};},parser:()=>parser,
  hash:value=>require('node:crypto').createHash('sha256').update(value).digest('hex'),
  call(_b,_auth,op,body){trace.push([op,body.includes(email)]);assert.ok(body.includes(`<m:${op}>`));if(op==='GetItem'){getItem=body;assert.match(body,/<t:ItemId Id="one"\/>/);}return op;}});
 const reader=Object.assign(new env.ewsReader(),{ensure:async()=>{},meet}).getAPI({}).ewsReader;
 api.personalList=reader.personalList;api.personalInspect=reader.personalInspect;
 const from=Date.parse('2030-03-01T00:00:00Z'),to=Date.parse('2030-04-01T00:00:00Z'),last=Date.now()-60000;
 b.coverage={from,to,covered:[{from,to}],complete:true};b.last=last;b.status='Синхронизировано';
 await t.test('Один список: публикация, пропуски, устаревание и восстановление без авторизации и SOAP',async()=>{
  const requests=[],range=period(boundary(from),boundary(to));let labels;
  api.personalList=(...args)=>{requests.push(args);return reader.personalList(...args);};
  async function render(...expected){
   const before=JSON.stringify(b);await list();results(e,['one'],1);
   const current=e.pCandidate.children.map(x=>x.textContent);labels??=current;assert.deepEqual(current,labels);
   filter(e,'нет совпадений');results(e,[],1);coverage(e,range,'Публикация: '+instant(b.last),...expected);
   filter(e,'');results(e,['one'],1);
   assert.deepEqual(requests.splice(0),[['a',true]]);assert.deepEqual(trace,[]);assert.equal(auth,0);
   assert.equal(JSON.stringify(b),before);assert.equal(meet.previews.size,0);
   coverage(e,range,'Публикация: '+instant(b.last),...expected);
  }
  try{
   await render(complete);
   b.status='Копия неполная: пропущено 2 событий';await render(partial);
   b.status='Синхронизировано';b.last=last-31*86400000;await render(unknown,stale);
   b.last=last;b.status='Последняя копия';await render(unknown);
  }finally{api.personalList=reader.personalList;b.last=last;b.status='Синхронизировано';}
 });
 await list();assert.deepEqual(trace,[]);select('one');await open();
 const expected=[['GetFolder',false],['GetFolder',true],['GetItem',false]];
 async function checkDescription(){
  bodyType='Text';description=allDay?'Весь день\nСвежий текст':'Встреча\n<b>Буквально</b>';
  try{
   await open();assert.deepEqual(trace.splice(0),expected);
   assert.equal((getItem.match(/<t:FieldURI\s+FieldURI="item:Body"/g)||[]).length,1);
   assert.deepEqual(getItem.match(/<t:BodyType>[^<]*<\/t:BodyType>/g),['<t:BodyType>Text</t:BodyType>']);
   assert.equal(e.pDetail.hidden,false);assert.ok(e.pDetail.textContent.endsWith('\nОписание: '+description),e.pDetail.textContent);
  }finally{bodyType=undefined;}
 }
 assert.deepEqual(trace.splice(0),expected);
 await t.test('Сверить с Exchange: повторное чтение, отказ при изменении версии в кэше и на сервере',async()=>{
  api.personalSubjectPreview=reader.personalSubjectPreview;
  const check=e.pSubjectActions.children.find(button=>button.textContent==='Сверить с Exchange');
  assert.ok(check&&!check.disabled&&!e.pSubjectDraft.hidden);
  e.pNewSubject.value=' Новая тема ';e.pNewSubject.oninput();
  const firstRequest=getItem;
  try{
   for(const version of ['v','v2']){
    b.rows[0].ck=itemVersion=version;
    await check.onclick();
    assert.deepEqual(trace.splice(0),expected);assert.equal(getItem,firstRequest);
    assert.equal(meet.previews.size,0);assert.ok(e.review.hidden&&e.pPreview.disabled);
    if(version==='v')assert.equal(e.pSubjectDiff.textContent,'До: Проверено → После: Новая тема. Сверено с Exchange. Изменения НЕ сохранены.');
    else assert.equal(e.pSubjectDiff.textContent,'Не удалось сверить тему. Откройте событие заново.');
   }
  }finally{b.rows[0].ck=itemVersion='v';}
  e.pNewSubject.value='Проверено';e.pNewSubject.oninput();assert.equal(e.pSubjectDiff.textContent,'');
 });
 await t.test('Внутренняя проверка темы: обычная карточка → строгие SOAP-чтения, без выдачи права',async()=>{
  assert.equal('personalSubjectCheck' in reader,false);
  const {revision}=await reader.personalInspect('a','one');
  assert.match(revision,/^[0-9a-f]{64}$/);assert.deepEqual(trace.splice(0),expected);
  const initial=getItem,baseParser=parser.parseFromString,baseCall=meet.h.call;
  const bodies=[];let denied,flag;
  meet.h.call=(...args)=>{bodies.push(args[3]);return baseCall(...args);};
  parser.parseFromString=op=>{
   const doc=baseParser(op);
   const [body]=doc.documentElement.children,[response]=body.children,[messages]=response.children;
   const [message]=messages.children,[,box]=message.children,[row]=box.children;
   if(op==='GetFolder')row.children.push(T('FolderClass','IPF.Appointment'));
   else row.children.find(x=>x.localName==='Organizer').children[0].children.push(T('RoutingType','SMTP'));
   row.children.push(T('EffectiveRights',['Read','Modify'].map(name=>T(name,bodies.length===denied&&flag===name?'false':'true'))));
   return doc;
  };
  try{
   for(const at of [0,1,2,3])for(const name of ['Read','Modify']){
    denied=at;flag=name;bodies.length=0;
    const result=meet.personalSubjectCheck('a','one','Проверено',' Тема ',revision);
    if(at)await assert.rejects(result,{code:'InvalidResponse'});
    else assert.deepEqual(structuredClone(await result),{owner:email,before:'Проверено',after:'Тема'});
    assert.deepEqual(trace.splice(0),expected.slice(0,at||3));
    for(const [i,xml] of bodies.entries()){
     assert.equal(xml.split(`FieldURI="${i===2?'item':'folder'}:EffectiveRights"`).length,2);
     assert.doesNotMatch(xml,/UpdateItem|CreateItem|DeleteItem|Тема|item:Body|item:Attachments/);
    }
    assert.equal(meet.previews.size,0);assert.equal(meet.journalQueues.size,0);assert.equal(meet.locks.size,0);
   }
  }finally{parser.parseFromString=baseParser;meet.h.call=baseCall;getItem=initial;}
 });
 await t.test('GetItem запрашивает категории и напоминание',()=>{
  const fields=Array.from(getItem.matchAll(/<t:FieldURI\s+FieldURI="item:([^"]+)"/g),m=>m[1]);
  for(const name of ['Categories','ReminderIsSet','ReminderMinutesBeforeStart'])assert.ok(fields.includes(name),name);
 });
 await t.test('Событие со временем: категории и задержка',()=>{
  assert.match(e.pDetail.textContent,/Проверено/);assert.equal(e.pDetail.hidden,false);
  assert.match(e.pDetail.textContent,/Категории: Работа, Звонки/);assert.match(e.pDetail.textContent,/Напоминание: за 25 мин/);
 });
 await t.test('Событие со временем: запрос и показ описания',checkDescription);
 for(const bound of ['Start','End'])await t.test(`Тот же Id и ChangeKey: изменение ${bound} очищает карточку`,async()=>{
  try{
   itemStart=start.replace('Z','+00:00');itemEnd=end.replace('Z','+00:00');
   await open();assert.deepEqual(trace.splice(0),expected);assert.equal(meet.previews.size,0);
   assert.equal(e.pDetail.hidden,false);assert.match(e.pDetail.textContent,/Проверено/);
   if(bound==='Start')itemStart='2030-03-04T10:01:00+00:00';else itemEnd='2030-03-04T11:01:00+00:00';
   await open();assert.deepEqual(trace.splice(0),expected);assert.equal(meet.previews.size,0);
   assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
  }finally{itemStart=start;itemEnd=end;}
 });
 await open();assert.deepEqual(trace.splice(0),expected);assert.equal(e.pDetail.hidden,false);
 meeting='true';await open();assert.deepEqual(trace,expected);assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);
 assert.match(e.pBrowseStatus.textContent,/не удалось/i);assert.equal(meet.previews.size,0);
 trace.length=0;meeting='false';allDay=true;minutes='0';
 const sync=[];
 const snap=await Ews.snapshot({email,parser,now:Date.parse('2024-03-10T12:00:00Z'),localZone:'Pacific/Honolulu',call:async op=>{sync.push(op);return op;}});
 assert.deepEqual(sync,['GetFolder','FindItem','GetItem']);b.rows=snap.rows;
 await list();assert.deepEqual(trace,[]);
 const option=e.pCandidate.children.find(x=>x.value==='one');

 assert.ok(option);select('one');await open();assert.deepEqual(trace.splice(0),expected);
 assert.equal(e.pDetail.hidden,false);
 for(const label of [option.textContent,e.pDetail.textContent]){
  assert.doesNotMatch(label,/в Exchange:/);
  assert.match(label,/Весь день/);assert.deepEqual(label.match(/\d+ марта 2024/g),['10 марта 2024','11 марта 2024']);
 }
 await t.test('Весь день: категории и нулевой интервал',()=>{
  assert.match(e.pDetail.textContent,/Категории: Работа, Звонки/);assert.match(e.pDetail.textContent,/Напоминание: в момент начала/);
 });
 await t.test('Весь день: запрос и показ свежего описания',checkDescription);
 await open();assert.deepEqual(trace.splice(0),expected);assert.equal(e.pDetail.hidden,false);
 await t.test('Неверный интервал очищает карточку',async()=>{
  minutes='oops';await open();assert.deepEqual(trace.splice(0),expected);
  assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 });
 minutes='0';await open();assert.deepEqual(trace.splice(0),expected);assert.equal(e.pDetail.hidden,false);
 await t.test('BodyType HTML очищает карточку',async()=>{
  bodyType='HTML';await open();assert.deepEqual(trace.splice(0),expected);
  assert.equal(e.pDetail.textContent,'');assert.equal(e.pDetail.hidden,true);assert.match(e.pBrowseStatus.textContent,/не удалось/i);
 });
 bodyType=undefined;await open();assert.deepEqual(trace.splice(0),expected);assert.equal(e.pDetail.hidden,false);
 zone='Unknown/Invalid';await open();assert.deepEqual(trace,expected);assert.equal(e.pDetail.hidden,true);
 assert.equal(e.pDetail.textContent,'');assert.equal(meet.previews.size,0);
 trace.length=0;zone='Eastern Standard Time';
 const day=snap.rows[0],timed={...day,dateOnly:false,a:start,b:end};
 const midnight={...timed,a:'2024-03-10T00:00:00Z',b:'2024-03-12T00:00:00Z'};
 const requests=[];
 for(const name of ['personalList','personalInspect'])api[name]=(...args)=>{requests.push([name,...args]);return reader[name](...args);};
 e.pSubject.value='Черновик';e.pBody.value='Не менять';e.pCategories.value='Дом';e.pReminder.value='45';
 const draft=()=>[e.pSubject.value,e.pBody.value,e.pStart.value,e.pEnd.value,e.pAllDay.checked,e.pCategories.value,e.pReminder.value,e.pBusy.value,e.pSensitivity.value];
 const before=draft();
 async function choose(){
  await list();assert.deepEqual(requests.splice(0),[['personalList','a',true]]);
  assert.equal(e.pCandidate.value,'');assert.equal(e.pOpen.disabled,true);
  assert.ok(e.pCandidate.children.some(x=>x.value==='one'));select('one');
  assert.equal(e.pOpen.disabled,false);assert.deepEqual(trace,[]);assert.deepEqual(draft(),before);
 }
 async function inspect(){
  await open();assert.deepEqual(requests.splice(0),[['personalInspect','a','one']]);
  assert.deepEqual(trace.splice(0),expected);assert.equal(meet.previews.size,0);
  assert.ok(e.review.hidden&&e.pPreview.disabled);assert.deepEqual(draft(),before);
 }
 await t.test('GetItem: разные зоны Windows и IANA у границ события',async()=>{
  allDay=false;b.rows=[timed];
  timedZones=[T('StartTimeZone',[],{Id:'Eastern Standard Time'}),T('EndTimeZone',[],{Id:'Asia/Tokyo'})];
  try{
   await choose();await inspect();
   assert.deepEqual(e.pDetail.textContent.split(' · ').slice(3,5),[
    'Начало в Exchange: 04.03.2030 05:00:00 UTC-05:00 (Eastern Standard Time)',
    'Конец в Exchange: 04.03.2030 20:00:00 UTC+09:00 (Asia/Tokyo)']);
   timedZones=[T('EndTimeZone',[],{Id:'Unknown/Invalid'})];
   await inspect();
   assert.deepEqual(e.pDetail.textContent.split(' · ').slice(3,5),[
    'Начало в Exchange: зона не указана','Конец в Exchange: неизвестная зона (Unknown/Invalid)']);
  }finally{timedZones=[];}
 });
 for(const [name,shown,fresh,equivalent] of [
  ['Начало',timed,{a:'2030-03-04T10:01:00Z'}],
  ['Конец',timed,{b:'2030-03-04T11:01:00Z'}],
  ['Начало +1 мс',timed,{a:'2030-03-04T10:00:00.001Z'}],
  ['Конец +1 мс',timed,{b:'2030-03-04T11:00:00.001Z'}],
  ['Первый день',day,{a:'2024-03-09'}],
  ['Исключённая дата конца',day,{b:'2024-03-13'}],
  ['Со временем → весь день',midnight,day],
  ['Весь день → со временем',day,midnight],
  ['Те же моменты со смещением',{...timed,a:'2030-03-04T15:45:00+05:45',b:'2030-03-04T16:45:00+05:45'},timed,true],
  ['Полночь со сменой даты',{...timed,a:'2030-03-05T00:00:00+05:45',b:'2030-03-05T01:00:00+05:45'},
   {a:'2030-03-04T18:15:00Z',b:'2030-03-04T19:15:00Z'},true]
 ])await t.test(`${name}: обновление кэша и Exchange до открытия`,async()=>{
  b.rows=[{...shown}];await choose();
  const row={...shown,...fresh};b.rows=[row];allDay=row.dateOnly;
  if(allDay){
   dayStart=row.a+'T05:00:00Z';dayEnd=row.b+'T04:00:00Z';
  }else{itemStart=row.a;itemEnd=row.b;}
  await inspect();
  if(!equivalent){checkChanged(e);await choose();await inspect();}
  assert.equal(e.pCandidate.value,'one');assert.equal(e.pOpen.disabled,false);
  assert.equal(e.pDetail.hidden,false);assert.match(e.pDetail.textContent,/Проверено/);
 });
 await t.test('GetItem: каждое поле вложений запрошено один раз',()=>{
  for(const field of ['item:HasAttachments','item:Attachments'])assert.equal(getItem.split(`FieldURI="${field}"`).length-1,1,field);
 });
 const file=(name,size)=>T('FileAttachment',[T('AttachmentId',[],{Id:'secret-'+size}),T('Name',name),T('Size',String(size))]);
 const withFiles=(...files)=>[T('HasAttachments','true'),T('Attachments',files)];
 const good=file('отчёт.txt',42),bad=file('лишнее.txt',52428801);
 bodyType='Text';description='Описание события';itemStart=start;itemEnd=end;
 dayStart='2024-03-10T05:00:00Z';dayEnd='2024-03-12T04:00:00+00:00';
 for(const row of [timed,day]){
  allDay=row.dateOnly;b.rows=[{...row}];await choose();
  for(const [nodes,label] of [
   [withFiles(good,file('<b>текст</b>',7)),'\n1. отчёт.txt (42 байт)\n2. <b>текст</b> (7 байт)'],
   [[], ' нет данных'],[withFiles(good,bad),'\n1. отчёт.txt (42 байт)\nсписок неполный'],
   [withFiles(bad),' список неполный'],[[T('HasAttachments','false')],' нет']
  ])await t.test(`${allDay?'Весь день':'Со временем'}: вложения — ${label.trim().replaceAll('\n','; ')}`,async()=>{
   attachments=nodes;await inspect();assert.equal(e.pDetail.hidden,false);
   assert.doesNotMatch(e.pDetail.textContent,/secret-|лишнее.txt/);
   assert.ok(e.pDetail.textContent.endsWith(` · Вложения:${label}\nОписание: ${description}`),e.pDetail.textContent);
  });
 }
 await t.test('Поиск в кэше без SOAP, затем явный выбор и только три чтения',async()=>{
  allDay=false;b.rows=[{...timed,id:'two',title:'Другая'},{...timed,title:'Копия'}];
  await list();assert.deepEqual(requests.splice(0),[['personalList','a',true]]);
  filter(e,' опИ ');results(e,['one'],2);assert.deepEqual(requests,[]);assert.deepEqual(trace,[]);
  select('one');assert.equal(e.pOpen.disabled,false);assert.deepEqual(requests,[]);assert.deepEqual(trace,[]);
  await inspect();assert.equal(e.pDetail.hidden,false);assert.match(e.pDetail.textContent,/Проверено/);
 });
 for(const [tz,offset,a,bound,local,matches] of [
  ['America/Los_Angeles',480,'2026-12-20T03:00:00Z','2026-12-20T04:00:00Z','19.12.2026 19:00:00 UTC-08:00',['one','day','early','late']],
  ['Asia/Kathmandu',-345,'2026-12-19T20:00:00Z','2026-12-19T21:00:00Z','20.12.2026 01:45:00 UTC+05:45',['day','one','early','late']]
 ])await t.test(`${tz}: местный день, весь день, затем по времени до и после поиска`,async t=>{
  useZone(t,tz);
  assert.equal(new Date(a).getTimezoneOffset(),offset);assert.equal(boundary(Date.parse(a)),local);
  const zoneName=Intl.DateTimeFormat().resolvedOptions().timeZone;
  allDay=false;itemStart=a;itemEnd=bound;
  b.rows=[
   {...timed,id:'late',title:'План А',a:'2026-12-20T15:00:00Z',b:'2026-12-20T16:00:00Z'},
   {...day,id:'day',title:'План на день',a:'2026-12-20',b:'2026-12-21'},
   {...timed,id:'other',title:'Перерыв',a:'2026-12-20T13:00:00Z',b:'2026-12-20T14:00:00Z'},
   {...timed,id:'early',title:'План Б',a:'2026-12-20T11:00:00Z',b:'2026-12-20T12:00:00Z'},
   {...timed,id:'one',title:'План смены',a,b:bound}
  ];
  const intervals=new Map(b.rows.map(row=>[row.id,row.dateOnly?
   'Весь день: '+new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(Date.UTC(2026,11,20)):
   `${instant(row.a)} — ${instant(row.b)} (${zoneName})`]));
  const labels=new Map(b.rows.map(row=>[row.id,`${intervals.get(row.id)} — ${row.title}`]));
  const initialAuth=auth;
  function options(ids){
   assert.deepEqual(requests,[]);assert.deepEqual(trace,[]);assert.equal(auth,initialAuth);
   const options=e.pCandidate.children.slice(1);
   assert.deepEqual(new Map(options.map(x=>[x.value,x.textContent])),new Map(ids.map(id=>[id,labels.get(id)])));
   const order=options.map(x=>x.value);
   results(e,order,5);
   return order;
  }
  await list();assert.deepEqual(requests.splice(0),[['personalList','a',true]]);
  const full=[matches[0],matches[1],'early','other','late'];
  const listed=options(full);
  filter(e,' пЛан ');const filtered=options(matches);
  select('one');assert.equal(e.pCandidate.value,'one');assert.equal(e.pOpen.disabled,false);
  assert.deepEqual(requests,[]);assert.deepEqual(trace,[]);assert.equal(auth,initialAuth);
  await inspect();assert.equal(e.pDetail.hidden,false);assert.equal(e.pCandidate.value,'one');
  assert.deepEqual(e.pDetail.textContent.split(' · ').slice(0,3),['Ящик: '+email,'Тема: Проверено','Время: '+intervals.get('one')]);
  // Проверяем оба снимка после открытия, чтобы ошибка порядка не скрыла проверку SOAP.
  assert.deepEqual({listed,filtered},{listed:full,filtered:matches});
 });
});
