'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,id,before,after,inspection,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,id,before,after,inspection,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

for(const move of [false,true])
test(`Один getAPI: пустой список устаревает при потере ответа — ${move?'перемещение':'тема'}`,async()=>{
  const trace=[],race={calls:[],writes:[]};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  if(move)race.enter=()=>{};
  const {e,button}=await openPage(s,trace,key);
  const list=move?e.pPendingList:e.pEditPendingList,status=move?e.pPendingStatus:e.pEditPendingStatus;
  const choice=move?e.pPendingChoice:e.pEditPendingChoice;
  const noun=move?'перемещений':'изменений',method=move?'personalDeletePending':'personalEditPending';
  const note=move?' Перенос не подтверждён. Перенос не повторялся.':' Изменение не подтверждено. Повторной записи не было.';
  const empty=`Неподтверждённых ${noun} в списке нет.`+note;
  const start=race.calls.length;
  await list.onclick();assert.equal(status.textContent,empty);
  if(move){
    e.pNewSubject.value=before;e.pNewSubject.oninput();
    await placeClick(e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
  }else await button('Подготовить сохранение')();
  assert.equal(status.textContent,empty);
  const strict=race.calls.slice(start);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  if(move)await placeClick(e.pBrowse,'Переместить в «Удалённые»')();
  else await button('Сохранить')();
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.equal(move?s.event.moved:s.event.subject,move?true:after);
  const log=structuredClone(s.expected.log);
  if(move)Object.assign(log.entries[alias],{personalOp:'delete',target:hash('MoveToDeletedItems')});
  assert.deepEqual(JSON.parse(s.snapshot().bytes),log);
  assert.equal(status.textContent,move?
    'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.');
  const reads=()=>s.recovery.map(c=>[c.name,...c.args]);
  assert.deepEqual(reads(),[[method,key]]);assert.equal(list.disabled,false);
  await list.onclick();
  assert.deepEqual(reads(),[[method,key],[method,key]]);
  assert.deepEqual(Array.from((await s.recovery[1].result).items,item=>item.id),[id]);
  assert.equal(status.textContent,`Неподтверждённых ${noun}: 1.`+note);
  assert.equal(choice.children.length,2);assert.equal(choice.value,'');
  assert.equal(e.pSubject.value,'Черновик создания');
  const {op,xml}=move?{op:'DeleteItem',xml:race.xml('v')}:s.expected;
  assert.deepEqual(race.calls.slice(start),[...strict,...strict,{key,op,xml}]);
  assert.deepEqual(race.writes,[{path:race.paths[0],log}]);
});
