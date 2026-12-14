'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const read=path=>readFileSync(path,'utf8');
const src=name=>read(`xpi/${name}.js`);
const ctl=src('meeting-controller'), api=src('api'), wire=src('meeting-wire'), occ=src('occurrence-controller');
const sha=value=>createHash('sha256').update(value,'utf8').digest('hex');
const plain=structuredClone;
const swap=(s,from,to)=>{
  assert.equal(s.split(from).length,2,`Якорь должен быть единственным: ${from}`);
  return s.replace(from,()=>to);
};
function check(name,run,controls=[]){
  test(name,()=>run());
  for(const [label,slot,from,to] of controls)test(`Контроль: ${label}`,async()=>{
    const mutated=swap({ctl,api,wire,occ}[slot],from,to);
    await assert.rejects(async()=>run({[slot]:mutated}),e=>e.code==='ERR_ASSERTION'&&e.message.split('\n')[0]===label);
  });
}
const owner='owner@example.invalid', org='org@example.invalid', key='qa-grid186';
const calendar={kind:'calendar',id:'event'}, letter={kind:'request',internetId:'<invite@example.invalid>'};
const start='2032-03-01T00:00:00.000Z', end='2032-03-02T00:00:00.000Z';
const p={start:'2032-03-01T12:00:00.000Z',end:'2032-03-01T13:00:00.000Z',comment:'Перенос'};
const now=Date.parse(start), token='12345678-1234-4123-8123-123456789abc';
class Clock extends Date {static now(){return now;}}
class ExtensionError extends Error{}
const auth=['auth'];
const folders=[auth,['GetFolder','calendar',''],['GetFolder','calendar',owner]];
const linkedGet=['GetItem','event',true];
const calendarReads=[...folders,linkedGet];
const mailReads=[...folders,['GetFolder','inbox',''],['GetFolder','inbox',owner],
  ['FindItem','inbox-folder','&lt;invite@example.invalid&gt;'],['GetItem','letter',false]];
const linkedReads=[...mailReads,linkedGet];
const jr=['journal:read'];
const previewGuard="if(proposal&&(v.linked??v.reference).allDay===true)this.fail('ProposeAllDay');";
const confirmGuard="if(p.proposal&&(target.linked??target.reference).allDay===true)this.fail('ProposeAllDay');";
const previewCan="if(proposal&&v.d.proposable!==true)this.fail('NotProposable');";
const confirmCan="if(p.proposal&&target.d.proposable!==true)this.fail('NotProposable');";
const stale="if(!pend&&target.stamp!==p.stamp)this.fail('Stale');";
const adjacent=(a,b,indent)=>`${a}\n${' '.repeat(indent)}${b}`;

