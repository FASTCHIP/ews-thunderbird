'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,id,before,after,inspection}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,id,before,after,inspection};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

for(const move of [false,true])
test(`Соседняя карточка: найденная попытка отменяет пустой список — ${move?'перемещение':'тема'}`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),b=await openPage(s.client(),trace,key);
  const {e}=b,list=move?e.pPendingList:e.pEditPendingList,status=move?e.pPendingStatus:e.pEditPendingStatus;
  const choice=move?e.pPendingChoice:e.pEditPendingChoice;
  const noun=move?'перемещений':'изменений',method=move?'personalDeletePending':'personalEditPending';
  const note=move?' Перенос не подтверждён. Перенос не повторялся.':' Изменение не подтверждено. Повторной записи не было.';
  const empty=`Неподтверждённых ${noun} в списке нет.`+note;
  const reads=()=>b.recovery.map(({name,args})=>[name,...args]);
  const stage=page=>move?placeClick(page.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')():page.button('Подготовить сохранение')();
  const start=race.calls.length;
  await list.onclick();assert.equal(status.textContent,empty);
  if(move)for(const {e} of [a,b]){e.pNewSubject.value=before;e.pNewSubject.oninput();}
  await stage(a);
  const strict=race.calls.slice(start);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  if(move)await placeClick(a.e.pBrowse,'Переместить в «Удалённые»')();
  else await a.button('Сохранить')();
  assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.equal(move?s.event.moved:s.event.subject,move?true:after);
  const saved=race.bytes();
  await stage(b);
  assert.match(e.pBrowseStatus.textContent,/Новая операция не отправлена\./);
  assert.equal(status.textContent,empty);assert.deepEqual(reads(),[[method,key]]);
  await placeClick(e.pBrowse,'Проверить предыдущую попытку')();
  const expected=[[method,key],['personalItemPending',key,id]];
  assert.deepEqual(reads(),expected);
  assert.match(e.pBrowseStatus.textContent,move?/Предыдущая попытка: Перемещение в «Удалённые»\./:/Предыдущая попытка: Тема\./);
  assert.equal(status.textContent,move?
    'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.');
  assert.equal(list.disabled,false);await list.onclick();
  assert.deepEqual(reads(),[...expected,[method,key]]);assert.deepEqual(a.recovery,[]);
  assert.deepEqual(Array.from((await b.recovery[2].result).items,item=>item.id),[id]);
  assert.equal(status.textContent,`Неподтверждённых ${noun}: 1.`+note);
  assert.equal(choice.children.length,2);assert.equal(choice.value,'');
  const {op,xml}=move?{op:'DeleteItem',xml:race.xml('v')}:s.expected;
  assert.deepEqual(race.calls.slice(start),[...strict,...strict,{key,op,xml}]);
  assert.equal(race.writes.length,1);assert.deepEqual(race.bytes(),saved);
});
