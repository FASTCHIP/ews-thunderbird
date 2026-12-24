/* Extension page. Neither loading a page nor selecting a meeting can send mail. */
'use strict';
const api=browser.ewsReader,$=id=>document.getElementById(id),label={accept:'Принять',tentative:'Предварительно принять',decline:'Отклонить'};
let source=null,fromMessage=false,pending=null,busy=false,epoch=0,drafts=new Map(),bound=null,pendingSwitch=null,knownDomains=null;
let writeWarning='',hasCalendars=false,switchMark=0;
function meetingWritesBlocked(){return !!writeWarning;}
function setWriteButton(button){
 if(!button)return;
 // Общий lock(false) не должен снова включить недоступные действия.
 if(writeWarning)button.dataset.unavailable='yes';else delete button.dataset.unavailable;
 button.disabled=busy||!!writeWarning;
 if(writeWarning)button.setAttribute?.('aria-disabled','true');else button.removeAttribute?.('aria-disabled');
}
function applyWriteMode(seen){
 if(Array.isArray(seen?.calendars)){
  personalMail.clear();
  for(const c of seen.calendars)personalMail.set(c.key,c.mail);
  personalBrowser?.checkDescriptionOwner();
 }
 const wasBlocked=meetingWritesBlocked();
 writeWarning=typeof seen?.writeWarning==='string'?seen.writeWarning:'';
 const notice=$('writeWarning');if(notice){notice.textContent=writeWarning;notice.hidden=!writeWarning;}
 if(wasBlocked!==meetingWritesBlocked())personalBrowser?.refreshWriteMode();
 personalRecovery?.sync();
 for(const id of ['previewCreate','pPreview','send'])setWriteButton($(id));
 for(const button of $('verbs')?.querySelectorAll?.('button')||[])setWriteButton(button);
}
function tell(s){$('status').textContent=s;}
function occurrenceStatus(){
 const message=$('occMessage');
 return message?.getAttribute?.('role')==='status'?message:null;
}
function tellOccurrence(s){
 const message=occurrenceStatus();
 // Если локальной live-области нет, сообщение всё равно должно быть объявлено.
 if(!message){if(s)tell(s);return;}
 if(s)$('occBox').open=true;
 message.textContent=s;
}
const singleReviews=new WeakMap();
let occurrenceOpener=null,occurrenceContext=null;
let occurrenceGeneration=0;
function invalidateOccurrencePreview(){
 occurrenceGeneration++;
 // После подтверждения токен уже изъят из pending; проверку результата не прерываем.
 if(pending?.kind!=='occurrence'&&pending?.kind!=='occCancel')return;
 resetReview();$('reviewText').textContent='';
 if(!busy)lock(false);
}
function clearReviewBody(){
 const details=$('reviewBody'),text=$('reviewBodyText');
 if(details){details.open=false;details.hidden=true;}
 if(text)text.textContent='';
}
let reviewGeneration=0,replyOpener=null;
function resetReview(kind=pending?.kind){
 reviewGeneration++;
 pending=null;replyOpener=null;occurrenceOpener=null;occurrenceContext=null;
 clearReviewBody();
 if(kind==='create'||kind==='personal'){
  const text=$('reviewText');if(text)text.textContent='';
 }
 const review=$('review');if(review)review.hidden=true;const controls=$('controls');if(controls)controls.hidden=false;
 meetingAttachments.resume();personalAttachments.resume();setWriteButton($('send'));
}
function restoreOccurrenceFocus(opener){
 // Блокировка снимает фокус с кнопки. Не перехватываем его, если пользователь уже ушёл дальше.
 if(!document.activeElement||document.activeElement===document.body)opener?.focus?.();
}
function enabled(){return !busy&&!!$('owner').value;}
function lock(on){
 busy=on;$('owner').disabled=on||fromMessage||!!pending;for(const e of document.querySelectorAll('button'))if(!e.closest?.('#sharedRegion'))e.disabled=on||e.dataset.unavailable==='yes';for(const e of document.querySelectorAll('#controls input,#controls select,#controls textarea'))e.disabled=on;
 syncMeetingDates();
 syncMeetingRecurrenceDisabled();
 syncPersonalRecurrenceDisabled();
 personalBrowser?.sync();
 personalRecovery?.sync();
 if(!on&&pendingAttachmentFocus){
  const {view,button}=pendingAttachmentFocus;pendingAttachmentFocus=null;
  if(view.current()&&view.box.contains(button)&&keepsAttachmentFocus(view,button))button.focus();
 }
 if(!on&&pendingSharedFocus){
  const toggle=pendingSharedFocus;pendingSharedFocus=null;
  if(!document.activeElement||document.activeElement===document.body)toggle.focus();
 }
}
let pendingSharedFocus=null;
async function work(fn,report=tell){if(busy)return;lock(true);if(report!==tellOccurrence||!occurrenceStatus())tell('');if(report!==tell)report('');try{await fn();}catch(e){report(e.message||'Ошибка EWS');}finally{lock(false);}}
function dates(s,e){return new Date(s).toLocaleString()+' — '+new Date(e).toLocaleString();}
function localOffset(date){
 const offset=-date.getTimezoneOffset(),minutes=Math.abs(offset),pad=n=>String(n).padStart(2,'0');
 return `UTC${offset<0?'-':'+'}${pad(Math.floor(minutes/60))}:${pad(minutes%60)}`;
}
function localInstant(date){
 return `${date.toLocaleString()} ${localOffset(date)}`;
}
function timedInvitationRange(start,end){
 const first=new Date(start),last=new Date(end);
 if(!Number.isFinite(first.getTime())||!Number.isFinite(last.getTime()))return '—';
 return `${localInstant(first)} — ${localInstant(last)} (часовой пояс компьютера: ${zoneName()})`;
}
function invitationDateSummary(info){
 if(info?.allDay!==true)return timedInvitationRange(info?.start,info?.end);
 const {start,end}=info.allDayDates??{},last=recDate(end);
 if(!recDate(start)||!last||end<=start)return '— (весь день)';
 last.setUTCDate(last.getUTCDate()-1);
 return `${start} — ${last.toISOString().slice(0,10)} (весь день)`;
}
function addresses(s){return s.split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean);}
/* Общие разборщики необязательных полей: одинаковые правила для встречи и личного события. */
function categoriesOf(text){const seen=new Set(),out=[];for(const c of String(text||'').split(/[,;]+/)){const t=c.trim();if(!t)continue;const k=t.toLowerCase();if(seen.has(k))continue;seen.add(k);out.push(t);}if(out.length>20)throw Error('Категорий не больше 20.');return out;}
function reminderOf(text){const raw=String(text||'').trim();if(raw==='')return undefined;const n=Number(raw);if(!/^\d+$/.test(raw)||!Number.isInteger(n)||n<0||n>20100)throw Error('Напоминание: целое число минут от 0 до 20100.');return n;}
function localIso(el){const v=el.value,d=new Date(v);if(!v||!Number.isFinite(d.getTime())||formatLocal(d)!==v.slice(0,16))throw Error('Недопустимое местное время (возможен переход часов).');if(PlannerUI.wallState(v.slice(0,16),d.getTime(),formatLocal)==='ambiguous')throw Error('Это местное время встречается дважды при переводе часов. Укажите время до или после повторяющегося часа — иначе встреча может попасть на час раньше или позже.');return d.toISOString();}
function formatLocal(d){const p=x=>String(x).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;}
const recDays={Monday:'понедельник',Tuesday:'вторник',Wednesday:'среда',Thursday:'четверг',Friday:'пятница',Saturday:'суббота',Sunday:'воскресенье'};
const recDayKeys=Object.keys(recDays),recWeek=['Sunday',...recDayKeys.slice(0,6)];
const recDefaults={recPattern:'',recInterval:'1',recDayOfMonth:'',recEndKind:'none',recCount:'1',recEndDate:''};
let recDaysEdited=false,recMonthEdited=false,recDefaultDate;
function recDate(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value?date:null;
}
const meetingAllDay=()=>!!$('allDay')?.checked;
const allDayPlanConflict='Проверенный часовой интервал не подходит для встречи на весь день. Нажмите «Оставить время без проверки занятости» или вернитесь к встрече по часам.';
function syncMeetingDates(){
 if(!$('allDay'))return;
 const allDay=meetingAllDay();
 for(const [id,hidden] of [['meetingTimeRow',allDay],['zone',allDay],['meetingDateRow',!allDay]]){const row=$(id);if(row)row.hidden=hidden;}
 for(const [id,inactive] of [['start',allDay],['end',allDay],['meetingStartDate',!allDay],['meetingEndDate',!allDay]]){const field=$(id);if(field)field.disabled=busy||inactive;}
}
function meetingDayRange(){
 const start=$('meetingStartDate').value,end=$('meetingEndDate').value;
 if(!recDate(start)||!recDate(end))throw Error('Укажите допустимые даты начала и окончания встречи.');
 if(end<=start)throw Error('Дата окончания не включается и должна быть позже даты начала.');
 return {start,end};
}
function meetingTimeSummary(v){
 if(v.kind==='reply')return invitationDateSummary(v);
 if(v.kind!=='create')return dates(v.start,v.end)+' ('+zoneName()+')';
 if(v.allDay!==true)return timedInvitationRange(v.start,v.end);
 const last=recDate(v.end);last.setUTCDate(last.getUTCDate()-1);
 return `Весь день\nДата начала: ${v.start}\nПоследний день (включительно): ${last.toISOString().slice(0,10)}\nПредпросмотр: ничего не сохранено и не отправлено.`;
}
function recStartDate(){return ($('start')?.value||'').slice(0,10);}
function updateRecDefaults(){
 const value=recStartDate();if(value===recDefaultDate)return;
 recDefaultDate=value;
 // Календарный день берём из местного поля, не из UTC-времени встречи.
 const date=recDate(value);
 if(!recDaysEdited)for(const day of recDayKeys){const el=$('rec'+day);if(el)el.checked=!!date&&day===recWeek[date.getUTCDay()];}
 const month=$('recDayOfMonth');if(month&&!recMonthEdited)month.value=date?String(date.getUTCDate()):'';
}
function recFormState(){
 const values={};for(const id of Object.keys(recDefaults))values[id]=$(id)?.value??recDefaults[id];
 return {values,days:recDayKeys.filter(day=>$('rec'+day)?.checked),recDaysEdited,recMonthEdited};
}
function restoreRecForm(state){
 recDaysEdited=!!state?.recDaysEdited;recMonthEdited=!!state?.recMonthEdited;recDefaultDate=undefined;
 for(const [id,value] of Object.entries(recDefaults)){const el=$(id);if(el)el.value=state?.values[id]??value;}
 for(const day of recDayKeys){const el=$('rec'+day);if(el)el.checked=!!state?.days.includes(day);}
 refreshRecurrence();
}
function recNumber(id,max,name){
 const value=Number($(id)?.value);
 if(!Number.isInteger(value)||value<1||value>max)throw Error(`${name}: укажите целое число от 1 до ${max}.`);
 return value;
}
function recurrenceInput(type,kind,{prefix='rec',startValue=$('start')?.value||'',endDate=$('recEndDate')?.value||'',personal=false}={}){
 if(!type)return undefined;
 if(!['Daily','Weekly','AbsoluteMonthly','RelativeMonthly','AbsoluteYearly','RelativeYearly'].includes(type))throw Error('Выберите тип повтора.');
 const recurrence={type,interval:recNumber(prefix+'Interval',999,'Интервал повтора')};
 if(type==='Weekly'){
  recurrence.days=recDayKeys.filter(day=>$(prefix+day)?.checked);
  if(!recurrence.days.length)throw Error('Выберите хотя бы один день недели.');
 }else if(type==='AbsoluteMonthly')recurrence.dayOfMonth=recNumber(prefix+'DayOfMonth',31,'Число месяца');
  if(type==='AbsoluteYearly'||type==='RelativeMonthly'||type==='RelativeYearly'){
   const start=recDate(startValue.slice(0,10));
   if(!start)throw Error('Сначала укажите дату начала.');
   const day=start.getUTCDate();
   if(type.endsWith('Yearly')){
    if(recurrence.interval!==1)throw Error('Для годового повтора укажите интервал 1.');
    recurrence.month=['January','February','March','April','May','June','July','August','September','October','November','December'][start.getUTCMonth()];
   }
   if(type==='AbsoluteYearly')recurrence.dayOfMonth=day;
   else{
    recurrence.days=[recWeek[start.getUTCDay()]];
    const nextWeek=new Date(start);nextWeek.setUTCDate(day+7);
    recurrence.index=nextWeek.getUTCMonth()!==start.getUTCMonth()?'Last':['First','Second','Third','Fourth'][Math.floor((day-1)/7)];
   }
  }
 const range={kind};
 if(kind==='count')range.count=recNumber(prefix+'Count',999,personal?'Количество событий':'Количество встреч');
 else if(kind==='date'){
  if(!recDate(endDate))throw Error('Укажите допустимую дату окончания повтора.');
  const start=new Date(startValue);
  if(Number.isFinite(start.getTime())&&endDate<start.toISOString().slice(0,10))throw Error(`Дата окончания повтора не может быть раньше даты начала ${personal?'события':'встречи'} по UTC.`);
  range.end=endDate;
 }else if(kind!=='none')throw Error('Выберите условие окончания повтора.');
 return {...recurrence,range};
}
function recurrenceForecast(recurrence,dates){
 if(!recurrence||!Array.isArray(dates)||!dates.length)return '';
 const first=dates.slice(0,3);
 for(const [i,day] of first.entries())if(typeof day!=='string'||day.startsWith('0000-')||!recDate(day)||(i&&day<=first[i-1]))return '';
 return `\nПервые даты: ${first.join(', ')} (расчёт по правилу, без учёта исключений сервера).`;
}
function recurrenceSummary(recurrence,personal=false){
 if(!recurrence)return 'Повтор: нет';
 const {type,interval,days,dayOfMonth,range}=recurrence;
 const period=type==='Daily'?'дн.':type==='Weekly'?'нед.':'мес.';
 const pattern=type==='Daily'?'ежедневно':type==='Weekly'?'еженедельно':'ежемесячно';
 const detail=type==='Weekly'?' — '+days.map(day=>recDays[day]).join(', '):type==='AbsoluteMonthly'?` — ${dayOfMonth}-го числа`:'';
 const ending=range.kind==='count'?`число ${personal?'событий':'встреч'}: ${range.count}`:range.kind==='date'?`до ${range.end.split('-').reverse().join('.')} включительно`:'без окончания';
 if(type==='RelativeMonthly'||type==='AbsoluteYearly'||type==='RelativeYearly'){
  const month=['January','February','March','April','May','June','July','August','September','October','November','December'].indexOf(recurrence.month)+1;
  const which={First:'1-й',Second:'2-й',Third:'3-й',Fourth:'4-й',Last:'последний'}[recurrence.index];
  const label=type==='RelativeMonthly'?`каждые ${interval} мес.`:'ежегодно';
  const day=type==='AbsoluteYearly'?String(dayOfMonth).padStart(2,'0')+'.'+String(month).padStart(2,'0'):
    `${which} день недели: ${recDays[days[0]]}`+(month?`, месяц ${month}`:'');
  return `Повтор: ${label} — ${day}; ${ending}`;
 }
 return `Повтор: ${interval===1?pattern:`каждые ${interval} ${period}`}${detail}; ${ending}`;
}
function syncMeetingRecurrenceDisabled(){
 const disabled=busy||meetingAllDay();
 for(const id of [...Object.keys(recDefaults),...recDayKeys.map(day=>'rec'+day)]){const field=$(id);if(field)field.disabled=disabled;}
}
function refreshRecurrence(){
 updateRecDefaults();
 const allDay=meetingAllDay(),type=$('recPattern')?.value||'',kind=$('recEndKind')?.value||'none';
 const showOptions=!allDay&&!!type;
 for(const [id,visible] of [['recOptions',showOptions],['recDays',showOptions&&type==='Weekly'],['recDayOfMonthRow',showOptions&&type==='AbsoluteMonthly'],['recCountRow',showOptions&&kind==='count'],['recEndDateRow',showOptions&&kind==='date']]){
  const el=$(id);if(el)el.hidden=!visible;
 }
 syncMeetingRecurrenceDisabled();
 const allDayReason='Повтор недоступен для встречи на весь день.';
 let recurrence,error='';
 if(allDay){if(type)error=allDayReason+' Чтобы убрать повтор, сначала вернитесь к встрече по часам.';}
 else try{recurrence=recurrenceInput(type,kind);}catch(e){error=e.message;}
 const text=error||(allDay?allDayReason:'');
 const message=$('recMessage'),summary=$('recSummary');
 if(message&&message.textContent!==text)message.textContent=text;
 if(summary){summary.hidden=!!text;if(!text)summary.textContent=recurrenceSummary(recurrence);}
 return {recurrence,error};
}
function changeMeetingDateMode(){
 syncMeetingDates();refreshRecurrence();
 if(!meetingAllDay())return;
 const guard=PlannerUI.guard();
 if(guard||PlannerUI.stale()){
  if(guard)PlannerUI.invalidate();
  $('plannerPanel').open=true;tell(allDayPlanConflict);
 }
}
function bindRecurrence(){
 $('recPattern')?.addEventListener?.('change',refreshRecurrence);
 $('recEndKind')?.addEventListener?.('change',refreshRecurrence);
 for(const id of ['recInterval','recCount','recEndDate','start'])$(id)?.addEventListener?.('input',refreshRecurrence);
 $('recDayOfMonth')?.addEventListener?.('input',()=>{recMonthEdited=true;refreshRecurrence();});
 for(const day of recDayKeys)$('rec'+day)?.addEventListener?.('change',()=>{recDaysEdited=true;refreshRecurrence();});
 // Планировщик подставляет время программно, не посылая input.
 $('plannerPanel')?.addEventListener?.('click',e=>{if(tab()==='new'&&e.target?.closest?.('button[data-index]'))refreshRecurrence();});
}
/* У каждой формы свой список исходящих вложений; смена контекста требует согласия на потерю списка. */
const outFileLimit=50*1024*1024,outTotalLimit=100*1024*1024,outCountLimit=20;
function readOutFile(reader,file){
 return new Promise((resolve,reject)=>{
  reader.onload=()=>{
   const result=reader.result,header=typeof result==='string'&&/^data:[^,]*;base64,/i.exec(result);
   if(header)resolve(result.slice(header[0].length));else reject();
  };
  reader.onerror=reader.onabort=()=>reject();
  reader.readAsDataURL(file);
 });
}
function outBytes(base64){return base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);}
function outgoingAttachments({form,box,input,status,list}){
 const files=new Map(),savedRejections=new Map();
 const fallback='Уберите отклонённый файл или выберите файлы заново.';
 let reading=null,rejection='',reviewStatus=null;
 function tellStatus(text){if(status)status.textContent=text;}
 function pickerButton(){return box?.querySelector?.('button');}
 function clear(){
  const reader=reading?.reader;reading=null;reader?.abort();
  files.clear();rejection='';reviewStatus=null;
  if(input)input.value='';
  list?.replaceChildren();tellStatus('');
 }
 function append(name){
  const row=document.createElement('li'),text=document.createElement('span'),remove=document.createElement('button');
  text.textContent=name;remove.type='button';remove.textContent='Убрать';remove.setAttribute('aria-label','Убрать: '+name);
  remove.onclick=()=>{
   if(busy||reading)return;
   const next=row.nextElementSibling?.lastElementChild;
   files.delete(name);if(!files.size)rejection='';row.remove();
   tellStatus(rejection||'Убрано: '+name+'.');(next||pickerButton())?.focus();
  };
  row.append(text,remove);list.append(row);
 }
 async function pick(){
  const selected=Array.from(input.files||[]);input.value='';
  if(!selected.length||busy||reading||form.hidden||pending)return;
  const batch={reader:null,names:selected.map(file=>file.name.trim()).filter(Boolean)};reading=batch;
  const sizes=new Map(Array.from(files,([name,{base64}])=>[name,outBytes(base64)]));
  let total=0;for(const size of sizes.values())total+=size;
  tellStatus('Чтение вложений…');
  // Сначала проверяем всю порцию на копии размеров, не меняя черновик.
  const plan=selected.map(file=>{
   const {size}=file,name=file.name.trim(),exists=sizes.has(name),nextTotal=total-(sizes.get(name)||0)+size;
   let reason='';
   if(!name)reason='У каждого вложения должно быть имя.';
   else if(size>outFileLimit)reason='размер файла больше 50 МиБ';
   else if(!exists&&sizes.size>=outCountLimit)reason='не больше 20 файлов';
   else if(nextTotal>outTotalLimit)reason='общий размер больше 100 МиБ';
   else{sizes.set(name,size);total=nextTotal;}
   return {file,name,exists,reason};
  });
  const staged=new Map();
  for(const item of plan){
   if(item.reason)continue;
   const {file,name}=item;
   try{
    batch.reader=new FileReader();
    const base64=await readOutFile(batch.reader,file);
    if(reading!==batch)return;
    staged.set(name,{name,contentType:file.type||'application/octet-stream',base64});
   }catch{
    if(reading!==batch)return;
    item.reason='не удалось прочитать файл';
   }
  }
  const messages=plan.filter(({reason})=>reason).map(({name,reason})=>name?`«${name}»: ${reason}.`:reason);
  reading=null;rejection='';
  if(messages.length){
   messages.push('Чтобы продолжить, выберите файлы заново или уберите ненужное вложение.');
   rejection=messages.join('\n');
  }
  else{
   for(const [name,attachment] of staged){
    const exists=files.has(name);files.set(name,attachment);
    if(!exists)append(name);
   }
   for(const {name,exists} of plan)if(exists)messages.push(`«${name}»: прежнее вложение заменено.`);
   messages.push(`Выбрано файлов: ${files.size}.`);
  }
  tellStatus(messages.join('\n'));
 }
 function bind(){
  const button=pickerButton();
  if(!input||!button)return;
  button.onclick=()=>{if(!busy&&!reading)input.click();};
  input.onchange=pick;
  form.addEventListener('reset',clear);
 }
 function ready(){
  if(reading){tellStatus('Идёт чтение вложений. Отправка невозможна до окончания чтения.');return false;}
  if(rejection&&status&&status.textContent!==rejection&&status.textContent!==fallback)tellStatus(fallback);
  return !rejection;
 }
 return {bind,clear,ready,hasDraft:()=>!!(reading||files.size||rejection),
  switchWarning(){
   const names=[...new Set([...files.keys(),...(reading?.names||[])])];
   return (names.length?' Вложения не сохранятся: '+names.map(name=>`«${name}»`).join(', ')+'.':reading?' Незавершённое чтение вложений будет отменено.':'')+
    (rejection?' Отказ выбора вложений останется в этом черновике.':'');
  },
  leave(key){if(key&&rejection)savedRejections.set(key,rejection);clear();},
  enter(key){rejection=savedRejections.get(key)||'';savedRejections.delete(key);tellStatus(rejection);},
  suspend(){reviewStatus=status?.textContent??'';list?.replaceChildren();tellStatus('');},
  resume(){if(reviewStatus===null)return;for(const name of files.keys())append(name);tellStatus(reviewStatus);reviewStatus=null;},
  addTo(draft){if(files.size)draft.attachments=[...files.values()];}};
}
const meetingAttachments=outgoingAttachments({form:$('newForm'),box:$('outAttachments'),input:$('outAttachPick'),status:$('outAttachStatus'),list:$('outAttachList')});
const pAttachmentField=name=>$('p'+name);
const personalAttachments=outgoingAttachments({form:$('personalForm'),box:pAttachmentField('Attachments'),input:pAttachmentField('AttachPick'),status:pAttachmentField('AttachStatus'),list:pAttachmentField('AttachList')});
function attachmentSwitchWarning(){const mode=tab();return (mode==='new'?meetingAttachments:mode==='personal'?personalAttachments:null)?.switchWarning()||'';}
function appendAttachmentSummary(summary,files=[]){
 const {count,names,bytes}=summary??{
  count:files.length,names:files.map(({name})=>name),bytes:files.reduce((total,{base64})=>total+outBytes(base64),0)
 };
 if(!Number.isInteger(count)||count<0||!Number.isFinite(bytes)||bytes<0||
    !Array.isArray(names)||names.length!==count||names.includes(undefined)||names.some(name=>typeof name!=='string')){
  resetReview();
  tell('Сводка о вложениях неполная. Повторите предпросмотр.');
  return false;
 }
 if(count){
  const size=(bytes/(1024*1024)).toFixed(1).replace('.',',');
  $('reviewText').textContent+=`\nВложения (${count}): ${names.join(', ')} (${size} МиБ)`;
 }
 return true;
}
/* Drafts live only in this page's memory, keyed by mailbox and tab. Nothing is written to disk. */
const fieldNames=['subject','body','location','start','end','required','optional','resources','reminder','busy','sensitivity','categories'];
function tab(){return $('orgPanel').hidden?($('replyPanel').hidden?($('personalForm').hidden?'new':'personal'):'reply'):'manage';}
function ownerKey(){return String($('owner').value||'');}
let meetingDefaultTimes;
function fields(){const o={};for(const k of fieldNames)o[k]=$(k).value;if(tab()==='new')o.defaultTimes=meetingDefaultTimes;return o;}
function filled(f){return (f.busy||'Busy')!=='Busy'||(f.sensitivity||'Normal')!=='Normal'||
 (f.defaultTimes&&(f.start!==f.defaultTimes[0]||f.end!==f.defaultTimes[1]))||
 ['subject','body','location','required','optional','resources','reminder','categories'].some(k=>String(f[k]||'').trim()!=='');}
