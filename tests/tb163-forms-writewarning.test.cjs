'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const pageFile='xpi/meetings.js';
const page=readFileSync(pageFile,'utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const scripts=['zones.js','core.js','meeting-wire.js','meeting-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const restricted='163.0', stable='140.15.0';
const actions=['accept','tentative','decline'];
const organizer='organizer@example.invalid', item='invitation-id', folder='calendar-id';
const subject='Синтетическое приглашение';
const start='2030-07-01T09:00:00Z', end='2030-07-01T10:00:00Z';
const idle=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function element(tag,attrs=new Map()){
  const el={tag,value:attrs.get('value')??'',textContent:'',dataset:{},children:[],
    append(node){this.children.push(node);},replaceChildren(){this.children=[];this.value='';},
    querySelectorAll(selector){assert.equal(selector,'button');return this.children.filter(n=>n.tag===selector);},
    getAttribute(name){return attrs.get(name)??null;},setAttribute(name,value){attrs.set(name,String(value));},
    removeAttribute(name){attrs.delete(name);}};
  for(const [prop,attr] of [['disabled','disabled'],['readOnly','readonly'],['hidden','hidden'],['checked','checked']]){
    Object.defineProperty(el,prop,{get:()=>attrs.has(attr),set:on=>on?attrs.set(attr,''):attrs.delete(attr)});
  }
  return el;
}
function dom(){
  const nodes=new Map();
  for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
    const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,v])=>[name,v??'']));
    if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
  }
  const $=id=>nodes.get(id)??null;
  const verbs=()=>$('verbs').querySelectorAll('button');
  return {$,verbs,document:{getElementById:$,createElement:element,querySelectorAll(selector){
    if(selector==='button')return [...nodes.values(),...verbs()].filter(n=>n.tag==='button');
    assert.equal(selector,'#controls input,#controls select,#controls textarea');
    return [...nodes.values()].filter(n=>n!==$('owner')&&['input','select','textarea'].includes(n.tag));
  }}};
}

// Gecko DOMParser: дерево синтетического ответа, но разбор EWS и сериализация запросов штатные.
function response({m,t,soap},op,email){
  const node=(namespaceURI,localName,v=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof v==='string'?v:'',children:Array.isArray(v)?v:[],getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args), T=(...args)=>node(t,...args);
  const mailbox=address=>T('Mailbox',[T('EmailAddress',address)]);
  const payload=op==='GetFolder'?M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]):
    M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:item,ChangeKey:'ck'}),T('ParentFolderId',[],{Id:folder}),
      T('Subject',subject),T('Start',start),T('End',end),T('UID','invitation-uid'),
      T('CalendarItemType','Single'),T('IsMeeting','true'),T('MyResponseType','NeedsAction'),
      T('Organizer',[mailbox(organizer)]),T('RequiredAttendees',[T('Attendee',[mailbox(email)])]),
      T('ResponseObjects',['AcceptItem','TentativelyAcceptItem','DeclineItem','ProposeNewTime'].map(name=>T(name)))
    ])]);
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',op==='CreateItem'?[M('ResponseCode','NoError')]:
      [M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
  ])])])};
}

