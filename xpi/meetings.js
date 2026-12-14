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
 }
 writeWarning=typeof seen?.writeWarning==='string'?seen.writeWarning:'';
 const notice=$('writeWarning');if(notice){notice.textContent=writeWarning;notice.hidden=!writeWarning;}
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
 busy=on;$('owner').disabled=on||fromMessage||!!pending;for(const e of document.querySelectorAll('button'))e.disabled=on||e.dataset.unavailable==='yes';for(const e of document.querySelectorAll('#controls input,#controls select,#controls textarea'))e.disabled=on;
 syncMeetingDates();
 syncMeetingRecurrenceDisabled();
 syncPersonalRecurrenceDisabled();
 personalBrowser?.sync();
 if(!on&&pendingAttachmentFocus){
  const {view,button}=pendingAttachmentFocus;pendingAttachmentFocus=null;
  if(view.current()&&view.box.contains(button)&&keepsAttachmentFocus(view,button))button.focus();
 }
}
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
 if(!['Daily','Weekly','AbsoluteMonthly'].includes(type))throw Error('Выберите тип повтора.');
 const recurrence={type,interval:recNumber(prefix+'Interval',999,'Интервал повтора')};
 if(type==='Weekly'){
  recurrence.days=recDayKeys.filter(day=>$(prefix+day)?.checked);
  if(!recurrence.days.length)throw Error('Выберите хотя бы один день недели.');
 }else if(type==='AbsoluteMonthly')recurrence.dayOfMonth=recNumber(prefix+'DayOfMonth',31,'Число месяца');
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
function recurrenceSummary(recurrence,personal=false){
 if(!recurrence)return 'Повтор: нет';
 const {type,interval,days,dayOfMonth,range}=recurrence;
 const period=type==='Daily'?'дн.':type==='Weekly'?'нед.':'мес.';
 const pattern=type==='Daily'?'ежедневно':type==='Weekly'?'еженедельно':'ежемесячно';
 const detail=type==='Weekly'?' — '+days.map(day=>recDays[day]).join(', '):type==='AbsoluteMonthly'?` — ${dayOfMonth}-го числа`:'';
 const ending=range.kind==='count'?`число ${personal?'событий':'встреч'}: ${range.count}`:range.kind==='date'?`до ${range.end.split('-').reverse().join('.')} включительно`:'без окончания';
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
function bindPersonalBrowser(){
 const panel=$('pBrowse'),list=$('pList'),select=$('pCandidate'),open=$('pOpen'),status=$('pBrowseStatus'),detail=$('pDetail');
 const pSearch=$('pSearch'),count=$('pCount'),coverage=$('pCoverage');
 if(!panel||!list||!select||!open||!status||!detail||!pSearch||!count||!coverage)return;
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
 function exchangeInstant(instant,zone){
  if(!zone?.id)return 'зона не указана';
  const {id,timeZone}=zone,unknown=`неизвестная зона (${id})`;
  if(typeof timeZone!=='string'||!timeZone)return unknown;
  try{
   const format=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'longOffset'});
   const p=Object.fromEntries(format.formatToParts(instant).map(({type,value})=>[type,value]));
   const offset=p.timeZoneName==='GMT'?'UTC+00:00':p.timeZoneName.replace(/^GMT/,'UTC');
   return `${p.day}.${p.month}.${p.year.padStart(4,'0')} ${p.hour}:${p.minute}:${p.second} ${offset} (${id})`;
  }catch{return unknown;}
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
  const disabled=busy||pendingSwitch!==null||!!pending||panel.hidden||!ownerKey()||bound!==ownerKey()+'|personal';
  list.disabled=disabled||loading;
  pSearch.disabled=disabled||!source.size;
  select.disabled=disabled||!intervals.size;
  open.disabled=disabled||loading||!intervals.has(select.value);
 }
 function clear(all=true){
  generation++;loading=false;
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
 function applyFilter(event){
  if(pSearch.disabled||event?.isComposing)return;
  clear(false);render();
 }
 pSearch.oninput=applyFilter;
 pSearch.addEventListener?.('compositionend',()=>applyFilter());
 pSearch.onkeydown=event=>{
  if(event.key!=='Escape'||event.isComposing||pSearch.disabled)return;
  event.preventDefault();pSearch.value='';applyFilter();
 };
 async function read(listing){
  sync();if((listing?list:open).disabled)return;
  const key=ownerKey(),id=select.value;
  clear(listing);loading=true;sync();
  const mark=generation,current=()=>mark===generation&&key===ownerKey()&&bound===key+'|personal'&&!pendingSwitch&&tab()==='personal'&&(listing||select.value===id);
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
    const labelOf=(labels,value)=>Object.hasOwn(labels,value)?labels[value]:'нет данных';
    const when=checked.allDay?checked.label:`Время: ${checked.label}`+
     ` · Начало в Exchange: ${exchangeInstant(checked.start,v.startZone)}`+
     ` · Конец в Exchange: ${exchangeInstant(checked.end,v.endZone)}`;
    const categories=v.categories===undefined?'нет данных':v.categories.length?v.categories.join(', '):'нет';
    let reminder='нет данных';
    if(v.reminderSet===false)reminder='выключено';
    if(v.reminderSet===true){
     reminder=v.reminderMinutes===0?'в момент начала':v.reminderMinutes>0?`за ${v.reminderMinutes} мин`:'включено (интервал неизвестен)';
    }
    detail.textContent=`Ящик: ${v.owner} · Тема: ${v.subject||'Без темы'} · ${when} · Место: ${v.location||'—'} · Занятость: ${labelOf(busyLabel,v.busy)} · Конфиденциальность: ${labelOf(sensLabel,v.sensitivity)} · Категории: ${categories} · Напоминание: ${reminder}`;
    const files=v.attachmentInfo?.files.map(({name,size})=>`${name} (${size} байт)`);
    if(v.attachmentInfo?.partial)files.push('список неполный');
    detail.textContent+=' · Вложения: '+(files?files.join(', ')||'нет':'нет данных');
    if(typeof v.description==='string')detail.textContent+=`\nОписание: ${v.description||'нет'}`;
    detail.hidden=false;status.textContent='Личное событие проверено по данным Exchange. Только просмотр.';
   }
  }catch{
   if(!current())return;
   clear(listing);
   status.textContent=listing?'Не удалось прочитать список из кэша.':'Не удалось подтвердить личное событие в Exchange.';
  }finally{if(mark===generation){loading=false;sync();}}
 }
 list.onclick=()=>read(true);open.onclick=()=>read(false);select.onchange=()=>clear(false);
 return {clear,sync};
}
const personalBrowser=bindPersonalBrowser();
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
function warnSwitch(next,text,stayLabel){
 pendingSwitch=next;$('switchText').textContent=text;
 $('switchConfirm').onclick=()=>confirmSwitch(next);
 $('switchConfirm').textContent=next.navigate?'Отбросить изменения и '+next.action:
  next.edit!=null?'Отбросить изменения и переключиться':'Переключить и сохранить черновик';
 personalBrowser?.clear();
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
async function switchTo(owner,mode,recheckMode=false,confirmed){
 personalBrowser?.clear();
 setListFreshness();
 const previous=bound?.split('|')[0]||'';
 const mark=++switchMark;
 $('owner').value=owner;
 if(recheckMode&&hasCalendars&&owner&&owner!==previous){
  // Поздний ответ прежнего ящика не должен включить действия в уже выбранном новом.
  try{
   const seen=await api.inspect();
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
  catch(e){if(mark!==switchMark)return;if($('owner').value===owner)$('owner').value=previous;throw e;}
 }
 // Более позднее переключение уже началось: этот вызов не должен трогать bound и формы.
 if(mark!==switchMark)return;
 if($('owner').value!==owner){$('owner').value=previous;return;}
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
};
function chooseTab(mode){
 if(busy)return;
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
   if(recurrence)$('reviewText').textContent+='\n'+recurrenceSummary(recurrence,true);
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
    const text=$('reviewText');text.textContent+='\n'+summary;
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
