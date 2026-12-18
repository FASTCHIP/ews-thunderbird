'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const {randomUUID}=require('node:crypto');

// В транспорте хоста есть отдельные эталоны details и time. Объединяем только
// поля этих запросов, не используя сборщик schedule из проверяемого кода.
function combined(details,time){
  const fields=time.match(/<t:Updates>(.*?)<\/t:Updates>/)[1];
  return details.replace('</t:Updates>',fields+'</t:Updates>');
}
const filename='tests/personal-edit-card-runtime.test.cjs';
const source=readFileSync(filename,'utf8'),branch='else if(xml===timePost.xml){';
assert.equal(source.split(branch).length,2,'Изменился синтетический транспорт');
// Добавляем в памяти только обработку точного совмещённого XML. Ответ, разрыв,
// журнал, страница и getAPI остаются штатными; чужие тесты не регистрируем.
const transport=source.replace(branch,`else if(xml===combined(detailsPost(office).xml,timePost.xml)){
  Object.assign(event,{ck:'v2',subject:after,location:office,start:movedStart,end:movedEnd});
} else if(xml===combined(Ews.wrap(update),timePost.xml)){
  Object.assign(event,{ck:'v2',subject:after,start:movedStart,end:movedEnd});
} else if([office,''].some(place=>xml===combined(locationPost(place).xml,timePost.xml))){
  const location=xml===combined(locationPost('').xml,timePost.xml)?'':office;
  Object.assign(event,{ck:'v2',location,start:movedStart,end:movedEnd});
} ${branch}`);
// Вместо неполного ручного списка хоста связываем узлы секции по разметке.
// Динамические кнопки и обзор добавляет сама страница.
function browseTree(html,e,element){
  const body=html.match(/<section id="pBrowse"[^>]*>([\s\S]*?)<\/section>/)[1];
  const stack=[e.pBrowse];
  for(const [markup,closing,tag] of body.matchAll(/<(\/?)(\w+)\b[^>]*>/g)){
    if(closing){assert.equal(stack.pop().tag,tag);continue;}
    const id=markup.match(/\bid="([^"]+)"/)?.[1],node=id?e[id]:element(tag);
    if(tag==='button')node.type=markup.match(/\btype="([^"]+)"/)?.[1];
    stack.at(-1).append(node);
    if(tag!=='input'&&tag!=='br')stack.push(node);
  }
  assert.equal(stack.length,1);
  const contains=(root,node)=>root===node||root.children.some(c=>contains(c,node));
  for(const box of [e.pBrowse,...e.pBrowse.children.filter(n=>n.tag==='fieldset')])
    box.contains=node=>contains(box,node);
  for(const id of ['pSubjectDraft','pLocationDraft','pTimeDraft','pList','pOpen','pCandidate'])
    assert.ok(e.pBrowse.contains(e[id]),id);
}
const tree=transport.replace(/  e\.pBrowse\.append\(e\.pDetail,[\s\S]*?(?=  e\.pAttachments\.querySelector)/,'  browseTree(html,e,element);\n');
assert.notEqual(tree,transport);
const host=compileFunction(tree+'\nreturn {boot,openPage,personalTab,hash,alias,now,other};',
  ['require','combined','browseTree'],{filename})(name=>name==='node:test'?()=>{}:require(name),combined,browseTree);
const owner='a@example.invalid',zone='Eastern Standard Time',subject='Новая & тема',location='Офис & холл';
const start='2030-07-04T09:15:00.000Z',end='2030-07-04T10:45:00.000Z';
const stage='personalScheduleStage',confirm='personalScheduleConfirm',reconcile='personalScheduleReconcile';
const prepare='Подготовить изменения темы, места и времени',save='Сохранить тему, место и время';
const draft={pSubject:'Черновик создания',pLocation:'Другое место',pBody:'Отдельный\nтекст',
  pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00',pBusy:'Tentative'};
const edits={pNewSubject:subject,pNewLocation:location,pNewStart:'2030-07-04T05:15',pNewEnd:'2030-07-04T06:45'};
function retained(e,values=draft){
  for(const [name,value] of Object.entries(values))assert.equal(e[name].value,value,name);
}
function boot(mode,version,restore,race){
  const trace=[],calls=[],client=host.boot(mode,trace,version,restore,race),api=client.browser.ewsReader;
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{
      const call={name,args};calls.push(call);return call.result=run(...args);
    };
  }
  return {client,trace,calls,history:()=>calls.map(c=>[c.name,...c.args])};
}
async function open(mode,version='162.0',race,creation=draft,fields=edits){
  const {client,trace,calls,history}=boot(mode,version,{event:{zone}},race);
  const s=await host.openPage(client,trace,'a'),{e,wire}=s,box=e.pTimeDraft;
  assert.deepEqual(s.requests,['GetFolder','GetFolder','GetItem']);
  calls.length=0;
  for(const [name,value] of Object.entries(creation))e[name].value=value;
  for(const [name,value] of Object.entries(fields)){e[name].value=value;e[name].oninput();}
  const args=['a','one','Старая','Зал','2030-03-04T10:00:00Z','2030-03-04T11:00:00Z',zone,
    fields.pNewSubject,fields.pNewLocation,fields.pNewStart,fields.pNewEnd,s.view().revision];
  const buttons=text=>box.children.filter(n=>!n.hidden&&n.tag==='button'&&n.textContent===text);
  function action(text){
    assert.ok(!box.hidden&&!box.disabled);assert.equal(buttons(text).length,1,text);
    const [b]=buttons(text);assert.ok(!b.disabled);assert.equal(b.type,'button');
    assert.equal(b['aria-describedby'],'pScheduleReview');assert.equal(typeof b.onclick,'function');return b.onclick;
  }
  const W=s.controller.W,strict=[{op:'GetFolder',xml:W.personalModifyFolderRequest('')},
    {op:'GetFolder',xml:W.personalModifyFolderRequest(owner)},{op:'GetItem',xml:W.personalModifyRequest('one')}];
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  for(const field of ['StartTimeZone','EndTimeZone'])assert.ok(strict[2].xml.includes(`calendar:${field}"`));
  const initial=s.snapshot();
  async function review(){
    const n=wire.length,i=calls.length;
    await action(prepare)();
    assert.deepEqual(history().slice(i),[[stage,...args]]);assert.deepEqual(wire.slice(n),strict);
    const {token}=await calls[i].result;assert.match(token,/^personal-edit:/);
    assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.controller.personalEdits.get(token)?.field,'schedule');
    assert.deepEqual(s.snapshot(),initial);assert.deepEqual(trace,[]);assert.deepEqual(s.posts,[]);
    retained(e,{...creation,...edits});
    return {token,back:action('Назад'),click:action(save)};
  }
  assert.deepEqual(history(),[]);assert.equal(buttons(save).length,0);
  return {s,calls,history,buttons,action,review,strict,initial,args};
}

