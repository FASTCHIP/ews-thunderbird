'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,visibleAction,key,id,before,after,hash,now,other,inspection}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,visibleAction,key,id,before,after,hash,now,other,inspection};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

function entry(personalOp,item,at){
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',hash(key),item]));
  const target=hash(personalOp==='delete'?'MoveToDeletedItems':after);
  return {[alias]:{state:'pending',at,personalOp,item,ck:'v',target}};
}
function section(e,prefix){
  const box=e[prefix+'Recovery'],get=name=>e[prefix+'Pending'+name];
  const list=get('List'),choice=get('Choice'),check=get('Check'),status=get('Status');
  const rows=()=>choice.children.filter(n=>n.value);
  function state(){
    return {rows:rows().map(n=>[n.value,n.textContent]),selected:choice.value,status:status.textContent,
      choiceDisabled:choice.disabled,checkDisabled:check.disabled,listAvailable:!box.hidden&&!list.hidden&&!list.disabled};
  }
  function select(index){
    assert.ok(!choice.disabled);choice.value=rows()[index].value;choice.onchange();
    assert.ok(!check.disabled&&!check.hidden);assert.equal(choice.value,rows()[index].value);
  }
  return {list,check,rows,state,select};
}

for(const move of [false,true])test(`Выбор в двух списках при потере ответа: ${move?'перемещение':'тема'}`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const entries={...other,...entry('subject','old-edit',now-2000),...entry('delete','old-move',now-1000)};
  const seed={version:1,owner:hash(key),entries};
  const mode=move?'проверка удаления':'разрыв после применения';
  const s=boot(mode,trace,'162.0',{bytes:JSON.stringify(seed)},race);
  const {e,button}=await openPage(s,trace,key);
  if(move){e.pNewSubject.value=before;e.pNewSubject.oninput();}
  e.pBody.value='Текст создания';e.pLocation.value='Место создания';
  const draft=()=>[e.pSubject.value,e.pBody.value,e.pLocation.value,e.pStart.value,e.pEnd.value];
  const initial=draft(),inspect=race.calls.slice();
  assert.deepEqual(s.requests,inspection);
  const edit=section(e,'pEdit'),deletion=section(e,'p');
  const [active,untouched]=move?[deletion,edit]:[edit,deletion];
  const calls=()=>s.recovery.map(({name,args})=>[name,...args]);
  const pending=[['personalEditPending',key],['personalDeletePending',key]];
  for(const part of [edit,deletion]){
    assert.ok(part.state().listAvailable);await part.list.onclick();
    assert.equal(part.rows().length,1);part.select(0);
  }
  const selected=active.state(),kept=untouched.state(),oldCheck=active.check.onclick;
  assert.equal(typeof oldCheck,'function');
  const action=move?label=>visibleAction(e.pBrowse,label):button;
  const tokens=move?s.deleteTokens:s.tokens;
  function preserved(){
    assert.deepEqual(active.state(),selected);assert.deepEqual(untouched.state(),kept);
    assert.deepEqual(calls(),pending);assert.deepEqual(draft(),initial);
    assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);assert.deepEqual(JSON.parse(s.snapshot().bytes),seed);
  }
  async function stage(){
    await action(move?'Предпросмотр перемещения в «Удалённые»':'Подготовить сохранение')();
    assert.deepEqual(s.intentCounts(),[0,1]);preserved();
  }
  await stage();
  const strict=race.calls.slice(inspect.length);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const r of strict){assert.equal(r.key,key);assert.match(r.xml,/:EffectiveRights"/);}
  assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
  await action('Назад')();assert.deepEqual(s.intentCounts(),[0,0]);preserved();
  await stage();assert.equal(tokens.length,2);assert.notEqual(tokens[0],tokens[1]);
  await action(move?'Переместить в «Удалённые»':'Сохранить')();
  const postConfirm=active.state();
  const op=move?'DeleteItem':'UpdateItem',xml=move?race.xml('v'):s.expected.xml;
  const log={...seed,entries:{...entries,...entry(move?'delete':'subject',id,now)}};
  const observations=[],expected=[];
  function intact(){
    assert.deepEqual(move?s.deleteConfirms:s.confirms,[[tokens[1]]]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.equal(move?s.event.moved:s.event.subject,move?true:after);

    assert.deepEqual(s.posts,[{op,xml,log}]);assert.deepEqual(race.writes,[{path:race.paths[0],log}]);
    assert.deepEqual(JSON.parse(s.snapshot().bytes),log);assert.deepEqual(draft(),initial);
    assert.deepEqual(untouched.state(),kept);
  }
  async function replay(){
    expected.push({ui:active.state(),io:s.io(),calls:pending.slice()});
    await oldCheck();intact();
    observations.push({ui:active.state(),io:s.io(),calls:calls()});
  }
  const soap=[...inspect,...strict,...strict,...strict,{key,op,xml}];
  intact();assert.deepEqual(race.calls,soap);assert.deepEqual(calls(),pending);await replay();
  assert.ok(postConfirm.listAvailable);await active.list.onclick();
  pending.push([move?'personalDeletePending':'personalEditPending',key]);
  const reload=s.recovery.at(-1);assert.equal(reload.name,pending.at(-1)[0]);
  intact();assert.equal(active.rows().length,2);assert.equal(active.state().selected,'');
  assert.ok(active.check.disabled);await replay();
  const {items}=await reload.result;
  assert.deepEqual(Array.from(items,r=>r.id).sort(),[id,move?'old-move':'old-edit'].sort());
  active.select(items.findIndex(r=>r.id===id));await replay();
  // Сравниваем снимки в конце, чтобы проверить старый обработчик и после обновления.
  const status=move?'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.';
  assert.deepEqual({postConfirm,observations},{postConfirm:{rows:[],selected:'',status,
    choiceDisabled:true,checkDisabled:true,listAvailable:true},observations:expected});
  assert.deepEqual(race.calls,soap);assert.deepEqual(calls(),pending);
});