async function harness({version=restricted,keys=['box-a'],source=page,allowReplySend=false}={}){
  const {$,verbs,document}=dom();
  const calls=[], inspections=[], effects=[];
  const record=kind=>(...args)=>{effects.push([kind,...args]);};
  const appinfo={version};
  const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
  const bindings=new Map(keys.map(key=>{
    const email=`${key}@example.invalid`;
    return [key,{key,email,url:endpoint,auth:'system',gen:1,ready:true,hash:key, c:{getProperty:()=>null},
      rows:[{id:item,title:subject,a:start,organizer:{address:organizer},guests:[{address:email}]}]}];
  }));
  let journalBarrier=null;
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError:class extends Error{}}
  })},Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}},
    logins:{searchLoginsAsync:async()=>{effects.push(['login lookup']);return [];}},
    prefs:new Proxy({}, {get:(_,name)=>/^get/.test(name)?(_key,fallback)=>fallback:record(`prefs.${name}`)})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async()=>{
      if(journalBarrier){journalBarrier.entered.resolve();await journalBarrier.release.promise;}
      return false;
    },write:record('file write'),writeJSON:record('JSON write'),remove:record('file removal')}
  });
  for(const script of scripts)script.runInContext(ctx);
  const {Ews:E,MeetingController,ewsReader:API}=ctx;
  const window={AbortController,TextEncoder,TextDecoder,fetch:async(url,{headers,body})=>{
    assert.equal(url,endpoint);
    const ops=allowReplySend?['GetFolder','GetItem','CreateItem']:['GetFolder','GetItem'];
    const op=ops.find(op=>headers.SOAPAction===`"${E.m}/${op}"`);
    effects.push(['fetch',op,body]);
    assert.ok(op,`Неожиданный SOAPAction: ${headers.SOAPAction}`);
    if(op==='CreateItem'){
      assert.match(body,/<m:CreateItem MessageDisposition="SendAndSaveCopy">/);
      assert.match(body,/<t:AcceptItem>/);
    }else assert.ok(body.includes(`<m:${op}>`));
    const bytes=new TextEncoder().encode(op);
    let sent=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(sent)return {done:true};
      sent=true;return {done:false,value:bytes};
    }})}};
  }};
  // Уже запущенный API: нет профиля, Gecko-провайдера или реальных аккаунтов.
  const api=Object.assign(new API(),{E,bindings,cfg:{endpoint,domains:['example.invalid'],auth:'system'},
    cacheDir:'synthetic-cache',closed:false,initPromise:Promise.resolve()});
  const transport=api.call.bind(api), saveJournal=api.saveJournal.bind(api);
  api.call=(b,auth,op,body)=>{effects.push(['SOAP',op,b.key]);return transport(b,auth,op,body);};
  api.saveJournal=(...args)=>{effects.push(['journal write']);return saveJournal(...args);};
  let serial=0;
  api.meet=new MeetingController({binding:k=>bindings.get(k),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async b=>{effects.push(['credentials',b.key]);return null;},
    parser:()=>({parseFromString:op=>response(E,op,bindings.get($('owner').value).email)}),
    call:(...args)=>api.call(...args),hash:value=>createHash('sha256').update(value).digest('hex'),
    uuid:()=>`preview-${++serial}`,readJournal:b=>api.readJournal(b),saveJournal:(...args)=>api.saveJournal(...args),
    refresh:record('refresh')
  });
  const reader=new Proxy(api.getAPI({}).ewsReader,{get(target,name){
    const method=target[name];
    if(typeof method!=='function')return method;
    return async(...args)=>{
      calls.push([name,...args]);
      const owner=$('owner').value;
      const result=await method(...args);
      if(name==='inspect')inspections.push([owner,result.writeWarning]);
      return result;
    };
  }});
  const ui=vm.createContext({document,browser:{ewsReader:reader},location:{hash:''},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},
    PlannerUI:{bind(){},clearResults(){},wallState:()=>'',guard:()=>null,manual:()=>false,stale:()=>false,invalidate(){}}
  });
  vm.runInContext(source,ui,{filename:pageFile});
  await idle();
  return {$,verbs,calls,inspections,effects,api,appinfo,
    async recheckWriteMode(version){
      appinfo.version=version;
      const seen=await reader.inspect();
      // Смена ящика сбрасывает pending. Применяем реальный снимок к открытой странице,
      // чтобы проверить именно обработчик подтверждения, а не сброс при навигации.
      vm.runInContext('applyWriteMode',ui)(seen);
      return seen.writeWarning;
    },
    select(key){$('owner').value=key;return $('owner').onchange();},
    async invite(){await $('tabReply').onclick();await this.openInvite();},
    async openInvite(){
      assert.deepEqual($('event').children.map(o=>o.value),[item]);
      $('event').value=item;await $('loadEvent').onclick();
      assert.deepEqual(verbs().map(b=>b.dataset.action),actions);
    },
    deferInspect(){
      for(const binding of bindings.values())delete binding.js;
      const entered=deferred(),release=deferred();
      journalBarrier={entered,release};
      return {entered:entered.promise,release(){release.resolve();journalBarrier=null;}};
    }
  };
}

