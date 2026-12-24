'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const files={ui:'meetings.js',html:'meetings.html',ctl:'meeting-controller.js',wire:'meeting-wire.js',core:'core.js',api:'api.js'};
const sources=Object.fromEntries(Object.entries(files).map(([k,name])=>[k,readFileSync(`xpi/${name}`,'utf8')]));
function substitute(source,from,to){
  assert.equal(source.split(from).length,2,`Неоднозначный якорь: ${from}`);
  return source.replace(from,()=>to);
}
function verify(name,run,controls=[]){
  test(name,()=>run(sources));
  for(const [message,file,from,to] of controls)test(`Контроль: ${message}`,async()=>{
    const mutated={...sources,[file]:substitute(sources[file],from,to)};
    await assert.rejects(async()=>run(mutated),e=>e.code==='ERR_ASSERTION' && e.message.split('\n')[0]===message);
  });
}
function load(s,ctx,...keys){for(const k of keys)vm.runInContext(s[k],ctx,{filename:`xpi/${files[k]}`});}
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const reason='Для встречи на весь день предложить другое время нельзя: ответ уйдёт без нового времени.';
const apiReason='Для встречи на весь день предложить другое время нельзя. Отправьте ответ без предложения.';
const owner='owner@example.invalid',org='org@example.invalid',key='qa-mailbox';
const start='2032-03-01T00:00:00Z',end='2032-03-02T00:00:00Z';
const calendar={kind:'calendar',id:'event'},mail={kind:'request',internetId:'<invite@example.invalid>'};
const proposal={start:'2032-03-01T12:00:00.000Z',end:'2032-03-01T13:00:00.000Z',comment:'Перенос'};
const info={owner,organizer:org,subject:'Встреча',actions:['accept'],start,end,proposable:true};