function setup(overrides={},cfg={}){
  const trace=[], xmlWrites=[];
  const ctx=vm.createContext({Date:Clock,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
  Services:{appinfo:{version:cfg.version??'140.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage:text=>trace.push(['log',text])}}});
  for(const [name,code] of [['core',src('core')],['recurrence',src('recurrence')],['meeting-wire',overrides.wire??wire],
    ['meeting-controller',overrides.ctl??ctl],['organizer-controller',src('organizer-controller')],
    ['occurrence-controller',overrides.occ??occ],['api',overrides.api??api]]){
    vm.runInContext(code,ctx,{filename:`xpi/${name}.js`});
  }
  const E=ctx.Ews,state={linked:true,processed:false,proposable:true,mine:'NoResponseReceived',ck:'ck-event',...cfg};
  let journal={};
  const node=namespaceURI=>(localName,body=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(body)?body:[],textContent:typeof body==='string'?body:'',getAttribute:k=>attrs[k]??null});
  const T=node(E.t), M=node(E.m), S=node(E.soap), mailbox=address=>T('Mailbox',[T('EmailAddress',address)]);
  const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[
    M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])])])])});
  const binding={key,email:owner,hash:'mailbox',ready:true,gen:1,rows:[calendar],c:{getProperty:()=>false}};
  const controller=new ctx.OccurrenceController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>{trace.push(auth);return null;},parser:()=>({parseFromString:(doc,mime)=>{
      assert.equal(mime,'application/xml');return doc;}}),hash:sha,uuid:()=>token,refresh:k=>trace.push(['refresh',k]),
    readJournal:async()=>{trace.push(jr);return plain(journal);},
    saveJournal:async(_,entries)=>{trace.push(['journal:save',plain(entries)]);journal=plain(entries);},
    async call(b,credentials,op,body){
      assert.equal(b,binding);assert.equal(credentials,null);
      assert.match(body,new RegExp(`<m:${op}[\\s>]`));
      const take=re=>re.exec(body)?.[1];
      if(op==='GetFolder'){
        const name=take(/<t:DistinguishedFolderId Id="([^"]+)"/);
        trace.push([op,name,take(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)??'']);
        return reply(op,M('Folders',[T(name==='calendar'?'CalendarFolder':'Folder',[T('FolderId',[],{Id:`${name}-folder`})])]));
      }
      if(op==='FindItem'){
        trace.push([op,take(/<t:FolderId Id="([^"]+)"/),take(/<t:Constant Value="([^"]+)"/)]);
        return reply(op,M('RootFolder',[T('Items',[T('MeetingRequest',[T('ItemId',[],{Id:'letter',ChangeKey:'ck-letter'})])])],
          {IncludesLastItemInRange:'true'}));
      }
      if(op==='GetItem'){
        const id=take(/<m:ItemIds><t:ItemId Id="([^"]+)"/), mail=id==='letter', master=id==='master', instance=id==='instance';
        trace.push([op,id,body.includes('<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>')]);
        assert.ok(mail||id==='event'||master||instance);
        const day=master||instance?true:mail?state.letterDay:state.allDay;
        const fields=[T('ItemId',[],{Id:id,ChangeKey:mail?'ck-letter':master||instance?'ck-series':state.ck}),
          T('ParentFolderId',[],{Id:mail?'inbox-folder':'calendar-folder'}),T('UID','uid'),T('Subject','Встреча'),
          T('Start',start),T('End',end),T('Location','Зал'),T('IsMeeting','true'),T('MyResponseType',state.mine),
          T('CalendarItemType',master?'RecurringMaster':instance?'Occurrence':'Single'),
          T('Organizer',[mailbox(master||instance?owner:org)]),
          T('RequiredAttendees',[T('Attendee',[mailbox(master||instance?org:owner)])]),
          T('ResponseObjects',[T('AcceptItem'),...(state.proposable?[T('ProposeNewTime')]:[])])];
        if(day!==undefined)fields.push(T('IsAllDayEvent',String(day)));
        if(mail){
          fields.push(T('InternetMessageId',letter.internetId),T('HasBeenProcessed',String(state.processed)));
          if(state.linked)fields.push(T('AssociatedCalendarItemId',[],{Id:'event'}));
        }
        if(instance)fields.push(T('SeriesId',[],{Id:'master'}),T('RecurrenceId',start));
        if(master)fields.push(T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
          T('NoEndRecurrence',[T('StartDate',start.slice(0,10))])]));
        return reply(op,M('Items',[T(mail?'MeetingRequest':'CalendarItem',fields)]));
      }
      trace.push([op]);xmlWrites.push(body);
      assert.equal(op,'CreateItem');
      return reply(op);
    }});
  const instance=Object.assign(new ctx.ewsReader(),{ensure:async()=>{trace.push(['ensure']);},meet:controller,bindings:new Map()});
  return {ctx,trace,state,controller,instance,reader:instance.getAPI({}).ewsReader,xmlWrites,
    journal:()=>plain(journal),seed:value=>{journal=plain(value);},preview:(source=letter,input=p,action='accept',note)=>
      controller.previewReply(key,source,action,input,note)};
}
async function codeOf(promise){return promise.then(()=>'<успех>',e=>{if(typeof e.code!=='string')throw e;return e.code;});}