/* Personal appointment: no attendees exist, so nothing can be invited. */
const pRecBlock='pRecurrenceBlock',pRecPrefix='pRec',pRec=suffix=>$(pRecPrefix+suffix);
const pRecDefaults={Pattern:'',Interval:'1',DayOfMonth:'',EndKind:'none',Count:'1',EndDate:''};
const pRecFields=Object.keys(pRecDefaults);
let pRecDaysEdited=false,pRecMonthEdited=false,pRecDefaultDate;
function syncPersonalRecurrenceDisabled(){
 if(!$(pRecBlock))return;
 const disabled=busy||!!$('pAllDay')?.checked;
 for(const name of [...pRecFields,...recDayKeys]){const field=pRec(name);if(field)field.disabled=disabled;}
}
function personalRecFormState(){
 const values={};for(const name of pRecFields)values[name]=pRec(name)?.value??pRecDefaults[name];
 return {values,days:recDayKeys.filter(day=>pRec(day)?.checked),pRecDaysEdited,pRecMonthEdited};
}
function restorePersonalRecForm(state){
 pRecDaysEdited=!!state?.pRecDaysEdited;pRecMonthEdited=!!state?.pRecMonthEdited;pRecDefaultDate=undefined;
 for(const name of pRecFields){const field=pRec(name);if(field)field.value=state?.values[name]??pRecDefaults[name];}
 for(const day of recDayKeys){const field=pRec(day);if(field)field.checked=!!state?.days.includes(day);}
 refreshPersonalRecurrence();
}
function refreshPersonalRecurrence(){
 if(!$(pRecBlock))return {};
 const startValue=$('pStart')?.value||'',startDate=startValue.slice(0,10);
 if(startDate!==pRecDefaultDate){
  pRecDefaultDate=startDate;
  const date=recDate(startDate);
  if(!pRecDaysEdited)for(const day of recDayKeys){const field=pRec(day);if(field)field.checked=!!date&&day===recWeek[date.getUTCDay()];}
  const month=pRec('DayOfMonth');if(month&&!pRecMonthEdited)month.value=date?String(date.getUTCDate()):'';
 }
 const allDay=!!$('pAllDay')?.checked,type=pRec('Pattern')?.value||'',kind=pRec('EndKind')?.value||'none';
 const showOptions=!allDay&&!!type;
 for(const [name,visible] of [['Options',showOptions],['Days',showOptions&&type==='Weekly'],['DayOfMonthRow',showOptions&&type==='AbsoluteMonthly'],['CountRow',showOptions&&kind==='count'],['EndDateRow',showOptions&&kind==='date']]){
  const row=pRec(name);if(row)row.hidden=!visible;
 }
 syncPersonalRecurrenceDisabled();
 let recurrence,error='';
 if(!allDay)try{recurrence=recurrenceInput(type,kind,{prefix:pRecPrefix,startValue,endDate:pRec('EndDate')?.value||'',personal:true});}catch(e){error=e.message;}
 const text=allDay?'Повтор недоступен для событий на весь день.':error;
 const message=pRec('Message'),summary=pRec('Summary');
 if(message&&message.textContent!==text)message.textContent=text;
 if(summary){summary.hidden=!!text;summary.textContent=text?'':recurrenceSummary(recurrence,true);}
 return {recurrence,error};
}
function bindPersonalRecurrence(){
 for(const name of ['Pattern','EndKind'])pRec(name)?.addEventListener?.('change',refreshPersonalRecurrence);
 for(const name of ['Interval','Count','EndDate'])pRec(name)?.addEventListener?.('input',refreshPersonalRecurrence);
 pRec('DayOfMonth')?.addEventListener?.('input',()=>{pRecMonthEdited=true;refreshPersonalRecurrence();});
 for(const day of recDayKeys)pRec(day)?.addEventListener?.('change',()=>{pRecDaysEdited=true;refreshPersonalRecurrence();});
 const start=$('pStart'),end=$('pEnd');
 for(const event of ['input','change']){
  start?.addEventListener?.(event,changePersonalStart);
  end?.addEventListener?.(event,()=>{if(!$('pAllDay').checked)personalEndEdited=true;clearPersonalBoundOrderMessage();});
 }
 start?.setAttribute?.('aria-keyshortcuts','Alt+Home');
 start?.setAttribute?.('title','Alt+Home — перенести начало на сегодня');
 start?.addEventListener?.('keydown',personalStartToday);
 $('pAllDay')?.addEventListener?.('change',changePersonalDateMode);
}
const personalDateFields=['pStart','pEnd'];
const personalDateValues=()=>personalDateFields.map(id=>$(id).value);
let personalTimes=[],personalDays=null,personalDefaultTimes=[];
let personalStartAnchor='',personalEndEdited=false;
function personalDateMillis(value,allDay){
 if(allDay)return recDate(value)?.getTime();
 try{return Date.parse(localIso({value}));}catch{return undefined;}
}
function personalBoundMillis(value,allDay){
 if(allDay)return recDate(value)?.getTime();
 // datetime-local сравнивается по местным показаниям часов, без смещения часового пояса.
 if(!value||!/^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value)||!recDate(value.slice(0,10)))return NaN;
 return Date.parse(value.replace(' ','T')+'Z');
}
const personalBoundOrderMessage='Окончание не перенесено: ограничение даты не даёт сохранить длительность. Проверьте даты начала и окончания.';
function boundedPersonalDate(field,value,other,allDay,isStart){
 if(!field.min&&!field.max)return value;
 const min=personalBoundMillis(field.min,allDay),max=personalBoundMillis(field.max,allDay);
 if(min>max)return null;
 const next=personalBoundMillis(value,allDay),below=next<min;
 if(!below&&!(next>max))return value;
 const edge=below?min:max,opposite=personalBoundMillis(other,allDay);
 // null — не менять поле, если ограничение нарушает порядок дат.
 return (isStart?edge>=opposite:edge<=opposite)?null:below?field.min:field.max;
}
// Предупреждение о несогласованном интервале снимается, когда пользователь сам его исправил.
function clearPersonalBoundOrderMessage(){
 const message=$('pMessage');
 if(!message||message.textContent!==personalBoundOrderMessage)return;
 const [start,end]=personalDateValues(),allDay=$('pAllDay').checked;
 const from=personalBoundMillis(start,allDay),to=personalBoundMillis(end,allDay);
 if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)return;
 if(boundedPersonalDate($('pStart'),start,end,allDay,true)!==start)return;
 if(boundedPersonalDate($('pEnd'),end,start,allDay,false)!==end)return;
 message.textContent='';
}
function changePersonalStart(){
 const [start,end]=personalDateValues(),allDay=$('pAllDay').checked;
 if(start!==personalStartAnchor){
  const next=personalDateMillis(start,allDay);
  if(Number.isFinite(next)){
   if(allDay||!personalEndEdited){
    // Для дат считаем календарные дни по UTC, для времени — фактически прошедшие минуты.
    const span=personalDateMillis(end,allDay)-personalDateMillis(personalStartAnchor,allDay);
    if(span>0){
     const shifted=new Date(next+span);
     const field=$('pEnd');
     if(field.min||field.max){
      const value=boundedPersonalDate(field,allDay?shifted.toISOString().slice(0,10):formatLocal(shifted),start,allDay,false);
      const message=$('pMessage');
      if(value===null&&message)message.textContent=personalBoundOrderMessage;
      if(value!==null)field.value=value;
     }else{
      $('pEnd').value=allDay?shifted.toISOString().slice(0,10):formatLocal(shifted);
     }
    }
   }
   personalStartAnchor=start;
  }
 }
 clearPersonalBoundOrderMessage();
 refreshPersonalRecurrence();
}
function personalStartToday(e){
 if(e.defaultPrevented||!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.key!=='Home')return;
 e.preventDefault();
 const start=$('pStart'),today=formatLocal(new Date()).slice(0,10),allDay=$('pAllDay').checked;
 const value=boundedPersonalDate(start,allDay?today:today+(start.value||personalStartAnchor||personalDefaultTimes[0]).slice(10),$('pEnd').value,allDay,true);
 if(value===null)return;
 start.value=value;
 changePersonalStart();
}
function setPersonalDateMode(allDay,values){
 for(const [i,id] of personalDateFields.entries()){
  const field=$(id);
  field.type=allDay?'date':'datetime-local';
  field.value=values[i];
  if(allDay)field.setAttribute?.('aria-describedby','pAllDayHint');
  else field.removeAttribute?.('aria-describedby');
 }
 personalStartAnchor=$('pStart').value;
 const startLabel=$('pStartLabel'),endLabel=$('pEndLabel'),hint=$('pAllDayHint');
 if(startLabel)startLabel.textContent=allDay?'Дата начала':'Начало';
 if(endLabel)endLabel.textContent=allDay?'Дата окончания (не включается)':'Окончание';
 if(hint)hint.hidden=!allDay;
}
function changePersonalDateMode(){
 const allDay=$('pAllDay').checked;
 if(allDay){
  const times=personalDateValues(),days=times.map(value=>value.slice(0,10));
  // Сохраняем оба ввода: новые даты по часам задают новый диапазон на весь день.
  if(personalDays&&days.every((day,i)=>day===personalTimes[i]?.slice(0,10)))setPersonalDateMode(true,personalDays);
  else{
   const start=days[0]===days[1]&&recDate(days[0]);
   if(start){start.setUTCDate(start.getUTCDate()+1);days[1]=start.toISOString().slice(0,10);}
   setPersonalDateMode(true,days);
  }
  personalTimes=times;
 }else{
  personalDays=personalDateValues();
  setPersonalDateMode(false,personalTimes);
 }
 refreshPersonalRecurrence();
}
const personalDrafts=new Map(),pText=['pSubject','pBody','pLocation','pCategories','pReminder'],busyLabel={Free:'Свободно',Tentative:'Под вопросом',Busy:'Занято',OOF:'Нет на месте'},sensLabel={Normal:'Обычный',Personal:'Личный',Private:'Частный',Confidential:'Конфиденциальный'};
function coverageBoundary(ms){
 const d=new Date(ms),pad=(n,width=2)=>String(n).padStart(width,'0');
 const day=`${pad(d.getDate())}.${pad(d.getMonth()+1)}.${pad(d.getFullYear(),4)}`;
 const time=`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
 const fraction=d.getMilliseconds()?'.'+pad(d.getMilliseconds(),3):'';
 return `${day} ${time}${fraction} ${localOffset(d)}`;
}
function coverageText(copy){
 const {from,to,last,state,stale}=copy&&typeof copy==='object'&&!Array.isArray(copy)?copy:{};
 const valid=ms=>Number.isInteger(ms)&&Number.isFinite(new Date(ms).getTime());
 const bounds=valid(from)&&valid(to)&&from<to,published=valid(last)&&last>0&&last<=Date.now();
 const period=bounds?`Период копии: с ${coverageBoundary(from)} до ${coverageBoundary(to)} (не включая)`:'Период копии неизвестен';
 const publication=published?`Публикация: ${localInstant(new Date(last))}`:'Время публикации неизвестно';
 const completeness=state==='partial'?'Копия неполная':
  state==='complete'&&bounds&&published&&stale===false?'Период загружен полностью':'Полнота неизвестна';
 return `${period} · ${publication} · ${completeness}`+(stale===true?' · Копия устарела':'');
}
// Просмотр не блокирует переходы: при смене контекста забываем и запрос, и его результат.
const personalMail=new Map();
// Без полного набора методов, включая отзыв токена, доступно только чтение.
function personalSubjectEditor(){
 const {personalSubjectStage:stage,personalSubjectConfirm:confirm,personalSubjectDiscard:discard}=api;
 if(typeof stage!=='function'||typeof confirm!=='function'||typeof discard!=='function')return null;
 return {stage:stage.bind(api),confirm:confirm.bind(api),discard:discard.bind(api)};
}
function personalDeleteEditor(){
 const {personalDeleteStage:stage,personalDeleteDiscard:discard}=api;
 if(typeof stage!=='function'||typeof discard!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api)};
}
function personalDaysEditor(){
 const {personalDaysStage:stage,personalDaysDiscard:discard,personalDaysConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalBusyEditor(){
 if(typeof api.personalBusyReconcile!=='function'||typeof api.personalEditPending!=='function')return null;
 const {personalBusyStage:stage,personalBusyDiscard:discard,personalBusyConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalReminderEditor(){
 if(typeof api.personalReminderCheck!=='function'||typeof api.personalReminderReconcile!=='function'||typeof api.personalEditPending!=='function')return null;
 const {personalReminderStage:stage,personalReminderDiscard:discard,personalReminderConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalSensitivityEditor(){
 if(typeof api.personalSensitivityCheck!=='function'||typeof api.personalSensitivityReconcile!=='function'||typeof api.personalEditPending!=='function')return null;
 const {personalSensitivityStage:stage,personalSensitivityDiscard:discard,personalSensitivityConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalCategoriesEditor(){
 if(typeof api.personalCategoriesCheck!=='function'||typeof api.personalCategoriesReconcile!=='function'||typeof api.personalEditPending!=='function')return null;
 const {personalCategoriesStage:stage,personalCategoriesDiscard:discard,personalCategoriesConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalDetailsEditor(){
 if(typeof api.personalDetailsCheck!=='function'||typeof api.personalDetailsReconcile!=='function'||typeof api.personalEditPending!=='function')return null;
 const {personalDetailsStage:stage,personalDetailsDiscard:discard,personalDetailsConfirm:confirm}=api;
 if(typeof stage!=='function'||typeof discard!=='function'||typeof confirm!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api),confirm:confirm.bind(api)};
}
function personalDescriptionEditor(){
 if(!('personalDescriptionStage' in api)||!('personalDescriptionDiscard' in api))return null;
 const {personalDescriptionStage:stage,personalDescriptionDiscard:discard}=api;
 if(typeof stage!=='function'||typeof discard!=='function')return null;
 return {stage:stage.bind(api),discard:discard.bind(api)};
}
function checkSchedulePair(...args){return api.personalSchedulePairCheck(...args);}
function personalSchedulePairEditor(){
 if(typeof api.personalSchedulePairStage!=='function'||typeof api.personalSchedulePairDiscard!=='function')return null;
 // Проверяем методы заново, но для отзыва сохраняем функцию, доступную перед Stage.
 function bound(method){return typeof method==='function'?method.bind(api):null;}
 return {
  get stage(){return bound(api.personalSchedulePairStage);},
  get discard(){return bound(api.personalSchedulePairDiscard);}
 };
}
function bindPersonalBrowser(editor=personalSubjectEditor(),deleteEditor=personalDeleteEditor(),daysEditor=personalDaysEditor(),busyEditor=personalBusyEditor(),reminderEditor=personalReminderEditor(),sensitivityEditor=personalSensitivityEditor(),categoriesEditor=personalCategoriesEditor(),detailsEditor=personalDetailsEditor(),descriptionEditor=personalDescriptionEditor(),
 schedulePairCheck=typeof api.personalSchedulePairCheck==='function'?checkSchedulePair:null,schedulePairEditor=nativePairEditor,fileAdapter=null,descriptionAdapter=null,previewAdapter=null){
 const pairAvailable=()=>typeof schedulePairCheck==='function'&&
  (schedulePairCheck!==checkSchedulePair||typeof api.personalSchedulePairCheck==='function');
 const pairReviewAvailable=()=>typeof schedulePairEditor?.stage==='function'&&
  typeof schedulePairEditor.discard==='function'&&pairAvailable();
 const pairWriteAvailable=()=>schedulePairCheck===checkSchedulePair&&schedulePairEditor===nativePairEditor&&
  pairReviewAvailable()&&typeof api.personalSchedulePairConfirm==='function'&&
  typeof api.personalSchedulePairReconcile==='function'&&typeof api.personalEditPending==='function';
 const pairWriteBound=pairWriteAvailable();
 const pairWritable=()=>pairWriteBound&&pairWriteAvailable()&&!meetingWritesBlocked()&&!$('writeWarning')?.textContent&&!warning;
 const editableDescription=typeof descriptionEditor?.stage==='function'&&typeof descriptionEditor.discard==='function';
 const panel=$('pBrowse'),list=$('pList'),select=$('pCandidate'),open=$('pOpen'),status=$('pBrowseStatus'),detail=$('pDetail');
 const pSearch=$('pSearch'),count=$('pCount'),coverage=$('pCoverage');
 if(!panel||!list||!select||!open||!status||!detail||!pSearch||!count||!coverage)return;
 const draft=$('pSubjectDraft'),subject=$('pNewSubject'),actions=$('pSubjectActions'),diff=$('pSubjectDiff');
 const canCompare=draft&&subject&&actions?.replaceChildren&&diff;
 const placeBox=$('pLocationDraft'),place=$('pNewLocation'),erase=$('pClearLocation'),checkPlace=$('pCheckLocation'),placeDiff=$('pLocationDiff');
 const hasPlace=placeBox&&place&&erase&&checkPlace&&placeDiff;
 const placeActions=$('pLocationActions');
 let checkingPlace=false,placeToken=null,placeStage=null,refreshPlace=null,preparingPlace=null;
 function placeButton(label,description){
  const button=document.createElement('button');button.type='button';button.textContent=label;
  button.setAttribute?.('aria-describedby',description);return button;
 }
 let warning=null,textVersion=0;
 function cancelNavigation(){
  if(checkingCardSwitch)textVersion++;
  cancelCardSwitch();dismiss();
 }
 function textChanged(){
  cancelNavigation();schedule?.reset();invalidateDetails();
 }
 // В том же наборе полей могут быть открыты и отдельные обзоры.
 // Пока пользователь решает, оставаться ли, не забираем их токены.
 function decidingNavigation(){return !!warning||!!pendingSwitch?.checkCard||checkingCardSwitch;}
 function dismiss(){
  if(!warning)return;
  warning.hidden=true;warning.remove?.();warning=null;
  schedule?.pauseSave(false);
 }
 function showDescription(before,target){
  if(typeof before!=='string'||pageClosed)return;
  const box=document.createElement('fieldset'),legend=document.createElement('legend');
  box.id='pDescriptionDraft';legend.textContent='Локальный черновик описания';
  const hint=document.createElement('p'),label=document.createElement('label'),edit=document.createElement('textarea');
  hint.id='pDescriptionHint';hint.className='hint';
  hint.textContent='Это текстовое представление. Исходный формат не проверен. Сравнение выполняется только здесь. Ничего не сохранено.';
  edit.id=edit.name='pEditDescription';edit.rows=5;edit.maxLength=16000;edit.autocomplete='off';edit.value=before;
  edit.setAttribute?.('aria-describedby',hint.id);
  label.htmlFor=edit.id;label.textContent='Описание события';
  const compare=placeButton('Сравнить описание',hint.id),reset=placeButton('Сбросить черновик описания',hint.id);
  const result=document.createElement('pre');result.id='pDescriptionDiff';result.setAttribute?.('role','status');
  if(result.style){result.style.whiteSpace='pre-wrap';result.style.overflowWrap='anywhere';}
  const {key,id,owner,revision}=target;
  const hasCheck=()=>'personalDescriptionCheck' in api&&typeof api.personalDescriptionCheck==='function';
  const validRef=v=>valid(v)&&v.length>0&&v.length<=4096&&!/\s/u.test(v);
  const eligible=validRef(key)&&validRef(id)&&valid(before)&&optionAvailable(target);
  const check=hasCheck()&&eligible?placeButton('Сверить описание',hint.id):null;
  if(check){
   check.id='pCheckDescription';
   hint.textContent='Это текстовое представление. Исходный формат не проверен. Сравнение выполняется здесь, сверка проверяет исходный текст в Exchange. Ничего не сохранено.';
  }
  hint.textContent+=' Сохранение описания недоступно: нельзя гарантировать сохранность исходного форматирования (HTML/RTF) и вложений.';
  const initialHint=hint.textContent,allowedHint='Доступно сохранение обычного текста после проверки всех вложений. Для записи выберите «Сохранить текст описания» и подтвердите результат обзора.';
  box.append(legend,hint,label,edit,compare,reset);
  if(check)box.append(check);
  box.append(result);panel.append(box);
  const active=()=>target===card&&target.current()&&!target.submitted&&!pageClosed&&!confirming&&!busy&&!pending&&
   !deleteReview&&!panel.hidden&&!detail.hidden&&!box.hidden&&!box.disabled&&
   personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase();
  let request=null,remote=false,stage=null,review=null;
  const available=()=>active()&&!meetingWritesBlocked()&&hasCheck()&&!reviewBusy()&&!reconciling;
  // textarea нормализует переводы строк. Сравнение для блокировки — с видимым исходным
  // значением; для сверки и обзора по-прежнему требуется точный допустимый текст.
  const initialText=edit.value,dirty=()=>edit.value!==initialText;
  const {filter}=target,form=$('personalForm'),mailbox=$('owner');
  let version=0;
  function switchSnapshot(){
   if(request){request=null;remote=false;}
   if(review&&!review.token)release();
   sync();
   const creation=()=>JSON.stringify([personalFields(),personalDateValues(),personalRecFormState()]);
   const text=edit.value,mark=version,overview=review,token=review?.token,fields=creation();
   return ()=>target===card&&!pageClosed&&!target.submitted&&!pending&&bound===key+'|personal'&&tab()==='personal'&&
    !panel.hidden&&!detail.hidden&&!box.hidden&&$('owner')===mailbox&&$('personalForm')===form&&
    $('pCandidate')===select&&$('pSearch')===pSearch&&$('pDetail')===detail&&$('pBrowse')===panel&&
    select.value===id&&pSearch.value===filter&&edit.value===text&&version===mark&&creation()===fields&&
    review===overview&&review?.token===token&&personalMail.get(key)?.toLowerCase()===owner.toLowerCase();
  }

  const changed=()=>valid(edit.value)&&dirty();
  const canReview=()=>active()&&optionAvailable(target)&&!loading&&!reconciling&&!otherOptionsDirty()&&fieldsAndDatesClean(target);
  function discard(token){
   if(token)try{Promise.resolve(descriptionEditor.discard(token)).catch(()=>{});}catch{}
  }
  function release(){
   cancelCardSwitch();
   const old=review;review=null;
   removeDetailsButton(old?.back);discard(old?.token);result.textContent='';
  }
  function sync(){
   if(warning&&warning!==deleteReview?.notice&&!active())dismiss();
   hint.textContent=(target.content?.formatted?`Можно изменить один фрагмент ${target.content.format} здесь или несколько по отдельности ниже. Верните исходный текст, чтобы снова открыть раздельную правку.`:target.content?.editable?allowedHint:initialHint)+(dirty()?' Чтобы изменить другие поля или удалить событие, верните исходное описание или нажмите «Сбросить черновик описания».':'');
   // Блокировка формы на время inspect сама по себе не отменяет обзор.
   if(review&&(edit.value!==review.after||meetingWritesBlocked()||(!checkingCardSwitch&&!canReview())))release();
   if(editableDescription&&eligible&&!review&&!box.hidden){
    if(!stage){
     const button=stage=placeButton('Подготовить обзор описания',hint.id);
     button.onclick=()=>{if(stage===button&&!button.disabled&&visible(button))return prepare();};
     box.append(button);
    }
    stage.disabled=!!warning||!!request||reviewBusy()||!changed()||!canReview();
   }
   if(!check)return;
   const ready=available();
   if(!ready&&remote){request=null;remote=false;result.textContent='';}
   check.disabled=!!warning||!ready||!!request||!changed();
  }
  // Отдельная локальная копия именно видимого текста. Не выдаём её за
  // исходный HTML/RTF и не создаём ни токена, ни записи в журнале.
  let textUrl=null,timer=null;
  function revokeText(){
   if(timer!==null){clearTimeout(timer);timer=null;}
   if(textUrl!==null){const old=textUrl;textUrl=null;URL.revokeObjectURL(old);}
  }
  if(typeof Blob==='function'&&typeof URL!=='undefined'&&typeof URL.createObjectURL==='function'&&
     typeof URL.revokeObjectURL==='function'&&typeof setTimeout==='function'&&typeof clearTimeout==='function'){
   const save=placeButton('Скачать черновик .txt',hint.id);
   target.revokeExport=()=>{
    save.disabled=true;save.title='Привязка изменилась. Откройте запись заново.';revokeText();
   };
   save.onclick=()=>{
    const text=edit.value;
    const live=()=>!save.disabled&&active()&&sameOptionView(target)&&!document.hidden&&target.descriptionDraft?.edit===edit&&
     !edit.disabled&&!review&&!request&&edit.value===text&&Array.from(panel.children).includes(box)&&
     Array.from(box.children).includes(save);
    if(!live())return;
    if(!valid(text)){result.textContent='Нельзя выгрузить этот черновик: проверьте длину и символы.';return;}
    revokeText();
    try{
     const blob=new Blob([text],{type:'text/plain;charset=utf-8'}),link=document.createElement('a');
     const next=URL.createObjectURL(blob);
     if(!live()){URL.revokeObjectURL(next);return;}
     textUrl=next;link.href=next;link.download='description.txt';
     link.onclick=e=>{if(!live()||textUrl!==next)e.preventDefault();};
     timer=setTimeout(()=>{if(textUrl===next)revokeText();},30000);
     link.click();
    }catch{revokeText();if(live())result.textContent='Не удалось подготовить текстовый файл. Черновик сохранён в форме.';}
   };
   box.append(save);
  }
  const invalidate=()=>{
   revokeText();version++;cancelCardSwitch();
   dismiss();
   request=null;remote=false;result.textContent='';
   if(review)release();
   syncReconcile();
  };
  edit.oninput=()=>{
   if(target!==card||box.hidden)return;
   target.days?.textChanged();invalidate();target.content?.onDraftInput?.();
  };
  reset.onclick=()=>{
   if(!active()||reset.disabled)return;
   edit.value=before;edit.oninput();
  };
  function valid(text){
   return typeof text==='string'&&text.length<=16000&&!/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff\p{Bidi_Control}]/u.test(text);
  }
  const difference=after=>`Было:\n${before}\n`+(after?`Стало:\n${after}`:'Стало: очистить описание.');
  compare.onclick=()=>{
   if(!active())return;
   invalidate();
   const after=edit.value;
   let summary;
   if(!valid(before)||!valid(after))summary='Нельзя сравнить описание: превышен предел в 16 000 единиц UTF-16 или есть недопустимые символы.';
   else if(after===before)summary='Нет изменений в описании.';
   else summary=difference(after);
   result.textContent=summary+'\nНичего не сохранено.';
  };
  if(check)check.onclick=async()=>{
   if(warning||pendingSwitch||request||!available()||!changed())return;
   const after=edit.value,mark={};
   request=mark;remote=true;result.textContent='';sync();syncOptionResets();
   let matched=false;
   try{matched=matchesChange(owner,before,await api.personalDescriptionCheck(key,id,before,after,revision),after);}catch{}
   if(request!==mark)return;
   request=null;sync();syncOptionResets();
   if(!remote||edit.value!==after)return;
   result.textContent=matched?`Описание сверено. Исходный формат не проверен.\n${difference(after)}\nНичего не сохранено.`:
    'Не удалось сверить описание. Ничего не сохранено.';
  };
  async function prepare(){
   if(warning||request||review||reviewBusy()||!changed()||!canReview())return;
   cancelCardSwitch();
   const after=edit.value,mark=review={after};
   removeDetailsButton(stage);stage=null;remote=false;result.textContent='';syncReconcile();
   const live=()=>review===mark&&canReview()&&edit.value===after;
   let token;
   try{
    const response=await runStage(()=>descriptionEditor.stage(key,id,before,after,revision),live);
    token=stageToken(response);
    if(!live()||!matchesChange(owner,before,response,after,'token'))throw Error();
   }catch{
    discard(token);
    if(review!==mark)return;
    const failed=live();release();syncReconcile();
    if(failed)result.textContent='Не удалось подготовить обзор описания. Ничего не сохранено.';
    return;
   }
   cancelCardSwitch();mark.token=token;
   result.textContent=`Обзор описания. Исходный формат не проверен.\n${difference(after)}\nНичего не сохранено.`;
   const back=mark.back=placeButton('Назад',hint.id+' '+result.id);
   back.onclick=()=>{if(review===mark){invalidate();edit.focus?.();}};
   box.append(back);if(!warning)back.focus?.();
  }
  return {box,edit,active,sync,dirty,switchSnapshot,get checking(){return !!request;},get reviewing(){return !!review;},syncInput(){
   edit.disabled=reset.disabled=confirming||!!target.days?.reviewing||(!review&&reviewBusy());
  },clear(){
   revokeText();dismiss();box.hidden=edit.disabled=true;edit.value='';request=null;remote=false;release();removeDetailsButton(stage);stage=null;
   edit.oninput=compare.onclick=reset.onclick=null;
   if(check)check.onclick=null;
   box.remove?.();target.descriptionDraft=null;
  }};
 }
 function matchesChange(owner,before,result,after,extra){
  const keys=['owner','before','after'];if(extra)keys.push(extra);
  return result&&typeof result==='object'&&!Array.isArray(result)&&Reflect.ownKeys(result).length===keys.length&&
   keys.every(k=>Object.hasOwn(result,k))&&result.owner===owner&&result.before===before&&result.after===after;
 }
 function stageToken(result){
  const token=result!=null&&Object.hasOwn(result,'token')?result.token:null;
  if(typeof token!=='string'||!token.trim()||/\s|[\x00-\x1f\x7f-\x9f]/u.test(token))throw Error();
  return token;
 }
 function discardPlace(token){
  if(token)try{Promise.resolve(api.personalLocationDiscard(token)).catch(()=>{});}catch{}
 }
 function resetPlaceReview(){
  const token=placeToken;placeToken=preparingPlace=placeStage=null;
  placeActions?.replaceChildren?.();discardPlace(token);
 }
 function clearLocation(){
  if(!hasPlace)return;
  refreshPlace=null;resetPlaceReview();
  placeBox.hidden=true;place.oninput=erase.onchange=checkPlace.onclick=null;
  place.value='';if(placeDiff.textContent)placeDiff.textContent='';erase.checked=place.disabled=false;
 }
 function showLocation({location:before,owner,revision},key,id,current){
  if(!hasPlace||typeof api.personalLocationPreview!=='function'||typeof before!=='string'||
     typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))return;
  let edit=0;
  const active=()=>current()&&checkPlace.onclick===compare&&!placeBox.hidden&&!placeBox.disabled;
  const report=text=>{placeDiff.textContent=text+' Изменения НЕ сохранены.';};
  function changed(){
   if(!current()||place.oninput!==changed)return;
   textChanged();edit++;placeDiff.textContent='';place.disabled=erase.checked;
   if(refreshPlace||categoriesReview||editableDetails||editableDescription)syncReconcile();
   card?.days?.textChanged?.();
   if(placeToken||preparingPlace)refreshPlace();
  }
  function validated(){
   const raw=place.value,clear=erase.checked,after=clear?'':raw.trim();
   if(!clear&&(!after||after.length>255||/[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff\p{Bidi_Control}]/u.test(raw)))
    return report('Укажите место в одну строку длиной до 255 символов или отметьте «Очистить место».');
   if(after===before.trim())return report('Место не изменилось.');
   const mark=++edit,live=()=>active()&&edit===mark&&raw===place.value&&clear===erase.checked;
   return {after,live,comparison:`До: ${before?`«${before}»`:'не указано'} → После: ${clear?'очистить':`«${after}»`}.`};
  }
  async function compare(){
   if(decidingNavigation()||checkingPlace||placeToken||preparingPlace||schedule?.reviewing||!active())return;
   const change=validated();if(!change)return;
   const {after,comparison}=change,version=textVersion;
   const live=()=>version===textVersion&&change.live();
   checkingPlace=checkPlace.disabled=true;placeDiff.textContent='';syncOptionResets();
   try{
    const result=await api.personalLocationPreview(key,id,before,after,revision);
    if(!live())return;
    if(!matchesChange(owner,before,result,after))throw Error();
    report(comparison);
   }catch{
    if(live())report('Не удалось сверить место. Откройте событие заново.');
   }finally{checkingPlace=false;syncReconcile();}
  }
  place.value=before;place.oninput=erase.onchange=changed;checkPlace.onclick=compare;placeBox.hidden=false;
  if(!placeActions?.replaceChildren||typeof api.personalLocationStage!=='function'||
     typeof api.personalLocationConfirm!=='function'||typeof api.personalLocationDiscard!=='function')return;
  refreshPlace=()=>{
   edit++;placeDiff.textContent='';resetPlaceReview();
   if(!meetingWritesBlocked()){
    const stage=placeButton('Подготовить сохранение места','pLocationHint');
    placeStage=stage;placeActions.replaceChildren(stage);
    stage.onclick=()=>{if(stage===placeStage)return prepare(stage);};
    status.textContent='Личное событие проверено по данным Exchange. Место можно сохранить отдельно после обзора.';
   }else status.textContent='Личное событие проверено по данным Exchange. Только просмотр.';
   syncReconcile();
  };
  async function prepare(stage){
   if(decidingNavigation()||!active()||meetingWritesBlocked()||reviewBusy()||reconciling||confirming||card?.days?.dirty()||optionsDirty())return;
   const change=validated();if(!change)return;
   const {after,comparison}=change;
   const live=()=>stage===placeStage&&!meetingWritesBlocked()&&change.live();
   const version=textVersion;
   preparingPlace=stage;syncReconcile();placeDiff.textContent='Готовим обзор…';
   let token;
   try{
    const result=await runStage(()=>api.personalLocationStage(key,id,before,after,revision),()=>version===textVersion&&live()&&!descriptionDirty());
    token=stageToken(result);
    if(version!==textVersion||!live()||descriptionDirty()||!matchesChange(owner,before,result,after,'token'))throw Error();
    placeToken=token;
   }catch(error){
    discardPlace(token);
    if(live())placeDiff.textContent=version!==textVersion?'':error===stageRefused?notSent:'Не удалось подготовить сохранение места. Откройте событие заново.';
    return;
   }finally{if(preparingPlace===stage)preparingPlace=null;syncReconcile();}
   const save=placeButton('Сохранить место','pLocationDiff'),back=placeButton('Назад','pLocationDiff');
   placeDiff.textContent=`Ящик: ${owner} · ${comparison} Без приглашений и без изменения темы. Изменения ещё не сохранены.`;
   placeActions.replaceChildren(save,back);
   back.onclick=()=>{if(live()){changed();(erase.checked?erase:place).focus?.();}};
   bindPartial('место',placeActions,placeDiff,save,back,()=>live()&&placeToken===token,()=>{
    placeToken=null;
    return confirmChange(current,'место',()=>api.personalLocationConfirm(token),result=>matchesChange(owner,before,result,after,'verified'));
   });
   back.focus?.();
  }
  refreshPlace();
 }
 let checking=false,checkButton=null,confirming=false;
 let reviewToken=null,refreshSubject=null;
 const placeReconcile=placeButton('Проверить сохранение места','pLocationReconcileStatus');
 placeReconcile.hidden=true;$('pLocationReconcileActions')?.append?.(placeReconcile);
 const timeReconcile=placeButton('Проверить сохранение времени','pTimeReconcileStatus');
 timeReconcile.hidden=true;$('pTimeReconcileActions')?.append?.(timeReconcile);
 const observations=new Map([['unchanged','Версия события не изменилась'],['target-present','Новая тема найдена'],['changed','Событие изменилось иначе']]);
 let card=null,reconciling=false,preparations=0,stageButton=null;
 const busyBox=$('pBusyDraft'),newBusy=$('pNewBusy'),checkBusy=$('pCheckBusy'),busyDiff=$('pBusyDiff');
 const knownBusy=value=>typeof value==='string'&&Object.hasOwn(busyLabel,value);
 const editableBusy=['stage','discard','confirm'].every(k=>typeof busyEditor?.[k]==='function');
 let busyRequest=null,busyStage=null,busyReview=null;
 const visible=n=>n&&!n.hidden&&!n.inert&&n.isConnected!==false&&!n.closest?.('[hidden], [inert], [aria-hidden="true"]')&&
  n.style?.display!=='none'&&n.style?.visibility!=='hidden'&&n.style?.opacity!=='0'&&
  n.checkVisibility?.({visibilityProperty:true,opacityProperty:true})!==false;
 function discardBusy(token){
  if(token)try{Promise.resolve(busyEditor.discard(token)).catch(()=>{});}catch{}
 }
 function resetBusyReview(){
  const old=busyReview;busyReview=null;
  for(const button of [old?.save,old?.back,busyStage])if(button){button.hidden=true;button.onclick=null;button.remove?.();}
  busyStage=null;discardBusy(old?.token);
 }
 // Во время inspect селектор временно указывает на другой ящик.
 function holdOptions(){return checkingCardSwitch&&card&&!pageClosed&&!meetingWritesBlocked();}
 function optionAvailable(target){
  return target&&target===card&&target.current()&&!target.submitted&&!pageClosed&&!panel.hidden&&!detail.hidden&&
   !meetingWritesBlocked()&&!confirming&&typeof target.revision==='string'&&/^[0-9a-f]{64}$/.test(target.revision)&&
   personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase();
 }
 const checkDetails=$('pCheckDetails'),detailsHint=$('pDetailsHint'),detailsDiff=$('pDetailsDiff');
 const editableDetails=typeof detailsEditor?.stage==='function'&&typeof detailsEditor.discard==='function';
 let detailsRequest=null,detailsStage=null,detailsReview=null;
 function discardDetails(token){
  if(token)try{Promise.resolve(detailsEditor.discard(token)).catch(()=>{});}catch{}
 }
 function removeDetailsButton(button){
  if(button){button.hidden=true;button.onclick=null;button.remove?.();}
 }
 function detailsClean(target){
  return !optionsDirty()&&!target.days?.dirty()&&target.neighbours.every(([name,node,value])=>
   $(name)===node&&(node===subject||node===place||node?.value===value));
 }
 function invalidateDetails(){
  const old=detailsReview;detailsReview=detailsRequest=null;
  removeDetailsButton(old?.save);removeDetailsButton(old?.back);discardDetails(old?.token);
  if(checkDetails?.hidden||old){removeDetailsButton(detailsStage);detailsStage=null;}
  if(detailsDiff?.textContent)detailsDiff.textContent='';
  if(checkDetails)checkDetails.disabled=checkDetails.hidden||detailsBlocked();
 }
 function detailsBlocked(){
  return busy||loading||!!pending||reconciling||(!detailsReview&&reviewBusy())||draft.disabled||placeBox.disabled;
 }
 function validDetail(value,empty=false){
  return typeof value==='string'&&(empty||value!=='')&&value.length<=255&&value===value.trim()&&
   !/[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufffe\uffff\ud800-\udfff]/u.test(value);
 }
 function matchesPair(pair,s,l){
  return pair&&typeof pair==='object'&&!Array.isArray(pair)&&Reflect.ownKeys(pair).length===2&&
   Object.hasOwn(pair,'subject')&&Object.hasOwn(pair,'location')&&pair.subject===s&&pair.location===l;
 }
 function syncDetails(){
  if(!checkDetails||!detailsDiff)return;
  const target=card;
  const available=()=>optionAvailable(target)&&typeof api.personalDetailsCheck==='function'&&
   canCompare&&hasPlace&&!draft.hidden&&!placeBox.hidden&&validDetail(target.expected.subject)&&validDetail(target.beforeLocation,true);
  checkDetails.hidden=!available();
  if(detailsHint)detailsHint.hidden=checkDetails.hidden;
  if(checkDetails.hidden){checkDetails.onclick=null;invalidateDetails();return;}
  if(detailsBlocked()||(detailsReview&&!detailsReview.live()))invalidateDetails();
  checkDetails.disabled=detailsBlocked()||!!detailsRequest||!!detailsReview;
  if(!checkDetails.onclick)checkDetails.onclick=compare;
  if(editableDetails&&!detailsReview){
   if(!detailsStage){
    const button=detailsStage=placeButton('Подготовить обзор темы и места','pDetailsHint');
    button.onclick=function prepare(){
     if(button===detailsStage&&button.onclick===prepare&&!button.disabled&&visible(button))return run(true);
    };
    placeBox.append(button);
   }
   detailsStage.disabled=checkDetails.disabled||!detailsClean(target);
  }
  const {key,id,owner,revision,expected:{subject:expectedSubject},beforeLocation:expectedLocation}=target;
  const subjectInput=subject.oninput,placeInput=place.oninput,check=checkDetails.onclick;
  const contains=(box,node)=>box.contains?box.contains(node):Array.from(box.children).includes(node);
  function detailsView(){
   const {form,mailbox,description}=target.optionView;
   return sameOptionView(target)&&!document.hidden&&!$('writeWarning')?.textContent&&
    $('pSubjectDraft')===draft&&$('pLocationDraft')===placeBox&&$('pClearLocation')===erase&&
    $('pCheckDetails')===checkDetails&&$('pDetailsDiff')===detailsDiff&&detailsDiff.id==='pDetailsDiff'&&
    $('pNewBusy')===newBusy&&$('pReminderMode')===mode&&$('pReminderMinutes')===minutes&&
    $('pEditSensitivity')===editSensitivity&&$('pEditCategories')===editCategories&&
    detail.textContent===description&&!detail.children.length&&checkDetails.onclick===check&&
    subjectInput&&subject.oninput===subjectInput&&placeInput&&place.oninput===placeInput&&erase.onchange===placeInput&&
    !subject.disabled&&!erase.disabled&&!!place.disabled===erase.checked&&
    [form,mailbox,panel,select,status,detail,draft,subject,placeBox,place,erase,checkDetails,detailsDiff].every(visible)&&
    [detail,draft,placeBox,checkDetails,detailsDiff].every(node=>contains(panel,node))&&
    contains(draft,subject)&&contains(placeBox,place)&&contains(placeBox,erase);
  }
  function compare(){return run(false);}
  async function run(stage){
   const send=stage&&typeof detailsEditor.confirm==='function'?detailsEditor.confirm:null;
   const active=()=>available()&&!detailsBlocked()&&(stage?detailsClean(target)&&(!send||
    detailsEditor.confirm===send&&detailsView()&&(!detailsStage||visible(detailsStage)&&contains(placeBox,detailsStage))):checkDetails.onclick===compare);
   if(decidingNavigation()||detailsRequest||detailsReview||checkDetails.disabled||!active())return;
   const newSubject=subject.value,raw=place.value,clear=erase.checked,newLocation=clear?'':raw;
   if(!validDetail(newSubject)||!validDetail(newLocation,clear)){
    detailsDiff.textContent='Укажите тему и место без пробелов по краям, до 255 символов в одну строку. Для очистки отметьте «Очистить место». Ничего не сохранено.';return;
   }
   if(newSubject===expectedSubject||newLocation===expectedLocation){
    detailsDiff.textContent='Для совместной сверки измените и тему, и место. Ничего не сохранено.';return;
   }
   const request=detailsRequest={};
   const live=request.live=()=>(stage?detailsReview:detailsRequest)===request&&active()&&subject.value===newSubject&&place.value===raw&&erase.checked===clear;
   checkDetails.disabled=true;detailsDiff.textContent='';
   if(detailsStage)detailsStage.disabled=true;
   if(stage){detailsReview=request;syncReconcile();}else syncOptionResets();
   let token;
   try{
    const args=[key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision];
    const result=await (stage?runStage(()=>detailsEditor.stage(...args),live):api.personalDetailsCheck(...args));
    if(stage)token=stageToken(result);
    if(!live())throw Error();
    const matches=(value,extra)=>exactFields(value,['owner','before','after',...extra])&&value.owner===owner&&
     matchesPair(value.before,expectedSubject,expectedLocation)&&matchesPair(value.after,newSubject,newLocation);
    if(!matches(result,stage?['token']:[]))throw Error();
    const summary=`Ящик: ${owner} · Тема. Было: ${expectedSubject} → Стало: ${newSubject} · Место. Было: ${expectedLocation||'не указано'} → Стало: ${clear?'очистить':`«${newLocation}»`}. Ничего не сохранено.`;
    detailsDiff.textContent=summary;
    if(stage){
     removeDetailsButton(detailsStage);detailsStage=null;
     const back=request.back=placeButton('Назад','pDetailsDiff');
     function goBack(){
      if(detailsReview!==request)return;
      cancelNavigation();invalidateDetails();syncReconcile();detailsStage?.focus?.();
     }
     back.onclick=goBack;
     if(send){
      const label='Сохранить тему и место',save=request.save=placeButton(label,'pDetailsDiff');
      const validButton=(button,text,handler)=>Array.from(placeBox.children).includes(button)&&visible(button)&&
       button.onclick===handler&&!button.disabled&&button.type==='button'&&button.textContent===text&&!button.children.length&&
       (button.getAttribute?button.getAttribute('aria-describedby'):button['aria-describedby'])==='pDetailsDiff';
      bindPartial('тему и место',placeBox,detailsDiff,save,back,confirm=>{
       if(detailsReview!==request||request.token!==token)return false;
       if(!live()||!checkDetails.disabled||detailsDiff.textContent!==summary||detailsDiff.children.length||
          !validButton(save,label,confirm)||!validButton(back,'Назад',goBack)){
        invalidateDetails();detailsDiff.textContent='Обзор устарел. Ничего не сохранено.';syncReconcile();return;
       }
       return true;
      },()=>{
       request.token=null;target.submitted=true;
       return confirmChange(()=>sameOptionView(target),'тему и место',()=>send.call(detailsEditor,token),value=>matches(value,['verified']));
      });
      placeBox.append(save);
     }
     placeBox.append(back);request.token=token;back.focus?.();
    }
   }catch{
    discardDetails(token);
    if(live())detailsDiff.textContent=stage?'Не удалось подготовить обзор темы и места. Ничего не сохранено.':'Не удалось сверить тему и место. Ничего не сохранено.';
    if(detailsReview===request)detailsReview=null;
   }finally{
    if(detailsRequest===request){detailsRequest=null;if(stage)syncReconcile();else{syncDetails();syncOptionResets();}}
   }
  }
 }
 const reminderBox=$('pReminderDraft'),mode=$('pReminderMode'),minutes=$('pReminderMinutes');
 const checkReminder=$('pCheckReminder'),reminderDiff=$('pReminderDiff');
 const editableReminder=typeof reminderEditor?.stage==='function'&&typeof reminderEditor.discard==='function';
 let reminderRequest=null,reminderStage=null,reminderReview=null;
 function discardReminder(token){
  if(token)try{Promise.resolve(reminderEditor.discard(token)).catch(()=>{});}catch{}
 }
 function resetReminderReview(){
  const old=reminderReview;reminderReview=null;
  for(const button of [old?.save,old?.back,reminderStage])if(button){button.hidden=true;button.onclick=null;button.remove?.();}
  reminderStage=null;discardReminder(old?.token);
 }
 // Только явная «Отмена» штатно закрывает редактор темы, оставляя карточку открытой.
 function subjectBound(target){
  if(!target.subjectInput)return !target.subjectCancelled;
  return card===target&&$('pSubjectDraft')===draft&&$('pNewSubject')===subject&&
   draft.isConnected!==false&&subject.isConnected!==false&&(!panel.contains||panel.contains(draft))&&
   (!draft.contains||draft.contains(subject))&&(target.subjectCancelled?
    draft.hidden&&subject.oninput===null&&subject.value==='':
    visible(draft)&&visible(subject)&&subject.oninput===target.subjectInput);
 }
 function subjectClean(target){
  return subjectBound(target)&&(target.subjectCancelled||subject?.value===target.initialSubject);
 }
 function fieldsAndDatesClean(target){
  return subjectClean(target)&&target.neighbours.every(([name,node,value])=>$(name)===node&&(name==='pNewSubject'||node?.value===value))&&
   $('pClearLocation')===erase&&!erase?.checked&&!target.days?.dirty();
 }
 function textAndDatesClean(target){return !descriptionDirty()&&!categoriesDirty()&&fieldsAndDatesClean(target);}
 function neighboursClean(target){return !sensitivityDirty()&&textAndDatesClean(target);}
 function reminderLabel(value){return value==='off'?'выключено':value==='0'?'в момент начала':`за ${value} мин`;}
 function reminderValue(){
  if(mode.value==='off')return 'off';
  const raw=minutes.value;
  return mode.value==='on'&&typeof raw==='string'&&/^(0|[1-9]\d{0,4})$/.test(raw)&&Number(raw)<=20100?raw:null;
 }
 function reminderDirty(){return !!checkReminder?.onclick&&reminderValue()!==card?.beforeReminder;}
 function busyDirty(){return !!checkBusy?.onclick&&newBusy.value!==card?.beforeBusy;}
 const sensitivityBox=$('pSensitivityDraft'),editSensitivity=$('pEditSensitivity');
 const checkSensitivity=$('pCheckSensitivity'),sensitivityDiff=$('pSensitivityDiff');
 const knownSensitivity=value=>typeof value==='string'&&Object.hasOwn(sensLabel,value);
 const editableSensitivity=typeof sensitivityEditor?.stage==='function'&&typeof sensitivityEditor.discard==='function';
 let sensitivityRequest=null,sensitivityStage=null,sensitivityReview=null;
 function discardSensitivity(token){
  if(token)try{Promise.resolve(sensitivityEditor.discard(token)).catch(()=>{});}catch{}
 }
 function resetSensitivityReview(){
  const old=sensitivityReview;sensitivityReview=null;
  for(const button of [old?.save,old?.back,sensitivityStage])if(button){button.hidden=true;button.onclick=null;button.remove?.();}
  sensitivityStage=null;discardSensitivity(old?.token);
 }
 function sensitivitySummary(owner,before,after){
  return `Ящик: ${owner} · Было: ${sensLabel[before]} · Стало: ${sensLabel[after]}. Ничего не сохранено.`;
 }
 function sensitivityNeighboursClean(target){return textAndDatesClean(target)&&!busyDirty()&&!reminderDirty();}
 function sensitivityDirty(){return !!checkSensitivity?.onclick&&editSensitivity.value!==card?.beforeSensitivity;}
 function descriptionDirty(){return !!card?.descriptionDraft?.dirty();}
 function otherOptionsDirty(){return reminderDirty()||busyDirty()||sensitivityDirty()||categoriesDirty();}
 function optionsDirty(){return descriptionDirty()||otherOptionsDirty();}
 const categoriesBox=$('pCategoriesDraft'),editCategories=$('pEditCategories');
 const checkCategories=$('pCheckCategories'),categoriesDiff=$('pCategoriesDiff');
 const editableCategories=typeof categoriesEditor?.stage==='function'&&typeof categoriesEditor.discard==='function';
 let categoriesRequest=null,categoriesStage=null,categoriesReview=null;
 function discardCategories(token){
  if(token)try{Promise.resolve(categoriesEditor.discard(token)).catch(()=>{});}catch{}
 }
 function resetCategoriesReview(){
  const old=categoriesReview;categoriesReview=categoriesRequest=null;
  for(const button of [old?.save,old?.back,categoriesStage])if(button){button.hidden=true;button.onclick=null;button.remove?.();}
  categoriesStage=null;if(categoriesDiff.textContent)categoriesDiff.textContent='';discardCategories(old?.token);
 }
 function categoryList(values){
  if(!Array.isArray(values)||values.length>20||Reflect.ownKeys(values).length!==values.length+1)return null;
  const names=new Set();
  for(let i=0;i<values.length;i++){
   if(!Object.hasOwn(values,i))return null;
   const name=values[i];
   if(typeof name!=='string'||!name||name.length>255||name.trim()!==name||names.has(name)||
      /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufffe\uffff\ud800-\udfff]/u.test(name))return null;
   names.add(name);
  }
  return [...names];
 }
 function categorySummary(names,empty){return names.length?'\n'+names.map(name=>'• '+name).join('\n'): ' '+empty;}
 function categoriesDirty(){return !!checkCategories?.onclick&&editCategories.value!==card?.beforeCategories?.join('\n');}
 function syncCategories(){
  if(!categoriesBox||!editCategories||!checkCategories||!categoriesDiff)return;
  const target=card;
  const available=()=>optionAvailable(target)&&target.beforeCategories&&typeof api.personalCategoriesCheck==='function';
  if(holdOptions()){categoriesBox.disabled=true;return;}
  if(!available()){
   resetCategoriesReview();categoriesBox.hidden=true;
   editCategories.oninput=editCategories.onchange=checkCategories.onclick=null;
   editCategories.value='';return;
  }
  categoriesBox.hidden=false;categoriesBox.disabled=busy||loading||!!pending||reconciling||nonCategoryReviewBusy();
  const clean=()=>!descriptionDirty()&&fieldsAndDatesClean(target)&&!busyDirty()&&!reminderDirty()&&!sensitivityDirty();
  if(categoriesReview&&(categoriesBox.disabled||editCategories.value!==categoriesReview.raw||!clean()))resetCategoriesReview();
  checkCategories.disabled=categoriesBox.disabled||!!categoriesRequest||!!categoriesReview;
  if(editableCategories&&!categoriesStage){
   const stage=categoriesStage=placeButton('Подготовить обзор категорий','pEditCategoriesHint');
   categoriesBox.append(stage);
   stage.onclick=function prepare(){
    if(stage===categoriesStage&&stage.onclick===prepare&&!stage.disabled&&visible(stage))return requestChange(stage);
   };
  }
  if(categoriesStage)categoriesStage.disabled=checkCategories.disabled||descriptionDirty()||busyDirty()||reminderDirty()||sensitivityDirty();
  const {key,id,owner,revision,beforeCategories:before}=target;
  if(!checkCategories.onclick){
   editCategories.value=before.join('\n');
   let previous=editCategories.value;
   editCategories.oninput=editCategories.onchange=function changed(){
    if(editCategories.oninput!==changed||previous===editCategories.value)return;
    cancelNavigation();previous=editCategories.value;
    resetCategoriesReview();target.days?.textChanged();syncReconcile();
   };
   checkCategories.onclick=()=>requestChange(null);
  }
  const compare=checkCategories.onclick,changed=editCategories.oninput;
  async function requestChange(stage){
   const inBox=n=>Array.from(categoriesBox.children).includes(n);
   const active=(review=false)=>checkCategories.onclick===compare&&available()&&!categoriesBox.hidden&&!categoriesBox.disabled&&
    (!stage||stage===categoriesStage&&sameOptionView(target)&&!editCategories.disabled&&
     changed&&editCategories.oninput===changed&&editCategories.onchange===changed&&categoriesDiff.id==='pCategoriesDiff'&&
     $('pNewBusy')===newBusy&&$('pReminderMode')===mode&&$('pReminderMinutes')===minutes&&$('pEditSensitivity')===editSensitivity&&
     $('pEditCategories')===editCategories&&$('pCategoriesDiff')===categoriesDiff&&$('pCategoriesDraft')===categoriesBox&&
     $('pCheckCategories')===checkCategories&&detail.textContent===target.optionView.description&&!detail.children.length&&
     !document.hidden&&!$('writeWarning')?.textContent&&Array.from(panel.children).includes(categoriesBox)&&
     panel.contains?.(detail)!==false&&[target.optionView.form,target.optionView.mailbox,panel,select,status,detail,categoriesBox,editCategories,checkCategories,categoriesDiff].every(visible)&&
     (review?stage.hidden&&stage.disabled&&stage.isConnected!==false:visible(stage))&&[stage,checkCategories,categoriesDiff].every(inBox)&&
     (categoriesBox.contains?categoriesBox.contains(editCategories):inBox(editCategories))&&
     !busy&&!loading&&!pending&&!reconciling&&!nonCategoryReviewBusy());
   if(decidingNavigation()||!active()||checkCategories.disabled||categoriesRequest||categoriesReview)return;
   if(stage&&!clean()){
    categoriesDiff.textContent='Сначала верните исходные значения других полей. Ничего не сохранено.';return;
   }
   const raw=editCategories.value,after=categoryList(raw===''?[]:raw.split('\n'));
   if(!after||!categoriesDirty()){
    categoriesDiff.textContent=(after?'Категории не изменились.':'Проверьте количество, длину и уникальность названий. Уберите пустые строки, краевые пробелы и недопустимые символы.')+' Ничего не сохранено.';return;
   }
   const expected=JSON.stringify(before),next=JSON.stringify(after);
   const matches=(result,extra)=>exactFields(result,['owner','before','after',...extra])&&result.owner===owner&&
    JSON.stringify(categoryList(result.before))===expected&&JSON.stringify(categoryList(result.after))===next;
   const request=categoriesRequest={raw};
   if(stage)categoriesReview=request;
   const syncRequest=stage?syncReconcile:()=>{syncCategories();syncOptionResets();};
   categoriesDiff.textContent='';syncRequest();
   let matched=false,token,refused=false;
   try{
    const args=[key,id,expected,next,revision];
    const result=await (stage?runStage(()=>categoriesEditor.stage(...args),
     ()=>categoriesRequest===request&&active()&&editCategories.value===raw&&clean()):api.personalCategoriesCheck(...args));
    if(stage)token=stageToken(result);
    matched=matches(result,stage?['token']:[]);
   }catch(error){refused=error===stageRefused;}
   if(categoriesRequest!==request){discardCategories(token);return;}
   categoriesRequest=null;
   const live=active()&&editCategories.value===raw&&(!stage||clean());
   if(!live||!matched){
    if(stage){resetCategoriesReview();discardCategories(token);}
    if(live)categoriesDiff.textContent=refused?notSent:'Не удалось сверить категории. Откройте событие заново. Ничего не сохранено.';
   }else{
    const summary=`Ящик: ${owner}\nБыло:${categorySummary(before,'категорий нет')}\nСтало:${categorySummary(after,'убрать все категории')}\nНичего не сохранено.`;
    categoriesDiff.textContent=summary;
    if(stage){
     request.token=token;stage.hidden=true;
     const back=request.back=placeButton('Назад','pCategoriesDiff');
     function goBack(){
      if(categoriesReview!==request)return;
      resetCategoriesReview();syncReconcile();editCategories.focus?.();
     }
     back.onclick=goBack;
     if(typeof categoriesEditor.confirm==='function'){
      const label='Сохранить категории',save=request.save=placeButton(label,'pCategoriesDiff');
      const validButton=(button,text,handler)=>inBox(button)&&visible(button)&&button.onclick===handler&&!button.disabled&&
       button.type==='button'&&button.textContent===text&&!button.children.length&&
       (button.getAttribute?button.getAttribute('aria-describedby'):button['aria-describedby'])==='pCategoriesDiff';
      save.onclick=async function confirm(){
       if(decidingNavigation()||categoriesReview!==request||!request.token)return;
       if(!active(true)||!clean()||editCategories.value!==raw||!checkCategories.disabled||
          categoriesDiff.textContent!==summary||categoriesDiff.children.length||
          !validButton(save,label,confirm)||!validButton(back,'Назад',goBack)){
        resetCategoriesReview();categoriesDiff.textContent='Обзор устарел. Ничего не сохранено.';syncReconcile();return;
       }
       request.token=null;target.submitted=true;
       await confirmChange(()=>sameOptionView(target),'категории',()=>categoriesEditor.confirm(token),result=>matches(result,['verified']));
      };
      categoriesBox.append(save);
     }
     categoriesBox.append(back);back.focus?.();
    }
   }
   syncRequest();
  }
 }
 function syncSensitivity(){
  if(!sensitivityBox||!editSensitivity||!checkSensitivity||!sensitivityDiff)return;
  const target=card;
  const available=()=>optionAvailable(target)&&knownSensitivity(target.beforeSensitivity)&&typeof api.personalSensitivityCheck==='function';
  if(holdOptions()){sensitivityBox.disabled=true;return;}
  if(!available()){
   resetSensitivityReview();sensitivityRequest=null;sensitivityBox.hidden=true;
   editSensitivity.oninput=editSensitivity.onchange=checkSensitivity.onclick=null;
   editSensitivity.value='';if(sensitivityDiff.textContent)sensitivityDiff.textContent='';return;
  }
  sensitivityBox.hidden=false;sensitivityBox.disabled=busy||loading||!!pending||reconciling||!!reminderReview||!!busyReview||otherReviewBusy();
  if(sensitivityReview&&(sensitivityBox.disabled||editSensitivity.value!==sensitivityReview.after||!sensitivityNeighboursClean(target))){
   resetSensitivityReview();sensitivityDiff.textContent='';
  }
  checkSensitivity.disabled=sensitivityBox.disabled||!!sensitivityRequest||!!sensitivityReview;
  if(editableSensitivity&&!sensitivityStage){
   sensitivityStage=placeButton('Подготовить обзор конфиденциальности','pEditSensitivityHint');
   sensitivityBox.append(sensitivityStage);bindSensitivityStage(target,available,sensitivityStage);
  }
  if(sensitivityStage)sensitivityStage.disabled=checkSensitivity.disabled||descriptionDirty()||busyDirty()||reminderDirty()||categoriesDirty();
  if(checkSensitivity.onclick)return;
  const {key,id,owner,revision,beforeSensitivity:before}=target;
  editSensitivity.value=before;
  editSensitivity.oninput=editSensitivity.onchange=function changed(){
   if(editSensitivity.onchange!==changed)return;
   cancelNavigation();resetSensitivityReview();sensitivityRequest=null;sensitivityDiff.textContent='';
   target.days?.textChanged();syncReconcile();
  };
  checkSensitivity.onclick=async function compare(){
   const active=()=>checkSensitivity.onclick===compare&&available()&&!sensitivityBox.hidden&&!sensitivityBox.disabled;
   if(!active()||checkSensitivity.disabled||sensitivityRequest||sensitivityReview)return;
   const after=editSensitivity.value;
   if(!knownSensitivity(after)||after===before){
    sensitivityDiff.textContent='Выберите другой уровень конфиденциальности. Ничего не сохранено.';return;
   }
   const request=sensitivityRequest={};syncSensitivity();syncOptionResets();sensitivityDiff.textContent='';
   let matched=false;
   try{matched=matchesChange(owner,before,await api.personalSensitivityCheck(key,id,before,after,revision),after);}catch{}
   if(sensitivityRequest!==request)return;
   sensitivityRequest=null;
   if(active()&&editSensitivity.value===after)sensitivityDiff.textContent=matched?
    sensitivitySummary(owner,before,after):
    'Не удалось сверить конфиденциальность. Откройте событие заново. Ничего не сохранено.';
   syncSensitivity();syncOptionResets();
  };
 }
 function sameOptionView(target){
  const {form,mailbox}=target.optionView;
  return target.current()&&!pageClosed&&$('owner')===mailbox&&$('personalForm')===form&&$('pCandidate')===select&&
   $('pBrowse')===panel&&$('pBrowseStatus')===status&&$('pDetail')===detail&&personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase();
 }
 function bindSensitivityStage(target,available,stage){
  const {key,id,owner,revision,beforeSensitivity:before}=target;
  const {form,mailbox,description}=target.optionView;
  const sameView=()=>sameOptionView(target);
  const inBox=n=>visible(n)&&Array.from(sensitivityBox.children).includes(n);
  const clean=()=>sensitivityNeighboursClean(target)&&$('pNewBusy')===newBusy&&$('pReminderMode')===mode&&$('pReminderMinutes')===minutes;
  const warning='Сначала верните исходные значения других полей. Ничего не сохранено.';
  function cancel(mark,message=''){
   if(sensitivityReview!==mark)return;
   resetSensitivityReview();sensitivityDiff.textContent=message;syncReconcile();
  }
  stage.onclick=async function prepare(){
   const active=()=>sensitivityStage===stage&&stage.onclick===prepare&&available()&&sameView()&&!document.hidden&&!$('writeWarning')?.textContent&&
    !busy&&!loading&&!pending&&!reconciling&&!busyReview&&!reminderReview&&!otherReviewBusy()&&!sensitivityRequest&&
    !sensitivityBox.disabled&&!editSensitivity.disabled&&$('pSensitivityDraft')===sensitivityBox&&
    $('pEditSensitivity')===editSensitivity&&$('pSensitivityDiff')===sensitivityDiff&&$('pCheckSensitivity')===checkSensitivity&&
    sensitivityDiff.id==='pSensitivityDiff'&&detail.textContent===description&&!detail.children.length&&
    panel.contains?.(detail)!==false&&Array.from(panel.children).includes(sensitivityBox)&&
    (sensitivityBox.contains?sensitivityBox.contains(editSensitivity):inBox(editSensitivity))&&
    [form,mailbox,panel,select,status,detail,sensitivityBox,editSensitivity].every(visible)&&inBox(sensitivityDiff)&&inBox(checkSensitivity);
   if(decidingNavigation()||stage.disabled||sensitivityReview||!inBox(stage)||!active())return;
   const after=editSensitivity.value;
   if(!knownSensitivity(after)||after===before){
    sensitivityDiff.textContent='Выберите другой уровень конфиденциальности. Ничего не сохранено.';return;
   }
   if(!clean()){sensitivityDiff.textContent=warning;return;}
   const changed=editSensitivity.onchange,compare=checkSensitivity.onclick;
   const boundFields=()=>changed&&compare&&editSensitivity.oninput===changed&&editSensitivity.onchange===changed&&checkSensitivity.onclick===compare;
   if(!boundFields())return;
   const mark=sensitivityReview={after};
   const live=()=>sensitivityReview===mark&&active()&&boundFields()&&editSensitivity.value===after&&clean();
   sensitivityDiff.textContent='Готовим обзор конфиденциальности…';syncReconcile();
   let token;
   try{
    const result=await runStage(()=>sensitivityEditor.stage(key,id,before,after,revision),()=>live()&&inBox(stage));
    token=stageToken(result);
    if(!live()||!inBox(stage)||!matchesChange(owner,before,result,after,'token'))throw Error();
   }catch{
    discardSensitivity(token);
    cancel(mark,'Не удалось подготовить обзор конфиденциальности. Ничего не сохранено.');
    return;
   }
   const summary=sensitivitySummary(owner,before,after);
   mark.token=token;stage.hidden=true;sensitivityDiff.textContent=summary;
   const back=mark.back=placeButton('Назад','pSensitivityDiff');
   function goBack(){
    if(sensitivityReview!==mark)return;
    cancel(mark);if(available())editSensitivity.focus?.();
   }
   back.onclick=goBack;
   if(typeof sensitivityEditor.confirm==='function'){
    const label='Сохранить конфиденциальность',save=mark.save=placeButton(label,'pSensitivityDiff');
    const validButton=(button,text,handler)=>inBox(button)&&button.onclick===handler&&!button.disabled&&button.type==='button'&&
     button.textContent===text&&!button.children.length&&
     (button.getAttribute?button.getAttribute('aria-describedby'):button['aria-describedby'])==='pSensitivityDiff';
    save.onclick=async function confirm(){
     if(decidingNavigation()||sensitivityReview!==mark||!mark.token)return;
     if(!live()||!stage.hidden||!checkSensitivity.disabled||sensitivityDiff.textContent!==summary||sensitivityDiff.children.length||
        !validButton(save,label,confirm)||!validButton(back,'Назад',goBack))return cancel(mark,clean()?'Обзор устарел. Ничего не сохранено.':warning);
     mark.token=null;target.submitted=true;
     await confirmChange(sameView,'конфиденциальность',()=>sensitivityEditor.confirm(token),result=>matchesChange(owner,before,result,after,'verified'));
    };
    sensitivityBox.append(save);
   }
   sensitivityBox.append(back);back.focus?.();
  };
 }
 function reminderSummary(owner,before,after){
  return `Ящик: ${owner} · Было: ${reminderLabel(before)} · Стало: ${reminderLabel(after)}. Ничего не сохранено.`;
 }
 function validatedReminder(before){
  const after=reminderValue();
  if(after!==null&&after!==before)return after;
  reminderDiff.textContent=(after===before?'Напоминание не изменилось.':'Укажите целое число минут от 0 до 20100 без ведущих нулей.')+' Ничего не сохранено.';
  return null;
 }
 function syncReminder(){
  if(!reminderBox||!mode||!minutes||!checkReminder||!reminderDiff)return;
  const target=card;
  const available=()=>optionAvailable(target)&&target.beforeReminder!=null&&typeof api.personalReminderCheck==='function';
  if(holdOptions()){reminderBox.disabled=true;return;}
  if(!available()){
   resetReminderReview();reminderRequest=null;reminderBox.hidden=true;
   mode.oninput=mode.onchange=minutes.oninput=minutes.onchange=checkReminder.onclick=null;
   mode.value='off';minutes.value='';minutes.disabled=true;if(reminderDiff.textContent)reminderDiff.textContent='';return;
  }
  reminderBox.hidden=false;reminderBox.disabled=busy||loading||!!pending||reconciling||!!busyReview||!!sensitivityReview||otherReviewBusy();
  checkReminder.disabled=reminderBox.disabled||!!reminderRequest||!!reminderReview;
  if(editableReminder&&!reminderStage){
   reminderStage=placeButton('Подготовить обзор напоминания','pEditReminderHint');
   reminderBox.append(reminderStage);bindReminderStage(target,available,reminderStage);
  }
  if(reminderStage)reminderStage.disabled=checkReminder.disabled||descriptionDirty()||busyDirty()||sensitivityDirty()||categoriesDirty();
  if(checkReminder.onclick){minutes.disabled=mode.value!=='on';return;}
  const {key,id,owner,revision,beforeReminder:before}=target;
  mode.value=before==='off'?'off':'on';minutes.disabled=before==='off';minutes.value=minutes.disabled?'':before;
  mode.oninput=mode.onchange=minutes.oninput=minutes.onchange=function changed(){
   if(mode.onchange!==changed)return;
   cancelNavigation();resetReminderReview();minutes.disabled=mode.value!=='on';reminderRequest=null;reminderDiff.textContent='';
   card?.days?.textChanged();syncReconcile();
  };
  checkReminder.onclick=async function compare(){
   const active=()=>checkReminder.onclick===compare&&available()&&!reminderBox.hidden&&!reminderBox.disabled;
   if(!active()||checkReminder.disabled||reminderRequest||reminderReview)return;
   const after=validatedReminder(before);if(after===null)return;
   const request=reminderRequest={};syncReminder();syncOptionResets();reminderDiff.textContent='';
   let matched=false;
   try{matched=matchesChange(owner,before,await api.personalReminderCheck(key,id,before,after,revision),after);}catch{}
   if(reminderRequest!==request)return;
   reminderRequest=null;
   if(active()&&reminderValue()===after)reminderDiff.textContent=matched?reminderSummary(owner,before,after)
    :'Не удалось сверить напоминание. Откройте событие заново. Ничего не сохранено.';
   syncReminder();syncOptionResets();
  };
 }
 function bindReminderStage(target,available,stage){
  const {key,id,owner,revision,beforeReminder:before}=target;
  const {form,mailbox,description}=target.optionView;
  const sameView=()=>sameOptionView(target);
  const inBox=n=>visible(n)&&Array.from(reminderBox.children).includes(n);
  const active=()=>reminderStage===stage&&available()&&sameView()&&!$('writeWarning')?.textContent&&!document.hidden&&!busy&&!loading&&!pending&&!reconciling&&
   !busyReview&&!otherReviewBusy()&&!reminderRequest&&!reminderBox.disabled&&!mode.disabled&&
   $('pReminderDraft')===reminderBox&&$('pReminderMode')===mode&&$('pReminderMinutes')===minutes&&$('pReminderDiff')===reminderDiff&&
   $('pCheckReminder')===checkReminder&&reminderDiff.id==='pReminderDiff'&&detail.textContent===description&&!detail.children.length&&
   panel.contains?.(detail)!==false&&Array.from(panel.children).includes(reminderBox)&&
   [mode,minutes].every(n=>reminderBox.contains?reminderBox.contains(n):inBox(n))&&
   [form,mailbox,panel,select,status,detail,reminderBox,mode,minutes].every(visible)&&inBox(reminderDiff)&&inBox(checkReminder);
  const clean=()=>neighboursClean(target)&&$('pNewBusy')===newBusy&&!busyDirty();
  const warning='Сначала верните исходные значения других полей. Ничего не сохранено.';
  function cancel(mark,message=''){
   if(reminderReview!==mark)return;
   resetReminderReview();reminderDiff.textContent=message;syncReconcile();
  }
  stage.onclick=async function prepare(){
   if(decidingNavigation()||reminderReview||stage.onclick!==prepare||stage.disabled||!inBox(stage)||!active())return;
   const after=validatedReminder(before);if(after===null)return;
   if(!clean()){reminderDiff.textContent=warning;return;}
   const changed=mode.onchange,compare=checkReminder.onclick,raw=minutes.value;
   const boundFields=()=>changed&&compare&&checkReminder.onclick===compare&&minutes.disabled===(after==='off')&&
    [mode,minutes].every(n=>n.onchange===changed&&n.oninput===changed);
   if(!boundFields())return;
   const mark=reminderReview={};
   const live=()=>reminderReview===mark&&active()&&boundFields()&&minutes.value===raw&&reminderValue()===after&&clean();
   reminderDiff.textContent='Готовим обзор напоминания…';syncReconcile();
   let token;
   try{
    const result=await runStage(()=>reminderEditor.stage(key,id,before,after,revision),()=>live()&&inBox(stage)&&stage.onclick===prepare);
    token=stageToken(result);
    if(!live()||!inBox(stage)||stage.onclick!==prepare||!matchesChange(owner,before,result,after,'token'))throw Error();
   }catch{
    discardReminder(token);
    cancel(mark,'Не удалось подготовить обзор напоминания. Ничего не сохранено.');
    return;
   }
   mark.token=token;stage.hidden=true;
   const summary=reminderSummary(owner,before,after);
   reminderDiff.textContent=summary;
   const back=mark.back=placeButton('Назад','pReminderDiff');
   function goBack(){
    if(reminderReview!==mark)return;
    cancel(mark);if(available())mode.focus?.();
   }
   back.onclick=goBack;
   if(typeof reminderEditor.confirm==='function'){
    const label='Сохранить напоминание',save=mark.save=placeButton(label,'pReminderDiff');
    const validButton=(button,text,handler)=>inBox(button)&&button.onclick===handler&&!button.disabled&&button.type==='button'&&
     button.textContent===text&&!button.children.length&&
     (button.getAttribute?button.getAttribute('aria-describedby'):button['aria-describedby'])==='pReminderDiff';
    save.onclick=async function confirm(){
     if(decidingNavigation()||reminderReview!==mark||!mark.token)return;
     if(!live()||!stage.hidden||!checkReminder.disabled||reminderDiff.textContent!==summary||reminderDiff.children.length||
        !validButton(save,label,confirm)||!validButton(back,'Назад',goBack))return cancel(mark,clean()?'Обзор устарел. Ничего не сохранено.':warning);
     mark.token=null;target.submitted=true;
     await confirmChange(sameView,'напоминание',()=>reminderEditor.confirm(token),result=>matchesChange(owner,before,result,after,'verified'));
    };
    reminderBox.append(save);
   }
   reminderBox.append(back);
   back.focus?.();
  };
 }
 function syncBusy(){
  if(!busyBox||!newBusy||!checkBusy||!busyDiff)return;
  const target=card;
  const available=()=>optionAvailable(target)&&typeof api.personalBusyCheck==='function'&&knownBusy(target.beforeBusy);
  if(holdOptions()){busyBox.disabled=true;return;}
  if(!available()){
   resetBusyReview();
   busyRequest=null;busyBox.hidden=true;newBusy.oninput=newBusy.onchange=checkBusy.onclick=null;
   newBusy.value='';if(busyDiff.textContent)busyDiff.textContent='';return;
  }
  busyBox.hidden=false;busyBox.disabled=busy||loading||!!pending||reconciling||!!reminderReview||!!sensitivityReview||otherReviewBusy();
  checkBusy.disabled=busyBox.disabled||!!busyRequest||!!busyReview;
  if(editableBusy&&!busyStage){
   busyStage=placeButton('Подготовить сохранение занятости','pBusyHint');
   busyBox.append(busyStage);bindBusyStage(target,available,busyStage);
  }
  if(busyStage)busyStage.disabled=checkBusy.disabled||descriptionDirty()||reminderDirty()||sensitivityDirty()||categoriesDirty();
  if(checkBusy.onclick)return;
  const {key,id,owner,revision,beforeBusy:before}=target;
  newBusy.value=before;
  newBusy.oninput=newBusy.onchange=function changed(){
   if(newBusy.onchange!==changed)return;
   cancelNavigation();resetBusyReview();
   busyRequest=null;busyDiff.textContent='';card?.days?.textChanged();syncReconcile();
  };
  checkBusy.onclick=async function compare(){
   const active=()=>checkBusy.onclick===compare&&available()&&!busyBox.hidden&&!busyBox.disabled&&!newBusy.disabled;
   if(!active()||checkBusy.disabled||busyRequest||busyReview)return;
   const after=newBusy.value;
   if(!knownBusy(after)||after===before){
    busyDiff.textContent=(after===before?'Занятость не изменилась.':'Выберите занятость из списка.')+' Ничего не сохранено.';return;
   }
   const request=busyRequest={};syncBusy();syncOptionResets();busyDiff.textContent='';
   let matched=false;
   try{matched=matchesChange(owner,before,await api.personalBusyCheck(key,id,before,after,revision),after);}catch{}
   if(busyRequest!==request)return;
   busyRequest=null;
   if(active()&&newBusy.value===after)busyDiff.textContent=(matched
    ?`Ящик: ${owner} · Было: ${busyLabel[before]} · Стало: ${busyLabel[after]}.`
    :'Не удалось сверить занятость. Откройте событие заново.')+' Ничего не сохранено.';
   syncBusy();syncOptionResets();
  };
 }
 function bindBusyStage(target,available,stage){
  const {key,id,owner,revision,beforeBusy:before,current}=target;
  const form=$('personalForm'),mailbox=$('owner'),description=detail.textContent;
  const sameView=()=>current()&&!pageClosed&&$('owner')===mailbox&&$('personalForm')===form&&$('pCandidate')===select&&
   $('pBrowse')===panel&&$('pBrowseStatus')===status&&personalMail.get(key)?.toLowerCase()===owner.toLowerCase();
  const inBox=n=>visible(n)&&Array.from(busyBox.children).includes(n);
  const active=()=>busyStage===stage&&available()&&sameView()&&!document.hidden&&!busy&&!loading&&!pending&&!reconciling&&
   !reminderReview&&!otherReviewBusy()&&!busyRequest&&!busyBox.disabled&&!newBusy.disabled&&$('pDetail')===detail&&detail.textContent===description&&
   $('pBusyDraft')===busyBox&&$('pNewBusy')===newBusy&&$('pBusyDiff')===busyDiff&&busyDiff.id==='pBusyDiff'&&
   panel.contains?.(busyBox)!==false&&busyBox.contains?.(newBusy)!==false&&
   [form,panel,select,detail,busyBox,newBusy,busyDiff].every(visible);
  const clean=()=>neighboursClean(target)&&!reminderDirty();
  function cancel(mark,message=''){
   if(busyReview!==mark)return;
   resetBusyReview();busyDiff.textContent=message;syncReconcile();
  }
  stage.onclick=async function prepare(){
   if(decidingNavigation()||busyReview||stage.onclick!==prepare||stage.disabled||!inBox(stage)||!active())return;
   const after=newBusy.value;
   if(!knownBusy(after)||before===after){busyDiff.textContent='Выберите другую занятость. Ничего не сохранено.';return;}
   const warning='Сначала верните исходные значения других полей. Ничего не сохранено.';
   if(!clean()){busyDiff.textContent=warning;return;}
   const changed=newBusy.onchange;
   if(!changed||newBusy.oninput!==changed)return;
   const mark=busyReview={};
   const live=()=>busyReview===mark&&active()&&newBusy.value===after&&newBusy.onchange===changed&&newBusy.oninput===changed&&clean();
   busyDiff.textContent='Готовим обзор занятости…';syncReconcile();
   let token;
   try{
    const result=await runStage(()=>busyEditor.stage(key,id,before,after,revision),live);
    token=stageToken(result);
    if(!live()||!matchesChange(owner,before,result,after,'token'))throw Error();
   }catch{
    discardBusy(token);cancel(mark,'Не удалось подготовить изменение занятости. Ничего не сохранено.');return;
   }
   mark.token=token;stage.hidden=true;
   const summary=`Ящик: ${owner} · Было: ${busyLabel[before]} · Стало: ${busyLabel[after]}. Изменения ещё не сохранены.`;
   const save=mark.save=placeButton('Сохранить занятость','pBusyDiff'),back=mark.back=placeButton('Назад','pBusyDiff');
   busyDiff.textContent=summary;busyBox.append(save,back);
   back.onclick=()=>{if(busyReview===mark){cancel(mark);if(available())newBusy.focus?.();}};
   save.onclick=async function confirm(){
    if(decidingNavigation()||busyReview!==mark||!mark.token)return;
    if(!live()||!inBox(save)||!inBox(back)||!inBox(busyDiff)||busyDiff.textContent!==summary||busyDiff.children.length||
       save.onclick!==confirm||save.disabled||save.type!=='button'||save.textContent!=='Сохранить занятость'||
       (save.getAttribute&&save.getAttribute('aria-describedby')!=='pBusyDiff'))return cancel(mark,clean()?'Обзор устарел. Ничего не сохранено.':warning);
    mark.token=null;target.submitted=true;
    await confirmChange(sameView,'занятость',()=>busyEditor.confirm(token),result=>matchesChange(owner,before,result,after,'verified'));
   };
   back.focus?.();
  };
 }
 const checkDelete=$('pCheckDelete'),deleteStatus=$('pDeleteStatus');
 let checkingDelete=false;
 function clearDeleteCheck(){
  if(!checkDelete||!deleteStatus)return;
  checkingDelete=false;checkDelete.onclick=null;checkDelete.hidden=checkDelete.disabled=true;
  if(deleteStatus.textContent)deleteStatus.textContent='';
 }
 function deleteAvailable(target){
  return !pageClosed&&target&&target===card&&!target.submitted&&target.current()&&!detail.hidden&&!panel.hidden&&!confirming&&
   !meetingWritesBlocked()&&typeof target.revision==='string'&&/^[0-9a-f]{64}$/.test(target.revision)&&
   typeof target.expected.subject==='string'&&personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase();
 }
 function matchesDelete(target,result,staged=false){
  const fields=Object.keys(target.expected);
  return exactFields(result,staged?[...fields,'token']:fields)&&fields.every(k=>result[k]===target.expected[k]);
 }
 let pageClosed=false,deleteReview=null,deleteStart,deleteBack,deleteSummary;
 if(typeof deleteEditor?.stage==='function'&&typeof deleteEditor.discard==='function'){
  deleteSummary=document.createElement('p');deleteSummary.id='pDeleteReview';deleteSummary.setAttribute?.('role','status');
  deleteStart=placeButton('Предпросмотр перемещения в «Удалённые»',deleteSummary.id);
  deleteBack=placeButton('Назад',deleteSummary.id);
  deleteStart.hidden=deleteBack.hidden=true;
  panel.append(deleteStart,deleteSummary,deleteBack);
 }
 function discardDelete(token){
  if(token)try{Promise.resolve(deleteEditor.discard(token)).catch(()=>{});}catch{}
 }
 function resetDeleteReview(){
  if(!deleteStart)return;
  if(warning&&warning===deleteReview?.notice)dismiss();
  const {token,move}=deleteReview||{};deleteReview=null;
  if(move){move.onclick=null;move.hidden=true;move.remove?.();}
  deleteBack.hidden=deleteStart.hidden=true;deleteBack.onclick=deleteStart.onclick=null;
  if(deleteSummary.textContent)deleteSummary.textContent='';
  discardDelete(token);
 }
 if(typeof window!=='undefined')window.addEventListener('pagehide',()=>{pageClosed=true;clearCardPanels();clearPrevious();clearEditLookup();clearMoveLookup();syncOptionResets();schedule?.remove();syncDetails();syncCategories();syncSensitivity();syncReminder();syncBusy();card?.days?.clear();card?.descriptionDraft?.clear();clearDeleteCheck();resetDeleteReview();});
 // Состав редакторов определяем при открытии карточки, а не по видимости при клике.
 function moveCardBinding(target){
  const content=detail.textContent,locationInput=place?.oninput;
  const nodes={personalForm:$('personalForm'),owner:$('owner'),pBrowse:panel,pDetail:detail,pCandidate:select,pSearch,
   pBrowseStatus:status,pList:list,pOpen:open};
  if(locationInput)Object.assign(nodes,{pLocationDraft:placeBox,pNewLocation:place,pClearLocation:erase});
  return ()=>subjectBound(target)&&Object.entries(nodes).every(([id,node])=>$(id)===node&&visible(node))&&
   (!panel.contains||[detail,select,pSearch,...(locationInput?[placeBox]:[])].every(n=>panel.contains(n)))&&
   detail.textContent===content&&!detail.children.length&&select.value===target.id&&pSearch.value===target.filter&&
   (!locationInput||place.oninput===locationInput&&erase.onchange===locationInput&&(!placeBox.contains||placeBox.contains(place)&&placeBox.contains(erase)));
 }
 function moveSnapshot(target){
  const range=target.range,changes=fieldChanges(),version=textVersion;
  const fields=[target.subjectInput&&subject,place?.oninput&&place,place?.oninput&&erase,range?.first,range?.last].filter(Boolean);
  const inputs=fields.map(node=>{
   const {value,checked,type,oninput,onchange}=node;
   return ()=>node.value===value&&node.checked===checked&&node.type===type&&node.oninput===oninput&&node.onchange===onchange;
  });
  const valid=()=>target.moveBound()&&deleteAvailable(target)&&!document.hidden&&!optionsDirty()&&!busy&&!loading&&!pending&&
   !pendingSwitch&&!checkingCardSwitch&&!reconciling&&version===textVersion&&target.range===range&&
   (!range||range.attached()&&(!panel.contains||panel.contains(range.box))&&[range.box,range.first,range.last].every(visible)&&
    [range.first,range.last].every(n=>n.oninput===range.input&&n.onchange===range.input&&(!range.box.contains||range.box.contains(n))))&&
   inputs.every(check=>check())&&changes===fieldChanges();
  const locked=()=>[target.subjectInput&&draft,place?.oninput&&placeBox,range?.box].filter(Boolean).every(n=>n.disabled)&&
   fields.every(n=>!!n.disabled===(n===place&&!!erase.checked));
  return {changes,valid,locked};
 }
 function moveReviewLive(request,summary){
  return deleteReview===request&&request.valid()&&request.locked()&&
   [deleteBack,deleteSummary].every(n=>visible(n)&&Array.from(panel.children).includes(n)&&!n.children.length)&&
   deleteBack.onclick===request.cancel&&deleteBack.textContent==='Назад'&&moveButtonLive(deleteBack)&&
   deleteSummary.id==='pDeleteReview'&&($(deleteSummary.id)??deleteSummary)===deleteSummary&&deleteSummary.textContent===summary&&
   attribute(deleteSummary,'role','status');
 }
 function attribute(node,key,value){return node.getAttribute?node.getAttribute(key)===value:!(key in node)||node[key]===value;}
 function moveButtonLive(node){
  return !node.disabled&&node.type==='button'&&attribute(node,'aria-describedby','pDeleteReview');
 }
 function bindLookup(mark,label,{owns,current,ready,clear,unavailable,request,outcome,next,lookup,expected}){
  const {button,text}=mark;
  function arm(){
   let used=false;
   const live=()=>current()&&status.textContent===text&&!status.children.length&&visible(button)&&
    Array.from(panel.children).includes(button)&&button.type==='button'&&button.textContent===label&&
    !button.children.length&&button.onclick===read&&attribute(button,'aria-describedby','pBrowseStatus');
   if(mark.search)mark.reading=()=>used&&button.disabled&&live();
   button.onclick=read;
   async function read(){
    if(used||document.hidden||!owns())return;
    if(!live()||button.disabled)return clear();
    if(!ready())return clear(unavailable);
    used=button.disabled=true;
    let message=unavailable,found;
    try{
     const result=await request();
     if(!document.hidden&&owns()){
      if(lookup)found=attemptField(result,lookup);
      // Другая попытка не подходит для сверки карточки, но относится к своему списку.
      if(!found||!expected||found===expected)message=outcome(result,found);
     }
    }catch{}
    if(!owns())return;
    if(!live()||!button.disabled)return clear();
    if(!ready())return clear(unavailable);
    // В фоне отбрасываем ответ. Новый обработчик не переобъявляет статус и не запускает чтение.
    if(document.hidden){arm();button.disabled=false;return;}
    if(found)personalRecovery?.found(lookup.key,lookup.id,found);
    clear(message);
    if(message===null)next(found);
   }
  }
  arm();
  if(status.textContent!==text)status.textContent=text;
  panel.append(button);
 }
 let moveLookup=null;
 const moveCaution=' Перенос не подтверждён. Не повторяйте запрос.';
 const moveUnavailable='Сверка недоступна.'+moveCaution;
 function clearMoveLookup(message){
  if(!moveLookup)return;
  const {button,text}=moveLookup;moveLookup=null;
  button.onclick=null;button.hidden=true;button.remove?.();
  if(message&&status.textContent===text)status.textContent=message;
 }
 function moveLookupReady(){
  return !meetingWritesBlocked()&&!$('writeWarning')?.textContent&&typeof api.personalItemPending==='function'&&typeof api.personalDeleteReconcile==='function';
 }
 function moveOutcome(result){
  const outcomes=new Map([['unchanged','Исходное событие не изменилось.'],['changed','Исходное событие изменилось.'],
   ['source-missing','Исходное событие не найдено.']]);
  const outcome=outcomes.get(result.state);
  if(!outcome||result.verified!==false)throw Error();
  return outcome+' Перенос не подтверждён. Перенос не повторялся.';
 }
 function offerMoveLookup(target,prefix,matched=false){
  const {key,id,owner}=target;
  const current=()=>!pageClosed&&card===target&&target.current()&&target.moveBound()&&
   !pendingSwitch&&!decidingNavigation()&&!pending&&!busy&&!loading&&!confirming&&!reconciling&&
   personalMail.get(key)?.toLowerCase()===owner.toLowerCase()&&selectorMail.get(key)?.toLowerCase()===owner.toLowerCase();
  if(!current()||!moveLookupReady()||status.children.length)return;
  const label=matched?'Сверить это событие без повтора':'Проверить журнал этого события';
  const button=placeButton(label,'pBrowseStatus'),text=prefix+moveCaution+` Нажмите «${label}».`;
  const mark=moveLookup={button,text};
  bindLookup(mark,label,{
   owns:()=>moveLookup===mark,current,ready:moveLookupReady,clear:clearMoveLookup,unavailable:moveUnavailable,
   lookup:!matched&&target,expected:'delete',
   request:()=>matched?api.personalDeleteReconcile(key,id):api.personalItemPending(key,id),
   next:()=>offerMoveLookup(target,'В журнале есть попытка перемещения этого события. Она могла быть сделана в другой карточке.',true),
   outcome(result,found){
    if(!matched)return found?null:'Для этого события в журнале нет попытки перемещения.'+moveCaution;
    if(!exactFields(result,['owner','state','verified'])||result.owner!==owner)throw Error();
    return 'Сверена попытка перемещения из журнала. '+moveOutcome(result);
   }
  });
  return true;
 }
 function offerDelete(target,request){
  if(typeof api.personalDeleteConfirm!=='function')return;
  const summary=deleteSummary.textContent;
  const move=request.move=placeButton('Переместить в «Удалённые»',deleteSummary.id);
  panel.append(move);
  const active=()=>!!request.token&&moveReviewLive(request,summary)&&typeof api.personalDeleteConfirm==='function'&&
   visible(move)&&Array.from(panel.children).includes(move)&&!move.children.length&&moveButtonLive(move)&&
   move.onclick===confirmMove&&move.textContent==='Переместить в «Удалённые»';
  move.onclick=confirmMove;
  function confirmMove(){
   if(decidingNavigation()||!active())return;
   if(!request.changes)return send();
   ask('pMove',`Несохранённые изменения ${request.changes} будут потеряны. Переместить событие в „Удалённые“?`,
    'Отбросить изменения и переместить',active,send,()=>move.focus?.());
  }
  async function send(){
   // С этого момента токен принадлежит записи, а не закрываемому обзору.
   const token=request.token;request.token=null;
   clearPrevious();target.submitted=confirming=true;
   resetDeleteReview();sync();
   const sending='Отправляем запрос на перемещение…';
   status.textContent=sending;
   let accepted=false,refusal;
   const release=personalRecovery?.beginConfirm(false,target.key);
   try{
    const result=await api.personalDeleteConfirm(token);
    try{
     accepted=exactFields(result,['owner','state','verified'])&&result.owner===target.owner&&
      result.state==='acknowledged'&&result.verified===false;
    }catch{}
   }catch(error){
    refusal=confirmRefusal(error);
   }finally{
    release?.();
    confirming=false;if(!pageClosed)syncReconcile();
   }
   if(pageClosed||card!==target||!target.current()||panel.hidden||detail.hidden)return;
   if(refusal==='Stale'){
    status.textContent='Данные события устарели. Запрос на перемещение не отправлен. Обновите список и откройте событие заново.';
    return;
   }
   if(!target.moveBound()||status.textContent!==sending||status.children.length)return;
   if(refusal==='PersonalEditOccupied'){status.textContent=occupiedText;return;}
   const prefix=accepted?'Запрос принят.':'Результат запроса неизвестен.';
   if(!offerMoveLookup(target,prefix))status.textContent=prefix+moveCaution;
  };
 }
 function syncDeleteReview(){
  if(!deleteStart)return;
  const target=card;
  if(!deleteAvailable(target))return resetDeleteReview();
  const blocked=()=>decidingNavigation()||busy||loading||!!pending||reconciling||reviewBusy()||checking||checkingPlace||!!timeRequest||optionsDirty();
  deleteStart.hidden=!!deleteReview;deleteStart.disabled=blocked();
  if(deleteStart.onclick)return;
  deleteStart.onclick=async function prepare(){
   if(deleteStart.onclick!==prepare||!deleteAvailable(target)||blocked())return;
   const snapshot=moveSnapshot(target);
   if(!snapshot.valid()||!visible(deleteStart)||deleteStart.disabled||!Array.from(panel.children).includes(deleteStart))return;
   const request=deleteReview={...snapshot,token:null,cancel};
   function cancel(){
    if(deleteReview!==request)return;
    resetDeleteReview();sync();deleteStart.focus?.();
   }
   deleteBack.onclick=cancel;deleteBack.hidden=false;
   const preparing='Готовим предпросмотр. Ничего не удалено.';
   deleteSummary.textContent=preparing;
   sync();deleteBack.focus?.();
   let token;
   try{
    if(!moveReviewLive(request,preparing))throw Error();
    const result=await runStage(()=>deleteEditor.stage(target.key,target.id,target.revision),()=>moveReviewLive(request,preparing));
    token=stageToken(result);
    if(!moveReviewLive(request,preparing)||!matchesDelete(target,result,true))throw Error();
    const {owner,subject,allDay}=target.expected;
    const when=(allDay?'':'Время: ')+interval(target.expected).label;
    deleteSummary.textContent=`Перемещение в «Удалённые» · Ящик: ${owner} · Тема: ${subject||'Без темы'} · ${when}. Ничего не удалено.`;
    offerDelete(target,request);
    request.token=token;
   }catch{
    discardDelete(token);
    if(deleteReview!==request)return;
    cancel();
    if(deleteAvailable(target))deleteSummary.textContent='Не удалось подготовить предпросмотр. Ничего не удалено.';
   }
  };
 }
 function syncDeleteCheck(){
  if(!checkDelete||!deleteStatus)return;
  const target=card;
  const available=()=>deleteAvailable(target)&&typeof api.personalDeleteCheck==='function';
  if(!available())return clearDeleteCheck();
  checkDelete.hidden=false;checkDelete.disabled=checkingDelete||busy||loading||!!pending||!!schedule?.reviewing;
  if(checkDelete.onclick)return;
  checkDelete.onclick=async function run(){
   if(checkDelete.onclick!==run||checkDelete.disabled||checkingDelete||!available())return;
   checkingDelete=checkDelete.disabled=true;syncOptionResets();deleteStatus.textContent='Проверяем право на удаление…';
   let matched=false;
   try{
    const result=await api.personalDeleteCheck(target.key,target.id,target.revision);
    matched=matchesDelete(target,result);
   }catch{}
   if(checkDelete.onclick!==run)return;
   if(!available())return clearDeleteCheck();
   checkingDelete=false;syncDeleteCheck();syncOptionResets();
   deleteStatus.textContent=(matched?'Право на удаление подтверждено':'Не удалось подтвердить право на удаление')+
    '. Ничего не удалено. Проверка не гарантирует удаление.';
  };
 }
 function timeReviewBusy(){return !!(timeRequest?.stage||timeToken);}
 function otherReviewBusy(){return !!(schedule?.reviewing||card?.descriptionDraft?.reviewing||detailsReview||deleteReview||preparations||reviewToken||preparingPlace||placeToken||timeReviewBusy());}
 function nonCategoryReviewBusy(){return !!sensitivityReview||!!reminderReview||!!busyReview||otherReviewBusy();}
 function reviewBusy(){return !!categoriesReview||nonCategoryReviewBusy();}
 function syncReconcile(){
  schedule?.revalidate();
  if(card?.submitted)card.descriptionDraft?.clear();
  card?.descriptionDraft?.sync();
  // Временная блокировка полей при inspect не отменяет готовый обзор.
  const holdDetails=checkingCardSwitch&&detailsReview?.token&&!meetingWritesBlocked();
  if(!holdDetails&&detailsReview&&!detailsReview.live())invalidateDetails();
  syncSensitivity();
  syncReminder();
  syncBusy();
  syncDeleteReview();
  syncDeleteCheck();
  syncCategories();
  card?.days?.sync();
  if(!holdDetails)syncDetails();
  card?.descriptionDraft?.syncInput();
  const locked=busy||reconciling||confirming||reviewBusy()||optionsDirty();
  const textLocked=locked||!!card?.days?.dirty();
  schedule?.sync(textLocked);
  syncOptionResets();
  if(stageButton)stageButton.disabled=textLocked;
  if(placeStage)placeStage.disabled=textLocked;
  if(timeStage)timeStage.disabled=locked||!!timeRequest;
  if(hasTime)checkTime.disabled=!!timeRequest||!!timeToken||!!schedule?.reviewing;
  if(hasPlace)checkPlace.disabled=checkingPlace||!!preparingPlace||!!placeToken||!!schedule?.reviewing;
  if(checkButton)checkButton.disabled=checking||busy||!!schedule?.reviewing;
  syncCheck($('pReconcile'),$('pReconcileStatus'),api.personalSubjectReconcile);
  syncCheck(placeReconcile,$('pLocationReconcileStatus'),api.personalLocationReconcile);
  syncCheck(timeReconcile,$('pTimeReconcileStatus'),api.personalTimeReconcile);
 }
 function syncCheck(reconcile,outcome,method){
  if(!reconcile||!outcome)return;
  const target=card;
  const available=()=>target&&target===card&&!target.submitted&&target.current()&&!meetingWritesBlocked()&&typeof method==='function'&&
   personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase();
  reconcile.hidden=!available()||reviewBusy()||confirming;
  reconcile.disabled=reconcile.hidden||busy||!!pending||loading||reconciling;
  if(reconcile.hidden){reconcile.onclick=null;if(outcome.textContent)outcome.textContent='';return;}
  if(reconcile.onclick)return;
  reconcile.onclick=async function run(){
   const version=textVersion;
   const live=()=>version===textVersion&&!decidingNavigation()&&reconcile.onclick===run&&!reconcile.hidden&&available();
   if(!live()||reconcile.disabled||reconciling||reviewBusy()||confirming||busy||pending)return;
   reconciling=true;syncReconcile();outcome.textContent='Проверяем результат сохранения…';
   let text;
   try{
    const result=await method.call(api,target.key,target.id);
    if(result&&typeof result==='object'&&!Array.isArray(result)&&Reflect.ownKeys(result).length===3&&
       ['owner','state','verified'].every(k=>Object.hasOwn(result,k))&&result.owner===target.owner&&result.verified===false)
     text=result.state==='target-present'&&reconcile===timeReconcile?'Время соответствует запрошенному изменению':
      result.state==='target-present'&&reconcile===placeReconcile?'Место соответствует запрошенному изменению':observations.get(result.state);
   }catch{}finally{
    reconciling=false;
    if(live())outcome.textContent=(text||'Не удалось проверить результат сохранения')+'. Сохранение не подтверждено. Не повторяйте сохранение.';
    else if(card===target&&version!==textVersion)outcome.textContent='';
    syncReconcile();
   }
  };
 }
 const occupiedText='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
 function confirmRefusal(error){
  try{
   const code=error?.code;
   if(code!==undefined)return code;
   const message=error?.message;
   if(message===occupiedText)return 'PersonalEditOccupied';
   if(message==='Организатор или Exchange изменил встречу. Откройте её заново.')return 'Stale';
  }catch{}
 }
 const editFields=new Map([
  ['тему','subject'],['место','location'],['тему и место','details'],['время','time'],['даты','days'],
  ['тему, место и время','schedule'],['время и тему','schedulePair'],['время и место','schedulePair'],
  ['занятость','busy'],['напоминание','reminder'],['конфиденциальность','sensitivity'],['категории','categories']
 ]);
 const journalFields=personalRecoveryFields();
 const editUnknown='Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange.';
 const editCaution=' Изменение не подтверждено. Не повторяйте сохранение.';
 const editUnavailable='Сверка этого изменения недоступна.'+editCaution;
 let editLookup=null;
 function clearEditLookup(message){
  if(!editLookup)return;
  const {button,text}=editLookup;editLookup=null;
  removeDetailsButton(button);
  if(message&&status.textContent===text)status.textContent=message;
 }
 function attemptField(result,{owner,id}){
  if(!exactFields(result,['owner','id','field'])||result.owner!==owner||result.id!==id)throw Error();
  const {field}=result;
  if(field!==null&&field!=='delete'&&!journalFields.has(field))throw Error();
  return field;
 }
 function editOutcome({state,verified},field,journalAttempt=false){
  if(verified!==false)throw Error();
  const prefix=journalAttempt?'Сверена попытка из журнала, не текущий черновик. ':'';
  let message;
  if(state==='unchanged')message='Исходное событие не изменилось.';
  else if(state==='changed')message='Исходное событие изменилось.';
  else if(state==='target-present'){
   const plural=journalAttempt?'с данными в журнале.':'с запрошенными.';
   const singular=journalAttempt?'с записью в журнале.':'с запрошенным.';
   message=field==='schedule'?'Тема, место и время совпадают '+plural:
    field==='schedulePair'?'Итоговые значения совпадают '+plural:'Значение поля совпадает '+singular;
  }else throw Error();
  return prefix+message+' Изменение не подтверждено. Повторной записи не было.';
 }
 function offerEditLookup(target,field,matched=false){
  if(!target||!field||typeof panel.append!=='function')return;
  const {key,id,owner,optionView:{form,mailbox}}=target;
  const method=`personal${field[0].toUpperCase()+field.slice(1)}Reconcile`;
  const ready=()=>!meetingWritesBlocked()&&!$('writeWarning')?.textContent&&
   typeof api.personalItemPending==='function'&&typeof api[method]==='function';
  // После Confirm описание очищено, но выбор и поколение исходной карточки должны сохраниться.
  const current=()=>card===target&&sameOptionView(target)&&!pendingSwitch&&!decidingNavigation()&&
   !pending&&!busy&&!loading&&!confirming&&!reconciling&&selectorMail.get(key)?.toLowerCase()===owner.toLowerCase()&&
   select.value===id&&intervals.has(id)&&$('pSearch')===pSearch&&pSearch.value===target.filter&&
   $('pList')===list&&$('pOpen')===open&&[form,mailbox,panel,status,select,pSearch,list,open].every(visible)&&
   detail.hidden&&detail.isConnected!==false&&!detail.textContent&&!detail.children.length&&!status.children.length&&
   (!panel.contains||[detail,status,select,pSearch].every(node=>panel.contains(node)));
  if(!current()||!ready())return;
  const label=matched?'Сверить попытку из журнала без повтора':'Проверить журнал события';
  const prefix=matched?'В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке.'+editCaution:editUnknown;
  const text=prefix+` Нажмите «${label}».`,button=placeButton(label,'pBrowseStatus');
  const mark=editLookup={button,text};
  bindLookup(mark,label,{
   owns:()=>editLookup===mark,current,ready,clear:clearEditLookup,unavailable:editUnavailable,
   lookup:!matched&&target,expected:field,
   request:()=>matched?api[method](key,id):api.personalItemPending(key,id),
   next:()=>offerEditLookup(target,field,true),
   outcome(result,found){
    if(!matched)return found?null:'Для этого события в журнале нет попытки такого изменения.'+editCaution;
    if(!exactFields(result,['owner','state','verified'])||result.owner!==owner)throw Error();
    return editOutcome(result,field,true);
   }
  });
  return true;
 }
 // Отказ Stage не говорит, какая операция заняла общий резерв события.
 const notSent='Новая операция не отправлена.';
 const stageRefused=Symbol();
 const noAttempt='Для этого события в журнале нет незавершённых попыток.';
 const searchLabel='Найти попытку для этого события';
 let previous=null,stageGeneration=0;
 function listPublished(key,rows){
  if(!card||card.key!==key||previous&&!previous.search)return;
  if(!(card.lookupEmpty&&status.textContent===noAttempt)&&!previous?.reading())return;
  if(!Array.from(rows).some(row=>row.id===card.id))return;
  // Список не заменяет проверку по ключу. В фоне оставляем только приглашение к ручной проверке.
  offerPrevious(card,null,true,document.hidden?`Чтобы проверить журнал, нажмите «${searchLabel}».`:
   `Список содержит попытку для этого события. Нажмите «${searchLabel}».`);
 }
 function clearPrevious(message){
  stageGeneration++;
  if(card)card.lookupEmpty=message===noAttempt;
  if(!previous)return;
  const {button,text,direct,initial}=previous;previous=null;
  removeDetailsButton(button);
  const fallback=direct?initial:notSent;
  if(status.textContent===text&&text!==(message||fallback))status.textContent=message||fallback;
 }
 // Поиск из открытой карточки не означает отказ новой операции.
 function syncDirectLookup(target,reviewing){
  if(!target.moveBound||previous&&!previous.direct)return;
  if(reviewing||reconciling||confirming||busy||loading||pending||pendingSwitch||decidingNavigation()||meetingWritesBlocked()){
   if(previous)clearPrevious();
   return;
  }
  if(!previous)offerPrevious(target,null,true,status.textContent);
 }
 function errorCode(error){try{return error?.code;}catch{return null;}}
 function uncertainStage(error){
  const code=errorCode(error);
  try{return code==='Uncertain'||code===undefined&&error?.message==='Сервер мог принять отправку. Автоповтора нет. Проверьте календарь и «Отправленные» в Exchange, не создавайте дубликат.';}
  catch{return false;}
 }
 async function runStage(send,live){
  clearPrevious();
  const target=card,version=stageGeneration;
  try{return await send();}
  catch(error){
   if(!uncertainStage(error))throw error;
   if(version===stageGeneration&&target&&target===card&&!document.hidden&&live())offerPrevious(target);
   throw stageRefused;
  }
 }
 function offerPrevious(target,field,direct=false,initial=''){
  const {key,id,owner}=target;
  const search=direct&&!field;
  const current=()=>card===target&&!target.submitted&&sameOptionView(target)&&target.moveBound()&&intervals.has(id)&&
   !pendingSwitch&&!decidingNavigation()&&!pending&&!busy&&!loading&&!confirming&&!reconciling&&
   (!direct||!reviewBusy()&&!target.days?.reviewing)&&
   selectorMail.get(key)?.toLowerCase()===owner.toLowerCase()&&!status.children.length&&(!panel.contains||panel.contains(status));
  if(!current()||!search&&document.hidden)return;
  const moving=field==='delete';
  const [name,method]=moving?['Перемещение в «Удалённые»','personalDeleteReconcile']:journalFields.get(field)||[];
  const prefix=((direct?'':notSent+' ')+(field?`Предыдущая попытка: ${name}.`:'')).trimEnd();
  const unavailable=(prefix+' '+(field?(moving?moveUnavailable:editUnavailable):'Не удалось однозначно определить предыдущую попытку.')).trimStart();
  const ready=()=>!meetingWritesBlocked()&&!$('writeWarning')?.textContent&&typeof api.personalItemPending==='function'&&
   (!field||typeof api[method]==='function');
  if(!ready()||typeof panel.append!=='function'){
   if(!search)status.textContent=field?unavailable:notSent+' Проверка предыдущей попытки недоступна.';
   return;
  }
  const label=search?searchLabel:field?'Сверить предыдущую попытку без повтора':'Проверить предыдущую попытку';
  if(search&&previous)clearPrevious(initial);
  const mark=previous={button:placeButton(label,'pBrowseStatus'),direct,search,initial,text:search?initial:prefix+` Нажмите «${label}».`};
  bindLookup(mark,label,{
   owns:()=>previous===mark,current,ready,clear:clearPrevious,unavailable,
   lookup:!field&&target,
   request:()=>field?api[method](key,id):api.personalItemPending(key,id),
   next:found=>offerPrevious(target,found,direct,initial),
   outcome(result,found){
    if(field){
     if(!exactFields(result,['owner','state','verified'])||result.owner!==owner)throw Error();
     return moving?moveOutcome(result):editOutcome(result,field);
    }
    if(found===null)return search?noAttempt:unavailable;
    return null;
   }
  });
 }
 async function confirmChange(current,field,send,matches){
  clearPrevious();
  const target=card;
  card?.descriptionDraft?.clear();
  confirming=true;clearCardPanels();clearTime();clearLocation();clearSubject();syncReconcile();detail.hidden=true;detail.textContent='';
  const saving=`Сохраняем и проверяем ${field} в Exchange…`;
  status.textContent=saving;
  let verified=false,refusal;
  const release=personalRecovery?.beginConfirm(true,target?.key);
  try{
   const result=await send();
   // Ошибка разбора уже полученного ответа не доказывает отказ до записи.
   try{verified=matches(result)&&result.verified===true;}catch{}
  }catch(error){
   // После начала личного UpdateItem контроллер возвращает ошибки только как Uncertain.
   refusal=confirmRefusal(error);
  }finally{
   release?.();
   confirming=false;if(current()&&(verified||refusal==='Stale'))card=null;
   syncReconcile();
  }
  if(!current())return;
  if(refusal==='Stale'){
   status.textContent='Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.';
   return;
  }
  const success=field==='напоминание'?'Напоминание сохранено и проверено':
   field==='тему, место и время'?'Тема, место и время сохранены и проверены':
   field==='время и тему'?'Время и тема сохранены и проверены':
   field==='время и место'?'Время и место сохранены и проверены':
   field==='тему и место'?'Тема и место сохранены и проверены':
   field==='категории'?'Категории сохранены и проверены':
   field==='конфиденциальность'?'Конфиденциальность сохранена и проверена':
   field==='занятость'?'Занятость сохранена и проверена':field==='даты'?'Даты сохранены и проверены':field==='время'?'Время сохранено и проверено':field==='место'?'Место сохранено и проверено':'Тема сохранена и проверена';
  if(verified)status.textContent=success+' в Exchange. Обновите список.';
  else if(!pageClosed&&card===target&&status.textContent===saving&&!status.children.length){
   if(refusal==='PersonalEditOccupied'){status.textContent=occupiedText;return;}
   if(!offerEditLookup(target,editFields.get(field)))status.textContent=editUnknown;
  }
 }
 function takeToken(){
  const token=reviewToken;reviewToken=null;return token;
 }
 function discard(token){
  if(!token)return;
  try{Promise.resolve(editor.discard(token)).catch(()=>{});}catch{}
 }
 function clearSubject(){
  schedule?.remove();
  if(!canCompare)return;
  checkButton=null;refreshSubject=null;stageButton=null;
  draft.hidden=true;subject.oninput=null;subject.value=diff.textContent='';actions.replaceChildren();
  syncDetails();
  discard(takeToken());
 }
 function showSubject({subject:original,owner,revision},key,id,current,keepInput=false){
  const before=original??'';
  if(!canCompare||typeof before!=='string')return;
  const compare=document.createElement('button'),cancel=document.createElement('button');
  compare.type=cancel.type='button';compare.textContent='Сравнить';cancel.textContent='Отмена';
  let edit=0,reviewing=false;
  const active=()=>current()&&subject.oninput===changed&&!draft.hidden&&!draft.disabled;
  const comparison=after=>`До: ${before||'Без темы'} → После: ${after}`;
  function changed(){
   if(!current()||subject.oninput!==changed)return;
   textChanged();edit++;diff.textContent='';
   if(categoriesReview||editableDetails||editableDescription)syncReconcile();
   card?.days?.textChanged?.();
   if(reviewing)refreshSubject();
  }
  if(!keepInput)subject.value=before;
  subject.oninput=changed;
  function validated(){
   if(!active())return;
   const raw=subject.value,after=raw.trim();
   if(!after||after.length>255||/[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff]/u.test(raw))diff.textContent='Укажите тему в одну строку длиной до 255 символов.';
   else if(after===before.trim())diff.textContent='Тема не изменилась.';
   else return after;
  }
  compare.onclick=()=>{
   if(!active()||reviewing)return;
   edit++;
   const after=validated();if(after)diff.textContent=comparison(after);
  };
  cancel.onclick=()=>{
   if(!active()||reviewing||card?.current!==current||!subjectBound(card))return;
   card.subjectCancelled=true;
   clearSubject();syncReconcile();card.days?.textChanged?.();open.focus?.();
  };
  actions.replaceChildren(compare,cancel);draft.hidden=false;
  if(typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision))return;
  const check=document.createElement('button');checkButton=check;
  check.type='button';check.textContent='Сверить с Exchange';check.disabled=checking;actions.append(check);
  const matches=(result,after,extra)=>matchesChange(owner,before,result,after,extra);
  check.onclick=async()=>{
   if(decidingNavigation()||checking||checkButton!==check||reviewing||schedule?.reviewing)return;
   const after=validated();if(!after)return;
   const mark=++edit,raw=subject.value;
   const version=textVersion,live=()=>version===textVersion&&checkButton===check&&active()&&mark===edit&&subject.value===raw;
   checking=check.disabled=true;diff.textContent='';syncOptionResets();
   try{
    const result=await api.personalSubjectPreview(key,id,before,after,revision);
    if(!live())return;
    if(!matches(result,after))throw Error();
    diff.textContent=`${comparison(after)}. Сверено с Exchange. Изменения НЕ сохранены.`;
   }catch{
    if(live())diff.textContent='Не удалось сверить тему. Откройте событие заново.';
   }finally{
    checking=false;if(checkButton)checkButton.disabled=false;syncDeleteReview();syncOptionResets();
   }
  };
  if(typeof editor?.stage!=='function'||typeof editor.confirm!=='function'||typeof editor.discard!=='function')return;
  refreshSubject=()=>{
   const token=takeToken();
   diff.textContent='';
   showSubject({subject:original,owner,revision},key,id,current,true);
   if(card?.current===current)card.subjectInput=subject.oninput;
   schedule?.subjectChanged(subject.oninput);
   syncReconcile();
   discard(token);
  };
  if(meetingWritesBlocked()){
   status.textContent='Личное событие проверено по данным Exchange. Только просмотр.';
   return;
  }
  status.textContent='Личное событие проверено по данным Exchange. Можно изменить тему.';
  const stage=document.createElement('button');stageButton=stage;
  stage.type='button';stage.textContent='Подготовить сохранение';actions.append(stage);
  let staging=false;
  stage.onclick=async()=>{
   if(decidingNavigation()||staging||reconciling||reviewing||schedule?.reviewing||card?.descriptionDraft?.reviewing||detailsReview||reminderReview||preparingPlace||placeToken||timeReviewBusy()||meetingWritesBlocked()||!active()||card?.days?.dirty()||optionsDirty())return;
   if(confirming){diff.textContent='Дождитесь завершения предыдущего сохранения.';return;}
   const after=validated();if(!after)return;
   const mark=++edit,raw=subject.value;
   const live=()=>!meetingWritesBlocked()&&active()&&edit===mark&&subject.value===raw;
   const version=textVersion;
   staging=stage.disabled=true;preparations++;syncReconcile();diff.textContent='Готовим обзор…';
   let token;
   try{
    const result=await runStage(()=>editor.stage(key,id,before,after,revision),()=>version===textVersion&&live()&&!descriptionDirty());
    token=stageToken(result);
    if(version!==textVersion||!live()||descriptionDirty()){discard(token);return;}
    if(!matches(result,after,'token'))throw Error();
    reviewToken=token;reviewing=true;
   }catch(error){
    discard(token);
    if(live())diff.textContent=error===stageRefused?notSent:'Не удалось подготовить сохранение. Откройте событие заново.';
    return;
   }finally{
    if(version!==textVersion&&live())diff.textContent='';
    staging=stage.disabled=false;preparations--;syncReconcile();
   }
   const save=document.createElement('button'),back=document.createElement('button');
   save.type=back.type='button';save.textContent='Сохранить';back.textContent='Назад';
   diff.textContent=`Ящик: ${owner} · ${comparison(after)}. Без приглашений. Изменения ещё не сохранены.`;
   actions.replaceChildren(save,back);
   back.onclick=()=>{if(live()){changed();subject.focus?.();}};
   bindPartial('тему',actions,diff,save,back,()=>live()&&reviewToken===token,()=>{
    // До вызова API снимаем весь редактор вместе с обработчиками старой карточки.
    const owned=takeToken();
    return confirmChange(current,'тему',()=>editor.confirm(owned),result=>matches(result,after,'verified'));
   });
  };
 }
 let generation=0,loading=false;
 const source=new Map(),intervals=new Map();
 let dayFormat;
 function allDayLabel({start,end}){
  const first=recDate(start),last=recDate(end);
  if(!first||!last||first.getUTCFullYear()===0||last<=first)throw Error();
  // Граница конца исключается. Считаем и показываем дни без сдвига в местный пояс.
  last.setUTCDate(last.getUTCDate()-1);
  dayFormat??=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
  return 'Весь день: '+dayFormat.format(first)+(last>first?' — '+dayFormat.format(last):'');
 }
 function timedBound(value){
  if(typeof value!=='string'||!/^(?!0000)\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value)||!recDate(value.slice(0,10)))throw Error();
  return new Date(value);
 }
 function exchangeParts(instant,timeZone){
  const format=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
   hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'longOffset'});
  const p=Object.fromEntries(format.formatToParts(instant).map(({type,value})=>[type,value]));
  p.offset=p.timeZoneName==='GMT'?'UTC+00:00':p.timeZoneName.replace(/^GMT/,'UTC');
  return p;
 }
 function exchangeInstant(instant,zone){
  if(!zone?.id)return 'зона не указана';
  const {id,timeZone}=zone,unknown=`неизвестная зона (${id})`;
  if(typeof timeZone!=='string'||!timeZone)return unknown;
  try{
   const p=exchangeParts(instant,timeZone);
   return `${p.day}.${p.month}.${p.year.padStart(4,'0')} ${p.hour}:${p.minute}:${p.second} ${p.offset} (${id})`;
  }catch{return unknown;}
 }
 const timeBox=$('pTimeDraft'),timeHint=$('pTimeHint'),timeDiff=$('pTimeDiff'),checkTime=$('pCheckTime');
 const fromTime=$('pNewStart'),toTime=$('pNewEnd'),hasTime=timeBox&&timeHint&&timeDiff&&checkTime&&fromTime&&toTime;
 const timeActions=$('pTimeActions');
 let schedule=null;
 function showSchedule(target,{first,last,zoneId,timeZone,comparison}){
  const {owner,expected:{subject:beforeSubject},beforeLocation}=target;
  if(!canCompare||!hasPlace||draft.hidden||placeBox.hidden||!validDetail(beforeSubject)||!validDetail(beforeLocation,true))return;
  const result=document.createElement('p');result.id='pScheduleDiff';result.setAttribute('role','status');
  if(result.style){result.style.whiteSpace='pre-wrap';result.style.overflowWrap='anywhere';}
  const button=placeButton('Сравнить тему, место и время',result.id);
  let check,verified,request,stage,preview,review,subjectInput=subject.oninput;
  function resetCheck(){request=null;if(verified?.textContent)verified.textContent='';}
  function release(){
   const old=review;review=null;
   if(preview)preview.textContent='';
   if(!old)return;
   removeDetailsButton(old.save);removeDetailsButton(old.back);bindStage();
   old.discard(old.token);
  }
  function reset(){resetCheck();release();if(result.textContent)result.textContent='';}
  let editVersion=0;
  schedule={get checking(){return !!request;},get reviewing(){return !!review;},subjectChanged(handler){subjectInput=handler;},
  pauseSave(paused){if(review?.save)review.save.disabled=paused;},
  dirty(){
   return card===target&&!target.submitted&&(!!review||
    textChanges().length>0&&rangeDirty());
  },switchSnapshot(){
   // Незавершённый запрос не даёт разрешения на запись после переключения.
   resetCheck();if(review&&!review.token)release();
   syncReconcile();
   const mark=review,token=mark?.token,version=editVersion,form=$('personalForm'),mailbox=$('owner');
   const values=()=>JSON.stringify([subject.value,place.value,erase.checked,fromTime.value,toTime.value,
    pSearch.value,personalFields(),personalDateValues(),personalRecFormState()]);
   const initial=values();
   return ()=>card===target&&!target.submitted&&!pageClosed&&!pending&&tab()==='personal'&&
    bound===target.key+'|personal'&&personalMail.get(target.key)?.toLowerCase()===owner.toLowerCase()&&
    $('personalForm')===form&&$('owner')===mailbox&&$('pCandidate')===select&&select.value===target.id&&
    $('pDetail')===detail&&$('pBrowse')===panel&&!panel.hidden&&!detail.hidden&&!timeBox.hidden&&
    review===mark&&review?.token===token&&version===editVersion&&values()===initial;
  },reset(){
   dismiss();editVersion++;
   const refresh=!!review||!!request;reset();if(refresh)syncReconcile();
  },revalidate(){
   if(review&&(meetingWritesBlocked()||!busy&&!pendingSwitch&&!review.live()))release();
  },sync(locked){
   locked=locked||!!warning;
   if(check)check.disabled=locked;
   if(stage){stage.disabled=locked||!!request;stage.hidden=preview.hidden=meetingWritesBlocked();}
   if(locked&&!review)resetCheck();
  },remove(){
   dismiss();
   reset();button.onclick=null;button.hidden=result.hidden=true;
   removeDetailsButton(stage);removeDetailsButton(preview);
   if(check){check.onclick=null;check.hidden=verified.hidden=true;check.remove?.();verified.remove?.();}
   button.remove?.();result.remove?.();schedule=null;
  }};
  const pairNotice=' Совместное сохранение этих двух изменений пока недоступно.';
  function values(output,allowPair=false){
   const title=subject.value,clear=erase.checked,raw=place.value,location=clear?'':raw,from=fromTime.value,to=toTime.value;
   if(!validDetail(title)||!validDetail(location,clear||allowPair&&beforeLocation==='')){
    output.textContent='Укажите тему и место в одну строку до 255 символов без пробелов по краям. Для очистки отметьте «Очистить место». Ничего не сохранено.';return;
   }
   if(!validMinute(from)||!validMinute(to)||from>=to){
    output.textContent='Укажите время с точностью до минуты. Окончание должно быть позже начала. Ничего не сохранено.';return;
   }
   const topicChanged=title!==beforeSubject,placeChanged=location!==beforeLocation;
   const enough=allowPair?(topicChanged||placeChanged)&&(!clear||placeChanged):topicChanged&&placeChanged;
   if(!enough||from===first.value&&to===last.value){
    output.textContent=allowPair?'Измените тему или место и хотя бы одну границу времени. Ничего не сохранено.':
     'Измените тему, место и хотя бы одну границу времени. Ничего не сохранено.';return;
   }
   const summary=`Ящик: ${owner}.\n`+
    (topicChanged?`Тема. Было: «${beforeSubject}». Стало: «${title}».\n`:'Тема без изменений.\n')+
    (placeChanged?`Место. Было: ${beforeLocation?`«${beforeLocation}»`:'не указано'}. Стало: ${clear?'очистить':`«${location}»`}.\n`:'Место без изменений.\n')+
    `Часовой пояс события: ${zoneId} (${timeZone}). `;
   return {title,clear,raw,location,from,to,summary,pair:topicChanged!==placeChanged};
  }
  button.onclick=function compare(){
   if(button.onclick!==compare||card!==target||!target.current()||pageClosed||target.submitted||document.hidden||
      button.disabled||draft.disabled||placeBox.disabled||timeBox.disabled||
      ![panel,detail,draft,subject,placeBox,place,erase,timeBox,fromTime,toTime,button,result].every(visible))return;
   const input=values(result,true);if(!input)return;
   const {summary,from,to}=input;
   result.textContent=`Локальное сравнение. ${summary}До: ${first.label} — ${last.label}. После: ${from.replace('T',' ')} — ${to.replace('T',' ')}. `+
    'Время не сверено с Exchange. Ничего не сохранено.'+
    (input.pair&&!pairWritable()?pairNotice:'');
  };
  timeBox.append(button,result);
  if(meetingWritesBlocked()||typeof api.personalScheduleCheck!=='function')return;
  verified=document.createElement('p');verified.id='pScheduleCheckDiff';verified.setAttribute('role','status');
  if(verified.style){verified.style.whiteSpace='pre-wrap';verified.style.overflowWrap='anywhere';}
  check=placeButton('Сверить тему, место и время с Exchange',verified.id);
  const {key,id,revision,expected:{start,end}}=target;
  target.optionView??={form:$('personalForm'),mailbox:$('owner'),description:detail.textContent};
  const {form,mailbox,description}=target.optionView;
  const fields={pSubjectDraft:draft,pNewSubject:subject,pLocationDraft:placeBox,pNewLocation:place,
   pClearLocation:erase,pTimeDraft:timeBox,pNewStart:fromTime,pNewEnd:toTime};
  const inputs=[place,fromTime,toTime].map(node=>[node,node.oninput]);
  function active(action,output){
   return optionAvailable(target)&&sameOptionView(target)&&!document.hidden&&!$('writeWarning')?.textContent&&
    typeof api.personalScheduleCheck==='function'&&!pendingSwitch&&!busy&&!loading&&!pending&&!reconciling&&!optionsDirty()&&!target.days?.dirty()&&
    !draft.disabled&&!placeBox.disabled&&!timeBox.disabled&&!subject.disabled&&!erase.disabled&&!!place.disabled===!!erase.checked&&
    !fromTime.disabled&&!toTime.disabled&&detail.textContent===description&&!detail.children.length&&
    Object.entries(fields).every(([name,node])=>$(name)===node&&visible(node))&&
    subjectInput&&subject.oninput===subjectInput&&inputs.every(([node,handler])=>handler&&node.oninput===handler)&&erase.onchange===place.oninput&&
    [form,mailbox,panel,select,status,detail,action,output].every(visible)&&
    [action,output].every(node=>timeBox.contains?timeBox.contains(node):Array.from(timeBox.children).includes(node));
  }
  function times(pair,title,location){
   if(!exactFields(pair,['subject','location','start','end'])||pair.subject!==title||pair.location!==location)throw Error();
   return {start:pair.start,end:pair.end};
  }
  function difference(r,input,extra){
   const keys=['owner','zoneId','before','after'];if(extra)keys.push(extra);
   if(!exactFields(r,keys))throw Error();
   const {title,location,from,to,summary}=input;
   const time=comparison({owner:r.owner,zoneId:r.zoneId,before:times(r.before,beforeSubject,beforeLocation),after:times(r.after,title,location)},from,to);
   return `${summary}${time} Ничего не сохранено.`;
  }
  function args({title,location,from,to}){return [key,id,beforeSubject,beforeLocation,start,end,zoneId,title,location,from,to,revision];}
  function unchanged({title,raw,clear,from,to}){
   return subject.value===title&&place.value===raw&&erase.checked===clear&&fromTime.value===from&&toTime.value===to;
  }
  async function verify(){
   const ready=()=>check.onclick===verify&&!check.disabled&&!reviewBusy()&&active(check,verified);
   if(review)return;
   resetCheck();if(!ready())return;
   const input=values(verified,pairAvailable());if(!input)return;
   const mark=request={};if(stage)stage.disabled=true;syncOptionResets();
   const live=()=>request===mark&&ready()&&unchanged(input)&&(!input.pair||pairAvailable());
   try{
    const r=input.pair?await schedulePairCheck(...args(input)):await api.personalScheduleCheck(...args(input));
    if(!live())return;
    verified.textContent='Сверено с Exchange. '+difference(r,input)+(input.pair&&!pairWritable()?pairNotice:'');
   }catch{
    if(live())verified.textContent='Не удалось сверить тему, место и время с Exchange. Проверьте данные и откройте событие заново. Ничего не сохранено.';
   }finally{if(request===mark){request=null;if(stage)stage.disabled=false;syncOptionResets();}}
  }
  check.onclick=verify;timeBox.append(check,verified);
  const supported=()=>typeof api.personalScheduleStage==='function'&&typeof api.personalScheduleDiscard==='function';
  const writable=()=>supported()&&typeof api.personalScheduleCheck==='function'&&typeof api.personalScheduleConfirm==='function'&&
   typeof api.personalScheduleReconcile==='function'&&typeof api.personalEditPending==='function'&&!meetingWritesBlocked();
  const checkingFields=()=>request||checking||checkingPlace||checkingDelete||timeRequest||detailsRequest||busyRequest||
   reminderRequest||sensitivityRequest||categoriesRequest;
  if(!supported())return;
  preview=document.createElement('p');preview.id='pScheduleReview';preview.setAttribute('role','status');
  if(preview.style){preview.style.whiteSpace='pre-wrap';preview.style.overflowWrap='anywhere';}
  stage=placeButton('Подготовить изменения темы, места и времени',preview.id);
  if(pairWritable())timeHint.textContent+=` Чтобы сохранить время вместе с темой, местом или обоими полями, выберите «${stage.textContent}» и проверьте обзор.`;
  timeBox.append(stage,preview);bindStage();
  const attribute=(node,name)=>node.getAttribute?node.getAttribute(name):node[name];
  const inBox=node=>Array.from(timeBox.children).includes(node)&&visible(node);
  function validButton(node,title,handler){
   return inBox(node)&&node.onclick===handler&&!node.disabled&&node.type==='button'&&node.textContent===title&&
    !node.children.length&&attribute(node,'aria-describedby')==='pScheduleReview';
  }
  function currentReview(text){
   const displayed=$(preview.id);
   return inBox(preview)&&preview.id==='pScheduleReview'&&attribute(preview,'role')==='status'&&
    (displayed===preview||!displayed&&!preview.ownerDocument)&&preview.textContent===text&&!preview.children.length&&
    stage.disabled&&check.disabled&&check.onclick===verify&&!mailbox.disabled&&!select.disabled&&
    fromTime.onchange===fromTime.oninput&&toTime.onchange===toTime.oninput&&
    $('pNewBusy')===newBusy&&$('pReminderMode')===mode&&$('pReminderMinutes')===minutes&&
    $('pEditSensitivity')===editSensitivity&&$('pEditCategories')===editCategories&&
    [detail,draft,placeBox,timeBox].every(node=>panel.contains?.(node)!==false)&&draft.contains?.(subject)!==false&&
    placeBox.contains?.(place)!==false&&placeBox.contains?.(erase)!==false&&
    timeBox.contains?.(fromTime)!==false&&timeBox.contains?.(toTime)!==false;
  }
  function bindStage(){
   stage.onclick=async function prepare(){
    if(warning||stage.onclick!==prepare||stage.disabled||reviewBusy()||checkingFields()||!supported()||!active(stage,preview))return;
    const input=values(preview,pairReviewAvailable());if(!input)return;
    const discard=input.pair?schedulePairEditor.discard.bind(schedulePairEditor):api.personalScheduleDiscard.bind(api);
    const canSave=input.pair?pairWritable:writable;
    const send=canSave()?(input.pair?api.personalSchedulePairConfirm:api.personalScheduleConfirm).bind(api):null;
    const mark=review={
     discard(token){if(token)try{Promise.resolve(discard(token)).catch(()=>{});}catch{}},
     live:()=>review===mark&&stage.onclick===prepare&&supported()&&active(stage,preview)&&unchanged(input)&&
      (!input.pair||pairReviewAvailable())
    };
    preview.textContent='Готовим обзор. Ничего не сохранено.';syncReconcile();
    let token;
    try{
     const r=await runStage(()=>input.pair?schedulePairEditor.stage(...args(input)):api.personalScheduleStage(...args(input)),mark.live);
     token=stageToken(r);
     if(!mark.live())return;
     const saving=send&&canSave();
     const text='Обзор изменений. '+difference(r,input,'token')+(input.pair&&!saving?pairNotice:'');
     const back=mark.back=placeButton('Назад',preview.id);
     function goBack(){
      if(review!==mark)return;
      release();syncReconcile();stage.focus?.();
     }
     back.onclick=goBack;
     if(saving){
      const {start:newStart,end:newEnd}=r.after;
      const field=!input.pair?'тему, место и время':input.title!==beforeSubject?'время и тему':'время и место';
      const label=`Сохранить ${field}`,save=mark.save=placeButton(label,preview.id);
      save.onclick=async function confirm(){
       if(decidingNavigation()||review!==mark||!mark.token)return;
       if(!mark.live()||!canSave()||checkingFields()||!currentReview(text)||
          !validButton(save,label,confirm)||!validButton(back,'Назад',goBack)){
        release();preview.textContent='Обзор устарел. Ничего не сохранено.';syncReconcile();return;
       }
       const confirmed=mark.token;mark.token=null;target.submitted=true;
       await confirmChange(()=>sameOptionView(target),field,()=>send(confirmed),value=>{
        difference(value,input,'verified');
        return value.after.start===newStart&&value.after.end===newEnd;
       });
      };
      timeBox.append(save);
     }
     timeBox.append(back);preview.textContent=text;
     mark.token=token;token=null;back.focus?.();
    }catch{
     if(mark.live()){
      release();preview.textContent='Не удалось подготовить изменения темы, места и времени. Ничего не сохранено.';
     }
    }finally{
     mark.discard(token);
     if(review===mark&&!mark.token)release();
     if(card===target)syncReconcile();
    }
   };
  }
 }
 let timeRequest=null,timeToken=null,timeStage=null,refreshTime=null;
 function discardTime(token){
  if(token)try{Promise.resolve(api.personalTimeDiscard(token)).catch(()=>{});}catch{}
 }
 function resetTimeReview(){
  const token=timeToken;timeToken=timeStage=timeRequest=null;
  timeActions?.replaceChildren?.();timeDiff.textContent='';discardTime(token);
 }
 function clearTime(){
  schedule?.remove();
  if(!hasTime)return;
  refreshTime=null;resetTimeReview();timeBox.hidden=true;checkTime.onclick=null;
  fromTime.oninput=fromTime.onchange=toTime.oninput=toTime.onchange=null;
  fromTime.value=toTime.value=timeHint.textContent=timeDiff.textContent='';
 }
 function exactFields(value,keys){
  return value&&typeof value==='object'&&!Array.isArray(value)&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
 }
 function showDays({allDay,startZone,endZone},target){
  const {key,id,owner,revision,current,expected:{start,end}}=target;
  const {id:zoneId,timeZone}=startZone||{};
  if(allDay!==true||typeof api.personalDaysCheck!=='function'||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     typeof zoneId!=='string'||!zoneId.trim()||zoneId!==endZone?.id||typeof timeZone!=='string'||!timeZone||timeZone!==endZone.timeZone)return;
  try{new Intl.DateTimeFormat('ru-RU',{timeZone});}catch{return;}
  const lastDate=recDate(end);lastDate.setUTCDate(lastDate.getUTCDate()-1);
  const originalLast=lastDate.toISOString().slice(0,10);
  const sameMailbox=()=>current()&&!pageClosed&&!panel.hidden&&!meetingWritesBlocked()&&
   personalMail.get(key)?.toLowerCase()===owner.toLowerCase();
  const available=()=>card===target&&sameMailbox()&&!target.submitted&&!deleteReview&&!confirming&&
   !detail.hidden&&typeof api.personalDaysCheck==='function';
  const editable=['stage','discard','confirm'].every(k=>typeof daysEditor?.[k]==='function');
  const form=$('personalForm'),mailbox=$('owner'),description=detail.textContent;
  const clean=()=>subjectClean(target)&&place?.value===target.initialPlace&&!erase?.checked&&!optionsDirty();
  function release(token){
   if(token)try{Promise.resolve(daysEditor.discard(token)).catch(()=>{});}catch{}
  }
  let box,reset,hasEdits,textChanged,syncRead,reading=false,request=null,pausedForMove=false;
  function clear(){
   if(!box)return;
   pausedForMove=false;target.range=null;
   reset();box.hidden=true;box.remove?.();box=reset=hasEdits=textChanged=syncRead=null;
  }
  function sync(){
   // При проверке ящика owner временно указывает не на владельца карточки.
   if(checkingCardSwitch&&box&&!meetingWritesBlocked()&&!pageClosed){box.disabled=true;return;}
   // Обзор перемещения отменяет сравнение, но не введённые даты.
   if(deleteReview&&box&&card===target&&sameMailbox()&&!target.submitted){
    reset();box.disabled=true;pausedForMove=true;return;
   }
   if(!available())return clear();
   if(pausedForMove&&box){
    const {first,last}=target.range;
    clear();build(first.value,last.value);
   }
   if(!box)build();
   const blocked=busy||loading||!!pending||reviewBusy();
   box.disabled=blocked||reconciling;
   if(blocked||reconciling&&!reading)reset();
   syncRead?.();
  }
  function build(fromValue=start,toValue=originalLast){
   const group=box=document.createElement('fieldset'),legend=document.createElement('legend');
   legend.textContent=`Сравнение дат события на весь день · ${zoneId} (${timeZone})`;group.append(legend);
   function field(id,title,value){
    const label=document.createElement('label'),input=document.createElement('input');
    label.htmlFor=id;label.textContent=title;input.id=id;input.type='date';input.value=value;
    input.oninput=input.onchange=changed;group.append(label,input);return input;
   }
   const first=field('pDaysFirst','День начала',fromValue),last=field('pDaysLast','Последний день (включительно)',toValue);
   const diff=document.createElement('p');diff.id='pDaysDiff';diff.setAttribute('role','status');
   const check=placeButton('Сравнить даты',diff.id);
   const notice=document.createElement('p');notice.id='pDaysWarning';notice.setAttribute('role','status');
   const restore=placeButton('Вернуть исходные даты без записи',notice.id);
   restore.hidden=true;
   hasEdits=()=>first.value!==start||last.value!==originalLast;
   let stage,outcome;
   function cancelRead(){
    reading=false;
    if(outcome)outcome.textContent='';
   }
   function invalidate(){
    cancelRead();
    const old=request;request=null;check.disabled=false;diff.textContent='';
    if(old?.staging)target.descriptionDraft?.syncInput();
    if(stage)stage.disabled=!clean();
    for(const button of [old?.save,old?.back])if(button){button.hidden=true;button.onclick=null;button.remove?.();}
    release(old?.token);
    if(old)syncOptionResets();
   }
   function updateNotice(){
    restore.hidden=!hasEdits();
    if(!restore.hidden&&editable&&optionsDirty()){
     if(descriptionDirty()){notice.textContent='Перед подготовкой дат верните исходное описание.';return;}
     if(categoriesDirty()){notice.textContent='Перед подготовкой дат верните исходные категории.';return;}
     if(sensitivityDirty()){notice.textContent='Перед подготовкой дат верните исходный уровень конфиденциальности.';return;}
     notice.textContent=reminderDirty()?'Перед подготовкой дат верните исходное напоминание.':'Перед подготовкой дат верните исходную занятость. Сверка занятости ничего не сохраняет.';return;
    }
    if(!restore.hidden&&editable&&!clean()){
     notice.textContent='Изменённые даты не будут сохранены вместе с темой или местом. Перед подготовкой дат верните исходную тему и место.';return;
    }
    notice.textContent=restore.hidden?'':(editable?'Даты сохраняются отдельно.':'Изменённые даты не будут сохранены.')+' Чтобы подготовить сохранение темы или места, верните исходные даты.';
   }
   function changed(){
    if(box!==group)return;
    cancelNavigation();
    invalidate();updateNotice();
    syncReconcile();
   }
   const active=()=>box===group&&available()&&!group.disabled&&!busy&&!loading&&!pending&&!reconciling&&!reviewBusy()&&
    [panel,detail,group,first,last,check,diff].every(n=>!n.hidden&&n.isConnected!==false);
   restore.onclick=()=>{
    if(!active()||restore.hidden||restore.disabled||restore.isConnected===false)return;
    first.value=start;last.value=originalLast;changed();first.focus?.();
   };
   const inGroup=n=>visible(n)&&Array.from(group.children).includes(n);
   const identified=(node,id)=>node.id===id&&(!$(id)||$(id)===node);
   target.range={box:group,first,last,diff,input:changed,changed:hasEdits,token:()=>request?.token,
    attached:()=>Array.from(panel.children).includes(group)&&inGroup(first)&&inGroup(last)&&
     identified(first,'pDaysFirst')&&identified(last,'pDaysLast')&&inGroup(diff)&&identified(diff,'pDaysDiff'),
    cancelPending(){if(request&&!request.token)invalidate();}};
   const sameForm=()=>!document.hidden&&$('personalForm')===form&&$('owner')===mailbox&&$('pBrowse')===panel&&
    $('pCandidate')===select&&$('pDetail')===detail&&detail.textContent===description&&
    $('pNewSubject')===subject&&$('pNewLocation')===place&&$('pClearLocation')===erase&&
    [form,mailbox,panel,select,detail,group].every(visible)&&Array.from(panel.children).includes(group)&&
    [first,last,check,diff].every(inGroup)&&[first,last].every(n=>n.type==='date'&&!n.disabled&&n.oninput===changed&&n.onchange===changed)&&
    identified(first,'pDaysFirst')&&identified(last,'pDaysLast')&&identified(diff,'pDaysDiff')&&
    (!diff.getAttribute||diff.getAttribute('role')==='status')&&(!stage||inGroup(stage)&&stage.onclick===prepare)&&check.onclick===compare;
   function compare(){return run(false);}
   function prepare(){return run(true);}
   async function run(staging){
    if(decidingNavigation()||request||check.onclick!==compare||check.disabled||!active())return;
    if(staging&&(!clean()||stage.disabled||!sameForm()))return;
    const from=first.value,to=last.value,exclusive=recDate(to);
    if(!recDate(from)||from.startsWith('0000')||!exclusive||from>to||to==='9999-12-31'){
     diff.textContent='Проверьте даты. Последний день не может быть раньше начала. Ничего не сохранено.';return;
    }
    if(from===start&&to===originalLast){diff.textContent='Даты не изменились. Ничего не сохранено.';return;}
    exclusive.setUTCDate(exclusive.getUTCDate()+1);
    const mark=request={staging},live=()=>request===mark&&active()&&first.value===from&&last.value===to&&
     (!staging||clean()&&sameForm());
    const args=[key,id,start,end,zoneId,from,to,revision];
    const summary=`Ящик: ${owner} · Зона: ${zoneId} (${timeZone}). До: ${start} — ${originalLast} включительно. После: ${from} — ${to} включительно. Ничего не сохранено.`;
    function matches(r,extra){
     const keys=['owner','zoneId','before','after'];if(extra)keys.push(extra);
     return exactFields(r,keys)&&r.owner===owner&&r.zoneId===zoneId&&
      exactFields(r.before,['start','end'])&&r.before.start===start&&r.before.end===end&&
      exactFields(r.after,['start','end'])&&r.after.start===from&&r.after.end===exclusive.toISOString().slice(0,10);
    }
    if(stage)stage.disabled=true;
    if(staging)target.descriptionDraft?.syncInput();
    check.disabled=true;diff.textContent='';syncOptionResets();
    let token;
    try{
     const r=staging?await runStage(()=>daysEditor.stage(...args),live):await api.personalDaysCheck(...args);
     if(staging)token=stageToken(r);
     if(!live()||!matches(r,staging?'token':null))throw Error();
     diff.textContent=summary;
     if(!staging)return;
     const save=mark.save=placeButton('Сохранить даты',diff.id),back=mark.back=placeButton('Назад',diff.id);
     back.onclick=()=>{if(request===mark){invalidate();first.focus?.();}};
     save.onclick=async function confirm(){
      if(decidingNavigation()||request!==mark||!mark.token)return;
      if(!live()||!inGroup(save)||!inGroup(back)||save.disabled||save.onclick!==confirm||save.type!=='button'||
         save.textContent!=='Сохранить даты'||diff.textContent!==summary||diff.children.length||
         (save.getAttribute&&save.getAttribute('aria-describedby')!==diff.id))return invalidate();
      // После передачи токена подтверждению закрытие карточки не отзывает запись.
      mark.token=null;target.submitted=true;
      await confirmChange(()=>sameMailbox()&&$('personalForm')===form&&$('owner')===mailbox&&$('pCandidate')===select&&
       $('pBrowse')===panel&&$('pBrowseStatus')===status&&visible(form)&&visible(panel),
       'даты',()=>daysEditor.confirm(token),result=>matches(result,'verified'));
     };
     group.append(save,back);mark.token=token;
    }catch(error){
     release(token);
     if(live())diff.textContent=error===stageRefused?notSent:(staging?'Не удалось подготовить даты.':'Не удалось сверить даты.')+' Обновите список и откройте событие заново. Ничего не сохранено.';
    }finally{
     if(request===mark&&!mark.token){request=null;check.disabled=false;if(stage)stage.disabled=!clean();syncOptionResets();}
     if(staging)target.descriptionDraft?.syncInput();
    }
    if(request===mark&&mark.token)mark.back.focus?.();
   }
   check.onclick=compare;
   reset=invalidate;group.append(check,diff,notice,restore);panel.append(group);
   if(editable){
    stage=placeButton('Подготовить сохранение дат',diff.id);stage.onclick=prepare;group.append(stage);
    textChanged=()=>{
     if(request?.staging)invalidate();
     stage.disabled=!!request||!clean();
     updateNotice();
    };
    textChanged();
    legend.textContent=`Сравнение и сохранение дат события на весь день · ${zoneId} (${timeZone})`;
   }else updateNotice();
   if(typeof api.personalDaysReconcile==='function'){
    outcome=document.createElement('p');outcome.id='pDaysReconcileStatus';outcome.setAttribute('role','status');
    const read=placeButton('Проверить сохранение дат без повтора',outcome.id);
    read.id='pDaysReconcile';group.append(read,outcome);
    const ready=()=>!request&&!hasEdits()&&clean();
    syncRead=()=>{read.disabled=group.disabled||!ready();};
    const updateText=textChanged;
    textChanged=()=>{cancelRead();updateText?.();syncRead();};
    read.onclick=async function reconcile(){
     const live=()=>box===group&&active()&&ready()&&!checking&&!checkingPlace&&!checkingDelete&&!timeRequest&&
      sameForm()&&inGroup(read)&&inGroup(outcome)&&
      identified(read,'pDaysReconcile')&&identified(outcome,'pDaysReconcileStatus')&&read.onclick===reconcile&&
      typeof api.personalDaysReconcile==='function';
     if(read.disabled||!live())return;
     reading=reconciling=true;syncReconcile();outcome.textContent='';
     let text;
     try{
      const result=await api.personalDaysReconcile(key,id);
      if(exactFields(result,['owner','state','verified'])&&result.owner===owner&&result.verified===false)
       text=result.state==='target-present'?'Даты соответствуют запрошенному изменению':observations.get(result.state);
     }catch{}finally{
      reconciling=false;syncReconcile();
      if(reading&&live())outcome.textContent=(text||'Не удалось проверить результат сохранения')+'. Сохранение не подтверждено. Не повторяйте сохранение.';
      reading=false;
     }
    };
   }
  }
  return {sync,clear,get checking(){return !!request;},get reviewing(){return !!request?.staging;},dirty:()=>!!hasEdits?.(),textChanged:()=>textChanged?.()};
 }
 function validMinute(value){
  return typeof value==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)&&!!recDate(value.slice(0,10));
 }
 function utcPair(pair){
  const valid=s=>typeof s==='string'&&s.endsWith(':00.000Z')&&validMinute(s.slice(0,-8));
  return exactFields(pair,['start','end'])&&valid(pair.start)&&valid(pair.end)&&pair.start<pair.end;
 }
 function showTime({owner,revision,start,end,startZone,endZone,allDay},key,id,current){
  const {id:zoneId,timeZone}=startZone||{};
  if(!hasTime||typeof api.personalTimePreview!=='function'||allDay||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||
     typeof zoneId!=='string'||!zoneId.trim()||zoneId!==endZone?.id||typeof timeZone!=='string'||!timeZone||timeZone!==endZone.timeZone||
     ![start,end].every(s=>/:00(?:\.0+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)))return;
  function local(s){
   const p=exchangeParts(new Date(s),timeZone);
   const value=`${p.year.padStart(4,'0')}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
   if(p.second!=='00'||!validMinute(value))throw Error();
   return {value,label:value.replace('T',' ')+' '+p.offset};
  }
  let first,last;
  try{first=local(start);last=local(end);}catch{return;}
  const active=()=>current()&&checkTime.onclick===compare&&!timeBox.hidden&&!timeBox.disabled;
  function changed(){
   if(checkTime.onclick!==compare)return;
   cancelNavigation();
   schedule?.reset();
   if(timeReviewBusy()){refreshTime();return;}
   timeRequest=null;timeDiff.textContent='';syncReconcile();
  }
  function comparison(r,from,to,extra){
   const keys=['owner','zoneId','before','after'];if(extra)keys.push(extra);
   if(!exactFields(r,keys)||r.owner!==owner||r.zoneId!==zoneId||!utcPair(r.before)||!utcPair(r.after)||
      r.before.start!==new Date(start).toISOString()||r.before.end!==new Date(end).toISOString())throw Error();
   const a=local(r.after.start),b=local(r.after.end);
   if(a.value!==from||b.value!==to)throw Error();
   return `До: ${first.label} — ${last.label}. После: ${a.label} — ${b.label}.`;
  }
  function compare(){return requestTime(null);}
  async function requestTime(stage){
   if(decidingNavigation()||!active()||timeRequest||timeToken||schedule?.reviewing)return;
   if(stage&&(stage!==timeStage||meetingWritesBlocked()||reviewBusy()||confirming||reconciling||optionsDirty()))return;
   const from=fromTime.value,to=toTime.value;
   if(!validMinute(from)||!validMinute(to)||from>=to){
    timeDiff.textContent='Укажите время с точностью до минуты. Окончание должно быть позже начала. Ничего не сохранено.';return;
   }
   if(from===first.value&&to===last.value){timeDiff.textContent='Время не изменилось. Ничего не сохранено.';return;}
   const args=[key,id,start,end,zoneId,from,to,revision];
   const request=timeRequest={stage};
   const live=()=>active()&&fromTime.value===from&&toTime.value===to&&(!stage||stage===timeStage&&!meetingWritesBlocked());
   syncReconcile();timeDiff.textContent=stage?'Готовим обзор…':'';
   let token;
   try{
    const r=stage?await runStage(()=>api.personalTimeStage(...args),()=>timeRequest===request&&live()&&!descriptionDirty()):await api.personalTimePreview(...args);
    if(stage)token=stageToken(r);
    if(timeRequest!==request||!live()||stage&&descriptionDirty()){discardTime(token);return;}
    const summary=comparison(r,from,to,stage?'token':null);
    if(!stage){timeDiff.textContent=summary+' Сверено с Exchange. Ничего не сохранено.';return;}
    const {start:newStart,end:newEnd}=r.after;
    const save=placeButton('Сохранить время','pTimeDiff'),back=placeButton('Назад','pTimeDiff');
    timeDiff.textContent=`Ящик: ${owner} · Зона: ${zoneId} (${timeZone}). ${summary} Без приглашений и без изменения других полей. Изменения ещё не сохранены.`;
    back.onclick=()=>{if(live()&&timeToken===token){changed();fromTime.focus?.();}};
    bindPartial('время',timeActions,timeDiff,save,back,()=>live()&&timeToken===token,()=>{
     timeToken=null;
     return confirmChange(current,'время',()=>api.personalTimeConfirm(token),result=>{
      comparison(result,from,to,'verified');
      return result.after.start===newStart&&result.after.end===newEnd;
     });
    });
    timeActions.replaceChildren(save,back);timeToken=token;back.focus?.();
   }catch(error){
    discardTime(token);
    if(timeRequest===request&&live())timeDiff.textContent=error===stageRefused?notSent:errorCode(error)==='InvalidDraft'
     ?'Не удалось сверить время. Проверьте, не пропущен ли час и не повторяется ли он при переводе часов. Ничего не сохранено.'
     :'Не удалось сверить время. Обновите список и откройте событие заново. Ничего не сохранено.';
   }finally{
    if(timeRequest===request){timeRequest=null;syncReconcile();}
   }
  }
  timeHint.textContent=`Введите время в часовом поясе события: ${zoneId} (${timeZone}). Сверка не сохраняет изменения. Если перенос доступен, перед сохранением проверьте обе границы и смещения.`;
  fromTime.value=first.value;toTime.value=last.value;
  fromTime.oninput=fromTime.onchange=toTime.oninput=toTime.onchange=changed;
  checkTime.onclick=compare;timeBox.hidden=false;
  const bounds={first,last,zoneId,timeZone,comparison};
  if(!timeActions?.replaceChildren||typeof api.personalTimeStage!=='function'||
     typeof api.personalTimeConfirm!=='function'||typeof api.personalTimeDiscard!=='function')return bounds;
  refreshTime=()=>{
   resetTimeReview();
   if(!meetingWritesBlocked()){
    const stage=timeStage=placeButton('Подготовить перенос','pTimeHint');
    stage.onclick=()=>requestTime(stage);timeActions.replaceChildren(stage);
    status.textContent='Личное событие проверено по данным Exchange. Время можно сохранить отдельно после обзора.';
   }else status.textContent='Личное событие проверено по данным Exchange. Только просмотр.';
   syncReconcile();
  };
  refreshTime();
  return bounds;
 }
 function interval({allDay=false,start,end}){
  if(typeof allDay!=='boolean'||typeof start!=='string'||typeof end!=='string')throw Error();
  if(allDay)return {allDay,start,end,label:allDayLabel({start,end})};
  const first=timedBound(start),last=timedBound(end);
  if(!(first<last))throw Error();
  return {allDay,start:first.getTime(),end:last.getTime(),label:`${localInstant(first)} — ${localInstant(last)} (${zoneName()})`};
 }
 function sync(){
  panel.hidden=$('personalForm').hidden;
  const disabled=busy||!!(pendingSwitch&&!pendingSwitch.checkCard)||!!pending||panel.hidden||!ownerKey()||bound!==ownerKey()+'|personal';
  list.disabled=disabled||loading;
  pSearch.disabled=disabled||!source.size;
  select.disabled=disabled||!intervals.size;
  open.disabled=disabled||loading||!intervals.has(select.value);
  const editDisabled=disabled||loading||!!deleteReview||!!card?.submitted;
  if(card?.descriptionDraft)card.descriptionDraft.box.disabled=editDisabled;
  if(canCompare)draft.disabled=editDisabled;
  if(hasTime){timeBox.disabled=editDisabled;checkTime.disabled=!!timeRequest;}
  if(hasPlace){placeBox.disabled=editDisabled;checkPlace.disabled=checkingPlace;place.disabled=erase.checked;}
  if(checkButton)checkButton.disabled=checking;
  syncReconcile();
 }
 // Файлы и проверка формата доступны только через явно переданные адаптеры VM.
 function cardPanelLive(target,kind,root){
  // Поздний ответ старой панели не должен отзывать новую карточку.
  if(card!==target||target[kind]?.root!==root)return false;
  if(!target.submitted&&sameOptionView(target)&&!panel.hidden&&!detail.hidden&&Array.from(panel.children).includes(root))return true;
  // Ящик или строка могли измениться без change. Черновики не сбрасываем.
  detail.textContent='';detail.hidden=true;
  status.textContent='Выбор изменился. Проверьте запись заново.';
  clearCardPanels();
  return false;
 }
 function showDescriptionFormat(target){
  if(typeof descriptionAdapter?.create!=='function'||pageClosed)return;
  try{
   const owner=descriptionAdapter.create(target.key,target.id,target.owner);
   if(typeof owner?.inspect!=='function'||typeof owner.revoke!=='function')return;
   if(card!==target||!target.current()||pageClosed){owner.revoke();return;}
   const root=document.createElement('div'),result=document.createElement('pre');
   result.id='pDescriptionFormat';result.setAttribute?.('role','status');
   const button=placeButton('Проверить формат описания',result.id);
   const live=()=>cardPanelLive(target,'format',root);
   let reading=false;
   button.onclick=async()=>{
    if(!live()||reading)return;
    reading=button.disabled=true;
    result.textContent='Проверяем формат описания…';
    let text='Не удалось проверить формат описания.';
    try{
     const view=await owner.inspect(live);
     if(!live())return;
     const reasons=await view?.read();
     if(Array.isArray(reasons)&&reasons.every(reason=>typeof reason==='string'))
      text=reasons.length?reasons.join('\n'):'Ограничения формата не обнаружены.';
    }catch{ /* Не показываем содержимое ошибки хоста. */ }
    if(!live())return;
    result.textContent=text;
    reading=button.disabled=false;
   };
   target.format={root,result,owner};
   root.append(button,result);panel.append(root);
  }catch{ /* Проверка формата необязательна для черновика. */ }
 }
 // Локальное сравнение имён и размеров. У метаданных нет идентификаторов
 // вложений, поэтому этот просмотр принципиально не создаёт команд записи.
 function contentPanel(target,info,originalText){
  if(!('contentInspect' in api)||typeof api.contentInspect!=='function'||!target.revision||pageClosed||meetingWritesBlocked())return;
  const root=document.createElement('section'),message=document.createElement('p'),controls=document.createElement('div'),confirmation=document.createElement('div');
  root.className='item-actions';root.setAttribute('aria-label','Вложения и описание в Exchange');message.setAttribute('role','status');
  let tick=0,draftEpoch=0,review=null,url=null,link=null,working=false,dead=false,syncParts=null;
  const {key,id,revision}=target;
  const valid=()=>!dead&&!pageClosed&&!document.hidden&&cardPanelLive(target,'content',root)&&target.current()&&
    !meetingWritesBlocked()&&!busy&&!confirming&&!pending&&!otherReviewBusy()&&root.isConnected&&!root.hidden;
  const status=s=>{message.textContent=s;};
  function drop(){
   if(url){URL.revokeObjectURL(url);url=null;}link?.remove();link=null;
   if(review){const token=review.token;review=null;api.changeDiscard(token).catch(()=>{});}
   confirmation.replaceChildren();
  }
  function dispose(){dead=true;tick++;syncParts=null;drop();controls.replaceChildren();root.replaceChildren();root.remove?.();target.descriptionDraft?.sync();}
  function button(label,parent,run){
   const node=document.createElement('button');node.type='button';node.textContent=label;
   node.addEventListener('click',async()=>{
    if(working||node.disabled||!valid()||!root.contains(node)||node.hidden||node.closest('[hidden]'))return;
    const seq=++tick,live=()=>seq===tick&&valid();working=true;node.disabled=true;
    try{await run(live,node);}catch{if(live())status('Не удалось подтвердить результат. Проверьте запись чтением. Не повторяйте запрос.');}
    finally{working=false;if(!dead&&node.isConnected)node.disabled=false;}
   });parent.append(node);return node;
  }
  function reset(){tick++;syncParts=null;drop();controls.replaceChildren();if(target.content?.root===root){target.content.editable=target.content.formatted=false;target.descriptionDraft?.sync();}}
  function renderResult(state){
   if(state==='verified'||state==='matches'){
    reset();status(state==='matches'?'Изменения найдены чтением. Повтора не было. Обновите календарь.':'Изменения подтверждены чтением. Обновите календарь и откройте запись заново.');
   }else if(state==='uncertain')status('Ответ не подтверждён. Не повторяйте запрос. Используйте «Сверить файлы и текст».');
   else if(state==='none')status('Нет незавершённых операций с файлами или текстом.');
   else status('Изменение не разрешено либо запись изменилась. Проверьте права и обновите календарь.');
  }
  async function prepare(list,kind,value,live,checkValue=()=>true){
   const epoch=draftEpoch,sameInput=()=>epoch===draftEpoch&&checkValue();
   const description=kind==='body'||kind==='bodyParts';
   const isolated=()=>!target.submitted&&!loading&&!reconciling&&!reviewBusy()&&!otherOptionsDirty()&&fieldsAndDatesClean(target)&&(description||!descriptionDirty());
   drop();if(!live()||!sameInput())return;
   if(!isolated()){status('Сначала завершите остальные правки этой карточки. Черновик сохранён.');return;}
   status('Перечитываем запись и содержимое файлов…');
   const data=await api.contentStage(key,id,revision,list,kind,value);
   if(!live()||!sameInput()){
    if(data?.token)await api.changeDiscard(data.token);if(live())status('Данные изменились. Подготовьте новый обзор.');return;
   }
   if(data?.status!=='review')return renderResult(data?.status);
   review=data;status('Проверьте ящик и изменение. Отправки приглашений не будет.');
   const summary=document.createElement('pre');summary.textContent=data.summary;confirmation.append(summary);
   const back=button('Назад без изменения',confirmation,()=>{drop();status('Подготовка отменена. Данные не отправлялись.');});
   button('Подтвердить изменение',confirmation,async(current,node)=>{
    if(review!==data||!isolated()||!sameInput()||!confirmation.contains(summary)||summary.hidden||summary.textContent!==data.summary||
       summary.closest('[hidden]')||node.parentNode!==confirmation){drop();status('Обзор устарел.');return;}
    const acceptedText=target.descriptionDraft?.edit?.value;
    review=null;syncParts=null;confirmation.replaceChildren();controls.replaceChildren();status('Сохраняем и сверяем…');
    const answer=await api.changeCommit(data.token);if(!current())return;
    if(answer?.status==='verified'&&description&&draftEpoch===epoch&&target.descriptionDraft?.edit?.value===acceptedText)target.descriptionDraft?.clear();
    renderResult(answer?.status);
   });back.focus();
  }
  button('Проверить файлы и описание',root,async live=>{
   drop();syncParts=null;controls.replaceChildren();target.content.editable=target.content.formatted=false;target.descriptionDraft?.sync();status('Проверяем права, формат и состав файлов…');
   const view=await api.contentInspect(key,id,revision);if(!live())return;
   if(view?.status!=='ok'){status('Работа с содержимым недоступна: нет подтверждённого доступа, версии или исходного формата.');return;}
   if(info?.partial!==false||!Array.isArray(info.files)||!Array.isArray(view.files)||view.files.length!==info.files.length||
      view.files.some((f,i)=>f.name!==info.files[i].name||f.size!==info.files[i].size)||view.description!==originalText){
    status('Содержимое изменилось. Обновите календарь и откройте запись заново.');return;
   }
   target.content.format=view.format;target.content.editable=view.editable===true;target.content.formatted=view.formatted===true;target.descriptionDraft?.sync();
   status(view.editable?'Проверено. Выберите одно изменение.':view.filesEditable?
    `Описание: ${view.format}. ${view.formatted?'Можно изменить текст с сохранением разметки.':'Описание только для чтения.'} Разрешены операции с обычными файлами. Встроенные части защищены.`:
    'Доступно только чтение. Нельзя подтвердить сохранность формата и вложений.');
   view.files.forEach((f,i)=>{
    const row=document.createElement('div');row.className='row';controls.append(row);
    if(f.readable)button(`Скачать №${i+1}: ${f.name}`,row,async current=>{
     drop();const data=await api.contentRead(key,id,revision,view.list,i);if(!current())return;
     if(data?.status!=='file'||data.data.name!==f.name||data.data.size!==f.size){reset();status('Список изменился или чтение запрещено.');return;}
     const blob=attachmentBlob(data.data,{name:f.name,size:f.size});const href=URL.createObjectURL(blob);
     if(!current()){URL.revokeObjectURL(href);return;}
     url=href;const a=link=document.createElement('a');a.download=safeAttachmentName(f.name);a.href=href;a.textContent='Сохранить: '+a.download;
     a.addEventListener('click',event=>{if(link!==a||a.href!==href||!valid()||!root.contains(a))event.preventDefault();});
     row.append(a);a.focus();status('Файл проверен. Сохраните его по ссылке.');
    });
    if(f.inline)row.textContent=`№${i+1}: ${f.name} — встроенная часть, защищена`;
    if(view.filesEditable&&f.readable&&!f.inline)button('Удалить №'+(i+1),row,current=>prepare(view.list,'remove',String(i),current));
   });
   if(!view.filesEditable)return;
   const picker=document.createElement('input');picker.type='file';picker.setAttribute('aria-label','Файл для добавления в Exchange');controls.append(picker);
   picker.addEventListener('change',()=>{drop();status('Файл выбран. Для отправки нужен обзор и подтверждение.');});
   button('Добавить выбранный файл',controls,async current=>{
    const f=picker.files?.[0];if(!f||!f.size||f.size>10485760){status('Выберите непустой файл до 10 МиБ.');return;}
    const bytes=new Uint8Array(await f.arrayBuffer());if(!current()||f!==picker.files?.[0]||bytes.byteLength!==f.size)return;
    let raw='';for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
    await prepare(view.list,'add',JSON.stringify({name:f.name,type:f.type||'application/octet-stream',base64:btoa(raw)}),current,()=>picker.files?.[0]===f);
   });
   const edit=target.descriptionDraft?.edit;
   const gaps=view.gaps,join=parts=>parts.map((s,i)=>gaps[i]+s).join('')+gaps.at(-1);
   if(edit&&view.formatted&&Array.isArray(view.parts)&&view.parts.length>1&&Array.isArray(gaps)&&gaps.length===view.parts.length+1&&
      gaps.every(s=>typeof s==='string'&&/^[\n\t]*$/.test(s))&&join(view.parts)===originalText){
    const group=document.createElement('fieldset'),caption=document.createElement('legend');
    caption.textContent=`Фрагменты ${view.format} — редактируйте текст по частям. Оформление и разрывы строк сохраняются.`;
    group.className='description-parts';group.append(caption);
    const fields=view.parts.map((value,i)=>{
     const input=document.createElement('input'),label=document.createElement('label');
     input.type='text';input.id='pBodyPart'+(i+1);input.maxLength=16000;input.value=value;
     const line=gaps.slice(0,i+1).join('').split('\n').length;
     label.textContent=`Фрагмент ${i+1} · строка ${line}${gaps[i].endsWith('\t')?' · после табуляции':''}`;
     label.append(input);group.append(label);
     input.addEventListener('input',()=>{
      if(!root.contains(group)||edit.disabled||!valid()||group.disabled)return;
      const joined=join(values());
      if(joined.length>16000){input.value=last[i];drop();status('Описание не может быть длиннее 16 000 символов.');return;}
      last=values();edit.value=joined;edit.dispatchEvent(new Event('input',{bubbles:true}));
     });
     return input;
    });
    const values=()=>fields.map(input=>input.value);let last=values();
    const sync=()=>{
     if(edit.value===originalText){fields.forEach((f,i)=>{f.value=view.parts[i];});last=values();}
     group.disabled=edit.value!==join(values());
    };
    syncParts=sync;sync();controls.append(group);
    button(`Сохранить фрагменты ${view.format}`,group,current=>{
     const parts=values(),value=join(parts);
     if(group.disabled||!value||parts.some(s=>!s)||edit.value!==value){status('Каждый фрагмент должен содержать текст.');return;}
     return prepare(view.list,'bodyParts',JSON.stringify(parts),current,()=>
      group.isConnected&&root.contains(group)&&!group.closest('[hidden]')&&!group.disabled&&edit.isConnected&&!edit.disabled&&edit.value===value&&fields.every((f,i)=>f.value===parts[i]&&group.contains(f)));
    });
   }
   if(edit&&(view.editable||view.formatted))button(view.formatted?`Сохранить текст с оформлением ${view.format}`:'Сохранить текст описания',controls,current=>{
    const proposed=edit.value;return prepare(view.list,'body',proposed,current,()=>edit.isConnected&&!edit.disabled&&edit.value===proposed);
   });
  });
  button('Сверить файлы и текст',root,async live=>{
   drop();controls.replaceChildren();const r=await api.contentReconcile(key,id);if(!live())return;
   renderResult(r?.state==='target-present'?'matches':r?.state?'uncertain':r?.status);
  });
  function onDraftInput(){
   if(dead)return;
   draftEpoch++;syncParts?.();
   if(review){drop();status('Текст изменился. Подготовьте новый обзор.');}
  }
  target.content={root,dispose,onDraftInput};root.append(message,controls,confirmation);panel.append(root);
 }
 function showListPlan(target,info){
  if(fileAdapter||previewAdapter||pageClosed||!info||info.partial!==false||
     !Array.isArray(info.files)||info.files.length>20||typeof target.revision!=='string'||
     !/^[0-9a-f]{64}$/.test(target.revision))return;
  const valid=file=>typeof file?.name==='string'&&file.name.length<=255&&file.name.trim()!==''&&
   !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(file.name)&&Number.isSafeInteger(file.size)&&file.size>=0&&file.size<=52428800;
  const before=[];
  for(const file of info.files){
   if(!valid(file))return;
   before.push({name:safeAttachmentName(file.name),size:file.size});
  }
  const total=rows=>rows.reduce((s,f)=>s+f.size,0);
  const key=name=>safeAttachmentName(name).normalize('NFKC').toLowerCase();
  const root=document.createElement('div'),opener=placeButton('Сравнить список файлов локально','pDetail');
  root.className='local-list-plan';
  const live=()=>cardPanelLive(target,'listPlan',root);
  let token=null;
  function dispose(){
   const old=token;token=null;
   if(old){old.picker.value='';old.preview.textContent='';old.inside.replaceChildren();}
   root.replaceChildren();
  }
  const line=(f,i)=>`${i+1}. ${f.name} (${f.size} Б)`;
  const list=rows=>`${rows.length} шт., ${total(rows)} Б`+(rows.length?'\n'+rows.map(line).join('\n'):'');
  opener.onclick=()=>{
   if(token||!live())return;
   const inside=document.createElement('section'),preview=document.createElement('pre');
   const picker=document.createElement('input'),label=document.createElement('label'),hint=document.createElement('p');
   const close=placeButton('Закрыть сравнение','pDetail');
   const here=token={inside,preview,picker};
   const active=()=>token===here&&live()&&token===here;
   hint.textContent='Только сравнение имён и размеров. Содержимое не читается. Изменить вложения в Exchange здесь нельзя.';
   preview.setAttribute('role','status');preview.setAttribute('aria-label','Локальный результат');
   picker.type='file';picker.multiple=false;picker.disabled=before.length>=20;
   label.textContent=picker.disabled?'Достигнут предел: 20 файлов.':'Выберите файл для сравнения';
   label.append(picker);
   function render(rows){if(active())preview.textContent=`До: ${list(before)}\nПосле: ${list(rows)}`;}
   picker.onchange=()=>{
    if(!active())return;
    const files=picker.files,f=files?.length===1?files[0]:null;
    picker.value='';
    if(!f||!valid(f)||before.length>=20||total(before)+f.size>104857600){
     preview.textContent='Выберите один файл до 50 МиБ. Общий предел — 20 файлов и 100 МиБ.';return;
    }
    if(before.some(row=>key(row.name)===key(f.name))){preview.textContent='Такое имя уже есть в списке.';return;}
    render([...before,{name:safeAttachmentName(f.name),size:f.size}]);
   };
   inside.append(hint,label);
   before.forEach((file,i)=>{
    const omit=placeButton(`Исключить из примера №${i+1}`,'pDetail');
    omit.setAttribute('aria-label',`${omit.textContent}: ${file.name} (${file.size} Б)`);
    omit.onclick=()=>render(before.filter((_,index)=>index!==i));
    inside.append(omit);
   });
   close.onclick=()=>{
    if(!active())return;
    dispose();if(!live())return;
    root.append(opener);opener.focus?.();
   };
   inside.onkeydown=e=>{if(e.key==='Escape'&&active()){e.preventDefault();e.stopPropagation();close.click();}};
   inside.append(preview,close);root.replaceChildren(inside);
   if(active())(picker.disabled?close:picker).focus?.();
  };
  target.listPlan={root,dispose};root.append(opener);panel.append(root);
 }
 function showFiles(target){
  if(typeof fileAdapter?.create!=='function'||typeof fileAdapter.mount!=='function'||pageClosed)return;
  try{
   const root=document.createElement('div');
   const live=()=>cardPanelLive(target,'files',root);
   // Только хост с проверкой полного снимка может связать получателя.
   // Обычная карточка не превращает индекс в AttachmentId и не читает сеть.
   const canSave=typeof fileAdapter.createForSave==='function'&&typeof Blob==='function'&&
    typeof URL!=='undefined'&&typeof URL.createObjectURL==='function'&&typeof URL.revokeObjectURL==='function';
   let activeRead=null,download=null;
   function releaseDownload(){
    activeRead=null;
    if(!download)return;
    const prior=download;download=null;
    URL.revokeObjectURL(prior.url);prior.link.removeAttribute?.('href');prior.link.remove?.();
   }
   function receive(result){
    const request=activeRead;
    if(!request||request.blob||!live()||typeof result?.name!=='string'||
       !Number.isSafeInteger(result.size)||result.size<0||result.size>attachmentLimit||
       safeAttachmentName(result.name)!==safeAttachmentName(request.file.name))throw Error('Stale');
    const blob=attachmentBlob(result,{name:result.name,size:request.file.size});
    if(!live()||request!==activeRead)throw Error('Stale');
    request.blob=blob;
   }
   const owner=canSave?fileAdapter.createForSave(target.key,target.id,target.owner,receive):
    fileAdapter.create(target.key,target.id,target.owner);
   if(typeof owner?.inspect!=='function'||typeof owner.revoke!=='function'||card!==target||!target.current()||pageClosed)return;
   async function prepareSave(port,opening,index,opened){
    if(!live()||!opened||opened.opening!==opening||!Number.isSafeInteger(index)||!opened.files[index]||activeRead)return false;
    releaseDownload();
    const request=activeRead={file:opened.files[index]};
    const current=()=>activeRead===request&&live()&&activeRead===request;
    try{
     if(await port.read(opening,index)!==true||!request.blob||!current())return false;
     const link=document.createElement('a');
     link.download=safeAttachmentName(request.file.name);link.textContent=`Сохранить №${index+1}: ${link.download}`;
     const url=URL.createObjectURL(request.blob);
     if(!current()){URL.revokeObjectURL(url);return false;}
     download={url,link};link.href=url;
     link.onclick=e=>{
      try{owner.recheck?.();}catch{releaseDownload();}
      if(!live()||link!==download?.link||link.href!==url)e.preventDefault();
     };
     root.append(link);return true;
    }catch{return false;}
    finally{if(activeRead===request)activeRead=null;request.blob=null;}
   }
   function revoke(source){
    // Хост может сменить или вернуть выбор. Старый порт закрываем в любом случае.
    releaseDownload();live();
    try{source.revoke();}finally{live();}
   }
   const guarded={
    revoke:()=>revoke(owner),
    async inspect(){
     if(!live())return null;
     const port=await owner.inspect(live);
     if(!live()||!port)return null;
     let opened=null;
     const view={
      revoke:()=>revoke(port),
      open:async()=>{
        if(!live())return null;
        const data=await port.open();
        if(!live()||!data)return null;
        if(canSave)opened=structuredClone(data);
        return data;
       },
      watch:(opening,notify)=>live()&&port.watch(opening,()=>{releaseDownload();opened=null;notify();}),
      compare:(opening,index)=>{releaseDownload();return live()&&port.compare(opening,index);}
     };
     if(typeof port.read==='function')view.read=(opening,index)=>canSave?prepareSave(port,opening,index,opened):live()&&port.read(opening,index);
     return Object.freeze(view);
    }
   };
   if(typeof owner.recheck==='function')guarded.recheck=()=>live()&&owner.recheck();
   const files=fileAdapter.mount(root,Object.freeze(guarded),owner.readConfirmed===true);
   if(card!==target||!target.current()||pageClosed){files.revoke();return;}
   target.files={root,files,releaseDownload};
   panel.append(root);
  }catch{if(card===target)clearFiles();}
 }
 function showFilePreview(target){
  if(typeof previewAdapter?.mount!=='function'||typeof previewAdapter.open!=='function'||pageClosed)return;
  try{
   const root=document.createElement('div');
   const live=()=>cardPanelLive(target,'preview',root);
   const preview=previewAdapter.mount(root,()=>{
    if(!live())return null;
    const session=previewAdapter.open(target.key,target.id,target.owner);
    if(!session)return null;
    if(!live()){session.cancel();return null;}
    const guarded={files:session.files,remove:index=>live()&&session.remove(index),
     view:()=>live()&&session.view(),
     cancel(){
      // Хост может сменить или вернуть выбор. Даже отозванный сеанс нужно закрыть.
      live();
      try{session.cancel();}finally{live();}
     }};
    if(typeof session.addLocal==='function')guarded.addLocal=()=>live()&&session.addLocal();
    return guarded;
   });
   if(typeof preview?.revoke!=='function')return;
   if(card!==target||target.submitted||!sameOptionView(target)||panel.hidden||detail.hidden){preview.revoke();return;}
   panel.append(root);target.preview={root,preview};
  }catch{ /* Предпросмотр необязателен для карточки. */ }
 }
 // Сигнал не содержит новой привязки и не разрешает перечитать данные.
 // Убираем временные результаты, но не удаляем введённый пользователем текст.
 function bindingRevoked(){
  if(pageClosed||!card)return;
  card.revokeExport?.();
  clearCardPanels();
 }
 function clearCardPanels(){
  if(card?.content){const item=card.content;card.content=null;item.dispose();}
  if(card?.listPlan){
   const {root,dispose}=card.listPlan;
   card.listPlan=null;dispose();root.remove?.();
  }
  if(card?.preview){
   const {root,preview}=card.preview;
   card.preview=null;
   root.remove();
   try{preview.revoke();}catch{ /* Сброс карточки продолжается. */ }
  }
  if(card?.format){
   const {root,result,owner}=card.format;
   card.format=null;
   result.textContent='';root.replaceChildren();root.remove();
   try{owner.revoke();}catch{ /* Сброс карточки продолжается. */ }
  }
  clearFiles();
 }
 function clearFiles(){
  if(!card?.files)return;
  const {root,files,releaseDownload}=card.files;
  card.files=null;releaseDownload?.();
  root.remove();
  try{files.revoke();}catch{ /* Отказ адаптера не блокирует сброс карточки. */ }
 }
 function clear(all=true){
  clearCardPanels();
  clearEditLookup();
  clearMoveLookup();
  dismiss();
  card?.descriptionDraft?.clear();
  card?.days?.clear();
  // Сброс обзора дат может повторно синхронизировать действия старой карточки.
  clearPrevious();
  generation++;loading=false;card=null;
  resetDeleteReview();
  clearTime();
  clearLocation();
  clearSubject();
  if(all){source.clear();pSearch.value=count.textContent=coverage.textContent='';intervals.clear();select.replaceChildren?.();select.value='';}
  status.textContent=detail.textContent='';detail.hidden=true;sync();
 }
 function render(){
  const query=pSearch.value.trim().toLowerCase();
  intervals.clear();select.replaceChildren();
  for(const [id,row] of source){
   if(!row.title.toLowerCase().includes(query))continue;
   if(!intervals.size){
    const prompt=document.createElement('option');prompt.value='';prompt.textContent='Выберите запись';select.append(prompt);
   }
   const option=document.createElement('option');option.value=id;
   option.textContent=`${row.label} — ${row.title}`;
   intervals.set(id,row);select.append(option);
  }
  select.value='';count.textContent=`Найдено: ${intervals.size} из ${source.size}`;
  if(source.size&&!intervals.size)status.textContent='Нет совпадений по теме.';
  sync();
 }
 function bindPartial(field,box,summary,save,back,live,proceed){
  const target=card,content=detail.textContent,text=summary.textContent,label=save.textContent,goBack=back.onclick;
  const boxId=box.id,summaryId=summary.id;
  const allowed=()=>card===target&&!confirming&&!reconciling&&live(confirm)&&!optionsDirty()&&!target.days?.dirty();
  // Скрытый или отсоединённый редактор не должен превращать частичную запись в обычную.
  const attached=()=>$('pBrowse')===panel&&$('pDetail')===detail&&
   subjectBound(target)&&
   (!place?.oninput||$('pNewLocation')===place&&$('pClearLocation')===erase&&[placeBox,place,erase].every(visible))&&
   (!target.range||target.expected.allDay||target.range.attached()&&[timeBox,fromTime,toTime].every(visible));
  const active=()=>attached()&&!target.submitted&&target.current()&&!pageClosed&&!document.hidden&&!busy&&!loading&&!pending&&
   !pendingSwitch&&!checkingCardSwitch&&!meetingWritesBlocked()&&!deleteReview&&!schedule?.reviewing&&
   [panel,detail,$('personalForm'),box,summary,save,back].every(visible)&&detail.textContent===content&&!detail.children.length&&
   box.id===boxId&&(!boxId||$(boxId)===box)&&summary.id===summaryId&&(!summaryId||$(summaryId)===summary)&&
   summary.textContent===text&&!summary.children.length&&(!panel.contains||[detail,box,summary].every(node=>panel.contains(node)))&&
   [save,back].every(node=>Array.from(box.children).includes(node)&&node.type==='button'&&!node.disabled&&!node.children.length)&&
   save.onclick===confirm&&save.textContent===label&&back.onclick===goBack&&back.textContent==='Назад';
  function confirm(){
   if(decidingNavigation()||!allowed()||!active())return;
   const saved={'тему':['темы'],'место':['места'],'время':[],'тему и место':['темы','места']}[field];
   const lost=textChanges().filter(name=>!saved.includes(name));
   if(field!=='время'&&!target.expected.allDay&&rangeDirty())lost.push('времени');
   if(!lost.length)return proceed();
   const unchanged=switchSnapshot(),action=`Сохранить только ${field}`;
   const inputs=[subject,place,erase,fromTime,toTime].filter(Boolean).map(node=>{
    const {oninput,onchange,disabled}=node,shown=visible(node);
    return ()=>node.oninput===oninput&&node.onchange===onchange&&node.disabled===disabled&&visible(node)===shown;
   });
   ask('pPartial',`Несохранённые изменения ${joinChanges(lost)} будут потеряны. ${action}?`,action,
    ()=>active()&&unchanged()&&inputs.every(check=>check())&&allowed(),proceed,()=>save.focus?.());
  }
  save.onclick=confirm;
 }
 function navigate(action,proceed){
  if(!cardDirty())return proceed();
  // change и input приходят уже с новым значением. Вернём выбор до проверки обзора.
  const target=card,description=target.descriptionDraft,joint=scheduleDirty(),hasDescription=descriptionDirty();
  const changes=fieldChanges()||(joint?'темы, места и времени':'');
  select.value=target.id;pSearch.value=target.filter;
  cancelCardSwitch();dismiss();
  cancelMoveForNavigation();
  const form=$('personalForm'),mailbox=$('owner'),content=detail.textContent;
  const fields={pNewSubject:subject,pNewLocation:place,pClearLocation:erase,pNewStart:fromTime,pNewEnd:toTime};
  const active=()=>card===target&&target.current()&&!target.submitted&&!pageClosed&&!confirming&&!busy&&!pending&&
   !pendingSwitch&&!checkingCardSwitch&&!loading&&!deleteReview&&!document.hidden&&
   $('personalForm')===form&&$('owner')===mailbox&&$('pBrowse')===panel&&$('pDetail')===detail&&
   $('pCandidate')===select&&$('pSearch')===pSearch&&$('pList')===list&&$('pOpen')===open&&
   [form,panel,detail].every(visible)&&detail.textContent===content&&pSearch.value===target.filter&&
   (!hasDescription||description.active())&&(!joint||!draft.hidden&&!placeBox.hidden&&!timeBox.hidden&&
    Object.entries(fields).every(([id,node])=>$(id)===node));
  if(!active())return;
  const unchanged=switchSnapshot();
  const loss=changes?`Несохранённые изменения ${changes}${hasDescription?', а также описания':''} будут потеряны.`:
   'Несохранённое описание будет потеряно.';
  const question=`${loss} ${action}?`,label=changes?'Отбросить изменения и продолжить':'Отбросить описание и продолжить';
  ask('pDescription',question,label,()=>active()&&unchanged(),proceed,()=>{
   (hasDescription?description.edit:rangeDirty()?target.range.first:changedOptions()[0]?.inputs[0]??
    (changes==='места'?erase.checked?erase:place:subject))?.focus?.();
  });
 }
 function ask(prefix,question,label,validAction,proceed,restoreFocus){
  const notice=warning=document.createElement('div'),message=document.createElement('p');
  if(prefix==='pMove')deleteReview.notice=notice;
  const actionId=prefix+(prefix==='pPartial'?'Save':'Drop');
  message.id=prefix+'Warning';message.setAttribute?.('role','alert');message.textContent=question;
  const stay=placeButton('Остаться',message.id),drop=placeButton(label,message.id);
  stay.id=prefix+'Stay';drop.id=actionId;
  function keep(){
   if(warning!==notice)return;
   dismiss();syncReconcile();restoreFocus();
  }
  stay.onclick=keep;
  drop.onclick=function accept(){
   if(warning!==notice)return;
   const valid=validAction()&&[notice,message,stay,drop].every(visible)&&
    Array.from(panel.children).includes(notice)&&notice.children.length===3&&
    [message,stay,drop].every((node,i)=>notice.children[i]===node&&!node.children.length&&($(node.id)??node)===node)&&
    attribute(message,'role','alert')&&
    [stay,drop].every(node=>node.type==='button'&&!node.disabled&&attribute(node,'aria-describedby',message.id))&&
    message.id===prefix+'Warning'&&message.textContent===question&&stay.id===prefix+'Stay'&&
    stay.textContent==='Остаться'&&stay.onclick===keep&&drop.id===actionId&&drop.textContent===label&&drop.onclick===accept;
   dismiss();
   if(valid)return proceed();
   syncReconcile();
  };
  notice.append(message,stay,drop);panel.append(notice);schedule?.pauseSave(true);syncReconcile();stay.focus?.();
 }
 function applyFilter(event){
  if(pSearch.disabled||event?.isComposing)return;
  const query=pSearch.value;
  return navigate(query?'Применить поиск':'Очистить поиск',()=>{clear(false);pSearch.value=query;render();});
 }
 pSearch.oninput=applyFilter;
 pSearch.addEventListener?.('compositionend',()=>applyFilter());
 pSearch.onkeydown=event=>{
  if(event.key!=='Escape'||event.isComposing||pSearch.disabled)return;
  event.preventDefault();pSearch.value='';applyFilter();
 };
 async function read(listing,id){
  sync();if((listing?list:open).disabled||!listing&&!intervals.has(id))return;
  const key=ownerKey();
  if(!listing)select.value=id;
  clear(listing);loading=true;sync();
  const mark=generation,current=()=>mark===generation&&key===ownerKey()&&bound===key+'|personal'&&(!pendingSwitch||!!pendingSwitch.checkCard)&&tab()==='personal'&&(listing||select.value===id);
  status.textContent=listing?'Читаем кэш…':'Проверяем событие в Exchange…';
  try{
   if(listing){
    const result=await api.personalList(key,true);
    if(!current())return;
    if(!result||typeof result!=='object'||Array.isArray(result)||result.key!==key||!Array.isArray(result.rows))throw Error();
    const {rows,copy}=result;
    for(const row of rows){
     if(!row||typeof row!=='object'||Array.isArray(row))throw Error();
     const {id,title}=row;
     if(typeof id!=='string'||!id.trim()||source.has(id)||title!=null&&typeof title!=='string')throw Error();
     source.set(id,Object.freeze({title:title||'Без темы',...interval(row)}));
    }
    render();
    coverage.textContent=coverageText(copy);
    status.textContent=rows.length?'Выберите запись для проверки.':'В кэше нет подходящих записей.';
   }else{
    const v=await api.personalInspect(key,id);
    if(!current())return;
    const mail=personalMail.get(key);
    if(!mail||typeof v?.owner!=='string'||mail.toLowerCase()!==v.owner.toLowerCase())throw Error();
    const listed=intervals.get(id),checked=interval(v);
    if(listed.allDay!==checked.allDay||listed.start!==checked.start||listed.end!==checked.end){
     clear();status.textContent='Время события изменилось. Обновите список и выберите запись заново.';
     return;
    }
    const labelOf=(labels,value)=>typeof value==='string'&&Object.hasOwn(labels,value)?labels[value]:'нет данных';
    const when=checked.allDay?checked.label:`Время: ${checked.label}`+
     ` · Начало в Exchange: ${exchangeInstant(checked.start,v.startZone)}`+
     ` · Конец в Exchange: ${exchangeInstant(checked.end,v.endZone)}`;
    const beforeCategories=Object.hasOwn(v,'categories')?categoryList(v.categories):null;
    const categories=beforeCategories?beforeCategories.join(', ')||'нет':'нет данных';
    const n=v.reminderMinutes,beforeReminder=v.reminderSet===false?'off':
     v.reminderSet===true&&Number.isInteger(n)&&n>=0&&n<=20100?String(n):null;
    const reminder=beforeReminder!==null?reminderLabel(beforeReminder):v.reminderSet===true?'включено (интервал неизвестен)':'нет данных';
    detail.textContent=`Ящик: ${v.owner} · Тема: ${v.subject||'Без темы'} · ${when} · Место: ${v.location||'—'} · Занятость: ${labelOf(busyLabel,v.busy)} · Конфиденциальность: ${labelOf(sensLabel,v.sensitivity)} · Категории: ${categories}`;
    const knownFiles=v.attachmentInfo?.files;
    if(knownFiles?.length){
     const total=knownFiles.reduce((sum,file)=>sum+file.size,0);
     const label=v.attachmentInfo.partial?'Только известные файлы':'Файлов';
     detail.textContent+=` · ${label}: ${knownFiles.length}, общий размер: ${total} байт`;
    }
    detail.textContent+=` · Напоминание: ${reminder}`;
    if(knownFiles?.length){
     function fileLabel(name){
      const normalized=name.normalize('NFKC');
      const clean=normalized.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'');
      // Косая черта в буквальном закрывающем теге не обозначает путь.
      if(clean===normalized&&!/[\\/]/.test(clean.replace(/<\/[\w-]+>/g,'')))return name;
      const leaf=clean.split(/[\\/]/).pop();
      return leaf.replace(/[<>:"|?*]/g,'_').trim().replace(/^[. ]+|[. ]+$/g,'')||'вложение';
     }
     const lines=knownFiles.map(({name,size},i)=>`${i+1}. ${fileLabel(name)} (${size} байт)`);
     if(v.attachmentInfo.partial)lines.push('список неполный');
     detail.textContent+=' · Вложения:\n'+lines.join('\n');
    }else{
     detail.textContent+=' · Вложения: '+(v.attachmentInfo?.partial?'список неполный':knownFiles?'нет':'нет данных');
    }
    if(typeof v.description==='string')detail.textContent+=`\nОписание: ${v.description||'нет'}`;
    detail.hidden=false;status.textContent='Личное событие проверено по данным Exchange. Только просмотр.';
    showSubject(v,key,id,current);
    showLocation(v,key,id,current);
    const bounds=showTime(v,key,id,current);
    card={key,id,filter:pSearch.value,owner:v.owner,current,revision:v.revision,beforeLocation:v.location,beforeBusy:v.busy,beforeReminder,beforeSensitivity:v.sensitivity,beforeCategories,
     initialSubject:subject?.value,initialPlace:place?.value,subjectInput:subject?.oninput,
     expected:{owner:v.owner,subject:v.subject,start:v.start,end:v.end,allDay:checked.allDay}};
    card.optionView={form:$('personalForm'),mailbox:$('owner'),description:detail.textContent};
    card.localResets=[];
    if(refreshPlace)bindLocalReset(card,'Вернуть исходное место','pLocationHint',{
     pLocationDraft:placeBox,pNewLocation:place,pClearLocation:erase,pCheckLocation:checkPlace,pLocationDiff:placeDiff
    },card.initialPlace,false);
    if(refreshTime&&bounds)bindLocalReset(card,'Вернуть исходное время','pTimeHint',{
     pTimeDraft:timeBox,pNewStart:fromTime,pNewEnd:toTime,pCheckTime:checkTime,pTimeDiff:timeDiff
    },bounds.first.value,bounds.last.value);
    if(editableBusy||editableReminder||editableSensitivity||editableCategories||editableDetails||editableDescription)card.neighbours=['pNewSubject','pNewLocation','pNewStart','pNewEnd'].map(name=>[name,$(name),$(name)?.value]);
    if(bounds){
     card.range={box:timeBox,first:fromTime,last:toTime,diff:timeDiff,input:fromTime.oninput,token:()=>timeToken,
      changed:()=>fromTime.value!==bounds.first.value||toTime.value!==bounds.last.value,
      attached:()=>$('pTimeDraft')===timeBox&&$('pNewStart')===fromTime&&$('pNewEnd')===toTime&&$('pTimeDiff')===timeDiff,
      cancelPending(){if(timeRequest){timeRequest=null;timeDiff.textContent='';syncReconcile();}}};
     showSchedule(card,bounds);
    }
    card.days=showDays(v,card);
    card.descriptionDraft=showDescription(v.description,card);
    card.moveBound=moveCardBinding(card);
    showFiles(card);
    showDescriptionFormat(card);
    showFilePreview(card);
    showListPlan(card,v.attachmentInfo);
    contentPanel(card,v.attachmentInfo,v.description);
   }
  }catch{
   if(!current())return;
   clear(listing);
   status.textContent=listing?'Не удалось прочитать список из кэша.':'Не удалось подтвердить личное событие в Exchange.';
  }finally{if(mark===generation){loading=false;sync();}}
 }
 list.onclick=()=>navigate('Обновить список',()=>read(true));
 open.onclick=()=>{
  const id=select.value;
  return navigate('Проверить и открыть запись',()=>read(false,id));
 };
 select.onchange=()=>{
  const id=select.value;
  return navigate('Изменить выбор записи',()=>{select.value=id;clear(false);});
 };
 function checkDescriptionOwner(){
  if(card&&personalMail.get(card.key)?.toLowerCase()!==card.owner.toLowerCase()){clearCardPanels();clearPrevious();}
  if(editLookup&&personalMail.get(card.key)?.toLowerCase()!==card.owner.toLowerCase())clearEditLookup(editUnavailable);
  if(moveLookup&&personalMail.get(card.key)?.toLowerCase()!==card.owner.toLowerCase())clearMoveLookup(moveUnavailable);
  if(card?.descriptionDraft&&personalMail.get(card.key)?.toLowerCase()!==card.owner.toLowerCase())card.descriptionDraft.clear();
 }
 function textChanges(){
  if(!card||card.submitted||confirming||!visible(panel)||!visible(detail))return [];
  const title=canCompare&&subject.oninput&&visible(draft)&&visible(subject)&&
   (subject.value!==card.initialSubject||reviewToken||detailsReview);
  const location=hasPlace&&place.oninput&&visible(placeBox)&&
   (visible(place)&&(place.value!==card.initialPlace||placeToken||detailsReview)||visible(erase)&&erase.checked);
  return [title&&'темы',location&&'места'].filter(Boolean);
 }
 function rangeDirty(){
  const range=card?.range;
  return !!range&&!card.submitted&&!confirming&&[panel,detail,range.box,range.first,range.last].every(visible)&&
   !!(range.changed()||range.token());
 }
 function optionFields(){
  return [
   {name:'занятости',box:busyBox,inputs:[newBusy],dirty:busyDirty,review:busyReview,summary:busyDiff,reset:resetBusyReview,
    editable:editableBusy,label:'Вернуть исходную занятость',hint:'pBusyHint',original:t=>[t.beforeBusy]},
   {name:'напоминания',box:reminderBox,inputs:[mode,minutes],dirty:reminderDirty,review:reminderReview,summary:reminderDiff,reset:resetReminderReview,
    editable:editableReminder,label:'Вернуть исходное напоминание',hint:'pEditReminderHint',original:t=>t.beforeReminder==='off'?['off','']:['on',t.beforeReminder]},
   {name:'конфиденциальности',box:sensitivityBox,inputs:[editSensitivity],dirty:sensitivityDirty,review:sensitivityReview,summary:sensitivityDiff,reset:resetSensitivityReview,
    editable:editableSensitivity,label:'Вернуть исходную конфиденциальность',hint:'pEditSensitivityHint',original:t=>[t.beforeSensitivity]},
   {name:'категорий',box:categoriesBox,inputs:[editCategories],dirty:categoriesDirty,review:categoriesReview,summary:categoriesDiff,reset:resetCategoriesReview,
    editable:editableCategories,label:'Вернуть исходные категории',hint:'pEditCategoriesHint',original:t=>[t.beforeCategories.join('\n')]}
  ];
 }
 function canRestoreOption(target){
  return optionAvailable(target)&&sameOptionView(target)&&!decidingNavigation()&&!$('writeWarning')?.textContent&&
   !busy&&!loading&&!pending&&!reconciling&&!reviewBusy()&&!checking&&!checkingPlace&&!checkingDelete&&!timeRequest&&
   !detailsRequest&&!busyRequest&&!reminderRequest&&!sensitivityRequest&&!categoriesRequest&&
   !schedule?.checking&&!target.descriptionDraft?.checking&&!target.days?.checking;
 }
 const resets=new Map();
 function bindLocalReset(target,label,description,fields,before,after){
  const box=fields.pLocationDraft||fields.pTimeDraft,location=box===placeBox;
  const first=location?place:fromTime,last=location?erase:toTime,check=location?checkPlace:checkTime;
  const hint=$(description);
  if(!box.append||!hint||box.hidden)return;
  const changed=first.oninput,compare=check.onclick,button=placeButton(label,description);
  const nodes=Object.entries({...fields,[description]:hint});
  box.append(button);resets.set(box,button);
  // У места второй ввод — флажок, при его установке текстовое поле недоступно.
  const second=()=>location?!!last.checked:last.value;
  const active=()=>!pendingSwitch&&!target.days?.reviewing&&canRestoreOption(target)&&
   !box.disabled&&!last.disabled&&!!first.disabled===(location&&second())&&
   (first.value!==before||second()!==after)&&changed&&first.oninput===changed&&last.onchange===changed&&
   (location||first.onchange===changed&&last.oninput===changed)&&check.onclick===compare&&
   detail.textContent===target.optionView.description&&[target.optionView.form,target.optionView.mailbox,panel,select,detail].every(visible)&&
   panel.contains?.(box)!==false&&nodes.every(([id,node])=>$(id)===node&&visible(node)&&
    (node===box||box.contains?.(node)!==false));
  target.localResets.push(reviewing=>{
   button.hidden=reviewing||meetingWritesBlocked();
   const raw=first.value,other=second(),enabled=!button.hidden&&active();
   button.disabled=!enabled;
   button.onclick=function restore(){
    if(!enabled||document.hidden||button.onclick!==restore||resets.get(box)!==button||button.disabled||!visible(button)||
       button.type!=='button'||button.textContent!==label||!attribute(button,'aria-describedby',description)||
       !Array.from(box.children).includes(button)||first.value!==raw||second()!==other||!active())return;
    first.value=before;
    if(location)last.checked=false;else last.value=after;
    changed();first.focus?.();
   };
  });
 }
 function syncOptionResets(){
  const target=card;
  if(!target||target.submitted||pageClosed){
   for(const button of resets.values())removeDetailsButton(button);
   resets.clear();return;
  }
  const allowed=canRestoreOption(target),reviewing=reviewBusy()||!!target.days?.reviewing;
  syncDirectLookup(target,reviewing);
  for(const syncReset of target.localResets)syncReset(reviewing);
  for(const {box,inputs,dirty,summary,editable,label,hint,original} of optionFields()){
   if(!editable)continue;
   const field=inputs[0],changed=field?.oninput;
   let button=resets.get(box);
   if(!button){
    if(!changed||!box?.append||box.hidden)continue;
    button=placeButton(label,hint);box.append(button);resets.set(box,button);
   }
   const enabled=allowed&&!!changed&&!box.disabled&&!field.disabled&&dirty();
   button.hidden=reviewing;button.disabled=!enabled;
   const raw=inputs.map(node=>node.value);
   // Каждый ввод получает свой обработчик, даже если значение снова то же самое.
   button.onclick=function restore(){
    if(!enabled||document.hidden||resets.get(box)!==button||button.onclick!==restore||button.disabled||!canRestoreOption(target)||!dirty()||
       box.disabled||field.disabled||button.type!=='button'||button.textContent!==label||!attribute(button,'aria-describedby',hint)||
       !visible(button)||!Array.from(box.children).includes(button)||!Array.from(panel.children).includes(box)||
       detail.textContent!==target.optionView.description||![target.optionView.form,target.optionView.mailbox,panel,select,detail].every(visible)||
       ![box,summary,...inputs].every(node=>visible(node)&&$(node.id)===node)||
       !inputs.every((node,i)=>node.oninput===changed&&node.onchange===changed&&node.value===raw[i]&&
        (box.contains?box.contains(node):Array.from(box.children).includes(node))))return;
    const values=original(target);
    inputs.forEach((node,i)=>{node.value=values[i];});
    changed();field.focus?.();
   };
  }
 }
 function changedOptions(){
  if(!card||card.submitted||confirming||!visible(panel)||!visible(detail))return [];
  return optionFields().filter(({box,inputs,dirty,review})=>visible(box)&&inputs.every(visible)&&(dirty()||review?.token));
 }
 function fieldChanges(){
  const changes=[...textChanges(),rangeDirty()&&(card.expected.allDay?'дат':'времени'),
   ...changedOptions().map(field=>field.name)].filter(Boolean);
  return joinChanges(changes);
 }
 function joinChanges(changes){
  return changes.length>1?changes.slice(0,-1).join(', ')+' и '+changes.at(-1):changes[0]||'';
 }
 const scheduleDirty=()=>!!schedule?.dirty();
 const editsDirty=()=>scheduleDirty()||!!fieldChanges();
 const cardDirty=()=>descriptionDirty()||editsDirty();
 function textSnapshot(changes){
  const target=card,range=target.range,version=++textVersion;
  // Отзываем только подготовку. Токен готового обзора остаётся у карточки.
  range?.cancelPending();
  for(const {review,summary,reset} of optionFields())if(review&&!review.token){
   reset();summary.textContent='';syncReconcile();
  }
  if(detailsRequest){
   checkDetails.onclick=null;removeDetailsButton(detailsStage);detailsStage=null;
   invalidateDetails();syncDetails();
  }
  const nodes={personalForm:$('personalForm'),owner:$('owner'),pBrowse:panel,pDetail:detail,pCandidate:select,pSearch,
   pSubjectDraft:draft,pNewSubject:subject,pLocationDraft:placeBox,pNewLocation:place,pClearLocation:erase,
   pTimeDraft:timeBox,pNewStart:fromTime,pNewEnd:toTime};
  const options=optionFields().map(({box,inputs,review,summary})=>{
   if(!visible(box)&&!review)return ()=>true;
   for(const node of [box,...inputs,summary])if(node)nodes[node.id]=node;
   const raw=inputs.map(node=>node?.value),token=review?.token,text=summary?.textContent;
   const buttons=[review?.save,review?.back].filter(Boolean).map(node=>[node,node.onclick,node.textContent]);
   return ({review:current})=>inputs.every((node,i)=>node?.value===raw[i])&&current===review&&current?.token===token&&
    (!token||visible(summary)&&summary.textContent===text&&!summary.children.length&&Array.from(box.children).includes(summary)&&
     buttons.every(([node,handler,label])=>visible(node)&&Array.from(box.children).includes(node)&&
      node.onclick===handler&&node.textContent===label&&!node.children.length));
  });
  const values=()=>JSON.stringify([detail.textContent,subject?.value,place?.value,erase?.checked,fromTime?.value,toTime?.value,
   range?.first.value,range?.last.value,range?.token(),range?.token()&&range.diff.textContent,reviewToken,placeToken,detailsReview?.token,
   personalFields(),personalDateValues(),personalRecFormState()]);
  const initial=values();
  return ()=>card===target&&!pageClosed&&!pending&&tab()==='personal'&&bound===target.key+'|personal'&&
   personalMail.get(target.key)?.toLowerCase()===target.owner.toLowerCase()&&
   Object.entries(nodes).every(([id,node])=>$(id)===node)&&select.value===target.id&&pSearch.value===target.filter&&
   optionFields().every((field,i)=>options[i](field))&&target.range===range&&(!range||range.attached())&&
   version===textVersion&&changes===fieldChanges()&&initial===values();
 }
 // Возврат выбора для вопроса не должен оживлять старую кнопку удаления.
 function cancelMoveForNavigation(){
  clearPrevious();
  clearEditLookup(editUnknown);
  clearMoveLookup();
  if(deleteReview){resetDeleteReview();sync();}
 }
 function switchSnapshot(){
  dismiss();cancelMoveForNavigation();
  const changes=fieldChanges(),text=changes?textSnapshot(changes):null;
  const description=descriptionDirty()?card.descriptionDraft.switchSnapshot():null;
  const joint=scheduleDirty()?schedule.switchSnapshot():null;
  return ()=>!!description===descriptionDirty()&&!!joint===scheduleDirty()&&!!text===!!fieldChanges()&&(!text||text())&&
   (!description||description())&&(!joint||joint());
 }
 return {clear,sync,listPublished,syncOptionResets,checkDescriptionOwner,descriptionDirty,editsDirty,cardDirty,switchSnapshot,bindingRevoked,get scheduleReview(){return !!schedule?.reviewing;},refreshWriteMode:()=>{
  if(meetingWritesBlocked()){clearPrevious();clearEditLookup(editUnavailable);clearMoveLookup(moveUnavailable);}
  refreshSubject?.();refreshPlace?.();refreshTime?.();
  if(deleteStart)sync();else syncReconcile();
 }};
}
const nativePairEditor=personalSchedulePairEditor();
const personalBrowser=bindPersonalBrowser();
function bindPersonalRecovery(){
 const views=[bindRecoveryList(false),bindRecoveryList(true)].filter(Boolean);
 if(!views.length)return;
 const clear=()=>views.forEach(view=>view.clear());
 if(typeof window!=='undefined')window.addEventListener('pagehide',clear);
 $('personalForm')?.addEventListener?.('reset',clear);
 const section=edit=>views.find(view=>view.edit===edit);
 const beginConfirm=(edit,key)=>section(edit)?.beginConfirm(key);
 const found=(key,id,field)=>section(field!=='delete')?.invalidate(key,id,field);
 return {sync:()=>views.forEach(view=>view.sync()),clear,beginConfirm,found};
}
function personalRecoveryFields(){
 return new Map([
  ['subject',['Тема','personalSubjectReconcile','Сверка темы недоступна.']],
  ['location',['Место','personalLocationReconcile','Сверка места недоступна.']],
  ['details',['Тема и место','personalDetailsReconcile','Сверка темы и места недоступна.']],
  ['schedule',['Тема, место и время','personalScheduleReconcile','Сверка темы, места и времени недоступна.']],
  ['schedulePair',['Время и тема или место','personalSchedulePairReconcile','Сверка времени и темы или места недоступна.']],
  ['time',['Время','personalTimeReconcile','Сверка времени недоступна.']],
  ['days',['Даты','personalDaysReconcile','Сверка дат недоступна.']],
  ['busy',['Занятость','personalBusyReconcile','Сверка занятости недоступна.']],
  ['reminder',['Напоминание','personalReminderReconcile','Сверка напоминания недоступна.']],
  ['sensitivity',['Конфиденциальность','personalSensitivityReconcile','Сверка конфиденциальности недоступна.']],
  ['fileAdd',['Добавление файла','contentReconcile','Сверка файлов недоступна.']],
  ['fileRemove',['Удаление файла','contentReconcile','Сверка файлов недоступна.']],
  ['bodyText',['Текст описания','contentReconcile','Сверка текста недоступна.']],
  ['categories',['Категории','personalCategoriesReconcile','Сверка категорий недоступна.']]
 ]);
}
function bindRecoveryList(edit){
 const box=edit?$('pEditRecovery'):$('pRecovery'),list=edit?$('pEditPendingList'):$('pPendingList'),choice=edit?$('pEditPendingChoice'):$('pPendingChoice');
 const check=edit?$('pEditPendingCheck'):$('pPendingCheck'),clear=edit?$('pEditPendingClear'):$('pPendingClear'),status=edit?$('pEditPendingStatus'):$('pPendingStatus');
 if(!box||!list||!choice?.replaceChildren||!check||!clear||!status)return;
 const fields=personalRecoveryFields();
 const ready=()=>edit?typeof api.personalEditPending==='function':
  typeof api.personalDeletePending==='function'&&typeof api.personalDeleteReconcile==='function';
 const outcomes=new Map([['unchanged','Исходное событие не изменилось.'],['changed','Исходное событие изменилось.'],
  edit?['target-present','Значение поля совпадает с запрошенным.']:['source-missing','Исходное событие не найдено.']]);
 const note=edit?' Изменение не подтверждено. Повторной записи не было.':' Перенос не подтверждён. Перенос не повторялся.';
 const noun=edit?'изменений':'перемещений';
 const attached=()=>[box,list,choice,check,clear,status].every(node=>node.isConnected!==false);
 const ids=new Map();
 const confirming=new Set();
 let request=null,activeKey='',selected='';
 function available(key){
  const mail=selectorMail.get(key);
  return key&&key===ownerKey()&&attached()&&bound===key+'|personal'&&!$('personalForm').hidden&&!pendingSwitch&&!pending&&
   !meetingWritesBlocked()&&ready()&&
   typeof mail==='string'&&mail.trim()&&typeof personalMail.get(key)==='string'&&personalMail.get(key).toLowerCase()===mail.toLowerCase();
 }
 function reset(){
  request=null;ids.clear();choice.replaceChildren();choice.value=selected='';if(status.textContent)status.textContent='';
 }
 function invalidate(key,id,field){
  if(activeKey===key&&ownerKey()===key){
   const stale=request||ids.size||status.textContent;
   if(id){
    if(!stale||!available(key))return;
    if(!request&&Array.from(ids.values()).some(row=>row.id===id&&(!edit||row.field===field)))return;
   }
   reset();
   if(stale&&available(key))status.textContent=edit?
    'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.':
    'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.';
   sync();
  }
 }
 function beginConfirm(key){
  if(!key)return;
  confirming.add(key);
  invalidate(key);
  return ()=>{
   confirming.delete(key);
   if(activeKey===key&&ownerKey()===key)sync();
  };
 }
 function sync(){
  const key=ownerKey();box.hidden=!available(key);
  if(box.hidden||key!==activeKey)reset();
  activeKey=key;
  const blocked=box.hidden||busy||confirming.has(key);
  list.disabled=blocked||!!request;choice.disabled=list.disabled||!ids.size;
  check.disabled=choice.disabled||!ids.has(selected);clear.disabled=blocked||(!request&&!status.textContent&&!ids.size);
  // Сохранённые обработчики не должны работать с новым списком или выбором.
  const live=()=>!busy&&!confirming.has(key)&&available(key)&&!box.hidden;
  list.onclick=function load(){if(list.onclick===load&&live()&&!list.disabled)return read(key);};
  clear.onclick=function dismiss(){if(clear.onclick===dismiss&&live()&&!clear.disabled){reset();sync();}};
  choice.onchange=function choose(){
   if(choice.onchange!==choose||!live()||choice.disabled)return;
   selected=choice.value;status.textContent='';sync();
  };
  check.onclick=function reconcile(){
   if(check.onclick===reconcile&&live()&&!check.disabled&&choice.value===selected)return read(key,ids.get(selected));
  };
 }
 function render(items){
  if(!Array.isArray(items))throw Error();
  const options=[],seen=new Set(),warnings=new Set();
  for(const {id,at,field} of items){
   if(edit&&!fields.has(field))throw Error();
   if(typeof id!=='string'||!id.trim()||seen.has(id)||!Number.isSafeInteger(at)||at<=0||!Number.isFinite(new Date(at).getTime()))throw Error();
   seen.add(id);
   if(edit){
    const [,method,warning]=fields.get(field);
    if(typeof api[method]!=='function'){warnings.add(warning);continue;}
   }
   const option=document.createElement('option');option.value=String(options.length+1);
   const label=edit?fields.get(field)[0]+' — ':'';
   option.textContent=`${option.value}. ${label}${new Date(at).toLocaleString('ru-RU')}`;
   options.push({option,id,field});
  }
  const unavailable=warnings.size?' '+[...warnings].join(' '):'';
  if(!options.length&&unavailable)return 'Есть неподтверждённые изменения.'+unavailable;
  if(!options.length)return `Неподтверждённых ${noun} в списке нет.`;
  const prompt=document.createElement('option');prompt.value='';prompt.textContent='Выберите попытку';choice.append(prompt);
  for(const {option,id,field} of options){ids.set(option.value,{id,field});choice.append(option);}
  choice.value='';return unavailable?`Доступно для сверки: ${options.length}.`+unavailable:`Неподтверждённых ${noun}: ${options.length}.`;
 }
 async function read(key,{id,field}={}){
  if(request)return;
  if(!id)reset();
  const mark=request={};
  status.textContent=id?'Сверяем исходное событие…':'Загружаем список…';sync();
  try{
   const result=edit?
    (id?await api[fields.get(field)[1]](key,id):await api.personalEditPending(key)):
    (id?await api.personalDeleteReconcile(key,id):await api.personalDeletePending(key));
   if(request!==mark||!available(key))return;
   if(typeof result?.owner!=='string'||result.owner.toLowerCase()!==selectorMail.get(key).toLowerCase())throw Error();
   if(id&&(result.verified!==false||!outcomes.has(result.state)))throw Error();
   let message=id?outcomes.get(result.state):render(result.items);
   if(edit&&id&&result.state==='target-present'){
    if(field==='schedule')message='Тема, место и время совпадают с запрошенными.';
    if(field==='schedulePair')message='Итоговые значения совпадают с запрошенными.';
   }
   status.textContent=message+note;
   if(!id&&ids.size)personalBrowser?.listPublished(key,ids.values());
  }catch{
   if(request===mark&&available(key))status.textContent=(id?'Не удалось сверить событие.':'Не удалось получить список.')+note;
  }finally{if(request===mark){request=null;sync();}}
 }
 function clearView(){reset();sync();}
 return {edit,beginConfirm,invalidate,sync,clear:clearView};
}
const personalRecovery=bindPersonalRecovery();
function personalFields(){const o={};for(const k of pText)o[k]=$(k).value;o.pAllDay=!!$('pAllDay').checked;o.pBusy=$('pBusy').value;o.pSensitivity=$('pSensitivity').value;return o;}
function personalFilled(f,dateValues=personalDateValues()){
 return f.pAllDay||(f.pBusy||'Busy')!=='Busy'||(f.pSensitivity||'Normal')!=='Normal'||
  pText.some(k=>String(f[k]||'').trim()!=='')||personalDefaultTimes.some((value,i)=>value!==dateValues[i]);
}
function savePersonalDraft(){if(!bound)return;const f=personalFields();f.dateValues=personalDateValues();f.personalTimes=personalTimes;f.personalDays=personalDays;f.defaultTimes=personalDefaultTimes;f.recForm=personalRecFormState();f.startAnchor=personalStartAnchor;f.endEdited=personalEndEdited;if(personalFilled(f,f.dateValues)||f.recForm.values.Pattern||f.endEdited)personalDrafts.set(bound,f);else personalDrafts.delete(bound);}
function applyPersonalDraft(){const f=personalDrafts.get(bound);for(const k of pText)$(k).value=f?.[k]??'';const allDay=$('pAllDay').checked=!!f?.pAllDay;$('pBusy').value=f?.pBusy||'Busy';$('pSensitivity').value=f?.pSensitivity||'Normal';personalTimes=f?.personalTimes??[];personalDays=f?.personalDays??null;personalDefaultTimes=f?.defaultTimes??defaultTimes();setPersonalDateMode(allDay,f?.dateValues??personalDefaultTimes);personalStartAnchor=f?.startAnchor??personalStartAnchor;personalEndEdited=!!f?.endEdited;restorePersonalRecForm(f?.recForm);
 const message=$('pMessage');if(message)message.textContent=allDay?'Восстановлен черновик события на весь день.':'';
}
function meetingDateState(){return {allDay:meetingAllDay(),meetingStartDate:$('meetingStartDate')?.value||'',meetingEndDate:$('meetingEndDate')?.value||''};}
function meetingDatesFilled(f){return f.allDay||!!f.meetingStartDate||!!f.meetingEndDate;}
function restoreMeetingDates(f){
 const toggle=$('allDay');if(toggle)toggle.checked=!!f?.allDay;
 for(const id of ['meetingStartDate','meetingEndDate']){const field=$(id);if(field)field.value=f?.[id]??'';}
 syncMeetingDates();
}
function hasDraft(){if(!bound)return false;return tab()==='personal'?personalAttachments.hasDraft()||personalFilled(personalFields())||!!pRec('Pattern')?.value:filled(fields())||(tab()==='new'&&(meetingAttachments.hasDraft()||!!$('recPattern')?.value||meetingDatesFilled(meetingDateState())));}
function saveDraft(){
 if(!bound||tab()==='manage')return;
 if(tab()==='personal'){savePersonalDraft();return;}
 const f=fields();
 if(bound.endsWith('|new')){
  f.recForm=recFormState();Object.assign(f,meetingDateState());
  // Сохраняем только требование перепроверки, не сам выбор или согласие.
  f.recheckTime=!!(PlannerUI.guard?.()||PlannerUI.stale?.()||PlannerUI.manual?.());
 }
 if(f.recheckTime||filled(f)||f.recForm?.values.recPattern||meetingDatesFilled(f))drafts.set(bound,f);else drafts.delete(bound);
}
function defaultTimes(){const d=new Date();d.setHours(d.getHours()+1,0,0,0);return [formatLocal(d),formatLocal(new Date(d.getTime()+3600000))];}
function setMeetingTimes(times,f){
 if(tab()==='new')meetingDefaultTimes=times;
 $('start').value=f?.start??times[0];$('end').value=f?.end??times[1];
}
function applyDraft(){if(bound&&bound.endsWith('|personal')){applyPersonalDraft();return;}const f=drafts.get(bound);for(const k of ['subject','body','location','required','optional','resources','reminder','categories'])$(k).value=f?String(f[k]===undefined?'':f[k]):'';setMeetingTimes(f?.defaultTimes??defaultTimes(),f);$('busy').value=f&&f.busy?f.busy:'Busy';$('sensitivity').value=f&&f.sensitivity?f.sensitivity:'Normal';if(tab()==='new'){restoreMeetingDates(f);restoreRecForm(f?.recForm);}}
function hideSwitch(){$('switchNotice').hidden=true;$('switchText').textContent='';$('switchConfirm').onclick=()=>{};}
let checkingCardSwitch=false;
function cancelCardSwitch(){
 if(pendingSwitch?.checkCard){pendingSwitch=null;hideSwitch();personalBrowser?.syncOptionResets();}
}
function warnSwitch(next,text,stayLabel){
 pendingSwitch=next;$('switchText').textContent=text;
 if(next.checkCard)personalBrowser?.syncOptionResets();
 $('switchConfirm').onclick=()=>confirmSwitch(next);
 $('switchConfirm').textContent=next.navigate?'Отбросить изменения и '+next.action:
  next.checkCard?next.label:next.edit!=null?'Отбросить изменения и переключиться':'Переключить и сохранить черновик';
 if(!next.checkCard&&!personalBrowser?.scheduleReview){personalBrowser?.clear();personalRecovery?.clear();}
 $('switchStay').setAttribute?.('aria-label',stayLabel);$('switchNotice').hidden=false;
}
// Привязка черновиков определяется исходным списком, а не обновляемой картой personalMail.
const selectorMail=new Map();
function matchesSelector(owner,calendars){
 const mail=selectorMail.get(owner);
 if(typeof mail!=='string'||!mail.trim()||!Array.isArray(calendars))return false;
 let found=false;
 for(const c of calendars){
  if(typeof c?.key!=='string'||!c.key.trim())return false;
  if(c.key!==owner)continue;
  if(found||typeof c.mail!=='string'||c.mail.toLowerCase()!==mail.toLowerCase())return false;
  found=true;
 }
 return found;
}
function bindSharedCalendars(){
 if(typeof SharedPeriodPage==='undefined')return;
 const toggle=$('sharedToggle'),region=$('sharedRegion'),root=$('sharedRoot');
 if(!toggle||!region||!root?.ownerDocument)return;
 // Отдельное значение: change у owner предшествует подтверждению и проверке ящика.
 const mailbox=document.createElement('input');
 const screen=SharedPeriodPage.mount(root,api,mailbox);
 function hidePanel(){
  if(region.hidden)return;
  const restore=region.contains(document.activeElement);
  screen.close();
  mailbox.value='';
  region.hidden=true;
  toggle.setAttribute('aria-expanded','false');
  if(restore){
   if(busy)pendingSharedFocus=toggle;
   else toggle.focus();
  }
 }
 toggle.onclick=()=>{
  if(!region.hidden)return hidePanel();
  if(busy)return;
  const key=bound?.split('|')[0];
  if(!key||key!==ownerKey()||!selectorMail.get(key)){
   tell('Сначала выберите рабочий почтовый ящик.');$('owner').focus();return;
  }
  mailbox.value=key;
  region.hidden=false;
  toggle.setAttribute('aria-expanded','true');
  const mode=root.children[0];
  (mode.disabled?region:mode).focus();
  if(!region.hidden&&mailbox.value===key)return screen.refresh();
 };
 region.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();hidePanel();}
 });
 // Одно уведомление на страницу. Закрытие окна пользователем — не отзыв привязки.
 function close(){
  try{personalBrowser?.bindingRevoked();}finally{
   try{$('orgDetail')?.querySelector?.('.series-actions')?.dispatchEvent?.(new Event('ews-binding-revoked'));}finally{hidePanel();}
  }
 }
 api.onBindingsChanged?.addListener?.(close);
 if(typeof window!=='undefined')window.addEventListener('pagehide',close);
 return hidePanel;
}
const closeSharedCalendars=bindSharedCalendars();
async function switchTo(owner,mode,recheckMode=false,confirmed){
 closeSharedCalendars?.();
 const checkCard=confirmed?.checkCard;
 // До успешной проверки нового ящика обзор принадлежит прежней карточке.
 const deferClear=checkCard||personalBrowser?.scheduleReview;
 if(!deferClear){personalBrowser?.clear();personalRecovery?.clear();setListFreshness();}
 const previous=bound?.split('|')[0]||'';
 const mark=++switchMark;
 $('owner').value=owner;
 if(recheckMode&&hasCalendars&&owner&&owner!==previous){
  // Поздний ответ прежнего ящика не должен включить действия в уже выбранном новом.
  try{
   const seen=await api.inspect();
   if(checkCard&&mark===switchMark&&(!checkCard()||ownerKey()!==owner||attachmentSwitchWarning()!==confirmed.loss)){
    if(typeof seen?.writeWarning==='string'&&seen.writeWarning)applyWriteMode({writeWarning:seen.writeWarning});
    throw Error('Черновик или ящик изменился. Повторите переключение.');
   }
   if(mark===switchMark&&$('owner').value===owner){
    if(confirmed?.edit!=null&&!sameOrganizerEdit(confirmed)){
     if(typeof seen?.writeWarning==='string'&&seen.writeWarning)applyWriteMode({writeWarning:seen.writeWarning});
     throw Error('Редактор встречи изменился. Повторите переключение.');
    }
    if(!matchesSelector(owner,seen?.calendars)){
     if(typeof seen?.writeWarning==='string'&&seen.writeWarning)applyWriteMode({writeWarning:seen.writeWarning});
     throw Error('Не удалось подтвердить выбранный почтовый ящик. Переключение отменено.');
    }
    applyWriteMode(seen);
   }
  }
  catch(e){if(mark!==switchMark)return;if(checkCard||$('owner').value===owner)$('owner').value=previous;throw e;}
 }
 // Более позднее переключение уже началось: этот вызов не должен трогать bound и формы.
 if(mark!==switchMark)return;
 if($('owner').value!==owner){$('owner').value=previous;return;}
 if(deferClear){personalBrowser?.clear();personalRecovery?.clear();setListFreshness();}
 if(previous!==owner||mode!==tab()){
  meetingAttachments.leave(bound);personalAttachments.leave(bound);
  const key=owner+'|'+mode;
  if(mode==='new')meetingAttachments.enter(key);else if(mode==='personal')personalAttachments.enter(key);
 }
 pendingSwitch=null;hideSwitch();saveDraft();const reply=mode==='reply',org=mode==='manage';$('newForm').hidden=mode!=='new';$('personalForm').hidden=mode!=='personal';$('replyPanel').hidden=!reply;$('orgPanel').hidden=!org;bound=owner+'|'+mode;const gen=++epoch;resetReview();resetInfo();
 if(mode==='new'){
  applyDraft();
  // Оба сброса читают время формы. Для неподходящего интервала планировщик оставляет прежнюю длительность.
  $('planDuration').value='60';
 }
 PlannerUI.clearResults({recheckTime:!!drafts.get(bound)?.recheckTime});
 OrganizerUI.reset();
 if(mode!=='new')applyDraft();
 if(org)await OrganizerUI.list(()=>gen===epoch);else if(reply&&!fromMessage)await loadList();}
