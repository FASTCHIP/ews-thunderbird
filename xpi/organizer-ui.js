/* Organizer tab and its confirmation; no direct access to transports. */
var OrganizerUI=(()=>{
 'use strict';const role={Required:'Обязательный',Optional:'Необязательный',Resource:'Ресурс'},status={Accept:'Принял',Tentative:'Предварительно принял',Decline:'Отклонил',NoResponseReceived:'Ответа нет',Unknown:'Нет данных'};let active=null,openGeneration=0;
 const isAction=k=>k==='change'||k==='cancel'||k==='occurrence'||k==='occCancel';const elem=(n,t)=>{const a=document.createElement(n);if(t!==undefined)a.textContent=t;return a;};
 const set=(id,prop,value)=>{const el=$(id);if(el)el[prop]=value;};
 const say=text=>{if($('status')&&typeof tell==='function')tell(text);};
 // Общий work не может показать результат без элемента статуса.
 const run=fn=>{if($('status')&&$('owner'))return work(fn);};
 const writeButtons=['orgChange','orgCancel','occPreview','occCancelPreview','rosterAdd','rosterReset','rosterManualTime','orgMasterClearLocationBtn'];
 let writeWarning='',detailWarning='',recoveryButtons=[],modeOwner=null,modeNotice='',masterEdit=null,masterPreview=null;
 let masterRoster=null,masterRosterPanel=null;
 const renderWarning=()=>set('orgWarning','textContent',[writeWarning,detailWarning].filter(Boolean).join(' '));
 function writeButton(button,blocked=!!writeWarning){
  if(!button)return;
  // Общий lock(false) должен сохранять эту блокировку.
  if(button.dataset){if(blocked)button.dataset.unavailable='yes';else delete button.dataset.unavailable;}
  if(blocked||typeof busy==='undefined'||!busy)button.disabled=blocked;
  if(blocked)button.setAttribute?.('aria-disabled','true');else button.removeAttribute?.('aria-disabled');
 }
 function applyWriteMode(warning){
  writeWarning=typeof warning==='string'?warning:'';
  for(const id of writeButtons)writeButton($(id));
  for(const button of recoveryButtons)writeButton(button);
  if(writeWarning)clearMasterPreview();
  syncMasterAvailability();
  if(masterRoster){clearMasterRosterResult(masterRoster);syncMasterRoster();}
  renderWarning();
 }
 function updateWriteMode(current){
  const owner=$('owner')?.value,notice=$('writeWarning');
  // meetings.js уже получил режим клиента через inspect() при загрузке страницы.
  if(notice&&(modeOwner===null||modeOwner===owner)){
   if(modeOwner===null||modeNotice!==notice.textContent){modeOwner=owner;modeNotice=notice.textContent;applyWriteMode(modeNotice);}
   return;
  }
  if(typeof api==='undefined'||!('inspect' in api)||typeof api.inspect!=='function')return;
  return (async()=>{
   const seen=await api.inspect();
   if(owner!==$('owner')?.value||!current())return false;
   modeOwner=owner;applyWriteMode(seen?.writeWarning);return true;
  })();
 }
 const isSeriesRow=row=>['recurring','recurringmaster','occurrence','exception'].includes(row?.type?.toLowerCase());
 const masterAudiences={SendToNone:'никого не уведомлять',SendToAllAndSaveCopy:'всех участников с сохранением копии',SendToChangedAndSaveCopy:'только изменённых адресатов с сохранением копии'};
 const masterFields={subject:'orgMasterSubject',location:'orgMasterLocation'};
 const masterMessage=text=>set('orgMasterMessage','textContent',text);
 const missingMasterVersion='Предпросмотр недоступен: карточка серии не содержит версии мастера.';
 const masterUnavailable=card=>!card?.id||!card.stamp?missingMasterVersion:
  card.canChange!==true?'Предпросмотр недоступен: карточка не разрешает изменение серии.':'';
 const masterEditorVisible=()=>$('orgMasterEdit')?.hidden===false&&!$('orgPanel')?.hidden;
 function syncMasterAvailability(){
  const reason=masterEdit?masterUnavailable(masterEdit):'';
  writeButton($('orgMasterPreviewBtn'),!!(writeWarning||reason));
  writeButton($('orgMasterClearLocationBtn'),!!(writeWarning||reason||!masterEditorVisible()||
   !masterEdit?.isCurrent()||masterEdit.previewPending||masterPreview?.confirming));
  if(!writeWarning&&reason)masterMessage(reason);
 }
 function clearMasterPreview(result=''){
  masterPreview=null;
  set('orgMasterConfirmBtn','hidden',true);
  writeButton($('orgMasterConfirmBtn'),true);
  masterMessage('');
  set('orgMasterConfirmMessage','hidden',!result);
  set('orgMasterConfirmMessage','textContent',result);
 }
 function resetMasterEdit(result=''){
  masterEdit=null;
  set('orgMasterEdit','hidden',true);
  for(const id of [...Object.values(masterFields),'orgMasterAudience'])set(id,'value','');
  clearMasterPreview(result);
  syncMasterAvailability();
 }
 function showMasterEdit(key,d,isCurrent){
  masterEdit={key,id:d.id,stamp:d.stamp,canChange:d.canChange,isCurrent};
  set('orgMasterEdit','hidden',false);
  syncMasterAvailability();
 }
 async function prepareMaster(clearLocation=false){
  const card=masterEdit;
  if(writeWarning||!card?.isCurrent()||card.previewPending||masterPreview?.confirming)return;
  if(clearLocation){
   if(!masterEditorVisible()||masterUnavailable(card))return;
   set('orgMasterLocation','value','');
  }
  clearMasterPreview();
  const unavailable=masterUnavailable(card);
  if(unavailable)return masterMessage(unavailable);
  const audience=$('orgMasterAudience')?.value;
  if(!Object.hasOwn(masterAudiences,audience))return masterMessage('Явно выберите, кого уведомить при изменении серии.');
  const draft={audience};
  if(clearLocation)draft.location='';
  else for(const [field,id] of Object.entries(masterFields)){
   const value=$(id)?.value;
   if(!value?.trim())continue;
   if(value.length>255||/[\p{Cc}\ud800-\udfff\ufffe\uffff]/u.test(value))return masterMessage('Тема и место должны содержать не более 255 символов без управляющих символов.');
   draft[field]=value;
  }
  if(!('subject' in draft)&&!('location' in draft))return masterMessage('Укажите новую тему или место.');
  const preview={};masterPreview=preview;
  const current=()=>masterPreview===preview&&card.isCurrent()&&!writeWarning&&(!clearLocation||masterEditorVisible());
  card.previewPending=true;
  syncMasterAvailability();
  let view;
  try{view=await api.orgMasterPreview(card.key,card.id,card.stamp,draft);}
  catch(e){
   if(current())masterMessage(masterFault(e,'MasterNotifyAllRequired')
    ?'Для изменения темы или места серии рассылка только изменённым адресатам невозможна: выберите всех участников или режим без писем.'
    :e?.message||'Не удалось получить предпросмотр серии.');
   return;
  }
  finally{card.previewPending=false;if(masterEdit===card)syncMasterAvailability();}
  if(!current())return;
  if(typeof view?.token!=='string'||!view.token.trim()||!view.old||!view.values||!Object.hasOwn(masterAudiences,view.audience)){
   masterMessage('Не удалось получить полный предпросмотр серии.');return;
  }
  const show=value=>value||'не указано';
  const lines=[`Тема: ${show(view.old.subject)} → ${show(view.values.subject)}`,
   `Место: ${show(view.old.location)} → ${show(view.values.location)}`,
   `Уведомления: ${masterAudiences[view.audience]}.`];
  const groups=view.audienceGroups;
  if(Array.isArray(groups?.notified)&&Array.isArray(groups?.silent)){
   lines.push(`Письмо уйдёт: ${groups.notified.join(', ')||'—'}`,`Без уведомления: ${groups.silent.join(', ')||'—'}`);
  }
  lines.push('Ничего не сохранено и не отправлено.');
  masterMessage(lines.join('\n'));
  preview.view=view;
  writeButton($('orgMasterConfirmBtn'),false);
  set('orgMasterConfirmBtn','hidden',false);
  set('orgMasterConfirmMessage','hidden',false);
 }
 async function confirmMaster(){
  const card=masterEdit,preview=masterPreview,view=preview?.view;
  if(writeWarning||!card?.isCurrent()||masterUnavailable(card)||!view||preview.confirming)return;
  preview.confirming=true;
  writeButton($('orgMasterConfirmBtn'),true);
  syncMasterAvailability();
  const uncertain='Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.';
  let text,verified=false;
  try{
   const result=await api.orgMasterConfirm(view.token);
   verified=result?.uncertain!==true&&result?.verified===true;
   text=result?.duplicate===true?'Повторная операция изменения серии не выполнялась.':
    verified?'Изменение серии подтверждено чтением Exchange.':uncertain;
  }catch(e){
   text=e?.code==='BETA_READONLY'||e?.message==='BETA_READONLY'?'В Thunderbird 163 запись в Exchange отключена.':e?.message||uncertain;
  }
  if(masterPreview!==preview||!card.isCurrent()||writeWarning)return;
  const select=$('orgEvent'),id=select.value;
  if(verified)reset(text);else{clearMasterPreview(text);syncMasterAvailability();}
  const gen=openGeneration,current=()=>gen===openGeneration&&card.key===$('owner')?.value&&!writeWarning;
  try{await list(current,false);}catch(e){if(current())throw e;return;}
  if(!current()||![...select.children].some(option=>option.value===id))return;
  select.value=id;
  if(verified)await open(text);
 }
 const masterRosterRoles=[['required','Required','Обязательные участники'],
  ['optional','Optional','Необязательные участники'],['resources','Resource','Ресурсы']];
 const masterRosterLists=[['added','Приглашённые'],['updates','Обновлённые / изменённые'],
  ['removed','Отменённые'],['silent','Без уведомления']];
 const masterRosterModes={SendToChangedAndSaveCopy:'только добавленные и исключённые адресаты',
  SendToAllAndSaveCopy:'все затронутые адресаты, включая остающихся'};
 const masterRosterReadOnly='В Thunderbird 163 запись в Exchange отключена. Подтверждение состава недоступно.';
 const masterRosterRefusals=[
  ['Stale','Данные серии устарели. Откройте карточку заново.',/^Организатор или Exchange изменил встречу\./],
  ['ErrorStaleObject','Данные серии устарели. Откройте карточку заново.',/^Сервер уже изменил эту версию встречи\./],
  ['OrganizerRights','Нет прав на изменение состава или состав неполон.',/^Нет права на операцию либо Exchange/],
  ['NotOrganizer','Изменять состав может только организатор.',/^Эту команду может выполнить только организатор/],
  ['WrongFolder','Серия не в календаре выбранного ящика.',/^Приглашение находится не в папке выбранного владельца/],
  ['OrganizerUncertain','Есть неподтверждённая операция. Сначала проверьте её без повторной отправки.',/^Результат операции пока не подтверждён\./],
  ['RosterInvalid','Не удалось проверить состав. Проверьте адреса и роли.',/^Не удалось однозначно определить состав/],
  ['RosterNotifyAllRequired','Для смены ролей отметьте «Уведомить всех участников».'],
  ['NoChange','Состав не изменился.',/^Нет изменений для отправки\./]
 ];
 function masterFault(e,code,legacy){
  const message=typeof e==='string'?e:typeof e?.message==='string'?e.message:'';
  return e?.code===code||message===code||message==='Не удалось выполнить операцию EWS: '+code||legacy?.test(message);
 }
 function masterRosterError(card,e,fallback){
  if(masterFault(e,'BETA_READONLY',/^В Thunderbird 163 запись в Exchange отключена/)){
   card.readOnly=true;return masterRosterReadOnly;
  }
  return masterRosterRefusals.find(([code,,legacy])=>masterFault(e,code,legacy))?.[1]||fallback;
 }
 function clearMasterRosterResult(card){
  if(card.request)card.request.invalidated=true;
  card.token=null;
  card.result.hidden=true;
  card.result.replaceChildren();
  card.message.textContent='';
 }
 function resetMasterRoster(){
  if(!masterRoster)return;
  clearMasterRosterResult(masterRoster);
  masterRoster=null;
  masterRosterPanel.hidden=true;
  masterRosterPanel.replaceChildren();
 }
 function masterRosterUnavailable(card){
  return writeWarning?'Предпросмотр состава недоступен. '+writeWarning:card.readOnly?masterRosterReadOnly:masterUnavailable(card)||
   (typeof api.orgMasterRosterPreview!=='function'?'Предпросмотр состава недоступен в этом клиенте.':'');
 }
 function syncMasterRoster(){
  const card=masterRoster;if(!card)return;
  const reason=masterRosterUnavailable(card);
  card.fields.disabled=!!(reason||card.request);
  writeButton(card.button,!!(reason||card.request));
  if(card.confirm){
   card.confirm.hidden=card.result.hidden||!!reason;
   writeButton(card.confirm,!!(reason||card.request||!card.token));
  }
  if(reason)card.message.textContent=reason;
 }
 function showMasterRoster(key,d,isCurrent){
  const detail=$('orgDetail');if(!detail?.append)return;
  if(!masterRosterPanel){
   masterRosterPanel=elem('section');masterRosterPanel.id='orgMasterRoster';
   detail.append(masterRosterPanel);
  }
  const fields=elem('fieldset'),editors={},roster=d.roster||{},members=roster.members||roster;
  fields.append(elem('legend','Адреса по ролям'));
  const known=new Set();
  for(const [name,attendeeRole,title] of masterRosterRoles){
   const label=elem('label',title),input=elem('textarea');input.rows=2;input.spellcheck=false;
   const addresses=Array.isArray(members[name])?members[name]:
    (Array.isArray(d.att)?d.att.filter(p=>p.role===attendeeRole&&p.email).map(p=>p.email):[]);
   for(const address of addresses)known.add(address);
   input.value=addresses.join('\n');label.append(input);fields.append(label);editors[name]=input;
  }
  // Старая карточка не отличает обязательных участников от необязательных.
  const unknown=(roster.addresses||[]).filter(address=>!known.has(address));
  const hint=elem('p','Укажите полный состав всей серии: по адресу на строку или через запятую.');
  if(unknown.length)hint.textContent+=' Роли не указаны: '+unknown.join(', ')+'. Распределите эти адреса по нужным ролям, чтобы оставить их в составе.';
  const notify=elem('input');notify.type='checkbox';notify.id='orgMasterRosterNotifyAll';notify.checked=false;
  const notifyLabel=elem('label','Уведомить всех участников');notifyLabel.append(notify);fields.append(notifyLabel);
  const button=elem('button','Предпросмотр состава всей серии');button.type='button';button.id='orgMasterRosterPreviewBtn';
  const message=elem('p');message.id='orgMasterRosterMessage';message.setAttribute('role','status');
  message.setAttribute('tabindex','-1');
  button.setAttribute('aria-describedby',message.id);
  const result=elem('div');result.id='orgMasterRosterResult';result.hidden=true;
  const confirm=typeof api.orgMasterConfirm==='function'?elem('button','Подтвердить изменение состава серии'):null;
  const card={key,id:d.id,stamp:d.stamp,canChange:d.canChange,isCurrent,fields,editors,notify,button,message,result,confirm,
   request:null,token:null,readOnly:false};
  masterRoster=card;
  masterRosterPanel.replaceChildren();
  for(const node of [elem('h3','Состав всей серии'),hint,fields,button,message,result])masterRosterPanel.append(node);
  if(confirm){
   confirm.type='button';confirm.id='orgMasterRosterConfirmBtn';
   confirm.setAttribute('aria-describedby','orgMasterRosterConfirmText');
   confirm.onclick=()=>run(()=>confirmMasterRoster(card));masterRosterPanel.append(confirm);
  }
  masterRosterPanel.hidden=false;
  const edited=()=>{if(masterRoster===card){PlannerUI.invalidate?.();clearMasterRosterResult(card);syncMasterRoster();}};
  for(const input of Object.values(editors))input.addEventListener('input',edited);
  notify.addEventListener('change',edited);
  button.onclick=()=>run(()=>prepareMasterRoster(card));
  syncMasterRoster();
  return card;
 }
 function masterRosterNeedsSlot(card){
  if(!card.needsFreshSlot||PlannerUI.guard?.())return false;
  clearMasterRosterResult(card);
  card.message.textContent='Проверьте занятость заново и выберите время в планировщике.';
  card.message.focus?.();
  syncMasterRoster();
  return true;
 }
 async function prepareMasterRoster(card){
  if(masterRoster!==card||!card.isCurrent()||card.request||masterRosterUnavailable(card))return;
  if(masterRosterNeedsSlot(card))return;
  clearMasterRosterResult(card);
  const request={};card.request=request;syncMasterRoster();
  const current=()=>masterRoster===card&&card.isCurrent()&&!request.invalidated&&!writeWarning;
  const members=Object.fromEntries(Object.entries(card.editors).map(([name,input])=>
   [name,input.value.split(/[,;\n]+/).map(address=>address.trim()).filter(Boolean)]));
  try{
   const view=await api.orgMasterRosterPreview(card.key,card.id,card.stamp,{members,notifyAll:card.notify.checked});
   if(!current())return;
   const a=view?.audience;
   if(typeof view?.token!=='string'||!view.token.trim()||!a||!Object.hasOwn(masterRosterModes,a.mode)||
    !masterRosterLists.every(([name])=>Array.isArray(a[name]))||!Array.isArray(a.moved)){
    card.message.textContent='Не удалось получить полный предпросмотр состава серии.';return;
   }
   const audience=elem('section');audience.id='orgMasterRosterAudience';
   audience.append(elem('h3','Кому уйдёт уведомление'));
   audience.append(elem('p','Режим уведомлений: '+masterRosterModes[a.mode]+'.'));
   const list=(parent,title,items)=>{
    const heading=elem('h4',title),ul=elem('ul');
    ul.setAttribute('aria-label',title);
    for(const text of items.length?items:['—'])ul.append(elem('li',text));
    parent.append(heading);parent.append(ul);
   };
   for(const [name,title] of masterRosterLists)list(audience,title,a[name]);
   card.result.append(audience);
   list(card.result,'Перемещения между ролями',a.moved.map(x=>`${x.email} · ${role[x.from]} → ${role[x.to]}`));
   if(card.confirm){
    const text=elem('p','Подтвердите изменение состава всей серии и отправку указанных уведомлений.');
    text.id='orgMasterRosterConfirmText';card.result.append(text);card.token=view.token;
   }
   card.result.hidden=false;
   card.message.textContent='Предпросмотр готов. Ничего не сохранено и не отправлено.';card.message.focus?.();
  }catch(e){if(current()){card.message.textContent=masterRosterError(card,e,'Не удалось получить предпросмотр состава серии.');card.message.focus?.();}}
  finally{if(card.request===request){card.request=null;if(masterRoster===card)syncMasterRoster();}}
 }
 async function confirmMasterRoster(card){
  const token=card.token;
  if(masterRoster!==card||!card.isCurrent()||card.request||!token||masterRosterUnavailable(card))return;
  if(masterRosterNeedsSlot(card))return;
  const checked=!!PlannerUI.guard?.();
  card.token=null;
  const request={};card.request=request;
  card.message.textContent='Подтверждение изменения состава серии…';syncMasterRoster();
  const uncertain='Изменение состава серии не подтверждено. Проверьте состояние серии без повторной отправки.';
  let result,error,failed=false;
  try{result=await api.orgMasterConfirm(token);}
  catch(e){error=e;failed=true;}
  card.request=null;
  if(masterRoster!==card||!card.isCurrent())return;
  if(!request.invalidated&&!writeWarning){
   clearMasterRosterResult(card);
   const duplicate=result?.duplicate===true?'Повторное изменение состава серии не выполнялось. ':'';
   if(!failed&&result?.verified===true&&result?.uncertain!==true)
    return refreshMasterRoster(card,duplicate+'Изменение состава серии подтверждено чтением Exchange.');
   if(checked||PlannerUI.guard?.())card.needsFreshSlot=true;
   if(card.needsFreshSlot)PlannerUI.invalidate?.();
   card.message.textContent=failed?masterRosterError(card,error,uncertain):duplicate+uncertain;
   card.message.focus?.();
  }
  syncMasterRoster();
 }
 async function refreshMasterRoster(card,text){
  const request={};card.request=request;
  card.message.textContent=text+' Обновляем карточку серии…';syncMasterRoster();
  const current=()=>masterRoster===card&&card.isCurrent()&&!request.invalidated&&!writeWarning;
  const report=(target,suffix)=>{
   target.message.textContent=text+' '+suffix;
   target.message.focus?.();
  };
  let refreshed;
  try{
   const d=await api.orgInspect(card.key,card.id);
   if(!current())return;
   if(d?.kind!=='seriesReadOnly'||d.id!==card.id)throw Error('Не получена карточка мастера.');
   refreshed=showSeriesCard(card.key,d,card.isCurrent);
  }catch{
   if(current())report(card,'Карточка не обновлена. Откройте её заново.');
  }finally{
   card.request=null;
   if(masterRoster===card)syncMasterRoster();
  }
  if(refreshed)report(refreshed,'Карточка обновлена.');
 }
 function showOccFutureNotice(visible){
  const id='occScopeNote',note=$(id),date=$('occDate');
  if(!note)return;
  note.hidden=!visible;
  if(!date)return;
  const attr='aria-describedby',previous=date?.getAttribute?.(attr);
  const refs=(previous||'').split(/\s+/).filter(Boolean);
  if(visible===refs.includes(id))return;
  const next=visible?[...refs,id]:refs.filter(ref=>ref!==id);
  if(next.length)date.setAttribute?.(attr,next.join(' '));
  else date.removeAttribute?.(attr);
 }
 const cancelReviewOpen=()=>typeof pending!=='undefined'&&pending?.kind==='cancel'&&$('review')?.hidden===false;
 function focusVisible(el,prepare){
  if(typeof el?.focus!=='function'||el.disabled||el.isConnected===false)return;
  for(let node=el;node;node=node.parentElement){
   if(node.hidden||(node.tagName==='DETAILS'&&!node.open))return;
  }
  prepare?.(el);
  el.focus();
 }
 function closeCancelReview(){
  if(!cancelReviewOpen()||typeof resetReview!=='function')return false;
  resetReview();
  set('reviewText','textContent','');
  return true;
 }
 function reset(result=''){
  if(closeCancelReview()){
   say('');
   if(typeof lock==='function'&&!busy)lock(false);
  }
  openGeneration++;active=null;resetMasterEdit(result);resetMasterRoster();RosterUI.clear();PlannerUI.setEdit(null);for(const id of ['orgDetail','orgEdit','orgCancelBox']){const el=$(id);if(el)el.hidden=true;}set('orgRoster','hidden',false);const cancel=$('orgCancelBox'),reason=$('orgReason');if(cancel)cancel.open=false;if(reason)reason.value='';detailWarning='';renderWarning();set('orgAbout','textContent','');set('occMessage','textContent','');showOccFutureNotice(false);$('orgRoster')?.tBodies?.[0]?.replaceChildren();}
 function selectMeeting(select){
  reset();
  const row=select?.selectedOptions?.[0]?.dataset;
  if(!isSeriesRow(row))return;
  showOccFutureNotice(true);
  const box=$('occBox');if(!box)return;
  box.hidden=false;box.open=true;
  const date=$('occDate');if(!date)return;
  if(date.value===''&&row.start&&row.startTz){
   // Это только подсказка: у перенесённого исключения исходная дата может отличаться.
   const start=Date.parse(row.start);
   if(Number.isFinite(start))try{
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:row.startTz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(start);
    const part=key=>parts.find(p=>p.type===key).value;
    date.value=part('year')+'-'+part('month')+'-'+part('day');
   }catch(e){if(!(e instanceof RangeError))throw e;}
  }
  date.focus?.();
 }
 async function reloadAndReport(text,report=say){reset();try{await list(null,false);}catch{text+=' Не удалось обновить список встреч: строки могут быть неактуальны.';}report(text);}
 async function list(guard,showEmpty=true){const k=$('owner')?.value,select=$('orgEvent'),pending=$('orgPending');select?.replaceChildren();pending?.replaceChildren();recoveryButtons=[];
  const current=()=>k===$('owner')?.value&&(!guard||guard());
  const mode=updateWriteMode(current);if(mode&&!await mode)return;
  if(!k||!select)return;const r=await api.orgList(k);if(!current())return;
  for(const v of r.items){const o=elem('option',new Date(v.start).toLocaleString()+' — '+v.title);o.value=v.id;o.dataset.title=v.title;o.dataset.start=v.start;const type=v.type??v.itemType,tz=v.seriesTimeZone??v.startTz;if(type)o.dataset.type=type;if(tz)o.dataset.startTz=tz;select.append(o);}
  for(const p of r.pending){
   if(!p)continue;
   const master=p.kind==='masterChange',title=p.title?' «'+p.title+'»':'',date=p.start?new Date(p.start).toLocaleString():'';
   const box=elem('p',master
    ?'Изменение всей серии не подтверждено: Exchange мог применить его. Повторно не отправляется; проверьте серию в календаре и «Отправленных»'+(title||date?'. Серия'+title+(date?' ('+date+')':'')+'.':'')+' '
    :(p.kind==='cancel'?'Отмена':'Изменение')+title+(date?' (встреча '+date+')':'')+' — результат ещё не подтверждён. ');
   const b=elem('button','Проверить без повторной отправки');b.type='button';b.dataset.item=p.id;
   recoveryButtons.push(b);writeButton(b);
   let checking=false;
   b.onclick=master?async()=>{
    if(writeWarning||checking||k!==$('owner')?.value||!recoveryButtons.includes(b))return;
    checking=true;
    try{await run(async()=>{
     // В списке может быть экземпляр, а в pending — идентификатор мастера.
     const id=masterEdit?.id===p.id&&masterEdit.isCurrent()?select.value:'';
     const gen=openGeneration;
     const result=await api.orgRecover(k,p.id);
     if(gen!==openGeneration||k!==$('owner')?.value||writeWarning)return;
     const verified=result?.verified===true,retry=result?.applied===false&&result?.retry===true;
     const text=result?.verified===false&&result?.missingChangeKey===true
      ?'Exchange не вернул ChangeKey серии — результат не подтверждён. Повторной отправки не было.'
      :verified?'Изменение всей серии подтверждено чтением Exchange. Повторной отправки не было.'
      :retry?'Изменение всей серии не применилось. Можно проверить заново без повторной отправки.'
      :'Результат изменения всей серии не подтверждён. Проверьте серию в календаре и «Отправленных».';
     if(!id||(!verified&&!retry))return reloadAndReport(text);
     reset();
     const reopenedGen=openGeneration,current=()=>reopenedGen===openGeneration&&k===$('owner')?.value&&!writeWarning;
     try{await list(current,false);}catch{
      if(current())say(text+' Не удалось обновить список встреч: строки могут быть неактуальны.');
      return;
     }
     if(!current())return;
     say(text);
     if(![...select.children].some(option=>option.value===id))return;
     select.value=id;
     await open();
    });}finally{checking=false;}
   }:()=>{if(writeWarning)return;return run(async()=>{const unknown='Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';let result;
    try{result=await api.orgRecover(k,p.id);}catch(e){
     // API уже объясняет неопределённость для этих исходов и может не передать код.
     if(/не подтверждён\./.test(e?.message||''))throw e;
     say(unknown+(e?.message?' '+e.message:''));return;
    }
    await reloadAndReport(result?.missingChangeKey===true?'Результат операции не подтверждён: Exchange не вернул версию встречи. Ничего не отправлялось повторно.':result?.verified===true?(result.kind==='cancel'?'Отмена проверена':'Изменение проверено')+' чтением Exchange. Повторного уведомления не было.':result?.retry===true?'Встреча в Exchange не изменилась. Ничего не отправлялось повторно. Повторная отправка возможна только вручную.':unknown);});};
   box.append(b);pending?.append(box);}const occ=await api.occPending(k);if(!current())return;for(const p of occ){const box=elem('p',(p.kind==='occCancel'?'Отмена экземпляра':'Изменение экземпляра')+' '+(p.date||'')+(p.title?' «'+p.title+'»':'')+' — результат не подтверждён. '),btn=elem('button','Проверить чтением');btn.type='button';
   recoveryButtons.push(btn);writeButton(btn);
   btn.onclick=()=>{if(writeWarning)return;return run(async()=>{
    let x;
    try{x=await api.occRecover(k,p.id,p.index,p.date);}catch{/* Ошибка чтения не подтверждает результат. */}
    let text='Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';
    if(x!==null&&typeof x==='object'&&(p.kind==='occCancel'||p.kind==='occChange')){
     if(x.retry===true&&x.applied===false)text='При чтении состояние экземпляра совпало с исходным. Блокировка снята. Повтор возможен только вручную, с новым подтверждением.';
     else if(x.applied===true&&(!('retry' in x)||x.retry===false))text=(p.kind==='occCancel'?'Отмена экземпляра уже применена на сервере.':'Экземпляр уже изменён на сервере.')+' Повторной отправки не было.';
    }
    await reloadAndReport(text);
   });};box.append(btn);pending?.append(box);}if(showEmpty&&!r.items.length&&!r.pending.length&&!occ.length)say('В выбранном рабочем календаре нет ваших отправленных встреч.');}
 const weekdays={Monday:'Понедельник',Tuesday:'Вторник',Wednesday:'Среда',Thursday:'Четверг',Friday:'Пятница',Saturday:'Суббота',Sunday:'Воскресенье'};
 const months={January:'январь',February:'февраль',March:'март',April:'апрель',May:'май',June:'июнь',July:'июль',August:'август',September:'сентябрь',October:'октябрь',November:'ноябрь',December:'декабрь'};
 const positions={First:'1-й',Second:'2-й',Third:'3-й',Fourth:'4-й',Last:'последний'};
 function showSeries(d){
  const r=d.recurrence,b=r.range,e=d.exceptions;
  const step={Daily:'дн.',Weekly:'нед.',AbsoluteMonthly:'мес.',RelativeMonthly:'мес.',AbsoluteYearly:'г.',RelativeYearly:'г.'}[r.type];
  const pattern=[`интервал ${r.interval} ${step}`];
  if(r.days)pattern.push((r.index?positions[r.index]+' день: ':'')+r.days.map(day=>weekdays[day]).join(', '));
  if(r.firstDay)pattern.push('первый день недели: '+weekdays[r.firstDay]);
  if(r.dayOfMonth)pattern.push('число месяца: '+r.dayOfMonth);
  if(r.month)pattern.push('месяц: '+months[r.month]);
  const bounds='с '+b.start+(b.kind==='date'?' по '+b.end:b.kind==='count'?'; повторов: '+b.count:'; без даты окончания');
  // Заголовок отражает фактическую доступность: правка мастера ограничена темой и местом,
  // а в режиме чтения (включая TB163) остаётся только просмотр.
  const lines=['Мастер серии'+(d.canChange===true&&!writeWarning?' — изменение темы и места':' — только чтение'),`Тема: ${d.subject}`,`Организатор: ${d.owner}`,`${d.startLocal} — ${d.endLocal} (${d.startTz})`,
   `Место: ${d.location||'не указано'}`,'Повтор: '+pattern.join('; '),'Границы: '+bounds,
   e.modified||e.deleted?`Исключения: изменённых: ${e.modified}, удалённых: ${e.deleted}`:'Исключений нет',
   // Даты исключений уже посчитаны контроллером; без них счётчик бесполезен для организатора.
   ...(Array.isArray(d.exceptionLines)?d.exceptionLines:[]),
   'Известные адреса: '+(d.roster.addresses.join(', ')||'—')];
  if(d.roster.resources.length)lines.push('Ресурсы: '+d.roster.resources.join(', '));
  for(const id of ['orgSubject','orgLocation','orgStart','orgEnd'])set(id,'value','');
  set('orgRoster','hidden',true);set('orgAbout','textContent',lines.join('\n'));
  detailWarning='Состав серии может быть неполным. Это не список рассылки.';renderWarning();set('orgDetail','hidden',false);
 }
 function showSeriesCard(key,d,isCurrent){
  showSeries(d);
  if(masterEdit)resetMasterEdit();
  set('occBox','open',true);showOccFutureNotice(true);
  showMasterEdit(key,d,isCurrent);
  return showMasterRoster(key,d,isCurrent);
 }
 function allDayDates(start,end){
  const date=iso=>iso.slice(0,10).split('-').reverse().join('.');
  const last=new Date(end);last.setUTCDate(last.getUTCDate()-1);
  const firstDate=date(start),lastDate=date(last.toISOString());
  return 'Весь день: '+firstDate+(firstDate===lastDate?'':' — '+lastDate);
 }
 async function open(result=''){reset(result);const k=$('owner')?.value,id=$('orgEvent')?.value,gen=openGeneration;if(!k||!id)throw Error('Выберите отправленную встречу из своего календаря.');
  const isCurrent=()=>gen===openGeneration&&k===$('owner')?.value&&id===$('orgEvent')?.value;
  let d;
  try{
   const mode=updateWriteMode(isCurrent);if(mode&&!await mode)return;
   d=await api.orgInspect(k,id);
  }catch(e){if(!isCurrent())return;throw e;}
  if(!isCurrent())return;
  if(d.kind==='seriesReadOnly'){showSeriesCard(k,d,isCurrent);return;}
  if(isSeriesRow($('orgEvent')?.selectedOptions?.[0]?.dataset)){
   set('occBox','open',true);showOccFutureNotice(true);
   showMasterEdit(k,d,isCurrent);
  }

  active=d;const when=d.allDay===true?allDayDates(d.start,d.end):dates(d.start,d.end);
  set('orgAbout','textContent',`${d.subject}\nОрганизатор: ${d.owner}\n${when}${d.location?'\nМесто: '+d.location:''}`);for(const p of d.att){const tr=elem('tr');tr.dataset.email=p.email;for(const text of [p.name&&p.name!==p.email?`${p.name} · ${p.email||'адрес не определён'}`:p.email||'Адрес не определён',role[p.role],status[p.status]||'Нет данных',p.time?new Date(p.time).toLocaleString():'—'])tr.append(elem('td',text));$('orgRoster')?.tBodies?.[0]?.append(tr);}set('orgDetail','hidden',false);
  const pendingWarning=d.pending?'Есть неподтверждённая операция.'+(writeWarning?'':' Проверьте её без повторной отправки.'):'';
  detailWarning=d.allDay===true?'Встреча на весь день: изменение и отмена из этого окна недоступны'+(pendingWarning?'. '+pendingWarning:''):
   pendingWarning||(!d.complete?'Не все адреса удалось подтвердить. Доступен только просмотр.':(!d.canChange||!d.canCancel)?'Некоторые операции недоступны для этой встречи или учётной записи.':'');renderWarning();
  if(writeWarning||d.allDay===true)return;
  set('orgEdit','hidden',!d.canChange);set('orgCancelBox','hidden',!d.canCancel);set('orgSubject','value',d.subject);set('orgLocation','value',d.location);set('orgStart','value',formatLocal(new Date(d.start)));set('orgEnd','value',formatLocal(new Date(d.end)));RosterUI.start(d);if(d.canChange)PlannerUI.setEdit(d);}
 function originalOrDate(el,old){return el.value===formatLocal(new Date(old))&&!PlannerUI.guard()?old:localIso(el);}
 async function prepare(kind){if(writeWarning)return;const d=active,k=$('owner')?.value,gen=openGeneration;if(!d||!k)throw Error('Откройте встречу заново.');let g=null,v;
  if(d.allDay===true||!(kind==='cancel'?d.canCancel:d.canChange))return;
  if(kind==='cancel'){const reason=$('orgReason');if(!reason)throw Error('Откройте встречу заново.');v={reason:reason.value};}
  else{const subject=$('orgSubject'),location=$('orgLocation'),start=$('orgStart'),end=$('orgEnd');if(!subject||!location||!start||!end)throw Error('Откройте встречу заново.');g=PlannerUI.guard();v={subject:subject.value,location:location.value,start:g?localIso(start):originalOrDate(start,d.start),end:g?localIso(end):originalOrDate(end,d.end)};const members=RosterUI.draft();if(members){v.members=members;if($('rosterNotifyAll')?.checked)v.notifyAll=true;}}
 const current=()=>gen===openGeneration&&k===$('owner')?.value&&d===active;
 try{
  const view=await api.orgPreview(k,d.id,d.stamp,kind,v,g||{});
  if(!current())return;
  review(view);
 }catch(e){if(!current())return;if(g)PlannerUI.invalidate();throw e;}
 }
 function reviewOrg(v){const c=v.kind==='cancel',a=v.old;let lines=[c?'Отмена встречи для всех участников':'Обновление существующей встречи',`Ящик организатора: ${v.owner}`];if(c)lines.push(`Тема: ${a.subject}`,dates(a.start,a.end),`Причина: ${v.reason||'не указана'}`);else{lines.push(`Тема: ${v.subject}`);if(a.subject!==v.subject)lines.push(`Прежняя тема: ${a.subject}`);if(a.start!==v.start||a.end!==v.end)lines.push(`Было: ${dates(a.start,a.end)}`,`Будет: ${dates(v.start,v.end)}`);else lines.push(dates(v.start,v.end));if(a.location!==v.location)lines.push(`Место: ${a.location||'не указано'} → ${v.location||'не указано'}`);if(v.proposal){lines.push(`Предложил участник: ${v.proposal.from||'адрес не определён'}`+(v.proposal.responseType&&v.proposal.responseType!=='Unknown'?` (ответ: ${status[v.proposal.responseType]||'нет данных'})`:''),'Принятие изменит время для всех и разошлёт обновление всем участникам.');}}
  if(c&&RosterUI.changed())lines.push('Черновые изменения состава не применены. Отмена адресована сохранённым участникам.');if(v.audience){const a=v.audience;lines.push(a.mode==='SendToChangedAndSaveCopy'?'Рассылка: только добавленным и исключённым адресатам.':'Рассылка: всем затронутым адресатам, включая остающихся.');for(const [title,arr] of [['Приглашение',a.added],['Отмена участия',a.removed],['Обновление',a.updates],['Без письма',a.silent]])lines.push(title+': '+(arr.join(', ')||'—'));for(const x of a.moved)lines.push('Смена роли: '+x.email+' · '+role[x.from]+' → '+role[x.to]);}else lines.push('Получатели: '+v.recipients.join(', '));if(v.resources.length)lines.push('Ресурсы: '+v.resources.join(', '));if(v.optionalConflicts?.length)lines.push('Необязательным участникам время может не подойти: '+v.optionalConflicts.join(', '));const text=$('reviewText'),send=$('send'),controls=$('controls'),panel=$('review');if(!text||!send||!controls||!panel)throw Error('Не удалось показать подтверждение.');text.textContent=lines.join('\n');send.textContent=c?'Отменить встречу и уведомить всех':v.audience?.mode==='SendToChangedAndSaveCopy'?'Обновить состав и уведомить изменённых адресатов':'Отправить обновление всем';controls.hidden=true;panel.hidden=false;
  // Общий статус остаётся видимым за пределами скрытой карточки организатора.
  if(c)say('Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.\n'+text.textContent);
  // Без введённой причины показываем сводку целиком и в окне подтверждения.
  if(c&&!v.reason&&$('status')?.textContent)text.textContent=$('status').textContent;
 }
 async function finish(v,r,report=say){
  const occCancel=v.kind==='occCancel',occ=v.kind==='occurrence'||occCancel,mode=v.audience?.mode;
  const audience=occ
   ?(v.audience==='SendToNone'?' Письма не запрашивались.':v.audience==='SendToAllAndSaveCopy'?' Запрошено уведомление всех участников.':'')
   :(mode==='SendToChangedAndSaveCopy'?' Рассылка запрошена: только добавленным и исключённым адресатам.':mode==='SendToAllAndSaveCopy'?' Рассылка запрошена: всем затронутым адресатам.':'');
  if(r.duplicate){
   const readback=r.verified===true?' Первоначальный результат проверен чтением.':r.verified===false?' Первоначальный результат чтением не подтверждён.':'';
   return reloadAndReport('Повторная отправка не выполнялась.'+audience+readback,report);
  }
  if(occ){
   const operation=occCancel?'отмену':'изменение';
   const differentSlot=r.slotStatus==='different-slot';
   const text=differentSlot
    ?(r.ackIdDiffers===true?'Внимание: идентификатор элемента в подтверждении Exchange отличается от идентификатора выбранного экземпляра.':'Внимание: ответ Exchange не подтверждает, что речь идёт о выбранном экземпляре.')+` Был отправлен запрос на ${operation} только выбранного экземпляра. Ничего не отправляется повторно. Проверьте состояние чтением.`
    :r.verified
     ?(occCancel?'Exchange принял отмену. Отменён только выбранный экземпляр, серия осталась.':'Exchange принял обновление. Изменён только выбранный экземпляр. Изменение проверено повторным чтением.')
     :`Exchange принял запрос на ${operation} только выбранного экземпляра. Изменение в календаре пока не подтверждено повторным чтением.`;
   return reloadAndReport(text+(differentSlot&&v.audience==='SendToNone'?'':audience),report);
  }
  const cancel=v.kind==='cancel';
  const text=cancel&&r.slotStatus==='different-slot'
   ?'Внимание: идентификатор элемента в ответе Exchange на запрос об отмене отличается от идентификатора выбранной встречи. Ничего не отправляется повторно. Проверьте состояние чтением Exchange.'
   :r.verified?(cancel?'Exchange принял отмену. Встреча больше не активна в календаре организатора.':'Exchange принял обновление. Изменения в исходной встрече проверены.'):'Exchange принял операцию. Изменение в календаре пока не подтверждено повторным чтением.';
  const identity=cancel&&r.slotStatus==='unverified'?' Идентификатор элемента в подтверждении Exchange не подтверждён.':'';
  const scope=cancel?(r.slotStatus==='verified'?' Отмена адресована всем участникам.':' Запрос был адресован всем участникам.'):'';
  return reloadAndReport(text+identity+scope+audience);}
 // api.js переводит коды в текст, а previewListedOccurrence добавляет общий префикс.
 const occRefusalPrefix='Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. ';
 const occRefusals=[
  ['OrganizerRights','Нет права на операцию либо Exchange не дал полный проверяемый список получателей.','Недостаточно прав для операции с экземпляром.'],
  ['Stale','Организатор или Exchange изменил встречу. Откройте её заново.','Данные экземпляра устарели.'],
  ['SlotChanged','Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.','Не удалось подтвердить место экземпляра в серии.'],
  ['NotOrganizer','Эту команду может выполнить только организатор в своём основном календаре.','Выбранный ящик не принадлежит организатору.'],
  ['RosterInvalid','Не удалось однозначно определить состав. Откройте встречу заново.','Не удалось проверить состав экземпляра.'],
 ];
 function withOccRefusalText(preview){
  const hint=$('occHint'),original=hint?.textContent;
  return async kind=>{
   if(writeWarning)return;
   if(hint&&hint.textContent!==original)hint.textContent=original;
   if(!hint||(kind!=='occurrence'&&kind!=='occCancel')||$('occAudience')?.value!=='SendToNone')return preview(kind);
   try{return await preview(kind);}catch(e){
    if(e?.message?.startsWith(occRefusalPrefix)){
     const message=e.message.slice(occRefusalPrefix.length);
     const refusal=occRefusals.find(([code,legacy])=>message===legacy||message===code||message==='Не удалось выполнить операцию EWS: '+code);
     // Дополнительное уточнение в подсказке экземпляра.
     if(refusal)hint.textContent=original+' '+refusal[2];
    }
    throw e;
   }
  };
 }
 function bind(){const select=$('orgEvent'),warning=$('orgWarning'),detail=$('orgDetail');
  // Причина должна быть видна и до открытия карточки встречи.
  if(warning?.parentElement&&warning.parentElement===detail)detail.before?.(warning);
  // Результат подтверждения должен быть виден и без карточки серии.
  const editor=$('orgMasterEdit'),confirmation=$('orgMasterConfirmMessage');
  if(editor&&confirmation?.parentElement===editor)editor.after?.(confirmation);
  if(select)select.onchange=()=>{
   selectMeeting(select);
   const gen=openGeneration,owner=$('owner')?.value;
   const current=()=>gen===openGeneration&&owner===$('owner')?.value;
   return updateWriteMode(current)?.catch(e=>{if(current())say(e?.message||'Ошибка EWS');});
  };
  if(typeof previewListedOccurrence==='function')previewListedOccurrence=withOccRefusalText(previewListedOccurrence);
  const click=(id,fn)=>{const el=$(id);if(el)el.onclick=()=>run(fn);};
 click('orgMasterPreviewBtn',prepareMaster);
 click('orgMasterClearLocationBtn',()=>prepareMaster(true));
 click('orgMasterConfirmBtn',confirmMaster);
 syncMasterAvailability();
 for(const id of [...Object.values(masterFields),'orgMasterAudience'])$(id)?.addEventListener?.('input',()=>{
  if(masterPreview?.confirming)return;
  clearMasterPreview();syncMasterAvailability();
 });
 $('owner')?.addEventListener?.('change',()=>{
  if(masterEdit&&!masterEdit.isCurrent())resetMasterEdit();
  if(masterRoster&&!masterRoster.isCurrent())resetMasterRoster();
 });
  click('orgLoad',open);click('orgRefresh',async()=>{reset();const k=$('owner')?.value;if(!k)throw Error('Выберите ящик.');await api.refresh(k).catch(e=>{if(e?.code!=='NoPublication')throw e;});await list();});click('orgChange',()=>prepare('change'));
  const cancel=$('orgCancel');if(cancel)cancel.onclick=()=>{
   if(cancelReviewOpen())return;
   return run(async()=>{
    const owner=$('owner')?.value,gen=openGeneration;
    await prepare('cancel');
    // Фокусируем область после публикации сводки, не ставя фокус на кнопку отправки.
    if(gen===openGeneration&&owner===$('owner')?.value&&cancelReviewOpen())
     focusVisible($('review'),panel=>panel.setAttribute?.('tabindex','-1'));
   });
  };
  const back=$('cancel'),backHandler=back?.onclick;
  if(typeof backHandler==='function')back.onclick=function(...args){
   const restore=cancelReviewOpen();
   const result=backHandler.apply(this,args);
   if(restore)focusVisible($('orgCancel'));
   return result;
  };
  // work() очищает статус до вызова обработчика; сначала отзываем подтверждение.
  const beforeNavigation=(id,event)=>{
   const el=$(id),handler=el?.[event];if(typeof handler!=='function')return;
   el[event]=function(...args){
    if((typeof busy==='undefined'||!busy)&&(id!=='owner'||el.value))closeCancelReview();
    return handler.apply(this,args);
   };
  };
  for(const id of ['tabNew','tabPersonal','tabOrg','tabReply','orgLoad','orgRefresh'])beforeNavigation(id,'onclick');
  beforeNavigation('owner','onchange');
  for(const id of ['orgStart','orgEnd'])$(id)?.addEventListener('input',()=>PlannerUI.invalidate());}
 return {bind,reset,list,open,review:reviewOrg,isAction,finish};
})();