check('previewReply: приоритет, linked и fallback до журнала и выдачи токена',async changes=>{
  for(const [action,input,note,proposable,code,trace] of [
    ['bad',{},'Текст',false,'InvalidAction',[]],['accept',{},'Текст',false,'InvalidProposal',[auth]],
    ['accept',p,'Текст',false,'CommentConflict',[auth]],['accept',p,undefined,false,'NotProposable',linkedReads],
    ['accept',p,undefined,true,'ProposeAllDay',linkedReads]
  ]){
    const h=setup(changes,{allDay:true,proposable,mine:'Accept'}), pending={old:{at:now,state:'pending'}};
    h.seed(pending);
    assert.equal(await codeOf(h.preview(letter,input,action,note)),code,`preview: ${code}`);
    assert.deepEqual(h.trace,trace,`трасса preview: ${code}`);
    assert.equal(h.controller.previews.size,0);
    assert.deepEqual(h.journal(),pending);
  }
  for(const [source,processed,trace] of [[letter,true,linkedReads],[calendar,false,calendarReads]]){
    const h=setup(changes,{allDay:true,processed});
    assert.equal(await codeOf(h.preview(source)),'ProposeAllDay','preview: fallback на reference');
    assert.deepEqual(h.trace,trace);
  }
},[
  ['preview: InvalidAction','ctl',"if(!Object.hasOwn(this.W.response,action))this.fail('InvalidAction');",''],
  ['preview: InvalidProposal','ctl','?null:W.proposal(input);','?null:input;'],
  ['preview: CommentConflict','ctl',"if(proposal&&given)this.fail('CommentConflict');",''],
  ['preview: NotProposable','ctl',adjacent(previewCan,previewGuard,4),adjacent(previewGuard,previewCan,4)],
  ['preview: ProposeAllDay','ctl',previewGuard,previewGuard.replace('(v.linked??v.reference)','v.reference')],
  ['трасса preview: ProposeAllDay','ctl',previewGuard,`await this.get(ctx.b,'test');${previewGuard}`]
]);

const alias=sha(JSON.stringify(['uncertain-rsvp',key,'uid',start,org,'accept']));
const sig=sha(JSON.stringify(['rsvp',key,'uid',start,org,'accept','ck-event',p.start,p.end,p.comment]));
const pending={at:now,state:'pending',ck:'ck-letter',uid:'uid',org,start,sig,action:'accept'};
check('confirm: linked, приоритет Stale/NotProposable, только одно чтение alias и ноль записей',async changes=>{
  for(const [source,flags,seed,code,reads] of [
    [letter,{allDay:true,ck:'new',proposable:false},false,'Stale',linkedReads],
    [letter,{allDay:true,proposable:false},true,'NotProposable',linkedReads],
    [letter,{allDay:true,mine:'Accept'},true,'ProposeAllDay',linkedReads],
    [letter,{allDay:true},false,'ProposeAllDay',linkedReads],
    [calendar,{allDay:true},false,'ProposeAllDay',calendarReads]
  ]){
    const h=setup(changes), view=await h.preview(source);
    assert.deepEqual(h.trace.splice(0),reads);
    const before=seed?{[alias]:pending,[sig]:pending}:{};
    h.seed(before);Object.assign(h.state,flags);
    assert.equal(await codeOf(h.controller.confirm(view.token)),code,`confirm: ${code}`);
    assert.deepEqual(h.trace.splice(0),[...reads,jr],`трасса confirm: ${code}`);
    assert.deepEqual(h.journal(),before);
    assert.equal(await codeOf(h.controller.confirm(view.token)),'PreviewExpired');
    assert.deepEqual(h.trace,[]);
  }
},[
  ['confirm: ProposeAllDay','ctl',confirmGuard,confirmGuard.replace('(target.linked??target.reference)','target.reference')],
  ['confirm: Stale','ctl',adjacent(stale,confirmCan,6),adjacent(confirmCan,stale,6)],
  ['confirm: NotProposable','ctl',adjacent(confirmCan,confirmGuard,6),adjacent(confirmGuard,confirmCan,6)],
  ['трасса confirm: ProposeAllDay','ctl',confirmGuard,confirmGuard.replace("this.fail('ProposeAllDay');","{await this.clearReply(b,pendingAlias,pend);this.fail('ProposeAllDay');}")]
]);

