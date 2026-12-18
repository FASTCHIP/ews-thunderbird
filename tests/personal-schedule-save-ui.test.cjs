'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@example.invalid',revision='a'.repeat(64),zone={id:'Eastern Standard Time',timeZone:'America/New_York'};
const before={subject:'Планы',location:'Зал',start:'2030-01-02T23:15:00.000Z',end:'2030-01-04T00:15:00.000Z'};
const after={subject:'Обед',location:'Дом',start:'2030-07-01T04:00:00.000Z',end:'2030-07-01T05:30:00.000Z'};
const item={owner,revision,...before,busy:'Busy',startZone:zone,endZone:zone};
const view={owner,zoneId:zone.id,before,after},verified={...view,verified:true};
const saveLabel='Сохранить тему, место и время',stageLabel='Подготовить изменения темы, места и времени';
const stage=['stage','a','one','Планы','Зал',before.start,before.end,zone.id,'Обед','Дом','2030-07-01T00:00','2030-07-01T01:30',revision];
const confirm=['confirm','Exact-T'],discard=['discard','Exact-T'];
test('Подсказка карточки различает отдельное и совместное сохранение',()=>{
 const hint=html.match(/<p[^>]*id="pBrowseHint"[^>]*>([^<]+)<\/p>/)[1];
 assert.ok(hint.includes('Если редактирование доступно, тему, место и время можно менять по отдельности. Чтобы сохранить время вместе с темой, местом или обоими полями, выберите «Подготовить изменения темы, места и времени» и проверьте обзор.'));
 assert.doesNotMatch(hint,/сохраняются отдельно|измените все три поля/);
});
async function page(missing){
 const e={},calls=[],close=[];
 function element(){return {value:'',checked:false,textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},querySelectorAll(){return [];},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];}};}
 for(const [tag,id] of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(),id,hidden:/\bhidden\b/.test(tag)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const p={e,calls,answer:verified,reply:{...view,token:'Exact-T'}};
 const api=p.api={inspect:()=>({writeWarning:missing==='TB163+'?missing:'',calendars:[{key:'a',mail:owner}]}),
  personalList:key=>({key,rows:[{id:'one',...item}]}),personalInspect:()=>item,
  personalLocationPreview(){calls.push('место');},personalTimePreview(){calls.push('время');},personalBusyCheck(){calls.push('занятость');},
  personalScheduleCheck(){calls.push('сверка');},personalScheduleStage(...a){calls.push(['stage',...a]);return p.reply;},
  personalScheduleDiscard(...a){calls.push(['discard',...a]);},personalScheduleConfirm(...a){calls.push(['confirm',...a]);return p.answer;},
  personalItemPending(...a){calls.push(['item',...a]);return {owner,id:'one',field:'schedule'};},
  personalScheduleReconcile(...a){calls.push(['reconcile',...a]);return {owner,state:'changed',verified:false};},personalEditPending(){calls.push('список');}};
 if(missing)delete api[missing];
 const ui={bind(){},reset(){},clearResults(){}},context={document,location:{hash:''},browser:{ewsReader:api},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui,
  window:{addEventListener(name,fn){if(name==='pagehide')close.push(fn);}}};
 await vm.runInNewContext(js,context);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 e.pCandidate.value='one';e.pCandidate.onchange();await e.pOpen.onclick();assert.equal(e.pDetail.hidden,false);
 ['pNewSubject','pNewLocation','pNewStart','pNewEnd'].forEach((id,i)=>{e[id].value=stage[8+i];e[id].oninput();});
 const button=label=>e.pTimeDraft.children.find(n=>!n.hidden&&n.textContent===label);
 return Object.assign(p,{button,save:()=>button(saveLabel),back:()=>button('Назад'),prepare:()=>button(stageLabel).onclick(),
  preview:e.pTimeDraft.children.find(n=>n.id==='pScheduleReview'),close:()=>close.forEach(fn=>fn()),mode:context.applyWriteMode});
}
test('Только полный API: отдельная кнопка, один токен, без гонки и без изменения черновика',async()=>{
 const p=await page(),{e}=p;e.pSubject.value='Черновик';e.pLocation.value='Кафе';const start=e.pStart.value;
 assert.equal(p.save(),undefined);await p.prepare();assert.ok(p.save());assert.equal(p.save().type,'button');
 assert.equal(p.save()['aria-describedby'],'pScheduleReview');assert.match(p.preview.textContent,/^Обзор изменений\. Ящик: a@example.invalid.*Ничего не сохранено\.$/s);
 const save=p.save().onclick,back=p.back().onclick,gate=Promise.withResolvers();p.answer=gate.promise;
 await e.pCheckLocation.onclick();await e.pCheckTime.onclick();await e.pCheckBusy.onclick();
 const first=save();await save();back();assert.deepEqual(p.calls,[stage,confirm]);gate.resolve(verified);await first;await save();
 assert.deepEqual(p.calls,[stage,confirm]);assert.equal(p.save(),undefined);assert.equal(p.back(),undefined);
 assert.match(e.pBrowseStatus.textContent,/Тема, место и время сохранены и проверены в Exchange/);
 assert.deepEqual([e.pSubject.value,e.pLocation.value,e.pStart.value],['Черновик','Кафе',start]);
});
test('Без методов записи остаются обзор и Назад; при запрете нет подготовки',async()=>{
 for(const method of ['personalScheduleConfirm','personalScheduleReconcile','personalEditPending']){
  const p=await page(method);await p.prepare();assert.equal(p.save(),undefined);assert.match(p.preview.textContent,/Ничего не сохранено/);
  p.back().onclick();assert.deepEqual(p.calls,[stage,discard]);
 }
 for(const method of ['TB163+','personalScheduleCheck','personalScheduleStage','personalScheduleDiscard']){
  const p=await page(method);assert.equal(p.button(stageLabel),undefined);assert.equal(p.save(),undefined);assert.deepEqual(p.calls,[]);
 }
});
test('Подмена обзора, привязки, кнопок, карточки и соседних полей отзывает токен',async()=>{
 for(const change of [p=>p.preview.textContent+='!',p=>p.preview.id='other',p=>p.preview.append({}),p=>p.preview.hidden=true,
  p=>p.e.pTimeDraft.children=p.e.pTimeDraft.children.filter(n=>n!==p.preview),p=>p.save().disabled=true,p=>p.save()['aria-describedby']='',
  p=>p.back().onclick=null,p=>p.back().hidden=true,p=>p.e.pDetail.textContent+='!',p=>p.e.pNewBusy.value='Free',p=>p.e.pNewEnd.value='',
  p=>p.e.pCandidate.value='two',p=>p.e.owner.value='b',p=>p.e.writeWarning.textContent='Запрет',p=>delete p.api.personalScheduleReconcile,
  p=>p.e.pNewStart.oninput(),p=>p.back().onclick(),p=>p.mode({writeWarning:'Запрет'}),p=>p.close()]){
  const p=await page();await p.prepare();assert.ok(p.save());const save=p.save().onclick;change(p);await save();await save();
  assert.deepEqual(p.calls,[stage,discard],String(change));assert.equal(p.save(),undefined);
 }
});
test('После Назад старые обработчики не расходуют новый токен очистки места',async()=>{
 const p=await page();await p.prepare();const save=p.save().onclick,back=p.back().onclick;back();
 p.e.pClearLocation.checked=true;p.e.pClearLocation.onchange();const cleared={...after,location:''};
 p.reply={...view,after:cleared,token:'New'};p.answer={...verified,after:cleared};await p.prepare();
 await save();back();assert.match(p.preview.textContent,/Стало: очистить/);await p.save().onclick();
 assert.deepEqual(p.calls,[stage,discard,stage.with(9,''),['confirm','New']]);assert.match(p.e.pBrowseStatus.textContent,/сохранены и проверены/);
});
const lookup='Проверить журнал события',compare='Сверить попытку из журнала без повтора';
test('После Confirm сверяется попытка изменения темы, места и времени из журнала события',async()=>{
 const p=await page();await p.prepare();p.answer=undefined;await p.save().onclick();
 const action=label=>p.e.pBrowse.children.find(b=>!b.hidden&&b.textContent===label).onclick;
 assert.deepEqual(p.calls,[stage,confirm]);
 await action(lookup)();
 assert.deepEqual(p.calls,[stage,confirm,['item','a','one']]);
 assert.equal(p.e.pBrowseStatus.textContent,`В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке. Изменение не подтверждено. Не повторяйте сохранение. Нажмите «${compare}».`);
 await action(compare)();
 assert.deepEqual(p.calls,[stage,confirm,['item','a','one'],['reconcile','a','one']]);
 assert.equal(p.e.pBrowseStatus.textContent,'Сверена попытка из журнала, не текущий черновик. Исходное событие изменилось. Изменение не подтверждено. Повторной записи не было.');
});
test('Неизвестный результат не разрешает повтор и не раскрывает ответ',async()=>{
 for(const patch of [{verified:false},{verified:1},{owner:'чужой'},{zoneId:'UTC'},{token:'секрет'},
  ...['before','after'].flatMap(k=>['subject','location','start','end','extra'].map(field=>({[k]:{...view[k],[field]:'чужой'}}))),null]){
  const p=await page();await p.prepare();assert.ok(p.save());const save=p.save().onclick;
  p.answer=patch?{...verified,...patch}:Promise.reject(Error('секрет'));await save();await save();
  assert.deepEqual(p.calls,[stage,confirm]);
  assert.equal(p.e.pBrowseStatus.textContent,`Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange. Нажмите «${lookup}».`);
  assert.doesNotMatch(p.e.pBrowseStatus.textContent,/чужой|секрет|Exact-T/);
 }
});