function element(tag,attrs='',text=''){
  return {tag,attrs,textContent:text,hidden:/(?:^|\s)hidden(?:\s|$)/.test(attrs),value:'',checked:false,dataset:{},children:[],
    append(n){this.children.push(n);},replaceChildren(){this.children=[];},querySelectorAll(name){return this.children.filter(n=>n.tag===name);}};
}
async function page(s){
  const nodes=new Map(),calls=[];
  for(const [,tag,attrs,id,text] of s.html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>([^<]*)/g)){
    nodes.set(id,element(tag,attrs,text));
  }
  const $=id=>nodes.get(id)??null;
  const ctx=vm.createContext({document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
    browser:{ewsReader:{async inspect(){calls.push(['inspect']);return {calendars:[{key,mail:owner}]};},
      async meetReply(...args){calls.push(['meetReply',...structuredClone(args)]);return {...info,kind:'reply',action:args[2],proposal:args[3],note:args[4],recipients:[org],token:'token'};},
      async meetConfirm(...args){calls.push(['meetConfirm',...args]);return {accepted:true,verified:true};}}},
    location:{hash:''},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){},wallState:()=>''},
    OrganizerUI:{bind(){},reset(){},isAction:()=>false},key});
  load(s,ctx,'ui');
  await settle();
  assert.deepEqual(calls.splice(0),[['inspect']]);
  return {$,ctx,calls,show(v,source=calendar){Object.assign(ctx,{v,sourceArg:source});vm.runInContext('showInfo(v,sourceArg,key)',ctx);},
    reply:()=>$('verbs').children.find(b=>b.dataset.action==='accept').onclick()};
}
const resetFields=['proposeStart','proposeEnd','proposeComment','replyComment'];
const syncCondition="$('proposeBox')?.hidden===false&&!!$('proposeOn')?.checked";
const local=iso=>{const d=new Date(iso),p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;};
verify('UI: showProposal очищает форму; программная отметка не скрывает комментарий и не даёт отправить предложение',async s=>{
  const h=await page(s),{$}=h,note=$('proposeAllDayNote');
  assert.equal(note?.tag,'p','разметка причины');
  assert.equal(note.hidden,true,'причина изначально скрыта');
  h.show(info);
  $('proposeOn').checked=true;
  for(const id of resetFields)$(id).value='старое значение';
  // Прямой вызов: очистку нельзя случайно делегировать сбросу при переключении приглашения.
  h.ctx.day={...info,allDay:true};
  vm.runInContext('showProposal(day)',h.ctx);
  assert.equal($('proposeBox').hidden,true,'блок предложения скрыт');
  assert.equal($('proposeOn').checked,false,'отметка снята');
  for(const id of resetFields)assert.equal($(id).value,'',`очищено ${id}`);
  assert.equal(note.hidden,false,'причина видима');
  assert.equal(note.textContent,reason,'точный текст причины');
  $('replyComment').value='  Приду  ';
  $('proposeStart').value=local(proposal.start);
  $('proposeEnd').value=local(proposal.end);
  $('proposeOn').checked=true;
  $('proposeOn').onchange();
  const visibility=()=>[$('replyCommentRow').hidden,$('replyComment').hidden,$('commentNote').hidden];
  assert.deepEqual(visibility(),[false,false,false],'syncComment оставляет комментарий видимым');
  let thrown;
  try{vm.runInContext('replyProposal()',h.ctx);}catch(e){thrown=e;}
  assert.equal(thrown?.message,note.textContent,'replyProposal возвращает ту же причину');
  await h.reply();
  assert.equal($('status').textContent,reason,'причина в статусе отказа');
  assert.deepEqual(visibility(),[false,false,false],'отказ оставляет комментарий видимым');
  assert.equal($('review').hidden,true);
  await $('send').onclick();
  assert.deepEqual(h.calls.splice(0),[],'отказ не вызывает API');
  $('proposeOn').checked=false;
  await h.reply();
  await $('send').onclick();
  assert.deepEqual(h.calls,[['meetReply',key,calendar,'accept',undefined,'Приду'],['meetConfirm','token']]);
},[
  ['разметка причины','html','<p id="proposeAllDayNote"','<div id="proposeAllDayNote"'],
  ['блок предложения скрыт','ui',"const b=$('proposeBox');if(b)b.hidden=true;","const b=$('proposeBox');if(b)b.hidden=false;"],
  ['отметка снята','ui',"if(o)o.checked=false;","if(o)o.checked=true;"],
  ...resetFields.map(id=>[`очищено ${id}`,'ui',`['${resetFields.join("','")}']`,`['${resetFields.filter(x=>x!==id).join("','")}']`]),
  ['точный текст причины','ui',"refusal.hidden?'':allDayProposalRefusal","refusal.hidden?'':'Другой текст'"],
  ['syncComment оставляет комментарий видимым','ui',syncCondition,"!!$('proposeOn')?.checked"],
  ['replyProposal возвращает ту же причину','ui','if(proposalAllDay)throw Error(allDayProposalRefusal);',''],
  ['отказ оставляет комментарий видимым','ui','if(proposalAllDay)throw Error(allDayProposalRefusal);',"if(proposalAllDay){$('replyCommentRow').hidden=true;throw Error(allDayProposalRefusal);}"]
]);
verify('UI: без свойства allDay предложение и прежние подсказки ответа сохраняются',async s=>{
  const h=await page(s),{$}=h;
  h.show({...info,allDay:true});h.show(info);
  assert.equal($('proposeBox').hidden,false,'без флага блок доступен');
  assert.equal($('proposeAllDayNote').hidden,true);
  assert.equal($('proposeAllDayNote').textContent,'');
  assert.equal($('proposeOn').checked,false);
  assert.deepEqual([$('proposeStart').value,$('proposeEnd').value],[local(start),local(end)]);
  const hints={commentNote:'При отправке ответа комментарий включается в письмо. Доставку текста Exchange не подтверждает.',
    proposeNote:'При отправке ответа новое время передаётся только как предложение; решение принимает организатор.',
    replyAttachmentsHint:'Сведения о вложениях появятся после открытия приглашения, если в нём есть вложения.',
    fromMail:'Открыто из письма. Отвечает именно тот ящик, в который оно пришло.'};
  for(const [id,text] of Object.entries(hints))assert.equal($(id)?.textContent,text,`прежняя подсказка ${id}`);
  for(const id of ['proposeOn','proposeStart','proposeEnd','proposeComment'])assert.match($(id).attrs,/aria-describedby="proposeNote"/);
  assert.match($('replyComment').attrs,/aria-describedby="commentNote proposeAllDayNote"/);
  $('proposeOn').checked=true;$('proposeOn').onchange();
  assert.equal($('replyCommentRow').hidden,true);
  $('proposeStart').value=local(proposal.start);$('proposeEnd').value=local(proposal.end);
  $('proposeComment').value='  Перенос  ';
  await h.reply();
  assert.deepEqual(h.calls,[['meetReply',key,calendar,'accept',proposal,undefined]]);
},[
  ['без флага блок доступен','ui','const allDay=info.allDay===true;','const allDay=info.allDay!==false;'],
  ['прежняя подсказка commentNote','html','id="commentNote"','id="otherNote"'],
  ['прежняя подсказка proposeNote','html','решение принимает организатор.','решение изменено.']
]);

