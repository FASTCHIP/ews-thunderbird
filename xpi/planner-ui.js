/* Local UI; only the existing confirm button may send an invitation. */
var PlannerUI=(()=>{
 'use strict';const role={Organizer:'Организатор',Required:'Обязательный',Optional:'Необязательный',Resource:'Ресурс',Room:'Переговорная'},names=['Свободно','Предварительно','Занято','Нет на месте','Нет данных'],mark=['—','?','×','↗','…'];const knownRooms=new Set();let pick=null,last=null,generation=0,editContext=null,stale=false,manual=false;
 function showGate(){if($('planTimeGate'))$('planTimeGate').hidden=!(stale&&!editContext);}
 function node(tag,value){const e=document.createElement(tag);if(value!==undefined)e.textContent=value;return e;}
 function focusUnclaimed(){return !!document.body&&(!document.activeElement||document.activeElement===document.body);}
 const previewHandlers=new WeakSet();
 function bindPreview(control,event,opener=control){
  const preview=control?.[event];if(typeof preview!=='function'||previewHandlers.has(preview))return;
  const wrapped=async function(e){
   if(!pick||(!editContext&&$('allDay')?.checked))return preview.call(this,e);
   const label=$('planSelection'),text=label.textContent,gen=generation,ctx=editContext,key=$('owner').value;
   const times=inputTimes().map(el=>el.value),origin=document.activeElement;
   await preview.call(this,e);
   // Отказ предпросмотра отзывает проверку, но время остаётся в полях черновика.
   if(generation!==gen+1||pick||ctx!==editContext||key!==$('owner').value||$('review')?.hidden===false||inputTimes().some((el,i)=>el.value!==times[i]))return;
   label.textContent=text;label.hidden=false;
   if(origin&&origin!==document.body&&focusUnclaimed()){
    (origin.isConnected&&!origin.disabled?origin:opener)?.focus?.({preventScroll:true});
   }
  };
  previewHandlers.add(wrapped);control[event]=wrapped;
 }
 function refreshPreviewBinding(e){
  // Перехват обновляет обёртку до запуска свойства onsubmit/onclick самим браузером.
  if(e.type==='submit'){
   const form=$('newForm');if(e.target===form)bindPreview(form,'onsubmit',$('previewCreate'));
  }else if(editContext){
   const button=$('orgChange');if(button?.contains(e.target))bindPreview(button,'onclick');
  }
 }
 function button(text,cb,slot=false){const b=node('button',text);b.type='button';b.addEventListener('click',slot?async()=>{
  const focused=document.activeElement===b;
  await work(cb);
  if(focused&&b.isConnected&&focusUnclaimed())b.focus({preventScroll:true});
 }:()=>work(cb));return b;}
 const owner=()=>{const v=$('owner').value;if(!v)throw Error('Сначала выберите рабочий ящик.');return v;};
 let nearestHost,rendered;
 function hideSelection(){const label=$('planSelection');label.hidden=true;label.textContent='';}
 function clearRenderedPlan(){rendered=null;$('planLegend').hidden=true;$('timeline').replaceChildren();$('timeline').tabIndex=0;$('planChoices').replaceChildren();nearestHost?.replaceChildren();}
 function clearPlan(mark=true,keepResults=false,keepManual=false){
  if(!keepManual)manual=false;
  if(editContext&&pick)RosterUI.stalePick();else if(mark===true&&pick)stale=true;
  if(pick)manual=false;
  if(keepResults&&pick){
   for(const cell of $('timeline').querySelectorAll('[data-slot]'))cell.classList.toggle('picked',false);
   for(const host of [$('timeline'),$('planChoices')])for(const b of host.querySelectorAll('button[data-index]'))b.setAttribute('aria-pressed','false');
  }
  pick=null;last=null;generation++;$('planMessage').textContent=mark===true&&stale&&!editContext?'Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».':'';showGate();hideSelection();
  $('planHoursRows')?.replaceChildren();
  if(!keepResults)clearRenderedPlan();
 }
 let directoryGeneration=0,editOwner;
 const directorySource=()=>$('directorySourceContacts').checked?'contacts':'directory';
 function clearDirectory(){directoryGeneration++;$('directoryHits').replaceChildren();$('directoryMessage').textContent='';}
 function editOwnerChanged(){
  const key=$('owner').value;
  if(!editContext||key===editOwner)return;
  editOwner=key;clearPlan();clearDirectory();
 }
 function clearResults(){clearPlan();setEdit(null);$('roomHits').replaceChildren();$('roomMessage').textContent='';$('roomGroup').replaceChildren();}
 function resetOwner(){knownRooms.clear();clearResults();stale=false;showGate();$('directoryQuery').value='';$('resources').value='';}
 function addAddress(field,email,name){if(editContext){RosterUI.add(field,email,name,field==='resources');return;}const current=['required','optional','resources'].flatMap(k=>addresses($(k).value)).map(v=>v.toLowerCase());const mail=$('owner').selectedOptions[0]?.textContent?.toLowerCase();if(current.includes(email.toLowerCase())||mail===email.toLowerCase())throw Error('Этот адрес уже указан либо принадлежит организатору.');$(field).value=[...addresses($(field).value),email].join(', ');if(field==='resources'){knownRooms.add(email.toLowerCase());if(!$('location').value.trim())$('location').value=name;}clearPlan(true);tell('Добавлено в черновик: '+email+'. Приглашение не отправлено.');}
 function directory(){return work(async()=>{
  const key=owner(),q=$('directoryQuery').value,source=directorySource();
  clearDirectory();const gen=directoryGeneration;
  const current=()=>gen===directoryGeneration&&key===$('owner').value&&source===directorySource();
  const message=$('directoryMessage'),name=source==='contacts'?'Мои контакты Exchange':'Корпоративный справочник';
  message.textContent='Поиск…';
  try{
   const r=await api.directorySearch(key,q,source);
   if(!current())return;
   for(const c of r.items){
    const li=node('li'),txt=node('span',`${c.name} — ${c.email}${c.department?' · '+c.department:''}${c.job?' · '+c.job:''}${c.kind==='group'?' · список рассылки':''}`);
    li.dataset.email=c.email;li.append(txt);
    for(const [field,title] of [['required','Обязательный'],['optional','Необязательный']]){
     const b=button(title,async()=>addAddress(field,c.email,c.name));b.dataset.add=field;
     if(c.email===$('owner').selectedOptions[0]?.textContent)b.dataset.unavailable='yes';li.append(b);
    }
    $('directoryHits').append(li);
   }
   message.textContent=r.items.length?`${name}: ${r.items.length} совпадений.`:`${name}: подходящих SMTP-адресов не найдено.`;
   if(!r.complete)message.textContent+=' Список неполный — уточните имя или адрес.';
   if(r.omitted)message.textContent+=' Записи без проверенного SMTP-адреса пропущены.';
  }catch(e){if(!current())return;message.textContent='Не удалось прочитать адресную книгу.';throw e;}
 });}
 async function lists(){const k=owner();$('roomGroup').replaceChildren();$('roomHits').replaceChildren();$('roomMessage').textContent='';const r=await api.roomLists(k);for(const g of r.items){const o=node('option',g.name+' — '+g.email);o.value=g.email;$('roomGroup').append(o);}$('roomMessage').textContent=r.items.length?`Групп: ${r.items.length}. Выберите группу.`:'Exchange не опубликовал группы переговорных. Можно указать известный адрес ресурса вручную.';if(!r.complete)$('roomMessage').textContent+=' Список ограничен первыми 200 группами.';}
 async function rooms(){const k=owner(),g=$('roomGroup').value;$('roomHits').replaceChildren();$('roomMessage').textContent='';if(!g)throw Error('Сначала загрузите и выберите группу переговорных.');const r=await api.roomSearch(k,g);for(const c of r.items){const li=node('li');li.dataset.email=c.email;const b=button('Добавить переговорную',async()=>addAddress('resources',c.email,c.name));li.append(node('span',`${c.name} — ${c.email}`),b);$('roomHits').append(li);}$('roomMessage').textContent=r.items.length?`Переговорных: ${r.items.length}.`:'В группе нет переговорных с SMTP-адресом.';if(!r.complete)$('roomMessage').textContent+=' Показаны первые 200.';}
 const clock=d=>new Date(d).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});function wallState(wall,ms,fmt){if(typeof wall!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(wall)||!Number.isFinite(ms))return 'invalid';if(fmt(new Date(ms))!==wall)return 'invalid';for(const d of [1800000,3600000,7200000])for(const s of [-1,1])if(fmt(new Date(ms+s*d))===wall)return 'ambiguous';return 'ok';}
 function localTime(v){const d=new Date(v);if(!v||!Number.isFinite(d.getTime())||formatLocal(d)!==v)throw Error('Недопустимое местное время. Проверьте дату и время перехода часов.');if(wallState(v,d.getTime(),formatLocal)==='ambiguous')throw Error('Это местное время встречается дважды при переводе часов. Укажите время до или после повторяющегося часа — иначе встреча может попасть на час раньше или позже.');return d.toISOString();}
 function zoneNote(start,end,timeZone){
  if(!Number.isFinite(start)||!Number.isFinite(end))throw new RangeError('Границы интервала должны быть числовыми отметками времени.');
  if(typeof timeZone!=='string'||!timeZone.trim())throw new RangeError('Укажите часовой пояс.');
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone,timeZoneName:'shortOffset'});
  const offset=ms=>fmt.formatToParts(ms).find(p=>p.type==='timeZoneName').value;
  const label=value=>{
   if(value==='GMT')return 'UTC+00:00';
   const [,sign,hours,minutes='00']=/^GMT([+-])(\d{1,2})(?::(\d{2})(?::\d{2})?)?$/.exec(value);
   return `UTC${sign==='-'?'−':'+'}${hours.padStart(2,'0')}:${minutes}`;
  };
  const first=offset(start),last=offset(end),from=label(first);
  return first===last?from:`${from} → ${label(last)} · В интервале переход на летнее/зимнее время`;
 }
 function rosterCount(key,p){const set=new Set();const add=v=>{const s=String(v==null?'':v).trim();if(s)set.add(s.toLowerCase());};add(key);for(const f of ['required','optional','resources'])for(const a of (p&&p[f])||[])add(a);return set.size;}
 function setEdit(ctx){clearPlan();editContext=ctx;editOwner=ctx?$('owner').value:undefined;(ctx?$('orgAddressHost'):$('addressPickersHome')).append($('addressPickers'));clearDirectory();for(const n of ['roomHits','roomGroup'])$(n).replaceChildren();$('roomMessage').textContent='';$('directoryQuery').value='';$('directoryPanel').open=true;$('roomsPanel').open=false;(ctx?$('orgPlannerHost'):$('plannerHome')).append($('plannerPanel'));$('plannerPanel').open=true;$('planDate').value='';defaults();showGate();if(ctx)bindPreview($('orgChange'),'onclick');}
 function inputTimes(){return editContext?[$('orgStart'),$('orgEnd')]:[$('start'),$('end')];}
 function inputs(){const day=$('planDate').value;return {start:localTime(day+'T'+$('planFrom').value),end:localTime(day+'T'+$('planUntil').value),duration:Number($('planDuration').value),required:editContext?RosterUI.list('Required'):addresses($('required').value),optional:editContext?RosterUI.list('Optional'):addresses($('optional').value),resources:editContext?RosterUI.list('Resource'):addresses($('resources').value),rooms:editContext?RosterUI.rooms():addresses($('resources').value).map(x=>x.toLowerCase()).filter(x=>knownRooms.has(x)),includeOptional:$('includeOptional').checked};}
 function defaults(){const [start,end]=inputTimes();if(!$('planDate').value)$('planDate').value=start.value.slice(0,10)||formatLocal(new Date()).slice(0,10);const diff=(new Date(end.value)-new Date(start.value))/60000;if(!last&&Number.isInteger(diff)&&diff>=1&&diff<=480)$('planDuration').value=diff;}
 function reveal(buttons,active,focus=false){
  for(const b of buttons)b.tabIndex=b===active?0:-1;
  if(focus)active.focus({preventScroll:true});
  active.scrollIntoView({block:'nearest',inline:'nearest'});
 }
 function timeline(r,ranked,choose,zone){
  const table=node('table'),caption=node('caption','Линейка занятости · шаг 15 минут. Нажмите на доступное время в верхней строке. Стрелки ←/→ перемещают фокус, Home/End — к первому/последнему доступному времени. '+zone+'.');table.append(caption);
  const header=node('thead'),tr=node('tr'),left=node('th','Участник');left.scope='col';tr.append(left);const first=Date.parse(r.start),choices=new Map(ranked.map(x=>[x.v.index,x])),buttons=[];
  for(let i=0;i<r.count;i++){
   const th=node('th'),time=clock(first+i*15*60000),choice=choices.get(i);th.scope='col';
   if(choice){
    const {v,reasons}=choice;
    const b=button(time,()=>choose(v.index),true),at=buttons.length;b.dataset.index=i;b.tabIndex=at===0?0:-1;buttons.push(b);
    const details=[...new Set(v.optionalConflicts)].map(email=>{
     const noData=reasons.includes(`нет данных: ${email}`),busy=reasons.includes(`есть конфликт: ${email}`);
     const reason=noData?(busy?'есть конфликт и нет данных':'нет данных'):'есть конфликт';
     return `${reason}: ${email}`;
    });
    b.setAttribute('aria-pressed','false');b.setAttribute('aria-label',`Выбрать ${clock(v.start)}–${clock(v.end)}${details.length?' ('+details.join('; ')+')':''}`);
    b.addEventListener('keydown',e=>{
     if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
     const last=buttons.length-1;
     let next;
     switch(e.key){
      case 'ArrowLeft':next=Math.max(0,at-1);break;
      case 'ArrowRight':next=Math.min(last,at+1);break;
      case 'Home':next=0;break;
      case 'End':next=last;break;
      default:return;
     }
     e.preventDefault();reveal(buttons,buttons[next],next!==at);
    });
    th.append(b);
   }else th.textContent=time;
   tr.append(th);
  }header.append(tr);table.append(header);
  const tbody=node('tbody');for(const row of r.rows){const tr=node('tr'),title=node('th',row.email);title.scope='row';title.title=row.email;title.append(node('small',role[row.role]));tr.dataset.email=row.email;tr.append(title);let i=0;for(const code of row.slots){const n=Number(code),cell=node('td',mark[n]),time=clock(first+i*15*60000);cell.dataset.code=code;cell.dataset.slot=i++;cell.title=time+' · '+names[n];cell.setAttribute('aria-label',cell.title);tr.append(cell);}tbody.append(tr);}table.append(tbody);$('timeline').replaceChildren(table);$('timeline').tabIndex=buttons.length?-1:0;$('planLegend').hidden=false;
  return buttons;
 }
 function showSelection(v){
  const from=Date.parse(v.start),to=Date.parse(v.end),base=Date.parse(last.r.start),grid=$('timeline');
  for(const cell of grid.querySelectorAll('[data-slot]')){const at=base+Number(cell.dataset.slot)*15*60000;cell.classList.toggle('picked',at<to&&at+15*60000>from);}
  const buttons=grid.querySelectorAll('button[data-index]');let active;
  for(const b of buttons){const selected=Number(b.dataset.index)===v.index;b.setAttribute('aria-pressed',String(selected));if(selected)active=b;}
  for(const b of $('planChoices').querySelectorAll('button[data-index]'))b.setAttribute('aria-pressed',String(Number(b.dataset.index)===v.index));
  // Строки ответа идут в порядке запроса, начиная с организатора.
  const [organizer,...others]=new Set(last.r.rows.map(row=>row.email));
  const checked=organizer?` Проверка занятости: организатор — ${organizer}${others.length?'; участники и ресурсы — '+others.join(', '):''}.`:'';
  $('planSelection').hidden=false;$('planSelection').textContent=`Выбрано ${clock(v.start)}–${clock(v.end)}. Время подставлено в черновик.${checked}`;
  if(active)reveal(buttons,active);
 }
 function rankChoices(r,p){
  const taken=Math.ceil(p.duration/15),ranked=[];
  // The server's choices already account for the range and the optional-attendee setting.
  choices:for(const v of r.choices){
   const reasons=[];
   for(const row of r.rows){
    const slots=row.slots.slice(v.index,v.index+taken);
    const busy=/[123]/.test(slots),noData=slots.includes('4')||slots.length!==taken;
    if(!busy&&!noData)continue;
    if(row.role!=='Optional'||p.includeOptional)continue choices;
    if(busy)reasons.push(`есть конфликт: ${row.email}`);
    if(noData)reasons.push(`нет данных: ${row.email}`);
   }
   // Do not infer free time from an empty set of availability rows.
   if(!r.rows.length)reasons.push('нет данных о занятости');
   ranked.push({v,reasons});
  }
  ranked.sort((a,b)=>Number(!!a.reasons.length)-Number(!!b.reasons.length)||Date.parse(a.v.start)-Date.parse(b.v.start)||a.v.index-b.v.index);
  const seen=new Set();
  return ranked.filter(({v})=>{if(seen.has(v.index))return false;seen.add(v.index);return true;});
 }
 async function refresh(dayChanged=false){
  clearPlan(true,!dayChanged,true);const gen=generation;
  try{
   const k=owner(),p=inputs(),n=rosterCount(k,p);if(n>30){clearRenderedPlan();$('planMessage').textContent=`Проверка занятости: адресов в составе — ${n}, предел 30 (организатор и ресурсы входят). Запрос не отправлен — сократите состав.`;return {gen,buttons:[]};}
   const zone=zoneNote(Date.parse(p.start),Date.parse(p.end),Intl.DateTimeFormat().resolvedOptions().timeZone);
   const r=await api.availability(k,p);if(gen!==generation)return;if(k!==$('owner').value){clearRenderedPlan();return;}
   const ranked=rankChoices(r,p),nearest=ranked[0]?.reasons.length===0?ranked[0].v:null;
   last={p,r,k,choices:new Map(ranked.map(({v})=>[v.index,v]))};
   const unknown=r.rows.filter(x=>x.slots.includes('4')).map(x=>x.email);
   const busyRooms=r.rows.filter(x=>(x.role==='Room'||x.role==='Resource')&&/[123]/.test(x.slots)).map(x=>x.email);
   $('planMessage').textContent=`Проверено адресов: ${n} из 30. `+(ranked.length?`Доступных вариантов: ${ranked.length}. `:'')+(!nearest?'Нет подтверждённого общего свободного времени. ':'')+(unknown.length?'Есть интервалы без данных: '+unknown.join(', ')+'. ':'')+(busyRooms.length?'Есть интервалы с конфликтами у переговорных или ресурсов: '+busyRooms.join(', ')+'. ':'')+'Это проверка, а не бронирование.';
   // При том же результате сохраняем узлы и позицию в линейке, но выбор читает новый ответ.
   const key=JSON.stringify([zone,r.start,r.count,r.rows,ranked]);
   if(rendered?.key===key)return {gen,buttons:rendered.buttons};
   clearRenderedPlan();
   const view={key};
   const choose=async index=>{const v=view===rendered&&last?.choices.get(index);if(!v)throw Error('Расписание устарело. Проверьте заново.');const [start,end]=inputTimes();start.value=formatLocal(new Date(v.start));end.value=formatLocal(new Date(v.end));pick={...last,v};manual=false;showSelection(v);if(editContext)RosterUI.picked();else{stale=false;showGate();}tell('Время подставлено в черновик.'+(v.optionalConflicts.length?' Необязательные участники с конфликтом или без данных: '+v.optionalConflicts.join(', ')+'.':'')+' Приглашение не отправлено.');};
   view.buttons=timeline(r,ranked,choose,zone);
   const box=$('planChoices');
   for(const {v,reasons} of ranked.slice(0,3)){const b=button(`${clock(v.start)}–${clock(v.end)} · ${reasons.length?reasons.join('; '):'Всем подходит'}`,()=>choose(v.index),true);b.dataset.index=v.index;b.setAttribute('aria-pressed','false');box.append(b);}
   if(nearest){
    if(!nearestHost){nearestHost=node('div');$('plannerPanel').append(nearestHost);}
    nearestHost.append(button('Ближайшее подходящее время',()=>choose(nearest.index),true));
   }
   rendered=view;return {gen,buttons:view.buttons};
  }catch(e){if(gen===generation){last=null;clearRenderedPlan();}throw e;}
 }
 async function check(){
  const opener=$('planCheck'),message=$('planMessage'),origin=document.activeElement;
  const wasSlot=origin&&[$('timeline'),$('planChoices'),nearestHost].some(host=>host&&host!==origin&&host.contains?.(origin));
  let result;
  await work(async()=>{result=await refresh();});
  // Общая блокировка может снять фокус с кнопки. Возвращаем его после разблокировки.
  if(!result||result.gen!==generation||!(focusUnclaimed()||(opener.isConnected&&document.activeElement===opener)||(origin===message&&document.activeElement===message)))return;
  if(wasSlot&&origin.isConnected)origin.focus({preventScroll:true});
  else if(result.buttons.length)reveal(result.buttons,result.buttons[0],true);
  else{message.tabIndex=-1;message.focus();}
 }

 async function checkHours(){
  const button=$('planHours'),box=$('planHoursRows'),focused=document.activeElement===button;
  const gen=generation,key=$('owner').value;
  const current=()=>gen===generation&&key===$('owner').value;
  const report=text=>{if(current())$('planMessage').textContent=text;};
  await work(async()=>{
   box.replaceChildren();
   const k=owner(),p=inputs();
   // Ответ может содержать null вместо строки; позиция адресата при этом сохраняется.
   const recipients=[$('owner').selectedOptions[0]?.textContent,...p.required,...p.optional,...p.resources];
   const r=await api.availability(k,p,true);
   if(!current())return;
   let from,to;
   if(pick){
    const start=formatLocal(new Date(pick.v.start)),end=formatLocal(new Date(pick.v.end));
    from=start.slice(11);
    if(start.slice(0,10)===end.slice(0,10))to=end.slice(11);
   }
   box.replaceChildren(...r.rows.map((row,i)=>{
    const working=row?.working,periods=Array.isArray(working)?working:working?[working]:[];
    // Сравниваем местные часы: весь слот должен поместиться в один период.
    const hours=periods.map(({start,end})=>`${start}–${end}`).join(', ');
    const inside=pick&&to&&from<to&&periods.some(({start,end})=>start<=from&&to<=end);
    const status=pick&&hours?(inside?' — в рабочих часах':` — вне рабочих часов (${hours})`):'';
    return node('div',`${row?.email||recipients[i]?.trim().toLowerCase()||'адресат без адреса'} — ${hours||'нет данных о рабочих часах'}${status}`);
   }));
   report('Часы показаны, это не бронирование — приглашение не отправлено.');
  },report);
  if(current()&&focused&&button.isConnected&&!button.disabled&&focusUnclaimed())button.focus({preventScroll:true});
 }

 const dayControls=new WeakSet();
 function calendarDate(value){
  if(!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value?d:null;
 }
 function planInput(){clearPlan(true);}
 async function stepDay(date,button,delta,recheck=false){
  if((typeof busy!=='undefined'&&busy)||button.disabled||date.disabled||date.matches?.(':disabled')||date.validity?.valid===false)return;
  // UTC здесь только для арифметики календарной даты, а не для выбора местного дня.
  const day=calendarDate(delta===0?formatLocal(new Date()).slice(0,10):date.value);
  if(!day)return;
  day.setUTCDate(day.getUTCDate()+delta);
  if(day.getUTCFullYear()<1||day.getUTCFullYear()>9999)return;
  const min=calendarDate(date.min),max=calendarDate(date.max);
  if((min&&day<min)||(max&&day>max))return;
  const value=day.toISOString().slice(0,10);
  if(value===date.value)return;
  date.value=value;
  if(recheck){
   const focused=document.activeElement===button;
   await work(()=>refresh(true));
   if(focused&&button.isConnected&&!button.disabled&&focusUnclaimed())button.focus({preventScroll:true});
   return;
  }
  if(typeof date.dispatchEvent==='function'&&typeof Event==='function')date.dispatchEvent(new Event('input',{bubbles:true}));
  else planInput();
 }
 function bindDayControls(date){
  if(dayControls.has(date))return;
  const nav=$('planDayNav');
  if(nav?.id==='planDayNav'){
   for(const [id,delta] of [['planPrevDay',-1],['planNextDay',1],['planToday',0]]){
    const b=$(id);b.addEventListener('click',()=>stepDay(date,b,delta,true));
   }
   dayControls.add(date);return;
  }
  // Не вкладываем кнопки внутрь label поля даты.
  const anchor=date.parentElement?.tagName==='LABEL'?date.parentElement:date;
  if(typeof anchor.after!=='function')return;
  const buttons=[[-1,'Предыдущий день'],[1,'Следующий день']].map(([delta,text])=>{
   const b=node('button',text);b.type='button';b.addEventListener('click',()=>stepDay(date,b,delta));return b;
  });
  anchor.after(...buttons);dayControls.add(date);
 }
 function planToggle(){if($('plannerPanel').open)defaults();}
 function bind(){
  const hint=$('planHint');
  if(hint)hint.textContent='Время местное. Настройте интересующий день и часы. Exchange не передаёт рабочие часы участников при этой проверке, поэтому они не учитываются.';
  bindPreview($('newForm'),'onsubmit',$('previewCreate'));
  document.addEventListener?.('submit',refreshPreviewBinding,true);
  document.addEventListener?.('click',refreshPreviewBinding,true);
  $('owner').addEventListener('change',editOwnerChanged);
  const hours=$('planHours');if(hours)hours.onclick=checkHours;
  $('directoryFind').onclick=directory;$('directoryQuery').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();directory();}};$('directoryQuery').oninput=clearDirectory;if($('directorySourceGal')&&$('directorySourceContacts'))$('directorySourceGal').onchange=$('directorySourceContacts').onchange=clearDirectory;$('roomLoad').onclick=()=>work(lists);$('roomFind').onclick=()=>work(rooms);$('roomGroup').onchange=()=>{$('roomHits').replaceChildren();$('roomMessage').textContent='';};$('planCheck').onclick=check;$('plannerPanel').addEventListener('toggle',planToggle);for(const id of ['required','optional','resources','planDate','planFrom','planUntil','planDuration','includeOptional','start','end'])$(id).addEventListener('input',planInput);bindDayControls($('planDate'));$('planManualTime').onclick=()=>work(async()=>{stale=false;manual=true;showGate();if(!pick)hideSelection();$('planMessage').textContent='Время будет использовано без проверки занятости. Приглашение не отправлено.';});}
 function guard(){return pick?{spec:pick.p,optionalConflicts:[...pick.v.optionalConflicts]}:null;}
 return {bind,clearResults,resetOwner,invalidate:clearPlan,guard,stale:()=>stale,manual:()=>manual,setEdit,wallState,zoneNote};
})();