function assertMode(h,readonly){
  for(const b of [h.$('previewCreate'),h.$('pPreview'),...h.verbs()]){
    const name=b.dataset.action??(b===h.$('pPreview')?'pPreview':'previewCreate');
    assert.equal(b.disabled,readonly,`${name}: native disabled`);
    assert.equal(b.getAttribute('aria-disabled'),readonly?'true':null,`${name}: aria-disabled`);
    assert.equal(b.hidden,false,name);
  }
}
function assertWarning(h,warning){
  assert.equal(h.$('writeWarning').textContent,warning);
  assert.equal(h.$('writeWarning').hidden,!warning);
  if(warning)assert.ok(!h.$('status').textContent.includes(warning),'Не дублировать причину в #status');
}
function realWarning(h){
  const warning=h.inspections[0][1];
  assert.match(warning,/^В Thunderbird 163 запись в Exchange отключена:/);
  return warning;
}
function editable(h,ids){
  for(const id of ids.split(' ')){
    assert.equal(h.$(id).disabled,false,`${id}: disabled`);
    assert.equal(h.$(id).readOnly,false,`${id}: readonly`);
  }
}
function fill(h,personal=false){
  const [s,a,b]=personal?['pSubject','pStart','pEnd']:['subject','start','end'];
  h.$(s).value='Черновик';h.$(a).value='2030-07-01T09:00';h.$(b).value='2030-07-01T10:00';
  if(!personal)h.$('required').value=organizer;
}
// Вызываем обработчик напрямую: нативный disabled не доказывает, что submit защищён.
async function submit(h,id){
  let prevented=false;
  await h.$(id).onsubmit({preventDefault(){prevented=true;}});
  assert.equal(prevented,true,id);
}
async function noWrites(h,action){
  h.calls.length=0;h.effects.length=0;
  await action();await idle();
  assert.deepEqual(h.calls.map(([name])=>name),[],'Обработчик не должен вызывать api.*');
  assert.deepEqual(h.effects,[],'Ни credentials, ни SOAP/fetch, ни записей журнала/prefs');
  assert.equal(h.api.meet.previews.size,0);
  assert.equal(h.$('review').hidden,true);
  assert.equal(h.$('status').textContent,'');
}

// Мутации для контракта: убрать writeRestricted из describe; убрать disabled/aria-disabled,
// снять dataset.unavailable при unlock; удалить guard любого submit/onclick; заблокировать
// поля или перенести/продублировать причину в status; пропустить inspect при смене ящика
// или повторить его без ящиков; применить запоздалый unrestricted-снимок; заблокировать
// стабильную ветку или оборвать предпросмотр до SOAP. Каждая меняет наблюдаемое поведение.
test('TB163: реальные inspect и формы — действия недоступны, поля редактируемы',async()=>{
  const h=await harness(), warning=realWarning(h);
  assertMode(h,true);assertWarning(h,warning);
  assert.equal(h.$('newForm').hidden,false);
  editable(h,'subject body location start end required optional resources reminder busy sensitivity categories');
  fill(h);
  await noWrites(h,()=>submit(h,'newForm'));
  assert.equal(h.$('subject').value,'Черновик');

  await h.$('tabPersonal').onclick();
  assert.equal(h.$('personalForm').hidden,false);
  assertMode(h,true);
  editable(h,'pSubject pBody pLocation pStart pEnd pAllDay pReminder pBusy pSensitivity pCategories');
  fill(h,true);
  await noWrites(h,()=>submit(h,'personalForm'));
  assert.equal(h.$('pSubject').value,'Черновик');

  await h.invite();
  assert.equal(h.$('replyPanel').hidden,false);
  assert.equal(h.$('proposeBox').hidden,false);
  assertMode(h,true);
  editable(h,'replyComment proposeOn proposeStart proposeEnd proposeComment');
  h.$('replyComment').value='Комментарий';
  for(const button of h.verbs())await noWrites(h,()=>button.onclick());
  await noWrites(h,()=>h.$('send').onclick());
  assert.equal(h.$('replyComment').value,'Комментарий');
  assertWarning(h,warning);
});