async function switchMode(mode){const cur=ownerKey();await switchTo(cur||(bound?bound.split('|')[0]:''),mode);}
function zoneName(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'локальный пояс'}catch{return 'локальный пояс'}}
function externalNote(v){
 const list=[...(v.recipients||[]),...(v.required||[]),...(v.optional||[]),...(v.resources||[])];
 if(!list.length)return '\nВнешние адреса: получателей нет.';
 if(!knownDomains)return '\nВнешние адреса: статус неизвестен (список доменов организации не задан).';
 const seen=new Set(),ext=[];
 for(const a of list){const key=String(a).toLowerCase();if(seen.has(key))continue;seen.add(key);if(!knownDomains.has(key.split('@').pop()))ext.push(a);}
 return ext.length?'\nВнешние адреса (вне доменов организации): '+ext.join(', '):'\nВнешних адресов нет: все получатели в доменах организации.';
}
const occurrenceUncertainText='Exchange мог применить операцию для выбранного экземпляра. Ничего не повторяется автоматически. Перед любым повтором вручную проверьте состояние экземпляра чтением из Exchange.';
function isOccurrenceUncertain(e){
 return e?.code==='OccurrenceUncertain'||(e?.code===undefined&&e?.message==='Не удалось выполнить операцию EWS: OccurrenceUncertain');
}
async function refreshOccurrencePending(context){
 const current=()=>context.current()&&!writeWarning&&!$('writeWarning')?.textContent;
 if(!current())return;
 try{await OrganizerUI.list(current,false,true);}catch{/* Оставляем прежний журнал и сообщение об операции. */}
}
function isSeriesUnsupportedError(e){
 return e?.code==='SeriesUnsupported'||(e?.code===undefined&&e?.message==='Ответы на серии и отдельные экземпляры пока не поддерживаются.');
}
/* В списке организатора есть исходный ItemId, но нет SeriesId или RecurrenceId. Не выводим
   дату слота из видимого начала: исключение могло быть перенесено на другой день. */
