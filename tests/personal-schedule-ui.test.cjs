'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const label='Сверить тему, место и время с Exchange',owner='a@example.invalid';
const zone={id:'Eastern Standard Time',timeZone:'America/New_York'},revision='a'.repeat(64);
const item={owner,revision,subject:'Планы',location:'Зал',busy:'Busy',startZone:zone,endZone:zone,
 start:'2030-01-02T23:15:00+00:00',end:'2030-01-04T00:15:00Z'};
const before={subject:'Планы',location:'Зал',start:'2030-01-02T23:15:00.000Z',end:'2030-01-04T00:15:00.000Z'};
const after={subject:'Обед',location:'Дом',start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const reply={owner,zoneId:zone.id,before,after};
async function page({writeWarning='',missing=false}={}){
 function element(tag){
  const attrs={};
  return {tag,value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},addEventListener(){},querySelectorAll(){return [];},
   setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},removeAttribute(k){delete attrs[k];}};
 }
 const e={},calls=[];
 for(const [tag,name,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(name),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({writeWarning,calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,
  personalLocationPreview(){},personalTimePreview(){},personalBusyCheck(){},personalScheduleStage(){}};
 if(!missing)api.personalScheduleCheck=()=>reply;
 const reader=new Proxy(api,{get(obj,k){if(typeof obj[k]==='function')return (...args)=>{calls.push([k,...args]);return obj[k](...args);};}});
 const ui={bind(){},reset(){},clearResults(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 async function open(id){e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);}
 await open('one');calls.length=0;
 function edit(id,value){e[id].value=value;e[id].oninput();}
 edit('pNewSubject','Обед');edit('pNewLocation','Дом');edit('pNewStart','2030-07-01T00:00');edit('pNewEnd','2030-07-01T01:30');
 const buttons=name=>e.pTimeDraft.children.filter(n=>!n.hidden&&n.textContent===name);
 function control(name=label){
  const nodes=buttons(name);assert.equal(nodes.length,1,name);const [button]=nodes;
  assert.equal(button.tag,'button');assert.equal(button.type,'button');assert.ok(!button.disabled);
  const status=e.pTimeDraft.children.find(n=>n.id&&n.id===button.getAttribute('aria-describedby')&&!n.hidden);
  assert.equal(status?.getAttribute('role'),'status');return {run:button.onclick,text:()=>status.textContent,status};
 }
 return {e,api,calls,control,buttons,edit,open,document};
}
test('Отдельная сверка: точные аргументы, смена смещения и явная очистка',async()=>{
 const {e,control,api,calls}=await page(),local=control('Сравнить тему, место и время'),{run,text,status}=control();
 assert.notEqual(local.status,status);e.pSubject.value='Черновик';const start=e.pStart.value;
 await local.run();const saved=local.text();assert.match(saved,/Локальное/);await run();
 assert.deepEqual(calls,[['personalScheduleCheck','a','one','Планы','Зал',item.start,item.end,zone.id,'Обед','Дом','2030-07-01T00:00','2030-07-01T01:30',revision]]);
 assert.equal(local.text(),saved);for(const s of [owner,zone.id,'Планы','Обед','Зал','Дом','Сверено с Exchange','Ничего не сохранено'])assert.ok(text().includes(s),s);
 assert.match(text(),/До:.*18:15 UTC-05:00.*19:15 UTC-05:00.*После:.*00:00 UTC-04:00.*01:30 UTC-04:00/s);
 e.pClearLocation.checked=true;e.pClearLocation.onchange();assert.equal(text(),'');
 api.personalScheduleCheck=()=>({...reply,after:{...after,location:''}});await run();assert.equal(calls[1][9],'');assert.match(text(),/Стало: очистить/);
 assert.equal(e.pSubject.value,'Черновик');assert.equal(e.pStart.value,start);
});
test('Подмена любого поля, лишние ключи и ошибка не оставляют сверенную разницу',async()=>{
 const {control,api}=await page(),{run,text}=control();await run();assert.match(text(),/После:/);
 const bad=[{owner:'b'},{zoneId:'UTC'},{token:'x'},...['before','after'].flatMap(k=>[
  {subject:'Иное'},{location:''},{extra:true},{start:reply[k].end},{end:reply[k].start},
  {start:reply[k].start.replace('00.000Z','01.000Z')},{end:reply[k].end.replace('.000Z','Z')},
  {start:reply[k].start.replace(/:\d\d:00\./,':01:00.')},{end:reply[k].end.replace(/:\d\d:00\./,':02:00.')}
 ].map(change=>({[k]:{...reply[k],...change}})))];
 for(const change of [...bad,null]){
  api.personalScheduleCheck=()=>{if(!change)throw Error('приватное');return {...reply,...change};};
  await run();assert.match(text(),/Не удалось.*Ничего не сохранено/s);assert.doesNotMatch(text(),/После:|Сверено|приватное/);
 }
});
test('Блокировка, отсутствие метода, чужие правки и устаревшие поля',async()=>{
 for(const opts of [{writeWarning:'TB163+'},{missing:true}]){
  const {buttons,control,calls}=await page(opts);assert.equal(buttons(label).length,0);await control('Сравнить тему, место и время').run();assert.deepEqual(calls,[]);
 }
 const {control,calls,e,edit}=await page(),{run}=control();
 for(const id of ['personalForm','pNewSubject','pTimeDraft','pDetail']){e[id].hidden=true;await run();e[id].hidden=false;}
 edit('pNewBusy','Free');assert.equal(e.pTimeDraft.children.find(n=>n.textContent===label).disabled,true);await run();edit('pNewBusy','Busy');assert.equal(control().run,run);edit('pNewSubject','Планы');await run();edit('pNewSubject','Обед');
 e.pNewEnd={...e.pNewEnd};await run();assert.deepEqual(calls,[]);
});
test('Отложенная подмена отклоняется, старый ответ не заменяет результат повтора',async()=>{
 const {control,api}=await page(),{run,text}=control();let finish;
 api.personalScheduleCheck=()=>new Promise(resolve=>{finish=resolve;});
 const first=run(),resolveFirst=finish,second=run();
 finish({...reply,after:{...after,end:'2030-07-01T06:30:00.000Z'}});await second;
 assert.match(text(),/Не удалось/);const error=text();resolveFirst(reply);await first;assert.equal(text(),error);
});
test('Повтор, правка, смена карточки и ящика гасят поздний ответ',async()=>{
 for(const change of [p=>p.edit('pNewEnd','2030-07-01T01:30'),p=>p.edit('pNewBusy','Free'),p=>p.open('two'),
  p=>{p.e.owner.value='b';return p.e.owner.onchange();},p=>{p.document.hidden=true;}]){
  const p=await page(),{run,text}=p.control();await run();assert.match(text(),/После:/);
  let finish;p.api.personalScheduleCheck=()=>new Promise(resolve=>{finish=resolve;});const pending=run();assert.doesNotMatch(text(),/После:/);
  await change(p);finish(reply);await pending;assert.equal(text(),'');
 }
});