const blank={pSubject:'',pLocation:'',pBody:'',pBusy:'Busy'};
async function switchPage(t,creation=blank,calendar){
  const race={calls:[],writes:[],calendar},page=await open('успех','162.0',race,creation);
  const {s,initial}=page,{e}=s,bytes=race.bytes();
  t.after(()=>{
    assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);
    assert.deepEqual(race.bytes(),bytes);assert.deepEqual(s.snapshot(),initial);
    assert.ok(race.calls.every(r=>['GetFolder','GetItem'].includes(r.op)));
  });
  async function change(key){
    assert.ok(!e.owner.disabled);e.owner.value=key;await e.owner.onchange();
  }
  return {...page,e,race,change};
}

for(const creation of [blank,draft])for(const staged of [false,true])
test(`Без согласия остаётся ${staged?'обзор':'ввод'} в А: ${creation===blank?'без черновика создания':'отдельный черновик создания'}`,async t=>{
  const {s,e,change,review,history}=await switchPage(t,creation);
  const current=staged?await review():null,prior=history();
  const summary=()=>e.pTimeDraft.children.find(n=>n.id==='pScheduleReview'&&!n.hidden)?.textContent;
  const text=summary();if(staged)assert.match(text,/Обзор изменений.*a@example.invalid/);
  function state(){
    return {ящик:e.owner.value,карточка:!e.pDetail.hidden,обзор:summary(),
      поля:Object.keys(edits).map(k=>e[k].value),токены:[...s.controller.personalEdits.keys()]};
  }
  const expected={ящик:'a',карточка:true,обзор:text,поля:Object.values(edits),токены:staged?[current.token]:[]};
  assert.deepEqual(state(),expected);await change('b');
  assert.deepEqual(state(),expected,'До согласия нельзя сбрасывать карточку А');
  assert.deepEqual(history(),prior);retained(e,creation);
  assert.ok(!e.switchNotice.hidden&&!e.switchStay.disabled);
  if(staged){await current.click();assert.deepEqual(state(),expected);assert.deepEqual(history(),prior);}
  await e.switchStay.onclick();assert.deepEqual(state(),expected);assert.deepEqual(history(),prior);
  assert.equal(e.switchNotice.hidden,true);
});

test('Согласие относится к показанному запросу и исходным полям карточки',async t=>{
  const {e,change,history}=await switchPage(t);
  for(const alter of [()=>{e.switchText.textContent='Другое действие';},()=>{e.pNewEnd.value='2030-07-04T07:00';}]){
    await change('b');assert.equal(e.switchNotice.hidden,false);
    const saved=e.switchConfirm.onclick;alter();await saved();
    assert.deepEqual(history(),[]);assert.equal(e.owner.value,'a');assert.equal(e.pDetail.hidden,false);
    assert.equal(e.pNewSubject.value,subject);await e.switchStay.onclick();
  }
  await e.tabNew.onclick();assert.equal(e.switchNotice.hidden,false);
  assert.match(e.switchText.textContent,/вкладки/);await e.switchConfirm.onclick();
  assert.equal(e.pDetail.hidden,true);assert.equal(e.newForm.hidden,false);assert.deepEqual(history(),[]);
});

test('Предупреждение отличает потерю обзора от сохранения черновика создания',async t=>{
  const {e,change,review}=await switchPage(t,draft);
  await review();await change('b');assert.equal(e.switchNotice.hidden,false);
  const message=e.switchText.textContent+' '+e.switchConfirm.textContent;
  assert.match(message,/черновик/i);assert.match(message,/обзор|карточк|тем[ыау].*мест.*врем/i);
  assert.match(message,/потер|отброс|сбро|утрат|не сохран/i);
});

test('А → Б → А: повтор после ошибки inspect, тот же ID, старое подтверждение не действует',async t=>{
  let refuse=false;
  const calendar={getProperty(name){
    if(refuse&&name==='refreshInterval')throw Error('Ошибка чтения календаря Б');
    return false;
  }};
  const {s,e,race,change,review,args,history,calls,buttons}=await switchPage(t,draft,calendar);
  const {token,click}=await review(),io=s.io();
  const expected=[[stage,...args]];
  async function ask(){
    await change('b');assert.equal(e.owner.value,'a');assert.deepEqual(history(),expected);
    assert.ok(!e.switchNotice.hidden&&!e.switchConfirm.disabled);return e.switchConfirm.onclick;
  }
  const failed=await ask();refuse=true;await failed();refuse=false;
  expected.push(['inspect']);assert.deepEqual(history(),expected);
  assert.equal(e.status.textContent,'Ошибка чтения календаря Б');assert.equal(e.owner.value,'a');
  assert.equal(e.switchNotice.hidden,true);assert.equal(buttons(save)[0]?.onclick,click);
  retained(e,{...draft,...edits});assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
  const retry=await ask();await failed();assert.deepEqual(history(),expected);
  await retry();expected.push(['inspect'],['personalScheduleDiscard',token]);
  assert.deepEqual(history(),expected);assert.equal(await calls.at(-1).result,true);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.io(),io);
  await assert.rejects(s.api[confirm](token),{code:'PreviewExpired'});assert.deepEqual(s.io(),io);
  for(const key of ['b','a']){
    if(key==='a'){await change(key);expected.push(['inspect']);}
    assert.equal(e.owner.value,key);assert.ok(!e.pBrowse.hidden&&e.pDetail.hidden);
    assert.equal(e.pCandidate.value,'');assert.equal(buttons(save).length,0);
    const form=key==='a'?draft:blank;retained(e,form);
    const n=race.calls.length;
    assert.ok(!e.pList.disabled);await e.pList.onclick();
    assert.ok(e.pCandidate.children.some(n=>n.value==='one'));
    e.pCandidate.value='one';await e.pCandidate.onchange();
    assert.ok(!e.pOpen.disabled);await e.pOpen.onclick();
    expected.push(['personalList',key,true],['personalInspect',key,'one']);
    assert.deepEqual(race.calls.slice(n).map(r=>[r.key,r.op]),[[key,'GetFolder'],[key,'GetFolder'],[key,'GetItem']]);
    const mark=s.io();await click();assert.deepEqual(history(),expected);assert.deepEqual(s.io(),mark);
    assert.equal(e.owner.value,key);assert.equal(e.pDetail.hidden,false);
    assert.ok(e.pDetail.textContent.includes(key+'@example.invalid'));
    retained(e,{...form,pNewSubject:'Старая',pNewLocation:'Зал',pNewStart:'2030-03-04T05:00',pNewEnd:'2030-03-04T06:00'});
    assert.equal(buttons(save).length,0);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(e.pTimeDraft.children.filter(n=>!n.hidden&&n.id==='pScheduleReview').map(n=>n.textContent),['']);
  }
});

