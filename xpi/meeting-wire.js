/* EWS scheduling: pure XML. No socket, credential or profile access. */
var MeetingWire = (() => {
  'use strict';
  const {esc,wrap,shape,kids,one,txt,messages,key,m,t,Fault} = Ews;
  const type = Object.freeze({accept:'AcceptItem', tentative:'TentativelyAcceptItem', decline:'DeclineItem'});
  const response = Object.freeze({accept:'Accept', tentative:'Tentative', decline:'Decline'});
  const bad = code => { throw new Fault(code); };
  // GetItem читает только метаданные; содержимое читается отдельным GetAttachment.
  const ATT_MAX = 20, ATT_NAME = 255, ATT_TYPE = 255, ATT_ID = 4096, ATT_CID = 998, ATT_SIZE = 52428800;
  const lone = s => { for (let j = 0; j < s.length; j++) { const c = s.charCodeAt(j); if (c >= 0xd800 && c <= 0xdbff) { const d = s.charCodeAt(j + 1); if (!(d >= 0xdc00 && d <= 0xdfff)) return true; j++; } else if (c >= 0xdc00 && c <= 0xdfff) return true; } return false; };
  // Никогда не бросает: битое или огромное вложение не должно скрывать саму встречу.
  function attachments(node) {
    const has = txt(node, 'HasAttachments', 8) === 'true', box = kids(node, t, 'Attachments')[0];
    const all = box ? [...box.children].filter(n => n && (n.localName === 'FileAttachment' || n.localName === 'ItemAttachment')) : [];
    const listed = [], counts = {file: new Map(), item: new Map()}, listedCounts = {file: new Map(), item: new Map()};
    let invalid = 0, bytes = 0, taken = 0;
    for (const el of all) {
      const isFile = el.localName === 'FileAttachment', kind = isFile ? 'file' : 'item';
      const name = txt(el, 'Name', ATT_NAME + 1).replace(/[\u0000-\u001f\ufffe\uffff]/g, '').replace(/\s+/g, ' ').trim();
      const sizeText = txt(el, 'Size', 20).trim(), type = txt(el, 'ContentType', ATT_TYPE + 1), cid = isFile ? txt(el, 'ContentId', ATT_CID + 1) : '';
      const refs = kids(el, t, isFile ? 'AttachmentId' : 'ItemId'), id = refs[0]?.getAttribute('Id') || '';
      if (el.namespaceURI !== t || refs.length !== 1 || !id || id.length > ATT_ID) { invalid++; continue; }
      counts[kind].set(id, (counts[kind].get(id) || 0) + 1);
      if (!name || name.length > ATT_NAME || lone(name) || !/^\d{1,20}$/.test(sizeText) || !Number.isSafeInteger(Number(sizeText)) || type.length > ATT_TYPE || cid.length > ATT_CID) { invalid++; continue; }
      if (taken >= ATT_MAX) continue;
      taken++;
      const size = Number(sizeText), tooBig = size > ATT_SIZE;
      if (!tooBig) bytes = Math.min(bytes + size, Number.MAX_SAFE_INTEGER);
      listedCounts[kind].set(id, (listedCounts[kind].get(id) || 0) + 1);
      listed.push({kind, name, type, size, inline: txt(el, 'IsInline', 8).trim() === 'true', tooBig, id});
    }
    // В listed не выдаём ID, который лишь выглядит уникальным в своём пространстве ссылок.
    for (const entry of listed) {
      const {kind, id} = entry;
      if (listedCounts[kind].get(id) === 1 && counts[kind].get(id) !== 1) entry.id = '';
    }
    const unknown = box ? [...box.children].filter(n => n && n.localName !== 'FileAttachment' && n.localName !== 'ItemAttachment').length : 0;
    return {count: all.length, listed, omitted: all.length - listed.length - invalid, invalid: invalid + unknown, unparsed: has && listed.length === 0, bytes};
  }
  // Запас на SOAP, метаданные и переносы строк base64. Проверяется до разбора DOM.
  const ATT_BASE64_MAX = 4 * Math.ceil(ATT_SIZE / 3), ATT_XML_MAX = ATT_BASE64_MAX + 2 * 1024 * 1024;
  const xsi = 'http://www.w3.org/2001/XMLSchema-instance';
  const b64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const invalidAttachment = () => bad('InvalidAttachmentResponse');
  const fileName = v => typeof v === 'string' && v.length <= ATT_NAME && v.trim() && !/[\x00-\x1f\ufffe\uffff]/.test(v) && !lone(v);
  const mimeType = v => typeof v === 'string' && v.length <= ATT_TYPE && !/[^\x20-\x7e]/.test(v) && /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?: *; *[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"[\x20-\x21\x23-\x5b\x5d-\x7e]*"))*$/.test(v);
  const mimeKey = v => v.replace(/^[^; ]+/, x => x.toLowerCase());
  function attachmentRef(id) {
    if (typeof id !== 'string' || /[\ufffe\uffff]/.test(id) || lone(id)) bad('InvalidId');
    return ref(id);
  }
  // item — результат details() для выбранного ItemId. Привязка берётся из GetItem:
  // GetAttachment может вернуть AttachmentId без RootItemId, размера или типа.
  function selectedAttachment(item, id) {
    attachmentRef(item?.id);
    attachmentRef(id);
    const list = item.attachments?.listed;
    if (!Array.isArray(list) || list.length > ATT_MAX) bad('AttachmentUnavailable');
    const [file, ...others] = list.filter(entry => entry?.kind === 'file' && entry.id === id);
    if (!file || others.length || !Number.isSafeInteger(file.size) || file.size < 0) bad('AttachmentUnavailable');
    if (file.size > ATT_SIZE) bad('AttachmentTooLarge');
    if (!fileName(file.name) || !mimeType(file.type)) bad('AttachmentUnavailable');
    return file;
  }
  function attachmentRequest(item, id) {
    selectedAttachment(item, id);
    return getAttachmentRequest(id);
  }
  function getAttachmentRequest(id) {
    return wrap(`<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${attachmentRef(id)}"/></m:AttachmentIds></m:GetAttachment>`);
  }
  function attachmentFields(parser, xml, itemId, id, xmlMax) {
    if (typeof xml !== 'string') invalidAttachment();
    if (xml.length > xmlMax) bad('AttachmentTooLarge');
    let ms, box;
    try {
      ms = messages(parser, 'GetAttachment', xml);
      box = one(ms[0], m, 'Attachments');
    } catch (e) {
      if (!(e instanceof Fault) || e.code === 'InvalidResponse') invalidAttachment();
      throw e;
    }
    const file = box.children[0];
    if (ms.length !== 1 || box.children.length !== 1 || file.namespaceURI !== t || file.localName !== 'FileAttachment') invalidAttachment();
    const field = (tag, required = false) => {
      const matches = Array.from(file.children).filter(el => el.localName === tag);
      const el = matches[0];
      if (matches.length > 1 || (el ? el.namespaceURI !== t || el.children.length ||
          ['true', '1'].includes(el.getAttributeNS?.(xsi, 'nil')?.trim()) : required)) invalidAttachment();
      return el;
    };
    const attId = field('AttachmentId', true), rootId = attId.getAttribute('RootItemId');
    if (attId.getAttribute('Id') !== id || (rootId !== null && rootId !== itemId)) invalidAttachment();
    return field;
  }
  function parseAttachment(parser, xml, item, id) {
    const expected = selectedAttachment(item, id);
    const field = attachmentFields(parser, xml, item.id, id, ATT_XML_MAX);
    const sizeNode = field('Size');
    if (sizeNode) {
      const value = sizeNode.textContent.trim();
      if (!/^\d{1,20}$/.test(value)) invalidAttachment();
      const declared = Number(value);
      if (declared > ATT_SIZE) bad('AttachmentTooLarge');
      if (declared !== expected.size) invalidAttachment();
    }
    const name = field('Name')?.textContent ?? expected.name;
    const type = field('ContentType')?.textContent ?? expected.type;
    if (!fileName(name) || !mimeType(type) || mimeKey(type) !== mimeKey(expected.type)) invalidAttachment();
    const base64 = field('Content', true).textContent.replace(/[ \t\r\n]/g, '');
    if (base64.length > ATT_BASE64_MAX) bad('AttachmentTooLarge');
    if (base64.length % 4) invalidAttachment();
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    const end = base64.length - padding, size = base64.length / 4 * 3 - padding;
    if (size > ATT_SIZE) bad('AttachmentTooLarge');
    if (size !== expected.size || /[^A-Za-z0-9+/]/.test(base64.slice(0, end)) ||
        (padding && (b64Alphabet.indexOf(base64[end - 1]) & (padding === 2 ? 15 : 3)))) invalidAttachment();
    return {name, type, size, base64};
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
  // Вход — только календарная дата: метку времени в черновике не принимаем (прежнее правило).
  function allDayDate(v){
    if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v))bad('InvalidAllDay');
    return date(v+'T00:00:00.000Z');
  }
  // В XML границы дня — полночь UTC; конец не включается.
  function invitationDates(v){const {start,end,allDay}=v;
    if(allDay!==undefined&&typeof allDay!=='boolean')bad('InvalidAllDay');
    if(allDay){
      if(Object.hasOwn(v,'recurrence')||v.recurrence!==undefined)bad('InvalidRecurrence');
      const a=allDayDate(start),b=allDayDate(end);
      if(Date.parse(b)<=Date.parse(a))bad('InvalidDate');
      return {start:a,end:b};
    }
    date(start);date(end);
    if(end<=start)bad('InvalidDate');return {start,end};}
  function categoryList(raw){if(!Array.isArray(raw)||raw.length>20)bad('InvalidCategories');const seen=new Set();return raw.map(c=>{if(typeof c!=='string'||c.length>255||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(c)||/[\uD800-\uDFFF]/u.test(c))bad('InvalidCategories');const s=c.trim();if(!s||seen.has(s))bad('InvalidCategories');seen.add(s);return s;});}
  function draftRecurrence(v,start){
    const enabled=(obj,required,optional=[])=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
      required.every(k=>Object.hasOwn(obj,k))&&Reflect.ownKeys(obj).every(k=>required.includes(k)||optional.includes(k));
    const type=v?.type,interval=v?.interval,fields=['type','interval','range'];
    if(type==='Weekly')fields.push('days');else if(type==='AbsoluteMonthly')fields.push('dayOfMonth');
    else if(type==='RelativeMonthly')fields.push('days','index');
    else if(type==='AbsoluteYearly')fields.push('dayOfMonth','month');
    else if(type==='RelativeYearly')fields.push('days','index','month');
    else if(type!=='Daily')bad('InvalidRecurrence');
    if(!enabled(v,fields))bad('InvalidRecurrence');
    const r=v.range,kind=r?.kind,bounds=['kind'];
    if(kind==='count')bounds.push('count');else if(kind==='date')bounds.push('end');
    else if(kind!=='none')bad('InvalidRecurrence');
    if(!enabled(r,bounds,['start'])||(Object.hasOwn(r,'start')&&r.start!==start))bad('InvalidRecurrence');
    const out={type,interval};
    if(type==='Weekly'){
      if(!Array.isArray(v.days)||v.days.length<1||v.days.length>7)bad('InvalidRecurrence');
      out.days=Array.from(v.days);out.firstDay='Monday';
    }else if(type==='AbsoluteMonthly'||type==='AbsoluteYearly')out.dayOfMonth=v.dayOfMonth;
    else if(type==='RelativeMonthly'||type==='RelativeYearly'){
      if(!Array.isArray(v.days)||v.days.length!==1)bad('InvalidRecurrence');
      out.days=[v.days[0]];out.index=v.index;
    }
    if(type.endsWith('Yearly')){if(interval!==1)bad('InvalidRecurrence');out.month=v.month;}
    out.range={kind,start,...(kind==='count'?{count:r.count}:kind==='date'?{end:r.end}:{})};
    try{
      Recurrence.check(out);
      if((type==='RelativeMonthly'||type.endsWith('Yearly'))&&Recurrence.expand(out,start,start)[0]?.date!==start)bad('InvalidRecurrence');
    }catch(e){if(e.code==='InvalidPattern'||e.code==='InvalidRange')bad('InvalidRecurrence');throw e;}
    return out;
  }
  function invitationTimeZone(v){
    if(typeof v!=='string'||!v.trim()||/[\x00-\x1f\ufffe\uffff]/.test(v)||lone(v))bad('InvalidTimeZone');
    return v;
  }
  function draft(v,owner){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['subject','body','location','start','end','required','optional','resources','allDay','reminder','busy','sensitivity','categories','recurrence','attachments','timeZone'].includes(k)))bad('InvalidDraft');const {start,end}=invitationDates(v),seats=new Set([address(owner)]);
    function recipients(list){if(!Array.isArray(list)||list.length>100)bad('InvalidAddress');return list.map(x=>{const s=address(x);if(seats.has(s))bad('DuplicateAddress');seats.add(s);return s;}).sort();}
    // В черновике сохраняем даты без времени для предпросмотра и прежних маркеров журнала.
    const required=recipients(v.required),optional=recipients(v.optional),resources=recipients(v.resources===undefined?[]:v.resources);if(seats.size<2||seats.size>101)bad('InvalidAddress');const r={subject:text(v.subject,255,true),start:v.allDay?start.slice(0,10):start,end:v.allDay?end.slice(0,10):end,location:text(v.location,255),body:text(v.body,16000),required,optional,...(resources.length?{resources}:{})};
    /* Необязательные поля встречи (P2, строка 08): напоминание, занятость, приватность, категории.
       Отсутствующий ключ НЕ добавляет свойство — XML и отпечатки прежних черновиков не меняются. */
    if(v.allDay===true)r.allDay=true; // Явное false и отсутствие флага имеют один и тот же отпечаток.
    if(Object.hasOwn(v,'timeZone'))r.timeZone=invitationTimeZone(v.timeZone);
    if(v.reminder!==undefined){if(!Number.isInteger(v.reminder)||v.reminder<0||v.reminder>20160)bad('InvalidReminder');r.reminder=v.reminder;}
    if(v.busy!==undefined){if(!['Free','Tentative','Busy','OOF'].includes(v.busy))bad('InvalidBusy');r.busy=v.busy;}
    if(v.sensitivity!==undefined){if(!['Normal','Personal','Private','Confidential'].includes(v.sensitivity))bad('InvalidSensitivity');r.sensitivity=v.sensitivity;}
    if(v.categories!==undefined){const cats=categoryList(v.categories);if(cats.length)r.categories=cats;}
    if(Object.hasOwn(v,'recurrence'))r.recurrence=draftRecurrence(v.recurrence,start.slice(0,10));
    const files=outgoingAttachments(v);if(files.length)r.attachments=files;
    return r;}
  // Personal appointment: no attendees at all, therefore no invitations may ever leave the mailbox.
  function personalDraft(v){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['subject','body','location','start','end','allDay','reminder','busy','sensitivity','categories','recurrence','attachments','timeZone'].includes(k)))bad('InvalidDraft');
    const start=date(v.start),end=date(v.end);if(end<=start)bad('InvalidDate');
    const allDay=v.allDay===undefined?false:v.allDay;if(typeof allDay!=='boolean')bad('InvalidAllDay');
    const hasRepeat=Object.hasOwn(v,'recurrence');
    if(allDay&&hasRepeat)bad('InvalidRecurrence');
    if(allDay&&(!/T00:00:00\.000Z$/.test(start)||!/T00:00:00\.000Z$/.test(end)||(Date.parse(end)-Date.parse(start))%86400000!==0||Date.parse(end)-Date.parse(start)<86400000))bad('InvalidAllDay');
    let reminder={set:false,minutes:0};if(v.reminder!==undefined){const r=v.reminder;if(!Number.isInteger(r)||r<0||r>20160)bad('InvalidReminder');reminder={set:true,minutes:r};}
    const busy=v.busy===undefined?'Busy':v.busy;if(!['Free','Tentative','Busy','OOF'].includes(busy))bad('InvalidBusy');
    const sensitivity=v.sensitivity===undefined?'Normal':v.sensitivity;if(!['Normal','Personal','Private','Confidential'].includes(sensitivity))bad('InvalidSensitivity');
    const categories=v.categories===undefined?[]:categoryList(v.categories);
    const r={subject:text(v.subject,255,true),body:text(v.body===undefined?'':v.body,16000),location:text(v.location===undefined?'':v.location,255),start,end,allDay,reminder,busy,sensitivity,categories};
    if(Object.hasOwn(v,'timeZone'))r.timeZone=invitationTimeZone(v.timeZone);
    if(hasRepeat)r.recurrence=draftRecurrence(v.recurrence,start.slice(0,10));
    const files=outgoingAttachments(v);if(files.length)r.attachments=files;
    return r;}
  function messageId(v){if(typeof v!=='string'||v.length>998||/[\s\x00-\x1f]/.test(v))bad('InvalidMessageId');const s=v.startsWith('<')&&v.endsWith('>')?v.slice(1,-1):v;if(!/^[^<>@]+@[^<>@]+$/.test(s))bad('InvalidMessageId');return '<'+s+'>';}
  function ref(v){if(typeof v!=='string'||!v||v.length>4096||/[\x00-\x1f]/.test(v))bad('InvalidId');return esc(v);}
  function named(id,email=''){if(!['calendar','inbox','sentitems'].includes(id))bad('InvalidId');return `<t:DistinguishedFolderId Id="${id}">${email?'<t:Mailbox><t:EmailAddress>'+esc(address(email))+'</t:EmailAddress></t:Mailbox>':''}</t:DistinguishedFolderId>`;}
  function folderRequest(id,owner){return wrap(`<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape><m:FolderIds>${named(id,owner)}</m:FolderIds></m:GetFolder>`);}
  function parseFolder(parser,xml,id){const [msg,...rest]=messages(parser,'GetFolder',xml);if(rest.length)bad('InvalidResponse');const folders=one(msg,m,'Folders'),els=[...folders.children];if(els.length!==1||els[0].namespaceURI!==t||(id==='calendar'&&els[0].localName!=='CalendarFolder'))bad('InvalidResponse');const f=one(els[0],t,'FolderId').getAttribute('Id');ref(f);return f;}
  // Сохраняем Fault InvalidDraft для прямых вызовов, но передаём API точную причину отказа.
  function badOutgoingAttachment(attachmentCode) {
    const error = new Fault('InvalidDraft');
    error.attachmentCode = attachmentCode;
    throw error;
  }
  function outgoingAttachments(v) {
    if (!Object.hasOwn(v, 'attachments')) return [];
    const raw = v.attachments;
    if (!Array.isArray(raw)) bad('InvalidDraft');
    if (raw.length > ATT_MAX) badOutgoingAttachment('AttachmentCountLimit');
    const files = [], names = new Set();
    let total = 0;
    for (let i = 0; i < raw.length; i++) {
      const file = raw[i];
      if (!file || typeof file !== 'object' || Array.isArray(file) ||
          !Object.hasOwn(file, 'name') || !Object.hasOwn(file, 'base64') ||
          Reflect.ownKeys(file).some(k => k !== 'name' && k !== 'contentType' && k !== 'base64')) bad('InvalidDraft');
      const {name: original, base64} = file;
      const contentType = Object.hasOwn(file, 'contentType') ? file.contentType : 'application/octet-stream';
      if (typeof original !== 'string' || /[\x00-\x1f\x7f-\x9f\ufffe\uffff]/.test(original)) bad('InvalidDraft');
      const name = original.trim();
      if (!name) badOutgoingAttachment('AttachmentNameRequired');
      if (name.length > ATT_NAME || lone(name) || names.has(name)) bad('InvalidDraft');
      if (typeof contentType !== 'string' || !/^[\w.+-]+\/[\w.+-]+(?![\s\S])/.test(contentType)) bad('InvalidDraft');
      if (typeof base64 !== 'string') bad('InvalidDraft');
      if (base64.length > ATT_BASE64_MAX) badOutgoingAttachment('AttachmentFileSizeLimit');
      if (base64.length % 4) bad('InvalidDraft');
      const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
      const end = base64.length - padding, size = base64.length / 4 * 3 - padding;
      if (size > ATT_SIZE) badOutgoingAttachment('AttachmentFileSizeLimit');
      total += size;
      if (total > 2 * ATT_SIZE) badOutgoingAttachment('AttachmentTotalSizeLimit');
      if (/[^A-Za-z0-9+/]/.test(base64.slice(0, end)) ||
          (padding && (b64Alphabet.indexOf(base64[end - 1]) & (padding === 2 ? 15 : 3)))) bad('InvalidDraft');
      names.add(name);
      files.push({name, contentType, base64});
    }
    return files;
  }
  function outgoingAttachmentsXml(files) {
    // Собираем XML только после проверки всего списка.
    if (!files.length) return '';
    return `<t:Attachments>${files.map(({name, contentType, base64}) =>
      `<t:FileAttachment><t:Name>${esc(name)}</t:Name><t:ContentType>${contentType}</t:ContentType><t:Content>${base64}</t:Content></t:FileAttachment>`).join('')}</t:Attachments>`;
  }
  function create(folder,v,signature){if(!/^[a-f0-9]{64}$/.test(signature))bad('InvalidId');
    const {start,end}=invitationDates(v);
    const zone=Object.hasOwn(v,'timeZone')?esc(invitationTimeZone(v.timeZone)):'UTC';
    const files=outgoingAttachmentsXml(outgoingAttachments(v));
    const group=(tag,list)=>list.length?`<t:${tag}>${list.map(email=>`<t:Attendee><t:Mailbox><t:EmailAddress>${esc(email)}</t:EmailAddress></t:Mailbox></t:Attendee>`).join('')}</t:${tag}>`:'';
    const cats=v.categories&&v.categories.length?`<t:Categories>${v.categories.map(c=>`<t:String>${esc(c)}</t:String>`).join('')}</t:Categories>`:'';
    const rem=v.reminder!==undefined?`<t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>${v.reminder}</t:ReminderMinutesBeforeStart>`:'';
    const sens=v.sensitivity!==undefined?`<t:Sensitivity>${esc(v.sensitivity)}</t:Sensitivity>`:'';
    const repeat=v.recurrence===undefined?'':Recurrence.build(v.recurrence);
    return wrap(`<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="${ref(folder)}"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>${esc(v.subject)}</t:Subject><t:Body BodyType="Text">${esc(v.body)}</t:Body>${files}<t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty><t:Start>${start}</t:Start><t:End>${end}</t:End><t:IsAllDayEvent>${v.allDay===true?'true':'false'}</t:IsAllDayEvent><t:LegacyFreeBusyStatus>${esc(v.busy||'Busy')}</t:LegacyFreeBusyStatus><t:Location>${esc(v.location)}</t:Location>${group('RequiredAttendees',v.required)}${group('OptionalAttendees',v.optional)}${group('Resources',v.resources||[])}${cats}${rem}${sens}${repeat}<t:StartTimeZone Id="${zone}"/><t:EndTimeZone Id="${zone}"/></t:CalendarItem></m:Items></m:CreateItem>`);}
  function personal(folder,v,signature){if(!/^[a-f0-9]{64}$/.test(signature))bad('InvalidId');
    const zone=Object.hasOwn(v,'timeZone')?esc(invitationTimeZone(v.timeZone)):'UTC';
    const files=outgoingAttachmentsXml(outgoingAttachments(v));
    const cats=v.categories.length?`<t:Categories>${v.categories.map(c=>`<t:String>${esc(c)}</t:String>`).join('')}</t:Categories>`:'';
    const rem=v.reminder.set?`<t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>${v.reminder.minutes}</t:ReminderMinutesBeforeStart>`:'<t:ReminderIsSet>false</t:ReminderIsSet>';
    if(v.allDay&&v.recurrence!==undefined)bad('InvalidRecurrence');
    const repeat=v.recurrence===undefined?'':Recurrence.build(v.recurrence);
    return wrap(`<m:CreateItem SendMeetingInvitations="SendToNone"><m:SavedItemFolderId><t:FolderId Id="${ref(folder)}"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>${esc(v.subject)}</t:Subject><t:Body BodyType="Text">${esc(v.body)}</t:Body>${files}<t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty><t:Start>${v.start}</t:Start><t:End>${v.end}</t:End><t:IsAllDayEvent>${v.allDay?'true':'false'}</t:IsAllDayEvent><t:LegacyFreeBusyStatus>${v.busy}</t:LegacyFreeBusyStatus><t:Location>${esc(v.location)}</t:Location>${cats}${rem}<t:Sensitivity>${v.sensitivity}</t:Sensitivity>${repeat}<t:StartTimeZone Id="${zone}"/><t:EndTimeZone Id="${zone}"/></t:CalendarItem></m:Items></m:CreateItem>`);}
  /* «Предложить другое время» (P2, строка 08). Exchange объявляет эту возможность сам — элементом
     ProposeNewTime в ResponseObjects; без него предложение запрещено. Отдельного типа ответа нет:
     ProposedStart/ProposedEnd добавляются к AcceptItem/TentativelyAcceptItem/DeclineItem. */
  const PROPOSE_MAX = 30 * 86400000;
  function proposal(v){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['start','end','comment'].includes(k)))bad('InvalidProposal');
    try{const start=date(v.start),end=date(v.end);
      if(Date.parse(end)<=Date.parse(start)||Date.parse(end)-Date.parse(start)>PROPOSE_MAX)bad('InvalidProposal');
      const comment=v.comment===undefined?'':text(v.comment,1024);return {start,end,comment};}
    catch(e){if(e&&e.code==='InvalidProposal')throw e;bad('InvalidProposal');}}
  /* Комментарий к ответу (P2, строка 08): тот же t:Body, что у предложения времени, но без Proposed*.
     Пустой комментарий не создаёт Body — ответ уходит прежней строкой байт-в-байт. */
  function comment(v){if(v===undefined||v===null)return '';if(typeof v!=='string'||v.length>1024)bad('InvalidComment');
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(v)||/[\uD800-\uDFFF]/u.test(v))bad('InvalidComment');return v.trim();}
  function reply(action,id,ck,p,c){if(!Object.hasOwn(type,action))bad('InvalidAction');
    if(p===undefined){const note=comment(c);
      if(!note)return wrap(`<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:${type[action]}><t:ReferenceItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/></t:${type[action]}></m:Items></m:CreateItem>`);
      return wrap(`<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:${type[action]}><t:Body BodyType="Text">${esc(note)}</t:Body><t:ReferenceItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/></t:${type[action]}></m:Items></m:CreateItem>`);}
    const q=proposal(p);if(comment(c))bad('CommentConflict');const body=q.comment?`<t:Body BodyType="Text">${esc(q.comment)}</t:Body>`:'';
    return wrap(`<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:${type[action]}>${body}<t:ReferenceItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/><t:ProposedStart>${q.start}</t:ProposedStart><t:ProposedEnd>${q.end}</t:ProposedEnd></t:${type[action]}></m:Items></m:CreateItem>`);}
  function parseWrite(parser,xml,isNew){const [msg,...rest]=messages(parser,'CreateItem',xml);if(rest.length)bad('InvalidResponse');if(!isNew)return null;return key(one(one(msg,m,'Items'),t,'CalendarItem'));}
  // Проверка существующей записи независима от сверки после CreateItem.
  const personalFields=['item:ParentFolderId','item:Subject','item:Sensitivity','calendar:Start','calendar:End',
    'calendar:Location','calendar:LegacyFreeBusyStatus','calendar:CalendarItemType','calendar:IsMeeting',
    'calendar:IsCancelled','calendar:IsAllDayEvent','calendar:IsRecurring','calendar:Recurrence',
    'calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources',
    'calendar:StartTimeZone','calendar:EndTimeZone','item:Categories','item:ReminderIsSet','item:ReminderMinutesBeforeStart'];
  const readFields=(includeDescription,includeAttachments)=>[...personalFields,
    ...(includeDescription===true?['item:Body']:[]),...(includeAttachments===true?['item:HasAttachments','item:Attachments']:[])];
  function personalDeleteRequest(id,ck){
    if(arguments.length!==2)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    return `<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone"><m:ItemIds><t:ItemId Id="${esc(id)}" ChangeKey="${esc(ck)}"/></m:ItemIds></m:DeleteItem>`;
  }
  function personalSubjectUpdate(id,ck,newSubject){
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    const subject=text(newSubject,255,true);
    if(/[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff]/u.test(newSubject))bad('InvalidDraft');
    return masterUpdate(esc(id),esc(ck),'SendToNone',masterFieldUpdates({subject}));
  }
  function personalLocationUpdate(id,ck,newLocation){
    if(arguments.length!==3)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    if(typeof newLocation!=='string'||/[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff\p{Bidi_Control}]/u.test(newLocation))bad('InvalidDraft');
    const location=newLocation.trim();
    if((newLocation!==''&&!location)||location.length>255)bad('InvalidDraft');
    return masterUpdate(esc(id),esc(ck),'SendToNone',masterFieldUpdates({location}));
  }
  function personalDetailsUpdate(id,ck,newSubject,newLocation){
    if(arguments.length!==4)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    return masterUpdate(esc(id),esc(ck),'SendToNone',personalDetailFields(newSubject,newLocation));
  }
  function personalDetailFields(newSubject,newLocation){
    checkPersonalDetails(newSubject,newLocation);
    return masterFieldUpdates({subject:newSubject,location:newLocation});
  }
  function checkPersonalDetails(newSubject,newLocation){
    if(!newSubject||[newSubject,newLocation].some(v=>typeof v!=='string'||v.length>255||v!==v.trim()||
      /[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(v)))bad('InvalidDraft');
  }
  function personalBusyUpdate(id,ck,newBusy){
    if(arguments.length!==3)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    if(!['Free','Tentative','Busy','OOF'].includes(newBusy))bad('InvalidBusy');
    return masterUpdate(esc(id),esc(ck),'SendToNone',
      `<t:SetItemField><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/><t:CalendarItem><t:LegacyFreeBusyStatus>${newBusy}</t:LegacyFreeBusyStatus></t:CalendarItem></t:SetItemField>`);
  }
  function personalSensitivityUpdate(id,ck,newSensitivity){
    if(arguments.length!==3)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    if(!['Normal','Personal','Private','Confidential'].includes(newSensitivity))bad('InvalidSensitivity');
    return masterUpdate(esc(id),esc(ck),'SendToNone',
      `<t:SetItemField><t:FieldURI FieldURI="item:Sensitivity"/><t:CalendarItem><t:Sensitivity>${newSensitivity}</t:Sensitivity></t:CalendarItem></t:SetItemField>`);
  }
  function personalCategoriesUpdate(id,ck,newCategories){
    if(arguments.length!==3)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    if(typeof newCategories!=='string'||newCategories.length>20*(255*2+3)+1)bad('InvalidCategories');
    let items;
    try{items=JSON.parse(newCategories);}catch{bad('InvalidCategories');}
    if(!Array.isArray(items)||items.length>20||new Set(items).size!==items.length||
       !items.every(v=>typeof v==='string'&&v.length>0&&v.length<=255&&v===v.trim()&&
         !/[\p{Cc}\p{Bidi_Control}\p{Surrogate}\u2028\u2029\ufffe\uffff]/u.test(v))||
       JSON.stringify(items)!==newCategories)bad('InvalidCategories');
    const field='<t:FieldURI FieldURI="item:Categories"/>';
    const values=items.map(v=>`<t:String>${esc(v)}</t:String>`).join('');
    return masterUpdate(esc(id),esc(ck),'SendToNone',items.length?
      `<t:SetItemField>${field}<t:CalendarItem><t:Categories>${values}</t:Categories></t:CalendarItem></t:SetItemField>`:
      `<t:DeleteItemField>${field}</t:DeleteItemField>`);
  }
  function personalReminderUpdate(id,ck,newReminder){
    if(arguments.length!==3)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    const enabled=newReminder!=='off';
    if(enabled&&(typeof newReminder!=='string'||!/^(?:0|[1-9]\d{0,4})$/.test(newReminder)||Number(newReminder)>20100))bad('InvalidReminder');
    const set=(tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="item:${tag}"/><t:CalendarItem><t:${tag}>${value}</t:${tag}></t:CalendarItem></t:SetItemField>`;
    return masterUpdate(esc(id),esc(ck),'SendToNone',
      set('ReminderIsSet',enabled)+(enabled?set('ReminderMinutesBeforeStart',newReminder):''));
  }
  function personalTimeUpdate(id,ck,oldStart,oldEnd,newStart,newEnd){
    if(arguments.length!==6)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    return masterUpdate(esc(id),esc(ck),'SendToNone',personalTimeFields(oldStart,oldEnd,newStart,newEnd));
  }
  function personalTimeFields(oldStart,oldEnd,newStart,newEnd){
    for(const v of [oldStart,oldEnd,newStart,newEnd]){
      if(date(v).startsWith('0')||!v.endsWith(':00.000Z'))bad('InvalidDate');
    }
    if(oldStart>=oldEnd||newStart>=newEnd)bad('InvalidDate');
    if(oldStart===newStart&&oldEnd===newEnd)bad('InvalidDraft');
    const set=(tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="calendar:${tag}"/><t:CalendarItem><t:${tag}>${value}</t:${tag}></t:CalendarItem></t:SetItemField>`;
    const start=oldStart===newStart?'':set('Start',newStart);
    const end=oldEnd===newEnd?'':set('End',newEnd);
    // После каждого SetItemField начало должно оставаться строго раньше конца.
    return newStart>=oldEnd?end+start:start+end;
  }
  function personalScheduleUpdate(id,ck,newSubject,newLocation,oldStart,oldEnd,newStart,newEnd){
    if(arguments.length!==8)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    return masterUpdate(esc(id),esc(ck),'SendToNone',personalDetailFields(newSubject,newLocation)+
      personalTimeFields(oldStart,oldEnd,newStart,newEnd));
  }
  function personalSchedulePairUpdate(id,ck,oldSubject,oldLocation,newSubject,newLocation,oldStart,oldEnd,newStart,newEnd){
    if(arguments.length!==10)bad('InvalidDraft');
    if(!syncToken(id,4096)||!syncToken(ck,4096))bad('InvalidId');
    checkPersonalDetails(oldSubject,oldLocation);
    checkPersonalDetails(newSubject,newLocation);
    const subjectChanged=oldSubject!==newSubject,locationChanged=oldLocation!==newLocation;
    if(subjectChanged===locationChanged)bad('InvalidDraft');
    const change=subjectChanged?{subject:newSubject}:{location:newLocation};
    return masterUpdate(esc(id),esc(ck),'SendToNone',masterFieldUpdates(change)+
      personalTimeFields(oldStart,oldEnd,newStart,newEnd));
  }
  function personalDaysUpdate(id,ck,zoneId,oldFirst,oldEnd,newFirst,newEnd){
    if(arguments.length!==7)bad('InvalidDraft');
    if(typeof zoneId!=='string'||zoneId.length>128||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zoneId))bad('InvalidTimeZone');
    const zone=typeof EwsZones!=='undefined'&&Object.hasOwn(EwsZones,zoneId)?EwsZones[zoneId]:zoneId;
    const zones={[zoneId]:zone};
    // Оба конца исключающие: каждую полночь переводим отдельно, без прибавления суток.
    const midnight=day=>{
      if(typeof day!=='string'||!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day))bad('InvalidDate');
      try{
        const {iso,ambiguous}=Recurrence.localToUtc(day,'00:00:00',zoneId,zones);
        const wall=Recurrence.utcToWall(iso,zoneId,zones);
        if(ambiguous!==false||wall.date!==day||wall.time!=='00:00:00')bad('InvalidDate');
        return iso;
      }catch(e){
        if(e.code==='UnsupportedZone')bad('InvalidTimeZone');
        if(e.code==='InvalidLocalTime'||e.code==='InvalidInstant')bad('InvalidDate');
        throw e;
      }
    };
    return personalTimeUpdate(id,ck,midnight(oldFirst),midnight(oldEnd),midnight(newFirst),midnight(newEnd));
  }
  function personalSubjectAck(parser,xml,id,oldCk){
    if(!syncToken(id,4096)||!syncToken(oldCk,4096))bad('InvalidId');
    return personalWriteAck(parser,xml,'UpdateItem',id,oldCk);
  }
  function personalDeleteAck(parser,xml){
    if(arguments.length!==2)bad('InvalidResponse');
    return personalWriteAck(parser,xml,'DeleteItem');
  }
  function personalDeleteMissing(parser,xml){
    if(arguments.length!==2)bad('InvalidResponse');
    const {msg,check}=personalSingleMessage(parser,xml,'GetItem');
    const text=kids(msg,m,'MessageText')[0];
    check(msg,m,text?2:1);
    if(msg.getAttribute('ResponseClass')!=='Error')bad('InvalidResponse');
    if(text){
      if(msg.children[0]!==text||typeof text.textContent!=='string')bad('InvalidResponse');
      check(text,m,0,text.textContent);
    }
    check(one(msg,m,'ResponseCode'),m,0,'ErrorItemNotFound');
    // Исходный ID не найден по этому запросу; перемещение не доказано.
    return true;
  }
  function personalSingleMessage(parser,xml,op){
    const invalid=()=>bad('InvalidResponse');
    if(typeof xml!=='string'||/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))invalid();
    // Проверяем весь путь, а не только подходящие по имени ответы.
    function check(el,ns,size,value){
      if(!el||el.children.length!==size)invalid();
      checkPersonalElement(el,ns);
      const nil=el.getAttribute('xsi:nil');
      if(nil!=null&&!['false','0'].includes(nil.trim()))invalid();
      if(value!==undefined){
        if(el.textContent!==value)invalid();
      }else{
        checkContainer(el);
        if((!el.childNodes||!size)&&el.textContent?.trim())invalid();
      }
    }
    function single(parent,ns,childNs,childTag){
      check(parent,ns,1);
      return one(parent,childNs,childTag);
    }
    const root=parser.parseFromString(xml,'application/xml').documentElement;
    if(root?.localName!=='Envelope')invalid();
    const header=kids(root,Ews.soap,'Header')[0];
    check(root,Ews.soap,header?2:1);
    if(header){
      if(root.children[0]!==header)invalid();
      check(header,Ews.soap,header.children.length?1:0);
      if(header.children.length)check(one(header,t,'ServerVersionInfo'),t,0);
    }
    const body=one(root,Ews.soap,'Body');
    const response=single(body,Ews.soap,m,op+'Response');
    const list=single(response,m,m,'ResponseMessages');
    const msg=single(list,m,m,op+'ResponseMessage');
    return {msg,check,single};
  }
  function personalWriteAck(parser,xml,op,id,oldCk){
    const invalid=()=>bad('InvalidResponse');
    const {msg,check,single}=personalSingleMessage(parser,xml,op);
    const deleting=op==='DeleteItem',conflicts=kids(msg,m,'ConflictResults')[0];
    check(msg,m,deleting?1:conflicts?3:2);
    if(msg.getAttribute('ResponseClass')!=='Success')invalid();
    check(one(msg,m,'ResponseCode'),m,0,'NoError');
    // ACK DeleteItem не доказывает перемещение записи в другую папку.
    if(deleting)return true;
    if(conflicts)check(single(conflicts,m,t,'Count'),t,0,'0');
    const item=single(one(msg,m,'Items'),m,t,'CalendarItem');
    const key=single(item,t,t,'ItemId');
    check(key,t,0);
    const ck=key.getAttribute('ChangeKey');
    if(key.getAttribute('Id')!==id||!syncToken(ck,4096)||ck===oldCk)invalid();
    return ck;
  }
  function personalReadRequest(id,includeDescription=false,includeAttachments=false){
    return personalItemRequest(id,includeDescription===true?'Text':null,readFields(includeDescription,includeAttachments));
  }
  function personalModifyRequest(id){
    return personalItemRequest(id,null,[...personalFields,'item:EffectiveRights']);
  }
  // Only for the read-only content view. Text is a projection, never proof
  // of native format. Writes still require Best + explicit Modify + NativeBody.
  function personalContentRequest(id){
    return personalItemRequest(id,'Text',[...personalFields,'item:EffectiveRights','item:Body']);
  }
  function personalContentRead(parser,xml){return readPersonalItem(parser,xml,true,false,false,'Read');}
  function personalContentFolder(parser,xml){return readPersonalFolder(parser,xml,'Read');}
  function personalDescriptionRequest(id){
    // Best не доказывает исходный формат хранения на сервере.
    return personalItemRequest(id,'Best',[...personalFields,'item:EffectiveRights','item:Body']);
  }
  function personalModifyFolderRequest(owner){
    if(typeof owner!=='string')bad('InvalidAddress');
    const props=shape(['folder:EffectiveRights','folder:FolderClass']);
    return wrap(`<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${props}</t:AdditionalProperties></m:FolderShape><m:FolderIds>${named('calendar',owner)}</m:FolderIds></m:GetFolder>`);
  }
  function personalItemRequest(id,format,properties){
    if(!syncToken(id,4096))bad('InvalidId');
    const bodyType=format?`<t:BodyType>${format}</t:BodyType>`:'';
    return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>${bodyType}<t:AdditionalProperties>${shape(properties)}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);
  }
  function checkPersonalElement(el,ns=t){
    const nil=el.getAttributeNS?.(xsi,'nil');
    if(el.namespaceURI!==ns||(nil!=null&&!['false','0'].includes(nil.trim())))bad('InvalidResponse');
  }
  function personalDays(f,from,to){
    const id=f.StartTimeZone?.getAttribute('Id');
    if(!id||f.StartTimeZone.textContent.trim()||
      (f.EndTimeZone&&(f.EndTimeZone.getAttribute('Id')!==id||f.EndTimeZone.textContent.trim())))bad('InvalidResponse');
    const timeZone=typeof EwsZones!=='undefined'&&Object.hasOwn(EwsZones,id)?EwsZones[id]:id;
    if(!timeZone||!/^[A-Za-z]/.test(timeZone))bad('InvalidResponse');
    let fmt;
    try{
      fmt=new Intl.DateTimeFormat('en-US',{timeZone,era:'short',year:'numeric',month:'2-digit',day:'2-digit',
        hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
    }catch{bad('InvalidResponse');}
    // Проверяем обе полуночи отдельно: при переводе часов сутки не всегда равны 24 часам.
    const midnight=v=>{
      if(!v.endsWith('.0000000'))bad('InvalidResponse');
      const p=Object.fromEntries(fmt.formatToParts(new Date(v.slice(0,19)+'Z')).map(x=>[x.type,x.value]));
      if(p.era!=='AD'||p.year.length>4||p.hour!=='00'||p.minute!=='00'||p.second!=='00')bad('InvalidResponse');
      return `${p.year.padStart(4,'0')}-${p.month}-${p.day}`;
    };
    const start=midnight(from),end=midnight(to);
    if(start>=end)bad('InvalidResponse');
    return {start,end,allDay:true};
  }
  function personalText(el,max=255){
    const value=el?.textContent??'';
    if(value.length>max||lone(value)||/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(value))bad('InvalidResponse');
    return value;
  }
  function checkContainer(el){
    for(const n of el.childNodes??[]){
      if((n.nodeType===3||n.nodeType===4)&&n.textContent.trim())bad('InvalidResponse');
    }
  }
  function personalResponse(parser,xml,kind,strict){
    const invalid=()=>bad('InvalidResponse');
    if(typeof xml!=='string')invalid();
    // messages отбирает ответы по имени; соседний ответ другой операции тоже недопустим.
    let doc;
    const parsed={parseFromString:(source,type)=>(doc=parser.parseFromString(source,type))};
    const op='Get'+kind,[msg]=messages(parsed,op,xml);
    const root=doc.documentElement,body=one(root,Ews.soap,'Body');
    const response=one(body,m,op+'Response'),list=one(response,m,'ResponseMessages'),box=one(msg,m,kind+'s');
    if(body.children.length!==1||list.children.length!==1||box.children.length!==1)invalid();
    const row=one(box,t,'Calendar'+kind);
    if(strict){
      const code=one(msg,m,'ResponseCode');
      if([...root.children].filter(el=>el.localName==='Body').length!==1||response.children.length!==1||
        msg.children.length!==2||code.children.length)invalid();
      for(const el of [root,body])checkPersonalElement(el,Ews.soap);
      for(const el of [response,list,msg,code,box])checkPersonalElement(el,m);
      for(const el of [root,body,response,list,msg,box,row])checkContainer(el);
    }
    return row;
  }
  function fields(parent,allowed,containers=[],ignoreOthers=false){
    checkPersonalElement(parent);
    const result=Object.create(null);
    for(const el of parent.children){
      if(ignoreOthers&&!allowed.includes(el.localName))continue;
      checkPersonalElement(el);
      const tag=el.localName;
      if(!allowed.includes(tag)||result[tag]||(el.children.length&&!containers.includes(tag)))bad('InvalidResponse');
      result[tag]=el;
    }
    return result;
  }
  function requirePersonalRights(box,right){
    if(!box)bad('InvalidResponse');
    checkContainer(box);
    const rights=fields(box,['CreateAssociated','CreateContents','CreateHierarchy','Delete','Modify','Read','ViewPrivateItems']);
    for(const flag of Object.values(rights))if(!['true','1','false','0'].includes(flag.textContent.trim()))bad('InvalidResponse');
    for(const tag of ['Read',right])if(!['true','1'].includes(rights[tag]?.textContent.trim()))bad('InvalidResponse');
  }
  function personalModifyFolder(parser,xml){
    return readPersonalFolder(parser,xml,'Modify');
  }
  function personalDeleteFolder(parser,xml){
    return readPersonalFolder(parser,xml,'Delete');
  }
  function readPersonalFolder(parser,xml,right){
    const row=personalResponse(parser,xml,'Folder',true);
    const f=fields(row,['FolderId','FolderClass','EffectiveRights'],['EffectiveRights']);
    const id=f.FolderId?.getAttribute('Id');
    if(!syncToken(id,4096)||f.FolderId.textContent.trim()||f.FolderClass?.textContent!=='IPF.Appointment')bad('InvalidResponse');
    requirePersonalRights(f.EffectiveRights,right);
    return id;
  }
  function personalModifyRead(parser,xml,includeZones=false,checkReminder=false){
    return readPersonalItem(parser,xml,false,false,includeZones,'Modify',checkReminder);
  }
  function personalDescriptionRead(parser,xml){
    return readPersonalItem(parser,xml,true,false,false,'Modify');
  }
  function personalDeleteRead(parser,xml){
    return readPersonalItem(parser,xml,false,false,false,'Delete');
  }
  function personalRead(parser,xml,includeDescription=false,includeAttachments=false,includeZones=false){
    return readPersonalItem(parser,xml,includeDescription,includeAttachments,includeZones,null);
  }
  function readPersonalItem(parser,xml,includeDescription,includeAttachments,includeZones,right,checkReminder=false){
    const invalid=()=>bad('InvalidResponse');
    const it=personalResponse(parser,xml,'Item',right!==null);
    const allowed=readFields(includeDescription,includeAttachments).map(uri=>uri.split(':')[1]);
    if(right)allowed.push('EffectiveRights');
    const f=fields(it,['ItemId',...allowed],['Organizer','Categories','Attachments','EffectiveRights']);
    if(right){
      requirePersonalRights(f.EffectiveRights,right);
      if(!f.IsRecurring||!f.Organizer)invalid();
    }
    const id=f.ItemId?.getAttribute('Id'),ck=f.ItemId?.getAttribute('ChangeKey'),folder=f.ParentFolderId?.getAttribute('Id');
    if(![id,ck,folder].every(v=>syncToken(v,4096))||f.ItemId.textContent.trim()||f.ParentFolderId.textContent.trim())invalid();
    if(f.CalendarItemType?.textContent!=='Single'||f.Recurrence)invalid();
    const day=f.IsAllDayEvent?.textContent.trim();
    if(!['true','1','false','0'].includes(day))invalid();
    for(const tag of ['IsMeeting','IsCancelled','IsRecurring']){
      if(tag==='IsRecurring'&&!f[tag])continue;
      if(!['false','0'].includes(f[tag]?.textContent.trim()))invalid();
    }
    // Даже неизвестный тип участника не должен исчезнуть при фильтрации адресов.
    for(const tag of ['RequiredAttendees','OptionalAttendees','Resources'])if(f[tag]?.textContent.trim())invalid();
    const start=f.Start?.textContent,end=f.End?.textContent;
    const utc=v=>v&&v.length<=64&&!v.startsWith('0000-')&&slotInstant(v.replace(/\+00:00$/,'Z'));
    const from=utc(start),to=utc(end);
    if(!from||!to||from>=to)invalid();
    const dates=day==='true'||day==='1'?personalDays(f,from,to):{start,end};
    let organizer='';
    if(f.Organizer){
      const box=one(f.Organizer,t,'Mailbox');
      if(f.Organizer.children.length!==1)invalid();
      if(right){checkContainer(f.Organizer);checkContainer(box);}
      const mail=fields(box,['Name','EmailAddress','RoutingType','MailboxType','ItemId']);
      if((right||mail.RoutingType)&&mail.RoutingType?.textContent.trim().toUpperCase()!=='SMTP')invalid();
      organizer=address(mail.EmailAddress?.textContent);
    }
    const result={id,ck,folder,subject:personalText(f.Subject),...dates,location:personalText(f.Location),
      busy:personalText(f.LegacyFreeBusyStatus,32),sensitivity:personalText(f.Sensitivity,32),organizer};
    if(includeZones===true){
      for(const [key,el] of [['startTz',f.StartTimeZone],['endTz',f.EndTimeZone]]){
        const zone=el?.getAttribute('Id');
        if(typeof zone==='string'&&zone.length<=128&&!zone.endsWith(' ')&&
          /^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zone)&&!el.textContent.trim())result[key]=zone;
      }
    }
    if(right&&includeDescription===true){
      if(!['false','0'].includes(f.Body?.getAttribute('IsTruncated')))invalid();
      const value=personalText(f.Body,16000);
      if(f.Body.getAttribute('BodyType')!=='Text'||/[\r\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/u.test(value))invalid();
      result.description=value;
    }else if(f.Body){
      const truncated=f.Body.getAttribute('IsTruncated');
      if(f.Body.getAttribute('BodyType')!=='Text'||(truncated!=null&&!['false','0'].includes(truncated.trim())))invalid();
      result.description=personalText(f.Body,16000);
    }
    if(f.Categories)result.categories=personalCategories(f.Categories);
    if(f.ReminderIsSet){
      const value=f.ReminderIsSet.textContent.trim();
      if(!['true','1','false','0'].includes(value))invalid();
      result.reminderSet=value==='true'||value==='1';
    }
    const minutes=personalMinutes(f.ReminderMinutesBeforeStart);
    // Проверяем исходное значение до того, как проекция скроет остаточные минуты.
    if(checkReminder&&minutes!==undefined&&
       (minutes>20100||String(minutes)!==f.ReminderMinutesBeforeStart.textContent))invalid();
    if(result.reminderSet&&minutes!==undefined)result.reminderMinutes=minutes;
    if(f.HasAttachments||f.Attachments){
      const flag=f.HasAttachments?.textContent.trim(),entries=f.Attachments?.children??[];
      if(f.HasAttachments&&!['true','1','false','0'].includes(flag))invalid();
      const has=flag==='true'||flag==='1',files=[];
      let partial=!f.HasAttachments||has!==(entries.length>0)||entries.length>ATT_MAX;
      for(let i=0;i<entries.length&&i<ATT_MAX;i++){
        const el=entries[i];
        try{
          if(!['FileAttachment','ItemAttachment'].includes(el.localName))invalid();
          const {Name,Size}=fields(el,['Name','Size'],[],true);
          const raw=Name?.textContent??'',name=raw.trim(),size=Size?.textContent??'';
          if(!fileName(name)||/[\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(raw)||
            !/^\d+$/.test(size)||Number(size)>ATT_SIZE)invalid();
          files.push({name,size:Number(size)});
        }catch(e){
          if(!(e instanceof Fault)||e.code!=='InvalidResponse')throw e;
          partial=true;
        }
      }
      result.attachmentInfo={partial,files};
    }
    return result;
  }
  function personalCategories(box){
    const invalid=()=>bad('InvalidResponse');
    if(box){
      if(box.children.length>20||(!box.children.length&&box.textContent.trim()))invalid();
      for(const n of box.childNodes??[]){
        if((n.nodeType===3||n.nodeType===4)&&n.textContent.trim())invalid();
      }
      const seen=new Set();
      return Array.from(box.children,el=>{
        checkPersonalElement(el);
        if(el.localName!=='String'||el.children.length)invalid();
        const value=personalText(el),key=value.trim();
        if(!key||seen.has(key))invalid();
        seen.add(key);
        return value;
      });
    }
  }
  function personalMinutes(el){
    if(!el)return undefined;
    const value=el.textContent;
    if(el.children.length||!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))bad('InvalidResponse');
    return Number(value);
  }
  // Readback of a personal appointment: the fields Outlook shows must match what was asked, without a second write.
  const pfields=['item:ParentFolderId','item:Subject','item:Sensitivity','item:Categories','calendar:Start','calendar:End','calendar:IsAllDayEvent','calendar:LegacyFreeBusyStatus','calendar:CalendarItemType','calendar:IsCancelled','calendar:IsMeeting','item:ReminderIsSet','item:ReminderMinutesBeforeStart','calendar:Location','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources'];
  function personalCheckRequest(id){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>${shape([...pfields,'calendar:Recurrence','item:HasAttachments','item:Attachments'])}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  function personalAttachments(it){
    const boxes=kids(it,t,'Attachments');
    if(boxes.length>1)bad('InvalidResponse');
    if(!boxes.length)return undefined;
    const files=kids(boxes[0],t,'FileAttachment');
    if(files.length>ATT_MAX||files.length!==boxes[0].children.length)bad('InvalidResponse');
    return files.map(file=>{
      const read=(tag,required=true)=>{
        const fields=kids(file,t,tag);
        if(!required&&!fields.length)return undefined;
        if(fields.length!==1||fields[0].children.length||['true','1'].includes(fields[0].getAttributeNS?.(xsi,'nil')))bad('InvalidResponse');
        return fields[0].textContent;
      };
      const name=read('Name'),contentType=read('ContentType',false),sizeText=read('Size').trim(),size=Number(sizeText);
      if(!fileName(name)||/[\x7f-\x9f]/.test(name)||!/^\d{1,20}$/.test(sizeText)||!Number.isSafeInteger(size))bad('InvalidResponse');
      const ids=Array.from(file.children).filter(el=>el.localName==='AttachmentId'),el=ids[0];
      const id=ids.length===1&&el.namespaceURI===t&&!el.children.length&&!['true','1'].includes(el.getAttributeNS?.(xsi,'nil')?.trim())?el.getAttribute('Id'):null;
      return {name,contentType,size,...(syncToken(id,ATT_ID)?{id}:{})};
    });
  }
  function personalAttachmentContent(parser,xml,itemId,id,encodedLength){
    const field=attachmentFields(parser,xml,itemId,id,encodedLength+(ATT_XML_MAX-ATT_BASE64_MAX));
    // В GetAttachment размер и тип необязательны; источником байтов служит только t:Content.
    const base64=field('Content',true).textContent.replace(/[ \t\r\n]/g,'');
    if(base64.length!==encodedLength||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))invalidAttachment();
    return base64;
  }
  function personalCheck(parser,xml){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');const it=one(one(msg,m,'Items'),t,'CalendarItem');const {id,ck}=key(it);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    /* Отсутствующий элемент — «сервер не сообщил», а не «совпало»: такой признак не подтверждает и не опровергает запись. */
    const val=tag=>kids(it,t,tag).length?txt(it,tag,2048):undefined;
    const itemType=val('CalendarItemType'),master=itemType==='RecurringMaster';
    const unique=tag=>{
      const matches=Array.from(it.children).filter(el=>el.localName===tag);
      if(matches.length>1)bad('InvalidResponse');
      if(matches.length)checkPersonalElement(matches[0]);
      return matches[0];
    };
    const flag=tag=>{
      const el=unique(tag);if(!el)return undefined;
      const value=el.textContent.trim();
      if(el.children.length||!['true','1','false','0'].includes(value))bad('InvalidResponse');
      return value==='true'||value==='1';
    };
    const blocks=kids(it,t,'Recurrence');if(blocks.length>1)bad('InvalidResponse');
    const rule=blocks.length?recurrence(blocks[0]):undefined;
    const guests=[],resources=[];let hasAttendees=false;
    for(const f of ['RequiredAttendees','OptionalAttendees','Resources']){
      const group=unique(f);if(!group)continue;
      if(!group.children.length&&group.textContent.trim())bad('InvalidResponse');
      for(const x of group.children){
        checkPersonalElement(x);
        if(x.localName!=='Attendee')bad('InvalidResponse');
        hasAttendees=true;
        const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);
        const a=!route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';
        if(a){guests.push(a);if(f==='Resources')resources.push(a);}
      }
    }
    let categories,reminderMinutes;
    if(itemType==='Single'||master){
      categories=personalCategories(unique('Categories'));
      reminderMinutes=personalMinutes(unique('ReminderMinutesBeforeStart'));
    }else{
      const box=kids(it,t,'Categories')[0],minutes=val('ReminderMinutesBeforeStart');
      if(box)categories=kids(box,t,'String').map(n=>(n.textContent||'').slice(0,255));
      if(minutes!==undefined)reminderMinutes=Number(minutes);
    }
    const location=unique('Location');
    if(location?.children.length)bad('InvalidResponse');
    return {id,ck,folder,subject:val('Subject'),start:val('Start'),end:val('End'),location:location?.textContent,itemType,isMeeting:flag('IsMeeting'),cancelled:flag('IsCancelled'),allDay:flag('IsAllDayEvent'),busy:val('LegacyFreeBusyStatus'),sensitivity:val('Sensitivity'),reminderSet:flag('ReminderIsSet'),reminderMinutes,categories,guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort(),attachments:personalAttachments(it),...(master||hasAttendees?{hasAttendees}:{}),...(rule?{recurrence:rule}:{})};}
  const common=['item:ParentFolderId','item:Subject','item:ResponseObjects','calendar:Start','calendar:End','calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:MyResponseType','calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources','calendar:Location'];
  function detailsRequest(id,kind,checkAllDay){if(!['calendar','request'].includes(kind))bad('InvalidItem');const extra=kind==='request'?['meeting:AssociatedCalendarItemId','meeting:IsOutOfDate','meeting:HasBeenProcessed','meeting:IsDelegated','meetingRequest:MeetingRequestType','message:InternetMessageId']:[];if(kind==='calendar'&&checkAllDay)extra.push('calendar:IsAllDayEvent','calendar:StartTimeZone','calendar:EndTimeZone');return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape([...common,...extra,'item:HasAttachments','item:Attachments'])}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  function details(parser,xml,kind,checkAllDay){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)bad('InvalidResponse');const it=one(one(msg,m,'Items'),t,kind==='request'?'MeetingRequest':'CalendarItem');const {id,ck}=key(it);ref(ck);const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const a=mail(x);if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    const actions=Object.keys(type).filter(k=>kids(kids(it,t,'ResponseObjects')[0],t,type[k]).length);const proposable=kids(kids(it,t,'ResponseObjects')[0],t,'ProposeNewTime').length>0;const link=kids(it,t,'AssociatedCalendarItemId')[0]?.getAttribute('Id')||'';
    const days=checkAllDay?kids(it,t,'IsAllDayEvent'):[],day=days[0];
    const allDay=days.length===1&&!day.children.length&&!['true','1'].includes(day.getAttributeNS?.(xsi,'nil')?.trim())&&['true','1'].includes(day.textContent.trim());
    return {id,ck,folder,kind,subject:txt(it,'Subject',255),start:txt(it,'Start',64),end:txt(it,'End',64),location:txt(it,'Location',255),org:mail(kids(it,t,'Organizer')[0]),guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort(),uid:txt(it,'UID',2048),cancelled:txt(it,'IsCancelled',8)==='true',isMeeting:txt(it,'IsMeeting',8)==='true',itemType:txt(it,'CalendarItemType',32),mine:txt(it,'MyResponseType',32),actions,proposable,link,attachments:attachments(it),obsolete:txt(it,'IsOutOfDate')==='true'||txt(it,'MeetingRequestType')==='Outdated',processed:txt(it,'HasBeenProcessed')==='true',delegated:txt(it,'IsDelegated')==='true'||txt(it,'MeetingRequestType')==='PrincipalWantsCopy',internetId:kind==='request'?txt(it,'InternetMessageId',998):'',...(days.length?{allDay}:{}),
      ...(kind==='calendar'&&allDay?{allDayDates:invitationDays(it)}:{})};}
  // Смещение задаёт момент, но не заменяет неизвестный пояс календаря.
  function invitationDays(it){
    const field=tag=>{
      const matches=Array.from(it.children).filter(el=>el.localName===tag),el=matches[0];
      if(matches.length!==1||el.namespaceURI!==t)return null;
      const nil=el.getAttributeNS?.(xsi,'nil');
      return nil==null||['false','0'].includes(nil.trim())?el:null;
    };
    const bound=tag=>{
      const el=field(tag),id=field(tag+'TimeZone')?.getAttribute('Id');
      if(!el||el.children.length||!id||id.length>256)return null;
      const timeZone=typeof EwsZones!=='undefined'&&Object.hasOwn(EwsZones,id)?EwsZones[id]:id;
      if(!timeZone||!/^[A-Za-z]/.test(timeZone))return null;
      const value=el.textContent;
      const local=value.replace(/[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/,'Z');
      if(local.startsWith('0000-')||!slotInstant(local))return null;
      const ms=Date.parse(value);
      if(!Number.isFinite(ms))return null;
      let fmt;
      try{fmt=new Intl.DateTimeFormat('en-US',{timeZone,era:'short',year:'numeric',month:'2-digit',day:'2-digit'});}
      catch{return null;}
      const p=Object.fromEntries(fmt.formatToParts(ms).map(x=>[x.type,x.value]));
      if(p.era!=='AD'||p.year.length>4)return null;
      return {ms,date:`${p.year.padStart(4,'0')}-${p.month}-${p.day}`};
    };
    const a=bound('Start'),b=bound('End');
    return a&&b&&a.ms<b.ms&&a.date<b.date?{start:a.date,end:b.date}:null;
  }
  function find(folder,field,value){const f=field==='marker'?marker:field==='internet'?'<t:FieldURI FieldURI="message:InternetMessageId"/>':bad('InvalidField');return wrap(`<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape><m:IndexedPageItemView MaxEntriesReturned="2" Offset="0" BasePoint="Beginning"/><m:Restriction><t:IsEqualTo>${f}<t:FieldURIOrConstant><t:Constant Value="${esc(value)}"/></t:FieldURIOrConstant></t:IsEqualTo></m:Restriction><m:ParentFolderIds><t:FolderId Id="${ref(folder)}"/></m:ParentFolderIds></m:FindItem>`);}
  function found(parser,xml,expected){const [msg,...rest]=messages(parser,'FindItem',xml);if(rest.length)bad('InvalidResponse');const root=one(msg,m,'RootFolder');if(!['1','true'].includes(root.getAttribute('IncludesLastItemInRange')))bad('Ambiguous');const containers=kids(root,t,'Items');if(!containers.length&&root.getAttribute('TotalItemsInView')==='0')return null;if(containers.length!==1)bad('InvalidResponse');const a=[...containers[0].children];if(!a.length)return null;if(a.length!==1)bad('Ambiguous');if(a[0].namespaceURI!==t||a[0].localName!==expected)bad('NotInvitation');return key(a[0]);}
  // SyncState — непрозрачный курсор: не декодируем и не меняем его при продолжении.
  const SYNC_MAX_CHANGES=512,SYNC_MAX_STATE=256*1024,SYNC_MAX_XML=4*1024*1024;
  const syncFields=[...pfields,'item:Body','calendar:UID','calendar:Organizer','calendar:MyResponseType','calendar:StartTimeZone','calendar:EndTimeZone'];
  const syncToken=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\s\x00-\x1f\x7f-\x9f\ufffe\uffff]/.test(v)&&!lone(v);
  function syncRequest(calendarFolderId,syncState,maxChangesReturned=100){
    if(!syncToken(calendarFolderId,4096))bad('InvalidId');
    if(!Number.isInteger(maxChangesReturned)||maxChangesReturned<1||maxChangesReturned>SYNC_MAX_CHANGES)bad('InvalidMaxChangesReturned');
    if(syncState!==undefined&&syncState!==null&&!syncToken(syncState,SYNC_MAX_STATE))bad('InvalidSyncState');
    const state=syncState==null?'':`<m:SyncState>${esc(syncState)}</m:SyncState>`;
    return wrap(`<m:SyncFolderItems><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>${shape(syncFields)}</t:AdditionalProperties></m:ItemShape><m:SyncFolderId><t:FolderId Id="${ref(calendarFolderId)}"/></m:SyncFolderId>${state}<m:MaxChangesReturned>${maxChangesReturned}</m:MaxChangesReturned></m:SyncFolderItems>`);
  }
  function syncItem(it,itemId,changeKey){
    const read=(tag,max)=>txt(it,tag,max), yes=tag=>['true','1'].includes(read(tag,8));
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};
    const guests=new Set(),resources=new Set();
    for(const field of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,field)[0],t,'Attendee')){
      const email=mail(x);if(email){guests.add(email);if(field==='Resources')resources.add(email);}
    }
    const attr=(tag,name)=>kids(it,t,tag)[0]?.getAttribute(name)||'';
    const minutes=read('ReminderMinutesBeforeStart',20);
    return {itemId,changeKey,folder:attr('ParentFolderId','Id'),subject:read('Subject',1024),body:read('Body',16384),
      start:read('Start',64),end:read('End',64),location:read('Location',2048),uid:read('UID',2048),
      itemType:read('CalendarItemType',32),mine:read('MyResponseType',32),allDay:yes('IsAllDayEvent'),cancelled:yes('IsCancelled'),isMeeting:yes('IsMeeting'),
      busy:read('LegacyFreeBusyStatus',32),sensitivity:read('Sensitivity',32),startTz:attr('StartTimeZone','Id'),endTz:attr('EndTimeZone','Id'),
      reminderSet:yes('ReminderIsSet'),reminderMinutes:minutes===''?undefined:Number(minutes),
      categories:kids(kids(it,t,'Categories')[0],t,'String').map(n=>n.textContent.slice(0,255)),
      organizer:mail(kids(it,t,'Organizer')[0]),guests:[...guests].sort(),resources:[...resources].sort()};
  }
  function parseSync(parser,xml){
    if(typeof xml!=='string')bad('InvalidResponse');
    if(xml.length>SYNC_MAX_XML)bad('TooLarge');
    const [msg,...rest]=messages(parser,'SyncFolderItems',xml);
    if(rest.length)bad('InvalidResponse');
    const scalar=tag=>{const el=one(msg,m,tag);if(el.children.length||['true','1'].includes(el.getAttributeNS?.(xsi,'nil')))bad('InvalidResponse');return el.textContent;};
    const syncState=scalar('SyncState'),last=scalar('IncludesLastItemInRange').trim();
    if(!syncToken(syncState,SYNC_MAX_STATE)||!['true','false','1','0'].includes(last))bad('InvalidResponse');
    const boxes=[...msg.children].filter(el=>el.localName==='Changes');
    if(boxes.length>1||(boxes.length&&boxes[0].namespaceURI!==m))bad('InvalidResponse');
    const changes=boxes[0]?.children||[],creates=[],updates=[],deletes=[];
    if(changes.length>SYNC_MAX_CHANGES)bad('TooLarge');
    for(const change of changes){
      const kind=change.localName;
      if(change.namespaceURI!==t||!['Create','Update','Delete'].includes(kind)||change.children.length!==1)bad('InvalidResponse');
      const it=one(change,t,kind==='Delete'?'ItemId':'CalendarItem');
      const id=kind==='Delete'?it:one(it,t,'ItemId'),itemId=id.getAttribute('Id'),ck=id.getAttribute('ChangeKey');
      if(!syncToken(itemId,4096)||(ck===null?kind!=='Delete':!syncToken(ck,4096)))bad('InvalidResponse');
      if(kind==='Delete')deletes.push({itemId,changeKey:ck??''});
      else (kind==='Create'?creates:updates).push(syncItem(it,itemId,ck));
    }
    return {syncState,creates,updates,deletes,includesLastItemInRange:last==='true'||last==='1'};
  }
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
  function recurrence(el){
    const oneOf=names=>{const nodes=names.flatMap(n=>kids(el,t,n));if(nodes.length!==1)bad('InvalidResponse');return nodes[0];};
    const p=oneOf(patterns),name=p.localName;
    const b=oneOf(['NoEndRecurrence','EndDateRecurrence','NumberedRecurrence']);
    const scalar=(parent,tag)=>{
      const field=one(parent,t,tag);
      if(field.children.length)bad('InvalidResponse');
      return field.textContent;
    };
    const annual=name==='AbsoluteYearlyRecurrence'||name==='RelativeYearlyRecurrence';
    const out={type:shapeOf[name],interval:annual&&![...p.children].some(n=>n.localName==='Interval')?1:sint(scalar(p,'Interval'),1,999)};
    if(annual&&out.interval!==1)bad('InvalidResponse');
    const days=single=>{const raw=scalar(p,'DaysOfWeek').split(/\s+/).filter(Boolean);if(!raw.length||raw.length>7||new Set(raw).size!==raw.length||raw.some(d=>!weekdays.includes(d))||(single&&raw.length!==1))bad('InvalidResponse');return raw;};
    const pick=(tag,set)=>{const v=scalar(p,tag);if(!set.includes(v))bad('InvalidResponse');return v;};
    if(name==='WeeklyRecurrence'){out.days=days(false);out.firstDay=pick('FirstDayOfWeek',weekdays);}
    else if(name==='AbsoluteMonthlyRecurrence')out.dayOfMonth=sint(scalar(p,'DayOfMonth'),1,31);
    else if(name==='RelativeMonthlyRecurrence'){out.days=days(true);out.index=pick('DayOfWeekIndex',indexes);}
    else if(name==='AbsoluteYearlyRecurrence'){out.dayOfMonth=sint(scalar(p,'DayOfMonth'),1,31);out.month=pick('Month',months);}
    else if(name==='RelativeYearlyRecurrence'){out.days=days(true);out.index=pick('DayOfWeekIndex',indexes);out.month=pick('Month',months);}
    const start=srange(scalar(b,'StartDate'));
    if(b.localName==='NoEndRecurrence')out.range={kind:'none',start};
    else if(b.localName==='EndDateRecurrence'){const end=srange(scalar(b,'EndDate'));if(end<start)bad('InvalidResponse');out.range={kind:'date',start,end};}
    else out.range={kind:'count',start,count:sint(scalar(b,'NumberOfOccurrences'),1,999)};
    return out;}
  const sfields=['item:ParentFolderId','item:Subject','calendar:Start','calendar:End','calendar:IsAllDayEvent','calendar:IsCancelled','calendar:IsMeeting','calendar:CalendarItemType','calendar:IsRecurring','calendar:UID','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources','calendar:Location','calendar:StartTimeZone','calendar:EndTimeZone','calendar:SeriesId','calendar:RecurrenceId','calendar:Recurrence','calendar:ModifiedOccurrences','calendar:DeletedOccurrences'];
  /* Контракт времени: start/end/recurrenceId возвращаются как текст сервера; запрос всегда несёт
     TimeZoneContext UTC (см. wrap в core.js), поэтому ожидаемый вид — UTC с суффиксом Z. Локальное
     время сюда не подставляется: иначе вызывающий код принял бы его за UTC. */
  function seriesRequest(id){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape(sfields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
  /* Дата исключения — пояснение к счётчику, а не условие чтения серии: элемент, которого нет,
     пропускается. Присутствующий, но расходящийся с контрактом элемент остаётся InvalidResponse. */
  function exceptionDate(entry,tag){const els=kids(entry,t,tag);if(!els.length)return null;if(els.length>1)bad('InvalidResponse');
    const el=els[0],v=el.textContent;
    if(el.children.length||['true','1'].includes(el.getAttributeNS?.(xsi,'nil')))bad('InvalidResponse');
    // instant() не экспортируется из Ews; civil() использует его для проверки момента.
    try {Ews.civil(v,'UTC');srange(v.slice(0,10));return new Date(v).toISOString();}
    catch(e){if(e.code==='InvalidDate')bad('InvalidResponse');throw e;}}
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
    const zoneId=tag=>{const zones=kids(it,t,tag);if(zones.length>1)bad('InvalidResponse');return zones[0]?.getAttribute('Id')||'';};
    const mail=x=>{const box=kids(x,t,'Mailbox')[0],route=txt(box,'RoutingType',12);return !route||route.toUpperCase()==='SMTP'?Ews.mail(txt(box,'EmailAddress',255)):'';};
    const guests=[],resources=[];for(const f of ['RequiredAttendees','OptionalAttendees','Resources'])for(const x of kids(kids(it,t,f)[0],t,'Attendee')){const a=mail(x);if(a){guests.push(a);if(f==='Resources')resources.push(a);}}
    const exceptionBox=tag=>{const boxes=kids(it,t,tag);if(boxes.length>1)bad('InvalidResponse');return boxes[0];};
    const modifiedBox=exceptionBox('ModifiedOccurrences'),deletedBox=exceptionBox('DeletedOccurrences');
    const modified=kids(modifiedBox,t,'Occurrence'),deleted=kids(deletedBox,t,'DeletedOccurrence');
    const exceptionLists={modified:!!modifiedBox,deleted:!!deletedBox};
    const modifiedDates=modified.slice(0,50).map(entry=>exceptionDate(entry,kids(entry,t,'OriginalStart').length?'OriginalStart':'Start')).filter(d=>d!==null);
    const deletedDates=deleted.slice(0,50).map(entry=>exceptionDate(entry,'Start')).filter(d=>d!==null);
    return {id,ck,folder,itemType,seriesId,recurrenceId,uid:txt(it,'UID',2048),subject:txt(it,'Subject',255),start:txt(it,'Start',64),end:txt(it,'End',64),allDay:txt(it,'IsAllDayEvent',8)==='true',cancelled:txt(it,'IsCancelled',8)==='true',isMeeting:txt(it,'IsMeeting',8)==='true',organizer:mail(kids(it,t,'Organizer')[0]),guests:[...new Set(guests)].sort(),resources:[...new Set(resources)].sort(),location:txt(it,'Location',255),startTz:zoneId('StartTimeZone'),endTz:zoneId('EndTimeZone'),recurrence:pattern,exceptions:{modified:modified.length,deleted:deleted.length},...(itemType==='RecurringMaster'?{exceptionLists}:{}),modifiedDates,deletedDates};}
  /* Запись серии (P2, строка 09). Один экземпляр адресуется по схеме EWS: OccurrenceItemId
     с идентификатором и ChangeKey мастера (ChangeKey общий для мастера и всех экземпляров)
     и InstanceIndex — номером с 1 во всей серии, а не в показанном окне. Изменение и отмена
     одного экземпляра подтверждены схемой Exchange. Этот scope не принимает «всю серию»
     или «будущую часть»: отдельный провод мастера ниже не поддерживает переносы. */
  const audiences = Object.freeze(['SendToNone','SendToAllAndSaveCopy']);
  const masterAudiences = Object.freeze([...audiences,'SendToChangedAndSaveCopy']);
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
    return wrap(`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${audience(aud)}"><m:ItemChanges><t:ItemChange>${occurrenceId(masterId,ck,index)}<t:Updates><t:SetItemField><t:FieldURI FieldURI="calendar:Start"/><t:CalendarItem><t:Start>${start}</t:Start></t:CalendarItem></t:SetItemField><t:SetItemField><t:FieldURI FieldURI="calendar:End"/><t:CalendarItem><t:End>${end}</t:End></t:CalendarItem></t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);}
  function masterFields(change){
    if(!change||typeof change!=='object'||Array.isArray(change))bad('InvalidDraft');
    const keys=Reflect.ownKeys(change);
    if(!keys.length||keys.some(k=>k!=='subject'&&k!=='location'))bad('InvalidDraft');
    const fields={};
    for(const k of keys){const value=change[k];fields[k]=text(value,255,k==='subject')?value:'';}
    return fields;
  }
  function masterFieldUpdates(fields){
    const set=(uri,tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${esc(value)}</t:${tag}></t:CalendarItem></t:SetItemField>`;
    return (Object.hasOwn(fields,'subject')?set('item:Subject','Subject',fields.subject):'')+
      (Object.hasOwn(fields,'location')?(fields.location===''
        ?'<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>'
        :set('calendar:Location','Location',fields.location)):'');
  }
  function masterUpdate(id,version,aud,updates){
    return wrap(`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${aud}"><m:ItemChanges><t:ItemChange><t:ItemId Id="${id}" ChangeKey="${version}"/><t:Updates>${updates}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);
  }
  function masterChange(itemId,ck,change,aud){
    const fields=masterFields(change),id=ref(itemId),version=ref(ck);
    if(!masterAudiences.includes(aud))bad('InvalidAudience');
    return masterUpdate(id,version,aud,masterFieldUpdates(fields));
  }
  function masterRosterChange(itemId,ck,change,plan,signature){
    if(!['SendToChangedAndSaveCopy','SendToAllAndSaveCopy'].includes(plan.mode))bad('InvalidAudience');
    if(!/^[a-f0-9]{64}$/.test(signature))bad('InvalidId');
    const fields=Object.keys(change).length?masterFieldUpdates(masterFields(change)):'';
    const marker='<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbOrganizerChange" PropertyType="String"/>';
    const mark=`<t:SetItemField>${marker}<t:CalendarItem><t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty></t:CalendarItem></t:SetItemField>`;
    return masterUpdate(ref(itemId),ref(ck),plan.mode,fields+RosterWire.patches(plan)+mark);
  }
  /* Отмена одного экземпляра не удаляет историю серии: экземпляр уходит в DeletedOccurrences мастера. */
  function cancelOccurrence(masterId,ck,index,aud){return wrap(`<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="${audience(aud)}"><m:ItemIds>${occurrenceId(masterId,ck,index)}</m:ItemIds></m:DeleteItem>`);}
  /* Чтение одного экземпляра: разбирается тем же строгим series(), но тип обязан быть экземпляром. */
  function occurrence(parser,xml){const d=series(parser,xml);if(d.itemType!=='Occurrence'&&d.itemType!=='Exception')bad('InvalidResponse');return d;}
  /* Подтверждение слота требует RecurrenceId: одни Id, ChangeKey или SeriesId не доказывают слот.
     Сравниваем UTC с точностью ответа (до 7 знаков), не теряя дробную часть через Date.parse. */
  function slotInstant(v){const p=typeof v==='string'&&/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$/.exec(v);
    if(!p||p[0]!==v)return null;const ms=Date.parse(p[1]+'Z');
    if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,19)!==p[1])return null;
    return p[1]+'.'+(p[2]||'').padEnd(7,'0');}
  function occurrenceProof(it,expected){
    const identity={};let malformed=false;
    const field=(parent,tag)=>{const els=kids(parent,t,tag),el=els[0];
      if(els.length>1||el?.children.length||/^(?:true|1)$/.test(el?.getAttributeNS?.(xsi,'nil')?.trim())){malformed=true;return null;}return el;};
    const token=(el,attr,name)=>{const v=el?.getAttribute(attr);if(v==null)return;
      if(syncToken(v,4096))identity[name]=v;else malformed=true;};
    const item=it?.localName==='ItemId'?it:field(it,'ItemId');
    token(item,'Id','id');token(item,'ChangeKey','ck');token(field(it,'SeriesId'),'Id','seriesId');
    if(kids(it,t,'SeriesId').length&&!identity.seriesId)malformed=true;
    const rid=field(it,'RecurrenceId'),raw=rid?.textContent.trim(),actual=slotInstant(raw);
    if(actual)identity.recurrenceId=raw;else if(rid)malformed=true;
    const requested=slotInstant(expected?.recurrenceId),series=expected?.seriesId;
    let slotStatus='unverified';
    if(!malformed&&identity.id&&identity.ck&&(series===undefined||syncToken(series,4096))){
      if((actual&&requested&&actual!==requested)||(series!==undefined&&identity.seriesId&&identity.seriesId!==series))slotStatus='different-slot';
      else if(actual&&requested&&(series===undefined||identity.seriesId===series))slotStatus='verified';
    }
    return Object.freeze({identity:Object.freeze(identity),slotStatus});}
  /* Старые поля UpdateItem остаются перечисляемыми; новые данные доступны только для чтения. */
  function occurrenceAck(parser,xml,expected){const [msg,...rest]=messages(parser,'UpdateItem',xml);if(rest.length)bad('InvalidResponse');
    const items=kids(msg,m,'Items');if(items.length!==1)bad('InvalidResponse');const els=[...items[0].children];if(els.length!==1||els[0].namespaceURI!==t||els[0].localName!=='CalendarItem')bad('InvalidResponse');
    const {id,ck}=key(els[0]);if(!ck)bad('InvalidResponse');
    const cs=kids(msg,m,'ConflictResults');if(cs.length>1)bad('InvalidResponse');if(cs.length&&one(cs[0],t,'Count').textContent.trim()!=='0')bad('InvalidResponse');
    const proof=occurrenceProof(els[0],expected);
    return Object.defineProperties({id,ck},{identity:{value:proof.identity},slotStatus:{value:proof.slotStatus}});}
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
  /* DeleteItem может подтвердить приём запроса без идентификатора. Для проверки слота
     cancelOccurrenceAck читает тот же ответ, не меняя булев контракт deleteAck. */
  function deleteMessage(parser,xml){const [msg,...rest]=messages(parser,'DeleteItem',xml);if(rest.length)bad('InvalidResponse');return msg;}
  function deleteAck(parser,xml){deleteMessage(parser,xml);return true;}
  function cancelOccurrenceAck(parser,xml,expected){const msg=deleteMessage(parser,xml),items=kids(msg,m,'Items');
    const els=items.length===1?items[0].children:[],it=els.length===1?els[0]:null;
    return occurrenceProof(it?.namespaceURI===t&&['CalendarItem','ItemId'].includes(it.localName)?it:null,expected);}
  return {draft,personalDraft,proposal,comment,create,personal,reply,response,folderRequest,parseFolder,detailsRequest,details,invitationDays,attachments,attachmentRequest,parseAttachment,attachmentWrites,parseWrite,personalSubjectUpdate,personalSubjectAck,personalLocationUpdate,personalDetailsUpdate,personalBusyUpdate,personalSensitivityUpdate,personalCategoriesUpdate,personalReminderUpdate,personalTimeUpdate,personalScheduleUpdate,personalSchedulePairUpdate,personalDaysUpdate,personalReadRequest,personalRead,personalModifyFolderRequest,personalModifyFolder,personalModifyRequest,personalModifyRead,personalDescriptionRequest,personalDescriptionRead,personalContentRequest,personalContentRead,personalContentFolder,personalDeleteFolder,personalDeleteRead,personalDeleteRequest,personalDeleteAck,personalDeleteMissing,personalCheckRequest,personalCheck,getAttachmentRequest,personalAttachmentContent,seriesRequest,series,masterFields,masterChange,masterRosterChange,scope,occurrenceId,occurrenceReadRequest,occurrenceChange,cancelOccurrence,occurrence,occurrenceAck,occurrenceRead,deleteAck,cancelOccurrenceAck,find,found,syncRequest,parseSync,messageId,address};
})();
