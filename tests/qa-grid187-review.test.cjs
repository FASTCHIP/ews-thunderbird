'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const read=path=>fs.readFileSync(path,'utf8');
const uiPath='xpi/meetings.js',apiPath='xpi/api.js';
const ui=read(uiPath),apiSource=read(apiPath),html=read('xpi/meetings.html');
// Прежние литералы: meetings-uncertain-wording, attachment-late-response и
// meeting-series-invitation-refusal. Не извлекать ожидаемый текст из продукта.
const uncertain='Exchange мог применить операцию для выбранного экземпляра. Ничего не повторяется автоматически. Перед любым повтором вручную проверьте состояние экземпляра чтением из Exchange.';
const unavailable='Вложение недоступно.';
const series='Ответы на серии и отдельные экземпляры пока не поддерживаются.';
const ews='Не удалось выполнить операцию EWS: ';
const previewPrefix='Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. ';
const owner='owner@example.invalid',organizer='organizer@example.invalid',key='qa187';
const account='synthetic-account',header='<invite@example.invalid>',id='event',token='occ-token';
const date='2032-03-01',start=`${date}T00:00:00Z`,end='2032-03-02T00:00:00Z',audience='SendToNone';
const letter={kind:'request',internetId:header},calendar={kind:'calendar',id};
const file={kind:'file',id:'file',name:'отчёт.txt',size:5,type:'text/plain'};
const info={owner,organizer,subject:'Встреча',start,end,actions:['accept'],attachments:{count:1,listed:[file]}};
const inspect=['inspect'],mail=[inspect,['sendMessage',{type:'exchange-mail-context',key:'fixture'}],['meetMail',account,header]];
const fallback=['meetProposalMail',account,header],calendarLoad=[inspect,['meetList',key,true],['meetInspect',key,calendar]];
const fail=error=>()=>{throw error;};
const coded=(code,message)=>Object.assign(new Error(message),{code});
const bytes=(actual,expected,label)=>assert.deepEqual(Buffer.from(actual,'utf8'),Buffer.from(expected,'utf8'),label);
const sha=value=>createHash('sha256').update(value,'utf8').digest('hex');
function substitute(source,from,to){
  assert.equal(source.split(from).length,2,`Единственный якорь подмены: ${from}`);
  return source.replace(from,()=>to);
}

class Element {
  constructor(tag,raw=''){
    this.tag=tag;this.attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
    this.hidden=this.attrs.has('hidden');this.disabled=this.attrs.has('disabled');
    this.value=this.attrs.get('value')??'';this.checked=false;this.textContent='';this.children=[];this.dataset={};
  }
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);}
  getAttribute(k){return this.attrs.get(k)??null;}
  setAttribute(k,v){this.attrs.set(k,v);}
  removeAttribute(k){this.attrs.delete(k);}
  addEventListener(){}
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const old of [...this.children])old.remove();this.append(...nodes);}
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  querySelectorAll(tag){return this.children.flatMap(n=>[...(n.tag===tag?[n]:[]),...n.querySelectorAll(tag)]);}
}
async function open({hash='',script=ui,stubs={}}={}){
  const nodes=new Map(),calls=[],unexpected=[];
  for(const [,tag,raw,name] of html.matchAll(/<([\w-]+)([^<>]*\bid="([^"]+)"[^<>]*)>/g))nodes.set(name,new Element(tag,raw));
  const $=name=>nodes.get(name)??null;
  const methods={inspect:()=>({calendars:[{key,mail:owner}]}),meetList:()=>[],
    orgList:()=>({items:[{id,start}],pending:[]}),occPending:()=>[],refresh(){},meetProposalMail:()=>null,...stubs};
  const api=new Proxy(methods,{get(target,name){return async(...args)=>{
    calls.push([name,...structuredClone(args)]);
    if(!Object.hasOwn(target,name)){unexpected.push(name);throw Error(`Неожиданный вызов API: ${String(name)}`);}
    return target[name](...args);
  };}});
  const location={hash};
  const ctx=vm.createContext({location,document:{getElementById:$,createElement:tag=>new Element(tag),querySelectorAll:selector=>{
    if(selector!=='button')return [];
    return [...new Set([...nodes.values()].flatMap(n=>[...(n.tag==='button'?[n]:[]),...n.querySelectorAll('button')]))];
  }},browser:{ewsReader:api,runtime:{async sendMessage(message){
    calls.push(['sendMessage',structuredClone(message)]);return {account,header};
  }}},RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},invalidate(){},setEdit(){}}});
  vm.runInContext(read('xpi/organizer-ui.js'),ctx,{filename:'xpi/organizer-ui.js'});
  await vm.runInContext(script,ctx,{filename:uiPath}); // Promise запускающего work().
  assert.equal(vm.runInContext('busy',ctx),false);
  return {$,ctx,location,calls,expect(expected,label){assert.deepEqual(unexpected,[]);assert.deepEqual(calls,expected,label);}};
}