test('Остаться в А: исходный обзор подтверждается один раз, создание отдельно',async()=>{
  const race={calls:[],writes:[]},{s,review,args,history}=await open('успех','162.0',race);
  const {e}=s,{token,click}=await review();
  e.owner.value='b';await e.owner.onchange();assert.equal(e.switchNotice.hidden,false);
  await e.switchStay.onclick();assert.equal(e.owner.value,'a');
  await click();await click();assert.deepEqual(history(),[[stage,...args],[confirm,token]]);
  assert.deepEqual(race.calls.filter(r=>r.op==='UpdateItem'),[
    {key:'a',op:'UpdateItem',xml:combined(s.detailsPost(location).xml,s.timePost.xml)}]);
  assert.match(e.pBrowseStatus.textContent,/Тема, место и время сохранены и проверены/);
  assert.deepEqual(s.intentCounts(),[0,0]);retained(e);
});

test('Назад: старый Confirm не действует и после нового обзора',async()=>{
  const {s,review,history,args,initial}=await open('успех');
  const old=await review(),io=s.io();await old.back();await old.click();
  await assert.rejects(s.api[confirm](old.token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);retained(s.e,{...draft,...edits});
  const current=await review(),mark=s.io();assert.notEqual(current.token,old.token);
  await old.click();await assert.rejects(s.api[confirm](old.token),{code:'PreviewExpired'});
  assert.deepEqual(history(),[[stage,...args],['personalScheduleDiscard',old.token],[stage,...args]]);
  assert.deepEqual(s.io(),mark);assert.deepEqual(s.intentCounts(),[0,1]);assert.ok(s.controller.personalEdits.has(current.token));
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot(),initial);retained(s.e,{...draft,...edits});
});

for(const [label,title,place] of [['с новой темой',subject,'Зал'],['с очисткой места','Старая','']])
for(const applied of [false,true])
test(`Перезапуск без кэша: перенос ${label}, ${applied?'после':'до'} применения`,async t=>{
  // Только сохранённый журнал и ответ сервера, без подготовки и подтверждения.
  const target=host.hash(JSON.stringify([title,place,zone,start,end]));
  const bytes=Buffer.from(JSON.stringify({version:1,owner:host.hash('a'),entries:{...host.other,
    [host.alias]:{state:'pending',at:host.now,personalOp:'schedulePair',item:'one',ck:'v',target}}}));
  const event=applied?{ck:'v2',subject:title,location:place,zone,
    start:start.replace('.000Z','Z'),end:end.replace('.000Z','+00:00')}:
    {ck:'v',subject:'Старая',location:'Зал',zone};
  await recoverPair(t,{bytes,event},applied);
});

async function recoverPair(t,{bytes,event},applied){
  const race={calls:[],writes:[]},refresh=[];
  const {client:s,trace,calls,history}=boot('перезапуск','162.0',{bytes,event,noRow:true},race);
  s.controller.h.refresh=(...args)=>refresh.push(args);
  assert.equal(s.row,undefined);
  t.after(()=>{
    assert.deepEqual(s.snapshot(),{bytes,event});assert.deepEqual(race.writes,[]);
    assert.deepEqual(s.posts,[]);assert.deepEqual(refresh,[]);assert.deepEqual(trace,[]);
    assert.deepEqual(s.intentCounts(),[0,0]);
  });
  const e=await host.personalTab(s,trace,'a');
  const {pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:check,pEditPendingStatus:status}=e;
  // Штатный inspect читает сводку обоих ящиков, но не запускает восстановление.
  assert.deepEqual(history(),[['inspect'],['inspect']]);
  assert.equal(s.journalReads(),race.paths.length);assert.deepEqual(s.wire,[]);
  assert.ok(!e.pEditRecovery.hidden&&!list.hidden&&!list.disabled&&check.disabled);
  assert.ok(!e.pRecovery.hidden&&!e.pPendingList.disabled);
  const expected=history();
  await e.pPendingList.onclick();expected.push(['personalDeletePending','a']);
  assert.deepEqual(history(),expected);
  assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,items:[]});
  assert.deepEqual(e.pPendingChoice.children,[]);assert.ok(e.pPendingCheck.disabled);
  await list.onclick();expected.push(['personalEditPending','a']);
  assert.deepEqual(history(),expected);assert.deepEqual(s.wire,[]);
  assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,items:[{id:'one',at:host.now,field:'schedulePair'}]});
  assert.equal(choice.children.length,2);assert.ok(!choice.hidden&&!choice.disabled&&check.disabled);
  const option=choice.children[1];assert.match(option.textContent,/^1\. Время и тема или место — /);
  choice.value=option.value;await choice.onchange();
  assert.deepEqual(history(),expected);assert.deepEqual(s.wire,[]);assert.ok(!check.hidden&&!check.disabled);
  const W=s.controller.W,strict=[{op:'GetFolder',xml:W.personalModifyFolderRequest('')},
    {op:'GetFolder',xml:W.personalModifyFolderRequest(owner)},{op:'GetItem',xml:W.personalModifyRequest('one')}];
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  for(const field of ['StartTimeZone','EndTimeZone'])assert.ok(strict[2].xml.includes(`calendar:${field}"`));
  await check.onclick();expected.push(['personalSchedulePairReconcile','a','one']);
  assert.deepEqual(history(),expected);assert.deepEqual(s.wire,strict);
  assert.deepEqual(race.calls,strict.map(request=>({key:'a',...request})));
  assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,state:applied?'target-present':'unchanged',verified:false});
  assert.equal(status.hidden,false);assert.equal(status.textContent,
    (applied?'Итоговые значения совпадают с запрошенными.':'Исходное событие не изменилось.')+
    ' Изменение не подтверждено. Повторной записи не было.');
}

