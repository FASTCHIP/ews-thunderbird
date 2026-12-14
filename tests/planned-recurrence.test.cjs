'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const owner = 'owner@example.invalid', folder = 'f<&';
const input = {
  subject:'План & этапы', body:'<план>', location:'Комната',
  start:'2026-12-15T23:45:00.000Z', end:'2026-12-16T00:15:00.000Z',
  required:['a@example.invalid'], optional:['b@example.invalid'], resources:['room@example.invalid'],
  categories:['А & Б'], reminder:0, sensitivity:'Private', busy:'Tentative'
};
const recurrence = {type:'Weekly',interval:1,days:['Monday','Thursday'],range:{kind:'count',count:5}};
const normalized = {...recurrence,firstDay:'Monday',range:{kind:'count',start:'2026-12-15',count:5}};
const summary = 'Повтор: еженедельно, дни: понедельник, четверг; 5 раз';
const plan = {
  spec:{start:input.start,end:input.end,duration:30,includeOptional:false,
    required:input.required,optional:input.optional,resources:input.resources},
  optionalConflicts:['b@example.invalid']
};

// Тот же эталон без повтора, что и в recurrence-create.test.cjs; не строится продуктовым кодом.
const legacy = '<?xml version="1.0" encoding="utf-8"?>' +
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">' +
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>' +
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="f&lt;&amp;"/></m:SavedItemFolderId><m:Items><t:CalendarItem>' +
  '<t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;план&gt;</t:Body><t:ExtendedProperty>' +
  '<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>' +
  '<t:Value>0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef</t:Value></t:ExtendedProperty>' +
  '<t:Start>2026-12-15T23:45:00.000Z</t:Start><t:End>2026-12-16T00:15:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent>' +
  '<t:LegacyFreeBusyStatus>Tentative</t:LegacyFreeBusyStatus><t:Location>Комната</t:Location>' +
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>a@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>' +
  '<t:OptionalAttendees><t:Attendee><t:Mailbox><t:EmailAddress>b@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:OptionalAttendees>' +
  '<t:Resources><t:Attendee><t:Mailbox><t:EmailAddress>room@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:Resources>' +
  '<t:Categories><t:String>А &amp; Б</t:String></t:Categories><t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>0</t:ReminderMinutesBeforeStart><t:Sensitivity>Private</t:Sensitivity>' +
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const recurrenceXml = '<t:Recurrence><t:WeeklyRecurrence><t:Interval>1</t:Interval><t:DaysOfWeek>Monday Thursday</t:DaysOfWeek>' +
  '<t:FirstDayOfWeek>Monday</t:FirstDayOfWeek></t:WeeklyRecurrence><t:NumberedRecurrence><t:StartDate>2026-12-15</t:StartDate>' +
  '<t:NumberOfOccurrences>5</t:NumberOfOccurrences></t:NumberedRecurrence></t:Recurrence>';
const seriesXml = legacy.replace('<t:StartTimeZone', recurrenceXml + '<t:StartTimeZone');

// Вместо Gecko DOMParser — готовые деревья ответов; разбор EWS и планировщик штатные.
function documents({soap,m,t}, series) {
  const node = (namespaceURI,localName,content=[],attrs={}) => ({namespaceURI,localName,
    children:Array.isArray(content)?content:[], textContent:typeof content==='string'?content:'',
    getAttribute:key=>attrs[key]??null});
  const M = (...args) => node(m,...args), T = (...args) => node(t,...args);
  const success = {ResponseClass:'Success'};
  const ok = () => M('ResponseCode','NoError');
  const envelope = (op,children) => ({documentElement:node(soap,'Envelope',[
    node(soap,'Body',[M(op+'Response',children)])
  ])});
  const item = (op,fields) => envelope(op,[M('ResponseMessages',[
    M(op+'ResponseMessage',[ok(),M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:'item-1',ChangeKey:'ck-1'}),...fields
    ])])],success)
  ])]);
  const mailbox = email => T('Mailbox',[T('EmailAddress',email)]);
  const attendees = (tag,list) => T(tag,list.map(email=>T('Attendee',[mailbox(email)])));
  const free = '0'.repeat(192); // Два UTC-дня, первый слот встречи — последний слот первого дня.
  const busy = slots => M('FreeBusyResponse',[
    M('ResponseMessage',[ok()],success),M('FreeBusyView',[
      T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy',slots)
    ])
  ]);
  return {
    CreateItem:item('CreateItem',[]),
    GetItem:item('GetItem',[
      T('ParentFolderId',[],{Id:folder}),T('Subject',input.subject),T('Start',input.start),T('End',input.end),
      T('CalendarItemType',series?'RecurringMaster':'Single'),T('IsMeeting','true'),T('Organizer',[mailbox(owner)]),
      attendees('RequiredAttendees',input.required),attendees('OptionalAttendees',input.optional),attendees('Resources',input.resources)
    ]),
    GetUserAvailability:envelope('GetUserAvailability',[M('FreeBusyResponseArray',[
      busy(free),busy(free),busy('0'.repeat(95)+'22'+'0'.repeat(95)),busy(free)
    ])])
  };
}

