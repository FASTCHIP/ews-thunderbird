'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const filename='xpi/meetings.js',page=readFileSync(filename,'utf8');
const apiFilename='xpi/api.js',apiSource=readFileSync(apiFilename,'utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const warning='Запись в Exchange в этой версии отключена.';
const owner='box', other='other', guest='guest@example.invalid', organizer='organizer@example.invalid';
const info={subject:'Синтетическая встреча',owner,organizer,actions:['accept','decline','tentative'],
  start:'2030-07-01T09:00:00Z',end:'2030-07-01T10:00:00Z'};
const row={id:'series-slot',start:info.start}, soap='urn:synthetic:ews';
const endpoint=key=>`https://${key}.example.invalid/ews`;
const operations={create:'CreateItem',personal:'CreateItem',reply:'CreateItem',
  occurrence:'UpdateItem',occCancel:'DeleteItem'};
const occurrenceOutcome='Операция экземпляра подтверждена.';
const cases=[
  {mode:'new',form:'newForm',method:'meetCreate',kind:'create',label:'Отправить приглашение',
    outcome:`Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: ${guest}.`},
  {mode:'personal',form:'personalForm',method:'personalCreate',kind:'personal',label:'Создать событие',
    outcome:'Событие создано в вашем календаре. Приглашения не отправлялись. Изменение проверено чтением.'},
  {mode:'reply',method:'meetReply',kind:'reply',label:'Отправить ответ',
    outcome:`Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: ${organizer}.`}
];

async function harness(source=page,keys=[owner],emailFor=key=>key){
  function element(tag,attrs=new Map()){
    return {tag,dataset:{},children:[],value:attrs.get('value')??'',textContent:'',
      hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),checked:attrs.has('checked'),
      append(node){this.children.push(node);},replaceChildren(){this.children=[];this.value='';},
      get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value);},
      querySelectorAll(selector){return this.children.filter(n=>n.tag===selector);},
      getAttribute(name){return attrs.get(name)??null;},setAttribute(name,value){attrs.set(name,value);},
      removeAttribute(name){attrs.delete(name);},reset(){}};
  }
  const nodes=new Map();
  for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
    const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
  }
  const $=id=>nodes.get(id)??null;
  const document={getElementById:$,createElement:element,querySelectorAll(selector){
    if(selector==='button')return [...nodes.values(),...$('verbs').children].filter(n=>n.tag==='button');
    assert.equal(selector,'#controls input,#controls select,#controls textarea');
    return [...nodes.values()].filter(n=>n!==$('owner')&&['input','select','textarea'].includes(n.tag));
  }};
  const calls=[],journal=[],network=[],previews=new Map();
  let serial=0;
  const preview=(kind,key,data)=>{
    const token=`${kind}-${++serial}`,view={...data,kind,owner:key,token};
    previews.set(token,view);return view;
  };
  const appinfo={version:'140.0'};
  const w={AbortController,TextDecoder,async fetch(url,{headers,method,body}){
    network.push([url,headers.SOAPAction,method,body]);
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>({done:true})})}};
  }};
  const ctx=vm.createContext({document,location:{hash:''},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:Error},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},wm:{getMostRecentWindow:()=>w}},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false,
      async list(){
        const {items}=await ctx.browser.ewsReader.orgList($('owner').value);
        $('orgEvent').replaceChildren();
        for(const item of items){const option=element('option');option.value=item.id;option.dataset.start=item.start;$('orgEvent').append(option);}
      },
      finish(_view,_result,report){report(occurrenceOutcome);}},
    PlannerUI:{bind(){},clearResults(){},resetOwner(){},wallState:()=>'',guard:()=>null,manual:()=>false,stale:()=>false}});
  vm.runInContext(apiSource,ctx,{filename:apiFilename});
  const backend=new ctx.ewsReader();
  Object.assign(backend,{ensure:async()=>{},journalState:async()=>({}),cfg:{domains:[]},E:{m:soap},
    bindings:new Map(keys.map(key=>[key,{key,email:emailFor(key),url:endpoint(key),rows:[],c:{getProperty:()=>0}}])),
    syncFor:async key=>({gen:backend.bindings.get(key).gen,request:backend.refreshRequest})});
  // Подменяем контроллер и fetch, но не inspect, маршрутизацию, гейт или транспорт API.
  function occurrence(kind,key,id,input){
    assert.equal(id,row.id);
    return preview(kind,key,{...input,...input.change,subject:info.subject,old:info,index:1});
  }
  backend.meet={list:()=>[{id:'invite',start:info.start,title:info.subject,organizer}],
    inspectInvitation:()=>info,orgList:()=>({items:[row]}),
    previewCreate:(key,v)=>preview('create',key,{...v,recipients:v.required}),
    previewPersonal:(key,v)=>preview('personal',key,v),
    previewReply:(key,_source,action)=>preview('reply',key,{...info,action}),
    occPreview:(...args)=>occurrence('occurrence',...args),
    occCancelPreview:(...args)=>occurrence('occCancel',...args),
    async confirm(token){
      const view=previews.get(token);
      assert.ok(previews.delete(token),'Подтверждение должно использовать существующий токен');
      await backend.call(backend.bindings.get(view.owner),null,operations[view.kind],token);
      journal.push(token);return {accepted:true,verified:true};
    }};
  const api=new Proxy(backend.getAPI({}).ewsReader,{get(target,name){return async(...args)=>{
    calls.push([name,...args]);
    assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
    return target[name](...args);
  };}});
  ctx.browser={ewsReader:api};
  vm.runInContext(source,ctx,{filename});
  await new Promise(resolve=>setImmediate(resolve));
  return {$,ctx,calls,journal,previews,network,bindings:backend.bindings,
    setMode(writeWarning){ctx.applyWriteMode({writeWarning});},
    setVersion(version){appinfo.version=version;},
    async inspectMode(version){
      appinfo.version=version;
      const seen=await api.inspect();ctx.applyWriteMode(seen);return seen.writeWarning;
    },
    send(){return $('send').onclick();},pending:()=>vm.runInContext('pending',ctx)};
}