for(const [label,title,place] of [['новая тема',subject,'Зал'],['новое место','Старая',location],['очистка места','Старая','']])
for(const mode of ['успех','разрыв до применения','разрыв после применения'])
test(`Перенос и ${label}: двойной клик, ${mode}`,async t=>{
  const race={calls:[],writes:[]},fields={...edits,pNewSubject:title,pNewLocation:place};
  const {s,calls,history,buttons,action,strict,initial,args}=await open(mode,'162.0',race,draft,fields);
  if(place===''){
    const {pClearLocation:clear,pNewLocation:input}=s.e;
    assert.ok(!clear.disabled&&!clear.hidden);clear.checked=true;await clear.onchange();
    assert.ok(input.disabled);
  }
  const topic=title===subject,button=topic?'Сохранить время и тему':'Сохранить время и место';
  const mark=s.wire.length,stageCall=['personalSchedulePairStage',...args];
  assert.equal(buttons(button).length,0);
  await action(prepare)();
  assert.deepEqual(history(),[stageCall]);assert.deepEqual(s.wire.slice(mark),strict);
  const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
  assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
  assert.equal(s.controller.personalEdits.get(token).field,'schedulePair');
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(race.writes,[]);
  assert.deepEqual(s.trace,[]);assert.deepEqual(s.posts,[]);retained(s.e,{...draft,...fields});
  assert.equal(buttons(save).length,0);
  const click=action(button);
  await Promise.all([click(),click()]);await click();
  assert.deepEqual(history(),[stageCall,['personalSchedulePairConfirm',token]]);
  assert.deepEqual(s.intentCounts(),[0,0]);retained(s.e);

  const op='UpdateItem',text=topic?s.detailsPost('').xml.replace(/<t:DeleteItemField>.*?<\/t:DeleteItemField>/,''):s.locationPost(place).xml;
  const xml=combined(text,s.timePost.xml);
  assert.match(xml,/<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">/);
  assert.doesNotMatch(xml,topic?/calendar:Location/:/item:Subject/);
  if(!place)assert.match(xml,/<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"\/><\/t:DeleteItemField>/);
  const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{state:'pending',at:host.now,
    personalOp:'schedulePair',item:'one',ck:'v',target:host.hash(JSON.stringify([title,place,zone,start,end]))}}};
  const [path]=race.paths,lost=mode!=='успех',applied=mode!=='разрыв до применения';
  assert.deepEqual(s.posts,[{op,xml,log}]);
  assert.deepEqual(race.calls.filter(r=>r.op===op),[{key:'a',op,xml}]);
  assert.deepEqual(s.wire.slice(mark),[...strict,...strict,{op,xml},...(lost?[]:[strict[2]])]);
  const after={subject:title,location:place,start,end};
  assert.deepEqual(s.event,applied?{ck:'v2',zone,...after}:initial.event);
  if(lost){
    await assert.rejects(calls[1].result,{code:'Uncertain'});
    assert.match(s.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(s.trace,['резерв',op,'неизвестно']);
    assert.deepEqual(race.writes,[{path,log}]);
    const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
    await recoverPair(t,saved,applied);
  }else{
    const before={subject:'Старая',location:'Зал',start:'2030-03-04T10:00:00.000Z',end:'2030-03-04T11:00:00.000Z'};
    assert.deepEqual(structuredClone(await calls[1].result),{owner,zoneId:zone,before,after,verified:true});
    assert.match(s.e.pBrowseStatus.textContent,topic?/Время и тема сохранены и проверены/:/Время и место сохранены и проверены/);
    assert.deepEqual(s.trace,['резерв',op,'разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(race.writes,[{path,log},{path,log:JSON.parse(initial.bytes)}]);
    assert.deepEqual(await s.journal(),host.other);
  }
});

async function recover(saved,strict,unchanged){
  const {client:s,trace,calls,history}=boot('перезапуск','162.0',{...saved,noRow:true});
  assert.equal(s.row,undefined);assert.deepEqual(s.snapshot(),saved);
  const e=await host.personalTab(s,trace,'a');calls.length=0;
  const {pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:check,pEditPendingStatus:status}=e;
  assert.ok(!e.pEditRecovery.hidden&&!list.hidden&&!list.disabled);await list.onclick();
  assert.deepEqual(history(),[['personalEditPending','a']]);
  assert.deepEqual(structuredClone(await calls[0].result),{owner,items:[{id:'one',at:host.now,field:'schedule'}]});
  assert.equal(choice.children.length,2);assert.ok(!choice.disabled&&!choice.hidden&&check.disabled);
  const option=choice.children[1];assert.match(option.textContent,/^1\. Тема, место и время — /);
  choice.value=option.value;await choice.onchange();
  assert.deepEqual(s.wire,[]);assert.deepEqual(s.snapshot(),saved);assert.ok(!check.hidden&&!check.disabled);
  await check.onclick();
  assert.deepEqual(history(),[['personalEditPending','a'],[reconcile,'a','one']]);
  assert.equal(saved.event.ck,unchanged?'v':'v2');
  assert.deepEqual(structuredClone(await calls[1].result),{owner,state:unchanged?'unchanged':'target-present',verified:false});
  assert.equal(status.hidden,false);assert.equal(status.textContent,
    (unchanged?'Исходное событие не изменилось.':'Тема, место и время совпадают с запрошенными.')+
    ' Изменение не подтверждено. Повторной записи не было.');
  assert.deepEqual(s.wire,strict);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
}

for(const mode of ['успех','другая тема','разрыв до применения','разрыв после применения'])test('Двойной клик, один UpdateItem через DST: '+mode,async()=>{
  const {s,review,history,calls,args,strict,initial}=await open(mode),{token,click}=await review();
  const mark=s.wire.length,lost=mode.startsWith('разрыв'),unchanged=mode==='разрыв до применения';
  await Promise.all([click(),click()]);await click();
  assert.deepEqual(history(),[[stage,...args],[confirm,token]]);assert.deepEqual(s.intentCounts(),[0,0]);
  const io=s.io();await assert.rejects(s.api[confirm](token),{code:'PreviewExpired'});assert.deepEqual(s.io(),io);
  retained(s.e);
  const xml=combined(s.detailsPost(location).xml,s.timePost.xml),op='UpdateItem';
  assert.match(xml,/<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">/);
  const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{state:'pending',at:host.now,
    personalOp:'schedule',item:'one',ck:'v',target:host.hash(JSON.stringify([subject,location,zone,start,end]))}}};
  assert.deepEqual(s.posts,[{op,xml,log}]);
  assert.deepEqual(s.wire.slice(mark),[...strict,{op,xml},...(lost?[]:[strict[2]])]);
  assert.deepEqual(s.event,unchanged?initial.event:{ck:'v2',subject,location,zone,start,end});
  const trace=['резерв',op,...(lost?[]:['разбор UpdateItem','GetItem','разбор GetItem'])];
  if(mode==='успех'){
    assert.equal((await calls[1].result).verified,true);
    assert.match(s.e.pBrowseStatus.textContent,/Тема, место и время сохранены и проверены/);
    assert.deepEqual(s.trace,[...trace,'освобождение']);assert.deepEqual(await s.journal(),host.other);
  }else{
    await assert.rejects(calls[1].result,{code:'Uncertain'});
    assert.match(s.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(s.trace,[...trace,'неизвестно']);
    const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
    if(lost)await recover(saved,strict,unchanged);
  }
});

for(const [index,right] of [[0,'Read'],[1,'Modify'],[2,'Modify'],[2,'CK']])
test(`После обзора: ${right}, запрос ${index+1} — без записи`,async()=>{
  const {s,review,history,calls,args,strict}=await open('отказ'),{token,click}=await review();
  if(right==='CK')s.event.ck='v2';else s.denied.set(strict[index].xml,right);
  const initial=s.snapshot(),mark=s.wire.length;await click();
  assert.deepEqual(history(),[[stage,...args],[confirm,token]]);
  if(right==='CK')await assert.rejects(calls[1].result,{code:'Stale'});else await assert.rejects(calls[1].result);
  assert.deepEqual(s.wire.slice(mark),strict.slice(0,index+1));assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot(),initial);retained(s.e);
  if(right==='CK'){
    assert.equal(s.e.pBrowseStatus.textContent,'Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.');
    assert.deepEqual(s.trace,[]);
  }else{
    assert.match(s.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.deepEqual(s.trace,['неизвестно']);
  }
});

for(const version of ['163.0','164.0'])test(`TB ${version}: Confirm и Reconcile запрещены до чтений`,async()=>{
  const {s,buttons,history,initial,args}=await open('просмотр',version),io=s.io();
  for(const text of [prepare,save,'Назад'])assert.equal(buttons(text).length,0);
  assert.equal(s.e.pEditRecovery.hidden,true);
  for(const [method,params] of [[stage,args],[confirm,[`personal-edit:${randomUUID()}:1`]],[reconcile,['a','one']]]){
    assert.equal(typeof s.api[method],'function',method);
    await assert.rejects(s.api[method](...params),{code:'BETA_READONLY'});
  }
  assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(history(),[]);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);retained(s.e,{...draft,...edits});
});

async function navigation(action){
  const page=await open('успех'),{s,review,args,history,initial}=page,{e}=s;
  const {token,click}=await review(),mark=s.wire.length,seq=s.controller.personalEditSeq;
  const counters=()=>[...s.io(),s.journalReads(),s.wire.length],baseline=counters();
  const summary=()=>e.pTimeDraft.children.find(n=>n.id==='pScheduleReview'&&!n.hidden)?.textContent;
  const text=summary(),detail=e.pDetail.textContent;
  assert.match(text,/Обзор изменений.*a@example.invalid/);
  const controls=id=>e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).filter(n=>!n.hidden&&n.id===id);
  function button(id){
    const found=controls(id);assert.equal(found.length,1,id);
    const [b]=found;assert.equal(b.type,'button');assert.ok(!b.disabled);return b.onclick;
  }
  function closed(){
    for(const id of ['pDescriptionStay','pDescriptionDrop'])assert.equal(controls(id).length,0,id);
  }
  function intact(){
    assert.deepEqual(history(),[[stage,...args]]);assert.deepEqual(counters(),baseline);
    assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.controller.personalEditSeq,seq);
    assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
    assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
    retained(e,{...draft,...edits,pSearch:'',pCandidate:'one'});
    assert.equal(e.pDetail.hidden,false);assert.equal(e.pDetail.textContent,detail);
    assert.equal(e.pTimeDraft.hidden,false);assert.equal(summary(),text);
  }
  intact();closed();assert.ok(!e[action].disabled);
  if(action==='pSearch'){e.pSearch.value='Нет совпадения';await e.pSearch.oninput();}
  else if(action==='pCandidate'){e.pCandidate.value='';await e.pCandidate.onchange();}
  else await e[action].onclick();
  intact();button('pDescriptionStay');button('pDescriptionDrop');
  assert.equal(page.buttons(save)[0].disabled,true);
  await click();intact();
  return {...page,token,click,mark,baseline,counters,closed,intact,
    stay:button('pDescriptionStay'),drop:button('pDescriptionDrop')};
}