const variants=(code,legacy)=>[
  ['изменённый текст',coded(code,'Другая формулировка.'),true],
  ['код и обёртка EWS',coded(code,ews+'Другая формулировка.'),true],
  ...legacy.flatMap((message,i)=>[
    [`прежняя форма ${i+1} без кода`,new Error(message),true],
    ...['OtherError',null,''].map(other=>[`прежняя форма ${i+1}, код ${JSON.stringify(other)}`,coded(other,message),false]),
  ]),
];
const occCases=variants('OccurrenceUncertain',[ews+'OccurrenceUncertain']);
const seriesCases=variants('SeriesUnsupported',[series]);
const attachmentCases=variants('AttachmentUnavailable',['AttachmentUnavailable',ews+'AttachmentUnavailable']);

async function checkOccurrence(error,recognized,stage,script){
  const view={kind:'occCancel',date,audience,token,owner,subject:info.subject,index:1,old:{start,end}};
  const h=await open({script,stubs:{occCancelPreview:stage==='preview'?fail(error):()=>view,meetConfirm:fail(error)}});
  const {$}=h;
  await $('tabOrg').onclick();$('orgEvent').value=id;$('occDate').value=date;$('occAudience').value=audience;
  const list=[['orgList',key],['occPending',key]];
  const expected=[inspect,...list,['refresh',key],['orgList',key],['occCancelPreview',key,id,{scope:'occurrence',date,audience}]];
  const [selected]=$('orgEvent').selectedOptions;
  assert.equal(selected?.value,id);
  await $('occCancelPreview').onclick();
  if(stage==='preview'&&recognized){
    bytes($('occMessage').textContent,uncertain,'OccurrenceUncertain: видимый исход');
    expected.push(...list);
  }
  h.expect(expected);
  if(stage==='confirm'){
    assert.equal($('review').hidden,false);
    const first=$('send').onclick();await $('send').onclick();await first;
    expected.push(['meetConfirm',token],...list);
  }
  await $('send').onclick();
  if(recognized){
    assert.strictEqual($('orgEvent').selectedOptions[0],selected,'Обновляется только журнал');
    assert.equal($('orgPending').children.length,0);
  }
  bytes($('occMessage').textContent,recognized?uncertain:(stage==='preview'?previewPrefix:'')+error.message,'OccurrenceUncertain: видимый исход');
  assert.equal($('review').hidden,true);
  h.expect(expected,'OccurrenceUncertain: нет повтора preview/confirm');
}
for(const stage of ['preview','confirm'])for(const [name,error,want] of occCases){
  test(`OccurrenceUncertain / ${stage}: ${name}`,()=>checkOccurrence(error,want,stage));
}

async function checkMail(error,recognized,script){
  const h=await open({hash:'#mail-fixture',script,stubs:{meetMail:fail(error)}});
  await h.$('send').onclick();
  h.expect(recognized?mail:[...mail,fallback],'SeriesUnsupported: порядок #mail- и отсутствие повторов');
  bytes(h.$('status').textContent,error.message,'#mail-: исходный текст ошибки');
  assert.equal(h.$('review').hidden,true);
  assert.deepEqual(h.$('verbs').children,[]);
}
for(const [name,error,want] of seriesCases)test(`SeriesUnsupported / #mail-: ${name}`,()=>checkMail(error,want));
test('#mail-: наружу выходит тот же объект; запасной обработчик вызывается только после meetMail',async()=>{
  const error=coded('OtherError','Ошибка чтения приглашения.');
  const secondary=coded('ProposalError','Ошибка распознавания предложения.');
  for(const [first,second,trace,rejected=first] of [
    [error,()=>null,[...mail,fallback]],
    [coded('OtherError',series),()=>null,[...mail,fallback]],
    [error,fail(secondary),[...mail,fallback],secondary],
    [coded('SeriesUnsupported','Изменённый текст.'),fail(secondary),mail],
  ]){
    const h=await open({stubs:{meetMail:fail(first),meetProposalMail:second}});
    h.expect([inspect]);h.calls.length=0;h.location.hash='#mail-fixture';
    await assert.rejects(()=>h.ctx.init(),e=>e===rejected);
    h.expect(trace);
  }
});
test('Загрузка приглашения из календаря: чужая ошибка показана, fallback #mail- не вызывается',async()=>{
  const error=coded('OtherError','Ошибка чтения строки календаря.');
  const h=await open({stubs:{meetInspect:fail(error)}}),{$}=h;
  await $('tabReply').onclick();$('event').value=id;await $('loadEvent').onclick();await $('send').onclick();
  bytes($('status').textContent,error.message,'Исходный отказ meetInspect');
  assert.deepEqual($('verbs').children,[]);assert.equal($('review').hidden,true);h.expect(calendarLoad);
});