async function open(h,{mode,form,method,kind,label,reply='accept'}){
  const {$}=h;
  let action, beforePreview=[];
  if(mode==='reply'){
    await $('tabReply').onclick();$('event').value='invite';await $('loadEvent').onclick();
    const button=$('verbs').children.find(b=>b.dataset.action===reply);
    action=()=>button.onclick();
  }else if(mode==='occurrence'){
    await $('tabOrg').onclick();
    $('orgEvent').value=row.id;$('occDate').value='2030-07-01';$('occAudience').value='SendToNone';
    $('occStart').value='2030-07-01T11:00';$('occEnd').value='2030-07-01T12:00';
    beforePreview=['refresh','orgList'];action=()=>$(form).onclick();
  }else{
    if(mode==='personal')await $('tabPersonal').onclick();
    const [subject,start,end]=mode==='personal'?['pSubject','pStart','pEnd']:['subject','start','end'];
    $(subject).value=info.subject;$(start).value='2030-07-01T09:00';$(end).value='2030-07-01T10:00';
    if(mode==='new')$('required').value=guest;
    action=()=>$(form).onsubmit({preventDefault(){}});
  }
  h.calls.length=0;
  await action();
  assert.deepEqual(h.calls.map(([name])=>name),[...beforePreview,method]);
  if(mode==='reply')assert.equal(h.calls[0][3],reply);
  assert.equal($('review').hidden,false,$('status').textContent);
  assert.equal($('controls').hidden,true);
  assert.equal($('send').textContent,label);
  assert.equal($('send').disabled,false);
  const view=h.pending();
  assert.equal(view.kind,kind);
  if(mode==='reply')assert.equal(view.action,reply);
  assert.equal(h.previews.get(view.token),view);
  h.calls.length=0;
  return {view,action,text:$('reviewText').textContent};
}

