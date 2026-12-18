'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,id,owner,before,after,inspection,now,other,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,id,owner,before,after,inspection,now,other,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

// Задерживаем только доставку первого ответа странице, включая ошибку Confirm.
function holdFirst(api,name){
  const run=api[name];let enter,release,first=true;
  const ready=new Promise(resolve=>{enter=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  api[name]=async(...args)=>{
    if(!first)return run(...args);
    first=false;
    try{return await run(...args);}finally{enter();await gate;}
  };
  return {release,wait:action=>Promise.race([ready,action.then(()=>assert.fail(`Нет ответа ${name}`))])};
}

for(const move of [false,true])for(const late of [false,true])
test(`${move?'Перемещение':'Тема'}: пустой список после Confirm, ${late?'после':'до'} ручной загрузки`,async()=>{
  const trace=[],race={calls:[],writes:[]};
  const client=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  // Транспорт не удерживаем: ждём завершения настоящего Confirm в getAPI.
  if(move){race.enter=()=>{};race.reply=Promise.resolve();}
  const api=client.browser.ewsReader,calls=[];
  const pending=move?'personalDeletePending':'personalEditPending',confirm=move?'personalDeleteConfirm':'personalSubjectConfirm';
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{calls.push([name,...args]);return run(...args);};
  }
  const empty=holdFirst(api,pending),reply=holdFirst(api,confirm);
  const s=await openPage(client,trace,key),{e}=s;
  assert.deepEqual(s.requests,inspection);assert.deepEqual(s.recovery,[]);calls.length=0;
  if(move){e.pNewSubject.value=before;e.pNewSubject.oninput();}
  e.pBody.value='Отдельный текст';e.pLocation.value='Черновик места';
  const prefix=move?'pPending':'pEditPending';
  const list=e[prefix+'List'],choice=e[prefix+'Choice'],status=e[prefix+'Status'];
  const notice=move?'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.';
  const state=()=>({text:status.textContent,disabled:list.disabled,options:choice.children.length});
  const invalid={text:notice,disabled:false,options:0};
  const expected=[[pending,key]],revision=s.view().revision;
  const original=race.calls.slice(),initial=race.bytes();
  assert.equal(list.disabled,false);
  const old=list.onclick,loading=old();
  try{
    await empty.wait(loading);
    assert.deepEqual(structuredClone(await s.recovery[0].result),{owner,items:[]});
    assert.deepEqual(calls,expected);assert.deepEqual(race.calls,original);
    assert.deepEqual(race.bytes(),initial);assert.deepEqual(race.writes,[]);
    if(move)await placeClick(e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
    else await s.button('Подготовить сохранение')();
    expected.push(move?['personalDeleteStage',key,id,revision]:['personalSubjectStage',key,id,before,after,revision]);
    assert.deepEqual(calls,expected);
    const strict=race.calls.slice(original.length),[token]=move?s.deleteTokens:s.tokens;
    assert.match(token,/^personal-edit:/);assert.deepEqual(strict.map(r=>r.op),inspection);
    assert.ok(strict.every(r=>r.key===key&&r.xml.includes(':EffectiveRights"')));
    assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);
    const save=move?placeClick(e.pBrowse,'Переместить в «Удалённые»'):s.button('Сохранить');
    const saving=save();expected.push([confirm,token]);
    try{
      await reply.wait(saving);
      assert.deepEqual(calls,expected);assert.equal(s.posts.length,1);
      const io=s.io();assert.equal(list.disabled,true,'List во время Confirm');
      await old();await list.onclick();
      assert.deepEqual(calls,expected);assert.deepEqual(s.io(),io);
    }finally{reply.release();await saving;}
    assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    const {op,xml,log}=move?{op:'DeleteItem',xml:race.xml('v'),log:{version:1,owner:hash(key),entries:{...other,
      [alias]:{state:'pending',at:now,personalOp:'delete',item:id,ck:'v',target:hash('MoveToDeletedItems')}}}}:s.expected;
    const saved=race.bytes();assert.deepEqual(JSON.parse(saved[0]),log);assert.deepEqual(saved[1],initial[1]);
    function unchanged(){
      assert.deepEqual(calls,expected);assert.deepEqual(s.editCalls,[[confirm,token]]);
      assert.deepEqual(race.calls,[...original,...strict,...strict,{key,op,xml}]);
      assert.deepEqual(s.posts,[{op,xml,log}]);assert.deepEqual(race.writes,[{path:race.paths[0],log}]);
      assert.deepEqual(race.bytes(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
      assert.deepEqual([e.pSubject.value,e.pBody.value,e.pLocation.value],['Черновик создания','Отдельный текст','Черновик места']);
    }
    function populated(){
      assert.match(status.textContent,move?/^Неподтверждённых перемещений: 1\./:/^Неподтверждённых изменений: 1\./);
      assert.equal(list.disabled,false);assert.equal(choice.disabled,false);
      assert.deepEqual(choice.children.map(n=>n.value),['','1']);
      assert.match(choice.children[1].textContent,move?/^1\. \d/:/^1\. Тема — /);
      unchanged();
    }
    async function reload(){
      assert.equal(list.disabled,false);const reads=s.journalReads();
      await list.onclick();expected.push([pending,key]);
      assert.equal(s.journalReads(),reads+1);
      assert.deepEqual(structuredClone(await s.recovery.at(-1).result),{owner,items:[move?{id,at:now}:{id,at:now,field:'subject'}]});
      populated();
    }
    unchanged();const completed=state();
    if(late){
      assert.deepEqual(completed,invalid);
      await reload();const fresh=state(),label=choice.children[1].textContent;
      empty.release();await loading;populated();
      assert.deepEqual(state(),fresh);assert.equal(choice.children[1].textContent,label);
      await reload();
    }else{
      empty.release();await loading;unchanged();const delivered=state();
      await reload();await reload();
      assert.deepEqual({completed,delivered},{completed:invalid,delivered:invalid});
    }
  }finally{empty.release();reply.release();await loading;}
});