async function checkAttachment(kind,error,recognized,script){
  const isMail=kind==='request',method=isMail?'meetAttachmentMail':'meetAttachment';
  const h=await open({script,hash:isMail?'#mail-fixture':'',stubs:{
    meetMail:()=>({key,source:letter,info}),meetInspect:()=>info,[method]:fail(error),
  }}),{$}=h;
  if(!isMail){await $('tabReply').onclick();$('event').value=id;await $('loadEvent').onclick();}
  const reads=isMail?mail:calendarLoad;
  h.expect(reads);
  const buttons=$('replyAttachments').querySelectorAll('button');assert.equal(buttons.length,1,$('status').textContent);
  const [button]=buttons,first=button.onclick();await button.onclick();await first;
  bytes($('replyAttachmentsStatus').textContent,recognized?unavailable:'','AttachmentUnavailable: специальный статус');
  const general=isMail?'Не удалось получить вложение письма или его данные не совпадают со сведениями о письме.':
    'Не удалось получить вложение или его данные не совпадают со сведениями о встрече.';
  bytes($('status').textContent,recognized?'':general,'AttachmentUnavailable: общий статус');
  assert.equal(button.getAttribute('aria-disabled'),null);
  assert.equal($('replyAttachments').querySelectorAll('a').length,0);
  h.expect([...reads,[method,key,isMail?header:id,file.id]],'AttachmentUnavailable: один вызов, без запасной загрузки');
}
for(const kind of ['calendar','request'])for(const [name,error,want] of attachmentCases){
  test(`AttachmentUnavailable / ${kind}: ${name}`,()=>checkAttachment(kind,error,want));
}

// Исторический снимок из qa-grid186-review: карта и весь остаток покрывают api.js.
test('api.js соответствует обоим байтовым снимкам прежнего QA',()=>{
  const firstEntry="AllDayUnsupported:'Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.',\n      ";
  const mapStart='const msg={'+firstEntry;
  const first=apiSource.indexOf('    '+mapStart),last=apiSource.indexOf('\n    if(masterConfirm||personalEdit){',first);
  assert.ok(first>=0&&last>first,'Границы карты meetCall');
  assert.equal(sha(apiSource.slice(first,last)),'4364e429180755db056c4f8b8dc3d08844786559d00ef1e3491d2808488819f0','Карта grid186');
  const rest=substitute(substitute(apiSource,mapStart,'const msg={'),
    "ProposeAllDay:'Для встречи на весь день предложить другое время нельзя. Отправьте ответ без предложения.',",'');
  assert.equal(sha(rest),'4b6760cf74aca36fd80ef29b58d3e332c85bed33d268946d60229fba2f1c1116','Остаток API с изменением темы, места и времени, сверкой дат и проверкой, предпросмотром, подтверждением и сверкой удаления');
});