test('TB140.15.0: все предпросмотры доходят через реальный API до SOAP-транспорта',async()=>{
  const h=await harness({version:stable});
  assert.deepEqual(h.inspections,[['','']]);
  assertMode(h,false);assertWarning(h,'');
  async function preview(name,action,ops,kind){
    h.calls.length=0;h.effects.length=0;
    await action();
    assert.equal(h.$('review').hidden,false,h.$('status').textContent);
    assert.deepEqual(h.calls.map(([method,key])=>[method,key]),[[name,'box-a']]);
    assert.deepEqual(h.effects.map(([type,op])=>type==='credentials'?type:`${type}:${op}`),
      ['credentials',...ops.flatMap(op=>[`SOAP:${op}`,`fetch:${op}`])]);
    assert.equal([...h.api.meet.previews.values()].at(-1).kind,kind);
    h.$('cancel').onclick();
    assertMode(h,false);
  }
  const folders=['GetFolder','GetFolder'];
  fill(h);await preview('meetCreate',()=>submit(h,'newForm'),folders,'create');
  await h.$('tabPersonal').onclick();
  fill(h,true);await preview('personalCreate',()=>submit(h,'personalForm'),folders,'personal');
  await h.invite();assertMode(h,false);
  for(const button of h.verbs()){
    await preview('meetReply',()=>button.onclick(),[...folders,'GetItem'],'reply');
    assert.equal([...h.api.meet.previews.values()].at(-1).action,button.dataset.action);
  }
});

async function openReplyReview(h){
  const known=new Set(h.api.meet.previews.keys());
  assertMode(h,false);
  await h.verbs().find(b=>b.dataset.action==='accept').onclick();
  assert.equal(h.$('review').hidden,false,h.$('status').textContent);
  assert.ok(h.$('reviewText').textContent.includes(subject));
  assert.equal(h.$('send').disabled,false);
  const fresh=[...h.api.meet.previews].filter(([key])=>!known.has(key));
  assert.equal(fresh.length,1);
  assert.equal(fresh[0][1].action,'accept');
  return fresh[0][0];
}

async function restrictOpenReview(h){
  await h.invite();
  const token=await openReplyReview(h);
  const warning=await h.recheckWriteMode(restricted);
  assert.match(warning,/^В Thunderbird 163 запись в Exchange отключена:/);
  assertWarning(h,warning);
  assert.equal(h.$('review').hidden,false,'Подтверждение всё ещё открыто');
  assert.equal(h.api.meet.previews.has(token),true);
  assert.deepEqual(h.verbs().map(b=>b.dataset.action),actions);
  assertMode(h,true);
  h.calls.length=0;h.effects.length=0;
  return {token,warning};
}

function assertReadOnlyRefusal(h,warning){
  assert.equal(h.$('status').hidden,false);
  assert.equal(h.$('status').getAttribute('role'),'status');
  assert.equal(h.$('status').textContent,warning);
  assert.deepEqual(h.effects,[],'Ни credentials, ни SOAP/fetch, ни записей журнала/prefs');
}

test('Открытое подтверждение TB163: отказ до API, после возврата TB140.15.0 работает тот же токен',async()=>{
  const h=await harness({version:stable,allowReplySend:true});
  const {token,warning}=await restrictOpenReview(h);
  assert.equal(h.$('send').disabled,true);
  assert.equal(h.$('send').getAttribute('aria-disabled'),'true');
  await h.$('send').onclick();await idle();
  assert.deepEqual(h.calls,[],'Обработчик не должен вызывать api.*');
  assertReadOnlyRefusal(h,warning);
  assert.equal(h.api.meet.previews.has(token),true,'Токен не затронут');
  assert.equal(h.$('review').hidden,false);
  assert.equal(h.$('send').disabled,true);
  assert.equal(h.$('send').getAttribute('aria-disabled'),'true');
  assertMode(h,true);

  assert.equal(await h.recheckWriteMode(stable),'');
  assertWarning(h,'');
  assertMode(h,false);
  assert.equal(h.$('review').hidden,false);
  assert.ok(h.$('reviewText').textContent.includes(subject));
  assert.equal(h.$('send').disabled,false);
  assert.equal(h.$('send').getAttribute('aria-disabled'),null);
  h.calls.length=0;h.effects.length=0;
  await h.$('send').onclick();await idle();
  assert.deepEqual(h.calls,[['meetConfirm',token]]);
  assert.equal(h.effects.filter(([type,op])=>type==='fetch'&&op==='CreateItem').length,1);
  assert.match(h.$('status').textContent,/^Exchange принял отправку\./);
  assert.equal(h.$('review').hidden,true);
});