const card={owner,subject:'Встреча',start,end,location:'Зал',organizer:org,actions:['accept'],
  status:'NoResponseReceived',attachments:{count:0,listed:[],omitted:0,invalid:0,unparsed:false,bytes:0},proposable:true};
check('Карточка и stamp: точные поля и значения для письма и календаря',async changes=>{
  for(const [source,processed,allDay,reads] of [[letter,false,true,linkedReads],[letter,true,true,linkedReads],
    [letter,false,undefined,linkedReads],[calendar,false,true,calendarReads],[calendar,false,undefined,calendarReads]]){
    const h=setup(changes,{allDay,processed}), mail=source===letter, id=mail?'letter':'event';
    const expected={...card,...(allDay?{allDay:true}:{})};
    assert.deepEqual(plain(await h.controller.inspectInvitation(key,source)),expected,'состав карточки');
    assert.deepEqual(h.trace.splice(0),reads);
    const view=await h.preview(source,null,'accept',' Текст ');
    assert.deepEqual(plain(view),{kind:'reply',action:'accept',...expected,note:'Текст',recipients:[org],token},'состав preview');
    assert.equal(h.controller.previews.get(token).stamp,sha(JSON.stringify([key,mail?'inbox-folder':'calendar-folder',id,
      `ck-${id}`,'uid',org,[owner],start,end,['accept'],mail?'event':'',mail?'ck-event':'',processed?'event':id,
      ['accept'],'NoResponseReceived'])),'прежний stamp');
    assert.deepEqual(h.trace,reads);
  }
},[
  ['состав карточки','ctl','((v.linked??v.reference??d).allDay===true?{allDay:true}:{})','((v.reference??d).allDay===true?{allDay:true}:{})'],
  ['прежний stamp','ctl','reference.id,reference.actions,mine]','reference.id,reference.actions,mine,linked?.allDay]']
]);

check('Без allDay предложение отправляется; письмо без linked не читает даже присланный IsAllDayEvent',async changes=>{
  for(const linked of [true,false]){
    const h=setup(changes,{linked,letterDay:linked?undefined:true}),reads=linked?linkedReads:mailReads;
    assert.deepEqual(plain(await h.controller.inspectInvitation(key,letter)),card,'письмо без признака allDay');
    assert.deepEqual(h.trace.splice(0),reads);
    assert.deepEqual(plain(await h.preview()),{kind:'reply',action:'accept',...card,proposal:p,recipients:[org],token},'предложение доступно');
    assert.deepEqual(h.trace.splice(0),reads);
    assert.deepEqual(plain(await h.controller.confirm(token)),{accepted:true,verified:false,duplicate:false});
    const postSig=linked?sig:sha(JSON.stringify(['rsvp',key,'uid',start,org,'accept','ck-letter',p.start,p.end,p.comment]));
    const sent={[postSig]:{at:now,state:'sent',verified:false}};
    assert.deepEqual(h.trace,[...reads,jr,jr,jr,jr,['journal:save',{[postSig]:{...pending,sig:postSig},[alias]:{...pending,sig:postSig}}],
      ['CreateItem'],jr,['journal:save',sent],...(linked?[['GetItem','event',false]]:[]),['refresh',key]]);
    assert.deepEqual(h.journal(),sent);
    assert.equal(h.xmlWrites.length,1);
    assert.ok(h.xmlWrites[0].includes('<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:AcceptItem>'+
      '<t:Body BodyType="Text">Перенос</t:Body><t:ReferenceItemId Id="letter" ChangeKey="ck-letter"/>'+
      `<t:ProposedStart>${p.start}</t:ProposedStart><t:ProposedEnd>${p.end}</t:ProposedEnd></t:AcceptItem></m:Items></m:CreateItem>`));
  }
},[
  ['письмо без признака allDay','wire',"const days=checkAllDay?kids(it,t,'IsAllDayEvent'):[]","const days=kids(it,t,'IsAllDayEvent')"]
]);