class ExtensionError extends Error{}
function backend(fields,apiScript=apiSource){
  const calls=[];
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
    Services:{appinfo:{version:'140.0'},vc:{compare:()=>-1},console:{logStringMessage:text=>calls.push(['log',text])}}});
  for(const name of ['core','meeting-wire','meeting-controller','api']){
    const filename=`xpi/${name}.js`;vm.runInContext(name==='api'?apiScript:read(filename),ctx,{filename});
  }
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(ctx.Ews.t),M=node(ctx.Ews.m),S=node(ctx.Ews.soap),addr=mail=>T('Mailbox',[T('EmailAddress',mail)]);
  const itemId=T('ItemId',[],{Id:'letter',ChangeKey:'ck-letter'});
  const itemNode=T('MeetingRequest',[itemId,T('ParentFolderId',[],{Id:'inbox-folder'}),
    ...Object.entries({Subject:info.subject,UID:'uid',Start:start,End:end,IsMeeting:'true',CalendarItemType:'Single',
      InternetMessageId:header,Organizer:[addr(organizer)],RequiredAttendees:[T('Attendee',[addr(owner)])],
      ResponseObjects:[T('AcceptItem'),T('ProposeNewTime')],...fields}).map(([name,value])=>T(name,value))]);
  const response=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[
    M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'}),
  ])])])])});
  const b={key,email:owner,ready:true,gen:1,c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({binding:k=>k===key?b:null,forAccount:a=>a===account?b:null,
    offline:()=>false,ownerStillMatches:()=>true,hash:sha,credentials:async()=>null,
    parser:()=>({parseFromString:doc=>doc}),async call(binding,auth,op,xml){
      calls.push([op]);assert.equal(binding,b);assert.equal(auth,null);
      if(op==='GetFolder'){
        const folder=/<t:DistinguishedFolderId Id="([^"]+)"/.exec(xml)?.[1];
        calls.at(-1).push(folder,/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/.exec(xml)?.[1]??'');
        assert.ok(folder==='calendar'||folder==='inbox');
        return response(op,M('Folders',[T(folder==='calendar'?'CalendarFolder':'Folder',[T('FolderId',[],{Id:folder+'-folder'})])]));
      }
      if(op==='FindItem'){
        calls.at(-1).push(/<m:ParentFolderIds><t:FolderId Id="([^"]+)"/.exec(xml)?.[1],
          /<t:FieldURI FieldURI="([^"]+)"/.exec(xml)?.[1],/<t:Constant Value="([^"]+)"/.exec(xml)?.[1]);
        return response(op,M('RootFolder',[T('Items',[T('MeetingRequest',[itemId])])],{IncludesLastItemInRange:'true'}));
      }
      if(op==='GetItem'){
        const item=/<m:ItemIds><t:ItemId Id="([^"]+)"/.exec(xml)?.[1];
        calls.at(-1).push(item,xml.includes('FieldURI="calendar:IsAllDayEvent"'));
        assert.equal(item,'letter');return response(op,M('Items',[itemNode]));
      }
      assert.fail(`Неожиданный вызов EWS: ${op}`);
    }});

  const api=Object.assign(new ctx.ewsReader(),{ensure:async()=>{calls.push(['ensure']);},meet:ctl});
  return {reader:api.getAPI({}).ewsReader,ctl,calls};
}
const mailReads=[['ensure'],['GetFolder','calendar',''],['GetFolder','calendar',owner],['GetFolder','inbox',''],
  ['GetFolder','inbox',owner],['FindItem','inbox-folder','message:InternetMessageId','&lt;invite@example.invalid&gt;'],
  ['GetItem','letter',false]];
async function checkMailSource(code,fields,message,apiScript){
  const {reader,ctl,calls}=backend(fields,apiScript);
  const error=await reader.meetMail(account,header).then(()=>assert.fail('Ожидался отказ meetMail'),e=>e);
  assert.ok(error instanceof ExtensionError);
  if(message)bytes(error.message,message,'Прежний текст SeriesUnsupported из API');
  assert.deepEqual(calls,mailReads);assert.equal(ctl.previews.size,0);
  assert.equal(error.code,code,'Машинный код публичного meetMail');
}
const seriesFields={CalendarItemType:'Occurrence',HasBeenProcessed:'true'};
for(const [code,fields,message] of [
  ['Stale',{IsOutOfDate:'true',IsDelegated:'true',CalendarItemType:'Occurrence'}],
  ['WrongPrincipal',{IsDelegated:'true',IsMeeting:'false',CalendarItemType:'Occurrence'}],
  ['NotInvitation',{IsMeeting:'false',CalendarItemType:'Occurrence',HasBeenProcessed:'true'}],
  ['SeriesUnsupported',seriesFields,series],
])test(`Реальный meetMail: приоритет ${code} при нескольких нарушенных условиях`,()=>checkMailSource(code,fields,message));
test('Письмо без linked не даёт allDay даже с IsAllDayEvent в синтетическом ответе',async()=>{
  const {reader,ctl,calls}=backend({IsAllDayEvent:'true'});
  const {info}=await reader.meetMail(account,header);
  assert.equal(Object.hasOwn(info,'allDay'),false);assert.equal(info.proposable,true);
  assert.deepEqual(calls,mailReads);assert.equal(ctl.previews.size,0);
});

