/* EWS scheduling: pure XML. No socket, credential or profile access. */
var MeetingWire = (() => {
  'use strict';
  const {esc,wrap,shape,kids,one,txt,messages,key,m,t,Fault} = Ews;
  const type = Object.freeze({accept:'AcceptItem', tentative:'TentativelyAcceptItem', decline:'DeclineItem'});
  const response = Object.freeze({accept:'Accept', tentative:'Tentative', decline:'Decline'});
  const bad = code => { throw new Fault(code); };
  // P2/5: вложения только метаданными, с жёсткими лимитами. Содержимое файлов не запрашивается и не отправляется.
  const ATT_MAX = 20, ATT_NAME = 255, ATT_TYPE = 255, ATT_ID = 4096, ATT_CID = 998, ATT_SIZE = 52428800;
  const lone = s => { for (let j = 0; j < s.length; j++) { const c = s.charCodeAt(j); if (c >= 0xd800 && c <= 0xdbff) { const d = s.charCodeAt(j + 1); if (!(d >= 0xdc00 && d <= 0xdfff)) return true; j++; } else if (c >= 0xdc00 && c <= 0xdfff) return true; } return false; };
  // Никогда не бросает: битое или огромное вложение не должно скрывать саму встречу.
  function attachments(node) {
    const has = txt(node, 'HasAttachments', 8) === 'true', box = kids(node, t, 'Attachments')[0];
    const all = box ? [...box.children].filter(n => n && (n.localName === 'FileAttachment' || n.localName === 'ItemAttachment')) : [];
    const listed = []; let invalid = 0, bytes = 0, taken = 0;
    for (const el of all) {
      const isFile = el.localName === 'FileAttachment';
      const name = txt(el, 'Name', ATT_NAME + 1).replace(/[\u0000-\u001f\ufffe\uffff]/g, '').replace(/\s+/g, ' ').trim();
      const sizeText = txt(el, 'Size', 20).trim(), type = txt(el, 'ContentType', ATT_TYPE + 1), cid = isFile ? txt(el, 'ContentId', ATT_CID + 1) : '';
      const ref = kids(el, t, isFile ? 'AttachmentId' : 'ItemId')[0], id = ref ? String(ref.getAttribute('Id') || '') : '';
      if (!name || name.length > ATT_NAME || lone(name) || !/^\d{1,20}$/.test(sizeText) || !Number.isSafeInteger(Number(sizeText)) || type.length > ATT_TYPE || cid.length > ATT_CID || id.length > ATT_ID) { invalid++; continue; }
      if (taken >= ATT_MAX) continue;
      taken++;
      const size = Number(sizeText), tooBig = size > ATT_SIZE;
      if (!tooBig) bytes = Math.min(bytes + size, Number.MAX_SAFE_INTEGER);
      listed.push({kind: isFile ? 'file' : 'item', name, type, size, inline: txt(el, 'IsInline', 8).trim() === 'true', tooBig, id});
    }
    const unknown = box ? [...box.children].filter(n => n && n.localName !== 'FileAttachment' && n.localName !== 'ItemAttachment').length : 0;
    return {count: all.length, listed, omitted: all.length - listed.length - invalid, invalid: invalid + unknown, unparsed: has && listed.length === 0, bytes};
  }
  /* Наши запросы записи не должны трогать вложения: число операций с вложениями в теле запроса. */
  function attachmentWrites(xml) { const re = /<[tm]:(?:CreateAttachment|DeleteAttachment)(?=[\s/>])|<t:Attachments>/g; let n = 0; while (re.exec(String(xml))) n++; return n; }
  // Product-private MAPI named property, only on new CalendarItems. Locates an uncertain submission.
  const marker = '<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>';
  function text(v,max,required=false) {
    if(typeof v!=='string'||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(v)||/[\uD800-\uDFFF]/u.test(v)||(required&&!v.trim()))bad('InvalidDraft');
    return v.trim();
  }
  function address(v) {const s=typeof v==='string'?Ews.mail(v):'';if(!s||!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9.-]+$/.test(s)||s.startsWith('.')||s.includes('..')||s.includes('.@'))bad('InvalidAddress');return s;}
  function date(v){if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString()!==v)bad('InvalidDate');return v;}
  function draft(v,owner){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['subject','body','location','start','end','required','optional','resources'].includes(k)))bad('InvalidDraft');let start=date(v.start),end=date(v.end);if(end<=start)bad('InvalidDate');const seats=new Set([address(owner)]);
    function recipients(list){if(!Array.isArray(list)||list.length>100)bad('InvalidAddress');return list.map(x=>{const s=address(x);if(seats.has(s))bad('DuplicateAddress');seats.add(s);return s;}).sort();}
    const required=recipients(v.required),optional=recipients(v.optional),resources=recipients(v.resources===undefined?[]:v.resources);if(seats.size<2||seats.size>101)bad('InvalidAddress');return {subject:text(v.subject,255,true),start,end,location:text(v.location,255),body:text(v.body,16000),required,optional,...(resources.length?{resources}:{})};}
  // Personal appointment: no attendees at all, therefore no invitations may ever leave the mailbox.
  function personalDraft(v){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['subject','body','location','start','end','allDay','reminder','busy','sensitivity','categories'].includes(k)))bad('InvalidDraft');
    const start=date(v.start),end=date(v.end);if(end<=start)bad('InvalidDate');
    const allDay=v.allDay===undefined?false:v.allDay;if(typeof allDay!=='boolean')bad('InvalidAllDay');
    if(allDay&&(!/T00:00:00\.000Z$/.test(start)||!/T00:00:00\.000Z$/.test(end)||(Date.parse(end)-Date.parse(start))%86400000!==0||Date.parse(end)-Date.parse(start)<86400000))bad('InvalidAllDay');
    let reminder={set:false,minutes:0};if(v.reminder!==undefined){const r=v.reminder;if(!Number.isInteger(r)||r<0||r>20160)bad('InvalidReminder');reminder={set:true,minutes:r};}
    const busy=v.busy===undefined?'Busy':v.busy;if(!['Free','Tentative','Busy','OOF'].includes(busy))bad('InvalidBusy');
    const sensitivity=v.sensitivity===undefined?'Normal':v.sensitivity;if(!['Normal','Personal','Private','Confidential'].includes(sensitivity))bad('InvalidSensitivity');
    const raw=v.categories===undefined?[]:v.categories;if(!Array.isArray(raw)||raw.length>20)bad('InvalidCategories');const seen=new Set();
    const categories=raw.map(c=>{if(typeof c!=='string'||c.length>255||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(c)||/[\uD800-\uDFFF]/u.test(c))bad('InvalidCategories');const s=c.trim();if(!s||seen.has(s))bad('InvalidCategories');seen.add(s);return s;});
    return {subject:text(v.subject,255,true),body:text(v.body===undefined?'':v.body,16000),location:text(v.location===undefined?'':v.location,255),start,end,allDay,reminder,busy,sensitivity,categories};}
  function messageId(v){if(typeof v!=='string'||v.length>998||/[\s\x00-\x1f]/.test(v))bad('InvalidMessageId');const s=v.startsWith('<')&&v.endsWith('>')?v.slice(1,-1):v;if(!/^[^<>@]+@[^<>@]+$/.test(s))bad('InvalidMessageId');return '<'+s+'>';}
  function ref(v){if(typeof v!=='string'||!v||v.length>4096||/[\x00-\x1f]/.test(v))bad('InvalidId');return esc(v);}
  function named(id,email=''){if(!['calendar','inbox','sentitems'].includes(id))bad('InvalidId');return `<t:DistinguishedFolderId Id="${id}">${email?'<t:Mailbox><t:EmailAddress>'+esc(address(email))+'</t:EmailAddress></t:Mailbox>':''}</t:DistinguishedFolderId>`;}
  function folderRequest(id,owner){return wrap(`<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape><m:FolderIds>${named(id,owner)}</m:FolderIds></m:GetFolder>`);}
  function parseFolder(parser,xml,id){const [msg,...rest]=messages(parser,'GetFolder',xml);if(rest.length)bad('InvalidResponse');const folders=one(msg,m,'Folders'),els=[...folders.children];if(els.length!==1||els[0].namespaceURI!==t||(id==='calendar'&&els[0].localName!=='CalendarFolder'))bad('InvalidResponse');const f=one(els[0],t,'FolderId').getAttribute('Id');ref(f);return f;}
  function create(folder,v,signature){if(!/^[a-f0-9]{64}$/.test(signature))bad('InvalidId');const group=(tag,list)=>list.length?`<t:${tag}>${list.map(email=>`<t:Attendee><t:Mailbox><t:EmailAddress>${esc(email)}</t:EmailAddress></t:Mailbox></t:Attendee>`).join('')}</t:${tag}>`:'';
    return wrap(`<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="${ref(folder)}"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>${esc(v.subject)}</t:Subject><t:Body BodyType="Text">${esc(v.body)}</t:Body><t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty><t:Start>${v.start}</t:Start><t:End>${v.end}</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>${esc(v.location)}</t:Location>${group('RequiredAttendees',v.required)}${group('OptionalAttendees',v.optional)}${group('Resources',v.resources||[])}<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem>`);}
  function personal(folder,v,signature){if(!/^[a-f0-9]{64}$/.test(signature))bad('InvalidId');
    const cats=v.categories.length?`<t:Categories>${v.categories.map(c=>`<t:String>${esc(c)}</t:String>`).join('')}</t:Categories>`:'';
    const rem=v.reminder.set?`<t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>${v.reminder.minutes}</t:ReminderMinutesBeforeStart>`:'<t:ReminderIsSet>false</t:ReminderIsSet>';
    return wrap(`<m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="${ref(folder)}"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>${esc(v.subject)}</t:Subject><t:Body BodyType="Text">${esc(v.body)}</t:Body><t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty><t:Start>${v.start}</t:Start><t:End>${v.end}</t:End><t:IsAllDayEvent>${v.allDay?'true':'false'}</t:IsAllDayEvent><t:LegacyFreeBusyStatus>${v.busy}</t:LegacyFreeBusyStatus><t:Location>${esc(v.location)}</t:Location>${cats}${rem}<t:Sensitivity>${v.sensitivity}</t:Sensitivity><t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem>`);}
  function reply(action,id,ck){if(!Object.hasOwn(type,action))bad('InvalidAction');return wrap(`<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:${type[action]}><t:ReferenceItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/></t:${type[action]}></m:Items></m:CreateItem>`);}
  function parseWrite(parser,xml,isNew){const [msg,...rest]=messages(parser,'CreateItem',xml);if(rest.length)bad('InvalidResponse');if(!isNew)return null;return key(one(one(msg,m,'Items'),t,'CalendarItem'));}
  // Readback of a personal appointment: the fields Outlook shows must match what was asked, without a second write.
  const pfields=['item:ParentFolderId','item:Subject','item:Sensitivity','item:Categories','calendar:Start','calendar:End','calendar:IsAllDayEvent','calendar:LegacyFreeBusyStatus','calendar:CalendarItemType','calendar:IsCancelled','calendar:IsMeeting','calendar:ReminderIsSet','calendar:ReminderMinutesBeforeStart','calendar:Location','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources'];
  function personalCheckRequest(id){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>${shape(pfields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  function personalCheck(parser,xml){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');const it=one(one(msg,m,'Items'),t,'CalendarItem');const {id,ck}=key(it);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    /* Отсутствующий элемент — «сервер не сообщил», а не «совпало»: такой признак не подтверждает и не опровергает запись. */
    const val=tag=>kids(it,t,tag).length?txt(it,tag,2048):undefined;const flag=tag=>val(tag)===undefined?undefined:val(tag)==='true';
    const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12),a=!route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    const catsBlock=kids(it,t,'Categories')[0],cats=catsBlock?kids(catsBlock,t,'String').map(n=>(n.textContent||'').slice(0,255)):undefined;
    const minutes=val('ReminderMinutesBeforeStart');
    return {id,ck,folder,subject:val('Subject'),start:val('Start'),end:val('End'),location:val('Location'),itemType:val('CalendarItemType'),isMeeting:flag('IsMeeting'),cancelled:flag('IsCancelled'),allDay:flag('IsAllDayEvent'),busy:val('LegacyFreeBusyStatus'),sensitivity:val('Sensitivity'),reminderSet:flag('ReminderIsSet'),reminderMinutes:minutes===undefined?undefined:Number(minutes),categories:cats,guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort()};}
  const common=['item:ParentFolderId','item:Subject','item:ResponseObjects','calendar:Start','calendar:End','calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:MyResponseType','calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources','calendar:Location'];
  function detailsRequest(id,kind){if(!['calendar','request'].includes(kind))bad('InvalidItem');const extra=kind==='request'?['meeting:AssociatedCalendarItemId','meeting:IsOutOfDate','meeting:HasBeenProcessed','meeting:IsDelegated','meetingRequest:MeetingRequestType','message:InternetMessageId']:[];return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape([...common,...extra,'item:HasAttachments','item:Attachments'])}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  function details(parser,xml,kind){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');const it=one(one(msg,m,'Items'),t,kind==='request'?'MeetingRequest':'CalendarItem');const {id,ck}=key(it);ref(ck);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const a=mail(x);if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    const actions=Object.keys(type).filter(k=>kids(kids(it,t,'ResponseObjects')[0],t,type[k]).length);const link=kids(it,t,'AssociatedCalendarItemId')[0]?.getAttribute('Id')||'';
    return {id,ck,folder,kind,subject:txt(it,'Subject',255),start:txt(it,'Start',64),end:txt(it,'End',64),location:txt(it,'Location',255),org:mail(kids(it,t,'Organizer')[0]),guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort(),uid:txt(it,'UID',2048),cancelled:txt(it,'IsCancelled',8)==='true',isMeeting:txt(it,'IsMeeting',8)==='true',itemType:txt(it,'CalendarItemType',32),mine:txt(it,'MyResponseType',32),actions,link,attachments:attachments(it),obsolete:txt(it,'IsOutOfDate')==='true'||txt(it,'MeetingRequestType')==='Outdated',processed:txt(it,'HasBeenProcessed')==='true',delegated:txt(it,'IsDelegated')==='true'||txt(it,'MeetingRequestType')==='PrincipalWantsCopy',internetId:kind==='request'?txt(it,'InternetMessageId',998):''};}
  function find(folder,field,value){const f=field==='marker'?marker:field==='internet'?'<t:FieldURI FieldURI="message:InternetMessageId"/>':bad('InvalidField');return wrap(`<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape><m:IndexedPageItemView MaxEntriesReturned="2" Offset="0" BasePoint="Beginning"/><m:Restriction><t:IsEqualTo>${f}<t:FieldURIOrConstant><t:Constant Value="${esc(value)}"/></t:FieldURIOrConstant></t:IsEqualTo></m:Restriction><m:ParentFolderIds><t:FolderId Id="${ref(folder)}"/></m:ParentFolderIds></m:FindItem>`);}
  function found(parser,xml,expected){const [msg,...rest]=messages(parser,'FindItem',xml);if(rest.length)bad('InvalidResponse');const root=one(msg,m,'RootFolder');if(!['1','true'].includes(root.getAttribute('IncludesLastItemInRange')))bad('Ambiguous');const containers=kids(root,t,'Items');if(!containers.length&&root.getAttribute('TotalItemsInView')==='0')return null;if(containers.length!==1)bad('InvalidResponse');const a=[...containers[0].children];if(!a.length)return null;if(a.length!==1)bad('Ambiguous');if(a[0].namespaceURI!==t||a[0].localName!==expected)bad('NotInvitation');return key(a[0]);}
  /* Серии (P2, строка 09): серия и её экземпляр читаются разными запросами и не смешиваются.
     Разбор строгий: неизвестный шаблон, отсутствующий диапазон или противоречивый тип элемента
     дают InvalidResponse, а не «примерно похоже». */
  const kinds = Object.freeze(['Single','Occurrence','Exception','RecurringMaster']);
  const patterns = Object.freeze(['DailyRecurrence','WeeklyRecurrence','AbsoluteMonthlyRecurrence','RelativeMonthlyRecurrence','AbsoluteYearlyRecurrence','RelativeYearlyRecurrence']);
  const weekdays = Object.freeze(['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']);
  const indexes = Object.freeze(['First','Second','Third','Fourth','Last']);
  const months = Object.freeze(['January','February','March','April','May','June','July','August','September','October','November','December']);
  const shapeOf = Object.freeze({DailyRecurrence:'Daily',WeeklyRecurrence:'Weekly',AbsoluteMonthlyRecurrence:'AbsoluteMonthly',RelativeMonthlyRecurrence:'RelativeMonthly',AbsoluteYearlyRecurrence:'AbsoluteYearly',RelativeYearlyRecurrence:'RelativeYearly'});
  function srange(v){if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v)||new Date(v+'T00:00:00.000Z').toISOString().slice(0,10)!==v)bad('InvalidResponse');return v;}
  function sint(v,lo,hi){if(typeof v!=='string'||!/^\d{1,3}$/.test(v))bad('InvalidResponse');const n=Number(v);if(n<lo||n>hi)bad('InvalidResponse');return n;}
  function recurrence(el){const found=patterns.filter(n=>kids(el,t,n).length);if(found.length!==1)bad('InvalidResponse');const name=found[0],p=kids(el,t,name)[0];
    const out={type:shapeOf[name],interval:sint(txt(p,'Interval',8),1,999)};
    const days=single=>{const raw=txt(p,'DaysOfWeek',64).split(/\s+/).filter(Boolean);if(!raw.length||raw.length>7||new Set(raw).size!==raw.length||raw.some(d=>!weekdays.includes(d))||(single&&raw.length!==1))bad('InvalidResponse');return raw;};
    const pick=(tag,set)=>{const v=txt(p,tag,16);if(!set.includes(v))bad('InvalidResponse');return v;};
    if(name==='WeeklyRecurrence'){out.days=days(false);out.firstDay=pick('FirstDayOfWeek',weekdays);}
    else if(name==='AbsoluteMonthlyRecurrence')out.dayOfMonth=sint(txt(p,'DayOfMonth',4),1,31);
    else if(name==='RelativeMonthlyRecurrence'){out.days=days(true);out.index=pick('DayOfWeekIndex',indexes);}
    else if(name==='AbsoluteYearlyRecurrence'){out.dayOfMonth=sint(txt(p,'DayOfMonth',4),1,31);out.month=pick('Month',months);}
    else if(name==='RelativeYearlyRecurrence'){out.days=days(true);out.index=pick('DayOfWeekIndex',indexes);out.month=pick('Month',months);}
    const bounds=['NoEndRecurrence','EndDateRecurrence','NumberedRecurrence'].filter(n=>kids(el,t,n).length);if(bounds.length!==1)bad('InvalidResponse');const b=kids(el,t,bounds[0])[0],start=srange(txt(b,'StartDate',16));
    if(bounds[0]==='NoEndRecurrence')out.range={kind:'none',start};
    else if(bounds[0]==='EndDateRecurrence'){const end=srange(txt(b,'EndDate',16));if(end<start)bad('InvalidResponse');out.range={kind:'date',start,end};}
    else out.range={kind:'count',start,count:sint(txt(b,'NumberOfOccurrences',8),1,999)};
    return out;}
  const sfields=['item:ParentFolderId','item:Subject','calendar:Start','calendar:End','calendar:IsAllDayEvent','calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:IsRecurring','calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources','calendar:Location','calendar:StartTimeZone','calendar:EndTimeZone','calendar:SeriesId','calendar:RecurrenceId','calendar:Recurrence','calendar:ModifiedOccurrences','calendar:DeletedOccurrences'];
  /* Контракт времени: start/end/recurrenceId возвращаются как текст сервера; запрос всегда несёт
     TimeZoneContext UTC (см. wrap в core.js), поэтому ожидаемый вид — UTC с суффиксом Z. Локальное
     время сюда не подставляется: иначе вызывающий код принял бы его за UTC. */
  function seriesRequest(id){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape(sfields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  function series(parser,xml){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');const it=one(one(msg,m,'Items'),t,'CalendarItem');const {id,ck}=key(it);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    const itemType=txt(it,'CalendarItemType',32);if(!kinds.includes(itemType))bad('InvalidResponse');
    /* Экземпляр и исключение обязаны ссылаться на серию; серия и одиночная запись — нет. */
    const sids=kids(it,t,'SeriesId');if((itemType==='Occurrence'||itemType==='Exception')&&sids.length!==1)bad('InvalidResponse');
    if((itemType==='Single'||itemType==='RecurringMaster')&&sids.length)bad('InvalidResponse');
    const seriesId=sids.length?sids[0].getAttribute('Id'):'';if(seriesId)ref(seriesId);
    const rid=kids(it,t,'RecurrenceId');if(rid.length>1)bad('InvalidResponse');
    /* Экземпляр обязан быть опознаваем по моменту; серия и одиночная запись такого поля не несут. */
    if((itemType==='Occurrence'||itemType==='Exception')&&rid.length!==1)bad('InvalidResponse');
    if((itemType==='Single'||itemType==='RecurringMaster')&&rid.length)bad('InvalidResponse');
    const recurrenceId=rid.length?(rid[0].textContent||'').trim():'';
    if(recurrenceId&&!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(recurrenceId))bad('InvalidResponse');
    const blocks=kids(it,t,'Recurrence');if(blocks.length>1)bad('InvalidResponse');const pattern=blocks.length?recurrence(blocks[0]):null;
    if(itemType==='RecurringMaster'&&!pattern)bad('InvalidResponse');
    if(itemType!=='RecurringMaster'&&pattern)bad('InvalidResponse');
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};
    const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const a=mail(x);if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    return {id,ck,folder,itemType,seriesId,recurrenceId,uid:txt(it,'UID',2048),subject:txt(it,'Subject',255),start:txt(it,'Start',64),end:txt(it,'End',64),allDay:txt(it,'IsAllDayEvent',8)==='true',cancelled:txt(it,'IsCancelled',8)==='true',isMeeting:txt(it,'IsMeeting',8)==='true',organizer:mail(kids(it,t,'Organizer')[0]),guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort(),location:txt(it,'Location',255),startTz:kids(it,t,'StartTimeZone')[0]?.getAttribute('Id')||'',endTz:kids(it,t,'EndTimeZone')[0]?.getAttribute('Id')||'',recurrence:pattern,exceptions:{modified:kids(kids(it,t,'ModifiedOccurrences')[0],t,'Occurrence').length,deleted:kids(kids(it,t,'DeletedOccurrences')[0],t,'DeletedOccurrence').length}};}
  /* Запись серии (P2, строка 09). Один экземпляр адресуется по схеме EWS: OccurrenceItemId
     с идентификатором и ChangeKey мастера (ChangeKey общий для мастера и всех экземпляров)
     и InstanceIndex — номером с 1 во всей серии, а не в показанном окне. Изменение и отмена
     одного экземпляра подтверждены схемой Exchange; изменение «всей серии» и «будущей части»
     пока не реализуется: семантика сдвига будущих экземпляров не подтверждена на целевой
     версии Exchange, поэтому scope с kind='series' отвергается, а не выполняется наугад. */
  const audiences = Object.freeze(['SendToNone','SendToAllAndSaveCopy']);
  function audience(v){if(!audiences.includes(v))bad('InvalidAudience');return v;}
  function scope(v){if(!v||typeof v!=='object'||Array.isArray(v))bad('InvalidScope');
    if(v.kind==='series')bad('SeriesScopeUnsupported');
    if(v.kind!=='occurrence'||Object.keys(v).some(k=>!['kind','index'].includes(k))||!Number.isInteger(v.index)||v.index<1||v.index>100000)bad('InvalidScope');
    return {kind:'occurrence',index:v.index};}
  function occurrenceId(masterId,ck,index){const id=ref(masterId),k=ref(ck);if(!Number.isInteger(index)||index<1||index>100000)bad('InvalidScope');
    return `<t:OccurrenceItemId RecurringMasterId="${id}" ChangeKey="${k}" InstanceIndex="${index}"/>`;}
  function occurrenceReadRequest(masterId,ck,index){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape(sfields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds>${occurrenceId(masterId,ck,index)}</m:ItemIds></m:GetItem>`);}
  function occurrenceChange(masterId,ck,index,change,aud){if(!change||typeof change!=='object'||Array.isArray(change)||Object.keys(change).some(k=>!['start','end'].includes(k)))bad('InvalidDraft');
    if(typeof change.start!=='string'||typeof change.end!=='string')bad('InvalidDraft');
    const start=date(change.start),end=date(change.end);if(end<=start)bad('InvalidDate');
    return wrap(`<m:UpdateItem ConflictResolution="AlwaysOverwrite" SendMeetingInvitationsOrCancellations="${audience(aud)}"><m:ItemChanges><t:ItemChange>${occurrenceId(masterId,ck,index)}<t:Updates><t:SetItemField><t:FieldURI FieldURI="calendar:Start"/><t:CalendarItem><t:Start>${start}</t:Start></t:CalendarItem></t:SetItemField><t:SetItemField><t:FieldURI FieldURI="calendar:End"/><t:CalendarItem><t:End>${end}</t:End></t:CalendarItem></t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);}
  /* Отмена одного экземпляра не удаляет историю серии: экземпляр уходит в DeletedOccurrences мастера. */
  function cancelOccurrence(masterId,ck,index,aud){return wrap(`<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="${audience(aud)}"><m:ItemIds>${occurrenceId(masterId,ck,index)}</m:ItemIds></m:DeleteItem>`);}
  /* Чтение одного экземпляра: разбирается тем же строгим series(), но тип обязан быть экземпляром. */
  function occurrence(parser,xml){const d=series(parser,xml);if(d.itemType!=='Occurrence'&&d.itemType!=='Exception')bad('InvalidResponse');return d;}
  /* Ответ UpdateItem на OccurrenceItemId: возвращается ItemId самого экземпляра, а не мастера,
     поэтому подтверждением служит сам факт успешного ответа с непустыми Id и ChangeKey. */
  function occurrenceAck(parser,xml){const [msg,...rest]=messages(parser,'UpdateItem',xml);if(rest.length)bad('InvalidResponse');
    const items=kids(msg,m,'Items');if(items.length!==1)bad('InvalidResponse');const els=[...items[0].children];if(els.length!==1||els[0].namespaceURI!==t||els[0].localName!=='CalendarItem')bad('InvalidResponse');
    const {id,ck}=key(els[0]);if(!ck)bad('InvalidResponse');
    const cs=kids(msg,m,'ConflictResults');if(cs.length>1)bad('InvalidResponse');if(cs.length&&one(cs[0],t,'Count').textContent.trim()!=='0')bad('InvalidResponse');
    return {id,ck};}
  /* Строгий момент с приведением к миллисекундам: сервер вправе вернуть время без дробной части. */
  function at(v){if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(v)||!Number.isFinite(Date.parse(v)))bad('InvalidDate');return new Date(Date.parse(v)).toISOString();}
  function flag(node,tag){const v=txt(node,tag,8);if(v==='true')return true;if(v==='false')return false;bad('InvalidResponse');}
  /* Чтение экземпляра по OccurrenceItemId: SeriesId и RecurrenceId обязательны, иначе нельзя
     доказать, что прочитан именно экземпляр выбранной серии и выбранного слота. */
  function occurrenceRead(parser,xml){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');
    const it=one(one(msg,m,'Items'),t,'CalendarItem');const {id,ck}=key(it);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    const itemType=txt(it,'CalendarItemType',32);if(itemType!=='Occurrence'&&itemType!=='Exception')bad('InvalidResponse');
    const sids=kids(it,t,'SeriesId');if(sids.length!==1)bad('InvalidResponse');const seriesId=ref(sids[0].getAttribute('Id'));
    const rids=kids(it,t,'RecurrenceId');if(rids.length!==1)bad('InvalidResponse');const ri=(rids[0].textContent||'').trim();if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(ri))bad('InvalidResponse');
    const start=at(txt(it,'Start',64)),end=at(txt(it,'End',64));if(end<=start)bad('InvalidDate');
    const uid=txt(it,'UID',2048);if(!uid)bad('InvalidResponse');
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};
    const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const a=mail(x);if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    return {id,ck,folder,itemType,seriesId,recurrenceId:ri,uid,subject:txt(it,'Subject',255),start,end,allDay:flag(it,'IsAllDayEvent'),cancelled:flag(it,'IsCancelled'),isMeeting:flag(it,'IsMeeting'),organizer:mail(kids(it,t,'Organizer')[0]),guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort()};}
  /* Ответ DeleteItem на один экземпляр: messages() уже требует ResponseClass=Success и NoError,
     а ItemId в ответе может быть без ChangeKey, поэтому отдельная проверка идентификатора не нужна. */
  function deleteAck(parser,xml){const [msg,...rest]=messages(parser,'DeleteItem',xml);if(rest.length)bad('InvalidResponse');return true;}
  return {draft,personalDraft,create,personal,reply,response,folderRequest,parseFolder,detailsRequest,details,attachments,attachmentWrites,parseWrite,personalCheckRequest,personalCheck,seriesRequest,series,scope,occurrenceId,occurrenceReadRequest,occurrenceChange,cancelOccurrence,occurrence,occurrenceAck,occurrenceRead,deleteAck,find,found,messageId,address};
})();