const commonKnown="const known=typeof code==='string'&&Object.hasOwn(msg,code);";
const commonCode="if(code!==args[0]&&(known||(method==='orgMasterRosterPreview'&&typeof code==='string')))setEwsErrorCode(error,code);";
const unknown='Не удалось выполнить операцию EWS: неизвестная ошибка';
const generic=code=>`Не удалось выполнить операцию EWS: ${code}`;
const dayMessage='Для встречи на весь день предложить другое время нельзя. Отправьте ответ без предложения.';
const expired='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.';
async function extension(promise,message,code,label){
  const actual=await promise.then(()=>'<успех>',error=>({type:error instanceof ExtensionError,message:error.message,
    own:Object.hasOwn(error,'code'),present:'code' in error,code:error.code}));
  assert.deepEqual(actual,{type:true,message,own:code!==undefined,present:code!==undefined,code},label);
}
check('meetCall: общий код только собственный и не ключ; roster сохраняет свой особый контракт',async changes=>{
  const h=setup(changes),input={members:[]};
  for(const [method,code,arg0,message,want,label] of [
    ['previewReply','ProposeAllDay',key,dayMessage,'ProposeAllDay','общая ветка: свой код'],
    ['previewReply','toString',key,generic('toString'),undefined,'общая ветка: не наследуемый код'],
    ['previewReply','UnknownCode',key,generic('UnknownCode'),undefined,'общая ветка: не неизвестный код'],
    ['previewReply','ProposeAllDay','ProposeAllDay',dayMessage,undefined,'общая ветка: не args[0]'],
    ['orgMasterRosterPreview','RosterSpecific',key,generic('RosterSpecific'),'RosterSpecific','roster: неизвестный код'],
    ['orgMasterRosterPreview','RosterSpecific','RosterSpecific',generic('RosterSpecific'),undefined,'roster: не args[0]'],
    ['orgMasterRosterPreview',undefined,key,unknown,undefined,'roster: только строковый код']
  ]){
    h.instance.meet={[method](...args){h.trace.push([method,...args]);throw code===undefined?new Error('Сбой'):new h.ctx.Ews.Fault(code);}};
    const roster=method==='orgMasterRosterPreview';
    await extension(roster?h.reader.orgMasterRosterPreview(arg0,'event','stamp',input):h.reader.meetReply(arg0,letter,'accept',p),message,want,label);
    assert.deepEqual(h.trace.splice(0),[['ensure'],roster?[method,arg0,'event','stamp',input]:[method,arg0,letter,'accept',p,undefined],
      ...(code===undefined?[['log','EWS: orgMasterRosterPreview — Error']]:[])]);
  }
},[
  ['общая ветка: свой код','api',commonCode,"if(code!==args[0]&&method==='orgMasterRosterPreview'&&typeof code==='string')setEwsErrorCode(error,code);"],
  ['общая ветка: не наследуемый код','api',commonKnown,"const known=typeof code==='string'&&code in msg;"],
  ['общая ветка: не неизвестный код','api',commonCode,"if(code!==args[0]&&typeof code==='string'&&(known||code==='UnknownCode'||method==='orgMasterRosterPreview'))setEwsErrorCode(error,code);"],
  ['общая ветка: не args[0]','api',commonCode,"if(known||(method==='orgMasterRosterPreview'&&typeof code==='string'&&code!==args[0]))setEwsErrorCode(error,code);"],
  ['roster: неизвестный код','api',commonCode,'if(code!==args[0]&&known)setEwsErrorCode(error,code);'],
  ['roster: не args[0]','api',commonCode,"if((code!==args[0]&&known)||(method==='orgMasterRosterPreview'&&typeof code==='string'))setEwsErrorCode(error,code);"]
]);