for(const action of ['pSearch','pCandidate','pList','pOpen'])
test(`Обзор тройки → ${action} → Остаться: один Save исходного обзора`,async()=>{
  const {s,stay,closed,intact,buttons,history,args,token,calls,strict,mark}=await navigation(action);
  await stay();closed();intact();
  const current=buttons(save);assert.equal(current.length,1);
  assert.ok(!s.e.pTimeDraft.disabled&&!current[0].disabled);await current[0].onclick();
  assert.deepEqual(history(),[[stage,...args],[confirm,token]]);assert.equal((await calls[1].result).verified,true);
  assert.deepEqual(s.intentCounts(),[0,0]);retained(s.e);
  const op='UpdateItem',xml=combined(s.detailsPost(location).xml,s.timePost.xml);
  const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{state:'pending',at:host.now,
    personalOp:'schedule',item:'one',ck:'v',target:host.hash(JSON.stringify([subject,location,zone,start,end]))}}};
  assert.deepEqual(s.posts,[{op,xml,log}]);assert.deepEqual(s.wire.slice(mark),[...strict,{op,xml},strict[2]]);
  assert.deepEqual(s.event,{ck:'v2',subject,location,zone,start,end});
  assert.deepEqual(s.trace,['резерв',op,'разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
  assert.deepEqual(await s.journal(),host.other);
  assert.match(s.e.pBrowseStatus.textContent,/Тема, место и время сохранены и проверены/);
});

test('Обзор тройки → обновить список → Отбросить: отзыв исходного токена без записи',async()=>{
  const {s,drop,closed,click,token,history,args,calls,counters,baseline,initial,buttons}=await navigation('pList');
  await drop();closed();
  const expected=[[stage,...args],['personalScheduleDiscard',token],['personalList','a',true]];
  assert.deepEqual(history(),expected);assert.equal(await calls[1].result,true);
  assert.equal(s.e.pDetail.hidden,true);assert.equal(s.e.pCandidate.value,'');
  assert.ok(s.e.pCandidate.children.some(n=>n.value==='one'));assert.equal(buttons(save).length,0);
  assert.deepEqual(s.intentCounts(),[0,0]);retained(s.e);
  await click();assert.deepEqual(history(),expected);assert.deepEqual(counters(),baseline);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
  assert.deepEqual(s.snapshot(),initial);retained(s.e);
});