// Чужой тест регистрируется без изменений. Запускаем выбранную исходную проверку
// сначала штатно, затем с одной подменой входного модуля; остальные проверки идут обычным node --test.
function registered(path,name,input,source){
  const found=[];let reads=0;
  vm.compileFunction(read(path),['require'],{filename:path})(mod=>{
    if(mod==='node:test')return {test(label,run){if(label===name)found.push(run);}};
    if(mod==='node:fs')return {...fs,readFileSync(path,...args){if(path===input){reads++;return source;}return fs.readFileSync(path,...args);}};
    return require(mod);
  });
  assert.equal(reads,1);assert.equal(found.length,1);return found[0];
}
const firstLine=(error,label)=>error.code==='ERR_ASSERTION'&&error.message.split('\n')[0]===label;
const textOnly=code=>substitute(ui,`e?.code==='${code}'||(e?.code===undefined&&`,'(');
for(const [name,run,script,label] of [
  ['OccurrenceUncertain',s=>checkOccurrence(occCases[0][1],true,'preview',s),textOnly('OccurrenceUncertain'),'OccurrenceUncertain: видимый исход'],
  ['SeriesUnsupported',s=>checkMail(seriesCases[0][1],true,s),textOnly('SeriesUnsupported'),'SeriesUnsupported: порядок #mail- и отсутствие повторов'],
  ['AttachmentUnavailable',s=>checkAttachment('request',attachmentCases[0][1],true,s),textOnly('AttachmentUnavailable'),'AttachmentUnavailable: специальный статус'],
])test(`Отрицательный контроль ${name}: только прежний текст`,async t=>{
  await run(ui);await assert.rejects(()=>run(script),error=>firstLine(error,label));
  t.diagnostic(`1/1 ожидаемый отказ: ${label}`);
});
test('Отрицательный контроль существующей классификации: только прежний текст серии',async t=>{
  const path='tests/meetings-error-classification-codes.test.cjs',name='SeriesUnsupported: код с изменённым текстом';
  await registered(path,name,uiPath,ui)();
  const run=registered(path,name,uiPath,textOnly('SeriesUnsupported'));
  const label='Приглашение-серия не передаётся в meetProposalMail';
  await assert.rejects(run,error=>firstLine(error,label)&&error.actual.at(-1)[0]==='meetProposalMail');
  t.diagnostic(`1/1 ожидаемый отказ: ${label}`);
});
test('Отрицательный контроль meetMail: прежний текст серии остаётся, код потерян',async t=>{
  const anchor="if(code!==args[0]&&(known||(method==='orgMasterRosterPreview'&&typeof code==='string')))setEwsErrorCode(error,code);";
  const mutant=substitute(apiSource,anchor,anchor.replace('if(',"if(code!=='SeriesUnsupported'&&"));
  const run=script=>checkMailSource('SeriesUnsupported',seriesFields,series,script);
  await run(apiSource);
  const label='Машинный код публичного meetMail';
  await assert.rejects(()=>run(mutant),error=>firstLine(error,label)&&error.expected==='SeriesUnsupported'&&error.actual===undefined);
  t.diagnostic(`1/1 ожидаемый отказ: ${label} — undefined вместо SeriesUnsupported`);
});
test('Отрицательный контроль существующей parity: удалить машинный код BETA_READONLY',async t=>{
  const path='tests/tb163-grid186-parity.test.cjs';
  const name='TB163.0: allDay на linked: необработанное письмо — публичный meetReply отказывает до EWS';
  const anchor="    const error=new ExtensionUtils.ExtensionError(BETA_READONLY);\n    setEwsErrorCode(error,'BETA_READONLY');\n    throw error;";
  const mutant=substitute(apiSource,anchor,anchor.replace("    setEwsErrorCode(error,'BETA_READONLY');\n",''));
  await registered(path,name,apiPath,apiSource)();
  await assert.rejects(registered(path,name,apiPath,mutant),{
    code:'ERR_ASSERTION',expected:'BETA_READONLY',actual:undefined,
  });
  t.diagnostic('1/1 ожидаемый отказ: error.code — undefined вместо BETA_READONLY');
});