check('masterConfirm: валидация, результат, локализация и отсутствие переноса токена/побочных эффектов',async changes=>{
  const h=setup(changes),result={accepted:true,verified:true,duplicate:false};
  h.instance.meet={confirm(t){h.trace.push(['confirm',t]);return result;}};
  await extension(h.reader.orgMasterConfirm('bad'),'Недопустимый токен подтверждения.',undefined,'master: ранняя валидация');
  assert.deepEqual(h.trace,[]);
  assert.strictEqual(await h.reader.orgMasterConfirm(token),result);
  assert.deepEqual(h.trace.splice(0),[['ensure'],['confirm',token]]);
  h.instance.bindings.set(token,{});
  for(const [code,message,want] of [['PreviewExpired',expired,'PreviewExpired'],[token,unknown,undefined],
    ['UnknownCode',unknown,undefined],['toString',unknown,undefined],[undefined,unknown,undefined],
    ['HTTP503','Exchange временно недоступен. Повторите позже.','HTTP503']]){
    h.instance.meet={confirm(t){h.trace.push(['confirm',t]);throw Object.assign(new Error(token),{name:token,code,delay:1});}};
    await extension(h.reader.orgMasterConfirm(token),message,want,`master: ${code}`);
    assert.deepEqual(h.trace.splice(0),[['ensure'],['confirm',token]],`без логирования: ${code}`);
    assert.deepEqual(h.instance.bindings.get(token),{},'master: без backoff');
  }
  const beta=setup(changes,{version:'163.0'});
  await assert.rejects(beta.reader.orgMasterConfirm(token),{code:'BETA_READONLY'});
  assert.deepEqual(beta.trace,[]);
},[
  [`master: ${token}`,'api',"const error=new ExtensionUtils.ExtensionError(known?msg[code]:'Не удалось выполнить операцию EWS: неизвестная ошибка');",
    'const error=new ExtensionUtils.ExtensionError(known?msg[code]:code);'],
  ['без логирования: undefined','api',"catch(e){if(!masterConfirm){if(typeof e.code!=='string')",
    "catch(e){if(!masterConfirm||e.code===undefined){if(typeof e.code!=='string')"],
  ['master: без backoff','api',"catch(e){if(!masterConfirm){if(typeof e.code!=='string')",
    "catch(e){if(!masterConfirm||e.code==='HTTP503'){if(typeof e.code!=='string')"]
]);