async function assertRefused(h,{view,text},expectedWarning=warning){
  const {$}=h;
  await h.send(); // Обходим native disabled, проверяем сам обработчик.
  assert.deepEqual(h.calls,[],'При запрете отправки не должно быть вызовов API');
  assert.deepEqual(h.journal,[]);
  assert.deepEqual(h.network,[]);
  assert.equal($('status').hidden,false);
  assert.equal($('status').getAttribute('role'),'status');
  assert.equal($('status').textContent,expectedWarning);
  assert.equal($('send').disabled,true);
  assert.equal($('send').getAttribute('aria-disabled'),'true');
  assert.equal($('review').hidden,false);
  assert.equal($('controls').hidden,true);
  assert.equal($('reviewText').textContent,text);
  assert.equal(h.pending(),view);
  assert.equal(h.previews.get(view.token),view);
}

async function assertSent(h,view,outcome){
  const {$}=h;
  assert.equal($('send').disabled,false);
  assert.equal($('send').getAttribute('aria-disabled'),null);
  const sending=h.send();
  assert.deepEqual(h.calls,[['meetConfirm',view.token]],'Первое нажатие отправляет исходный токен');
  await h.send(); // Повторное нажатие во время отправки.
  await sending;
  assert.deepEqual(h.calls,[['meetConfirm',view.token]]);
  assert.deepEqual(h.journal,[view.token]);
  await h.send(); // После отправки pending уже нет.
  assert.deepEqual(h.calls,[['meetConfirm',view.token]]);
  assert.deepEqual(h.journal,[view.token]);
  assert.deepEqual(h.network,[[endpoint(view.owner),`"${soap}/${operations[view.kind]}"`,'POST',view.token]]);
  assert.equal(h.previews.has(view.token),false);
  assert.equal(h.pending(),null);
  assert.equal($('review').hidden,true);
  assert.equal($('controls').hidden,false);
  const status=view.kind==='occurrence'||view.kind==='occCancel'?'occMessage':'status';
  assert.equal($(status).textContent,outcome);
}

for(const scenario of cases){
  test(`${scenario.mode}: отказ до API, затем отправка того же токена`,async()=>{
    const h=await harness(), review=await open(h,scenario);
    h.setMode(warning);
    assert.equal(h.$('send').disabled,true);
    await assertRefused(h,review);
    await assertRefused(h,review);
    h.setMode('');
    assert.equal(h.$('review').hidden,false);
    assert.equal(h.$('reviewText').textContent,review.text);
    await assertSent(h,review.view,scenario.outcome);
  });

  test(`${scenario.mode}: при пустом writeWarning работают проверки pending и busy и штатная отправка`,async()=>{
    const h=await harness();
    await h.send();
    assert.deepEqual(h.calls,[['inspect']]);
    const {view}=await open(h,scenario);
    let release;
    const working=h.ctx.work(()=>new Promise(resolve=>{release=resolve;}));
    try{
      await h.send();
      assert.deepEqual(h.calls,[]);
      assert.deepEqual(h.journal,[]);
      assert.equal(h.pending(),view);
      assert.equal(h.$('review').hidden,false);
    }finally{release();await working;}
    await assertSent(h,view,scenario.outcome);
  });
}

async function inspectMode(h,version){
  assert.deepEqual(h.calls,[]);
  const seen=await h.inspectMode(version);
  assert.deepEqual(h.calls,[['inspect']]);h.calls.length=0;
  assert.equal(h.$('writeWarning').textContent,seen);
  assert.equal(h.$('writeWarning').hidden,!seen);
  return seen;
}

async function assertDiscarded(h,view){
  assert.equal(h.pending(),null);
  assert.equal(h.$('review').hidden,true);
  assert.equal(h.$('controls').hidden,false);
  await h.send();
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.network,[]);
  assert.deepEqual(h.journal,[]);
  assert.equal(h.previews.get(view.token),view);
}