const dayField='<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>';
const calendarTrace=[['auth'],['GetFolder','calendar',''],['GetFolder','calendar',owner],['GetItem','event',true]];
const mailTrace=[...calendarTrace.slice(0,3),['GetFolder','inbox',''],['GetFolder','inbox',owner],
  ['FindItem','inbox-folder','&lt;invite@example.invalid&gt;'],['GetItem','letter',false]];
function controller(s,options={}){
  const cfg={allDay:true,linked:true,processed:true,proposable:true,mine:'NoResponseReceived',ck:'ck-event',...options};
  const ctx=vm.createContext({});load(s,ctx,'core','wire','ctl');
  const {Ews:E,MeetingWire:W}=ctx,trace=[],docs=new Map();
  let saved={},tokens=0;
  const node=namespaceURI=>(localName,body=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(body)?body:[],textContent:typeof body==='string'?body:'',getAttribute:k=>attrs[k]??null});
  const T=node(E.t),M=node(E.m),S=node(E.soap),mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const itemId=(id,ck)=>T('ItemId',[],{Id:id,ChangeKey:ck});
  const result=(op,payload)=>{
    const token=`response-${docs.size}`;
    docs.set(token,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[
      M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])])])])});
    return token;
  };
  const binding={key,email:owner,hash:'mailbox',ready:true,gen:1,rows:[calendar],c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>{trace.push(['auth']);return null;},parser:()=>({parseFromString(token,mime){
      assert.equal(mime,'application/xml');assert.ok(docs.has(token));return docs.get(token);}}),hash:sha,
    uuid:()=>`token-${++tokens}`,refresh:k=>trace.push(['refresh',k]),
    readJournal:async()=>{trace.push(['journal:read']);return structuredClone(saved);},
    saveJournal:async(_,entries)=>{trace.push(['journal:save',structuredClone(entries)]);saved=structuredClone(entries);},
    async call(b,auth,op,body){
      assert.equal(b,binding);assert.equal(auth,null);assert.match(body,new RegExp(`<m:${op}[\\s>]`));
      const take=re=>re.exec(body)?.[1];
      if(op==='GetFolder'){
        const name=take(/<t:DistinguishedFolderId Id="([^"]+)"/);
        trace.push([op,name,take(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)??'']);
        return result(op,M('Folders',[T(name==='calendar'?'CalendarFolder':'Folder',[T('FolderId',[],{Id:`${name}-folder`})])]));
      }
      if(op==='FindItem'){
        trace.push([op,take(/<t:FolderId Id="([^"]+)"/),take(/<t:Constant Value="([^"]+)"/)]);
        return result(op,M('RootFolder',[T('Items',[T('MeetingRequest',[itemId('letter','ck-letter')])])],{IncludesLastItemInRange:'true'}));
      }
      if(op==='GetItem'){
        const id=take(/<m:ItemIds><t:ItemId Id="([^"]+)"/),letter=id==='letter';
        assert.ok(letter||id==='event');trace.push([op,id,body.includes(dayField)]);
        const responses=[...(cfg.noAction?[]:[T('AcceptItem')]),...(cfg.proposable?[T('ProposeNewTime')]:[])];
        const fields=[T('Subject',info.subject),T('UID','uid'),T('Start',start),T('End',end),T('IsMeeting','true'),
          T('CalendarItemType','Single'),T('Organizer',[mailbox(org)]),T('RequiredAttendees',[T('Attendee',[mailbox(owner)])]),
          T('MyResponseType',cfg.mine),T('ResponseObjects',responses)];
        if(letter){
          fields.push(T('InternetMessageId',mail.internetId),T('HasBeenProcessed',String(cfg.processed)));
          if(cfg.linked)fields.push(T('AssociatedCalendarItemId',[],{Id:'event'}));
        }
        if((letter?cfg.letterDay:cfg.allDay)!==undefined)fields.push(T('IsAllDayEvent',String(letter?cfg.letterDay:cfg.allDay)));
        return result(op,M('Items',[T(letter?'MeetingRequest':'CalendarItem',[itemId(id,letter?'ck-letter':cfg.ck),
          T('ParentFolderId',[],{Id:letter?'inbox-folder':'calendar-folder'}),...fields])]));
      }
      trace.push([op,body]);
      if(op==='CreateItem')throw new E.Fault('Timeout'); // Синтетически потерянный ACK оставляет настоящий pending.
      assert.fail(`Неожиданный вызов: ${op}`);
    }});
  return {cfg,ctl,trace,W,journal:()=>JSON.stringify(saved),seed:e=>{saved=structuredClone(e);},
    preview:(source=calendar,action='accept',p=proposal,c)=>ctl.previewReply(key,source,action,p,c)};
}
async function refusal(promise,expected,label){
  const actual=await promise.then(()=>'<успех>',e=>{if(typeof e.code!=='string')throw e;return e.code;});
  assert.equal(actual,expected,label);
}
const previewProposable="if(proposal&&v.d.proposable!==true)this.fail('NotProposable');";
const previewDay="if(proposal&&(v.linked??v.reference).allDay===true)this.fail('ProposeAllDay');";
const confirmProposable="if(p.proposal&&target.d.proposable!==true)this.fail('NotProposable');";
const confirmDay="if(p.proposal&&(target.linked??target.reference).allDay===true)this.fail('ProposeAllDay');";
const stale="if(!pend&&target.stamp!==p.stamp)this.fail('Stale');";
const pair=(a,b,indent=4)=>a+'\n'+' '.repeat(indent)+b;
const journalReads=count=>Array.from({length:count},()=>['journal:read']);
verify('previewReply: приоритет проверок и точная трасса, в том числе при уже применённом ответе',async s=>{
  for(const [action,p,c,opts,code,trace] of [
    ['unknown',{},'текст',{},'InvalidAction',[]],
    ['accept',{},'текст',{},'InvalidProposal',['auth']],
    ['accept',proposal,'текст',{proposable:false},'CommentConflict',['auth']],
    ['accept',proposal,undefined,{proposable:false},'NotProposable',null],
    ['accept',proposal,undefined,{mine:'Accept'},'ProposeAllDay',null],
    ['accept',proposal,undefined,{},'ProposeAllDay',null]
  ]){
    const h=controller(s,opts);
    await refusal(h.preview(calendar,action,p,c),code,`preview: ${code}`);
    assert.deepEqual(h.trace,trace?trace.map(x=>[x]):calendarTrace,`трасса preview: ${code}`);
    assert.equal(h.ctl.previews.size,0);
    assert.equal(h.journal(),'{}');
  }
  const h=controller(s,{noAction:true});
  const old={at:Date.now(),state:'pending',sig:'old'};
  h.seed({old});
  await refusal(h.preview(),'ProposeAllDay','preview: отказ до NoReply');
  assert.deepEqual(h.trace,calendarTrace,'preview: ни одного обращения к журналу');
  assert.equal(h.journal(),JSON.stringify({old}));
  const linked=controller(s);
  await refusal(linked.preview(mail),'ProposeAllDay','preview: обработанное письмо');
  assert.deepEqual(linked.trace,[...mailTrace,calendarTrace.at(-1)]);
},[
  ['preview: InvalidAction','ctl',"if(!Object.hasOwn(this.W.response,action))this.fail('InvalidAction');",''],
  ['preview: InvalidProposal','ctl','?null:W.proposal(input);','?null:input;'],
  ['preview: CommentConflict','ctl',"if(proposal&&given)this.fail('CommentConflict');",''],
  ['preview: NotProposable','ctl',pair(previewProposable,previewDay),pair(previewDay,previewProposable)],
  ['preview: ProposeAllDay','ctl',previewDay,''],
  ['трасса preview: ProposeAllDay','ctl',previewDay,`await this.get(ctx.b,'test');${previewDay}`]
]);

