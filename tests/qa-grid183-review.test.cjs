'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const paths={core:'xpi/core.js',wire:'xpi/meeting-wire.js',ctl:'xpi/meeting-controller.js',ui:'xpi/meetings.js'};
const src=Object.fromEntries(Object.entries(paths).map(([k,p])=>[k,readFileSync(p,'utf8')]));
const html=readFileSync('xpi/meetings.html','utf8');
function changed(file,from,to){
  assert.equal(src[file].split(from).length,2,`Якорь подмены: ${from}`);
  return {[file]:src[file].replace(from,()=>to)};
}
function boot(overrides={}){
  const ctx=vm.createContext({});
  for(const k of ['core','wire','ctl'])vm.runInContext(overrides[k]??src[k],ctx,{filename:paths[k]});
  return ctx;
}
// Каждый контроль переиспользует рабочую проверку и ловит именно её assert, а не ошибку VM/стаба.
function check(name,run,controls=[]){
  test(name,()=>run({}));
  for(const [message,file,from,to] of controls)test(`Контроль: ${message}`,async()=>{
    const patch=changed(file,from,to);
    await assert.rejects(async()=>run(patch),error=>
      error.code==='ERR_ASSERTION'&&error.message.split('\n')[0]===message);
  });
}
const flag='<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>';
const optIn="if(kind==='calendar'&&checkAllDay)extra.push('calendar:IsAllDayEvent','calendar:StartTimeZone','calendar:EndTimeZone');";
const withoutKindGuard=()=>changed('wire',optIn,optIn.replace("kind==='calendar'&&",''));
const requestFields=[
  'item:ParentFolderId','item:Subject','item:ResponseObjects','calendar:Start','calendar:End',
  'calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:MyResponseType',
  'calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees',
  'calendar:Resources','calendar:Location','meeting:AssociatedCalendarItemId','meeting:IsOutOfDate',
  'meeting:HasBeenProcessed','meeting:IsDelegated','meetingRequest:MeetingRequestType',
  'message:InternetMessageId','item:HasAttachments','item:Attachments'
];
function requestXml({Ews}){
  return Ews.wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${Ews.shape(requestFields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="letter"/></m:ItemIds></m:GetItem>`);
}
check('GetItem: опция календаря добавляет только флаг и два пояса; фактический запрос письма прежний',patch=>{
  const ctx=boot(patch),W=ctx.MeetingWire;
  const base=W.detailsRequest('event','calendar');
  assert.equal(base.includes(flag),false,'календарь без опции');
  assert.equal(W.detailsRequest('event','calendar',false),base);
  const withFlag=W.detailsRequest('event','calendar',true);
  assert.equal(withFlag.split(flag).length,2,'календарь с опцией');
  assert.equal(withFlag.replace(flag+'<t:FieldURI FieldURI="calendar:StartTimeZone"/><t:FieldURI FieldURI="calendar:EndTimeZone"/>',''),base);
  for(const value of [undefined,false])assert.equal(W.detailsRequest('letter','request',value),requestXml(ctx),'прежний XML письма');
},[
  ['календарь без опции','wire',optIn,optIn.replace('&&checkAllDay','')],
  ['календарь с опцией','wire',optIn,''],
  ['прежний XML письма','wire',"'meeting:IsDelegated',",'']
]);
function requestGuard(patch){
  const ctx=boot(patch);
  const xml=ctx.MeetingWire.detailsRequest('letter','request',true);
  assert.equal(xml.includes(flag),false,'опция неприменима к MeetingRequest');
  assert.equal(xml,requestXml(ctx));
}
test('GetItem: явный checkAllDay не должен менять MeetingRequest',()=>requestGuard({}));
test('Контроль находки: снятие ограничения kind в памяти возвращает расхождение XML',()=>{
  assert.throws(()=>requestGuard(withoutKindGuard()),error=>
    error.code==='ERR_ASSERTION'&&error.message.split('\n')[0]==='опция неприменима к MeetingRequest');
});

const owner='owner@example.invalid',org='organizer@example.invalid',key='review';
const start='2032-02-29T00:00:00Z',end='2032-03-03T00:00:00Z';
const letter={kind:'request',internetId:'invite@example.invalid'},calendar={kind:'calendar',id:'event'};
const xsi='http://www.w3.org/2001/XMLSchema-instance';
function node(namespaceURI,localName,value=[],attrs={},nil){
  return {namespaceURI,localName,children:Array.isArray(value)?value:[],
    textContent:typeof value==='string'?value:value.map(n=>n.textContent).join(''),
    getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>ns===xsi&&k==='nil'?nil??null:null};
}
function fixture(ctx,{linked=true,days=[['true']],requestDays=[],request={},event={},rows=[calendar]}={}){
  const {soap,m,t}=ctx.Ews,T=(...a)=>node(t,...a),M=(...a)=>node(m,...a),S=(...a)=>node(soap,...a);
  const mail=email=>T('Mailbox',[T('EmailAddress',email)]);
  const dayNodes=data=>data.map(([value,nil,ns=t])=>node(ns,'IsAllDayEvent',value,{},nil));
  function make(id,kind,fields,flags){
    const isMail=kind==='request';
    const tags={Subject:'Встреча',UID:'uid',Start:start,End:end,IsMeeting:'true',CalendarItemType:'Single',
      Organizer:[mail(org)],RequiredAttendees:[T('Attendee',[mail(owner)])],
      ResponseObjects:[T('AcceptItem'),T('DeclineItem')],MyResponseType:'NoResponseReceived',...fields};
    const item=T(isMail?'MeetingRequest':'CalendarItem',[
      T('ItemId',[],{Id:id,ChangeKey:'ck-'+id}),
      T('ParentFolderId',[],{Id:tags.folder??(isMail?'inbox':'calendar')}),
      ...(isMail&&linked?[T('AssociatedCalendarItemId',[],{Id:'event'})]:[]),
      ...Object.entries(tags).filter(([tag])=>tag!=='folder').map(([tag,v])=>T(tag,v)),...dayNodes(flags)
    ]);
    return {documentElement:S('Envelope',[S('Body',[M('GetItemResponse',[M('ResponseMessages',[
      M('GetItemResponseMessage',[M('ResponseCode','NoError'),M('Items',[item])],{ResponseClass:'Success'})
    ])])])])};
  }
  const docs={event:make('event','calendar',event,days),letter:make('letter','request',{
    InternetMessageId:`<${letter.internetId}>`,...request
  },requestDays)};

  const parser={parseFromString(id,mime){assert.equal(mime,'application/xml');assert.ok(Object.hasOwn(docs,id));return docs[id];}};
  const ctl=new ctx.MeetingController({hash:text=>text}),calls=[];
  ctl.owned=async(_,folder='calendar')=>folder;
  ctl.lookup=async()=>({id:'letter'});
  const io={parser,b:{key,email:owner,rows},async read(op,xml){
    assert.equal(op,'GetItem');
    const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/><\/m:ItemIds>/.exec(xml)?.[1];
    calls.push({id,flag:xml.includes(flag),xml});return id;
  }};
  return {ctl,calls,parser,invite:(source=letter)=>ctl.invitation(io,source)};
}

check('details: наличие ключа, значения XML, xsi:nil, вложенный и повторный тег',patch=>{
  const ctx=boot(patch);
  const details=(days,read=true)=>ctx.MeetingWire.details(fixture(ctx,{days}).parser,'event','calendar',read);
  assert.equal(Object.hasOwn(details([]),'allDay'),false,'поле не пришло');
  assert.equal(Object.hasOwn(details([['true']],false),'allDay'),false,'чтение не запрошено');
  assert.equal(Object.hasOwn(details([['true',null,'urn:other']]),'allDay'),false,'чужой namespace');
  for(const value of ['true',' 1 '])assert.equal(details([[value]]).allDay,true,'действительный true');
  for(const value of ['false','0','','invalid'])assert.equal(details([[value]]).allDay,false,'неистинные значения XML');
  for(const nil of ['true',' 1 '])assert.equal(details([['true',nil]]).allDay,false,'xsi:nil не истина');
  assert.equal(details([['true','false']]).allDay,true);
  assert.equal(details([[[node(ctx.Ews.t,'Other','true')]]]).allDay,false,'не скалярный флаг');
  for(const second of ['true','false'])assert.equal(details([['true'],[second]]).allDay,false,'дубли не истина');
},[
  ['поле не пришло','wire','...(days.length?{allDay}:{})','...({allDay})'],
  ['чтение не запрошено','wire',"checkAllDay?kids(it,t,'IsAllDayEvent'):[]","kids(it,t,'IsAllDayEvent')"],
  ['действительный true','wire',"['true','1'].includes(day.textContent.trim())","day.textContent==='true'"],
  ['неистинные значения XML','wire',"['true','1'].includes(day.textContent.trim())","Boolean(day.textContent.trim())"],
  ['xsi:nil не истина','wire',"&&!['true','1'].includes(day.getAttributeNS?.(xsi,'nil')?.trim())",''],
  ['не скалярный флаг','wire','&&!day.children.length',''],
  ['дубли не истина','wire','const allDay=days.length===1','const allDay=days.length>=1']
]);

check('invitation: календарная строка и linked запрашивают/читают флаг, письмо — нет',async patch=>{
  const ctx=boot(patch),local=fixture(ctx),v=await local.invite(calendar);
  assert.equal(local.calls.length,1);
  assert.equal(local.calls[0].id,'event');
  assert.equal(local.calls[0].flag,true,'чтение строки календаря');
  assert.equal(v.d.allDay,true,'разбор строки календаря');
  for(const processed of [false,true]){
    const h=fixture(ctx,{request:{HasBeenProcessed:String(processed)}}),r=await h.invite();
    assert.deepEqual(h.calls.map(c=>c.id),['letter','event']);
    assert.equal(h.calls[0].xml,requestXml(ctx),'invitation сохраняет запрос письма');
    assert.equal(h.calls[1].flag,true,'чтение linked');
    assert.equal(r.linked.allDay,true,'разбор linked');
    assert.equal(r.reference,processed?r.linked:r.d);
    assert.equal(h.ctl.view(r,owner).allDay,true);
  }
},[
  ['чтение строки календаря','ctl',"this.detail(ctx,row.id,'calendar',true)","this.detail(ctx,row.id,'calendar')"],
  ['чтение linked','ctl',"this.detail(ctx,d.link,'calendar',true)","this.detail(ctx,d.link,'calendar')"],
  ['разбор строки календаря','ctl',"W.detailsRequest(id,kind,checkAllDay)),kind,checkAllDay)","W.detailsRequest(id,kind,checkAllDay)),kind)"]
]);
check('view: linked → reference → d, в выдачу проходит только boolean true',patch=>{
  const {ctl}=fixture(boot(patch));
  const view=(d,reference,linked)=>ctl.view({d,reference,linked},owner);
  assert.equal(Object.hasOwn(view({allDay:true},{allDay:true},{allDay:false}),'allDay'),false,'приоритет linked');
  assert.equal(view({allDay:false},{allDay:true},null).allDay,true,'приоритет reference');
  assert.equal(view({allDay:true},null,null).allDay,true,'fallback d');
  assert.equal(Object.hasOwn(view({allDay:false},undefined,{allDay:'true'}),'allDay'),false,'строгий boolean');
  assert.equal(Object.hasOwn(view({allDay:true},{allDay:true},{}),'allDay'),false,'приоритет объекта, не поля');
},[
  ['приоритет linked','ctl','v.linked??v.reference??d','v.reference??v.linked??d'],
  ['приоритет reference','ctl','v.linked??v.reference??d','v.linked??d'],
  ['fallback d','ctl','v.linked??v.reference??d','v.linked??v.reference??{}'],
  ['строгий boolean','ctl','source.allDay===true?{allDay:true,','source.allDay?{allDay:true,']
]);
check('stamp: прежний сериализуемый набор; отсутствие, false и true дают тот же stamp',async patch=>{
  const ctx=boot(patch);
  for(const days of [[],[['false']],[['true']]]){
    for(const source of [calendar,letter]){
      const {stamp}=await fixture(ctx,{days}).invite(source);
      const mail=source===letter,d=mail?'letter':'event',a=['accept','decline'];
      assert.equal(stamp,JSON.stringify([key,mail?'inbox':'calendar',d,`ck-${d}`,'uid',org,[owner],start,end,a,
        mail?'event':'',mail?'ck-event':'',d,a,'NoResponseReceived']),'прежний stamp');
    }
  }
},[['прежний stamp','ctl','reference.id,reference.actions,mine]','reference.id,reference.actions,mine,d.allDay,linked?.allDay]']]);

check('Приоритет отказов invitation при нескольких одновременно нарушенных условиях',async patch=>{
  const ctx=boot(patch),obsolete={IsOutOfDate:'true'},delegated={IsDelegated:'true'},notMeeting={IsMeeting:'false'},
    series={CalendarItemType:'Occurrence'},processed={HasBeenProcessed:'true'};
  async function refuses(f,source,code,label){
    assert.equal(await f.invite(source).then(()=>null,e=>e.code??Promise.reject(e)),code,label);
  }
  const cases=[
    [{request:{folder:'other',...obsolete}},letter,'WrongFolder','папка письма до stale'],
    [{event:{UID:'other'},request:delegated},letter,'Stale','проверка linked до delegated'],
    [{linked:false,request:{...obsolete,...delegated,...notMeeting}},letter,'Stale','obsolete до delegated'],
    [{linked:false,request:{...delegated,...notMeeting,...series}},letter,'WrongPrincipal','delegated до not invitation'],
    [{linked:false,request:{...notMeeting,...series,...processed}},letter,'NotInvitation','not invitation до series'],
    [{linked:false,request:{...series,...processed}},letter,'SeriesUnsupported','series до processed'],
    [{linked:false,request:processed},letter,'Stale','processed без linked'],
    [{rows:[],event:{folder:'other',...obsolete}},calendar,'RequestMissing','строка до папки календаря'],
    [{event:{folder:'other',...obsolete}},calendar,'WrongFolder','папка календаря до stale']
  ];
  for(const [options,source,code,label] of cases)await refuses(fixture(ctx,options),source,code,label);
},[
  ['obsolete до delegated','ctl',"if(d.obsolete)this.fail('Stale');if(d.delegated)this.fail('WrongPrincipal');",
    "if(d.delegated)this.fail('WrongPrincipal');if(d.obsolete)this.fail('Stale');"],
  ['series до processed','ctl',"if(d.itemType!=='Single'||(linked&&linked.itemType!=='Single'))this.fail('SeriesUnsupported');if(d.processed&&!linked)this.fail('Stale');",
    "if(d.processed&&!linked)this.fail('Stale');if(d.itemType!=='Single'||(linked&&linked.itemType!=='Single'))this.fail('SeriesUnsupported');"]
]);

check('matchesNew: булев флаг для all-day, сравнение моментов и состава, старый timed',patch=>{
  const {ctl}=fixture(boot(patch)),room='room@example.invalid';
  const v={subject:'Встреча',start:start.slice(0,10),end:end.slice(0,10),required:[owner],optional:[],resources:[room],allDay:true};
  const d={subject:v.subject,start,end,org,isMeeting:true,allDay:true,guests:[owner,room],resources:[room]};
  assert.equal(ctl.matchesNew(d,v,org),true,'сравнение моментов');
  for(const allDay of [false,undefined,'true'])assert.equal(ctl.matchesNew({...d,allDay},v,org),false,'matchesNew требует true');
  for(const allDay of [false,undefined,true])assert.equal(ctl.matchesNew({...d,allDay},{...v,allDay:false},org),true,'timed не требует флаг');
  for(const delta of [{org:owner},{subject:'Другая'},{end:start},{isMeeting:false},{guests:[owner]},{resources:[]}]){
    assert.equal(ctl.matchesNew({...d,...delta},v,org),false,'matchesNew: несовпадение');
  }
},[
  ['сравнение моментов','ctl','Date.parse(d.start)===Date.parse(v.start)&&Date.parse(d.end)===Date.parse(v.end)','d.start===v.start&&d.end===v.end'],
  ['matchesNew требует true','ctl','(!v.allDay||d.allDay===true)','(!v.allDay||!!d.allDay)']
]);
check('matchesPersonal: пропуск флага допустим для одиночной записи, но не для серии',patch=>{
  const {ctl}=fixture(boot(patch));
  const v={subject:'Личное',start,end,location:'',allDay:true,busy:'Busy',sensitivity:'Normal',reminder:{set:false},categories:['A']};
  const d={subject:v.subject,start,end,itemType:'Single',isMeeting:false,allDay:true,categories:['A']};
  assert.equal(ctl.matchesPersonal({...d,categories:undefined},v),false,'заданные категории обязательны');
  assert.equal(ctl.matchesPersonal(d,v),true);
  assert.equal(ctl.matchesPersonal({...d,allDay:undefined},v),true,'matchesPersonal допускает пропуск');
  assert.equal(ctl.matchesPersonal({...d,allDay:false},v),false,'matchesPersonal отвергает конфликт');
  for(const delta of [{end:start},{isMeeting:true},{cancelled:true},{guests:[org]},{resources:[org]},
    {busy:'Free'},{sensitivity:'Private'},{reminderSet:true},{categories:[]}])assert.equal(ctl.matchesPersonal({...d,...delta},v),false);
  const recurrence={type:'Daily',interval:1,range:{kind:'none',start:v.start.slice(0,10)}},series={...v,allDay:false,recurrence};
  const master={...series,itemType:'RecurringMaster',isMeeting:false,cancelled:false,reminderSet:false};
  assert.equal(ctl.matchesPersonal(master,series),true);
  assert.equal(ctl.matchesPersonal({...master,allDay:undefined},series),false,'серия требует поле');
  assert.equal(ctl.matchesPersonal({...master,recurrence:{...recurrence,interval:2}},series),false);
},[
  ['matchesPersonal допускает пропуск','ctl','if(d.allDay!==undefined&&d.allDay!==v.allDay)return mismatch;','if(d.allDay!==v.allDay)return mismatch;'],
  ['matchesPersonal отвергает конфликт','ctl','if(d.allDay!==undefined&&d.allDay!==v.allDay)return mismatch;',''],
  ['серия требует поле','ctl',"['allDay','busy','sensitivity','reminderSet','categories']","['busy','sensitivity','reminderSet','categories']"]
]);

function element(){return {value:'',textContent:'',dataset:{},children:[],append(node){this.children.push(node);},
  replaceChildren(){this.children=[];},querySelectorAll(){return this.children;}};}
async function ui(patch,info,source=calendar){
  const elements=new Map(Array.from(html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g),m=>[m[1],element()]));
  const $=id=>elements.get(id)??null,replyCalls=[];
  const api={inspect:async()=>({calendars:[]}),async meetReply(...args){
    replyCalls.push(args);return {...info,kind:'reply',action:'accept',recipients:[org],token:'preview'};
  }};
  const ctx=vm.createContext({document:{getElementById:$,createElement:element,querySelectorAll:()=>[]},
    browser:{ewsReader:api},location:{hash:''},RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},
    OrganizerUI:{bind(){},reset(){},isAction:()=>false},info,sourceArg:source,key});
  vm.runInContext(patch.ui??src.ui,ctx,{filename:paths.ui});
  await settle();
  $('owner').value=key;
  vm.runInContext('showInfo(info,sourceArg,key)',ctx);
  const card=$('details').textContent.split('\n')[2];
  await $('verbs').children.find(b=>b.dataset.action==='accept').onclick();
  assert.deepEqual(replyCalls,[[key,source,'accept',undefined,undefined]]);
  assert.equal($('review').hidden,false,$('status').textContent);
  const lines=$('reviewText').textContent.split('\n');
  return {card,confirmation:lines[3],proposal:lines.find(line=>line.startsWith('Предложу другое время:')),
    summary:()=>vm.runInContext('invitationDateSummary(info)',ctx)};
}
const view={owner,organizer:org,subject:'Встреча',actions:['accept'],start,end};
const offsetFormat=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
function instant(value){
  const date=new Date(value);
  const name=offsetFormat.formatToParts(date).find(p=>p.type==='timeZoneName').value;
  return `${date.toLocaleString()} ${name==='GMT'?'UTC+00:00':name.replace(/^GMT/,'UTC')}`;
}
const timed=info=>`${instant(info.start)} — ${instant(info.end)} (часовой пояс компьютера: ${zone})`;
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'локальный пояс';
const dayLine='2032-02-29 — 2032-03-02 (весь день)';
const allDayDates={start:'2032-02-29',end:'2032-03-03'};
check('Весь день: точный диапазон без времени/пояса в карточке и подтверждении',async patch=>{
  const shown=await ui(patch,{...view,allDay:true,allDayDates});
  assert.equal(shown.summary(),dayLine,'исключённый конец');
  assert.equal(shown.card,dayLine,'showInfo: даты');
  assert.equal(shown.confirmation,dayLine,'review: даты');
  const single=await ui(patch,{...view,end:'2032-03-01T00:00:00Z',allDay:true,allDayDates:{...allDayDates,end:'2032-03-01'}});
  assert.equal(single.card,'2032-02-29 — 2032-02-29 (весь день)');
  const prefix=await ui(patch,{...view,start:'2032-02-29-invalid-suffix',allDay:true,allDayDates});
  assert.equal(prefix.summary(),dayLine,'сводка использует календарные даты, не суффикс исходного момента');
},[
  ['исключённый конец','ui','last.setUTCDate(last.getUTCDate()-1);\n return `${start}', 'last.setUTCDate(last.getUTCDate());\n return `${start}'],
  ['showInfo: даты','ui','${invitationDateSummary(info)}','${dates(info.start,info.end)}'],
  ['review: даты','ui',"if(v.kind==='reply')return invitationDateSummary(v);",'']
]);
check('Некорректные календарные даты, равный и обратный диапазон: заглушка в обоих местах',async patch=>{
  for(const bounds of [{start:'2032-02-30'},{end:'2032-03-32'},{start:''},{end:allDayDates.start},{end:'2032-02-28'}]){
    const shown=await ui(patch,{...view,allDay:true,allDayDates:{...allDayDates,...bounds}});
    assert.equal(shown.card,'— (весь день)','невалидный диапазон');
    assert.equal(shown.confirmation,'— (весь день)');
  }
},[['невалидный диапазон','ui',"return '— (весь день)';","return '—';"]]);
check('Timed: местное время, смещения и пояс в карточке и подтверждении',async patch=>{
  for(const allDay of [undefined,false,'true']){
    const info={...view,start:'2032-03-01T10:15:00Z',end:'2032-03-01T11:30:00Z',allDay};
    const shown=await ui(patch,info);
    assert.equal(shown.card,timed(info),'местное время карточки');
    assert.equal(shown.confirmation,timed(info),'пояс ответа');
  }
},[
  ['местное время карточки','ui','${date.toLocaleString()} ${localOffset(date)}','${date.toISOString()} ${localOffset(date)}'],
  ['пояс ответа','ui','return invitationDateSummary(v);',"return invitationDateSummary(v).split(' (часовой пояс компьютера: ')[0];"]
]);
test('Timed: предложение другого времени и некорректные даты',async()=>{
  const proposal={start:'2032-03-04T12:00:00Z',end:'2032-03-04T13:00:00Z'};
  const shown=await ui({},{...view,proposal});
  assert.equal(shown.proposal,`Предложу другое время: ${timed(proposal)} (решает организатор; этот ответ тоже уйдёт)`);
  for(const bounds of [{start:'invalid'},{end:''}]){
    const invalid=await ui({},{...view,...bounds});
    assert.equal(invalid.card,'—');
    assert.equal(invalid.confirmation,'—');
  }
});
async function unlinkedRequest(patch){
  const ctx=boot(patch),h=fixture(ctx,{linked:false,requestDays:[['true']]}),v=await h.invite();
  assert.deepEqual(h.calls.map(c=>c.id),['letter']);
  assert.equal(h.calls[0].xml,requestXml(ctx),'без linked письмо не запрашивает флаг');
  assert.equal(Object.hasOwn(v.d,'allDay'),false,'игнорируется незапрошенный флаг');
  const info=h.ctl.view(v,owner);
  assert.equal(Object.hasOwn(info,'allDay'),false);
  const shown=await ui(patch,info,letter);
  assert.equal(shown.card,timed(info));
}
check('Письмо без linked: нет запроса флага, даже присланный флаг не читается; карточка timed',unlinkedRequest);
test('Контроль: без linked письмо не запрашивает флаг даже при явной опции',async()=>{
  const patch=changed('ctl',"this.detail(ctx,f.id,'request')","this.detail(ctx,f.id,'request',true)");
  // При явной опции разбор читает присланный флаг, но запрос всё равно остаётся прежним.
  await assert.rejects(()=>unlinkedRequest(patch),error=>
    error.code==='ERR_ASSERTION'&&error.message.split('\n')[0]==='игнорируется незапрошенный флаг');
  await assert.rejects(()=>unlinkedRequest({...patch,...withoutKindGuard()}),error=>
    error.code==='ERR_ASSERTION'&&error.message.split('\n')[0]==='без linked письмо не запрашивает флаг');
});