test('Смена вкладки закрывает подтверждение, но не снимает режим запрета',async()=>{
  const h=await harness(), {$}=h, review=await open(h,cases[0]);
  const seen=await inspectMode(h,'163.0');assert.ok(seen);
  await assertRefused(h,review,seen);
  assert.equal($('controls').hidden,true); // Пока подтверждение открыто, вкладки скрыты.
  await $('tabPersonal').onclick(); // Принудительно вызываем обработчик скрытой вкладки.
  assert.equal($('personalForm').hidden,false);
  await assertDiscarded(h,review.view);
  assert.equal($('status').textContent,'');
  assert.equal($('writeWarning').hidden,false);
  assert.equal($('writeWarning').textContent,seen);
  assert.equal($('pPreview').disabled,true);
  await $('personalForm').onsubmit({preventDefault(){}});
  await $('tabNew').onclick();
  assert.equal($('newForm').hidden,false);
  assert.equal($('previewCreate').disabled,true);
  await review.action();
  await assertDiscarded(h,review.view);
});

test('Смена ящика пересчитывает режим по inspect и не отправляет токен прежнего ящика',async()=>{
  const h=await harness(page,[owner,other]), {$}=h;
  async function switchOwner(key){
    const previous=$('owner').value, view=h.pending();
    $('owner').value=key;
    await $('owner').onchange();
    assert.equal($('owner').value,previous,'До подтверждения остаётся прежний ящик');
    assert.equal($('switchNotice').hidden,false);
    assert.deepEqual(h.calls,[]);
    const switching=$('switchConfirm').onclick();
    assert.equal(h.pending(),view);
    await h.send(); // Пока inspect не завершён, прежний токен ещё в pending.
    await switching;
    assert.deepEqual(h.calls,[['inspect']]);h.calls.length=0;
    assert.equal($('owner').value,key);
    assert.equal($('switchNotice').hidden,true);
  }
  $('owner').value=owner;await $('owner').onchange();
  assert.deepEqual(h.calls,[['inspect'],['inspect']]);h.calls.length=0;
  const first=await open(h,cases[0]);
  assert.equal(first.view.owner,owner);
  const seen=await inspectMode(h,'163.0');assert.ok(seen);
  await assertRefused(h,first,seen);
  assert.equal($('owner').disabled,true); // Принудительно вызываем onchange даже при открытом подтверждении.
  h.setVersion('140.0');
  await switchOwner(other);
  assert.equal($('writeWarning').hidden,true);
  assert.equal($('writeWarning').textContent,'');
  assert.equal($('previewCreate').disabled,false);
  assert.equal($('send').disabled,false);
  await assertDiscarded(h,first.view);

  const second=await open(h,cases[0]);
  assert.equal(second.view.owner,other);
  h.setVersion('163.0');
  await switchOwner(owner);
  assert.equal($('writeWarning').hidden,false);
  assert.equal($('writeWarning').textContent,seen);
  assert.equal($('previewCreate').disabled,true);
  assert.equal($('send').disabled,true);
  await second.action();
  await assertDiscarded(h,second.view);
  await assertDiscarded(h,first.view);
});

