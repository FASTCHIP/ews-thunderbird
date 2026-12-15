'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),change={owner,before:'Busy',after:'Free'};
async function page(mode='full',allDay=false,pending=[]){
 const e={},calls=[],close=[];let focus;
 function element(){return {value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},focus(){focus=this;},addEventListener(){},setAttribute(k,v){this[k]=v;},
  getAttribute(k){return this[k];},removeAttribute(){},querySelectorAll(){return [];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const box=e.pBusyDraft;box.append(e.pNewBusy,e.pCheckBusy,e.pBusyDiff);e.pBusyDiff.role='status';e.pBrowse.append(box);
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const zone={id:'UTC',timeZone:'UTC'},item={owner,revision,busy:'Busy',subject:'Планы',location:'Зал',startZone:zone,endZone:zone,allDay,
  start:allDay?'2030-01-02':'2030-01-02T10:00:00Z',end:allDay?'2030-01-03':'2030-01-02T11:00:00Z'};
 const p={e,calls,reply:{...change,token:'exact-T'},result:{...change,verified:true}};
 const adapter={stage(...args){calls.push(args);return p.reply;},discard(t){calls.push(['discard',t]);},confirm(t){calls.push(['confirm',t]);return p.result;}};
 if(mode==='partial')delete adapter.discard;
 const api={inspect:()=>({calendars:[{key:'a',mail:owner},{key:'b',mail:'b@example.invalid'}]}),personalLocationPreview(){},personalTimePreview(){},personalDaysCheck(){},
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...item}))}),personalInspect:()=>item,personalBusyCheck(){calls.push('check');return change;}};
 if(mode.startsWith('api')){
  Object.assign(api,{personalBusyStage:adapter.stage,personalBusyDiscard:adapter.discard,
   personalBusyConfirm(...args){
    calls.push(['confirm',...args]);
    if(p.lost){pending.push({field:'busy',id:'attempt',at:Date.UTC(2031,4,10)});throw Error('Ответ потерян');}
    return p.result;
   },
   personalEditPending(...args){calls.push(['list',...args]);return {owner,items:pending};},
   personalBusyReconcile(...args){calls.push(['busy',...args]);return {owner,verified:false,state:'target-present'};}});
  for(const name of ['Subject','Location','Time','Days'])api['personal'+name+'Reconcile']=()=>calls.push(name);
  if(mode==='apiPending')delete api.personalEditPending;
  else if(mode!=='api')delete api['personalBusy'+mode.slice(3)];
 }
 const ui={bind(){},clearResults(){},reset(){}},context={document,location:{hash:''},browser:{ewsReader:api},adapter,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(mode==='default'||mode.startsWith('api')?js:js.replace('const personalBrowser=bindPersonalBrowser();','const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,adapter);'),context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};select('one');await e.pOpen.onclick();
 const set=value=>{e.pNewBusy.value=value;e.pNewBusy.onchange();};set('Free');
 const button=re=>box.children.find(n=>!n.hidden&&n.type==='button'&&re.test(n.textContent));
 return Object.assign(p,{select,set,hide:()=>close.forEach(fn=>fn()),warning:writeWarning=>context.applyWriteMode({writeWarning}),
  focus:()=>focus,stage:()=>button(/^Подготовить/),back:()=>button(/^Назад$/),save:()=>button(/^Сохранить/)});
}
test('Штатный запуск и неполный адаптер оставляют только сверку',async()=>{
 for(const mode of ['default','partial','apiStage','apiDiscard','apiConfirm','apiReconcile','apiPending']){const p=await page(mode);assert.equal(p.stage(),undefined);await p.e.pCheckBusy.onclick();assert.deepEqual(p.calls,['check']);}
});
test('Штатный запуск: отзыв, подтверждение и проверка потерянного ответа через список после перезапуска',async()=>{
 const pending=[],p=await page('api',false,pending),args=['a','one','Busy','Free',revision];
 assert.ok(p.stage());await p.stage().onclick();p.back().onclick();
 p.reply={...change,token:'second'};p.lost=true;await p.stage().onclick();
 const save=p.save().onclick;await save();await save();
 assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.equal(p.stage(),undefined);p.hide();
 assert.deepEqual(p.calls,[args,['discard','exact-T'],args,['confirm','second']]);
 const {e,calls}=await page('api',false,pending);assert.deepEqual(calls,[]);
 await e.pEditPendingList.onclick();const choice=e.pEditPendingChoice;
 assert.match(choice.children[1].textContent,/^1\. Занятость — /);choice.value=choice.children[1].value;
 await e.pEditPendingCheck.onclick();assert.deepEqual(calls,[['list','a']]);
 choice.onchange();await e.pEditPendingCheck.onclick();
 assert.deepEqual(calls,[['list','a'],['busy','a','attempt']]);assert.match(e.pEditPendingStatus.textContent,/не подтверждено.*Повторной записи не было/);
});
test('Отдельное резюме, возврат, устаревшие кнопки и однократное подтверждение',async()=>{
 const p=await page(),{e}=p;assert.ok(p.stage());const run=p.stage().onclick;
 await Promise.all([run(),run()]);assert.deepEqual(p.calls,[['a','one','Busy','Free',revision]]);
 assert.equal(p.focus(),p.back());assert.equal(p.save()['aria-describedby'],'pBusyDiff');
 assert.match(e.pBusyDiff.textContent,/Ящик: a@example.invalid.*Было: Занято.*Стало: Свободно.*не сохран/i);
 const old=p.save().onclick,back=p.back().onclick;back();back();assert.equal(p.focus(),e.pNewBusy);
 p.reply={...change,token:'new'};await p.stage().onclick();await old();back();
 const save=p.save().onclick;await Promise.all([save(),save()]);p.hide();
 assert.deepEqual(p.calls.slice(1),[['discard','exact-T'],p.calls[0],['confirm','new']]);assert.match(e.pBrowseStatus.textContent,/Занятость сохранена и проверена/);
});
test('Правки других полей не теряются ни до подготовки, ни при подтверждении',async()=>{
 for(const id of ['pNewSubject','pNewLocation','pClearLocation','pNewStart','pNewEnd','pDaysLast']){
  const p=await page('full',id==='pDaysLast'),field=p.e[id]||p.e.pBrowse.children.flatMap(n=>n.children).find(n=>n.id===id);
  const key=id==='pClearLocation'?'checked':'value',before=field[key],edit=key==='checked'?true:'2030-01-05';
  field[key]=edit;await p.stage().onclick();assert.deepEqual(p.calls,[]);field[key]=before;await p.stage().onclick();
  field[key]=edit;await p.save().onclick();assert.deepEqual(p.calls.slice(1),[['discard','exact-T']]);assert.equal(field[key],edit);
 }
});
test('Смена статуса туда и обратно, карточки, ящика или закрытие отзывают и поздний токен',async()=>{
 for(const late of [false,true])for(const stop of [p=>{p.set('OOF');p.set('Free');},p=>p.select('two'),p=>{p.e.owner.value='b';return p.e.owner.onchange();},p=>p.hide()]){
  const p=await page(),reply=p.reply;let finish;if(late)p.reply=new Promise(r=>{finish=r;});
  const first=p.stage().onclick();if(!late)await first;const save=p.save()?.onclick;await stop(p);finish?.(reply);await first;await save?.();
  assert.deepEqual(p.calls.slice(1),[['discard','exact-T']]);assert.equal(p.save(),undefined);
 }
});
test('Скрытое, удалённое или подменённое резюме не разрешает запись',async()=>{
 for(const alter of [e=>e.pBusyDiff.hidden=true,e=>e.pBusyDiff.textContent='',e=>e.pBusyDiff.append({}),e=>e.pBusyDiff={...e.pBusyDiff},
  e=>e.pBusyDiff.id='другое',e=>e.pBusyDiff.style={display:'none'},e=>e.pBusyDiff.isConnected=false,e=>e.pNewBusy.onchange=null,
  e=>e.pBusyDraft.children=e.pBusyDraft.children.filter(n=>n!==e.pBusyDiff),e=>e.pNewBusy.value='OOF']){
  const p=await page();await p.stage().onclick();const save=p.save().onclick;alter(p.e);await save();await save();assert.deepEqual(p.calls.slice(1),[['discard','exact-T']]);
 }
});
test('Краткий запрет отменяет подготовку, поздний токен не затрагивает новый обзор',async()=>{
 const p=await page();let finish;p.reply=new Promise(r=>{finish=r;});const run=p.stage().onclick,first=run();
 p.warning('Запрет');p.warning('');p.set('Free');p.reply={...change,token:'new'};await p.stage().onclick();
 const save=p.save();await run();finish({...change,token:'old'});await first;assert.equal(p.save(),save);
 await save.onclick();assert.deepEqual(p.calls.slice(2),[['discard','old'],['confirm','new']]);
});
test('Начатое подтверждение нельзя отозвать или перенести его результат в другую карточку',async()=>{
 const p=await page();let finish;p.result=new Promise(r=>{finish=r;});await p.stage().onclick();
 const save=p.save().onclick,back=p.back().onclick,first=save();back();await save();p.select('two');await p.e.pOpen.onclick();
 const status=p.e.pBrowseStatus.textContent;finish({...change,verified:true});await first;
 assert.equal(p.e.pBrowseStatus.textContent,status);assert.deepEqual(p.calls.slice(1),[['confirm','exact-T']]);
});
test('Строгая проверка ответов и запрет повтора при неизвестном результате',async()=>{
 const bad=await page();bad.reply.owner='чужой';await bad.stage().onclick();assert.deepEqual(bad.calls.slice(1),[['discard','exact-T']]);assert.equal(bad.save(),undefined);
 for(const result of [null,{...change,verified:1},{...change,verified:true,extra:true},{...change,verified:true,after:'OOF'}]){
  const p=await page();p.result=result;await p.stage().onclick();const save=p.save().onclick;await save();await save();
  assert.match(p.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.equal(p.stage(),undefined);assert.deepEqual(p.calls.slice(1),[['confirm','exact-T']]);
 }
});