function boot({realPreviewIO=false,series=true}={}) {
  const ctx = vm.createContext({URL,Intl,Date:class extends Date {
    static now() {return Date.parse('2026-12-15T00:00:00.000Z');}
  }});
  for(const name of ['core.js','meeting-wire.js','recurrence.js','planner-wire.js','meeting-controller.js']) {
    const filename = 'xpi/'+name;
    vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const replies = documents(ctx.Ews,series), calls = [];
  const b = {key:owner,email:owner,hash:'mailbox',gen:1,ready:true,c:{getProperty:()=>false}};
  let credentials = 0, tokens = 0, entries = {};
  const parser = {parseFromString(op,type){
    assert.equal(type,'application/xml');
    assert.ok(Object.hasOwn(replies,op),`Нет ответа для ${op}`);
    return replies[op];
  }};
  const send = async (op,body) => {
    calls.push({op,body});
    assert.ok(Object.hasOwn(replies,op),`Неожиданная команда ${op}`);
    return op;
  };
  const ctl = new ctx.MeetingController({
    binding:key=>key===owner?b:null, offline:()=>false, ownerStillMatches:()=>true,
    credentials:async()=>{credentials++;return {};}, parser:()=>parser,
    uuid:()=>`preview-${++tokens}`, hash:()=>'0123456789abcdef'.repeat(4),
    call:(_b,_auth,op,body)=>send(op,body), refresh:()=>{},
    readJournal:async()=>({...entries}), saveJournal:async(_b,value)=>{entries={...value};}
  });
  if(!realPreviewIO) ctl.previewIO = async () => ({b,bindingGen:b.gen,parser,read:send});
  ctl.owned = async () => folder;
  return {ctl,calls,ops:()=>calls.map(({op})=>op),credentials:()=>credentials};
}

function assertSeries(ctl,view) {
  assert.equal(view.recurrenceSummary,summary);
  assert.deepEqual(structuredClone(ctl.previews.get(view.token).draft.recurrence),normalized);
}

async function assertCreate(h,token,expectedXml,expectedOps) {
  const result = await h.ctl.confirm(token);
  assert.deepEqual(structuredClone(result),{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.ops(),expectedOps);
  const [create] = h.calls.filter(({op})=>op==='CreateItem');
  assert.deepEqual(Buffer.from(create.body),Buffer.from(expectedXml));
}

test('previewCreate сохраняет шаблон серии, confirm отправляет точные байты одного CreateItem', async () => {
  const h = boot();
  const view = await h.ctl.previewCreate(owner,{...input,recurrence});
  assertSeries(h.ctl,view);
  assert.deepEqual(h.ops(),[]);
  await assertCreate(h,view.token,seriesXml,['CreateItem','GetItem']);
});

test('previewPlanned сохраняет шаблон и сводку при занятости необязательного участника', async () => {
  const h = boot();
  const view = await h.ctl.previewPlanned(owner,{...input,recurrence},plan);
  assertSeries(h.ctl,view);
  assert.deepEqual(view.optionalConflicts,['b@example.invalid']);
  assert.deepEqual(h.ops(),['GetUserAvailability']);
  assert.match(h.calls[0].body,/<m:GetUserAvailabilityRequest>/);
  await assertCreate(h,view.token,seriesXml,['GetUserAvailability','GetUserAvailability','CreateItem','GetItem']);
});

test('невалидный повтор отклоняется после получения привязки и до любого SOAP в обоих предпросмотрах', async () => {
  /* Порядок контроллера: previewIO получает привязку (здесь — credentials), затем W.draft валидирует
     черновик. Поэтому credentials вызываются один раз, а транспорт и журнал остаются нетронутыми. */
  const credentials = {};
  const invalid = [
    ['interval 0',{...recurrence,interval:0}],
    ['end раньше начала',{...recurrence,range:{kind:'date',end:'2026-12-14'}}]
  ];
  for(const entry of ['previewCreate','previewPlanned']) {
    for(const [label,bad] of invalid) {
      // Штатный previewIO: иначе подмена скроет обращение к credentials.
      const h = boot({realPreviewIO:true});
      await assert.rejects(h.ctl[entry](owner,{...input,recurrence:bad},plan),{code:'InvalidRecurrence'});
      assert.deepEqual(h.calls,[]);
      assert.equal(h.ctl.previews.size,0);
      credentials[`${entry}: ${label}`] = h.credentials();
    }
  }
  assert.deepEqual(credentials,{
    'previewCreate: interval 0':1, 'previewCreate: end раньше начала':1,
    'previewPlanned: interval 0':1, 'previewPlanned: end раньше начала':1
  });
});

test('без повтора сохранённый черновик не содержит recurrence и CreateItem совпадает с эталоном', async () => {
  const h = boot({series:false});
  const view = await h.ctl.previewCreate(owner,input);
  assert.equal(Object.hasOwn(h.ctl.previews.get(view.token).draft,'recurrence'),false);
  assert.equal(Object.hasOwn(view,'recurrenceSummary'),false);
  assert.deepEqual(h.ops(),[]);
  await assertCreate(h,view.token,legacy,['CreateItem','GetItem']);
});

test('повторный confirm токена серии не отправляет второй CreateItem', async () => {
  const h = boot();
  const {token} = await h.ctl.previewCreate(owner,{...input,recurrence});
  await assertCreate(h,token,seriesXml,['CreateItem','GetItem']);
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.ops(),['CreateItem','GetItem']);
});