const alias=sha(JSON.stringify(['uncertain-rsvp',key,'uid',start,org,'accept']));
const sig=sha(JSON.stringify(['rsvp',key,'uid',start,org,'accept','ck-event',proposal.start,proposal.end,proposal.comment]));
verify('confirm: ранее записанный pending сохраняется без повторной команды даже при изменённом stamp/применённом ответе',async s=>{
  for(const mine of ['NoResponseReceived','Accept']){
    const h=controller(s,{allDay:false});
    const first=await h.preview();
    assert.deepEqual(h.trace.splice(0),calendarTrace);
    await refusal(h.ctl.confirm(first.token),'Uncertain','первый ACK потерян');
    const snapshot=JSON.parse(h.journal()),entry=snapshot[sig];
    assert.ok(Number.isFinite(entry?.at));
    assert.deepEqual(snapshot,{[sig]:{at:entry.at,state:'pending',ck:'ck-event',uid:'uid',org,start,sig,action:'accept'},[alias]:entry});
    assert.deepEqual(h.trace.splice(0),[...calendarTrace,...journalReads(4),['journal:save',snapshot],
      ['CreateItem',h.W.reply('accept','event','ck-event',proposal)]]);
    const retry=await h.preview();
    assert.deepEqual(h.trace.splice(0),calendarTrace);
    const before=h.journal();
    h.cfg.allDay=true;h.cfg.mine=mine;
    await refusal(h.ctl.confirm(retry.token),'ProposeAllDay','confirm: отказ при pending');
    assert.deepEqual(h.trace.splice(0),[...calendarTrace,['journal:read']],'confirm: только чтение');
    assert.equal(h.journal(),before,'confirm: журнал не изменился');
    await refusal(h.ctl.confirm(retry.token),'PreviewExpired','confirm: токен одноразовый');
    assert.deepEqual(h.trace,[]);
  }
},[
  ['confirm: отказ при pending','ctl',confirmDay,''],
  ['confirm: только чтение','ctl',confirmDay,`if(p.proposal&&target.reference.allDay===true){await this.clearReply(b,pendingAlias,pend);this.fail('ProposeAllDay');}`],
  ['confirm: токен одноразовый','ctl','this.previews.delete(token);if(!p','if(!p']
]);