for(const [label,title,place] of [['новая тема',subject,'Зал'],['очистка места','Старая','']]){
  const button=place?'Сохранить время и тему':'Сохранить время и место';
  const fields={...edits,pNewSubject:title,pNewLocation:place};
  async function askPair(calendar){
    const race={calls:[],writes:[],calendar};
    const page=await open('успех','162.0',race,draft,fields);
    const {s,calls,history,action,args,strict,initial}=page,{e}=s,bytes=race.bytes();
    const opening=s.wire.slice(),expected=[['personalSchedulePairStage',...args]];
    if(!place){
      assert.ok(!e.pClearLocation.disabled&&!e.pClearLocation.hidden);
      e.pClearLocation.checked=true;await e.pClearLocation.onchange();
    }
    await action(prepare)();assert.deepEqual(history(),expected);
    const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
    const click=action(button),io=s.io(),wire=[...opening,...strict];
    const summary=()=>e.pTimeDraft.children.find(n=>n.id==='pScheduleReview'&&!n.hidden)?.textContent;
    const text=summary();assert.match(text,/Обзор изменений.*a@example\.invalid/);
    function unchanged(){
      assert.deepEqual(history(),expected);assert.deepEqual(s.wire,wire);
      assert.deepEqual(s.snapshot(),initial);assert.deepEqual(race.bytes(),bytes);
      assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);assert.deepEqual(s.trace,[]);
    }
    function intact(){
      unchanged();assert.deepEqual(s.io(),io);assert.equal(e.owner.value,'a');
      assert.deepEqual(race.calls,wire.map(r=>({key:'a',...r})));
      assert.ok(!e.pDetail.hidden&&!e.pTimeDraft.hidden);assert.equal(summary(),text);
      retained(e,{...draft,...fields});assert.equal(!!e.pClearLocation.checked,!place);
      assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
      assert.equal(s.controller.personalEdits.get(token).field,'schedulePair');
      assert.deepEqual(s.intentCounts(),[0,1]);
    }
    async function change(key){
      assert.ok(!e.owner.disabled);e.owner.value=key;await e.owner.onchange();
    }
    async function ask(){
      await change('b');assert.equal(e.switchNotice.hidden,false);
      for(const b of [e.switchStay,e.switchConfirm])assert.ok(!b.hidden&&!b.disabled&&typeof b.onclick==='function');
      intact();await click();intact();assert.equal(e.switchNotice.hidden,false);
      return e.switchConfirm.onclick;
    }
    intact();const consent=await ask();
    return {...page,e,race,token,click,expected,wire,opening,summary,unchanged,intact,change,ask,consent};
  }

  test(`Перенос и ${label} → Б → Остаться: только явный Save в А исходным токеном`,async()=>{
    const {s,e,race,token,click,expected,wire,intact,action,history,calls,strict,initial}=await askPair();
    await e.switchStay.onclick();assert.equal(e.switchNotice.hidden,true);intact();
    const savePair=action(button);await savePair();await savePair();await click();
    expected.push(['personalSchedulePairConfirm',token]);assert.deepEqual(history(),expected);
    const before={subject:'Старая',location:'Зал',start:'2030-03-04T10:00:00.000Z',end:'2030-03-04T11:00:00.000Z'};
    const after={subject:title,location:place,start,end};
    assert.deepEqual(structuredClone(await calls[1].result),{owner,zoneId:zone,before,after,verified:true});
    const io=s.io();await assert.rejects(s.api.personalSchedulePairConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);
    const text=place?s.detailsPost('').xml.replace(/<t:DeleteItemField>.*?<\/t:DeleteItemField>/,''):s.locationPost('').xml;
    const op='UpdateItem',xml=combined(text,s.timePost.xml),[path]=race.paths;
    const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{state:'pending',at:host.now,
      personalOp:'schedulePair',item:'one',ck:'v',target:host.hash(JSON.stringify([title,place,zone,start,end]))}}};
    wire.push(...strict,{op,xml},strict[2]);assert.deepEqual(s.wire,wire);
    assert.deepEqual(race.calls,wire.map(r=>({key:'a',...r})));assert.deepEqual(s.posts,[{op,xml,log}]);
    assert.deepEqual(race.writes,[{path,log},{path,log:JSON.parse(initial.bytes)}]);
    assert.deepEqual(s.trace,['резерв',op,'разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(s.event,{ck:'v2',zone,...after});assert.equal(e.owner.value,'a');retained(e);
    assert.match(e.pBrowseStatus.textContent,place?/Время и тема сохранены и проверены/:/Время и место сохранены и проверены/);
  });

  test(`Перенос и ${label} → Б: откат inspect, повтор, один отзыв, тот же ID в Б и А`,async()=>{
    let refuse=false;
    const calendar={getProperty(name){
      if(refuse&&name==='refreshInterval')throw Error('Ошибка чтения календаря Б');
      return false;
    }};
    const {s,e,race,token,click,expected,wire,opening,summary,unchanged,intact,change,ask,consent,calls,buttons}=await askPair(calendar);
    refuse=true;await consent();refuse=false;expected.push(['inspect']);
    assert.equal(e.status.textContent,'Ошибка чтения календаря Б');assert.equal(e.switchNotice.hidden,true);
    intact();assert.equal(buttons(button)[0]?.onclick,click);
    const retry=await ask();await consent();intact();
    const io=s.io();await retry();expected.push(['inspect'],['personalSchedulePairDiscard',token]);
    unchanged();assert.equal(await calls.at(-1).result,true);assert.deepEqual(s.io(),io);
    const requests=wire.map(r=>({key:'a',...r}));
    const otherDraft={...draft,pSubject:'Создание Б',pLocation:'Место Б',pBody:'Текст Б',
      pStart:'2030-09-10T12:00',pEnd:'2030-09-10T13:00',pBusy:'Free'};
    async function stale(){
      const mark=s.io();await click();
      await assert.rejects(s.api.personalSchedulePairConfirm(token),{code:'PreviewExpired'});
      unchanged();assert.deepEqual(s.io(),mark);assert.deepEqual(race.calls,requests);
      assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(buttons(button).length,0);
    }
    for(const key of ['b','a']){
      if(key==='a'){
        await change(key);assert.equal(e.owner.value,'b');retained(e,otherDraft);
        assert.ok(!e.switchNotice.hidden&&!e.switchConfirm.disabled);
        assert.match(e.switchText.textContent,/черновике.*«b»/);unchanged();
        await e.switchConfirm.onclick();expected.push(['inspect']);
      }
      assert.equal(e.owner.value,key);assert.ok(e.switchNotice.hidden&&!e.pBrowse.hidden&&e.pDetail.hidden);
      assert.equal(e.pCandidate.value,'');retained(e,key==='a'?draft:blank);await stale();
      if(key==='b')for(const [name,value] of Object.entries(otherDraft))e[name].value=value;
      assert.ok(!e.pList.disabled);await e.pList.onclick();
      assert.ok(e.pCandidate.children.some(n=>n.value==='one'));
      e.pCandidate.value='one';await e.pCandidate.onchange();assert.ok(!e.pOpen.disabled);await e.pOpen.onclick();
      expected.push(['personalList',key,true],['personalInspect',key,'one']);
      for(const {op,xml} of opening){
        const request={op,xml:xml.replace(owner,key+'@example.invalid')};
        wire.push(request);requests.push({key,...request});
      }
      await stale();assert.equal(e.owner.value,key);assert.equal(e.pDetail.hidden,false);
      assert.ok(e.pDetail.textContent.includes(key+'@example.invalid'));assert.equal(summary(),'');
      assert.equal(!!e.pClearLocation.checked,false);
      retained(e,{...(key==='a'?draft:otherDraft),pNewSubject:'Старая',pNewLocation:'Зал',
        pNewStart:'2030-03-04T05:00',pNewEnd:'2030-03-04T06:00'});
    }
  });
}

