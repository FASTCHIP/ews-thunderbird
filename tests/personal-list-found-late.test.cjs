'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,id,owner,before,after,inspection,now,other,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,id,owner,before,after,inspection,now,other,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

for(const move of [false,true])for(const late of [false,true])
test(`${move?'Перемещение':'Тема'}: прямой поиск в B после потери ответа в A, старый список ${late?'после':'до'} ручной загрузки`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const calls=[];
  function record(card,page){
    const api=page.browser.ewsReader;
    for(const [name,run] of Object.entries(api))if(typeof run==='function'){
      api[name]=(...args)=>{calls.push([card,name,...args]);return run(...args);};
    }
  }
  record('A',s);
  const a=await openPage(s,trace,key),second=s.client();
  record('B',second);
  const b=await openPage(second,trace,key),{e}=b;
  assert.deepEqual(s.requests,[...inspection,...inspection]);calls.length=0;
  const original=race.calls.slice(),initial=race.bytes();
  if(move){a.e.pNewSubject.value=before;a.e.pNewSubject.oninput();}
  e.pBody.value='Отдельный текст';e.pLocation.value='Черновик места';
  const pending=move?'personalDeletePending':'personalEditPending',confirm=move?'personalDeleteConfirm':'personalSubjectConfirm';
  const prefix=move?'pPending':'pEditPending';
  const list=e[prefix+'List'],choice=e[prefix+'Choice'],status=e[prefix+'Status'];
  const notice=move?'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.';
  const state=()=>({text:status.textContent,disabled:list.disabled,rows:choice.children.map(n=>[n.value,n.textContent])});
  const invalid={text:notice,disabled:false,rows:[]};
  // Чтение журнала завершено в B до записи в A. Задерживаем только доставку странице.
  const api=b.browser.ewsReader,run=api[pending];let enter,release;
  const ready=new Promise(resolve=>{enter=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  api[pending]=async(...args)=>{
    api[pending]=run;
    const result=await run(...args);enter(result);await gate;return result;
  };
  assert.equal(list.disabled,false);
  const loading=list.onclick(),expected=[['B',pending,key]];
  try{
    const empty=await Promise.race([ready,loading.then(()=>assert.fail(`Нет ответа ${pending}`))]);
    assert.deepEqual(structuredClone(empty),{owner,items:[]});
    assert.deepEqual(calls,expected);assert.deepEqual(race.calls,original);
    assert.deepEqual(race.bytes(),initial);assert.deepEqual(race.writes,[]);
    const revision=a.view().revision;
    if(move)await placeClick(a.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
    else await a.button('Подготовить сохранение')();
    expected.push(move?['A','personalDeleteStage',key,id,revision]:['A','personalSubjectStage',key,id,before,after,revision]);
    assert.deepEqual(calls,expected);
    const strict=race.calls.slice(original.length),[token]=move?a.deleteTokens:a.tokens;
    assert.match(token,/^personal-edit:/);assert.deepEqual(strict.map(r=>r.op),inspection);
    assert.ok(strict.every(r=>r.key===key&&r.xml.includes(':EffectiveRights"')));
    assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);
    const save=move?placeClick(a.e.pBrowse,'Переместить в «Удалённые»'):a.button('Сохранить');
    await save();expected.push(['A',confirm,token]);
    assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    const {op,xml,log}=move?{op:'DeleteItem',xml:race.xml('v'),log:{version:1,owner:hash(key),entries:{...other,
      [alias]:{state:'pending',at:now,personalOp:'delete',item:id,ck:'v',target:hash('MoveToDeletedItems')}}}}:s.expected;
    const saved=race.bytes();assert.deepEqual(JSON.parse(saved[0]),log);assert.deepEqual(saved[1],initial[1]);
    let reads=s.journalReads();
    await placeClick(e.pBrowse,'Найти попытку для этого события')();
    expected.push(['B','personalItemPending',key,id]);reads++;
    assert.deepEqual(structuredClone(await b.recovery[1].result),{owner,id,field:move?'delete':'subject'});
    const found=e.pBrowseStatus.textContent;
    assert.match(found,move?/перемещ/iu:/тем/iu);
    function unchanged(){
      assert.deepEqual(calls,expected);assert.equal(s.journalReads(),reads);
      assert.deepEqual(trace,['резерв',op,'неизвестно']);
      assert.deepEqual(a.editCalls,[[confirm,token]]);assert.deepEqual(b.editCalls,[]);
      assert.deepEqual(race.calls,[...original,...strict,...strict,{key,op,xml}]);
      assert.deepEqual(s.posts,[{op,xml,log}]);assert.deepEqual(race.writes,[{path:race.paths[0],log}]);
      assert.deepEqual(race.bytes(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
      assert.deepEqual([e.pNewSubject.value,e.pSubject.value,e.pBody.value,e.pLocation.value],
        [' '+after+' ','Черновик создания','Отдельный текст','Черновик места']);
      assert.equal(e.pBrowseStatus.hidden,false);assert.equal(e.pBrowseStatus.textContent,found);
      placeClick(e.pBrowse,'Сверить предыдущую попытку без повтора');
    }
    function populated(){
      assert.match(status.textContent,move?/^Неподтверждённых перемещений: 1\./:/^Неподтверждённых изменений: 1\./);
      assert.equal(list.disabled,false);assert.equal(choice.disabled,false);
      assert.deepEqual(choice.children.map(n=>n.value),['','1']);
      assert.match(choice.children[1].textContent,move?/^1\. \d/:/^1\. Тема — /);
      unchanged();
    }
    async function reload(){
      assert.equal(list.disabled,false);
      await list.onclick();expected.push(['B',pending,key]);reads++;
      assert.deepEqual(structuredClone(await b.recovery.at(-1).result),{owner,items:[move?{id,at:now}:{id,at:now,field:'subject'}]});
      populated();
    }
    unchanged();const completed=state();
    if(late){
      assert.deepEqual(completed,invalid);
      await reload();const fresh=state();
      release();await loading;populated();assert.deepEqual(state(),fresh);
    }else{
      release();await loading;unchanged();const delivered=state();
      await reload();
      assert.deepEqual({completed,delivered},{completed:invalid,delivered:invalid});
    }
  }finally{release();await loading;}
});