verify('Прежние развилки отказов preview/confirm и точный stamp без allDay',async s=>{
  for(const source of [calendar,mail])for(const allDay of [undefined,false,true]){
    const h=controller(s,{allDay}),letter=source===mail;
    const v=await h.preview(source,'accept',null);
    const id=letter?'letter':'event';
    assert.equal(h.ctl.previews.get(v.token).stamp,sha(JSON.stringify([key,letter?'inbox-folder':'calendar-folder',id,
      `ck-${id}`,'uid',org,[owner],start,end,['accept'],letter?'event':'',letter?'ck-event':'','event',['accept'],'NoResponseReceived'])),'прежний stamp');
    assert.deepEqual(h.trace,letter?[...mailTrace,calendarTrace.at(-1)]:calendarTrace);
  }
  for(const [cfg,pending,code] of [
    [{mine:'Accept'},true,'AlreadyReplied'],[{noAction:true},true,'Uncertain'],[{noAction:true},false,'NoReply']
  ]){
    const h=controller(s,{allDay:false,...cfg}),snapshot={[alias]:{at:Date.now(),state:'pending'}};
    if(pending)h.seed(snapshot);
    await refusal(h.preview(),code,`прежний preview: ${code}`);
    assert.deepEqual(h.trace,[...calendarTrace,['journal:read'],...(code==='AlreadyReplied'?[['journal:read'],['journal:save',{}]]:[])]);
  }
  for(const [flags,pending,code] of [
    [{allDay:true,ck:'ck-new',proposable:false},false,'Stale'],
    [{allDay:true,proposable:false},false,'NotProposable'],
    [{allDay:true,proposable:false,ck:'ck-new'},true,'NotProposable'],
    [{allDay:true},false,'ProposeAllDay'],
    [{noAction:true},true,'Uncertain'],
    [{mine:'Accept'},true,'AlreadyReplied']
  ]){
    const h=controller(s,{allDay:false}),v=await h.preview();h.trace.length=0;
    if(pending)h.seed({[alias]:{at:Date.now(),state:'pending',ck:'different',uid:'uid',org,sig}});
    const before=h.journal();Object.assign(h.cfg,flags);
    await refusal(h.ctl.confirm(v.token),code,`confirm: приоритет ${code}`);
    assert.deepEqual(h.trace,[...calendarTrace,['journal:read'],
      ...(['Uncertain','AlreadyReplied'].includes(code)?[['journal:read']]:[]),
      ...(code==='AlreadyReplied'?[['journal:read'],['journal:save',{}],['refresh',key]]:[])]);
    assert.equal(h.journal(),code==='AlreadyReplied'?'{}':before);
  }
},[
  ['прежний stamp','ctl','reference.id,reference.actions,mine]','reference.id,reference.actions,mine,d.allDay,linked?.allDay]'],
  ['confirm: приоритет Stale','ctl',pair(stale,confirmProposable,6),pair(confirmProposable,stale,6)],
  ['confirm: приоритет NotProposable','ctl',pair(confirmProposable,confirmDay,6),pair(confirmDay,confirmProposable,6)]
]);