const allDayEntry="AllDayUnsupported:'Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.',\n      ";
check('Байтовые снимки: карта сообщений и остаток api.js из grid184',async (changes={})=>{
  const source=changes.api??api;
  if(!changes.api)assert.deepEqual(Buffer.from(source,'utf8'),readFileSync('xpi/api.js'),'api.js без потерь декодируется как UTF-8');
  const first=source.indexOf('    const msg={'+allDayEntry);
  const last=source.indexOf('\n    if(masterConfirm){',first);
  assert.ok(first>=0&&last>first,'границы карты meetCall');
  const mapSource=source.slice(first,last);
  assert.equal(sha(mapSource),'4364e429180755db056c4f8b8dc3d08844786559d00ef1e3491d2808488819f0','UTF-8 карты meetCall');
  const rest=swap(swap(source,'const msg={'+allDayEntry,'const msg={'),`ProposeAllDay:'${dayMessage}',`,'');
  const reviewed=read('tests/qa-grid184-review.test.cjs');
  const digest='7daf4779be4595f3ae58fcb488eebb0ad0035e7b6a7e604289454e297962276d';
  assert.ok(reviewed.includes(`'${digest}','байты api.js без ProposeAllDay и AllDayUnsupported'`));
  assert.equal(sha(rest),digest,'снимок остатка grid184');
  const h=setup(changes);
  const messages=vm.runInContext(`${mapSource}\nmsg`,h.ctx);
  for(const [code,message] of Object.entries(messages)){
    h.instance.meet={previewReply(...args){h.trace.push(['previewReply',...args]);throw new h.ctx.Ews.Fault(code);}};
    await extension(h.reader.meetReply(key,letter,'accept',p),message,code,`карта API: ${code}`);
    assert.deepEqual(h.trace.splice(0),[['ensure'],['previewReply',key,letter,'accept',p,undefined]]);
  }
},[
  ['UTF-8 карты meetCall','api','Exchange временно недоступен. Повторите позже.', 'Exchange временно недоступен. Попробуйте позже.'],
  ['снимок остатка grid184','api','// Предпросмотр состава уже передаёт специализированные коды вне карты сообщений.',
    '// Предпросмотр состава также передаёт специализированные коды вне карты сообщений.']
]);

check('Три входа создания: прежний текст, точные InvalidDraft/InvalidDate, ноль SOAP и токенов',async changes=>{
  const valid={subject:'Встреча',body:'Текст',start:p.start,end:p.end,required:[org],optional:[]};
  for(const [method,preview] of [['meetCreate','previewCreate'],['plannedCreate','previewPlanned'],['personalCreate','previewPersonal']]){
    for(const [patch,code,message] of [[{subject:'  '},'InvalidDraft','Проверьте тему и текст встречи.'],
      [{body:'\u0000'},'InvalidDraft','Проверьте тему и текст встречи.'],[{end:p.start},'InvalidDate','Проверьте начало и окончание встречи.']]){
      const h=setup(changes),input={...valid,...patch};
      if(method==='personalCreate'){delete input.required;delete input.optional;}
      assert.equal(await codeOf(h.controller[preview](key,input)),code);
      await extension(h.reader[method](key,input),message,code,`${method}: ${code}`);
      assert.deepEqual(h.trace,[auth,['ensure'],auth]);
      assert.equal(h.controller.previews.size,0);
      assert.deepEqual(h.journal(),{});
    }
  }
},[
  ['meetCreate: InvalidDraft','api',commonCode,commonCode.replace('if(code!==args[0]',"if(code!=='InvalidDraft'&&code!==args[0]")],
  ['meetCreate: InvalidDate','api',commonCode,commonCode.replace('if(code!==args[0]',"if(code!=='InvalidDate'&&code!==args[0]")]
]);

check('Экземпляр серии с all-day мастером: и изменение, и отмена останавливаются на чтении мастера',async changes=>{
  const h=setup(changes),input={date:start.slice(0,10),audience:'SendToAllAndSaveCopy'};
  for(const [method,draft] of [['occPreview',{...input,change:{start:p.start,end:p.end}}],['occCancelPreview',input]]){
    assert.equal(await codeOf(h.controller[method](key,'instance',draft)),'AllDayUnsupported',`серия: ${method}`);
    assert.deepEqual(h.trace.splice(0),[...folders,['GetItem','instance',true],['GetItem','master',true]],`трасса серии: ${method}`);
    assert.equal(h.controller.previews.size,0);
    assert.deepEqual(h.journal(),{});
  }
},[
  ['трасса серии: occPreview','occ',"if(d.allDay)this.fail('AllDayUnsupported');",
    "if(d.allDay){await this.get(b,'test');this.fail('AllDayUnsupported');}"]
]);