test('Контроль мутации в VM: проверка открытого подтверждения ловит вызов API без guard',async()=>{
  const send="$('send').onclick=()=>{const v=pending;if(!v||busy)return;\n";
  const guard=" if(writeWarning){tell(writeWarning);return;}\n";
  assert.ok(page.includes(send+guard),'Не найден guard для контрольной мутации');
  const mutant=page.replace(send+guard,send);
  assert.equal(mutant.replace(send,send+guard),page);
  async function noConfirm(h,warning){
    await h.$('send').onclick();await idle();
    assert.deepEqual(h.calls,[],'Обработчик не должен вызывать api.*');
    assertReadOnlyRefusal(h,warning);
  }
  const guarded=await harness({version:stable});
  const before=await restrictOpenReview(guarded);
  await noConfirm(guarded,before.warning);
  const unguarded=await harness({version:stable,source:mutant});
  const after=await restrictOpenReview(unguarded);
  await assert.rejects(noConfirm(unguarded,after.warning),{code:'ERR_ASSERTION',
    message:/Обработчик не должен вызывать api\.\*/});
  assert.deepEqual(unguarded.calls,[['meetConfirm',after.token]]);
  assertReadOnlyRefusal(unguarded,after.warning);
});

test('смена ящика заново вызывает inspect и обновляет режим в обе стороны',async()=>{
  const h=await harness({keys:['box-a','box-b']}), warning=realWarning(h);
  await h.select('box-a');assertMode(h,true);
  // Версия в синтетическом Services меняется только для получения двух реальных снимков API.
  h.appinfo.version=stable;
  await h.select('box-b');assertMode(h,false);assertWarning(h,'');
  await h.invite();assertMode(h,false);
  h.appinfo.version=restricted;
  await h.select('box-a');await h.openInvite();assertMode(h,true);assertWarning(h,warning);
  assert.deepEqual(h.inspections,[['',warning],['box-a',warning],['box-b',''],['box-a',warning]]);
});

test('пустой список ящиков: смена выбора и вкладок не повторяет inspect',async()=>{
  const h=await harness({keys:[]}), warning=realWarning(h);
  assert.deepEqual(h.$('owner').children,[]);
  await h.select('');
  await h.$('tabReply').onclick();await h.$('tabPersonal').onclick();await h.$('tabNew').onclick();
  assert.deepEqual(h.calls,[['inspect']]);assert.deepEqual(h.effects,[]);
  assertMode(h,true);assertWarning(h,warning);
});

test('запоздалый unrestricted inspect старого ящика не включает кнопки нового',async()=>{
  const h=await harness({keys:['box-a','box-b']}), warning=realWarning(h);
  await h.select('box-b');
  h.appinfo.version=stable;
  const barrier=h.deferInspect();
  const old=h.select('box-a');
  // Снимок describe уже создан; реальный inspect ещё ждёт чтения журнала.
  await Promise.race([barrier.entered,old]);
  try{
    assert.deepEqual(h.inspections,[['',warning],['box-b',warning]]);
    assert.equal(h.$('owner').disabled,true);
    assertMode(h,true);
    h.appinfo.version=restricted;
    // Воспроизводим синтетическое изменение select и change, пока старый ответ в полёте.
    const newer=h.select('box-b');
    assert.equal(h.$('owner').value,'box-b');
    barrier.release();
    await Promise.all([old,newer]);
  }finally{barrier.release();}
  assert.ok(h.inspections.some(([owner,notice])=>owner==='box-a'&&notice===''),
    'Запоздалый ответ должен действительно содержать пустой writeWarning');
  assert.equal(h.$('owner').value,'box-b');
  assertMode(h,true);assertWarning(h,warning);
  await h.invite();assertMode(h,true);
});

test('контроль мутации в отдельной копии VM: снятие guard формы обнаруживается до API-отказа',async()=>{
  const guard="$('personalForm').onsubmit=e=>{\n e.preventDefault();if(writeWarning)return;";
  assert.ok(page.includes(guard),'Не найден guard для контрольной мутации');
  const copy=page.replace(guard,"$('personalForm').onsubmit=e=>{\n e.preventDefault();");
  const h=await harness({source:copy});
  await h.$('tabPersonal').onclick();fill(h,true);
  await assert.rejects(noWrites(h,()=>submit(h,'personalForm')),{code:'ERR_ASSERTION',
    message:/Обработчик не должен вызывать api\.\*/});
  assert.deepEqual(h.calls.map(([method])=>method),['personalCreate']);
  assert.deepEqual(h.effects,[],'Реальный API отклонил запрос, но вызов уже произошёл');
});