verify('confirm: прежние приоритеты квитанции, применённого ответа, NoReply и Uncertain',async s=>{
  const now=Date.now(),receipt={at:now,state:'sent',verified:true},
    prior={at:now,state:'pending',ck:'другой ck',uid:'uid',org,start,sig,action:'accept'};
  const h=controller(s,{allDay:false}),v=await h.preview();h.trace.length=0;
  h.seed({[sig]:receipt,[alias]:prior});h.cfg.mine='Accept';
  const result=await h.ctl.confirm(v.token).catch(e=>e.code);
  assert.deepEqual(typeof result==='object'?{...result}:result,{accepted:true,duplicate:true,verified:true},'квитанция раньше AlreadyReplied');
  assert.deepEqual(h.trace,[...calendarTrace,...journalReads(2)]);
  assert.equal(h.journal(),JSON.stringify({[sig]:receipt,[alias]:prior}));

  for(const noAction of [true,false]){
    const h=controller(s,{allDay:false}),v=await h.preview(),entries={other:prior};h.trace.length=0;
    h.cfg.noAction=noAction;h.seed(entries);
    if(noAction){
      // Нормально изменение действий сначала даёт Stale. Синтетически задаём актуальный stamp,
      // чтобы проверить downstream-развилку при одновременных NoReply и конфликте журнала.
      h.ctl.previews.get(v.token).stamp=sha(JSON.stringify([key,'calendar-folder','event','ck-event','uid',org,
        [owner],start,end,[],'','','event',[],'NoResponseReceived']));
    }
    await refusal(h.ctl.confirm(v.token),noAction?'NoReply':'Uncertain',noAction?'NoReply раньше конфликта':'конфликт без отправки');
    assert.deepEqual(h.trace,[...calendarTrace,...journalReads(noAction?2:3)],'трасса прежнего отказа');
    assert.equal(h.journal(),JSON.stringify(entries));
  }
},[
  ['квитанция раньше AlreadyReplied','ctl',"if(old?.state==='sent')return {accepted:true,duplicate:true,verified:!!old.verified};\n    const undo=new Map(),applied=",
    "if(!pend&&old?.state==='sent')return {accepted:true,duplicate:true,verified:!!old.verified};\n    const undo=new Map(),applied="],
  ['NoReply раньше конфликта','ctl',"if(target&&!pend&&!target.actions.includes(p.action))this.fail('NoReply');",'']
]);

verify('Ограничение: письмо без linked с датами от полуночи оставляет предложение доступным',async s=>{
  const h=controller(s,{linked:false,processed:false,letterDay:true});
  const info=await h.ctl.inspectInvitation(key,mail);
  assert.deepEqual(h.trace.splice(0),mailTrace,'письмо читается без флага и без linked');
  assert.equal(Object.hasOwn(info,'allDay'),false,'письмо без linked не даёт allDay');
  const ui=await page(s);ui.show(info,mail);
  assert.equal(ui.$('proposeBox').hidden,false,'письмо без linked: предложение доступно');
  const v=await h.preview(mail);
  assert.deepEqual({...v.proposal},proposal);
  assert.deepEqual(h.trace,mailTrace);
  assert.equal(h.journal(),'{}');
},[['письмо без linked не даёт allDay','wire',"const days=checkAllDay?kids(it,t,'IsAllDayEvent'):[]","const days=kids(it,t,'IsAllDayEvent')"]]);

verify('Закрыто в grid186: для необработанного письма с all-day linked и карточка, и контроллер отказывают в предложении',async s=>{
  const h=controller(s,{processed:false});
  const v=await h.ctl.inspectInvitation(key,mail);
  assert.equal(v.allDay,true,'карточка видит all-day по связанному элементу');
  const ui=await page(s);ui.show(v,mail);
  assert.equal(ui.$('proposeBox').hidden,true,'UI прячет предложение');
  assert.deepEqual(h.trace.splice(0),[...mailTrace,calendarTrace.at(-1)],'инспекция: только чтения');
  await refusal(h.preview(mail),'ProposeAllDay','preview отказывает, а не пропускает предложение');
  assert.equal(h.ctl.previews.size,0,'токен не выдан');
  assert.deepEqual(h.trace,[...mailTrace,calendarTrace.at(-1)],'preview: только чтения, записей нет');
  assert.equal(h.journal(),'{}','журнал не изменён');
},[
  ['preview отказывает, а не пропускает предложение','ctl',previewDay,"if(proposal&&v.reference.allDay===true)this.fail('ProposeAllDay');"],
  ['карточка видит all-day по связанному элементу','ctl','source=v.linked??v.reference??d','source=v.reference??d']
]);

