/* Extension page. Neither loading a page nor selecting a meeting can send mail. */
'use strict';
const api=browser.ewsReader,$=id=>document.getElementById(id),label={accept:'Принять',tentative:'Предварительно принять',decline:'Отклонить'};
let source=null,fromMessage=false,pending=null,busy=false,epoch=0,drafts=new Map(),bound=null,pendingSwitch=null,knownDomains=null;
let writeWarning='',hasCalendars=false,switchMark=0;
function setWriteButton(button){
 if(!button)return;
 // Общий lock(false) не должен снова включить недоступные действия.
 if(writeWarning)button.dataset.unavailable='yes';else delete button.dataset.unavailable;
 button.disabled=busy||!!writeWarning;
 if(writeWarning)button.setAttribute?.('aria-disabled','true');else button.removeAttribute?.('aria-disabled');
}
function applyWriteMode(seen){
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
let occurrenceOpener=null;
function resetReview(){pending=null;occurrenceOpener=null;const review=$('review');if(review)review.hidden=true;const controls=$('controls');if(controls)controls.hidden=false;meetingAttachments.resume();personalAttachments.resume();setWriteButton($('send'));}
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
 if(!on&&pendingAttachmentFocus){
  const {view,button}=pendingAttachmentFocus;pendingAttachmentFocus=null;
  if(view.current()&&view.box.contains(button)&&keepsAttachmentFocus(view,button))button.focus();
 }
}
async function work(fn,report=tell){if(busy)return;lock(true);if(report!==tellOccurrence||!occurrenceStatus())tell('');if(report!==tell)report('');try{await fn();}catch(e){report(e.message||'Ошибка EWS');}finally{lock(false);}}
function dates(s,e){return new Date(s).toLocaleString()+' — '+new Date(e).toLocaleString();}
function invitationDateSummary(info,showTimedZone=false){
 if(info?.allDay!==true)return dates(info?.start,info?.end)+(showTimedZone?' ('+zoneName()+')':'');
 const start=String(info.start??'').slice(0,10),end=String(info.end??'').slice(0,10),last=recDate(end);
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
 if(v.kind==='reply')return invitationDateSummary(v,true);
 if(v.kind!=='create'||v.allDay!==true)return dates(v.start,v.end)+' ('+zoneName()+')';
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
function fields(){const o={};for(const k of fieldNames)o[k]=$(k).value;return o;}
function filled(f){return ['subject','body','location','required','optional','resources'].some(k=>String(f[k]||'').trim()!=='');}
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
 if(Number.isFinite(from)&&Number.isFinite(to)&&from<to)message.textContent='';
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
function personalFields(){const o={};for(const k of pText)o[k]=$(k).value;o.pAllDay=!!$('pAllDay').checked;o.pBusy=$('pBusy').value;o.pSensitivity=$('pSensitivity').value;return o;}
function personalFilled(f,dateValues=personalDateValues()){
 return f.pAllDay||pText.some(k=>String(f[k]||'').trim()!=='')||personalDefaultTimes.some((value,i)=>value!==dateValues[i]);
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
function saveDraft(){if(!bound)return;if(tab()==='personal'){savePersonalDraft();return;}const f=fields();if(tab()==='new'){f.recForm=recFormState();Object.assign(f,meetingDateState());}if(filled(f)||f.recForm?.values.recPattern||meetingDatesFilled(f))drafts.set(bound,f);else drafts.delete(bound);}
function defaultTimes(){const d=new Date();d.setHours(d.getHours()+1,0,0,0);return [formatLocal(d),formatLocal(new Date(d.getTime()+3600000))];}
function applyDraft(){if(bound&&bound.endsWith('|personal')){applyPersonalDraft();return;}const f=drafts.get(bound),t=defaultTimes();for(const k of ['subject','body','location','required','optional','resources','reminder','categories'])$(k).value=f?String(f[k]===undefined?'':f[k]):'';const s=f&&f.start?f.start:t[0],e=f&&f.end?f.end:t[1];$('start').value=s;$('end').value=e;$('busy').value=f&&f.busy?f.busy:'Busy';$('sensitivity').value=f&&f.sensitivity?f.sensitivity:'Normal';if(tab()==='new'){restoreMeetingDates(f);restoreRecForm(f?.recForm);}}
function hideSwitch(){$('switchNotice').hidden=true;$('switchText').textContent='';}
function warnSwitch(next,text,stayLabel){
 pendingSwitch=next;$('switchText').textContent=text;
 $('switchStay').setAttribute?.('aria-label',stayLabel);$('switchNotice').hidden=false;
}
async function switchTo(owner,mode,recheckMode=false){
 const previous=bound?.split('|')[0]||'';
 const mark=++switchMark;
 $('owner').value=owner;
 if(recheckMode&&hasCalendars&&owner&&owner!==previous){
  // Поздний ответ прежнего ящика не должен включить действия в уже выбранном новом.
  try{const seen=await api.inspect();if(mark===switchMark&&$('owner').value===owner)applyWriteMode(seen);}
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
 pendingSwitch=null;hideSwitch();saveDraft();if(previous!==owner)setListFreshness(false);const reply=mode==='reply',org=mode==='manage';$('newForm').hidden=mode!=='new';$('personalForm').hidden=mode!=='personal';$('replyPanel').hidden=!reply;$('orgPanel').hidden=!org;bound=owner+'|'+mode;const gen=++epoch;resetReview();resetInfo();PlannerUI.clearResults();OrganizerUI.reset();applyDraft();if(org)await OrganizerUI.list(()=>gen===epoch);else if(reply&&!fromMessage)await loadList();}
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
function isSeriesUnsupportedError(e){
 return e?.code==='SeriesUnsupported'||(e?.code===undefined&&e?.message==='Ответы на серии и отдельные экземпляры пока не поддерживаются.');
}
/* В списке организатора есть исходный ItemId, но нет SeriesId или RecurrenceId. Не выводим
   дату слота из видимого начала: исключение могло быть перенесено на другой день. */
async function previewListedOccurrence(kind){
 if(pending||$('orgPanel').hidden)return;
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
 const current=()=>key===ownerKey()&&id===select.value&&option===select.selectedOptions[0]&&option.dataset.start===recorded&&date===$('occDate').value&&!$('orgPanel').hidden;
 let items,unchanged;
 try{try{await api.refresh(key);}catch(e){if(e?.code!=='NoPublication')throw e;}unchanged=current();items=(await api.orgList(key))?.items;}
 catch{throw Error(mismatch);}
 if(!unchanged||!current()||!Array.isArray(items))throw Error(mismatch);
 const rows=items.filter(x=>x.id===id);
 if(rows.length!==1||rows[0].start!==recorded)throw Error(mismatch);
 // Ответ не содержит ItemId экземпляра: одинаковое начало в списке неоднозначно.
 if(items.some(x=>x.id!==id&&Date.parse(x.start)===start))throw Error('Несколько строк списка начинаются одновременно. Нельзя однозначно определить экземпляр. Ничего не отправлено.');
 // Контроллер сам разрешает исходный Id в мастер серии и сверяет слот по RecurrenceId.
 let v;
 try{v=kind==='occCancel'?await api.occCancelPreview(key,id,input):await api.occPreview(key,id,input);}
 catch(e){
  if(isOccurrenceUncertain(e)){tellOccurrence(occurrenceUncertainText);return;}
  throw Error('Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+(e.message||'Ошибка EWS'));
 }
 if(!current()||v?.kind!==kind||v.date!==date||v.audience!==audience||!v.token||Date.parse(v.old?.start)!==start)throw Error(mismatch);
 review(v);
}
function reviewOccurrence(v){
 const cancel=v.kind==='occCancel',lines=[cancel?'Отмена только этого экземпляра серии':'Изменение только этого экземпляра серии',`Ящик организатора: ${v.owner}`,`Тема: ${v.subject}`,`Экземпляр: ${v.date} (номер ${v.index} в серии)`];
 lines.push(`${cancel?'Время':'Было'}: ${dates(v.old.start,v.old.end)}`);
 if(!cancel)lines.push(`Будет: ${dates(v.start,v.end)}`);
 lines.push(v.notify?'Письма: '+(v.recipients.join(', ')||'—'):'Письма: не отправляются (явно выбрано «никому»).');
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
function review(v,manual){
 clearCurrentAttachmentSave();
 if(v.kind==='occurrence'||v.kind==='occCancel'){reviewOccurrence(v);pending=v;return;}
 pending=v;
 if(v.kind==='personal'){const r=v.reminder,rem=!r||r.set===false?'Без напоминания':'Напоминание: '+(typeof r==='number'?r:r.minutes)+' мин до начала',cats=Array.isArray(v.categories)?v.categories:[];$('reviewText').textContent=`Ящик: ${v.owner}\nЛичное событие в своём календаре\nПриглашения не отправляются: участников нет.\nТема: ${v.subject}\n`+(v.allDay?personalAllDaySummary(v):dates(v.start,v.end)+' ('+zoneName()+')')+(v.location?'\nМесто: '+v.location:'')+'\n'+rem+'\nЗанятость: '+(busyLabel[v.busy]||v.busy)+'\nДоступ: '+(sensLabel[v.sensitivity]||v.sensitivity)+(cats.length?'\nКатегории: '+cats.join(', '):'')+(v.body&&String(v.body).trim()?'\nОписание: '+(String(v.body).length>200?String(v.body).slice(0,200)+'…':String(v.body)):'');$('send').textContent='Создать событие';$('controls').hidden=true;$('review').hidden=false;return;}
 if(OrganizerUI.isAction(v.kind)){OrganizerUI.review(v);return;}$('reviewText').textContent=`Ящик отправителя: ${v.owner}\n${v.kind==='reply'?'Ответ: '+label[v.action]:'Новая встреча'}\nТема: ${v.subject}\n${meetingTimeSummary(v)}`+(v.location?'\nМесто: '+v.location:'')+(v.required?'\nОбязательные: '+(v.required.join(', ')||'—'):'')+(v.optional?'\nНеобязательные: '+(v.optional.join(', ')||'—'):'')+(v.required===undefined&&v.optional===undefined&&v.recipients?'\nПолучатели: '+v.recipients.join(', '):'')+externalNote(v)+(v.resources?.length?'\nРесурсы: '+v.resources.join(', ')+' (включены в запрос)':'')+(v.reminder!==undefined?'\nНапоминание: '+v.reminder+' мин до начала':'')+(v.busy?'\nЗанятость: '+(busyLabel[v.busy]||v.busy):'')+(v.sensitivity?'\nДоступ: '+(sensLabel[v.sensitivity]||v.sensitivity):'')+(v.categories?.length?'\nКатегории: '+v.categories.join(', '):'')+(v.body&&String(v.body).trim()?'\nОписание: '+(String(v.body).length>200?String(v.body).slice(0,200)+'…':String(v.body)):'')+(v.proposal?'\nПредложу другое время: '+dates(v.proposal.start,v.proposal.end)+' (решает организатор; этот ответ тоже уйдёт)':'')+(v.note?'\nКомментарий к ответу: '+v.note:'')+(v.optionalConflicts?.length?'\nНеобязательным участникам время может не подойти: '+v.optionalConflicts.join(', '):'')+(manual?'\nВремя выбрано вручную без проверки занятости.':'');$('send').textContent=v.kind==='create'?'Отправить приглашение':'Отправить ответ';$('controls').hidden=true;$('review').hidden=false;}
function resetInfo(){resetAttachments();$('details').textContent='';$('verbs')?.replaceChildren();source=null;resetProposal();}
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
   return work(async()=>{const r=replyArgs();review(await api.meetReply(key,s,action,r[0],r[1]));});
  };verbs.append(b);
 }}showProposal(info);showAttachments(info.attachments,s);}
let listNote=null;
function setListFreshness(localCopy){
 if(!listNote&&localCopy){
  const picker=$('picker');if(!picker?.after)return;
  listNote=document.createElement('p');listNote.id='meetingListFreshness';listNote.setAttribute('role','status');picker.after(listNote);
 }
 if(listNote){listNote.hidden=!localCopy;listNote.textContent=localCopy?'Список из локальной копии: новых данных нет':'';}
}
async function loadList(localCopy=false){const key=$('owner').value;resetInfo();$('event').replaceChildren();if(!key)return;const gen=++epoch,items=await api.meetList(key);if(gen!==epoch||key!==$('owner').value)return;for(const x of items){const o=document.createElement('option');o.value=x.id;o.textContent=new Date(x.start).toLocaleDateString()+' — '+x.title+' ('+x.organizer+')';$('event').append(o);}if(!items.length)tell('В выбранном календаре нет входящих встреч. Можно также открыть письмо-приглашение и нажать «Ответить через Exchange».');setListFreshness(localCopy);}
function warnAttachmentSwitch(next,loss){
 const prev=bound?.split('|')[0]||'';
 const text=next.recheckMode?'В черновике есть неотправленные данные для «'+prev+'». Переключение сохранит черновик только в памяти этой страницы.':'Сменить вкладку? Остальной черновик останется в памяти этой страницы.';
 warnSwitch({...next,loss},text+loss,next.recheckMode?'Остаться в текущем почтовом ящике':'Остаться на текущей вкладке');
}
$('owner').onchange=()=>{const next=ownerKey(),prev=bound?bound.split('|')[0]:'';
 if(!next){$('owner').value=prev;return;}
 if(prev&&next!==prev&&hasDraft()){
  $('owner').value=prev;const mode=tab();
  warnAttachmentSwitch({owner:next,mode,recheckMode:true},attachmentSwitchWarning());return;
 }
 return work(()=>switchTo(next,tab(),true));};
$('switchConfirm').onclick=()=>{const n=pendingSwitch;if(!n||busy)return;
 const loss=attachmentSwitchWarning();if(loss&&loss!==n.loss){warnAttachmentSwitch(n,loss);return;}
 pendingSwitch=null;hideSwitch();return work(()=>switchTo(n.owner,n.mode,n.recheckMode));};
$('switchStay').onclick=()=>{pendingSwitch=null;hideSwitch();if(bound)$('owner').value=bound.split('|')[0];tell('Переключение отменено. Черновик не изменён.');};
function chooseTab(mode){
 if(busy)return;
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
 return work(async()=>{
  const v=personalInput();if(recurrence)v.recurrence=recurrence;personalAttachments.addTo(v);
  $('pMessage').textContent='';const preview=await api.personalCreate($('owner').value,v);review(preview);
  if(preview.kind==='personal'){
   if(recurrence)$('reviewText').textContent+='\n'+recurrenceSummary(recurrence,true);
   if(appendAttachmentSummary(preview.attachments,v.attachments))personalAttachments.suspend();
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
 return work(async()=>{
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
   review(preview,manual);
   if(preview.kind==='create'){
    const text=$('reviewText');text.textContent+='\n'+summary;
    if(appendAttachmentSummary(preview.attachments,v.attachments))meetingAttachments.suspend();
   }
  }catch(e){if(guard)PlannerUI.invalidate();throw e;}
 });
};
$('loadEvent').onclick=()=>work(async()=>{const key=ownerKey(),id=$('event').value;resetInfo();if(!id)throw Error('Выберите входящую встречу.');const s={kind:'calendar',id},info=await api.meetInspect(key,s);if(key===ownerKey()&&id===$('event').value)showInfo(info,s,key);});$('event').onchange=resetInfo;
$('refresh').onclick=()=>work(async()=>{
 setListFreshness(false);if(!$('owner').value)throw Error('Выберите ящик.');resetAttachments();
 let localCopy=false;
 await api.refresh($('owner').value).catch(e=>{if(e?.code!=='NoPublication')throw e;localCopy=true;});
 await loadList(localCopy);
});
$('cancel').onclick=()=>{const opener=occurrenceOpener;resetReview();lock(false);
 if(opener){tellOccurrence('Ничего не отправлено.');opener.focus?.();}else tell('Ничего не отправлено.');
};
$('send').onclick=()=>{const v=pending;if(!v||busy)return;
 if(writeWarning){tell(writeWarning);return;}
 pending=null;
 const occ=v.kind==='occurrence'||v.kind==='occCancel';
 const opener=occurrenceOpener;let refused=false;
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
  reason=r.verificationReason==='AttachmentCountMismatch'?'Число файлов не совпало.':
   r.verificationReason==='AttachmentNameMismatch'?'Имена файлов не совпали.':
   r.verificationReason==='AttachmentSizeMismatch'?'Размер файлов не совпал.':'Вложения не удалось подтвердить.';
 }
 tell(outcome+readback+(reason?'\n'+reason:''));
 return;
}if(OrganizerUI.isAction(v.kind)){await OrganizerUI.finish(v,r);return;}if(v.kind==='create'){meetingAttachments.clear();$('newForm').reset();drafts.delete(bound);PlannerUI.resetOwner();const [start,end]=defaultTimes();$('start').value=start;$('end').value=end;restoreRecForm();}resetInfo();
 const readback=r.verified===true?'Изменение в календаре проверено.':'Изменение в календаре пока не подтверждено повторным чтением.';
 if(r.duplicate){
  const proposal=v.proposal?'Прежнее предложение другого времени было запросом; решение остаётся за организатором. ':'';
  tell('Повторная отправка не выполнялась. '+proposal+(r.verified===true?'Первоначальный результат проверен чтением.':'Первоначальный результат чтением не подтверждён.')+requested);return;
 }
 const proposal=v.proposal?'Exchange принял запрос на другое время вместе с ответом; решение остаётся за организатором. ':'';
 tell(proposal+'Exchange принял отправку. '+readback+' Запрошенное уведомление: '+audience+'.');}else{refused=occ;report('Результат отправки неизвестен. Повторная отправка не выполняется. Проверьте календарь и папку «Отправленные» в Exchange.');}}catch(e){
 refused=occ;
 if(occ&&isOccurrenceUncertain(e)){report(occurrenceUncertainText);return;}
 if(v.kind==='create'||OrganizerUI.isAction(v.kind))PlannerUI.invalidate();if(OrganizerUI.isAction(v.kind)){OrganizerUI.reset();try{await OrganizerUI.list(null,!occ);}catch{}}throw e;
}finally{resetReview();if(outcome!==undefined)tellOccurrence(outcome);}},occ?tellOccurrence:tell);
 return occ?result.then(()=>{if(refused)restoreOccurrenceFocus(opener);}):result;
};
async function init(){const seen=await api.inspect();knownDomains=seen&&seen.cfg&&Array.isArray(seen.cfg.domains)&&seen.cfg.domains.length?new Set(seen.cfg.domains.map(x=>String(x).toLowerCase())):null;applyWriteMode(seen);hasCalendars=seen.calendars.length>0;for(const c of seen.calendars){const o=document.createElement('option');o.value=c.key;o.textContent=c.mail;$('owner').append(o);}if(seen.calendars.length===1)$('owner').value=seen.calendars[0].key;
 const start=new Date();start.setHours(start.getHours()+1,0,0,0);$('start').value=formatLocal(start);$('end').value=formatLocal(new Date(start.getTime()+3600000));$('zone').textContent='Часовой пояс этого компьютера: '+Intl.DateTimeFormat().resolvedOptions().timeZone;
 if(location.hash.startsWith('#mail-')){$('tabOrg').hidden=true;fromMessage=true;$('owner').disabled=true;$('tabNew').hidden=true;$('tabPersonal').hidden=true;$('tabReply').hidden=true;$('picker').hidden=true;$('fromMail').hidden=false;const c=await browser.runtime.sendMessage({type:'exchange-mail-context',key:location.hash.slice(6)});if(!c||c.error)throw Error(c?.error||'Откройте письмо снова.');let d=null;try{d=await api.meetMail(c.account,c.header);}catch(e){
  // api.js сохраняет известные коды; прежний текст — запасной путь при отсутствии кода.
  // Это приглашение, а не предложение другого времени.
  if(isSeriesUnsupportedError(e))throw e;
  const p=await api.meetProposalMail(c.account,c.header);if(!p)throw e;$('owner').value=p.key;bound=p.key+'|manage';await switchMode('manage');review(p.view);return;}await switchMode('reply');$('owner').value=d.key;bound=d.key+'|reply';showInfo(d.info,d.source,d.key);}
 else if(location.hash.startsWith('#ctx-')){const c=await api.meetContext(location.hash.slice(5));if(!c||!seen.calendars.some(x=>x.key===c.key))throw Error('Выберите календарь или приглашение снова.');$('owner').value=c.key;if(c.kind==='manage'){fromMessage=true;for(const k of ['tabNew','tabPersonal','tabReply','tabOrg'])$(k).hidden=true;await switchMode('manage');$('orgEvent').value=c.id;await OrganizerUI.open();if(c.focus==='cancel'&&!$('orgCancelBox').hidden){$('orgCancelBox').open=true;$('orgReason').focus();}}else if(c.kind==='reply'){$('tabOrg').hidden=true;fromMessage=true;$('picker').hidden=true;$('tabNew').hidden=true;$('tabPersonal').hidden=true;$('tabReply').hidden=true;await switchMode('reply');const s={kind:'calendar',id:c.id};showInfo(await api.meetInspect(c.key,s),s,c.key);}else{await switchMode('new');if(c.start){$('start').value=formatLocal(new Date(c.start));$('end').value=formatLocal(new Date(c.start+3600000));PlannerUI.setEdit(null);}}}
 else{await switchMode('new');if(!seen.calendars.length)tell('Сначала подключите корпоративный календарь в настройках.');}}
function bindOccurrenceEntry(){
 // Выбор строки и отказ подтверждения скрывают orgDetail, но не форму экземпляра.
 const box=$('occBox');if(box?.parentElement&&box.parentElement===$('orgDetail'))$('orgPanel').append(box);
 for(const [id,kind] of [['occPreview','occurrence'],['occCancelPreview','occCancel']]){
  const b=$(id);if(b)b.onclick=async()=>{
   if(busy||pending)return;
   await work(()=>previewListedOccurrence(kind),tellOccurrence);
   if(pending?.kind===kind){occurrenceOpener=b;$('send').focus?.();}
   else restoreOccurrenceFocus(b);
  };
 }
}
RosterUI.bind();PlannerUI.bind();OrganizerUI.bind();bindOccurrenceEntry();$('allDay')?.addEventListener?.('change',changeMeetingDateMode);bindRecurrence();bindPersonalRecurrence();meetingAttachments.bind();personalAttachments.bind();{const po=$('proposeOn');if(po)po.onchange=syncComment;}if(!bound)bound=$('owner').value+'|'+tab();work(async()=>{await init();if(tab()==='new')refreshRecurrence();});