for(const removed of [true,false])for(const restricted of [true,false]){
  const change=removed?'ящик исчез':'ключ выдан другому адресу';
  const mode=restricted?'сохраняется запрет 163':'вступает в силу запрет 163';
  test(`Смена ящика: ${change}, ${mode}, повтор после восстановления`,async()=>{
    const h=await harness(page,[owner,other],key=>`${key}@example.invalid`), {$}=h;
    h.setVersion(restricted?'163.0':'140.0');
    $('owner').value=owner;await $('owner').onchange();
    assert.deepEqual(h.calls,[['inspect'],['inspect']]);h.calls.length=0;
    assert.equal($('writeWarning').hidden,!restricted);
    assert.equal($('previewCreate').disabled,restricted);
    const draft={subject:info.subject,required:guest,body:'Черновик первого ящика',
      start:'2030-07-01T09:00',end:'2030-07-01T10:00'};
    for(const [id,value] of Object.entries(draft))$(id).value=value;
    const target=h.bindings.get(other);
    if(removed)h.bindings.delete(other);
    else h.bindings.set(other,{...target,email:'replacement@example.invalid'});
    h.setVersion(restricted?'140.0':'163.0');

    function checkForm(key,expected){
      assert.equal($('owner').value,key);
      assert.equal($('controls').hidden,false);
      assert.equal($('newForm').hidden,false);
      for(const [id,value] of Object.entries(expected))assert.equal($(id).value,value,id);
      assert.equal($('review').hidden,true);
      assert.equal(h.previews.size,0);
      assert.deepEqual(h.network,[]);
      assert.deepEqual(h.journal,[]);
    }
    async function chooseOther(){
      assert.equal($('owner').disabled,false);
      $('owner').value=other;await $('owner').onchange();
      assert.equal($('switchNotice').hidden,false);
      checkForm(owner,draft);
      assert.deepEqual(h.calls,[]);
    }
    await chooseOther();
    await $('switchStay').onclick();
    assert.equal($('switchNotice').hidden,true);
    checkForm(owner,draft);
    assert.deepEqual(h.calls,[]);

    await chooseOther();
    await $('switchConfirm').onclick();
    assert.deepEqual(h.calls,[['inspect']]);
    checkForm(owner,draft);
    assert.equal($('status').hidden,false);
    assert.ok($('status').textContent.trim());
    assert.equal($('writeWarning').hidden,false);
    assert.ok($('writeWarning').textContent.trim());
    for(const id of ['previewCreate','pPreview','send'])assert.equal($(id).disabled,true,id);
    await $('newForm').onsubmit({preventDefault(){}});
    await h.send();
    assert.deepEqual(h.calls,[['inspect']]);h.calls.length=0;
    checkForm(owner,draft);

    h.bindings.set(other,{...target});h.setVersion('140.0');
    await chooseOther();
    await $('switchConfirm').onclick();
    assert.deepEqual(h.calls,[['inspect']]);
    checkForm(other,{subject:'',required:'',body:''});
    assert.equal($('switchNotice').hidden,true);
    assert.equal($('writeWarning').hidden,true);
    for(const id of ['previewCreate','pPreview','send'])assert.equal($(id).disabled,false,id);
  });
}

const extraCases=[
  ...info.actions.map(reply=>({...cases[2],reply})),
  {mode:'occurrence',form:'occPreview',method:'occPreview',kind:'occurrence',
    label:'Изменить этот экземпляр',outcome:occurrenceOutcome},
  {mode:'occurrence',form:'occCancelPreview',method:'occCancelPreview',kind:'occCancel',
    label:'Отменить этот экземпляр',outcome:occurrenceOutcome}
];
for(const scenario of extraCases){
  test(`${scenario.reply??scenario.kind}: повторный отказ, затем одна операция с прежним токеном`,async()=>{
    const h=await harness(), review=await open(h,scenario);
    const seen=await inspectMode(h,'163.0');assert.ok(seen);
    await assertRefused(h,review,seen);
    await assertRefused(h,review,seen);
    if(scenario.mode==='occurrence')assert.equal(h.$('occMessage').textContent,'');
    assert.equal(await inspectMode(h,'140.0'),'');
    assert.equal(h.$('review').hidden,false);
    assert.equal(h.$('reviewText').textContent,review.text);
    await assertSent(h,review.view,scenario.outcome);
  });
}

test('Отдельная копия в VM без гейта ломает контракт отправки, но не гейты предпросмотра',async()=>{
  const handler="$('send').onclick=()=>{const v=pending;if(!v||busy)return;\n";
  const gate=" if(writeWarning){tell(writeWarning);return;}\n";
  assert.ok(page.includes(handler+gate),'Не найден гейт #send для контрольной мутации');
  const mutant=page.replace(handler+gate,handler);
  for(const scenario of cases){
    const h=await harness(mutant), review=await open(h,scenario);
    // Оставляем API в разрешённом режиме, чтобы его гейт не маскировал мутацию страницы.
    h.setMode(warning);
    await review.action();
    assert.deepEqual(h.calls,[],`${scenario.mode}: предпросмотр по-прежнему защищён`);
    await assert.rejects(assertRefused(h,review),{code:'ERR_ASSERTION',
      message:/При запрете отправки не должно быть вызовов API/});
    assert.deepEqual(h.calls,[['meetConfirm',review.view.token]]);
    assert.deepEqual(h.journal,[review.view.token]);
  }
});