const apiEntry=`ProposeAllDay:'${apiReason}',`;
// grid185 добавил первый ключ карты; grid186 изменил общую ветку meetCall (сохранение известного code),
// поэтому снимок остатка переснят: изменение meetCall проверяется отдельно в tests/api-error-code-contract.test.cjs.
const apiAllDayEntry="const msg={AllDayUnsupported:'Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.',\n      ";
verify('API: точный новый текст, остальные байты файла зафиксированы и публичные имена совпадают со схемой',async s=>{
  class ExtensionError extends Error{}
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
    Services:{appinfo:{version:'140.0'},vc:{compare:()=>-1}}});
  load(s,ctx,'core','api');
  const calls=[],api=Object.assign(new ctx.ewsReader(),{ensure:async()=>{},meet:{previewReply(...args){
    calls.push(['previewReply',...args]);throw new ctx.Ews.Fault('ProposeAllDay');}}});
  const reader=api.getAPI({}).ewsReader;
  // Схема — независимый контракт имён; снимок байтов — локальная фиксация остатка, не историческая копия.
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(x=>x.namespace==='ewsReader');
  assert.deepEqual(Object.keys(reader).sort(),[...schema.functions,...schema.events].map(x=>x.name).sort(),'публичный набор API');
  await assert.rejects(()=>reader.meetReply(key,calendar,'accept',proposal),{message:apiReason},'точный текст API');
  assert.deepEqual(calls,[['previewReply',key,calendar,'accept',proposal,undefined]]);
  const rest=s.api.split(apiAllDayEntry).join('const msg={').split(apiEntry).join('');
  assert.equal(sha(rest),
    // a002: к остатку добавлены ровно два метода чтения personalList и personalInspect.
    // a052: только personalList принимает необязательный признак withCoverage.
    // a058: только meetList добавляет тот же необязательный признак withCoverage.
    // a060: только один новый маршрут чтения personalSubjectPreview.
    // a067: три маршрута редактирования темы, проверка токена и защита meetCall.
    // a068: personalSubjectReconcile и его ограничение в meetCall.
    // a069: добавлен только маршрут чтения personalLocationPreview.
    // a070: отдельное сохранение места и общий барьер подтверждения.
    // a071: только один новый маршрут чтения personalTimePreview.
    // a072: отдельное подтверждение переноса времени.
    // a074: только проверка права удаления и валидация на обеих границах.
    // a077: предпросмотр перемещения и локальный отзыв, без подтверждения.
    // a078: список попыток и сверка без повтора.
    // a079: отдельное подтверждение перемещения только по токену.
    // a080: отдельная строгая сверка дат без токена и записи.
    // a116: подтверждение и сверка совместного изменения темы, места и времени.
    // a129: отдельная сверка переноса с одной текстовой правкой, без записи.
    // a131: только обзор переноса с одной текстовой правкой и локальный отзыв.
    // a134: сверка неподтверждённого переноса с одной текстовой правкой без повторной записи.
    // a145: адресный поиск личной попытки в одном снимке, без записи.
    // a180: фабрика, контекст с пятью методами и освобождение при остановке.
    // a181: адресное уведомление при отзыве, проверка и закрытие контекстов.
    // a209: проекция дат серии в ReaderMeetingController без новых методов getAPI.
    'bc5ca11e73d6a861fa6603f3c08e19dfcf83f25708a689717623dc14335161dd','байты api.js без ProposeAllDay и AllDayUnsupported');
},[
  ['точный текст API','api',apiEntry,"ProposeAllDay:'Другой текст.',"],
  ['публичный набор API','api','return {ewsReader:{','return {ewsReader:{extra(){},'],
  ['байты api.js без ProposeAllDay и AllDayUnsupported','api','Exchange не разрешает предлагать другое время для этой встречи',
    'Exchange запрещает предлагать другое время для этой встречи']
]);
