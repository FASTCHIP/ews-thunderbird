'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');

// Загрузку обычного и упакованного api.js оставляем хосту, его тесты не регистрируем.
const filename='tests/personal-edit-card-runtime.test.cjs';
const host=compileFunction(readFileSync(filename,'utf8')+`
  return {boot,openPage,visibleAction,daysForm,wholeDay,spring,autumn,optionCases,optionValues,
    recoverWithoutRow,key,id,owner,before,inspection};`,['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));
const {key,id,owner,spring,autumn,wholeDay,optionCases,optionValues}=host;
const days=['Days',wholeDay,null,'Подготовить сохранение дат','Сохранить даты'];

async function confirm([kind,event,edit,prepare,save],lost=false){
  const trace=[],audit={calls:[],writes:[]},calls=[];
  const client=host.boot(lost?'разрыв после применения':'успех',trace,'162.0',{event},audit);
  const api=client.browser.ewsReader,prefix='personal'+kind,method=prefix+'Confirm';
  for(const name of [prefix+'Stage',method]){
    const run=api[name];
    api[name]=(...args)=>{const result=run(...args);calls.push({name,args,result});return result;};
  }
  const s=await host.openPage(client,trace,key),{e,wire,controller:{W}}=s;
  assert.deepEqual(s.requests,host.inspection);
  const mark=wire.length,initial=structuredClone(s.event),bytes=audit.bytes();
  const strict=[{op:'GetFolder',xml:W.personalModifyFolderRequest('')},
    {op:'GetFolder',xml:W.personalModifyFolderRequest(owner)},{op:'GetItem',xml:W.personalModifyRequest(id)}];
  let box=e[`p${kind}Draft`],values=optionValues[kind];
  if(kind==='Days'){
    const {group,first,last}=host.daysForm(s);box=group;
    first.value=last.value=autumn.start;first.oninput();last.onchange();
    values=[spring.start,spring.end,wholeDay.zone,autumn.start,autumn.start];
  }else{
    e.pNewSubject.value=host.before;e.pNewSubject.oninput();edit(e);
  }
  const history=()=>calls.map(({name,args})=>[name,...args]);
  const stage=[prefix+'Stage',key,id,...values,s.view().revision];
  await host.visibleAction(box,prepare)();
  assert.deepEqual(history(),[stage]);assert.deepEqual(wire.slice(mark),strict);
  const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
  assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
  assert.equal(s.controller.personalEdits.get(token).field,kind.toLowerCase());
  assert.deepEqual(s.event,initial);assert.deepEqual(audit.bytes(),bytes);
  assert.deepEqual(s.posts,[]);assert.deepEqual(audit.writes,[]);assert.deepEqual(trace,[]);

  const click=host.visibleAction(box,save);
  if(!lost)s.event.ck='v2';
  await Promise.all([click(),click()]);await click();
  assert.deepEqual(history(),[stage,[method,token]]);
  await assert.rejects(calls[1].result,{code:lost?'Uncertain':'Stale'});
  assert.deepEqual(s.intentCounts(),[0,0]);
  const io=s.io();await assert.rejects(s.api[method](token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);
  const route=[...strict,...strict];
  if(lost){
    const {op,xml}=s.busyPost;route.push({op,xml});
  }
  assert.deepEqual(wire.slice(mark),route);
  assert.deepEqual(audit.calls,wire.map(r=>({key,...r})));
  return {s,audit,initial,bytes,strict};
}

for(const entry of [days,...optionCases])test(`${entry[0]}: смена версии после обзора — без записи`,async()=>{
  const {s,audit,initial,bytes}=await confirm(entry);
  assert.deepEqual(structuredClone(await s.api.personalEditPending(key)),{owner,items:[]});
  assert.deepEqual(s.event,{...initial,ck:'v2'});assert.deepEqual(audit.bytes(),bytes);
  assert.deepEqual(s.posts,[]);assert.deepEqual(audit.writes,[]);
  assert.equal(s.e.pBrowseStatus.textContent,'Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.');
  assert.deepEqual(s.trace,[]);
});

test('Занятость: ответ потерян после применения — резерв и сверка без повтора',async()=>{
  const {s,audit,initial,strict}=await confirm(optionCases.find(([kind])=>kind==='Busy'),true);
  const {log}=s.busyPost,saved=s.snapshot();
  assert.deepEqual(s.event,{...initial,ck:'v2',busy:'Free'});
  assert.deepEqual(s.posts,[s.busyPost]);assert.deepEqual(audit.writes,[{path:audit.paths[0],log}]);
  assert.deepEqual(JSON.parse(saved.bytes),log);
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(s.e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);
  await host.recoverWithoutRow(saved,'busy','personalBusyReconcile',strict);
});