async function pairReview(){
  const race={calls:[],writes:[]};
  const {client,trace,calls,history}=boot('успех','162.0',{event:{zone}},race);
  const s=await host.openPage(client,trace,'a'),{e}=s,initial=s.snapshot(),bytes=race.bytes();
  const fields={...draft,pNewSubject:subject,pNewLocation:location,
    pNewStart:'2030-03-04T05:00',pNewEnd:'2030-03-04T06:00'};
  const stageCall=['personalDetailsStage','a','one','Старая','Зал',subject,location,s.view().revision];
  calls.length=0;
  for(const [name,value] of Object.entries(draft))e[name].value=value;
  for(const name of ['pNewSubject','pNewLocation']){e[name].value=fields[name];e[name].oninput();}
  retained(e,fields);
  function action(label){
    const buttons=e.pLocationDraft.children.filter(n=>!n.hidden&&n.tag==='button'&&n.textContent===label);
    assert.equal(buttons.length,1,label);
    const [b]=buttons;assert.ok(!e.pLocationDraft.hidden&&!e.pLocationDraft.disabled&&!b.disabled);
    assert.equal(b.type,'button');assert.equal(typeof b.onclick,'function');return b.onclick;
  }
  const mark=s.wire.length,W=s.controller.W;
  const strict=[{op:'GetFolder',xml:W.personalModifyFolderRequest('')},
    {op:'GetFolder',xml:W.personalModifyFolderRequest(owner)},{op:'GetItem',xml:W.personalModifyRequest('one')}];
  await action('Подготовить обзор темы и места')();
  assert.deepEqual(history(),[stageCall]);
  const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
  const click=action('Сохранить тему и место'),io=s.io();
  function unchanged(){
    assert.deepEqual(s.io(),io);assert.deepEqual(s.wire.slice(mark),strict);
    assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);assert.deepEqual(race.writes,[]);
    assert.deepEqual(race.bytes(),bytes);assert.deepEqual(s.snapshot(),initial);retained(e);
  }
  function intact(){
    assert.deepEqual(history(),[stageCall]);assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
    assert.equal(s.controller.personalEdits.get(token).field,'details');
    assert.equal(e.owner.value,'a');assert.ok(!e.pDetail.hidden&&!e.pDetailsDiff.hidden);
    assert.equal(e.pDetailsDiff.textContent,`Ящик: ${owner} · Тема. Было: Старая → Стало: ${subject} · Место. Было: Зал → Стало: «${location}». Ничего не сохранено.`);
    retained(e,fields);unchanged();
  }
  intact();
  return {s,e,race,stageCall,token,click,action,intact,unchanged,history,calls,initial,strict,mark};
}

