/* Thunderbird ESR 140 / release 158. Passive reads and explicit writes are separate. */
function makeEwsRuntime(URL){
  /* @ews:static-helpers */
  function cacheSync(v,start,end){
    if(!v||v.start!==start||v.end!==end||typeof v.syncState!=='string')return;
    // Проверяем непрозрачный курсор теми же правилами, что и при отправке запроса, без обращения к серверу.
    try{MeetingWire.syncRequest(v.folder,v.syncState);}catch{return;}
    return {folder:v.folder,start,end,syncState:v.syncState};
  }
  class ReaderMeetingController extends OccurrenceController {
    itemAction(request){return ItemActions.execute(this,request);}
    orgSeriesSummary(parser,rowXml,masterXml,{owner,folder,detail,d,expanded}){
      if(detail.type==='RecurringMaster')return RecurrenceMasterView.directSummary(parser,masterXml,{owner,folder,detail:d,expanded});
      if(detail.type==='Exception'||detail.type==='Occurrence')return RecurrenceMasterView.summary(parser,rowXml,masterXml,{owner,folder,detail,masterDetail:d,expanded});
    }
    async availability(key,input,includeWorkingHours){
      if(includeWorkingHours!==true)return super.availability(key,input);
      const ctx=await this.io(key),p=PlannerWire.spec(ctx.b.email,input);
      await this.owned(ctx);
      const xml=await ctx.read('GetUserAvailability',PlannerWire.availabilityRequest(p,includeWorkingHours));
      const rows=PlannerWire.availability(ctx.parser,xml,p,includeWorkingHours);
      return {start:p.start,end:p.end,duration:p.duration,count:p.count,interval:p.interval,rows,choices:PlannerWire.suggestions(p,rows),checked:Date.now()};
    }
  }
  const createSharedPeriod=(resolve,onRevoke)=>SharedPeriodContext.create(resolve,onRevoke);
  return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};
}
var {ExtensionUtils}=ChromeUtils.importESModule('resource://gre/modules/ExtensionUtils.sys.mjs');
var {ExtensionCommon}=ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var {ExtensionSupport}=ChromeUtils.importESModule('resource:///modules/ExtensionSupport.sys.mjs');
var {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
var {cal}=ChromeUtils.importESModule('resource:///modules/calendar/calUtils.sys.mjs');
var {CalMemoryCalendar}=ChromeUtils.importESModule('resource:///modules/CalMemoryCalendar.sys.mjs');
var {CalEvent}=ChromeUtils.importESModule('resource:///modules/CalEvent.sys.mjs');
var {CalAttendee}=ChromeUtils.importESModule('resource:///modules/CalAttendee.sys.mjs');
var {MsgAuthPrompt}=ChromeUtils.importESModule('resource:///modules/MsgAsyncPrompter.sys.mjs');
var {setTimeout,clearTimeout}=ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
var TYPE='ews-client-reader', LOCAL='extensions.ewsclient.reader.config', POLICY='extensions.ewsclient.reader.policy';
var STALE_MS=30*86400000;
var UUID_TOKEN=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function syncBounds(now){const day=86400000,edge=Math.floor(now/day)*day;return {start:edge-30*day,end:edge+366*day};}
/* P2/5: покрытие по датам из локального снимка. Недопустимое значение не отбрасывает строки,
   но и не выдаётся за загруженный период: возвращается null («покрытие неизвестно»). */
function cacheCoverage(v){
  if(!v||typeof v!=='object'||!Number.isFinite(v.from)||!Number.isFinite(v.to)||!Array.isArray(v.covered)||v.covered.length>4096)return null;
  if(!v.covered.every(x=>x&&Number.isFinite(x.from)&&Number.isFinite(x.to)&&x.from<=x.to))return null;
  return {from:v.from,to:v.to,covered:v.covered.map(x=>({from:x.from,to:x.to})),complete:v.complete===true,calls:Number.isFinite(v.calls)?v.calls:0};
}
function journalErrorKind(e){return e?.code==='JournalInvalid'?'content':'read';}
function requireForgetConfirmation(force,pending,unverified,kind){
  if(force)return;
  if(kind)throw new ExtensionUtils.ExtensionError(kind==='content'?'Журнал отправки повреждён: удаление требует подтверждения.':'Журнал отправки не удалось прочитать: удаление требует подтверждения.');
  if(pending+unverified>0)throw new ExtensionUtils.ExtensionError('Журнал содержит незавершённые операции: '+(pending+unverified)+'. Повтор без подтверждения запрещён.');
}
var live=null;
function win(){const w=Services.wm.getMostRecentWindow('mail:3pane');if(!w||w.closed)throw Error('NoMailWindow');return w;}
function digest(v){const h=Cc['@mozilla.org/security/hash;1'].createInstance(Ci.nsICryptoHash);h.init(h.SHA256);const b=new (win().TextEncoder)().encode(v);h.update(b,b.length);return Array.from(h.finish(false),c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');}
const propertyOverrides={'readOnly':true,'cache.supported':false,'requiresNetwork':true,'itip.transport':null,'capabilities.tasks.supported':false,'capabilities.attachments.supported':false,'capabilities.alarms.popup.supported':false,'capabilities.removeModes':['unsubscribe']};
class ReaderCalendar {
  constructor(){const c=new CalMemoryCalendar(),baseGet=c.getProperty.bind(c);
    Object.defineProperties(c,{type:{value:TYPE},displayName:{value:'Exchange Server (EWS)'},supportsScheduling:{value:false},canRefresh:{value:true},readOnly:{get:()=>true,set:()=>{}}});
    c.getSchedulingSupport=()=>null;
    c.getProperty=function(n){if(n==='ews.reader.status')return live?.bindings.get(this.uri?.spec)?.status||'Ожидает учётную запись';if(Object.prototype.hasOwnProperty.call(propertyOverrides,n))return propertyOverrides[n];return baseGet(n);};
    for(const n of ['adoptItem','addItem','modifyItem','deleteItem'])c[n]=async()=>{throw Components.Exception('Calendar is read-only',Ci.calIErrors.CAL_IS_READONLY);};
    c.refresh=()=>{live?.syncFor(c.uri?.spec);return null;};return c;
  }
}
function dateField(s,allDay){const d=cal.createDateTime();if(allDay){if(!/^\d{4}-\d\d-\d\d$/.test(s))throw Error('cache-date');const [y,m,day]=s.split('-').map(Number);d.resetTo(y,m-1,day,0,0,0,cal.dtz.floating);d.isDate=true;}else{const ms=Date.parse(s);if(!Number.isFinite(ms))throw Error('cache-date');d.nativeTime=ms*1000;}return d;}
function buildItems(c,rows){const items=Object.create(null);for(const r of rows){if(typeof r.id!=='string'||!r.id||r.id.length>4096||typeof r.title!=='string')throw Error('cache-format');const event=new CalEvent();event.id='ews:'+r.id;event.title=r.title||'(Без темы)';event.startDate=dateField(r.a,r.dateOnly);event.endDate=dateField(r.b,r.dateOnly);if(r.location)event.setProperty('LOCATION',r.location);if(r.description)event.setProperty('DESCRIPTION',r.description);event.setProperty('TRANSP',r.busy==='Free'?'TRANSPARENT':'OPAQUE');if(['Private','Personal','Confidential'].includes(r.privacy))event.setProperty('CLASS',r.privacy==='Confidential'?'CONFIDENTIAL':'PRIVATE');if(r.cancelled)event.status='CANCELLED';
    const person=(p,org)=>{const a=new CalAttendee();a.id='mailto:'+p.address;a.commonName=p.name||null;a.isOrganizer=org;if(!org){a.role=p.role;a.participationStatus=p.part;a.userType=p.resource?'RESOURCE':'INDIVIDUAL';}return a;};if(r.organizer)event.organizer=person(r.organizer,true);for(const g of r.guests||[])event.addAttendee(person(g,false));event.calendar=c.superCalendar;event.makeImmutable();items[event.id]=event;}return items;}
const BETA_READONLY='В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';
const outgoingAttachmentMessages={
  AttachmentCountLimit:'Можно приложить не более 20 файлов.',
  AttachmentFileSizeLimit:'Размер одного вложения не должен превышать 50 МиБ.',
  AttachmentTotalSizeLimit:'Общий размер вложений не должен превышать 100 МиБ.',
  AttachmentNameRequired:'У каждого вложения должно быть имя.',
};
function writeRestricted(){return Services.vc.compare(Services.appinfo.version,'163.0')>=0;}
// ExtensionError inherits the read-only numeric DOMException.code in Gecko.
function setEwsErrorCode(error,code){Object.defineProperty(error,'code',{value:code,configurable:true,enumerable:true});}
function betaReadOnlyError(){const error=new ExtensionUtils.ExtensionError(BETA_READONLY);setEwsErrorCode(error,'BETA_READONLY');return error;}
function previewRef(s,max,required=true){return typeof s==='string'&&s.length<=max&&(!required||!!s.trim())&&!/[\x00-\x1f\ud800-\udfff\ufffe\uffff]/u.test(s);}
function locationEditId(v){return previewRef(v,4096)&&!/[\s\x7f-\x9f\p{Bidi_Control}]/u.test(v);}
function validatePersonalDaysCheck(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  const civil=v=>typeof v==='string'&&/^(?!0000)\d{4}-\d\d-\d\d$/.test(v)&&
    Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     typeof zoneId!=='string'||zoneId.length>128||zoneId.endsWith(' ')||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zoneId)||
     ![expectedStart,expectedEnd,newFirst,newLast].every(civil)||expectedStart>=expectedEnd||newFirst>newLast||newLast==='9999-12-31')
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки дат личного события.');
}
function validatePersonalDaysConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalDaysReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки дат личного события.');
}
async function discardPersonalDays(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalDaysDiscard(token))===true;}catch{return false;}
}
function validatePersonalDeleteCheck(key,id,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры проверки удаления личного события.');
}
function validatePersonalDeleteConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalEditPending(key,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки изменений личного события.');
}
function validatePersonalItemPending(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки личного события.');
}
function validatePersonalBusyCheck(key,id,expectedBusy,newBusy,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  const statuses=['Free','Tentative','Busy','OOF'];
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     !statuses.includes(expectedBusy)||!statuses.includes(newBusy)||expectedBusy===newBusy)
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки занятости личного события.');
}
function validatePersonalBusyConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalBusyReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки занятости личного события.');
}
function validatePersonalReminderCheck(key,id,expectedReminder,newReminder,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  const valid=v=>v==='off'||(typeof v==='string'&&/^(?:0|[1-9][0-9]{0,4})$/.test(v)&&Number(v)<=20100);
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     !valid(expectedReminder)||!valid(newReminder)||expectedReminder===newReminder)
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки напоминания личного события.');
}
function validatePersonalReminderConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalReminderReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки напоминания личного события.');
}
function validatePersonalSensitivityCheck(key,id,expectedSensitivity,newSensitivity,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  const levels=['Normal','Personal','Private','Confidential'];
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     !levels.includes(expectedSensitivity)||!levels.includes(newSensitivity)||expectedSensitivity===newSensitivity)
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки конфиденциальности личного события.');
}
function validatePersonalSensitivityConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalSensitivityReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки конфиденциальности личного события.');
}
function validPersonalCategories(value){
  if(typeof value!=='string'||value.length>20*(255*2+3)+1)return false;
  let list;
  try{list=JSON.parse(value);}catch{return false;}
  return Array.isArray(list)&&list.length<=20&&list.every(s=>typeof s==='string'&&s.length>0&&s.length<=255&&
    s===s.trim()&&!/[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(s))&&
    new Set(list).size===list.length&&JSON.stringify(list)===value;
}
function validatePersonalCategoriesCheck(key,id,expectedCategories,newCategories,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     !validPersonalCategories(expectedCategories)||!validPersonalCategories(newCategories)||expectedCategories===newCategories)
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки категорий личного события.');
}
function validatePersonalCategoriesConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalCategoriesReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки категорий личного события.');
}
function validatePersonalDetailsCheck(...args){
  validatePersonalDetailsChanges(2,...args);
}
function validatePersonalDetailsChanges(required,key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     !expectedSubject||!newSubject||Number(expectedSubject!==newSubject)+Number(expectedLocation!==newLocation)!==required||
     [expectedSubject,expectedLocation,newSubject,newLocation].some(v=>typeof v!=='string'||v.length>255||v!==v.trim()||
       /[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(v)))
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки темы и места личного события.');
}
function validatePersonalDetailsConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalDetailsReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки темы и места личного события.');
}
function validatePersonalDescriptionCheck(key,id,expectedDescription,newDescription,revision,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     expectedDescription===newDescription||[expectedDescription,newDescription].some(v=>typeof v!=='string'||v.length>16000||
       /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff\p{Surrogate}\p{Bidi_Control}]/u.test(v)))
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки описания личного события.');
}
async function discardPersonalSchedule(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalScheduleDiscard(token))===true;}catch{return false;}
}
async function discardPersonalSchedulePair(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalSchedulePairDiscard(token))===true;}catch{return false;}
}
async function discardPersonalDescription(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalDescriptionDiscard(token))===true;}catch{return false;}
}
async function discardPersonalDetails(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalDetailsDiscard(token))===true;}catch{return false;}
}
async function discardPersonalCategories(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalCategoriesDiscard(token))===true;}catch{return false;}
}
async function discardPersonalSensitivity(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalSensitivityDiscard(token))===true;}catch{return false;}
}
async function discardPersonalReminder(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalReminderDiscard(token))===true;}catch{return false;}
}
async function discardPersonalBusy(meet,token,...extra){
  if(extra.length||!personalEditToken(token))return false;
  try{return (await meet?.personalBusyDiscard(token))===true;}catch{return false;}
}
function validatePersonalDeleteRecovery(count,...args){
  if(writeRestricted())throw betaReadOnlyError();
  if(args.length!==count||!args.every(locationEditId))
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки удаления личного события.');
}
function personalMinute(value,utc){
  if(typeof value!=='string')return false;
  const minute=value.slice(0,16);
  if(!/^[1-9]\d{3}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(minute))return false;
  if(utc?!/^:00(?:\.0{1,7})?(?:Z|\+00:00)$/.test(value.slice(16)):value.length!==16)return false;
  const date=new Date(minute+':00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,16)===minute;
}
function validatePersonalScheduleCheck(...args){
  validatePersonalScheduleChanges(2,...args);
}
function validatePersonalSchedulePairCheck(...args){
  validatePersonalScheduleChanges(1,...args);
}
function validatePersonalScheduleChanges(required,key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                         newSubject,newLocation,newStart,newEnd,revision,...extra){
  validatePersonalDetailsChanges(required,key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision);
  if(extra.length||!personalMinute(expectedStart,true)||!personalMinute(expectedEnd,true)||
     expectedStart.slice(0,16)>=expectedEnd.slice(0,16)||
     typeof zoneId!=='string'||zoneId.length>128||zoneId.endsWith(' ')||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zoneId)||
     !personalMinute(newStart,false)||!personalMinute(newEnd,false)||newStart>=newEnd)
    throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки расписания личного события.');
}
function validatePersonalScheduleConfirm(token,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
}
function validatePersonalScheduleReconcile(key,id,...extra){
  if(writeRestricted())throw betaReadOnlyError();
  if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки расписания личного события.');
}
function personalEditToken(token){
  if(typeof token!=='string'||token.length>128)return false;
  const parts=token.split(':');
  if(parts.length!==3||parts[0]!=='personal-edit'||!/^[1-9][0-9]*$/.test(parts[2]))return false;
  const id=parts[1];
  return UUID_TOKEN.test(id.startsWith('{')&&id.endsWith('}')?id.slice(1,-1):id);
}
function previewFields(input,required,optional={}){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  for(const field of Reflect.ownKeys(input)){
    const check=Object.hasOwn(required,field)?required[field]:Object.hasOwn(optional,field)?optional[field]:null;
    const prop=Object.getOwnPropertyDescriptor(input,field);
    if(!check||!prop?.enumerable||!Object.hasOwn(prop,'value')||!check(prop.value))return false;
  }
  return Object.keys(required).every(field=>Object.hasOwn(input,field));
}
const previewTime=s=>previewRef(s,24);
const previewTimeFields={start:previewTime,end:previewTime};
function previewAddresses(list,max){
  if(!Array.isArray(list)||list.length>max)return false;
  for(let i=0;i<list.length;i++){
    const prop=Object.getOwnPropertyDescriptor(list,i);
    if(!prop?.enumerable||!Object.hasOwn(prop,'value')||!previewRef(prop.value,254))return false;
  }
  return true;
}
function organizerPreviewDraft(verb,draft,guard){
  if(verb==='cancel')return previewFields(guard,{})&&previewFields(draft,{
    reason:s=>typeof s==='string'&&s.length<=4000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.test(s),
  });
  const members=list=>previewAddresses(list,100),people=list=>previewAddresses(list,29);
  const bool=v=>typeof v==='boolean';
  return verb==='change'&&previewFields(draft,{
    subject:s=>previewRef(s,255),location:s=>previewRef(s,255,false),...previewTimeFields,
  },{members:v=>previewFields(v,{required:members,optional:members,resources:members}),notifyAll:v=>v===undefined||bool(v)})&&
    (previewFields(guard,{})||previewFields(guard,{
      spec:v=>previewFields(v,{...previewTimeFields,required:people,optional:people,resources:people,
        duration:Number.isInteger,includeOptional:bool},{rooms:v=>v===undefined||people(v)}),
      optionalConflicts:list=>previewAddresses(list,30),
    }));
}
function isMapStore(store){return Object.prototype.toString.call(store)==='[object Map]';}
function hasItems(store){return !!store&&(isMapStore(store)?store.size>0:Object.keys(store).length>0);}
// Ошибка закрытия не должна подменять ошибку публикации.
function publish(c,items){const store=c.mItems,map=isMapStore(store),old=map?store:new Map(Object.entries(store||{})),next=new Map(Object.entries(items));let completed=false;c.startBatch();try{c.mItems=map?next:items;for(const [id,it] of old)if(!next.has(id))c.observers.notify('onDeleteItem',[it]);for(const [id,it] of next){const prev=old.get(id);if(!prev)c.observers.notify('onAddItem',[it]);else if(prev.icalString!==it.icalString)c.observers.notify('onModifyItem',[it,prev]);}completed=true;}finally{try{c.endBatch();}catch(err){if(completed)throw err;}}c.observers.notify('onLoad',[c.superCalendar]);}
function safeFaultCode(code){return /^(?:Error[A-Za-z0-9]{1,72}|HTTP[0-9]{3}|[A-Z][A-Za-z]{1,35})$/.test(String(code))?code:'Network';}
function statusText(err){const code=err?.code||'Network';const fixed={Endpoint:'Недопустимый HTTPS-адрес',Authentication:'Нужен вход в EWS',Offline:'Нет сети — показана последняя копия',Network:'Сеть, TLS или перенаправление: проверьте адрес и сертификат',Timeout:'Сервер не ответил вовремя',ViewLimit:'Календарь превышает лимит этой версии',TooLarge:'Ответ или снимок превышает лимит',InvalidResponse:'Получен некорректный ответ EWS',CacheWrite:'Не удалось сохранить снимок в профиль',UnknownTimeZone:'Неизвестная зона события на весь день'};return fixed[code]||('Ошибка: '+safeFaultCode(code));}
// Два запертых параметра организации: перечень и независимые назначения.
// Сами по себе они не заменяют EffectiveRights папки. Страница их не задаёт.
const accessPrefix='extensions.ewsclient.reader.';
const policyNames=['directory','ownership','operations','calendarAccess'].map(n=>accessPrefix+n);
const accessEpoch=new WeakMap();
function lockedSpec(parent,b,kind){
  const name=accessPrefix+kind,prefs=Services.prefs;
  if(!parent.meet||!b||parent.closed||writeRestricted()||!prefs?.prefIsLocked?.(name)||
     !prefs.prefIsLocked(POLICY)||b.clearing||!b.ready||b.auth!=='system'||
     parent.meet.mailbox(b.key,b)!==b||b.url!==parent.cfg?.endpoint||b.email!==parent.E.mail(b.email)||
     parent.getConfig().endpoint!==b.url||parent.cfg.auth!==b.auth)return null;
  const service=new URL(b.url),managed=!service.hostname.endsWith('.invalid');
  if(service.protocol!=='https:'||service.href!==b.url||service.username||service.password||service.search||service.hash)return null;
  // This permission never unlocks the editor or changes the write barrier.
  if(managed){
    if(!['directory','ownership','calendarAccess'].includes(kind))return null;
    const current=parent.getConfig();
    if(current.auth!=='system'||!current.domains.includes(b.email.split('@')[1])||
       !prefs.prefIsLocked(accessPrefix+'calendarAccess'))return null;
  }
  const text=prefs.getStringPref(name,'');
  if(!text||text.length>262144)return null;
  const root=JSON.parse(text);
  let cfg=root;
  if(root&&Object.hasOwn(root,'profiles')){
    if(root.version!==1||Object.keys(root).length!==2||!Array.isArray(root.profiles)||!root.profiles.length||root.profiles.length>64)return null;
    const matching=root.profiles.filter(p=>p?.reader===b.email&&p.service===b.url);
    if(matching.length!==1)return null;
    cfg=matching[0];
  }
  if(cfg?.version!==1||cfg.service!==b.url||cfg.reader!==b.email||!Number.isSafeInteger(cfg.generation)||
     cfg.generation<1||!Number.isSafeInteger(cfg.expires)||cfg.expires<=Date.now())return null;
  if(managed&&kind==='calendarAccess'&&(cfg.mode!=='default-calendar-read-only'||
     Object.keys(cfg).sort().join(',')!=='expires,generation,mode,reader,service,version'))return null;
  return {cfg,text,managed};
}
// Owner and reader are read from locked organization records, never from
// the page. Resolving the default calendar on the server is a separate proof.
async function verifyDefaultCalendar(parent,ctx,seq,verify,reader,owner,expected){
  const W=parent.meet.W;
  async function resolve(who){
    verify();
    const xml=await ctx.read('GetFolder',W.personalModifyFolderRequest(who),verify);
    verify();
    return {id:W.personalContentFolder(ctx.parser,xml),xml};
  }
  const principal=await resolve(''),mailbox=await resolve(reader);
  if(principal.id!==mailbox.id||principal.id===expected||
     (seq.primary!==undefined&&seq.primary!==principal.id))throw Error('WrongPrincipal');
  seq.primary=principal.id;
  const current=await resolve(owner);
  if(current.id!==expected)throw Error('WrongOwner');
  // A pair is read sequentially. Check the first owner again after the
  // second CalendarView, before either side can be returned to the page.
  const rows=seq.calendars??=new Map(),old=rows.get(expected);
  if(!old){
    if(rows.size>=2||[...rows.values()].some(e=>!e.closed))throw Error('Stale');
    rows.set(expected,{owner,read:false,closed:false});
  }else{
    if(old.owner!==owner||!old.read||old.closed)throw Error('Stale');
    old.closed=true;
    for(const [id,entry] of rows)if(id!==expected){
      const again=await resolve(entry.owner);
      if(!entry.closed||again.id!==id)throw Error('WrongOwner');
    }
  }
  verify();return current.xml;
}
function calendarDirectory(key){
  const {parent,scope}=this;
  try{
    const b=parent.bindings?.get(key),epoch=accessEpoch.get(parent)||0;
    if(!b||b.key!==key)return null;
    const catalog=lockedSpec(parent,b,'directory'),owners=lockedSpec(parent,b,'ownership');
    if(!catalog||!owners)return null;
    const {entries,reader,service,generation}=catalog.cfg,grants=owners.cfg.entries;
    if(!Array.isArray(entries)||!entries.length||entries.length>256||!Array.isArray(grants)||
       entries.length!==grants.length||owners.cfg.generation!==generation)return null;
    const managed=catalog.managed,access=managed?lockedSpec(parent,b,'calendarAccess'):null;
    if(managed&&(!access||access.cfg.generation!==generation))return null;
    const authorized=()=>!managed||lockedSpec(parent,b,'calendarAccess')?.text===access.text;
    const gen=b.gen??0,expires=Math.min(catalog.cfg.expires,owners.cfg.expires,access?.cfg.expires??Infinity);
    const prev=scope.cached;
    if(prev&&prev.b===b&&prev.gen===gen&&prev.epoch===epoch&&prev.directory===catalog.text&&prev.ownership===owners.text&&prev.approval===access?.text)return prev.box;
    const records=new Map(),rows=[],channels=[],seenOwners=new Set(),labels=new Set();
    for(const entry of grants){
      if(entry.read!==true||records.has(entry.id)||typeof entry.owner!=='string'||!entry.owner||
         parent.E.mail(entry.owner)!==entry.owner||reader===entry.owner)return null;
      if(managed){
        if(seenOwners.has(entry.owner)||!parent.getConfig().domains.includes(entry.owner.split('@')[1])||
          parent.meet.W.address(entry.owner)!==entry.owner)return null;
        seenOwners.add(entry.owner);
      }
      records.set(entry.id,entry.owner);
    }
    function live(){
      try{return (accessEpoch.get(parent)||0)===epoch&&b.key===key&&(b.gen??0)===gen&&
        scope.cached?.box===box&&authorized()&&lockedSpec(parent,b,'directory')?.text===catalog.text&&
        lockedSpec(parent,b,'ownership')?.text===owners.text;}catch{return false;}
    }
    for(const {id,owner,label} of entries){
      if(typeof id!=='string'||!/^[\x21-\x7e]{1,1024}$/.test(id)||records.get(id)!==owner||
         typeof label!=='string'||label.length>240)return null;
      if(managed){
        const normalized=label.normalize('NFKC').toLowerCase();
        if(labels.has(normalized))return null;
        labels.add(normalized);
      }
      const verified=records.get(id);records.delete(id);
      const ref={service,reader,owner,id,gen:generation};
      const send=op=>async(url,account,g,fragment)=>{
        const seq=scope.action;
        const verify=()=>{if(!live()||!seq||scope.action!==seq||url!==service||account!==reader||g!==generation)throw Error('Stale');};
        verify();const ctx=await parent.meet.io(key,b,true,verify);verify();
        if(managed){
          if(op==='GetFolder')return verifyDefaultCalendar(parent,ctx,seq,verify,reader,verified,id);
          const permission=seq.calendars?.get(id);
          if(op!=='FindItem'||!permission||permission.owner!==verified||permission.closed||permission.read)throw Error('NoRead');
          permission.read=true;
        }
        const xml=await ctx.read(op,parent.E.wrap(fragment),verify);verify();return xml;
      };
      rows.push({...ref,key:'row-'+(rows.length+1),label});
      channels.push({binding:()=>live()?ref:null,evidence:()=>live()?{...ref,owner:verified,allowed:true}:null,
        getFolder:send('GetFolder'),findItem:send('FindItem'),parser:parent.meet.h.parser()});
    }
    const box={service,reader,generation:gen,directory:{generation,entries:rows},channels};
    scope.cached={b,gen,epoch,directory:catalog.text,ownership:owners.text,approval:access?.text,box};
    scope.expire(expires);return box;
  }catch{return null;}
}
// One in-memory staging area per extension page. No page-controlled endpoint,
// recipient, ChangeKey, arbitrary SOAP or serialized file identifiers.
function actionPage(parent,context){
  const tokens=new Map(),pins=new Map();let closed=false,expiry;
  function expireAccess(until){
    if(expiry!==undefined)clearTimeout(expiry);
    expiry=setTimeout(()=>{
      if(closed)return;
      if(Date.now()<until)return expireAccess(until);
      for(const k of tokens.keys())drop(k);
      for(const fire of parent.bindingObservers||[])fire.async().catch(()=>{});
    },Math.min(2147483647,Math.max(1,until-Date.now())));
  }
  function drop(k){const r=tokens.get(k);tokens.delete(k);if(r)clearTimeout(r.timer);return r;}
  function dispose(){closed=true;pins.clear();if(expiry!==undefined)clearTimeout(expiry);for(const k of tokens.keys())drop(k);}
  if(typeof context?.callOnClose==='function')context.callOnClose({close:dispose});
  else closed=true;
  function expire(){for(const [k,r] of tokens)if(r.until<=Date.now())drop(k);}
  function checkScope(key,domain,b,version,epoch){
    const spec=lockedSpec(parent,b,'operations');
    if(closed||!spec||spec.cfg[domain]!==true||spec.text!==version||key!==b.key||
       (accessEpoch.get(parent)||0)!==epoch||writeRestricted())throw Error('Stale');
  }
  async function invoke(op,key,id,revision,list,kind,value){
    if(closed||writeRestricted()||!parent.meet||!parent.started||parent.closed||
      typeof key!=='string'||!/^ews-reader:\/\/mailbox\/[a-f0-9]{64}$/.test(key)||
      typeof id!=='string'||!locationEditId(id))return {status:'blocked'};
    try{
      const b=parent.bindings.get(key),gen=b?.gen,domain=op.startsWith('series')?'series':'content';
      const spec=lockedSpec(parent,b,'operations'),epoch=accessEpoch.get(parent)||0;
      if(!spec||spec.cfg[domain]!==true)return {status:'blocked'};
      function live(){checkScope(key,domain,b,spec.text,epoch);if(gen!==b.gen)throw Error('Stale');}
      live();expire();expireAccess(spec.cfg.expires);
      const q=await parent.meet.itemAction({op,key,id,revision,list,kind,value,b,live,pins});
      live();if(typeof q?.commit!=='function')return q;
      if(tokens.size>=4)return {status:'blocked'};
      const token='review:'+cal.getUUID();
      if(tokens.has(token))throw Error('Collision');
      tokens.set(token,{until:Date.now()+120000,action:q,live,b,key,timer:setTimeout(()=>drop(token),120000)});
      return {status:'review',summary:q.summary,token};
    }catch{return {status:'blocked'};}
  }
  async function finish(token,commit){
    expire();const pending=drop(token);
    if(!pending||closed||writeRestricted())return {status:'blocked'};
    if(!commit)return {status:'discarded'};
    const {action,live,key}=pending;
    try{
      live();return await parent.meet.serial(key,async()=>{live();return action.commit();},parent.meet.locks);
    }catch{return {status:action.attempted?'uncertain':'blocked'};}
  }
  return {invoke,finish};
}
const resolveSharedPeriod=calendarDirectory;
const sharedOwners=new WeakMap();
function sharedPage(parent,context){
  if(parent.closed||typeof resolveSharedPeriod!=='function'||typeof context?.callOnClose!=='function')return null;
  try{
    if(writeRestricted())return null;
    const observers=new Set();
    let timer;
    function clearTimer(){if(timer!==undefined){clearTimeout(timer);timer=undefined;}}
    const scope={cached:null,action:null,expire(until){
      clearTimer();const delay=Math.min(2147483647,Math.max(1,until-Date.now()));
      timer=setTimeout(()=>{timer=undefined;if(Date.now()>=until)host.check();else if(scope.cached)scope.expire(until);},delay);
    }};
    function invalidate(){scope.cached=null;scope.action=null;clearTimer();}
    // Host вызывает onRevoke и при штатном закрытии. Подавляем только
    // синхронный сброс, не весь срок асинхронного чтения.
    let muted=false;
    function silent(fn,...args){
      const previous=muted;muted=true;
      try{return fn(...args);}finally{muted=previous;}
    }
    const lookup=resolveSharedPeriod.bind({parent,scope});
    const {host,page}=makeEwsRuntime(URL).createSharedPeriod(key=>
      parent.closed||writeRestricted()?null:lookup(key),()=>{
        invalidate();
        if(!muted&&!parent.closed)for(const fire of observers)fire.async().catch(()=>{});
      });
    let owners=sharedOwners.get(parent);
    if(!owners)sharedOwners.set(parent,owners=new Set());
    const entry={
      check:global=>global?silent(host.check):host.check(),
      close(){invalidate();owners.delete(entry);observers.clear();silent(host.destroy);}
    };
    const {close}=entry;
    owners.add(entry);
    try{context.callOnClose({close});}catch{close();return null;}
    return {...page,observers,
      select(...args){invalidate();return silent(page.select,...args);},
      async load(...args){
        const action=scope.action={};
        try{return await page.load(...args);}finally{if(scope.action===action)scope.action=null;}
      },
      cancel(...args){const result=page.cancel(...args);if(result)scope.action=null;return result;},
      close(){invalidate();silent(page.close);}};
  }catch{return null;}
}
function sharedNumber(value){return Number.isSafeInteger(value)&&value>0;}
this.ewsReader=class extends ExtensionCommon.ExtensionAPI {
  getAPI(context){
    const actions=actionPage(this,context);
    const shared=sharedPage(this,context);
    return {ewsReader:{
    sharedSelect:async(key,mode,...extra)=>{
      if(extra.length||typeof key!=='string'||!/^ews-reader:\/\/mailbox\/[0-9a-f]{64}$/.test(key)||
         (mode!=='single'&&mode!=='compare')){shared?.close();return false;}
      return shared?.select(key,mode)??false;
    },
    sharedList:async(...extra)=>extra.length?null:shared?.list()??null,
    sharedLoad:async(opening,action,left,right,start,end,...extra)=>{
      if(!shared||extra.length||!sharedNumber(opening)||!sharedNumber(action)||
         ![left,right,start,end].every(value=>typeof value==='string'))return null;
      // Порт проверяет число ключей по режиму текущего открытия.
      return right===''?shared.load(opening,action,left,start,end):shared.load(opening,action,left,right,start,end);
    },
    sharedCancel:async(opening,action,...extra)=>!extra.length&&sharedNumber(opening)&&sharedNumber(action)&&
      !!shared&&shared.cancel(opening,action),
    sharedClose:async()=>{shared?.close();},
    onBindingsChanged:new ExtensionCommon.EventManager({context,name:'ewsReader.onBindingsChanged',register:fire=>{
      (this.bindingObservers||=new Set()).add(fire);
      shared?.observers.add(fire);
      return ()=>{this.bindingObservers?.delete(fire);shared?.observers.delete(fire);};
    }}).api(),
    contentInspect:async(key,id,revision,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('contentInspect',key,id,revision),
    contentRead:async(key,id,revision,list,index,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('contentRead',key,id,revision,list,null,index),
    contentStage:async(key,id,revision,list,kind,value,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('contentStage',key,id,revision,list,kind,value),
    contentReconcile:async(key,id,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('contentReconcile',key,id),
    seriesStage:async(key,id,revision,kind,value,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('seriesStage',key,id,revision,null,kind,value),
    seriesReconcile:async(key,id,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.invoke('seriesReconcile',key,id),
    changeCommit:async(token,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.finish(token,true),
    changeDiscard:async(token,...extra)=>extra.length||writeRestricted()?{status:'blocked'}:actions.finish(token,false),
    meetAttachment:async(key,itemId,attachmentId,...extra)=>{
      if(extra.length||[key,itemId,attachmentId].some(id=>typeof id!=='string'||id.length>4096||!id.trim()||/[\x00-\x1f\ud800-\udfff\ufffe\uffff]/u.test(id)))throw new ExtensionUtils.ExtensionError('Недопустимые параметры чтения вложения.');
      return this.meetCall('attachment',key,itemId,attachmentId);
    },
    meetAttachmentMail:async(key,internetId,attachmentId,...extra)=>{
      if(extra.length||[key,internetId,attachmentId].some(id=>typeof id!=='string'||id.length>4096||!id.trim()||/[\x00-\x1f\ud800-\udfff\ufffe\uffff]/u.test(id)))throw new ExtensionUtils.ExtensionError('Недопустимые параметры чтения вложения письма.');
      return this.meetCall('attachmentMail',key,internetId,attachmentId);
    },
    orgMasterPreview:async(key,id,stamp,input,...extra)=>{
      const fail=code=>{this.E??=makeEwsRuntime().Ews;throw new this.E.Fault(code);};
      if(!previewRef(key,4096))fail('InvalidItem');
      if(!previewRef(id,4096))fail('InvalidId');
      if(!previewRef(stamp,64))fail('Stale');
      if(extra.length||!input||typeof input!=='object'||Array.isArray(input))fail('InvalidDraft');
      const draft={};
      for(const field of Reflect.ownKeys(input)){
        if(!['audience','subject','location'].includes(field))fail('InvalidDraft');
        const prop=Object.getOwnPropertyDescriptor(input,field);
        if(!prop?.enumerable||!Object.hasOwn(prop,'value'))fail('InvalidDraft');
        draft[field]=prop.value;
      }
      if(!Object.hasOwn(draft,'audience')||!['SendToNone','SendToAllAndSaveCopy','SendToChangedAndSaveCopy'].includes(draft.audience))fail('InvalidAudience');
      if(!Object.hasOwn(draft,'subject')&&!Object.hasOwn(draft,'location'))fail('InvalidDraft');
      // Тема при изменении обязательна и непуста; пустое место — явная очистка места у серии (grid138).
      for(const field of ['subject','location'])if(Object.hasOwn(draft,field)){
        const v=draft[field];
        if(typeof v!=='string'||v.length>255||(field==='subject'&&!v.trim())||/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.test(v))fail('InvalidDraft');
      }
      // Серия проверяет аргументы раньше барьера (контракт API: точные коды Fault), затем отказывает до meetCall.
      if(writeRestricted())throw betaReadOnlyError();
      return this.meetCall('orgMasterPreview',key,id,stamp,draft);
    },
    orgPreview:async(key,id,stamp,verb,draft,guard,...extra)=>{
      // Ветка только чтения отказывает до разбора аргументов: политика важнее формы входа и не вызывает геттеры.
      if(writeRestricted())throw betaReadOnlyError();
      // guard необязателен: контроллер и прежние вызовы допускают его отсутствие, null остаётся недопустимым.
      if(extra.length||!previewRef(key,4096)||!previewRef(id,4096)||!previewRef(stamp,64)||!organizerPreviewDraft(verb,draft,guard===undefined?{}:guard))
        throw new ExtensionUtils.ExtensionError('Недопустимые параметры предпросмотра встречи.');
      return this.meetCall('orgPreview',key,id,stamp,verb,draft,guard);
    },
    occPreview:async(key,id,draft,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!previewRef(key,4096)||!previewRef(id,4096)||!previewFields(draft,{
        date:s=>previewRef(s,10),change:v=>previewFields(v,previewTimeFields),audience:v=>['SendToNone','SendToAllAndSaveCopy'].includes(v),
      },{scope:v=>v===undefined||previewRef(v,10)}))throw new ExtensionUtils.ExtensionError('Недопустимые параметры предпросмотра вхождения.');
      return this.meetCall('occPreview',key,id,draft);
    },
    meetConfirm:async(token,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!previewRef(token,36))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
      return this.meetCall('confirm',token);
    },
    orgMasterRosterPreview:async(key,id,stamp,input)=>{
      if(writeRestricted()){
        const error=new ExtensionUtils.ExtensionError(BETA_READONLY);
        setEwsErrorCode(error,'BETA_READONLY');
        throw error;
      }
      return this.meetCall('orgMasterRosterPreview',key,id,stamp,input);
    },
    orgMasterConfirm:async(t,...extra)=>{
      // Токен предпросмотра — 36-символьный UUID из cal.getUUID().
      if(extra.length||typeof t!=='string'||!UUID_TOKEN.test(t))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
      if(writeRestricted()){
        const error=new ExtensionUtils.ExtensionError(BETA_READONLY);
        setEwsErrorCode(error,'BETA_READONLY');
        throw error;
      }
      return this.meetCall('orgMasterConfirm',t);
    },
    orgList:k=>this.meetCall('orgList',k),orgInspect:(k,id)=>this.meetCall('orgInspect',k,id),occCancelPreview:(k,id,d)=>this.meetCall('occCancelPreview',k,id,d),occRecover:(k,id,i,d)=>this.meetCall('occRecover',k,id,i,d),occPending:k=>this.meetCall('occPending',k),orgProposalPreview:(k,id)=>this.meetCall('orgProposalPreview',k,id),orgRecover:(k,id)=>this.meetCall('orgRecover',k,id),plannedCreate:(k,d,g)=>this.meetCall('previewPlanned',k,d,g),directorySearch:(k,q,source)=>{
      if(source!==undefined&&source!=='directory'&&source!=='contacts'){
        // Для Fault не нужен запуск API, даже если первый вызов пришёл до start().
        this.E??=makeEwsRuntime().Ews;
        throw new this.E.Fault('DirectoryScope');
      }
      return this.meetCall('directory',k,q,source);
    },roomLists:k=>this.meetCall('roomLists',k),roomSearch:(k,l)=>this.meetCall('rooms',k,l),
    availability:async(k,s,includeWorkingHours,...extra)=>{
      if(extra.length)throw new ExtensionUtils.ExtensionError('availability: переданы лишние аргументы.');
      if(includeWorkingHours!==undefined&&typeof includeWorkingHours!=='boolean')
        throw new ExtensionUtils.ExtensionError('includeWorkingHours должен быть true или false либо не указан.');
      return includeWorkingHours===true?this.meetCall('availability',k,s,true):this.meetCall('availability',k,s);
    },
    nativeDirectorySearch:async(k,id,q)=>{
      await this.ensure();
      const b=this.bindings.get(k);
      if(!b||b.dead||this.closed||!this.nativeBookSelected(k,id,q))return {items:[],complete:false};
      const r=await this.meetCall('directory',k,q);
      if(this.bindings.get(k)!==b||b.dead||this.closed||!this.nativeBookSelected(k,id,q))return {items:[],complete:false};
      return r.omitted?{...r,complete:false}:r;
    },
    personalList:(k,withCoverage)=>withCoverage===true?this.meetCall('personalList',k,true):this.meetCall('personalList',k),
    personalInspect:(k,id)=>this.meetCall('personalInspect',k,id),
    personalSubjectPreview:(key,id,expectedSubject,newSubject,revision)=>this.meetCall('personalSubjectPreview',key,id,expectedSubject,newSubject,revision),
    personalSubjectStage:async(key,id,expectedSubject,newSubject,revision,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||[key,id].some(v=>!previewRef(v,4096)||/[\s\x7f-\x9f]/u.test(v))||
        [expectedSubject,newSubject].some(v=>!previewRef(v,255,false)||/[\x7f-\x9f\u2028\u2029]/u.test(v))||
        !newSubject.trim()||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения темы.');
      return this.meetCall('personalSubjectStage',key,id,expectedSubject,newSubject,revision);
    },
    personalSubjectConfirm:async(token,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
      return this.meetCall('personalSubjectConfirm',token);
    },
    personalSubjectDiscard:async(token,...extra)=>{
      if(extra.length||!personalEditToken(token))return false;
      try{return this.meet?.personalSubjectDiscard(token)===true;}catch{return false;}
    },
    personalSubjectReconcile:async(key,id,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||[key,id].some(v=>!previewRef(v,4096)||/[\s\x7f-\x9f]/u.test(v)))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения темы.');
      return this.meetCall('personalSubjectReconcile',key,id);
    },
    personalLocationPreview:(key,id,expectedLocation,newLocation,revision)=>this.meetCall('personalLocationPreview',key,id,expectedLocation,newLocation,revision),
    personalLocationStage:async(key,id,expectedLocation,newLocation,revision,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!locationEditId(key)||!locationEditId(id)||
        [expectedLocation,newLocation].some(v=>!previewRef(v,255,false)||/[\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/u.test(v))||
        (newLocation!==''&&!newLocation.trim())||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения места.');
      return this.meetCall('personalLocationStage',key,id,expectedLocation,newLocation,revision);
    },
    personalLocationConfirm:async(token,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
      return this.meetCall('personalLocationConfirm',token);
    },
    personalLocationDiscard:async(token,...extra)=>{
      if(extra.length||!personalEditToken(token))return false;
      try{return (await this.meet?.personalLocationDiscard(token))===true;}catch{return false;}
    },
    personalLocationReconcile:async(key,id,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения места.');
      return this.meetCall('personalLocationReconcile',key,id);
    },
    personalTimePreview:async(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision,...extra)=>{
      if(extra.length||[key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision].some(v=>typeof v!=='string'))
        throw new ExtensionUtils.ExtensionError('Недопустимые параметры сверки времени.');
      return this.meetCall('personalTimePreview',key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision);
    },
    personalTimeStage:async(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!locationEditId(key)||!locationEditId(id)||
        !personalMinute(expectedStart,true)||!personalMinute(expectedEnd,true)||expectedStart.slice(0,16)>=expectedEnd.slice(0,16)||
        typeof zoneId!=='string'||zoneId.length>128||zoneId.endsWith(' ')||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zoneId)||
        !personalMinute(newStart,false)||!personalMinute(newEnd,false)||newStart>=newEnd||
        typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения времени.');
      return this.meetCall('personalTimeStage',key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision);
    },
    personalTimeConfirm:async(token,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!personalEditToken(token))throw new ExtensionUtils.ExtensionError('Недопустимый токен подтверждения.');
      return this.meetCall('personalTimeConfirm',token);
    },
    personalTimeDiscard:async(token,...extra)=>{
      if(extra.length||!personalEditToken(token))return false;
      try{return (await this.meet?.personalTimeDiscard(token))===true;}catch{return false;}
    },
    personalTimeReconcile:async(key,id,...extra)=>{
      if(writeRestricted())throw betaReadOnlyError();
      if(extra.length||!locationEditId(key)||!locationEditId(id))throw new ExtensionUtils.ExtensionError('Недопустимые параметры изменения времени.');
      return this.meetCall('personalTimeReconcile',key,id);
    },
    personalDeleteCheck:async(key,id,revision,...extra)=>{
      validatePersonalDeleteCheck(key,id,revision,...extra);
      return this.meetCall('personalDeleteCheck',key,id,revision);
    },
    personalDeleteStage:async(key,id,revision,...extra)=>{
      validatePersonalDeleteCheck(key,id,revision,...extra);
      return this.meetCall('personalDeleteStage',key,id,revision);
    },
    personalDeleteConfirm:async(token,...extra)=>{
      validatePersonalDeleteConfirm(token,...extra);
      return this.meetCall('personalDeleteConfirm',token);
    },
    personalDeleteDiscard:async(token,...extra)=>{
      if(extra.length||!personalEditToken(token))return false;
      try{return (await this.meet?.personalDeleteDiscard(token))===true;}catch{return false;}
    },
    personalDeletePending:async(key,...extra)=>{
      validatePersonalDeleteRecovery(1,key,...extra);
      return this.meetCall('personalDeletePending',key);
    },
    personalDeleteReconcile:async(key,id,...extra)=>{
      validatePersonalDeleteRecovery(2,key,id,...extra);
      return this.meetCall('personalDeleteReconcile',key,id);
    },
    personalDaysCheck:async(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision,...extra)=>{
      validatePersonalDaysCheck(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision,...extra);
      return this.meetCall('personalDaysCheck',key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision);
    },
    personalDaysStage:async(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision,...extra)=>{
      validatePersonalDaysCheck(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision,...extra);
      return this.meetCall('personalDaysStage',key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision);
    },
    personalDaysConfirm:async(token,...extra)=>{
      validatePersonalDaysConfirm(token,...extra);
      return this.meetCall('personalDaysConfirm',token);
    },
    personalDaysDiscard:(token,...extra)=>discardPersonalDays(this.meet,token,...extra),
    personalDaysReconcile:async(key,id,...extra)=>{
      validatePersonalDaysReconcile(key,id,...extra);
      return this.meetCall('personalDaysReconcile',key,id);
    },
    personalEditPending:async(key,...extra)=>{
      validatePersonalEditPending(key,...extra);
      return this.meetCall('personalEditPending',key);
    },
    personalItemPending:async(key,id,...extra)=>{
      validatePersonalItemPending(key,id,...extra);
      return this.meetCall('personalItemPending',key,id);
    },
    personalBusyCheck:async(key,id,expectedBusy,newBusy,revision,...extra)=>{
      validatePersonalBusyCheck(key,id,expectedBusy,newBusy,revision,...extra);
      return this.meetCall('personalBusyCheck',key,id,expectedBusy,newBusy,revision);
    },
    personalBusyStage:async(key,id,expectedBusy,newBusy,revision,...extra)=>{
      validatePersonalBusyCheck(key,id,expectedBusy,newBusy,revision,...extra);
      return this.meetCall('personalBusyStage',key,id,expectedBusy,newBusy,revision);
    },
    personalBusyConfirm:async(token,...extra)=>{
      validatePersonalBusyConfirm(token,...extra);
      return this.meetCall('personalBusyConfirm',token);
    },
    personalBusyDiscard:(token,...extra)=>discardPersonalBusy(this.meet,token,...extra),
    personalBusyReconcile:async(key,id,...extra)=>{
      validatePersonalBusyReconcile(key,id,...extra);
      return this.meetCall('personalBusyReconcile',key,id);
    },
    personalReminderCheck:async(key,id,expectedReminder,newReminder,revision,...extra)=>{
      validatePersonalReminderCheck(key,id,expectedReminder,newReminder,revision,...extra);
      return this.meetCall('personalReminderCheck',key,id,expectedReminder,newReminder,revision);
    },
    personalReminderStage:async(key,id,expectedReminder,newReminder,revision,...extra)=>{
      validatePersonalReminderCheck(key,id,expectedReminder,newReminder,revision,...extra);
      return this.meetCall('personalReminderStage',key,id,expectedReminder,newReminder,revision);
    },
    personalReminderConfirm:async(token,...extra)=>{
      validatePersonalReminderConfirm(token,...extra);
      return this.meetCall('personalReminderConfirm',token);
    },
    personalReminderDiscard:(token,...extra)=>discardPersonalReminder(this.meet,token,...extra),
    personalReminderReconcile:async(key,id,...extra)=>{
      validatePersonalReminderReconcile(key,id,...extra);
      return this.meetCall('personalReminderReconcile',key,id);
    },
    personalSensitivityCheck:async(key,id,expectedSensitivity,newSensitivity,revision,...extra)=>{
      validatePersonalSensitivityCheck(key,id,expectedSensitivity,newSensitivity,revision,...extra);
      return this.meetCall('personalSensitivityCheck',key,id,expectedSensitivity,newSensitivity,revision);
    },
    personalSensitivityStage:async(key,id,expectedSensitivity,newSensitivity,revision,...extra)=>{
      validatePersonalSensitivityCheck(key,id,expectedSensitivity,newSensitivity,revision,...extra);
      return this.meetCall('personalSensitivityStage',key,id,expectedSensitivity,newSensitivity,revision);
    },
    personalSensitivityConfirm:async(token,...extra)=>{
      validatePersonalSensitivityConfirm(token,...extra);
      return this.meetCall('personalSensitivityConfirm',token);
    },
    personalSensitivityDiscard:(token,...extra)=>discardPersonalSensitivity(this.meet,token,...extra),
    personalSensitivityReconcile:async(key,id,...extra)=>{
      validatePersonalSensitivityReconcile(key,id,...extra);
      return this.meetCall('personalSensitivityReconcile',key,id);
    },
    personalCategoriesCheck:async(key,id,expectedCategories,newCategories,revision,...extra)=>{
      validatePersonalCategoriesCheck(key,id,expectedCategories,newCategories,revision,...extra);
      return this.meetCall('personalCategoriesCheck',key,id,expectedCategories,newCategories,revision);
    },
    personalCategoriesStage:async(key,id,expectedCategories,newCategories,revision,...extra)=>{
      validatePersonalCategoriesCheck(key,id,expectedCategories,newCategories,revision,...extra);
      return this.meetCall('personalCategoriesStage',key,id,expectedCategories,newCategories,revision);
    },
    personalCategoriesConfirm:async(token,...extra)=>{
      validatePersonalCategoriesConfirm(token,...extra);
      return this.meetCall('personalCategoriesConfirm',token);
    },
    personalCategoriesDiscard:(token,...extra)=>discardPersonalCategories(this.meet,token,...extra),
    personalCategoriesReconcile:async(key,id,...extra)=>{
      validatePersonalCategoriesReconcile(key,id,...extra);
      return this.meetCall('personalCategoriesReconcile',key,id);
    },
    personalDetailsCheck:async(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision,...extra)=>{
      validatePersonalDetailsCheck(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision,...extra);
      return this.meetCall('personalDetailsCheck',key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision);
    },
    personalDetailsStage:async(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision,...extra)=>{
      validatePersonalDetailsCheck(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision,...extra);
      return this.meetCall('personalDetailsStage',key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision);
    },
    personalDetailsConfirm:async(token,...extra)=>{
      validatePersonalDetailsConfirm(token,...extra);
      return this.meetCall('personalDetailsConfirm',token);
    },
    personalDetailsDiscard:(token,...extra)=>discardPersonalDetails(this.meet,token,...extra),
    personalDetailsReconcile:async(key,id,...extra)=>{
      validatePersonalDetailsReconcile(key,id,...extra);
      return this.meetCall('personalDetailsReconcile',key,id);
    },
    personalDescriptionCheck:async(key,id,expectedDescription,newDescription,revision,...extra)=>{
      validatePersonalDescriptionCheck(key,id,expectedDescription,newDescription,revision,...extra);
      return this.meetCall('personalDescriptionCheck',key,id,expectedDescription,newDescription,revision);
    },
    personalDescriptionStage:async(key,id,expectedDescription,newDescription,revision,...extra)=>{
      validatePersonalDescriptionCheck(key,id,expectedDescription,newDescription,revision,...extra);
      return this.meetCall('personalDescriptionStage',key,id,expectedDescription,newDescription,revision);
    },
    personalDescriptionDiscard:(token,...extra)=>discardPersonalDescription(this.meet,token,...extra),
    personalScheduleCheck:async(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                newSubject,newLocation,newStart,newEnd,revision,...extra)=>{
      const args=[key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,newSubject,newLocation,newStart,newEnd,revision];
      validatePersonalScheduleCheck(...args,...extra);
      return this.meetCall('personalScheduleCheck',...args);
    },
    personalSchedulePairCheck:async(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                    newSubject,newLocation,newStart,newEnd,revision,...extra)=>{
      const args=[key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,newSubject,newLocation,newStart,newEnd,revision];
      validatePersonalSchedulePairCheck(...args,...extra);
      return this.meetCall('personalSchedulePairCheck',...args);
    },
    personalSchedulePairStage:async(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                    newSubject,newLocation,newStart,newEnd,revision,...extra)=>{
      const args=[key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,newSubject,newLocation,newStart,newEnd,revision];
      validatePersonalSchedulePairCheck(...args,...extra);
      return this.meetCall('personalSchedulePairStage',...args);
    },
    personalSchedulePairConfirm:async(token,...extra)=>{
      validatePersonalScheduleConfirm(token,...extra);
      return this.meetCall('personalSchedulePairConfirm',token);
    },
    personalSchedulePairDiscard:(token,...extra)=>discardPersonalSchedulePair(this.meet,token,...extra),
    personalSchedulePairReconcile:async(key,id,...extra)=>{
      validatePersonalScheduleReconcile(key,id,...extra);
      return this.meetCall('personalSchedulePairReconcile',key,id);
    },
    personalScheduleStage:async(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                newSubject,newLocation,newStart,newEnd,revision,...extra)=>{
      const args=[key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,newSubject,newLocation,newStart,newEnd,revision];
      validatePersonalScheduleCheck(...args,...extra);
      return this.meetCall('personalScheduleStage',...args);
    },
    personalScheduleConfirm:async(token,...extra)=>{
      validatePersonalScheduleConfirm(token,...extra);
      return this.meetCall('personalScheduleConfirm',token);
    },
    personalScheduleDiscard:(token,...extra)=>discardPersonalSchedule(this.meet,token,...extra),
    personalScheduleReconcile:async(key,id,...extra)=>{
      validatePersonalScheduleReconcile(key,id,...extra);
      return this.meetCall('personalScheduleReconcile',key,id);
    },
    start:async()=>this.ensure(),inspect:async()=>{await this.ensure();return this.inspectCalendars();},clearCache:async k=>{await this.ensure();await this.clearCache(k);},localInventory:async()=>{await this.ensure();return this.localInventory();},forgetLocal:async(k,o)=>{await this.ensure();return this.forgetLocal(k,o);},forgetOrphan:async(n,o)=>{await this.ensure();return this.forgetOrphan(n,o);},meetContext:async t=>{await this.ensure();const c=this.uiContexts.get(t);this.uiContexts.delete(t);return c&&c.until>Date.now()?c:null;},meetList:(k,withCoverage)=>withCoverage===true?this.meetCall('list',k,true):this.meetCall('list',k),meetInspect:(k,s)=>this.meetCall('inspectInvitation',k,s),meetMail:(a,id)=>this.meetCall('mailSource',a,id),meetProposalMail:(a,id)=>this.meetCall('proposalMail',a,id),personalCreate:(k,d)=>this.meetCall('previewPersonal',k,d),meetCreate:(k,d)=>this.meetCall('previewCreate',k,d),meetReply:(k,s,a,p,c)=>this.meetCall('previewReply',k,s,a,p,c),configure:async(...a)=>{await this.ensure();await this.configure(...a);},refresh:(k,mode)=>this.refresh(k,mode),signIn:async k=>{await this.ensure();const b=this.bindings.get(k);if(b?.auth==='basic'&&await this.prompt(b,true))await this.syncFor(k,true);}}};}
  nativeBookSelected(key,id,q){const b=this.bindings.get(key);if(!b||id!=='ews-gal-'+b.hash||typeof q!=='string')return false;try{const w=win(),tm=w.document.getElementById('tabmail'),tb=tm.currentTabInfo,br=tb?.browser||tm.selectedBrowser;if(br?.currentURI?.spec?.split(/[?#]/)[0]!=='about:addressbook')return false;const doc=br.contentDocument,tree=doc?.getElementById('books'),term=doc?.getElementById('searchInput');return tree?.getRowAtIndex(tree.selectedIndex)?.dataset?.uid===id&&term?.value?.trim()===q.trim();}catch{return false;}}
  // orgMasterRosterPreview закрыт на публичном входе: он читает EWS и сохраняет токен в памяти, а запись делает confirm.
  async meetCall(method,...args){
    if(method==='personalDaysDiscard')return discardPersonalDays(this.meet,...args);
    const daysConfirm=method==='personalDaysConfirm';
    const daysReview=method==='personalDaysCheck'||method==='personalDaysStage'||method==='personalDaysReconcile';
    if(daysConfirm)validatePersonalDaysConfirm(...args);
    else if(method==='personalDaysReconcile')validatePersonalDaysReconcile(...args);
    else if(daysReview)validatePersonalDaysCheck(...args);
    const deleteRecovery=method==='personalDeletePending'||method==='personalDeleteReconcile';
    const deleteReview=deleteRecovery||method==='personalDeleteCheck'||method==='personalDeleteStage';
    const deleteConfirm=method==='personalDeleteConfirm';
    if(deleteConfirm)validatePersonalDeleteConfirm(...args);
    else if(deleteRecovery)validatePersonalDeleteRecovery(method==='personalDeletePending'?1:2,...args);
    else if(deleteReview)validatePersonalDeleteCheck(...args);
    const editPending=method==='personalEditPending';
    if(editPending)validatePersonalEditPending(...args);
    const itemPending=method==='personalItemPending';
    if(itemPending)validatePersonalItemPending(...args);
    if(method==='personalBusyDiscard')return discardPersonalBusy(this.meet,...args);
    const busyConfirm=method==='personalBusyConfirm';
    const busyReview=method==='personalBusyCheck'||method==='personalBusyStage'||method==='personalBusyReconcile';
    if(busyConfirm)validatePersonalBusyConfirm(...args);
    else if(method==='personalBusyReconcile')validatePersonalBusyReconcile(...args);
    else if(busyReview)validatePersonalBusyCheck(...args);
    if(method==='personalReminderDiscard')return discardPersonalReminder(this.meet,...args);
    const reminderConfirm=method==='personalReminderConfirm';
    const reminderReview=method==='personalReminderCheck'||method==='personalReminderStage'||method==='personalReminderReconcile';
    if(reminderConfirm)validatePersonalReminderConfirm(...args);
    else if(method==='personalReminderReconcile')validatePersonalReminderReconcile(...args);
    else if(reminderReview)validatePersonalReminderCheck(...args);
    if(method==='personalSensitivityDiscard')return discardPersonalSensitivity(this.meet,...args);
    const sensitivityConfirm=method==='personalSensitivityConfirm';
    const sensitivityReview=method==='personalSensitivityCheck'||method==='personalSensitivityStage'||method==='personalSensitivityReconcile';
    if(sensitivityConfirm)validatePersonalSensitivityConfirm(...args);
    else if(method==='personalSensitivityReconcile')validatePersonalSensitivityReconcile(...args);
    else if(sensitivityReview)validatePersonalSensitivityCheck(...args);
    if(method==='personalCategoriesDiscard')return discardPersonalCategories(this.meet,...args);
    const categoriesConfirm=method==='personalCategoriesConfirm';
    const categoriesReview=method==='personalCategoriesCheck'||method==='personalCategoriesStage'||method==='personalCategoriesReconcile';
    if(categoriesConfirm)validatePersonalCategoriesConfirm(...args);
    else if(method==='personalCategoriesReconcile')validatePersonalCategoriesReconcile(...args);
    else if(categoriesReview)validatePersonalCategoriesCheck(...args);
    if(method==='personalDetailsDiscard')return discardPersonalDetails(this.meet,...args);
    const detailsConfirm=method==='personalDetailsConfirm';
    const detailsReview=method==='personalDetailsCheck'||method==='personalDetailsStage'||method==='personalDetailsReconcile';
    if(detailsConfirm)validatePersonalDetailsConfirm(...args);
    else if(method==='personalDetailsReconcile')validatePersonalDetailsReconcile(...args);
    else if(detailsReview)validatePersonalDetailsCheck(...args);
    if(method==='personalDescriptionDiscard')return discardPersonalDescription(this.meet,...args);
    const descriptionReview=method==='personalDescriptionCheck'||method==='personalDescriptionStage';
    if(descriptionReview)validatePersonalDescriptionCheck(...args);
    if(method==='personalScheduleDiscard')return discardPersonalSchedule(this.meet,...args);
    if(method==='personalSchedulePairDiscard')return discardPersonalSchedulePair(this.meet,...args);
    const scheduleConfirm=method==='personalScheduleConfirm'||method==='personalSchedulePairConfirm';
    const scheduleReconcile=method==='personalScheduleReconcile'||method==='personalSchedulePairReconcile';
    const scheduleReview=method==='personalScheduleCheck'||method==='personalSchedulePairCheck'||method==='personalSchedulePairStage'||method==='personalScheduleStage'||scheduleReconcile;
    if(scheduleConfirm)validatePersonalScheduleConfirm(...args);
    else if(scheduleReconcile)validatePersonalScheduleReconcile(...args);
    else if(method==='personalSchedulePairCheck'||method==='personalSchedulePairStage')validatePersonalSchedulePairCheck(...args);
    else if(scheduleReview)validatePersonalScheduleCheck(...args);
    else if(typeof method!=='string'||method.startsWith('personalSchedule'))throw new ExtensionUtils.ExtensionError('Недопустимый метод расписания.');
    const personalReview=deleteReview||daysReview||editPending||itemPending||busyReview||reminderReview||sensitivityReview||categoriesReview||detailsReview||descriptionReview||scheduleReview;
    const masterConfirm=method==='orgMasterConfirm';if(masterConfirm)method='confirm';
    try{await this.ensure();}catch(e){
      if(scheduleConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения расписания личного события.');
      if(deleteConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение удаления личного события.');
      if(daysConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения дат личного события.');
      if(busyConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения занятости личного события.');
      if(reminderConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения напоминания личного события.');
      if(sensitivityConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения конфиденциальности личного события.');
      if(categoriesConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения категорий личного события.');
      if(detailsConfirm)throw new ExtensionUtils.ExtensionError('Не удалось подготовить подтверждение изменения темы и места личного события.');
      if(!personalReview)throw e;
      throw new ExtensionUtils.ExtensionError('Не удалось подготовить просмотр личного события.');
    }
    if(writeRestricted()&&['previewCreate','previewPlanned','previewPersonal','previewReply','orgPreview','orgMasterPreview','orgProposalPreview','proposalMail','occPreview','occCancelPreview','confirm'].includes(method)){
    const error=new ExtensionUtils.ExtensionError(BETA_READONLY);
    setEwsErrorCode(error,'BETA_READONLY');
    throw error;
  }
    const personalConfirm=method==='personalSubjectConfirm'||method==='personalLocationConfirm'||method==='personalTimeConfirm'||deleteConfirm||daysConfirm||busyConfirm||reminderConfirm||sensitivityConfirm||categoriesConfirm||detailsConfirm||scheduleConfirm;
    const personalEdit=personalConfirm||method==='personalSubjectStage'||method==='personalSubjectReconcile'||method==='personalLocationStage'||method==='personalLocationReconcile'||method==='personalTimeStage'||method==='personalTimeReconcile'||personalReview;
    if(personalEdit&&writeRestricted())throw betaReadOnlyError();
    if(['previewPersonal','previewCreate','previewPlanned'].includes(method)&&
       ['RelativeMonthly','AbsoluteYearly','RelativeYearly'].includes(args[1]?.recurrence?.type)&&
       lockedSpec(this,this.bindings?.get(args[0]),'operations')?.cfg.series!==true)
      throw new ExtensionUtils.ExtensionError('Это правило повторения пока доступно только при локальной проверке.');
    try{return await this.meet[method](...args);}catch(e){if(!masterConfirm&&!personalConfirm){if(!personalEdit&&typeof e.code!=='string')Services.console.logStringMessage('EWS: '+method+' — '+(e.name||'Error'));if(['HTTP429','HTTP503','ErrorServerBusy'].includes(e?.code)){const b=this.bindings.get(args[0]);if(b)b.backoff=Date.now()+Math.min(86400000,Math.max(15000,Number(e.delay)||60000));}}
    const msg={AllDayUnsupported:'Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.',
      RosterInvalid:'Не удалось однозначно определить состав. Откройте встречу заново.',RosterEmpty:'Нельзя удалить последнего участника или ресурс. Для прекращения встречи используйте отмену для всех.',RosterLimit:'Укажите от 1 до 100 адресатов, не включая организатора.',RosterResourceRole:'Нельзя превратить существующего сотрудника в ресурс или ресурс в сотрудника.',RosterRoleSwap:'Нельзя в одной отправке менять роли участников одновременно в обоих направлениях. Разделите изменения и проверьте каждую рассылку.',NotOrganizer:'Эту команду может выполнить только организатор в своём основном календаре.',OrganizerRights:'Нет права на операцию либо Exchange не дал полный проверяемый список получателей.',OrganizerSeries:'Это серия или отдельное вхождение серии. Изменения не отправлены.',OrganizerAllDay:'Изменения встреч на весь день пока не поддерживаются.',NotSeries:'Мастер серии не найден или не является мастером. Просмотр невозможен, ничего не отправлено.',SeriesCancelled:'Серия отменена организатором. Просмотр и изменения недоступны.',NotSentMeeting:'Это не активная отправленная встреча организатора.',NoChange:'Нет изменений для отправки.',NothingPending:'Для этой встречи нет неподтверждённой операции.',CancelUnverifiedMissing:'Исходная встреча больше не активна, но результат рассылки отмены не подтверждён. Повторной рассылки не будет. Проверьте сообщение в «Отправленных» Exchange.',OrganizerUncertain:'Результат операции пока не подтверждён. Повторной рассылки не будет. Используйте «Проверить без повторной отправки» и сверьтесь с календарём и отправленными сообщениями в Exchange.',ErrorStaleObject:'Сервер уже изменил эту версию встречи. Откройте её заново.',ErrorInvalidChangeKey:'Версия встречи устарела. Откройте её заново.',SlotChanged:'Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.',HTTP429:'Exchange ограничил частоту запросов. Повторите позже.',HTTP503:'Exchange временно недоступен. Повторите позже.',DirectoryQuery:'Для поиска в адресной книге введите от 2 до 128 символов имени или адреса, без шаблонов.',PlannerRange:'Проверьте границы рабочего дня, шаг 15 минут и длительность встречи (до 8 часов).',PlannerLimit:'Можно проверить до 30 адресов вместе с организатором и ресурсами.',AvailabilityIncomplete:'Exchange вернул неполное расписание. Свободное время не подтверждено.',RoomListExpired:'Обновите список переговорных и выберите группу заново.',Unavailable:'Календарь недоступен или Thunderbird работает без сети.',Authentication:'Сначала войдите в EWS через настройки дополнения.',WrongPrincipal:'Авторизация принадлежит другому ящику. Отправка запрещена.',IdentityChanged:'Изменилась почтовая учётная запись. Откройте встречу заново.',WrongFolder:'Приглашение находится не в папке выбранного владельца.',NotManaged:'У этого письма нет подходящего корпоративного ящика.',RequestMissing:'Приглашение не найдено во «Входящих» или в календаре выбранного ящика. Проверьте его в Exchange.',NotInvitation:'Это не поддерживаемое приглашение, адресованное выбранному ящику.',InvalidMessageId:'У письма нет однозначного Message-ID.',SeriesUnsupported:'Ответы на серии и отдельные экземпляры пока не поддерживаются.',Ambiguous:'Совпадение неоднозначно. Ответ не отправлен.',Stale:'Организатор или Exchange изменил встречу. Откройте её заново.',NoReply:'Этот ответ не разрешён сервером.',NotProposal:'Это письмо не является ответом участника на встречу: в нём нет связанного элемента календаря.',NoProposal:'В этом ответе участника нет предложенного времени — принимать нечего. Ответ не отправлен.',NotProposable:'Exchange не разрешает предлагать другое время для этой встречи (нет возможности ProposeNewTime). Ответ не отправлен.',ProposeAllDay:'Для встречи на весь день предложить другое время нельзя. Отправьте ответ без предложения.',InvalidProposal:'Проверьте предложенное время: начало и окончание в пределах 30 суток, окончание позже начала, комментарий не длиннее 1024 символов.',InvalidComment:'Комментарий к ответу — до 1024 символов, без служебных символов и незавершённых символов Unicode.',CommentConflict:'Текст комментария задаётся в одном месте: либо в блоке «Предложить другое время», либо в поле комментария к ответу. Отправка не выполнялась.',AlreadyReplied:'Ответ уже применён в Exchange — повторная отправка не нужна и не выполнялась. Откройте приглашение заново, чтобы увидеть текущее состояние.',Uncertain:'Сервер мог принять отправку. Автоповтора нет. Проверьте календарь и «Отправленные» в Exchange, не создавайте дубликат.',PreviewExpired:'Подтверждение уже использовано или истекло. Откройте предпросмотр заново.',InvalidDraft:'Проверьте тему и текст встречи.',InvalidDate:'Проверьте начало и окончание встречи.',InvalidAllDay:'Для события на весь день начало и конец должны быть в полночь, длительность — целое число суток.',InvalidReminder:'Напоминание задаётся целым числом минут от 0 до 20160.',InvalidBusy:'Выберите занятость: свободен, под вопросом, занят или отсутствую.',InvalidSensitivity:'Выберите видимость: обычная, личная, приватная или конфиденциальная.',InvalidCategories:'Категорий не больше 20, каждая непустая, не длиннее 255 символов и без повторов.',InvalidAddress:'Укажите от 1 до 100 почтовых адресов участников.',DuplicateAddress:'Организатор или один из участников указан дважды.',JournalInvalid:'Локальный журнал повреждён. Отправка заблокирована.',JournalFull:'Локальный журнал заполнен. Отправка заблокирована.',JournalWrite:'Сбой при работе с журналом отправки. Отправка не выполнялась; повторите операцию.',ServerBusy:'Exchange временно ограничил запросы.',ErrorAccessDenied:'Exchange отказал в доступе. Отправка не подтверждена.',ErrorIrresolvableConflict:'Версия приглашения изменилась. Откройте его заново.'};
    if(masterConfirm||personalEdit){
      if(personalConfirm&&this.meet?.isPersonalEditOccupied?.(e)===true){
        const error=new ExtensionUtils.ExtensionError('Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.');
        setEwsErrorCode(error,'PersonalEditOccupied');
        throw error;
      }
      // Текст, имя и произвольный код ошибки могут содержать токен.
      const code=e?.code;
      const known=typeof code==='string'&&code!==args[0]&&Object.hasOwn(msg,code);
      const error=new ExtensionUtils.ExtensionError(known?msg[code]:'Не удалось выполнить операцию EWS: неизвестная ошибка');
      if(known)setEwsErrorCode(error,code);
      throw error;
    }
    if(e?.code==='InvalidDraft'&&Object.hasOwn(outgoingAttachmentMessages,e.attachmentCode)){
      const error=new ExtensionUtils.ExtensionError(outgoingAttachmentMessages[e.attachmentCode]);
      setEwsErrorCode(error,e.attachmentCode);
      throw error;
    }
    const code=e?.code;
    const known=typeof code==='string'&&Object.hasOwn(msg,code);
    const error=new ExtensionUtils.ExtensionError(known?msg[code]:'Не удалось выполнить операцию EWS: '+(/^[A-Za-z0-9]{1,72}$/.test(code||'')?code:'неизвестная ошибка'));
    // Предпросмотр состава уже передаёт специализированные коды вне карты сообщений.
    if(code!==args[0]&&(known||(method==='orgMasterRosterPreview'&&typeof code==='string')))setEwsErrorCode(error,code);
    throw error;}}
  ensure(){if(!this.initPromise)this.initPromise=this.init().catch(e=>{console.error('EWS Reader: startup failed',e.name,e.message);throw e;});return this.initPromise;}
  async init(){this.closed=false;const urlGlobal=Cu.Sandbox(Services.scriptSecurityManager.createNullPrincipal({}),{wantGlobalProperties:['URL'],sandboxName:'EWS URL parser only'});const sb=makeEwsRuntime(urlGlobal.URL);this.E=sb.Ews;this.cacheSync=sb.cacheSync;
    this.preset=this.E.config(await this.extension.readJSON('site.json'));
    this.bindings=new Map();this.cacheQueues=new Map();this.secrets=new Map();this.asked=new Set();this.viewError='';this.promptChain=Promise.resolve();this.cacheDir=PathUtils.join(PathUtils.profileDir,'ews-calendar-reader');
    await IOUtils.makeDirectory(this.cacheDir,{permissions:0o700,ignoreExisting:true});
    this.meet=new sb.OccurrenceController({binding:k=>this.bindings.get(k),offline:()=>this.closed||Services.io.offline,ownerStillMatches:b=>{const cfg=this.getConfig();return Array.from(MailServices.accounts.accounts).some(a=>{try{return this.target(a,cfg)?.key===b.key;}catch{return false;}});},forAccount:k=>{const a=Array.from(MailServices.accounts.accounts).find(x=>x.key===k);if(!a)return null;return this.bindings.get(this.target(a,this.getConfig())?.key);},hash:digest,uuid:()=>cal.getUUID(),parser:()=>new (win().DOMParser)(),credentials:async b=>{if(b.auth!=='basic')return null;const auth=await this.saved(b);if(!auth)throw new this.E.Fault('Authentication');return auth;},call:(b,a,op,xml)=>this.call(b,a,op,xml),refresh:k=>{const b=this.bindings.get(k);if(!b)return;const next=()=>{if(this.bindings.get(k)===b&&!b.dead)return this.syncFor(k,true);};if(b.running)b.running.then(next,next).catch(()=>{});else Promise.resolve().then(next).catch(()=>{});},readJournal:b=>this.readJournal(b),saveJournal:(b,e)=>this.saveJournal(b,e)});live=this;
    cal.manager.registerCalendarProvider(TYPE,ReaderCalendar);this.started=true;
    this.uiContexts=new Map();this.windowMenus=new Map();this.menuId=this.extension.id+'-meetings';
    ExtensionSupport.registerWindowListener(this.menuId,{chromeURLs:['chrome://messenger/content/messenger.xhtml'],onLoadWindow:w=>this.addMeetingMenus(w),onUnloadWindow:w=>this.removeMeetingMenus(w)});
    this.obs={observe:(_,topic,name)=>{
      if(topic==='network:offline-status-changed'||policyNames.includes(name)||name===POLICY){
        accessEpoch.set(this,(accessEpoch.get(this)||0)+1);
        for(const entry of sharedOwners.get(this)||[])entry.check(true);
        for(const fire of this.bindingObservers||[])fire.async().catch(()=>{});
        if(policyNames.includes(name))return;
      }
      this.schedule(topic==='network:offline-status-changed');
    }};
    this.prefs=['mail.account.','mail.accountmanager.','mail.identity.','mail.server.',LOCAL,POLICY,...policyNames];for(const k of this.prefs)Services.prefs.addObserver(k,this.obs);Services.obs.addObserver(this.obs,'network:offline-status-changed');Services.obs.addObserver(this.obs,'mail-startup-done');this.reconcile();
  }
  addMeetingMenus(w){if(this.closed||this.windowMenus.has(w))return;
    const clean=[];this.windowMenus.set(w,clean);const info=(kind)=>{try{if(kind==='create'){const selected=w.getSelectedCalendar?.();const b=this.bindings.get(selected?.uri?.spec);if(!b)return null;const view=w.currentView?.(),picked=view?.selectedDateTime,date=picked&&!picked.isDate?picked:(view?.selectedDay?cal.dtz.getDefaultStartDate(view.selectedDay):null);return {kind,key:b.key,start:date&&!date.isDate?date.nativeTime/1000:null};}const selection=w.currentView?.()?.getSelectedItems?.()||[];if(selection.length!==1)return null;const event=selection[0],b=this.bindings.get(event.calendar?.uri?.spec),id=event.id?.startsWith('ews:')?event.id.slice(4):null;if(!b||!id||!(kind==='manage'?this.meet.ownCandidates(b.key):this.meet.list(b.key)).some(x=>x.id===id))return null;return {kind,key:b.key,id};}catch{return null;}};
    const open=c=>{if(!c)return;for(const [k,v] of this.uiContexts)if(v.until<Date.now())this.uiContexts.delete(k);const token=cal.getUUID();this.uiContexts.set(token,{...c,until:Date.now()+5*60000});w.document.getElementById('tabmail').openTab('contentTab',{url:this.extension.baseURI.resolve('meetings.html')+'#ctx-'+token,duplicate:true,triggeringPrincipal:this.extension.principal});};
    const actions=new Map([['calendar_new_event_command','create'],['calendar_new_event_context_command','create'],['calendar_modify_event_command','manage'],['calendar_delete_event_command','cancel']]);
    const route=n=>{if(!actions.has(n)||w.document.getElementById('tabmail')?.currentTabInfo?.mode.name!=='calendar')return null;const action=actions.get(n),c=info(action==='create'?'create':'manage');return c&&action==='cancel'?{...c,focus:'cancel'}:c;};const ctrl={supportsCommand:n=>!!route(n),isCommandEnabled:n=>!Services.io.offline&&!!route(n),doCommand:n=>{if(!Services.io.offline)open(route(n));},onEvent:()=>{}};w.controllers.insertControllerAt(0,ctrl);clean.push(()=>w.controllers.removeController(ctrl));
    const itemMenu=w.document.getElementById('calendar-item-context-menu');if(itemMenu){const update=e=>{if(e.target===itemMenu){w.goUpdateCommand?.('calendar_modify_event_command');w.goUpdateCommand?.('calendar_delete_event_command');}};itemMenu.addEventListener('popupshowing',update);clean.push(()=>itemMenu.removeEventListener('popupshowing',update));}
    for(const [menu,kind,title] of [['calendar-view-context-menu','create','Создать встречу через Exchange…'],['calendar-item-context-menu','reply','Ответить на приглашение через Exchange…'],['calendar-item-context-menu','manage','Управление встречей Exchange…']]){const parent=w.document.getElementById(menu);if(!parent)continue;const control=w.document.createXULElement('menuitem');control.id='ews-calendar-'+kind+'-command';control.setAttribute('label',title);control.hidden=true;parent.prepend(control);const show=event=>{if(event.target===parent)control.hidden=!info(kind);};parent.addEventListener('popupshowing',show);const command=()=>open(info(kind));control.addEventListener('command',command);clean.push(()=>{parent.removeEventListener('popupshowing',show);control.removeEventListener('command',command);control.remove();});}}
  removeMeetingMenus(w){for(const dispose of this.windowMenus?.get(w)||[])dispose();this.windowMenus?.delete(w);}
  getConfig(){const p=Services.prefs.getStringPref(POLICY,''),o=Services.prefs.getStringPref(LOCAL,'');this.managed=!!p||!!this.preset.endpoint;this.viewError='';try{return this.E.config(p?JSON.parse(p):this.preset.endpoint?this.preset:o?JSON.parse(o):{});}catch{this.viewError='Некорректная конфигурация организации; синхронизация остановлена.';return this.E.config({});}}
  async configure(endpoint,domains,auth){this.getConfig();if(this.managed)throw Error('Настройки заданы организацией.');let cfg;try{cfg=this.E.config({endpoint,domains,auth});}catch{throw Error('Укажите HTTPS-адрес без логина, пароля и параметров и точные почтовые домены.');}Services.prefs.setStringPref(LOCAL,JSON.stringify(cfg));this.reconcile();}
  schedule(force){this.wake=this.wake||force;if(this.timer||this.closed)return;this.timer=setTimeout(()=>{this.timer=null;const f=this.wake;this.wake=false;try{this.reconcile(f);}catch(e){this.viewError='Не удалось сверить учётные записи';console.error('EWS Reader: account reconciliation failed',e.name);}},350);}
  target(a,cfg){const server=a.incomingServer,email=this.E.mail(a.defaultIdentity?.email);if(!server||!email||this.viewError||!['imap','pop3','ews','exchange'].includes(server.type))return null;
    let url=cfg.endpoint,auth=cfg.auth;if(url){if(!cfg.domains.includes(email.split('@')[1]))return null;}else{if(!['ews','exchange'].includes(server.type))return null;try{url=this.E.endpoint(server.getStringValue('ews_url'));const host=new (win().URL)(url).hostname.toLowerCase();if(host!==String(server.hostName).toLowerCase())return null;}catch{return null;}auth='system';}
    const hash=digest(url+'\n'+email),key='ews-reader://mailbox/'+hash;return {key,hash,url,auth,email,account:a.key,identity:a.defaultIdentity.key};}
  reconcile(force=false){if(this.closed)return;this.cleanupStoppedRefresh();if(!Services.wm.getMostRecentWindow('mail:3pane')){this.schedule(false);return;}const cfg=this.cfg=this.getConfig(),all=Array.from(MailServices.accounts.accounts),exists=new Set(all.map(a=>a.key)),wanted=new Map(),byAccount=new Map();
    for(const a of all){let target;try{target=this.target(a,cfg);}catch{continue;}if(!target)continue;byAccount.set(a.key,target.key);let group=wanted.get(target.key);if(!group){group={...target,accounts:[]};wanted.set(target.key,group);}group.accounts.push(target.account);}
    const previous=new Map();for(const obj of cal.manager.getCalendars()){if(obj.type===TYPE&&obj.uri?.spec?.startsWith('ews-reader://mailbox/'))previous.set(obj.uri.spec,obj);}
    for(const [key,obj] of previous){if(wanted.has(key))continue;this.detach(key,obj);const keys=String(obj.getProperty('ews.reader.accounts')||'').split(',').filter(Boolean);
      if(keys.length&&keys.every(k=>!exists.has(k)||(byAccount.has(k)&&byAccount.get(k)!==key))){cal.manager.unregisterCalendar(obj);
        if(typeof this.meet?.revokePreviews==='function')this.meet.revokePreviews(key);
        const h=key.split('/').pop();if(/^[0-9a-f]{64}$/.test(h))this.queueCache(h,()=>this.bindings.has(key)?null:IOUtils.remove(PathUtils.join(this.cacheDir,h+'.json'),{ignoreAbsent:true})).catch(()=>{});/* journal kept: explicit forgetLocal only */}
    }
    for(const [key,w] of wanted){let obj=previous.get(key),isNew=!obj;
      if(isNew){obj=cal.manager.createCalendar(TYPE,Services.io.newURI(key));if(!obj)continue;obj.id=cal.getUUID();obj.name='Рабочий календарь — '+w.email;obj.setProperty('refreshInterval',15);}
      if(obj.getProperty('imip.identity.key')!==w.identity)obj.setProperty('imip.identity.key',w.identity);
      const owners=w.accounts.join(',');if(obj.getProperty('ews.reader.accounts')!==owners)obj.setProperty('ews.reader.accounts',owners);
      const c=obj.wrappedJSObject||obj;let b=this.bindings.get(key);if(b&&b.auth!==w.auth){this.detach(key,obj);b=null;}
      if(!b){b={...w,c,co:obj,rows:[],last:0,freshSync:true,status:'Подключение…',ready:false,dead:false,backoff:0};this.bindings.set(key,b);b.starting=this.restore(b);}
      else{b.co=obj;b.c=c;}
      if(isNew){cal.manager.registerCalendar(obj);for(const w of Services.wm.getEnumerator('mail:3pane')){try{const comp=cal.view.getCompositeCalendar(w);if(!comp.getCalendarById(obj.id))comp.addCalendar(obj);}catch{}}if(obj.getProperty('calendar-main-in-composite')===null)obj.setProperty('calendar-main-in-composite',true);}
      this.observeRefresh(b);
      if(!b.ready){b.starting.then(()=>{if(this.refreshLive(key,b)&&!b.ready){b.ready=true;this.syncFor(key);}});}else if(force)this.syncFor(key);
    }
    const stamp=[...this.bindings.keys()].sort().join('\n'),changed=this.bindingStamp!==stamp;
    if(changed)this.bindingStamp=stamp;
    // Поколение может смениться без смены ключей. До общей рассылки
    // закрываем отозванные порты, не дублируя событие для их страниц.
    for(const entry of sharedOwners.get(this)||[])entry.check(changed);
    if(changed)for(const fire of this.bindingObservers||[])fire.async().catch(()=>{});
    // Migrate only this project's M0 placeholders and only after their account has a real binding.
    for(const c of cal.manager.getCalendars()){if(c.type!=='ews-client-pilot')continue;const match=/^ews-pilot:\/\/account\/(account\d+)\/calendar$/.exec(c.uri?.spec||'');if(match&&byAccount.has(match[1])&&String(c.name).includes('(пилот, без синхронизации)'))cal.manager.unregisterCalendar(c);}
  }
  detach(key,obj){const b=this.bindings.get(key);if(b){this.stopRefresh(b);for(const c of b.controllers||[])c.abort();this.bindings.delete(key);this.secrets.delete(key);if(typeof this.meet?.revokePreviews==='function')this.meet.revokePreviews(key);}const c=obj.wrappedJSObject||obj;if(hasItems(c.mItems))publish(c,Object.create(null));}
  queueCache(hash,op){const last=this.cacheQueues.get(hash)||Promise.resolve(),task=last.catch(()=>{}).then(op);this.cacheQueues.set(hash,task);const finish=()=>{if(this.cacheQueues.get(hash)===task)this.cacheQueues.delete(hash);};task.then(finish,finish);return task;}
  cacheFile(b){return PathUtils.join(this.cacheDir,b.hash+'.json');}
  async writeCache(b,data,current){const file=this.cacheFile(b),bytes=new (win().TextEncoder)().encode(JSON.stringify({schema:2,owner:b.hash,...data}));if(bytes.length>16*1024*1024)throw new this.E.Fault('TooLarge');
    try{return await this.queueCache(b.hash,async()=>{if(!current())return false;await IOUtils.write(file,bytes,{tmpPath:file+'.tmp',permissions:0o600});return true;});}catch{throw new this.E.Fault('CacheWrite');}}
  async requireFullSync(b,current,save){if(!current())return;b.needsFullSync=true;delete b.sync;
    const backoff=b.backoff||0;if(!save||b.fullSyncSavedBackoff===backoff)return;
    // Маркер заменяет только курсор; строки, возраст и покрытие остаются от принятого снимка.
    if(await this.writeCache(b,{at:b.last,rows:b.rows,coverage:b.coverage,needsFullSync:true,backoff:backoff||undefined},current)&&current())b.fullSyncSavedBackoff=backoff;
  }
  journalFile(b){return PathUtils.join(this.cacheDir,b.hash+'.sendlog');}
  async readJournal(b){const path=this.journalFile(b);if(!(await IOUtils.exists(path)))return Object.create(null);if((await IOUtils.stat(path)).size>1024*1024)throw new this.E.Fault('JournalFull');const v=await IOUtils.readJSON(path);if(v?.version!==1||v.owner!==b.hash||!v.entries||Array.isArray(v.entries)||typeof v.entries!=='object')throw new this.E.Fault('JournalInvalid');
    const entries=Object.entries(v.entries),occSigs=new Set();
    for(const [k,e] of entries){
      if(!/^[0-9a-f]{64}$/.test(k)||!e||!['pending','sent'].includes(e.state)||!Number.isFinite(e.at)||
        (Object.hasOwn(e,'session')&&(typeof e.session!=='string'||!e.session)))throw new this.E.Fault('JournalInvalid');
      // По самому хешу неотличимы alias и sig. У экземпляра блокировка указывает на ключ квитанции;
      // другие операции могут штатно хранить pending под собственным sig.
      if(e.state==='pending'&&(e.orgOp==='occChange'||e.orgOp==='occCancel'))occSigs.add(e.sig);
    }
    for(const [k,e] of entries){
      const hasVerified=Object.hasOwn(e,'verified');
      // Квитанция (sent) проверяется только по типу verified: поля блокировки в ней — остаток прежних
      // версий, их никто не читает, а отказ сделал бы отправку невозможной до удаления данных.
      if(e.state==='sent'?hasVerified&&typeof e.verified!=='boolean':hasVerified||occSigs.has(k))throw new this.E.Fault('JournalInvalid');
    }
    return v.entries;}
  async saveJournal(b,entries){const path=this.journalFile(b),bytes=new (win().TextEncoder)().encode(JSON.stringify({version:1,owner:b.hash,entries}));if(bytes.length>1024*1024)throw new this.E.Fault('JournalFull');await IOUtils.write(path,bytes,{tmpPath:path+'.tmp',permissions:0o600});}
  async restore(b){const gen=b.gen||0,stale=()=>b.dead||this.closed||b.clearing||(b.gen||0)!==gen;
    try{await this.cacheQueues.get(b.hash);if(stale())return;const file=this.cacheFile(b),stat=await IOUtils.stat(file);if(stat.size>16*1024*1024)return;const o=await IOUtils.readJSON(file);if(stale()||o.schema!==2||o.owner!==b.hash||!Array.isArray(o.rows)||o.rows.length>this.E.MAX)return;
      const items=buildItems(b.c,o.rows);if(stale())return;publish(b.c,items);if(stale())return;
      const now=Date.now();b.freshSync=false;b.rows=o.rows;b.last=o.at||0;b.coverage=cacheCoverage(o.coverage);const age=now-(o.at||0);b.status=age>STALE_MS?'Копия устарела ('+Math.floor(age/86400000)+' дн.)':'Последняя копия';
      if(o.needsFullSync===true){b.needsFullSync=true;b.fullSyncSavedBackoff=Number.isFinite(o.backoff)?Math.min(now+86400000,Math.max(0,o.backoff)):0;b.backoff=Math.max(b.backoff||0,b.fullSyncSavedBackoff);}
      const {start,end}=syncBounds(now),sync=b.needsFullSync?undefined:this.cacheSync?.(o.sync,start,end);
      delete b.sync;
      // У новой привязки FolderId ещё неизвестен; snapshot сверит его обычным GetFolder.
      if(sync&&(b.folder===undefined||b.folder===sync.folder)){b.folder=sync.folder;b.sync=sync;}}catch{/* missing, obsolete or invalid cache is never a successful sync */}}
  async journalState(b){const now=Date.now();if(b.js&&now-b.js.at<3000)return b.js.value;let value;
    try{const e=await this.readJournal(b),v=Object.values(e);value={pending:v.filter(x=>x.state==='pending').length,unverified:v.filter(x=>x.state==='sent'&&!x.verified).length,journalError:false};}
    catch(e){value={pending:0,unverified:0,journalError:true,journalErrorKind:journalErrorKind(e)};}
    b.js={at:now,value};return value;}
  async inspectCalendars(){const s=this.describe();s.calendars=await Promise.all(s.calendars.map(async c=>{const b=this.bindings.get(c.key);if(!b)return c;const j=await this.journalState(b);return {...c,...j,refreshInterval:Number(b.c.getProperty('refreshInterval'))||0};}));return s;}
  removeLocalFile(key,b,kind){const file=kind==='journal'?this.journalFile(b):this.cacheFile(b);return this.queueCache(b.hash,()=>{
    if(this.closed||b.dead||this.bindings.get(key)!==b)throw new ExtensionUtils.ExtensionError('Календарь недоступен или ящик отключён.');
    return IOUtils.remove(file,{ignoreAbsent:true});});}
  async clearLocalCopy(key,b,status,afterRemove){b.gen=(b.gen||0)+1;b.clearing=(b.clearing||0)+1;
    let failed=false;
    try{if(typeof this.meet?.revokePreviews==='function')this.meet.revokePreviews(key);
      if(b.running){b.cancelSync?.();await b.running;}await this.removeLocalFile(key,b,'cache');
      if(this.refreshLive(key,b)){b.freshSync=false;b.rows=[];delete b.sync;delete b.fullSyncSavedBackoff;b.last=0;b.coverage=null;b.status=status;delete b.partialReason;publish(b.c,Object.create(null));}
      if(afterRemove)await afterRemove();
    }catch(e){failed=true;throw e;}finally{if(--b.clearing===0){
      if(b.pendingRefresh!==undefined){
        // Не ждём обновления: снимок может ожидать завершения этой очистки.
        Promise.resolve().then(()=>this.retryRefresh(key,b));
      }
      // Колбэки старого наблюдателя больше не действуют; живой привязке нужна подписка.
      try{this.removeRefreshObserver(b);if(this.refreshLive(key,b))this.observeRefresh(b);}
      catch(e){if(!failed)throw e;}
    }}}
  async clearCache(key){const b=this.bindings.get(key);if(!b||b.dead)throw new ExtensionUtils.ExtensionError('Календарь недоступен или ящик отключён.');await this.clearLocalCopy(key,b,'Локальная копия очищена');}
  async localInventory(){const mailboxes=[],orphans=[],active=new Set(),hasDir=this.cacheDir!=null;
    let files=[];if(hasDir){try{files=await IOUtils.getChildren(this.cacheDir);}catch(e){if(e?.name!=='NotFoundError')files=null;}}
    const fileName=full=>String(full).split(/[\\/]/).pop(),listed=new Set(files?.map(fileName));
    // Если файл был в списке, его исчезновение не означает, что данных не было.
    const statFailed=(e,path)=>e?.name!=='NotFoundError'||listed.has(fileName(path));
    for(const [key,b] of this.bindings){if(b.dead)continue;active.add(b.hash);
      let j={},cacheBytes=0,cacheAgeMs=null,journalBytes=0,inventoryError;
      if(hasDir){
        try{j=await this.journalState(b);}catch{j={journalError:true,journalErrorKind:'read'};}
        const cache=this.cacheFile(b),journal=this.journalFile(b);
        try{const s=await IOUtils.stat(cache);cacheBytes=s.size;cacheAgeMs=Date.now()-s.lastModified;}
        catch(e){if(statFailed(e,cache)){cacheBytes=null;inventoryError='stat-failed';}}
        try{journalBytes=(await IOUtils.stat(journal)).size;}
        catch(e){if(statFailed(e,journal)){journalBytes=null;inventoryError='stat-failed';}}}
      mailboxes.push({key,email:b.email,cacheBytes,cacheAgeMs,journalBytes,pending:j.pending||0,unverified:j.unverified||0,journalError:!!j.journalError,...(j.journalErrorKind?{journalErrorKind:j.journalErrorKind}:{}),...(inventoryError?{inventoryError}:{})});}
    if(files===null)return {mailboxes,orphans:null,cacheDir:String(this.cacheDir),inventoryError:'list-failed'};
    for(const full of files){const name=fileName(full),m=/^([0-9a-f]{64})\.(json|sendlog)$/.exec(name);if(!m||active.has(m[1]))continue;
      let bytes=null,ageMs=null,error=false,pending=0,unverified=0,inventoryError;
      try{const s=await IOUtils.stat(full);bytes=s.size;ageMs=Date.now()-s.lastModified;}catch{inventoryError='stat-failed';}
      if(m[2]==='sendlog'){try{const e=(await IOUtils.readJSON(full))?.entries;if(!e||typeof e!=='object'||Array.isArray(e))throw Error('journal-shape');for(const x of Object.values(e)){if(!x||!['pending','sent'].includes(x.state))throw Error('journal-entry');if(x.state==='pending')pending++;else if(!x.verified)unverified++;}}catch{error=true;pending=0;unverified=0;}}
      orphans.push({file:name,bytes,ageMs,pending,unverified,error,...(inventoryError?{inventoryError}:{})});}
    return {mailboxes,orphans,cacheDir:String(this.cacheDir)};}
  async forgetLocal(key,opts){const b=this.bindings.get(key);if(!b||b.dead)throw new ExtensionUtils.ExtensionError('Календарь недоступен или ящик отключён.');const force=!!(opts&&opts.force);
    const forget=async()=>{let pending=0,unverified=0,kind;
      try{for(const x of Object.values(await this.readJournal(b))){if(x.state==='pending')pending++;else if(!x.verified)unverified++;}}catch(e){kind=journalErrorKind(e);}
      requireForgetConfirmation(force,pending,unverified,kind);
      const cache=this.cacheFile(b),journal=this.journalFile(b),removed=[];
      await this.clearLocalCopy(key,b,'Локальная копия очищена',async()=>{
        removed.push(cache);
        await this.removeLocalFile(key,b,'journal');removed.push(journal);
        if(!b.dead)b.status='Локальные данные удалены';
      });
      return {removed,kept:[],pending,unverified};};
    return typeof this.meet?.withJournalQueue==='function'?this.meet.withJournalQueue(b.hash,forget):forget();}
  orphanName(name){const m=/^([0-9a-f]{64})\.(json|sendlog)$/.exec(String(name||''));if(!m)throw new ExtensionUtils.ExtensionError('Недопустимое имя файла локальных данных.');return {hash:m[1],kind:m[2],name:String(name)};}
  async forgetOrphan(name,opts){const o=this.orphanName(name),checkOrphan=()=>{for(const b of this.bindings.values())if(!b.dead&&b.hash===o.hash)throw new ExtensionUtils.ExtensionError('Файл принадлежит подключённому ящику: удалите данные через строку ящика, чтобы обновить и календарь.');};checkOrphan();
    const force=!!(opts&&opts.force),full=PathUtils.join(this.cacheDir,o.name);
    const forget=async()=>{let pending=0,unverified=0,kind='read';
      try{if(!(await IOUtils.exists(full)))return {removed:[],pending:0,unverified:0};
        if(o.kind==='sendlog'){const v=await IOUtils.readJSON(full);kind='content';const e=v?.entries;
          if(!e||typeof e!=='object'||Array.isArray(e))throw Error('journal-shape');
          for(const x of Object.values(e)){if(!x||!['pending','sent'].includes(x.state))throw Error('journal-entry');if(x.state==='pending')pending++;else if(!x.verified)unverified++;}}
        kind=undefined;
      }catch(e){if(o.kind!=='sendlog')throw e;}
      requireForgetConfirmation(force,pending,unverified,kind);
      await this.queueCache(o.hash,()=>{checkOrphan();return IOUtils.remove(full,{ignoreAbsent:true});});return {removed:[full],pending,unverified};};
    return o.kind==='sendlog'&&typeof this.meet?.withJournalQueue==='function'?this.meet.withJournalQueue(o.hash,forget):forget();}
  describe(){return {cfg:{endpoint:this.cfg.endpoint,domains:[...this.cfg.domains],auth:this.cfg.auth},managed:this.managed,error:this.viewError,writeWarning:writeRestricted()?BETA_READONLY:'',calendars:Array.from(this.bindings.values(),b=>({key:b.key,mail:b.email,auth:b.auth,status:b.status,last:b.last,lastCheckedAt:b.lastCheckedAt??0,count:b.rows.length,coverage:b.coverage||null,...(b.partialReason?{reason:b.partialReason}:{})}))};}
  realm(b){return 'EWS Calendar '+b.email+' '+new (win().URL)(b.url).pathname;}
  async saved(b){if(this.secrets.has(b.key))return this.secrets.get(b.key);const origin=new (win().URL)(b.url).origin,realm=this.realm(b);const ls=await Services.logins.searchLoginsAsync({origin,httpRealm:realm});const found=ls.find(x=>x.origin===origin&&x.httpRealm===realm);return found?{user:found.username,password:found.password}:null;}
  async prompt(b,explicit){const fn=async()=>{if(b.dead||this.closed||(!explicit&&this.asked.has(b.key)))return false;const window=Services.wm.getMostRecentWindow('mail:3pane');if(!window)return false;this.asked.add(b.key);
    const origin=new (win().URL)(b.url).origin,realm=this.realm(b),info={username:b.email,password:''},save={value:false};const label=Services.prefs.getBoolPref('signon.rememberSignons',true)&&Services.logins.getLoginSavingEnabled(origin)?MsgAuthPrompt.l10n.formatValueSync('remember-password-checkbox-label'):null;
    if(!new MsgAuthPrompt().promptAuth({URI:Services.io.newURI(b.url)},0,info,label,save))return false;
    if(b.dead||!info.username||/[\r\n:]/.test(info.username)||!info.password)return false;const value={user:info.username,password:info.password};const old=(await Services.logins.searchLoginsAsync({origin,httpRealm:realm})).filter(x=>x.origin===origin&&x.httpRealm===realm);
    if(save.value){const login=Cc['@mozilla.org/login-manager/loginInfo;1'].createInstance(Ci.nsILoginInfo);login.init(origin,null,realm,value.user,value.password,'','');if(old.length)Services.logins.modifyLogin(old[0],login);else await Services.logins.addLoginAsync(login);}else{for(const l of old)Services.logins.removeLogin(l);}if(!b.dead)this.secrets.set(b.key,value);return !b.dead;};const result=this.promptChain.then(fn);this.promptChain=result.catch(()=>{});return result;}
  async call(b,auth,op,body){
    // Для самостоятельного транспортного барьера не нужен запуск API через ensure().
    this.E??=makeEwsRuntime().Ews;
    if(writeRestricted()&&!['GetFolder','FindItem','GetItem','GetAttachment','ResolveNames','GetRoomLists','GetRooms','GetUserAvailability'].includes(op))throw new this.E.Fault('Unavailable');
    if(op==='CreateItem'&&/<t:(?:RelativeMonthly|AbsoluteYearly|RelativeYearly)Recurrence>/.test(body)&&
       lockedSpec(this,b,'operations')?.cfg.series!==true)throw new this.E.Fault('Unavailable');
    if(b.dead||this.closed)throw new this.E.Fault('Cancelled');const w=win(),controller=new w.AbortController();(b.controllers||=new Set()).add(controller);let expired=false;const timeout=setTimeout(()=>{expired=true;controller.abort();},35000);try{
    const headers={'Content-Type':'text/xml; charset=utf-8','SOAPAction':'"'+this.E.m+'/'+op+'"'};if(auth){const bytes=new w.TextEncoder().encode(auth.user+':'+auth.password);if(bytes.length>8192)throw new this.E.Fault('Authentication');headers.Authorization='Basic '+w.btoa(String.fromCharCode(...bytes));}
    const r=await w.fetch(b.url,{method:'POST',headers,body,redirect:'error',cache:'no-store',credentials:auth?'omit':'include',signal:controller.signal,referrerPolicy:'no-referrer'});
    if(!r.ok){const retry=r.headers.get('Retry-After')||'',wait=/^\d+$/.test(retry)?Number(retry)*1000:Math.max(0,Date.parse(retry)-Date.now())||0;throw new this.E.Fault(r.status===401?'Authentication':'HTTP'+r.status,wait);}
    // Для GetAttachment: до 50 МиБ после декодирования base64 плюс запас на XML, как в meeting-wire.js.
    const attachment=op==='GetAttachment',limit=attachment?4*Math.ceil(50*1024*1024/3)+2*1024*1024:4*1024*1024,tooLarge=attachment?'AttachmentTooLarge':'TooLarge';
    if(Number(r.headers.get('Content-Length')||0)>limit)throw new this.E.Fault(tooLarge);const reader=r.body.getReader(),dec=new w.TextDecoder('utf-8'),parts=[];let total=0;while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>limit){await reader.cancel();throw new this.E.Fault(tooLarge);}parts.push(dec.decode(value,{stream:true}));}parts.push(dec.decode());return parts.join('');
  }catch(e){if(e.code&&typeof e.code==='string')throw e;throw new this.E.Fault(expired?'Timeout':'Network');}finally{clearTimeout(timeout);b.controllers?.delete(controller);controller.abort();}}
  async refresh(key,mode){const request=this.refreshRequest=(this.refreshRequest||0)+1;
    const report=mode==='outcome'?{}:undefined;
    try{
      await this.ensure();const b=this.bindings.get(key),gen=b?.gen,latest=b?.publication;
      const matches=p=>p&&p.gen===gen&&p.request>=request;
      const publication=matches(latest)?latest:await this.syncFor(key,true,report);
      const reason=!this.refreshLive(key,b)?'closed':b.gen!==gen?'paused':publication?.deferred;
      if(report){
        if(!reason){
          if(matches(publication))return {outcome:'published',at:publication.at};
          if(!publication&&report.attempt?.result)return report.attempt.result;
        }
        return {outcome:'deferred',at:Date.now(),reason:reason||'not-started'};
      }
      if(reason||!matches(publication)){const e=new ExtensionUtils.ExtensionError('Новый снимок календаря не опубликован.');
        setEwsErrorCode(e,reason?'RefreshDeferred':'NoPublication');if(reason)e.reason=reason;throw e;}
      return publication.stamp;
    }catch(err){
      if(!report)throw err;
      return {outcome:'error',at:Date.now(),reason:safeFaultCode(typeof err?.code==='string'?err.code:undefined)};
    }
  }
  refreshLive(key,b){return !this.closed&&!!b&&!b.dead&&this.bindings.get(key)===b;}
  observeRefresh(b){if(b.clearing||!this.refreshLive(b.key,b))return;
    const stopped=this.stoppedRefresh?.get(b.key);
    if(stopped){this.removeRefreshObserver(stopped);if(stopped.sub)return;}
    if(b.sub){
      const {state,target}=b.sub;
      if(state!=='uncertain'&&(state!=='registered'||target===(b.co||b.c)))return;
      // При смене обёртки и после сбоя сначала снимаем сохранённую пару.
      // При uncertain это идемпотентный повтор: ListenerSet уже мог измениться.
      this.removeRefreshObserver(b);
    }
    if(b.sub||b.clearing||!this.refreshLive(b.key,b))return;
    const target=b.co||b.c;if(typeof target?.addObserver!=='function')return;
    const current=()=>b.sub===sub&&sub.state==='registered'&&this.refreshLive(b.key,b);
    const changed=(_,name)=>{if(name==='disabled'&&b.pendingRefresh!==undefined&&current())Promise.resolve().then(()=>{
      if(current())this.retryRefresh(b.key,b);
    });};
    const noop=()=>{};
    // Календарь этого провайдера живёт в JS-пространстве Thunderbird: calProviderUtils вызывает
    // ListenerSet.add/delete напрямую, поэтому наблюдателю нужен собственный QueryInterface.
    const observer={QueryInterface(){return this;},onPropertyChanged:changed,onPropertyDeleting:changed,
      onStartBatch:noop,onEndBatch:noop,onLoad:noop,onAddItem:noop,onModifyItem:noop,onDeleteItem:noop,onError:noop};
    const sub=b.sub={target,observer,state:'adding'};
    try{target.addObserver(observer);}catch(e){sub.state='uncertain';throw e;}
    sub.state='registered';b.refreshObserver=observer;}
  dropRefresh(b){delete b.pendingRefresh;if(b.refreshTimer!==undefined){clearTimeout(b.refreshTimer);delete b.refreshTimer;}}
  removeRefreshObserver(b){const sub=b.sub;if(!sub||sub.state==='removing'||sub.state==='adding')return;
    sub.state='removing';delete b.refreshObserver;
    try{sub.target.removeObserver?.(sub.observer);}catch(e){sub.state='uncertain';throw e;}
    delete b.sub;
    if(this.stoppedRefresh?.get(b.key)===b)this.stoppedRefresh.delete(b.key);}
  stopRefresh(b){b.dead=true;delete b.sync;this.dropRefresh(b);b.cancelSync?.(true);
    try{this.removeRefreshObserver(b);}catch{
      // detach удалит привязку, но новой подписке сначала нужно подтвердить снятие старой.
      (this.stoppedRefresh??=new Map()).set(b.key,b);
    }}
  cleanupStoppedRefresh(){for(const b of this.stoppedRefresh?.values()||[]){
    try{this.removeRefreshObserver(b);}catch{/* Запись остаётся до подтверждённого снятия. */}
  }}
  retryRefresh(key,b){if(!this.refreshLive(key,b)){this.dropRefresh(b);return;}if(b.pendingRefresh!==undefined)this.syncFor(key).catch(()=>{});}
  refreshBlock(b,force){if(!b.ready||b.c.getProperty('disabled')||b.clearing)return 'paused';if(b.backoff>Date.now())return 'backoff';if(Services.io.offline)return 'offline';if(!force&&b.authBlocked)return 'auth';}
  retryAfterBackoff(key,b){if(b.pendingRefresh===undefined||b.refreshTimer!==undefined)return;
    b.refreshTimer=setTimeout(()=>{delete b.refreshTimer;this.retryRefresh(key,b);},Math.max(1,b.backoff-Date.now()));}
  async syncFor(key,force=false,report){const b=this.bindings.get(key);if(!b||!this.refreshLive(key,b))return;
    if(b.clearing||b.pendingRefresh!==undefined||b.needsFullSync&&!b.running)b.pendingRefresh=b.pendingRefresh||force;
    if(b.clearing)return {deferred:'paused'};
    if(b.running&&b.ready&&!b.c.getProperty('disabled')){if(report)report.attempt=b.syncAttempt;return b.running;}
    const block=this.refreshBlock(b,force||b.pendingRefresh);
    if(block){if(block==='backoff')this.retryAfterBackoff(key,b);if(block==='offline')b.status='Нет сети — показана последняя копия';return {deferred:block};}
    b.pendingRefresh=b.pendingRefresh||force;
    // Результат относится к тому же чтению, даже если его запустила автоматика.
    const attempt=b.syncAttempt={};if(report)report.attempt=attempt;
    const finish=(outcome,reason)=>attempt.result={outcome,at:b.lastCheckedAt=Date.now(),...(reason?{reason}:{})};
    // Очистка может вызываться из снимка: прерываем ожидание ответа, но не запись в кэш.
    let stale=false,started=false;const cancelled=new Promise(resolve=>{b.cancelSync=beforeStart=>{if(beforeStart&&started)return;stale=true;resolve();};});
    const wait=p=>Promise.race([p,cancelled]);
    const startBlock=()=>{if(!this.refreshLive(key,b)){this.dropRefresh(b);return {deferred:'closed'};}if(stale)return {deferred:'paused'};
      const block=this.refreshBlock(b,b.pendingRefresh);if(block==='backoff')this.retryAfterBackoff(key,b);if(block)return {deferred:block};};
    const isBusy=err=>['HTTP429','HTTP503','ErrorServerBusy'].includes(err?.code);
    const extendBackoff=err=>{if(isBusy(err))b.backoff=Math.max(b.backoff||0,Date.now()+Math.min(86400000,Math.max(15000,Number(err.delay)||60000)));};
    const generation=b.gen,current=()=>!stale&&this.refreshLive(key,b)&&b.gen===generation;
    b.running=Promise.resolve().then(async()=>{let cursor,contacted=false,delta=false,full=false,terminalFault;try{let blocked=startBlock();if(blocked)return blocked;let auth=null;if(b.auth==='basic'){auth=await wait(this.saved(b));if(!stale&&!auth&&await wait(this.prompt(b,false))&&!stale)auth=await wait(this.saved(b));blocked=startBlock();if(blocked)return blocked;if(!auth)throw new this.E.Fault('Authentication');}
      // Окно как в snapshot(); актуальный FolderId проверяется там после GetFolder.
      const now=Date.now(),{start,end}=syncBounds(now);
      cursor=b.sync;const folder=b.folder,previousSync=!b.needsFullSync&&cursor&&cursor.folder===folder&&cursor.start===start&&cursor.end===end?cursor:undefined;
      const args={call:async(op,body)=>{
        if(!current())throw new this.E.Fault('Cancelled');if(terminalFault)throw terminalFault;
        if(op==='SyncFolderItems'&&previousSync&&body.includes('<m:SyncState>'))delta=true;
        // core переходит с непригодной дельты на FindItem, не возвращая частичный снимок.
        if(op==='FindItem'&&!full){full=true;if(delta){await this.requireFullSync(b,current,true);if(!current())throw new this.E.Fault('Cancelled');}}
        contacted=true;try{return await this.call(b,auth,op,body);}catch(err){
          // Отказ входа и отмену нельзя превращать в немедленный полный проход.
          if(['Authentication','Cancelled'].includes(err?.code))terminalFault=err;
          throw err;
        }
      },parser:new (win().DOMParser)(),email:b.email,previousSync,previous:b.rows,now,localZone:cal.dtz.defaultTimezone.tzid,
        restricted:!!(Services.appinfo?.version&&Services.vc&&writeRestricted())};
      if(!b.needsFullSync&&b.freshSync===true&&!previousSync&&!b.sync&&!b.last&&!(b.rows&&b.rows.length))args.initialSync=true;
      if(Services.appinfo?.version&&Services.vc&&!writeRestricted())args.cursor=true;
      blocked=startBlock();if(blocked)return blocked;
      this.dropRefresh(b);delete b.sync;b.status='Обновляется…';started=true;
      const pendingSnapshot=Promise.resolve(this.E.snapshot(args));
      // После отмены ответ может изменить только задержку следующего обновления.
      let snapshot;try{snapshot=await wait(pendingSnapshot);}finally{
        if(stale)pendingSnapshot.catch(err=>{if(!b.dead&&!this.closed&&this.bindings.get(key)===b)extendBackoff(err);});
      }
      if(!current())return;if(terminalFault)throw terminalFault;
      const unchanged=(b.last||b.rows.length)&&snapshot.rows.length===b.rows.length&&snapshot.rows.every((row,i)=>row===b.rows[i]||JSON.stringify(row)===JSON.stringify(b.rows[i]));
      const sync=snapshot.syncState&&snapshot.folder&&(folder===undefined||snapshot.folder===folder)&&snapshot.start===start&&snapshot.end===end?{folder:snapshot.folder,start,end,syncState:snapshot.syncState}:undefined;
      const items=unchanged?null:buildItems(b.c,snapshot.rows),at=unchanged?b.last:Date.now();
      const data={at,rows:snapshot.rows,coverage:snapshot.coverage,sync};
      // При замене прежней копии снимаем маркер отдельной записью только после публикации:
      // если наблюдатель и откат откажут, на диске останется требование полного чтения.
      // Повтор первой записи в пустой кэш не требует защиты прежней копии.
      const keepMarker=b.needsFullSync&&!unchanged&&(b.fullSyncSavedBackoff!==undefined||b.last||b.rows.length);
      await this.writeCache(b,keepMarker?{...data,sync:undefined,needsFullSync:true,backoff:b.backoff||undefined}:data,current);
      if(!current())return;
      delete b.fullSyncSavedBackoff;
      // Чтение можно разделить, но вызов из наблюдателя уже опоздал к этой публикации.
      const request=this.refreshRequest||0,gen=b.gen;
      if(!unchanged){const store=b.c.mItems;try{
        publish(b.c,items);
        if(keepMarker&&current())await this.writeCache(b,data,current);
      }catch(err){if(current())b.c.mItems=store;throw err;}}
      if(!current())return;
      if(!unchanged){b.rows=snapshot.rows;b.last=at;}
      b.freshSync=false;
      delete b.needsFullSync;
      const skipped=snapshot.skipped?.count;
      const status=skipped>0?'Копия неполная: пропущено '+skipped+' событий':
        snapshot.coverage?.complete===false?'Копия неполная: число пропущенных событий неизвестно':'Синхронизировано';
      const reason=(skipped>0||snapshot.coverage?.complete===false)&&snapshot.skipped?.reason==='UnknownTimeZone'?'UnknownTimeZone':undefined;
      if(reason)b.partialReason=reason;else delete b.partialReason;
      b.coverage=snapshot.coverage;b.status=status;b.authBlocked=false;
      b.folder=snapshot.folder;
      if(sync)b.sync=sync;
      if(!unchanged){const stamp=this.publicationStamp=(this.publicationStamp||0)+1;return b.publication={stamp,request,gen,at:finish('published').at,status,...(reason?{reason}:{})};}
      finish('unchanged');
    }catch(err){if(!current())return;if(!started){const blocked=startBlock();if(blocked)return blocked;}
      b.status=statusText(err);if(err?.code==='Authentication')b.authBlocked=true;extendBackoff(err);
      // Перегрузка до запроса дельты сама по себе не отвергает курсор.
      if(started&&(!isBusy(err)||delta||full||b.needsFullSync)){
        // Локальное исключение до транспорта не доказывает отказ сохранённого курсора.
        const save=(contacted||err?.code)&&(cursor||b.last||b.rows.length||b.freshSync!==undefined&&err?.code!=='CacheWrite');
        try{await this.requireFullSync(b,current,save);}catch(writeErr){if(current())b.status=statusText(writeErr);}
        if(current()&&isBusy(err)){b.pendingRefresh=b.pendingRefresh||false;this.retryAfterBackoff(key,b);}
      }
      if(!started)return {deferred:err?.code==='Authentication'?'auth':'not-started'};
      if(current())finish('error',safeFaultCode(typeof err?.code==='string'?err.code:undefined));
    }finally{delete b.syncAttempt;delete b.cancelSync;b.running=null;}});return b.running;}
  onShutdown(appShutdown){this.closed=true;
    for(const entry of sharedOwners.get(this)||[])entry.close();
    sharedOwners.delete(this);
    this.bindingObservers?.clear();clearTimeout(this.timer);this.cleanupStoppedRefresh();for(const b of this.bindings?.values()||[]){this.stopRefresh(b);for(const c of b.controllers||[])c.abort();}this.secrets?.clear();if(this.windowMenus){for(const w of [...this.windowMenus.keys()])this.removeMeetingMenus(w);ExtensionSupport.unregisterWindowListener(this.menuId);this.uiContexts.clear();}if(this.started){for(const k of this.prefs)Services.prefs.removeObserver(k,this.obs);Services.obs.removeObserver(this.obs,'network:offline-status-changed');Services.obs.removeObserver(this.obs,'mail-startup-done');if(!appShutdown)cal.manager.unregisterCalendarProvider(TYPE,true);}if(live===this)live=null;}
};