async function previewListedOccurrence(kind){
 if(pending||$('orgPanel').hidden)return;
 const generation=++occurrenceGeneration;
 const from=$('occStart')?.value,to=$('occEnd')?.value;
 const select=$('orgEvent'),key=ownerKey(),id=select.value,date=$('occDate').value,audience=$('occAudience').value;
 if(!key||!id||id.length>4096||/[\x00-\x1f]/.test(id))throw Error('Не удалось определить экземпляр серии. Выберите строку в списке встреч организатора.');
 const day=Date.parse(date+'T00:00:00.000Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date)throw Error('Укажите исходную дату экземпляра в часовом поясе серии.');
 if(!['SendToNone','SendToAllAndSaveCopy'].includes(audience))throw Error('Явно выберите, кому сообщать об изменении экземпляра.');
 const input={scope:'occurrence',date,audience};
 if(kind==='occurrence')input.change={start:localIso($('occStart')),end:localIso($('occEnd'))};
 const mismatch='Не удалось сопоставить экземпляр со строкой списка. Проверьте выбранную встречу и исходную дату экземпляра. Ничего не отправлено.';
 const option=select.selectedOptions[0],recorded=option?.dataset.start,start=Date.parse(recorded);
 if(!Number.isFinite(start))throw Error(mismatch);
 const current=()=>generation===occurrenceGeneration&&audience===$('occAudience').value&&from===$('occStart')?.value&&to===$('occEnd')?.value&&
  key===ownerKey()&&id===select.value&&option===select.selectedOptions[0]&&option.dataset.start===recorded&&date===$('occDate').value&&!$('orgPanel').hidden;
 const origin=epoch,sameOwner=()=>origin===epoch&&key===ownerKey()&&!$('orgPanel').hidden;
 const context={sameOwner,current:()=>sameOwner()&&select===$('orgEvent')&&current()};
 let items,unchanged;
 try{try{await api.refresh(key);}catch(e){if(e?.code!=='NoPublication')throw e;}unchanged=current();items=(await api.orgList(key))?.items;}
 catch{if(generation!==occurrenceGeneration)return;throw Error(mismatch);}
 if(generation!==occurrenceGeneration)return;
 if(!unchanged||!current()||!Array.isArray(items))throw Error(mismatch);
 const rows=items.filter(x=>x.id===id);
 if(rows.length!==1||rows[0].start!==recorded)throw Error(mismatch);
 // Ответ не содержит ItemId экземпляра: одинаковое начало в списке неоднозначно.
 if(items.some(x=>x.id!==id&&Date.parse(x.start)===start))throw Error('Несколько строк списка начинаются одновременно. Нельзя однозначно определить экземпляр. Ничего не отправлено.');
 // Контроллер сам разрешает исходный Id в мастер серии и сверяет слот по RecurrenceId.
 let v;
 try{v=kind==='occCancel'?await api.occCancelPreview(key,id,input):await api.occPreview(key,id,input);}
 catch(e){
  if(generation!==occurrenceGeneration)return;
  if(isOccurrenceUncertain(e)){
   await refreshOccurrencePending(context);
   if(context.current())tellOccurrence(occurrenceUncertainText);
   return;
  }
  throw Error('Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+(e.message||'Ошибка EWS'));
 }
 if(generation!==occurrenceGeneration)return;
 if(!current()||v?.kind!==kind||v.date!==date||v.audience!==audience||!v.token||Date.parse(v.old?.start)!==start)throw Error(mismatch);
 return {v,context};
}
function reviewOccurrence(v){
 const cancel=v.kind==='occCancel',lines=[cancel?'Отмена только этого экземпляра серии':'Изменение только этого экземпляра серии',`Ящик организатора: ${v.owner}`,`Тема: ${v.subject}`,`Экземпляр: ${v.date} (номер ${v.index} в серии)`];
 const range=({start,end})=>`${localInstant(new Date(start))} — ${localInstant(new Date(end))}`;
 lines.push(`Часовой пояс компьютера: ${zoneName()}`);
 lines.push(`${cancel?'Время':'Было'}: ${range(v.old)}`);
 if(!cancel)lines.push(`Будет: ${range(v)}`);
 lines.push(v.notify?'Письма: '+(v.recipients.join(', ')||'—'):'Письма: не отправляются (явно выбрано «никому»).');
 lines.push(externalNote({recipients:v.notify?v.recipients:[]}).replace(/^\n/,''));
 const roster=v.masterRoster;
 if(Array.isArray(roster?.addresses)&&roster.addresses.length)
  lines.push('',`${roster.label}: ${roster.addresses.join(', ')}`,'Справочно: это не список рассылки.','');
 lines.push('Запрос касается только выбранного экземпляра. Серия целиком не переписывается.');
 $('reviewText').textContent=lines.join('\n');$('send').textContent=cancel?'Отменить этот экземпляр':'Изменить этот экземпляр';$('controls').hidden=true;$('review').hidden=false;
}
function personalAllDaySummary(v){
 const start=String(v.start).slice(0,10),last=new Date(v.end);
 last.setUTCDate(last.getUTCDate()-1);
 const end=last.toISOString().slice(0,10);
 return 'Весь день: '+start+(end===start?'':' — '+end);
}
function reviewDescription(v){
 const disclose=v.kind==='create'||v.kind==='personal';
 const body=disclose?v.body:String(v.body||'');
 if(typeof body!=='string'||!body.trim())return '';
 const label='\nОписание: ',limit=200;
 if(body.length<=limit)return label+body;
 if(disclose){
  const details=$('reviewBody'),text=$('reviewBodyText');
  if(details&&text){text.textContent=body;details.hidden=false;}
 }
 const split=disclose&&body.codePointAt(limit-1)>0xffff;
 return label+body.slice(0,split?limit-1:limit)+'…';
}
function review(v,manual){
 replyOpener=null;
 clearReviewBody();
 clearCurrentAttachmentSave();
 if(v.kind==='occurrence'||v.kind==='occCancel'){reviewOccurrence(v);pending=v;return;}
 pending=v;
 if(v.kind==='personal'){const r=v.reminder,rem=!r||r.set===false?'Без напоминания':'Напоминание: '+(typeof r==='number'?r:r.minutes)+' мин до начала',cats=Array.isArray(v.categories)?v.categories:[];$('reviewText').textContent=`Ящик: ${v.owner}\nЛичное событие в своём календаре\nПриглашения не отправляются: участников нет.\nТема: ${v.subject}\n`+(v.allDay?personalAllDaySummary(v):timedInvitationRange(v.start,v.end))+(v.location?'\nМесто: '+v.location:'')+'\n'+rem+'\nЗанятость: '+(busyLabel[v.busy]||v.busy)+'\nДоступ: '+(sensLabel[v.sensitivity]||v.sensitivity)+(cats.length?'\nКатегории: '+cats.join(', '):'')+reviewDescription(v);$('send').textContent='Создать событие';$('controls').hidden=true;$('review').hidden=false;return;}
 if(OrganizerUI.isAction(v.kind)){OrganizerUI.review(v);return;}$('reviewText').textContent=`Ящик отправителя: ${v.owner}\n${v.kind==='reply'?'Ответ: '+label[v.action]:'Новая встреча'}\nТема: ${v.subject}\n${meetingTimeSummary(v)}`+(v.location?'\nМесто: '+v.location:'')+(v.required?'\nОбязательные: '+(v.required.join(', ')||'—'):'')+(v.optional?'\nНеобязательные: '+(v.optional.join(', ')||'—'):'')+(v.required===undefined&&v.optional===undefined&&v.recipients?'\nПолучатели: '+v.recipients.join(', '):'')+externalNote(v)+(v.resources?.length?'\nРесурсы: '+v.resources.join(', ')+' (включены в запрос)':'')+(v.reminder!==undefined?'\nНапоминание: '+v.reminder+' мин до начала':'')+(v.busy?'\nЗанятость: '+(busyLabel[v.busy]||v.busy):'')+(v.sensitivity?'\nДоступ: '+(sensLabel[v.sensitivity]||v.sensitivity):'')+(v.categories?.length?'\nКатегории: '+v.categories.join(', '):'')+reviewDescription(v)+(v.proposal?'\nПредложу другое время: '+timedInvitationRange(v.proposal.start,v.proposal.end)+' (решает организатор; этот ответ тоже уйдёт)':'')+(v.note?'\nКомментарий к ответу: '+v.note:'')+(v.optionalConflicts?.length?'\nНеобязательным участникам время может не подойти: '+v.optionalConflicts.join(', '):'')+(manual?'\nВремя выбрано вручную без проверки занятости.':'');$('send').textContent=v.kind==='create'?'Отправить приглашение':'Отправить ответ';$('controls').hidden=true;$('review').hidden=false;}
function resetInfo(){if(pending?.kind==='reply')resetReview();resetAttachments();$('details').textContent='';$('verbs')?.replaceChildren();source=null;resetProposal();}
/* «Другое время» доступно только с ProposeNewTime и не для встреч на весь день. */
const allDayProposalRefusal='Для встречи на весь день предложить другое время нельзя: ответ уйдёт без нового времени.';
let proposalAllDay=false;
function resetProposal(allDay=false){
 proposalAllDay=allDay;
 const b=$('proposeBox');if(b)b.hidden=true;
 const o=$('proposeOn');if(o)o.checked=false;
 for(const id of ['proposeStart','proposeEnd','proposeComment','replyComment']){const field=$(id);if(field)field.value='';}
 syncComment();
}
function replyProposal(){const o=$('proposeOn');if(!o||!o.checked)return undefined;if(proposalAllDay)throw Error(allDayProposalRefusal);const start=localIso($('proposeStart')),end=localIso($('proposeEnd'));if(Date.parse(end)<=Date.parse(start))throw Error('Окончание предложения должно быть позже начала.');return {start,end,comment:String($('proposeComment')?.value||'').trim()};}
/* Комментарий к ответу (P2): один и тот же t:Body. При включённом предложении времени текст берётся из блока
   предложения, поэтому отдельное поле скрыто — двух источников одного Body быть не должно. */
function syncComment(){
 const hidden=!source||($('proposeBox')?.hidden===false&&!!$('proposeOn')?.checked),row=$('replyCommentRow'),note=$('commentNote');
 if(row)row.hidden=hidden;if(note)note.hidden=hidden;
 const refusal=$('proposeAllDayNote');
 if(refusal){refusal.hidden=!source||!proposalAllDay;refusal.textContent=refusal.hidden?'':allDayProposalRefusal;}
}
function replyComment(){const row=$('replyCommentRow'),el=$('replyComment');if(!row||row.hidden||!el)return undefined;const c=String(el.value||'').trim();if(c.length>1024)throw Error('Комментарий к ответу — не длиннее 1024 символов.');return c||undefined;}
function replyArgs(){const p=replyProposal();return p?[p,undefined]:[undefined,replyComment()];}
function showProposal(info){
 const allDay=info.allDay===true;
 if(allDay||info.proposable!==true){resetProposal(allDay);return;}
 proposalAllDay=false;
 const b=$('proposeBox');if(!b)return;b.hidden=false;
 $('proposeOn').checked=false;$('proposeComment').value='';
 const s=new Date(info.start),e=new Date(info.end);
 if(Number.isFinite(s.getTime())&&Number.isFinite(e.getTime())){$('proposeStart').value=formatLocal(s);$('proposeEnd').value=formatLocal(e);}else{$('proposeStart').value='';$('proposeEnd').value='';}
 syncComment();
}
/* Сведения о вложениях не требуют загрузки содержимого. */
function attachmentNote(a){
 if(!a||typeof a!=='object')return '';
 if(a.unparsed)return '\nВложения: есть, сведения о них не получены.';
 const n=Number.isFinite(a.count)?a.count:0;if(n<=0)return '';
 const listed=Array.isArray(a.listed)?a.listed:[],names=listed.slice(0,3).map(x=>String(x&&x.name!==undefined?x.name:'')+(x&&x.tooBig?' (слишком большое)':''));
 const more=n>names.length?' и ещё '+(n-names.length):'', bad=Number.isFinite(a.invalid)&&a.invalid>0?' (часть сведений не разобрана: '+a.invalid+')':'';
 return '\nВложения ('+n+'): '+names.join(', ')+more+bad;
}
const attachmentLimit=50*1024*1024;
let attachmentView=null,pendingAttachmentFocus=null,mailAttachmentSerial=0;
function safeAttachmentName(name){
 const leaf=name.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,'').split(/[\\/]/).pop();
 const clean=leaf.replace(/[<>:"|?*]/g,'_').trim().replace(/^[. ]+|[. ]+$/g,'');
 if(!clean)return 'вложение';
 return /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i.test(clean.split('.')[0].trimEnd())?'_'+clean:clean;
}
function clearAttachmentSave(view){
 if(pendingAttachmentFocus?.view===view)pendingAttachmentFocus=null;
 announceAttachment('');
 if(view.url!==null)URL.revokeObjectURL(view.url);
 view.save?.remove();view.save=null;view.url=null;
 if(view.ready){delete view.ready.dataset.unavailable;view.ready.disabled=busy;view.ready=null;}
}
function clearCurrentAttachmentSave(){
 if(!attachmentView)return;
 attachmentView.generation++;
 clearAttachmentSave(attachmentView);
}
function resetAttachments(){
 const view=attachmentView;attachmentView=null;
 if(view){clearAttachmentSave(view);view.box.remove();}
}
function keepsAttachmentFocus(view,button){
 const active=document.activeElement;
 return button.isConnected&&active?.isConnected&&(button.contains(active)||
  (view.box.contains(active)&&!active.closest('button,a')));
}
function announceAttachment(text){
 const status=$('replyAttachmentsStatus');
 if(status&&(text||status.textContent))status.textContent=text;
}
function isAttachmentUnavailable(e){
 return e?.code==='AttachmentUnavailable'||(e?.code===undefined&&(e?.message==='AttachmentUnavailable'||
  e?.message==='Не удалось выполнить операцию EWS: AttachmentUnavailable'));
}
function attachmentBlob(result,file){
 if(!result||result.name!==file.name||result.size!==file.size||typeof result.base64!=='string'||result.base64.length!==4*Math.ceil(file.size/3))throw Error();
 const decoded=atob(result.base64);
 if(decoded.length!==file.size)throw Error();
 const bytes=new Uint8Array(decoded.length);
 for(let i=0;i<bytes.length;i++)bytes[i]=decoded.charCodeAt(i);
 return new Blob([bytes],{type:'application/octet-stream'});
}
async function fetchAttachment(view,file,button){
 if(busy||view.loading||button===view.ready||!view.current())return;
 const activeBefore=document.activeElement,canFocusLink=view.box.contains(activeBefore);
 clearAttachmentSave(view);
 const generation=++view.generation,current=()=>view.generation===generation&&view.current();
 // Нативный disabled сбрасывает фокус ещё до ответа; повтор блокирует view.loading.
 view.loading=true;button.setAttribute('aria-disabled','true');
 try{
  const result=await api.meetAttachment(view.key,view.id,file.id);
  if(!current())return;
  const blob=attachmentBlob(result,file);
  const link=document.createElement('a');link.download=safeAttachmentName(file.name);link.textContent='Сохранить: '+link.download;
  link.onclick=e=>{if(!current()||view.save!==link)e.preventDefault();};
  const url=URL.createObjectURL(blob);
  if(!current()){URL.revokeObjectURL(url);return;}
  view.url=url;link.href=url;view.save=link;button.after(link);
  if(!current())return;
  const focus=canFocusLink&&document.activeElement===activeBefore&&keepsAttachmentFocus(view,button);
  view.ready=button;button.dataset.unavailable='yes';button.disabled=true;
  announceAttachment('Вложение готово к сохранению: '+link.download);
  if(focus)link.focus();
 }catch(e){
  if(current()){
   clearAttachmentSave(view);
   if(isAttachmentUnavailable(e))announceAttachment('Вложение недоступно.');
   else tell('Не удалось получить вложение или его данные не совпадают со сведениями о встрече.');
  }
 }finally{
  view.loading=false;button.removeAttribute('aria-disabled');
  if(button!==view.ready){
   delete button.dataset.unavailable;button.disabled=busy;
   if(current()&&keepsAttachmentFocus(view,button)){
    if(busy)pendingAttachmentFocus={view,button};
    else button.focus();
   }
  }
 }
}
async function fetchMailAttachment(view,file,button){
 if(busy||view.loading||button.disabled||!view.current())return;
 clearAttachmentSave(view);
 const generation=++view.generation,current=()=>view.generation===generation&&view.current();
 view.loading=true;
 // aria-disabled блокирует действие вместе с guard, но не сбрасывает фокус.
 for(const b of view.buttons)b.setAttribute('aria-disabled','true');
 tell('');
 try{
  if(typeof api.meetAttachmentMail!=='function'){
   tell('Вложение письма недоступно в этой сборке');return;
  }
  const result=await api.meetAttachmentMail(view.key,view.internetId,file.id);
  if(!current())return;
  const blob=attachmentBlob(result,file),link=document.createElement('a');
  link.download=safeAttachmentName(file.name);link.textContent='Сохранить: '+link.download;
  link.onclick=e=>{if(!current()||view.save!==link)e.preventDefault();};
  const url=URL.createObjectURL(blob);
  if(!current()){URL.revokeObjectURL(url);return;}
  view.url=url;link.href=url;view.save=link;button.after(link);
  if(current())announceAttachment('Вложение готово к сохранению: '+link.download);
 }catch(e){
  if(current()){
   clearAttachmentSave(view);
   if(isAttachmentUnavailable(e))announceAttachment('Вложение недоступно.');
   else tell('Не удалось получить вложение письма или его данные не совпадают со сведениями о письме.');
  }
 }finally{
  view.loading=false;
  for(const b of view.buttons)b.removeAttribute('aria-disabled');
  if(current()&&keepsAttachmentFocus(view,button)){
   if(busy)pendingAttachmentFocus={view,button};
   else button.focus();
  }
 }
}
// Та же проверка ContentType, что и в meeting-wire.js перед GetAttachment.
const attachmentMimeType=v=>typeof v==='string'&&v.length<=255&&!/[^\x20-\x7e]/.test(v)&&/^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?: *; *[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"[\x20-\x21\x23-\x5b\x5d-\x7e]*"))*$/.test(v);
function canDownloadAttachment(f,counts){
 return f?.kind==='file'&&typeof f.id==='string'&&!!f.id&&counts.get(f.id)===1&&!f.inline&&!f.tooBig&&typeof f.name==='string'&&!!f.name&&Number.isSafeInteger(f.size)&&f.size>=0&&f.size<=attachmentLimit&&attachmentMimeType(f.type);
}
function showMailAttachments(a,s){
 // MeetingController.view возвращает метаданные; Internet Message-ID приходит в source.
 const key=ownerKey(),internetId=s.internetId;
 if(!key||typeof internetId!=='string'||!internetId||a?.unparsed||!Array.isArray(a?.listed)||!Number.isSafeInteger(a.count)||a.count<a.listed.length||!a.listed.length)return;
 const counts=new Map();for(const f of a.listed)if(f?.kind==='file')counts.set(f.id,(counts.get(f.id)||0)+1);
 const view={kind:'request',key,internetId,generation:0,box:document.createElement('div'),buttons:[],loading:false,save:null,url:null,
  current:()=>attachmentView===view&&source===s&&s.kind==='request'&&s.internetId===internetId&&ownerKey()===key&&!$('controls').hidden};
 view.box.className='row';
 for(const f of a.listed){
  if(typeof f?.name!=='string'||!f.name)continue;
  const allowed=canDownloadAttachment(f,counts),button=document.createElement('button');
  button.id='mailAttachment-'+(++mailAttachmentSerial);button.type='button';
  button.textContent='Загрузить вложение письма: '+safeAttachmentName(f.name);
  button.setAttribute('aria-label',button.textContent);
  button.disabled=busy||!allowed;
  if(!allowed)button.dataset.unavailable='yes';
  else{
   const file={id:f.id,name:f.name,size:f.size};
   view.buttons.push(button);
   button.onclick=()=>fetchMailAttachment(view,file,button);
  }
  view.box.append(button);
 }
 if(view.box.children.length){attachmentView=view;$('replyAttachments').append(view.box);}
}
function showAttachments(a,s){
 if(s?.kind==='request'){showMailAttachments(a,s);return;}
 const key=ownerKey(),id=s?.id,picked=$('event').value;
 if(!key||s?.kind!=='calendar'||typeof id!=='string'||!id||(picked&&picked!==id)||a?.unparsed||!Array.isArray(a?.listed)||!Number.isSafeInteger(a.count)||a.count<a.listed.length)return;
 const counts=new Map();for(const f of a.listed)if(f?.kind==='file')counts.set(f.id,(counts.get(f.id)||0)+1);
 const view={key,id,generation:0,box:null,loading:false,save:null,ready:null,url:null,
  current:()=>attachmentView===view&&source===s&&s.kind==='calendar'&&s.id===id&&ownerKey()===key&&$('event').value===picked&&!$('controls').hidden};
 for(const f of a.listed){
  if(!canDownloadAttachment(f,counts))continue;
  const file={id:f.id,name:f.name,size:f.size},button=document.createElement('button');
  button.type='button';button.textContent='Загрузить: '+safeAttachmentName(file.name);button.disabled=busy;
  button.onclick=()=>fetchAttachment(view,file,button);
  if(!view.box){view.box=document.createElement('div');view.box.className='row';}
  view.box.append(button);
 }
 if(view.box){attachmentView=view;$('replyAttachments').append(view.box);}
}
if(typeof window!=='undefined'){
 window.addEventListener('pagehide',resetAttachments);
 window.addEventListener('focusout',e=>{
  const box=pendingAttachmentFocus?.view.box;
  if(box?.contains(e.target)&&!box.contains(e.relatedTarget))pendingAttachmentFocus=null;
 },true);
 window.addEventListener('blur',()=>{pendingAttachmentFocus=null;});
}
if(typeof MutationObserver!=='undefined')new MutationObserver(()=>{
 if($('controls').hidden)clearCurrentAttachmentSave();
}).observe($('controls'),{attributes:true,attributeFilter:['hidden']});
function showInfo(info,s,key){resetAttachments();source=s;$('details').textContent=`${info.subject}\nОрганизатор: ${info.organizer}\n${invitationDateSummary(info)}\nОтвечает: ${info.owner}`+attachmentNote(info.attachments)
 +(s.kind==='request'&&info.allDay!==true?'\nИз письма: если встреча на весь день, без связанной записи календаря это не определить — сверьте дату в календаре.':'');
 const verbs=$('verbs');if(verbs){verbs.replaceChildren();for(const action of info.actions){
  const b=document.createElement('button');b.type='button';b.dataset.action=action;b.textContent=label[action];setWriteButton(b);
  b.onclick=()=>{
   if(writeWarning||source!==s||busy)return;
   if(key!==ownerKey()){tell('Выбран другой почтовый ящик. Откройте приглашение заново.');return;}
   const live=()=>source===s&&key===ownerKey()&&!writeWarning&&$('verbs')===verbs&&b.isConnected!==false&&
    (verbs.contains?.(b)??Array.from(verbs.children??verbs.querySelectorAll?.('button')??[]).includes(b));
   return previewWork(null,b,async current=>{
    const r=replyArgs(),preview=await api.meetReply(key,s,action,r[0],r[1]);
    if(!current()||preview?.kind!=='reply')return;
    review(preview);replyOpener={button:b,live};return preview;
   },live);
  };verbs.append(b);
 }}showProposal(info);showAttachments(info.attachments,s);}
let listNote=null;
function setListFreshness(text=''){
 if(!listNote&&text){
  const picker=$('picker');if(!picker?.after)return;
  listNote=document.createElement('p');listNote.id='meetingListFreshness';listNote.setAttribute('role','status');picker.after(listNote);
 }
 if(listNote){listNote.hidden=!text;listNote.textContent=text;}
}
function listStartDate(start){
 if(typeof start!=='string')return '—';
 const day=recDate(start.slice(0,10));
 if(!day)return '—';
 if(start.length===10)return day.toLocaleDateString(undefined,{timeZone:'UTC'})+' (весь день)';
 if(start[10]!=='T')return '—';
 const instant=new Date(start);
 return Number.isFinite(instant.getTime())?localInstant(instant):'—';
}
async function loadList(noPublication=false){
 const key=ownerKey(),gen=++epoch,mark=switchMark;
 setListFreshness();resetInfo();$('event').replaceChildren();if(!key)return;
 const current=()=>gen===epoch&&mark===switchMark&&key===ownerKey();
 let result;
 try{result=await api.meetList(key,true);}catch(e){if(current())throw e;return;}
 if(!current())return;
 const legacy=Array.isArray(result),items=legacy?result:result?.rows,copy=legacy?null:result?.copy;
 const invalid='Не удалось прочитать список входящих встреч из локальной копии.';
 if(!legacy&&(result?.key!==key||!Array.isArray(items)||!copy||typeof copy!=='object'||Array.isArray(copy)))throw Error(invalid);
 const options=items.map(x=>{
  if(typeof x?.id!=='string'||!x.id.trim())throw Error(invalid);
  const o=document.createElement('option');o.value=x.id;o.textContent=listStartDate(x.start)+' — '+x.title+' ('+x.organizer+')';return o;
 });
 for(const option of options)$('event').append(option);
 if(!items.length)tell('В локальной копии нет входящих встреч. Можно также открыть письмо-приглашение и нажать «Ответить через Exchange».');
 setListFreshness((noPublication?'Показана локальная копия: новый снимок не опубликован · ':'')+coverageText(copy));
}
function warnAttachmentSwitch(next,loss){
 const prev=bound?.split('|')[0]||'';
 const text=next.recheckMode?'В черновике есть неотправленные данные для «'+prev+'». Переключение сохранит черновик только в памяти этой страницы.':'Сменить вкладку? Остальной черновик останется в памяти этой страницы.';
 warnSwitch({...next,loss},text+loss,next.recheckMode?'Остаться в текущем почтовом ящике':'Остаться на текущей вкладке');
}
function warnCardSwitch(owner,mode,recheckMode=false){
 const loss=attachmentSwitchWarning(),checkCard=personalBrowser.switchSnapshot();
 const hasDescription=personalBrowser.descriptionDirty(),edits=personalBrowser.editsDirty();
 const label=edits?'Отбросить изменения карточки и переключиться':'Отбросить описание и переключиться';
 const lost=!edits?'несохранённое описание будет потеряно.':hasDescription?
  'несохранённое описание и остальные изменения карточки будут потеряны.':
  'несохранённые изменения карточки будут потеряны.';
 const text=`При смене ${recheckMode?'почтового ящика':'вкладки'} ${lost} Черновик создания события сохранится отдельно, только в памяти этой страницы.`;
 const button=$('switchConfirm'),message=$('switchText'),notice=$('switchNotice');
 const samePrompt=()=>button===$('switchConfirm')&&message===$('switchText')&&notice===$('switchNotice')&&
  !document.hidden&&!notice.hidden&&!button.disabled&&!button.hidden&&!message.hidden&&
  message.textContent===text+loss&&button.textContent===label;
 warnSwitch({owner,mode,recheckMode,loss,checkCard,label,origin:bound,samePrompt},text+loss,
  recheckMode?'Остаться в текущем почтовом ящике':'Остаться на текущей вкладке');
 $('switchStay').focus?.();
}
function sameOrganizerEdit(n){
 return tab()==='manage'&&bound===n.origin&&epoch===n.epoch&&OrganizerUI.unsavedEdit?.()===n.edit;
}
function guardOrganizerSwitch(owner,mode,recheckMode=false){
 const edit=OrganizerUI.unsavedEdit?.();
 if(edit==null)return false;
 tell('');
 const target=recheckMode?'почтового ящика':'вкладки';
 warnSwitch({owner,mode,recheckMode,edit,origin:bound,epoch},
  String(edit).includes('occ:')?`При смене ${target} несохранённые изменения ${edit.startsWith('series+')?'серии и ':''}экземпляра будут потеряны.`:
  String(edit).startsWith('series:')?`Чтобы сменить ${recheckMode?'почтовый ящик':'вкладку'}, нужно отбросить несохранённые изменения серии.`:
  `При смене ${target} несохранённые изменения встречи будут потеряны. Это касается и введённой причины отмены.`,
  recheckMode?'Остаться в текущем почтовом ящике':'Остаться на текущей вкладке');
 return true;
}
$('owner').onchange=()=>{const next=ownerKey(),prev=bound?bound.split('|')[0]:'';
 cancelCardSwitch();
 if(tab()==='personal'&&personalBrowser?.cardDirty()){
  $('owner').value=prev;
  if(!busy&&next&&next!==prev)warnCardSwitch(next,'personal',true);
  return;
 }
 if(!next){$('owner').value=prev;return;}
 if(tab()==='manage'){
  $('owner').value=prev;
  if(busy||next===prev||guardOrganizerSwitch(next,'manage',true))return;
 }else if(prev&&next!==prev&&hasDraft()){
  $('owner').value=prev;const mode=tab();
  warnAttachmentSwitch({owner:next,mode,recheckMode:true},attachmentSwitchWarning());return;
 }
 return work(()=>switchTo(next,tab(),true));};
function confirmSwitch(n){
 if(!n||pendingSwitch!==n||busy)return;
 if(n.checkCard){
  if(!n.samePrompt())return;
  cancelCardSwitch();
  if(bound!==n.origin||ownerKey()+'|'+tab()!==bound||!n.checkCard()){
   if(bound)$('owner').value=bound.split('|')[0];return;
  }
  if(attachmentSwitchWarning()!==n.loss)return warnCardSwitch(n.owner,n.mode,n.recheckMode);
  checkingCardSwitch=true;
  return work(async()=>{
   try{await switchTo(n.owner,n.mode,n.recheckMode,n);}
   finally{checkingCardSwitch=false;}
  });
 }
 if(n.navigate){
  pendingSwitch=null;hideSwitch();
  if(!pending&&ownerKey()+'|manage'===n.origin&&sameOrganizerEdit(n))return n.navigate();
  return;
 }
 if(n.edit!=null&&(ownerKey()+'|manage'!==n.origin||!sameOrganizerEdit(n))){
  pendingSwitch=null;hideSwitch();if(bound)$('owner').value=bound.split('|')[0];
  tell('Редактор встречи изменился. Повторите переключение.');return;
 }
 const loss=attachmentSwitchWarning();if(loss&&loss!==n.loss){warnAttachmentSwitch(n,loss);return;}
 pendingSwitch=null;hideSwitch();return work(()=>switchTo(n.owner,n.mode,n.recheckMode,n));}
$('switchStay').onclick=()=>{
 const next=pendingSwitch;if(!next)return;
 pendingSwitch=null;hideSwitch();
 if(next.navigate)return;
 if(bound)$('owner').value=bound.split('|')[0];personalBrowser?.sync();tell('Переключение отменено. Черновик не изменён.');
 personalRecovery?.sync();
};
function chooseTab(mode){
 if(busy)return;
 cancelCardSwitch();
 if(tab()==='personal'&&personalBrowser?.cardDirty()){
  if(mode!=='personal')warnCardSwitch(ownerKey(),mode);
  return;
 }
 if(tab()==='manage'&&(mode==='manage'||guardOrganizerSwitch(ownerKey(),mode)))return;
 const loss=mode!==tab()&&attachmentSwitchWarning();
 if(loss){
  const owner=ownerKey()||(bound?bound.split('|')[0]:'');
  warnAttachmentSwitch({owner,mode},loss);return;
 }
 return work(()=>switchMode(mode));
}
$('tabPersonal').onclick=()=>chooseTab('personal');$('tabOrg').onclick=()=>chooseTab('manage');$('tabNew').onclick=()=>chooseTab('new');$('tabReply').onclick=()=>chooseTab('reply');
function allDayDate(el,label){const date=recDate(el.value);if(!date)throw Error('Недопустимая дата: '+label+'.');return date.toISOString();}
function personalOrderMessage(allDay,fallback){
 const field=$('pEnd');
 if(!field.min&&!field.max)return fallback;
 const min=personalBoundMillis(field.min,allDay),max=personalBoundMillis(field.max,allDay);
 const start=personalBoundMillis($('pStart').value,allDay);
 return min>max||max<=start?personalBoundOrderMessage:fallback;
}
function personalInput(){const subject=String($('pSubject').value||'').trim();if(!subject)throw Error('Укажите тему события.');const allDay=!!$('pAllDay').checked;let start,end;
 if(allDay){start=allDayDate($('pStart'),'начало');end=allDayDate($('pEnd'),'окончание');const span=Date.parse(end)-Date.parse(start);if(!(span>=86400000)||span%86400000!==0)throw Error(personalOrderMessage(allDay,'Дата окончания должна быть позже даты начала. Событие на весь день занимает целые дни.'));}
 else{start=localIso($('pStart'));end=localIso($('pEnd'));if(end<=start)throw Error(personalOrderMessage(allDay,'Окончание должно быть позже начала.'));}
 const reminder=reminderOf($('pReminder').value),categories=categoriesOf($('pCategories').value);
 const v={subject,body:$('pBody').value,location:$('pLocation').value,start,end,allDay,busy:$('pBusy').value,sensitivity:$('pSensitivity').value,categories};if(reminder!==undefined)v.reminder=reminder;return v;}
async function previewWork(form,button,build,valid=()=>true){
 const original=document.activeElement,key=ownerKey(),generation=reviewGeneration,previous=pending;
 const fromForm=form&&original&&(original===button||original.form===form||form.contains?.(original)||Array.from(form.elements||[]).includes(original));
 const keepsFocus=()=>{
  const active=document.activeElement;
  return !active||active===document.body||(form?active===original&&fromForm:active===button);
 };
 const current=()=>generation===reviewGeneration&&key===ownerKey()&&valid();
 let completed,canFocus=false;
 await work(async()=>{
  completed=await build(()=>{
   // Скрытие формы может само переместить фокус на body.
   canFocus=keepsFocus();
   return current()&&pending===previous;
  });
 });
 if(completed&&pending===completed&&current()&&!busy&&!$('review')?.hidden&&canFocus&&keepsFocus())
  $('reviewHeading')?.focus?.();
}
$('personalForm').onsubmit=e=>{
 e.preventDefault();if(writeWarning)return;if(!enabled()){tell('Сначала выберите рабочий ящик.');return;}
 if(!personalAttachments.ready())return;
 const {recurrence,error}=refreshPersonalRecurrence();
 if(error)return;
 // Как и у новой встречи, ошибки повтора показываем в самом блоке, не в нативной подсказке.
 for(const field of $('personalForm').elements||[]){
  if(field.closest?.('#'+pRecBlock)||($('pAllDay').checked&&personalDateFields.some(id=>field===$(id))))continue;
  if(field.reportValidity?.()===false)return;
 }
 return previewWork($('personalForm'),$('pPreview'),async current=>{
  const v=personalInput();if(recurrence)v.recurrence=recurrence;personalAttachments.addTo(v);
  $('pMessage').textContent='';const preview=await api.personalCreate($('owner').value,v);
  if(!current())return;
  review(preview);
  if(preview.kind==='personal'){
   if(recurrence)$('reviewText').textContent+='\n'+recurrenceSummary(recurrence,true)+recurrenceForecast(recurrence,preview.recurrenceDates);
   if(!appendAttachmentSummary(preview.attachments,v.attachments))return;
   personalAttachments.suspend();return preview;
  }
 });
};
$('newForm').onsubmit=e=>{
 e.preventDefault();if(writeWarning)return;if(!enabled()){tell('Сначала выберите рабочий ящик.');return;}
 if(!meetingAttachments.ready())return;
 const {recurrence,error}=refreshRecurrence();
 // Повтор проверяем сами, а для остальных полей сохраняем нативную проверку.
 for(const field of $('newForm').elements||[])if(!field.closest?.('#recurrenceBlock')&&field.reportValidity?.()===false)return;
 if(error)return;
 return previewWork($('newForm'),$('previewCreate'),async current=>{
  const allDay=meetingAllDay(),reminder=reminderOf($('reminder').value);
  const v={subject:$('subject').value,body:$('body').value,location:$('location').value,...(allDay?meetingDayRange():{start:localIso($('start')),end:localIso($('end'))}),required:addresses($('required').value),optional:addresses($('optional').value),resources:addresses($('resources').value),busy:$('busy').value,sensitivity:$('sensitivity').value,categories:categoriesOf($('categories').value),...(reminder===undefined?{}:{reminder})};
  if(allDay)v.allDay=true;
  if(recurrence)v.recurrence=recurrence;
  meetingAttachments.addTo(v);
  const roster=new Set();for(const a of [...v.required,...v.optional,...v.resources])roster.add(a.toLowerCase());if(roster.size>100){tell(`Участников и ресурсов: ${roster.size}. Проверка занятости и отправка принимают не больше 100 адресов, не считая организатора. Ничего не отправлено.`);return;}
  const guard=PlannerUI.guard(),manual=!guard&&PlannerUI.manual(),stale=PlannerUI.stale();
  if(allDay&&(guard||stale)){
   if(guard)PlannerUI.invalidate();
   $('plannerPanel').open=true;throw Error(allDayPlanConflict);
  }
  if(!guard&&stale)throw Error('Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».');
  try{
   const summary=recurrenceSummary(recurrence);
   const preview=guard?await api.plannedCreate($('owner').value,v,guard):await api.meetCreate($('owner').value,v);
   if(allDay&&(preview?.kind!=='create'||preview.allDay!==true||preview.start!==v.start||preview.end!==v.end))
    throw Error('Предпросмотр не подтвердил даты встречи на весь день. Повторите предпросмотр.');
   if(!current())return;
   review(preview,manual);
   if(preview.kind==='create'){
    const text=$('reviewText');text.textContent+='\n'+summary+recurrenceForecast(recurrence,preview.recurrenceDates);
    if(!appendAttachmentSummary(preview.attachments,v.attachments))return;
    meetingAttachments.suspend();return preview;
   }
  }catch(e){if(guard)PlannerUI.invalidate();throw e;}
 });
};
$('loadEvent').onclick=()=>work(async()=>{const key=ownerKey(),id=$('event').value;resetInfo();if(!id)throw Error('Выберите входящую встречу.');const s={kind:'calendar',id},info=await api.meetInspect(key,s);if(key===ownerKey()&&id===$('event').value)showInfo(info,s,key);});$('event').onchange=resetInfo;
$('refresh').onclick=()=>work(async()=>{
 const key=ownerKey(),gen=epoch,mark=switchMark;
 setListFreshness();if(!key)throw Error('Выберите ящик.');resetAttachments();
 const current=()=>key===ownerKey()&&gen===epoch&&mark===switchMark;
 let noPublication=false;
 try{await api.refresh(key);}catch(e){if(!current())return;if(e?.code!=='NoPublication')throw e;noPublication=true;}
 if(current())await loadList(noPublication);
});
$('cancel').onclick=()=>{const opener=occurrenceOpener,kind=pending?.kind;
 const reply=kind==='reply'&&!replyOpener?.button.disabled?replyOpener:null;
 resetReview();lock(false);
 if(opener){tellOccurrence('Ничего не отправлено.');opener.focus?.();}else tell('Ничего не отправлено.');
 if(kind==='create')$('previewCreate')?.focus?.();
 if(kind==='personal')$('pPreview')?.focus?.();
 if(reply?.live()&&!reply.button.disabled&&!reply.button.hidden)reply.button.focus?.();
};
$('send').onclick=()=>{const v=pending;if(!v||busy)return;
 if(writeWarning){tell(writeWarning);return;}
 pending=null;
 const occ=v.kind==='occurrence'||v.kind==='occCancel';
 const opener=occurrenceOpener,context=occurrenceContext;let refused=false,focusCurrent=null;
 // Записываем итог после возврата к форме: скрытая live-область его не объявит.
 let outcome;
 const report=occ?text=>{outcome=text;}:tell;
 const result=work(async()=>{try{const r=await api.meetConfirm(v.token);if(r!==null&&typeof r==='object'&&r.accepted===true){
 if(occ){await OrganizerUI.finish(v,r,report);return;}
 const recipients=Array.isArray(v.recipients)?v.recipients.filter(a=>typeof a==='string'&&a.trim()).join(', '):'';
 const organizer=v.kind==='reply'&&typeof v.organizer==='string'?v.organizer.trim():'';
 const audience=recipients||organizer||'адреса получателей неизвестны';
 const duplicateAudience=recipients||(v.recipients===undefined?organizer:'');
 const requested=v.kind==='create'||v.kind==='reply'
  ?(v.audience==='SendToNone'?' Письма не запрашивались.':duplicateAudience?' Запрошенное уведомление: '+duplicateAudience+'.':''):'';
 if(v.kind==='personal'){
 personalAttachments.clear();personalDrafts.delete(bound);const f=$('personalForm');if(f&&typeof f.reset==='function')f.reset();applyPersonalDraft();
 const verified=r.verified===true;
 const outcome=r.duplicate?'Повторная отправка не выполнялась. Для личного события приглашения не отправляются.':
  verified?'Событие создано в вашем календаре. Приглашения не отправлялись.':'Exchange принял запрос. Приглашения не отправлялись.';
 const readback=r.duplicate?(verified?' Первоначальный результат проверен чтением.':' Первоначальный результат чтением не подтверждён.'):(verified?' Изменение проверено чтением.':' Событие пока не подтверждено чтением. Проверьте календарь.');
 let reason='';
 if(!verified&&!r.duplicate&&typeof r.verificationReason==='string'&&r.verificationReason.trim()){
  reason=r.verificationReason==='PersonalLocationMismatch'?'Не удалось подтвердить место события.':
   r.verificationReason==='PersonalCategoriesMismatch'?'Не удалось подтвердить категории события.':
   r.verificationReason==='PersonalReminderMismatch'?'Не удалось подтвердить напоминание.':
   r.verificationReason==='AttachmentCountMismatch'?'Число файлов не совпало.':
   r.verificationReason==='AttachmentNameMismatch'?'Имена файлов не совпали.':
   r.verificationReason==='AttachmentSizeMismatch'?'Размер файлов не совпал.':'Вложения не удалось подтвердить.';
 }
 tell(outcome+readback+(reason?'\n'+reason:''));
 return;
}if(OrganizerUI.isAction(v.kind)){await OrganizerUI.finish(v,r);return;}if(v.kind==='create'){meetingAttachments.clear();$('newForm').reset();drafts.delete(bound);setMeetingTimes(defaultTimes());PlannerUI.resetOwner();restoreRecForm();}resetInfo();
 const readback=r.verified===true?'Изменение в календаре проверено.':'Изменение в календаре пока не подтверждено повторным чтением.';
 if(r.duplicate){
  const proposal=v.proposal?'Прежнее предложение другого времени было запросом; решение остаётся за организатором. ':'';
  tell('Повторная отправка не выполнялась. '+proposal+(r.verified===true?'Первоначальный результат проверен чтением.':'Первоначальный результат чтением не подтверждён.')+requested);return;
 }
 const proposal=v.proposal?'Exchange принял запрос на другое время вместе с ответом; решение остаётся за организатором. ':'';
 tell(proposal+'Exchange принял отправку. '+readback+' Запрошенное уведомление: '+audience+'.');}else{refused=occ;report('Результат отправки неизвестен. Повторная отправка не выполняется. Проверьте календарь и папку «Отправленные» в Exchange.');}}catch(e){
 refused=occ;
 if((v.kind==='change'||v.kind==='cancel')&&!v.proposal){
  const handled=singleReviews.get(v)?.(e);
  if(handled){$('reviewText').textContent='';await handled;return;}
 }
 if(occ&&isOccurrenceUncertain(e)){
  focusCurrent=context?.current;
  if(context)await refreshOccurrencePending(context);
  // Правки формы могут отменить обновление журнала, но не результат уже отправленного запроса.
  if(!context||context.sameOwner())report(occurrenceUncertainText);
  return;
 }
 if(v.kind==='create'||OrganizerUI.isAction(v.kind))PlannerUI.invalidate();if(OrganizerUI.isAction(v.kind)){OrganizerUI.reset();try{await OrganizerUI.list(null,!occ);}catch{}}throw e;
}finally{resetReview(v.kind);if(outcome!==undefined)tellOccurrence(outcome);}},occ?tellOccurrence:tell);
 return occ?result.then(()=>{
  if(refused&&(!focusCurrent||focusCurrent()))restoreOccurrenceFocus(opener);
 }):result;
};
async function init(){const seen=await api.inspect();knownDomains=seen&&seen.cfg&&Array.isArray(seen.cfg.domains)&&seen.cfg.domains.length?new Set(seen.cfg.domains.map(x=>String(x).toLowerCase())):null;applyWriteMode(seen);hasCalendars=seen.calendars.length>0;
 for(const c of seen.calendars){
  selectorMail.set(c.key,selectorMail.has(c.key)?null:c.mail);
  const o=document.createElement('option');o.value=c.key;o.textContent=c.mail;$('owner').append(o);
 }
 if(seen.calendars.length===1)$('owner').value=seen.calendars[0].key;
 const start=new Date();start.setHours(start.getHours()+1,0,0,0);$('start').value=formatLocal(start);$('end').value=formatLocal(new Date(start.getTime()+3600000));$('zone').textContent='Часовой пояс этого компьютера: '+Intl.DateTimeFormat().resolvedOptions().timeZone;
 if(location.hash.startsWith('#mail-')){$('tabOrg').hidden=true;fromMessage=true;$('owner').disabled=true;$('tabNew').hidden=true;$('tabPersonal').hidden=true;$('tabReply').hidden=true;$('picker').hidden=true;$('fromMail').hidden=false;const c=await browser.runtime.sendMessage({type:'exchange-mail-context',key:location.hash.slice(6)});if(!c||c.error)throw Error(c?.error||'Откройте письмо снова.');let d=null;try{d=await api.meetMail(c.account,c.header);}catch(e){
  // api.js сохраняет известные коды; прежний текст — запасной путь при отсутствии кода.
  // Это приглашение, а не предложение другого времени.
  if(isSeriesUnsupportedError(e))throw e;
  const p=await api.meetProposalMail(c.account,c.header);if(!p)throw e;$('owner').value=p.key;bound=p.key+'|manage';await switchMode('manage');review(p.view);return;}await switchMode('reply');$('owner').value=d.key;bound=d.key+'|reply';showInfo(d.info,d.source,d.key);}
 else if(location.hash.startsWith('#ctx-')){const c=await api.meetContext(location.hash.slice(5));if(!c||!seen.calendars.some(x=>x.key===c.key))throw Error('Выберите календарь или приглашение снова.');$('owner').value=c.key;if(c.kind==='manage'){fromMessage=true;for(const k of ['tabNew','tabPersonal','tabReply','tabOrg'])$(k).hidden=true;await switchMode('manage');$('orgEvent').value=c.id;await OrganizerUI.open();if(c.focus==='cancel'&&!$('orgCancelBox').hidden){$('orgCancelBox').open=true;$('orgReason').focus();}}else if(c.kind==='reply'){$('tabOrg').hidden=true;fromMessage=true;$('picker').hidden=true;$('tabNew').hidden=true;$('tabPersonal').hidden=true;$('tabReply').hidden=true;await switchMode('reply');const s={kind:'calendar',id:c.id};showInfo(await api.meetInspect(c.key,s),s,c.key);}else{await switchMode('new');if(c.start){setMeetingTimes([formatLocal(new Date(c.start)),formatLocal(new Date(c.start+3600000))]);PlannerUI.setEdit(null);}}}
 else{await switchMode('new');if(!seen.calendars.length)tell('Сначала подключите корпоративный календарь в настройках.');}}
function bindOccurrenceEntry(){
 // Выбор строки и отказ подтверждения скрывают orgDetail, но не форму экземпляра.
 const box=$('occBox');if(box?.parentElement&&box.parentElement===$('orgDetail'))$('orgPanel').append(box);
 for(const [id,kind] of [['occPreview','occurrence'],['occCancelPreview','occCancel']]){
  const b=$(id);if(b)b.onclick=async()=>{
   if(busy||pending||pendingSwitch?.owner&&pendingSwitch.owner!==ownerKey())return;
   const key=ownerKey(),origin=epoch,revision=reviewGeneration;
   const current=()=>key===ownerKey()&&origin===epoch&&revision===reviewGeneration&&!pendingSwitch;
   const keepsFocus=()=>{
    const active=document.activeElement;
    return !active||active===document.body||active===b;
   };
   let completed,canFocus=false;
   const result=work(async()=>{
    const preview=await previewListedOccurrence(kind);
    if(!preview||pending||!current()||!preview.context.current())return;
    // Скрытие полей само возвращает фокус на body.
    canFocus=keepsFocus();
    review(preview.v);
    occurrenceContext=preview.context;occurrenceOpener=b;completed=preview.v;
   },tellOccurrence),generation=occurrenceGeneration;
   await result;
   if(!current()||generation!==occurrenceGeneration||busy)return;
   if(!completed){if(!pending)restoreOccurrenceFocus(b);return;}
   if(pending===completed&&occurrenceContext?.current()&&!$('review').hidden&&canFocus&&keepsFocus())
    $('reviewHeading')?.focus?.();
  };
 }
}
RosterUI.bind();PlannerUI.bind();OrganizerUI.bind();bindOccurrenceEntry();$('allDay')?.addEventListener?.('change',changeMeetingDateMode);bindRecurrence();bindPersonalRecurrence();meetingAttachments.bind();personalAttachments.bind();{const po=$('proposeOn');if(po)po.onchange=syncComment;}if(!bound)bound=$('owner').value+'|'+tab();work(async()=>{await init();if(tab()==='new')refreshRecurrence();});