test('Обзор пары → ящик Б → Остаться: только явное сохранение в А расходует токен',async()=>{
  const {s,e,race,stageCall,token,click,action,intact,history,calls,initial,strict,mark}=await pairReview();
  assert.ok(!e.owner.disabled);e.owner.value='b';await e.owner.onchange();
  assert.equal(e.switchNotice.hidden,false);
  for(const b of [e.switchStay,e.switchConfirm])assert.ok(!b.hidden&&!b.disabled&&typeof b.onclick==='function');
  intact();await click();intact();assert.equal(e.switchNotice.hidden,false);
  await e.switchStay.onclick();assert.equal(e.switchNotice.hidden,true);intact();
  await action('Сохранить тему и место')();await click();
  assert.deepEqual(history(),[stageCall,['personalDetailsConfirm',token]]);
  assert.deepEqual(structuredClone(await calls[1].result),{owner,verified:true,
    before:{subject:'Старая',location:'Зал'},after:{subject,location}});
  const post=s.detailsPost(location),{op,xml,log}=post;
  assert.deepEqual(s.posts,[post]);assert.deepEqual(s.wire.slice(mark),[...strict,...strict,{op,xml},strict[2]]);
  assert.deepEqual(race.calls.filter(r=>r.op===op),[{key:'a',op,xml}]);
  const [path]=race.paths;
  assert.deepEqual(race.writes,[{path,log},{path,log:JSON.parse(initial.bytes)}]);
  assert.deepEqual(s.trace,['резерв',op,'разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
  assert.deepEqual(await s.journal(),host.other);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',subject,location});
  assert.match(e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);retained(e);
});

test('Обзор пары → обновить список → Отбросить: один отзыв токена до перехода, без записи',async()=>{
  const {s,e,stageCall,token,click,intact,unchanged,history,calls}=await pairReview();
  assert.ok(!e.pList.disabled);await e.pList.onclick();
  const drops=()=>e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).filter(n=>!n.hidden&&n.id==='pDescriptionDrop');
  assert.equal(drops().length,1);const [drop]=drops();assert.ok(!drop.disabled);assert.equal(drop.type,'button');
  intact();await click();intact();await drop.onclick();
  const expected=[stageCall,['personalDetailsDiscard',token],['personalList','a',true]];
  assert.deepEqual(history(),expected);assert.equal(await calls[1].result,true);
  function refreshed(){
    assert.equal(drops().length,0);assert.equal(e.owner.value,'a');assert.equal(e.pDetail.hidden,true);
    assert.equal(e.pCandidate.value,'');assert.ok(e.pCandidate.children.some(n=>n.value==='one'));
    assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(history(),expected);unchanged();
  }
  refreshed();await click();refreshed();
});

async function timeReview(calendar){
  const race={calls:[],writes:[],calendar};
  const {client,trace,calls,history}=boot('успех','162.0',{event:{zone}},race);
  const s=await host.openPage(client,trace,'a'),{e}=s,initial=s.snapshot(),bytes=race.bytes();
  const fields={...draft,pNewSubject:'Старая',pNewLocation:'Зал',pNewStart:edits.pNewStart,pNewEnd:edits.pNewEnd};
  const expected=[['personalTimeStage','a','one','2030-03-04T10:00:00Z','2030-03-04T11:00:00Z',zone,
    fields.pNewStart,fields.pNewEnd,s.view().revision]];
  calls.length=0;
  for(const [name,value] of Object.entries(draft))e[name].value=value;
  // openPage подставляет новую тему для своих тестов. Возвращаем исходную.
  for(const name of ['pNewSubject','pNewStart','pNewEnd']){e[name].value=fields[name];e[name].oninput();}
  retained(e,fields);
  function action(label){
    const buttons=e.pTimeActions.children.filter(n=>!n.hidden&&n.tag==='button'&&n.textContent===label);
    assert.equal(buttons.length,1,label);
    const [b]=buttons;assert.ok(!e.pTimeDraft.hidden&&!e.pTimeDraft.disabled&&!b.disabled);
    assert.equal(b.type,'button');assert.equal(typeof b.onclick,'function');return b.onclick;
  }
  const mark=s.wire.length,W=s.controller.W;
  const strict=[{op:'GetFolder',xml:W.personalModifyFolderRequest('')},
    {op:'GetFolder',xml:W.personalModifyFolderRequest(owner)},{op:'GetItem',xml:W.personalModifyRequest('one')}];
  await action('Подготовить перенос')();assert.deepEqual(history(),expected);
  const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
  const click=action('Сохранить время'),summary=e.pTimeDiff.textContent,io=s.io();
  assert.match(summary,/a@example\.invalid.*Eastern Standard Time.*05:00 UTC-05:00.*06:00 UTC-05:00.*05:15 UTC-04:00.*06:45 UTC-04:00.*Без приглашений/);
  function unchanged(){
    assert.deepEqual(history(),expected);assert.deepEqual(s.io(),io);assert.deepEqual(s.wire.slice(mark),strict);
    assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);assert.deepEqual(race.writes,[]);
    assert.deepEqual(race.bytes(),bytes);assert.deepEqual(s.snapshot(),initial);retained(e);
  }
  function intact(){
    unchanged();assert.equal(e.owner.value,'a');assert.ok(!e.pDetail.hidden&&!e.pTimeDraft.hidden&&!e.pTimeDiff.hidden);
    assert.equal(e.pTimeDiff.textContent,summary);retained(e,fields);
    assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
    assert.equal(s.controller.personalEdits.get(token).field,'time');
  }
  intact();return {s,e,race,expected,history,calls,token,click,action,intact,unchanged,initial,mark,strict};
}

test('Обзор времени → ящик Б: отказ inspect сохраняет обзор, после «Остаться» перенос только по Save',async()=>{
  let refuse=false;
  const calendar={getProperty(name){
    if(refuse&&name==='refreshInterval')throw Error('Ошибка чтения календаря Б');
    return false;
  }};
  const {s,e,race,expected,history,calls,token,click,action,intact,initial,mark,strict}=await timeReview(calendar);
  async function ask(){
    assert.ok(!e.owner.disabled);e.owner.value='b';await e.owner.onchange();
    assert.equal(e.switchNotice.hidden,false);
    for(const b of [e.switchStay,e.switchConfirm])assert.ok(!b.hidden&&!b.disabled&&typeof b.onclick==='function');
    intact();await click();intact();assert.equal(e.switchNotice.hidden,false);
  }
  await ask();refuse=true;await e.switchConfirm.onclick();refuse=false;
  expected.push(['inspect']);assert.equal(e.status.textContent,'Ошибка чтения календаря Б');
  assert.equal(e.switchNotice.hidden,true);intact();
  await ask();await e.switchStay.onclick();assert.equal(e.switchNotice.hidden,true);intact();
  const saveTime=action('Сохранить время');await saveTime();await saveTime();await click();
  assert.deepEqual(history(),[...expected,['personalTimeConfirm',token]]);
  assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,zoneId:zone,verified:true,
    before:{start:'2030-03-04T10:00:00.000Z',end:'2030-03-04T11:00:00.000Z'},after:{start,end}});
  const {op,xml,log}=s.timePost;
  assert.match(xml,/SendMeetingInvitationsOrCancellations="SendToNone"/);
  assert.deepEqual(s.posts,[s.timePost]);assert.deepEqual(s.wire.slice(mark),[...strict,...strict,{op,xml},strict[2]]);
  assert.deepEqual(race.calls.filter(r=>r.op===op),[{key:'a',op,xml}]);
  const [path]=race.paths;
  assert.deepEqual(race.writes,[{path,log},{path,log:JSON.parse(initial.bytes)}]);
  assert.deepEqual(s.trace,['резерв',op,'разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
  assert.deepEqual(await s.journal(),host.other);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',start:start.replace('.000Z','Z'),end:end.replace('.000Z','+00:00')});
  assert.match(e.pBrowseStatus.textContent,/Время сохранено и проверено/);retained(e);
});

test('Обзор времени → обновить список → Отбросить: один отзыв исходного токена, без записи',async()=>{
  const {s,e,expected,calls,token,click,intact,unchanged}=await timeReview();
  assert.ok(!e.pList.disabled);await e.pList.onclick();
  const drops=()=>e.pBrowse.children.filter(n=>!n.hidden).flatMap(n=>n.children).filter(n=>!n.hidden&&n.id==='pDescriptionDrop');
  assert.equal(drops().length,1);const [drop]=drops();assert.ok(!drop.disabled);assert.equal(drop.type,'button');
  intact();await click();intact();await drop.onclick();
  expected.push(['personalTimeDiscard',token],['personalList','a',true]);
  function refreshed(){
    unchanged();assert.equal(drops().length,0);assert.equal(e.owner.value,'a');assert.equal(e.pDetail.hidden,true);
    assert.equal(e.pCandidate.value,'');assert.ok(e.pCandidate.children.some(n=>n.value==='one'));
    assert.deepEqual(s.intentCounts(),[0,0]);
  }
  refreshed();assert.equal(await calls[1].result,true);await click();refreshed();
});
