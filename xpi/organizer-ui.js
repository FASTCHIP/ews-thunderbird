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
 let masterRoster=null,masterRosterPanel=null,listGeneration=0;
 let masterCardAdapter=null;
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
  set('orgMasterReviewHeading','hidden',true);
  set('orgMasterBackBtn','hidden',true);
  set('orgMasterBackBtn','onclick',null);
  writeButton($('orgMasterBackBtn'),true);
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
  masterEdit={key,source:$('orgEvent')?.value,id:d.id,stamp:d.stamp,canChange:d.canChange,isCurrent};
  set('orgMasterEdit','hidden',false);
  syncMasterAvailability();
 }
 function reviseSeriesEdit(){
  editRevision++;
  clearEditNotice();
 }
 function masterDraftChanged(){
  reviseSeriesEdit();
  clearMasterPreview();syncMasterAvailability();
 }
 function leaveMasterPreview(){
  if(!masterEdit)return;
  clearEditNotice();masterEdit.split?.invalidate();
  if(masterPreview&&!masterPreview.confirming)clearMasterPreview();
  const card=masterRoster;
  if(card&&(card.request?card.request.preview:!card.result.hidden)){
   clearMasterRosterResult(card);syncMasterRoster();
  }
 }
 const masterBlocked=()=>!!(writeWarning||$('writeWarning')?.textContent);
 const masterUncertain=e=>masterFault(e,'OrganizerUncertain',uncertainRosterMessage);
 function masterRequest(card){
  const generation=listGeneration,revision=editRevision,select=$('orgEvent'),option=select?.selectedOptions?.[0];
  const current=()=>masterEdit===card&&card.isCurrent()&&!masterBlocked()&&revision===editRevision&&
   select===$('orgEvent')&&option===select?.selectedOptions?.[0];
  return {generation,current};
 }
 function masterOwnerLine(owner){
  const address=typeof owner==='string'&&!/[\r\n\v\f\u0085\u2028\u2029]/.test(owner)?owner.trim():'';
  return `Ящик организатора: ${address||'не указан'}`;
 }
 async function reviewMaster(opener,clearLocation){
  const keepsFocus=()=>typeof document!=='undefined'&&(document.activeElement===opener||
   document.body&&document.activeElement===document.body);
  const startedHere=keepsFocus();
  let ready;
  await run(async()=>{
   const preview=await prepareMaster(clearLocation);
   if(!preview||masterPreview!==preview)return;
   // Правка состава меняет общую ревизию, но не должна мешать отзыву этой сводки.
   const canDismiss=()=>masterPreview===preview&&!preview.confirming&&masterEditorVisible()&&
    !(typeof busy!=='undefined'&&busy)&&available('orgMasterBackBtn');
   set('orgMasterBackBtn','onclick',()=>{
    if(!canDismiss())return;
    clearMasterPreview();
    if(masterEdit?.isCurrent())focusVisible(opener);
   });
   if(startedHere&&keepsFocus())ready=()=>canDismiss()&&preview.current()&&available('orgMasterConfirmBtn');
  });
  if(ready?.()&&keepsFocus())focusVisible($('orgMasterReviewHeading'));
 }
 async function prepareMaster(clearLocation){
  const card=masterEdit;
  if(masterBlocked()||!card?.isCurrent()||card.previewPending||masterPreview?.confirming)return;
  if(clearLocation){
   if(!masterEditorVisible()||masterUnavailable(card))return;
   set('orgMasterLocation','value','');
  }
  masterDraftChanged();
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
  const preview=masterRequest(card);masterPreview=preview;
  const current=()=>masterPreview===preview&&preview.current()&&(!clearLocation||masterEditorVisible());
  card.previewPending=true;
  syncMasterAvailability();
  let view;
  try{view=await api.orgMasterPreview(card.key,card.id,card.stamp,draft);}
  catch(e){
   if(!current())return;
   if(masterUncertain(e)){
    masterMessage('Есть неподтверждённая операция с серией. Сначала проверьте её без повторной отправки.');
    await refreshPending(preview.generation,current);
    return;
   }
   masterMessage(masterFault(e,'MasterNotifyAllRequired')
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
  const lines=[masterOwnerLine(view.owner),
   `Тема: ${show(view.old.subject)} → ${show(view.values.subject)}`,
   `Место: ${show(view.old.location)} → ${show(view.values.location)}`,
   `Уведомления: ${masterAudiences[view.audience]}.`];
  const groups=view.audienceGroups;
  if(Array.isArray(groups?.notified)&&Array.isArray(groups?.silent)){
   lines.push(`Письмо уйдёт: ${groups.notified.join(', ')||'—'}`,`Без уведомления: ${groups.silent.join(', ')||'—'}`);
   lines.push(externalNote({recipients:groups.notified}).replace(/^\n/,''));
  }
  lines.push('Ничего не сохранено и не отправлено.');
  masterMessage(lines.join('\n'));
  preview.view=view;
  set('orgMasterReviewHeading','hidden',false);
  writeButton($('orgMasterBackBtn'),false);
  set('orgMasterBackBtn','hidden',false);
  writeButton($('orgMasterConfirmBtn'),false);
  set('orgMasterConfirmBtn','hidden',false);
  set('orgMasterConfirmMessage','hidden',false);
  return preview;
 }
 async function confirmMaster(){
  const card=masterEdit,preview=masterPreview,view=preview?.view;
  if(masterBlocked()||!card?.isCurrent()||masterUnavailable(card)||!view||preview.confirming)return;
  const request=masterRequest(card);
  preview.confirming=true;
  writeButton($('orgMasterBackBtn'),true);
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
   text=masterUncertain(e)?uncertain:masterFault(e,'BETA_READONLY')?'В Thunderbird 163 запись в Exchange отключена.':e?.message||uncertain;
  }
  if(masterPreview!==preview||!request.current())return;
  if(!verified){
   clearMasterPreview(text);syncMasterAvailability();
   return refreshPending(request.generation,request.current);
  }
  const select=$('orgEvent'),id=select.value;
  reset(text);
  const gen=openGeneration,current=()=>gen===openGeneration&&card.key===$('owner')?.value&&!masterBlocked();
  try{await list(current,false);}catch(e){if(current())throw e;return;}
  if(!current()||![...select.children].some(option=>option.value===id))return;
  select.value=id;
  await open(text);
 }
 const masterRosterRoles=[['required','Required','Обязательные участники'],
  ['optional','Optional','Необязательные участники'],['resources','Resource','Ресурсы']];
 const masterRosterLists=[['added','Приглашённые'],['updates','Обновлённые / изменённые'],
  ['removed','Отменённые'],['silent','Без уведомления']];
 const masterRosterModes={SendToChangedAndSaveCopy:'только добавленные и исключённые адресаты',
  SendToAllAndSaveCopy:'все затронутые адресаты, включая остающихся'};
 const masterRosterReadOnly='В Thunderbird 163 запись в Exchange отключена. Подтверждение состава недоступно.';
 const uncertainRosterMessage=/^Результат операции пока не подтверждён\./;
 const masterRosterRefusals=[
  ['Stale','Данные серии устарели. Откройте карточку заново.',/^Организатор или Exchange изменил встречу\./],
  ['ErrorStaleObject','Данные серии устарели. Откройте карточку заново.',/^Сервер уже изменил эту версию встречи\./],
  ['OrganizerRights','Нет прав на изменение состава или состав неполон.',/^Нет права на операцию либо Exchange/],
  ['NotOrganizer','Изменять состав может только организатор.',/^Эту команду может выполнить только организатор/],
  ['WrongFolder','Серия не в календаре выбранного ящика.',/^Приглашение находится не в папке выбранного владельца/],
  ['OrganizerUncertain','Есть неподтверждённая операция. Сначала проверьте её без повторной отправки.',uncertainRosterMessage],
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
  card.preview=null;
  if(card.back){card.back.onclick=null;card.back.hidden=true;writeButton(card.back,true);}
  card.message.removeAttribute?.('aria-describedby');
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
   card.back.hidden=!!(reason||card.request||!card.preview);
   writeButton(card.back,card.back.hidden);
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
  const back=confirm?elem('button','Назад, не изменять состав'):null;
  const card={key,id:d.id,stamp:d.stamp,canChange:d.canChange,isCurrent,fields,editors,notify,button,message,result,back,confirm,
   initial:Object.fromEntries(Object.entries(editors).map(([name,input])=>[name,input.value])),
   initialNotify:notify.checked,request:null,token:null,readOnly:false};
  masterRoster=card;
  masterRosterPanel.replaceChildren();
  for(const node of [elem('h3','Состав всей серии'),hint,fields,button,message,result])masterRosterPanel.append(node);
  if(confirm){
   back.type='button';back.id='orgMasterRosterBackBtn';masterRosterPanel.append(back);
   confirm.type='button';confirm.id='orgMasterRosterConfirmBtn';
   confirm.setAttribute('aria-describedby','orgMasterRosterConfirmText');
   confirm.onclick=()=>run(()=>confirmMasterRoster(card));masterRosterPanel.append(confirm);
  }
  masterRosterPanel.hidden=false;
  const edited=()=>{
   if(masterRoster!==card)return;
   reviseSeriesEdit();PlannerUI.invalidate?.();clearMasterRosterResult(card);syncMasterRoster();
  };
  for(const input of Object.values(editors))input.addEventListener('input',edited);
  notify.addEventListener('change',edited);
  button.onclick=()=>reviewMasterRoster(card);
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
 async function reviewMasterRoster(card){
  const keepsFocus=()=>document.activeElement==null||document.activeElement===card.button||document.activeElement===document.body;
  const startedHere=keepsFocus();
  let ready;
  await run(async()=>{
   const preview=await prepareMasterRoster(card);
   if(!preview||preview!==card.preview)return;
   const current=()=>masterRoster===card&&card.preview===preview&&card.isCurrent()&&!card.request&&
    !(typeof busy!=='undefined'&&busy)&&!masterBlocked()&&!masterRosterUnavailable(card)&&
    !$('orgPanel')?.hidden&&!$('orgDetail')?.hidden&&!masterRosterPanel.hidden&&
    [card.button,card.message,card.result].every(availableElement)&&
    (!card.confirm||availableElement(card.back)&&availableElement(card.confirm));
   if(card.back)card.back.onclick=()=>{
    if(!current())return;
    clearMasterRosterResult(card);syncMasterRoster();focusVisible(card.button);
   };
   if(startedHere&&keepsFocus())ready=current;
  });
  if(ready?.()&&keepsFocus())focusVisible(card.message);
 }
 async function prepareMasterRoster(card){
  if(masterRoster!==card||!card.isCurrent()||card.request||masterRosterUnavailable(card))return;
  if(masterRosterNeedsSlot(card))return;
  reviseSeriesEdit();
  clearMasterRosterResult(card);
  const request={preview:true,generation:listGeneration};card.request=request;syncMasterRoster();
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
   audience.append(elem('p',externalNote({recipients:[...a.added,...a.removed,...a.updates]}).replace(/^\n/,'')));
   card.result.append(elem('p',masterOwnerLine(view.owner)));
   card.result.append(audience);
   list(card.result,'Перемещения между ролями',a.moved.map(x=>`${x.email} · ${role[x.from]} → ${role[x.to]}`));
   if(card.confirm){
    const text=elem('p','Подтвердите изменение состава всей серии и отправку указанных уведомлений.');
    text.id='orgMasterRosterConfirmText';card.result.append(text);card.token=view.token;
   }
   card.result.hidden=false;
   card.message.setAttribute('aria-describedby',card.result.id);
   card.message.textContent='Предпросмотр готов. Ничего не сохранено и не отправлено.';
   card.preview=request;
   return request;
  }catch(e){
   if(!current())return;
   card.message.textContent=masterRosterError(card,e,'Не удалось получить предпросмотр состава серии.');
   card.message.focus?.();
   if(masterFault(e,'OrganizerUncertain',uncertainRosterMessage))await refreshRosterPending(card,request);
  }finally{if(card.request===request){card.request=null;if(masterRoster===card)syncMasterRoster();}}
 }
 async function refreshRosterPending(card,request){
  if(card.readOnly)return;
  return refreshPending(request.generation,()=>masterRoster===card&&card.isCurrent()&&!request.invalidated&&!masterBlocked());
 }
 async function refreshPending(generation,current){
  if(generation!==listGeneration)return;
  try{await list(current,false,true);}catch{/* Сохраняем прежний список и сообщение о неподтверждённом результате. */}
 }
 async function confirmMasterRoster(card){
  const token=card.token;
  if(masterRoster!==card||!card.isCurrent()||card.request||!token||masterRosterUnavailable(card))return;
  if(masterRosterNeedsSlot(card))return;
  const checked=!!PlannerUI.guard?.();
  card.token=null;
  card.preview=null;
  const request={generation:listGeneration};card.request=request;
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
   if(!failed||masterFault(error,'OrganizerUncertain',uncertainRosterMessage)){
    card.request=request;syncMasterRoster();
    try{await refreshRosterPending(card,request);}finally{card.request=null;}
    if(masterRoster!==card)return;
   }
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
 const singleReviewPending=()=>typeof pending!=='undefined'&&(pending?.kind==='cancel'||pending?.kind==='change')&&!pending.proposal;
 const singleReviewOpen=()=>singleReviewPending()&&$('review')?.hidden===false;
 function focusVisible(el,prepare){
  if(typeof el?.focus!=='function'||el.disabled||el.isConnected===false)return;
  for(let node=el;node;node=node.parentElement){
   if(node.hidden||(node.tagName==='DETAILS'&&!node.open))return;
  }
  prepare?.(el);
  el.focus();
 }
 function closeSingleReview(){
  if(!singleReviewPending()||typeof resetReview!=='function')return false;
  resetReview();
  set('reviewText','textContent','');
  // При отказе от перехода work() не запустится: вернём доступ к выбору ящика.
  if(typeof lock==='function'&&!busy)lock(false);
  return true;
 }
 const singleFields=['orgSubject','orgLocation','orgStart','orgEnd'];
 const occFields=['occDate','occStart','occEnd','occAudience'];
 let occEdit=null;
 function beginOccurrence(select){
  if(!select?.value)return;
  occEdit={source:select.value,owner:$('owner')?.value,
   initial:Object.fromEntries(occFields.map(id=>[id,$(id)?.value]))};
 }
 function leaveOccurrencePreview(){
  if(typeof invalidateOccurrencePreview==='function')invalidateOccurrencePreview();
 }
 function reviseOccurrence(){
  // Первая строка списка может быть выбрана браузером без события change.
  const select=$('orgEvent');
  if(!occEdit&&select?.value)occEdit={source:select.value,owner:$('owner')?.value,initial:{}};
  reviseSeriesEdit();
 }
 let initialEdit=null,lastEdit=null,editRevision=0;
 const available=id=>availableElement($(id));
 function availableElement(el){
  // На время inspect общий lock отключает поля, но их значения по-прежнему важны.
  if(!el||el.readOnly||el.disabled&&!(typeof busy!=='undefined'&&busy)||el.isConnected===false)return false;
  for(let node=el;node;node=node.parentElement)if(node.hidden)return false;
  return true;
 }
 function unsavedEdit(){
  // При выборе другой строки или проверке ящика селектор временно не совпадает с карточкой.
  if(masterEdit){
   if(writeWarning||masterUnavailable(masterEdit)||$('orgPanel')?.hidden)return editKey({});
   const changes={};
   if(masterEditorVisible()&&available('orgMasterEdit')){
    for(const id of [...Object.values(masterFields),'orgMasterAudience']){
     if(available(id)&&$(id).value)changes[id]=$(id).value;
    }
   }
   // Только реальные поля этой карточки: в других режимах разделения нет.
   for(const {node,before} of masterEdit.split?.fields||[]){
    if(availableElement(node)&&node.value!==before)changes[node.id]=node.value;
   }
   const card=masterRoster;
   if(card&&!masterRosterUnavailable(card)&&availableElement(masterRosterPanel)){
    for(const [name,input] of Object.entries(card.editors)){
     if(availableElement(input)&&input.value!==card.initial[name])changes[name]=input.value;
    }
    if(availableElement(card.notify)&&card.notify.checked!==card.initialNotify)changes.notifyAll=card.notify.checked;
   }
   return editKey(changes,'series:');
  }
  if(!initialEdit||!active||writeWarning||!available('orgDetail'))return editKey({});
  const changes={};
  const compare=id=>{
   if(available(id)&&$(id).value!==initialEdit[id])changes[id]=$(id).value;
  };
  if(active.canChange&&available('orgEdit')){
   singleFields.forEach(compare);
   if(available('rosterPanel')){
    compare('rosterEmail');
    if(RosterUI.changed?.()){
     changes.members=['Required','Optional','Resource'].map(role=>RosterUI.list(role));
     if(available('rosterNotifyAll'))changes.notifyAll=$('rosterNotifyAll').checked;
    }
   }
  }
  if(active.canCancel&&available('orgCancelBox'))compare('orgReason');
  return editKey(changes);
 }
 function editKey(changes,prefix=''){
  if(occEdit&&!writeWarning&&!$('orgPanel')?.hidden&&available('occBox')){
   const fields=occFields.filter(id=>available(id)&&$(id).value!==(occEdit.initial[id]??''));
   if(fields.length){
    prefix=prefix&&Object.keys(changes).length?'series+occ:':'occ:';
    for(const id of fields)changes[id]=$(id).value;
   }
  }
  // Наружу отдаём только номер ревизии, без содержимого полей и адресов.
  const snapshot=Object.keys(changes).length?JSON.stringify(changes):null;
  if(snapshot!==lastEdit){lastEdit=snapshot;editRevision++;}
  return snapshot===null?null:prefix+editRevision;
 }
 function clearEditNotice(){
  if(typeof pendingSwitch!=='undefined'&&pendingSwitch?.edit!=null){pendingSwitch=null;hideSwitch();}
 }
 function navigateEditor(id,proceed){
  const select=$('orgEvent'),changing=id==='orgEvent',target=select?.value;
  const locked=typeof busy!=='undefined'&&busy;
  leaveOccurrencePreview();
  if(locked&&occEdit&&!masterEdit&&!initialEdit){
   if(changing)select.value=occEdit.source;
   return;
  }
  if(masterEdit){
   leaveMasterPreview();
   if(locked||masterRoster?.request&&!masterRoster.request.preview){
    if(changing)select.value=masterEdit.source;
    syncMasterAvailability();return;
   }
  }
  if(locked&&initialEdit&&typeof pending!=='undefined'&&pending){
   if(changing)select.value=initialEdit.source;
   return;
  }
  if(!locked&&initialEdit&&closeSingleReview())say('');
  const edit=unsavedEdit();
  if(edit==null)return proceed();
  const context=masterEdit||initialEdit||occEdit,source=context.source,owner=masterEdit?masterEdit.key:context.owner;
  if(changing)select.value=source;
  if(masterEdit)syncMasterAvailability();
  // Откат выбора не должен оживить уже запрошенный предпросмотр.
  if(locked){if(changing)openGeneration++;else return;}
  clearEditNotice();
  if(typeof warnSwitch!=='function'||!select||select.value!==source||owner!==$('owner')?.value)return;
  const gen=openGeneration,card=active;
  const action=id==='orgPending'?'проверить результат операции без повторной отправки':
   changing?'выбрать другую встречу':id==='orgLoad'?'открыть встречу заново':'обновить список встреч';
  const navigate=()=>{
   if(gen!==openGeneration||active!==card||owner!==$('owner')?.value||select!==$('orgEvent')||select.value!==source)return;
   if(edit!==unsavedEdit())return;
   const rows=Array.from(select.options??select.children??[]);
   if(![source,target].every(value=>value&&rows.some(row=>row.value===value)))return;
   if(changing)select.value=target;
   return proceed();
  };
  const occurrence=edit.includes('occ:');
  warnSwitch({edit,origin:bound,epoch,action,navigate},
   occurrence?`Чтобы ${action}, нужно отбросить несохранённые изменения ${edit.startsWith('series+')?'серии и ':''}экземпляра.`:
   masterEdit?`Чтобы ${action}, нужно отбросить несохранённые изменения серии.`:
   `Чтобы ${action}, нужно отбросить несохранённые изменения встречи, включая причину отмены.`,
   occurrence?'Остаться в редакторе экземпляра':masterEdit?'Остаться в редакторе серии':'Остаться в редакторе встречи');
 }
 let endSeries=null;
 function lifecycle(key,d,isCurrent){
  endSeries?.();
  if(typeof api==='undefined'||!('seriesStage' in api)||typeof api.seriesStage!=='function'||writeWarning||!d.stamp)return;
  const panel=$('orgDetail'),root=elem('section'),message=elem('p'),review=elem('div');
  root.className='series-actions';root.setAttribute('aria-label','Управление сроком серии');message.setAttribute('role', 'status');
  const date=$('occDate'),note=elem('textarea'),label=elem('label','Причина отмены (необязательно)');
  const remaining=elem('input');remaining.id='seriesRemaining';remaining.type='number';remaining.min='1';remaining.max='366';remaining.step='1';
  remaining.addEventListener('input',changed);
  const nextFields=elem('fieldset'),nextTitle=elem('input'),nextPlace=elem('input'),ordinary=elem('div');
  nextFields.append(elem('legend','Этот и следующие'));
  for(const [input,suffix,title,initial] of [[nextTitle,'Subject','Тема новой серии',d.subject],[nextPlace,'Location','Место новой серии',d.location]]){
   input.type='text';input.id='seriesSplit'+suffix;input.maxLength=255;input.defaultValue=input.value=initial||'';
   const caption=elem('label',title);caption.append(input);nextFields.append(caption);
   input.addEventListener('input',()=>{reviseSeriesEdit();changed();});
  }
  nextFields.append(elem('p','Выберите исходную дату в разделе выше. Новая серия унаследует адресатов, обычные файлы и часовой пояс. Если у серии нет даты окончания, новая часть также будет бессрочной. При одинаковых адресатах можно сохранить связь с серией, в том числе с разными файлами и текстом HTML или RTF. Каждый шаг требует подтверждения. До сверки файлов уведомление не отправляется.'));
  note.maxLength=4000;note.rows=2;label.append(note);
  let working=false,current=null,gen=0;
  const editor=masterEdit;
  if(editor&&d.canChange)editor.split={fields:[nextTitle,nextPlace].map(node=>({node,before:node.value})),invalidate:changed};
  function clear(){
   const old=current;current=null;gen++;review.replaceChildren();if(old)api.changeDiscard(old.token).catch(()=>{});
  }
  function changed(){
   if(current){clear();message.textContent='Условия изменились. Подготовьте новый обзор.';}
   else gen++; // даже A → B → A в ожидании ответа отменяет запрос обзора
  }
  function dispose(){
   if(editor?.split?.invalidate===changed)delete editor.split;
   clear();date?.removeEventListener?.('input',changed);note.value='';root.replaceChildren();root.remove?.();if(endSeries===dispose)endSeries=null;
  }
  root.addEventListener('ews-binding-revoked',dispose,{once:true});
  endSeries=dispose;date?.addEventListener('input',changed);note.addEventListener('input',changed);
  const live=()=>endSeries===dispose&&isCurrent()&&!document.hidden&&root.isConnected&&!root.closest('[hidden]')&&
   !writeWarning&&!$('writeWarning')?.textContent&&!(typeof busy!=='undefined'&&busy)&&!(typeof pending!=='undefined'&&pending);
  function button(title,where,run){
   const node=elem('button',title);node.type='button';where.append(node);
   node.addEventListener('click',async()=>{
    if(working||!live()||!root.contains(node)||node.disabled||node.closest('[hidden]'))return;
    node.disabled=true;working=true;
    try{await run(node);}catch{if(live())message.textContent='Не удалось подтвердить результат. Не отправляйте повторно.';}
    finally{working=false;if(node.isConnected)node.disabled=false;}
   });return node;
  }
  const report=res=>{
   if(!live())return;
   if(res?.status==='stepReady'||res?.status==='uncertain')ordinary.hidden=true;
   if(['verified','matches','stepReady','uncertain'].includes(res?.status))resume.hidden=res.status!=='stepReady';
   message.textContent=({stepReady:'Часть разделения проверена. Операция ещё не закончена. Выберите «Проверить следующий шаг». Автоматической отправки нет.',verified:'Изменение серии подтверждено чтением. Обновите календарь.',matches:'Состояние совпадает. Повторной отправки не было.',
    uncertain:'Результат не подтверждён. Не повторяйте отправку. Используйте сверку.',none:'Незавершённых операций нет.'})[res?.status]||
    'Операция недоступна. Проверьте права, версию, получателей и исключения. Для завершения выберите исходную дату не первой встречи.';
  };
  async function stage(kind){
   clear();const serial=gen,cancel=kind==='cancelAll',resize=kind==='remaining',input=cancel?note:date;
   const separate=kind==='splitIsolated',split=kind==='split'||separate,follow=kind==='splitNext';
   const readValue=()=>split?JSON.stringify({date:date.value,subject:nextTitle.value,location:nextPlace.value}):
    follow?'':resize?input.value+':'+remaining.value:input.value;
   if(!split&&!follow&&!ordinary.hidden&&(nextTitle.value!==nextTitle.defaultValue||nextPlace.value!==nextPlace.defaultValue)){
    message.textContent='Сначала завершите изменения новой части или верните исходные тему и место.';return;
   }
   if(split&&(!date.value||!nextTitle.value.trim())){message.textContent='Нужны исходная дата и тема новой серии.';return;}
   const value=readValue();
   if(resize&&(!remaining.value||!remaining.validity.valid)){message.textContent='Введите целое число встреч от 1 до 366.';return;}
   const check=()=>live()&&value===readValue()&&serial===gen&&(!resize||root.contains(remaining))&&(!split||root.contains(nextTitle)&&root.contains(nextPlace)&&!nextFields.closest('[hidden]'))&&(!follow||!resume.hidden);
   message.textContent='Проверяем права, правило и адресатов…';
   const view=await api.seriesStage(key,d.id,d.stamp,kind,value);
   if(!check()){if(view?.token)await api.changeDiscard(view.token);return;}
   if(view?.status!=='review'){
    if(split||follow){message.textContent=follow?'Сверьте все части. Если версия, роли или исключения изменились, продолжать нельзя. Не повторяйте отправку.':
     separate?'Отдельные встречи недоступны. Проверьте дату, права, зону, адресатов, форматы и привязку файлов. Если остались только исключения, оставьте исходные тему и место.':
     'Для одной новой серии нужны одинаковые адресаты, проверенные даты и обычные файлы без встроенных частей. При различиях выберите «Разделить с отдельными встречами».';return;}
    return report(view);
   }
   const caption=follow?view.summary.split('\n')[0]:separate?'Создать первую часть':split?'Создать новую часть':cancel?'Подтвердить отмену всей серии':resize?'Подтвердить число встреч':'Подтвердить завершение серии';
   if(follow&&!['Перенести экземпляр','Применить пропуск','Удалить файл экземпляра','Добавить файл экземпляра','Уведомить о файлах экземпляра','Создать следующий диапазон','Создать отдельную встречу','Завершить исходную серию'].includes(caption)){
    await api.changeDiscard(view.token);message.textContent='Неизвестный шаг. Отправки не было.';return;
   }
   current=view;const summary=elem('pre',view.summary);review.append(summary);message.textContent='Проверьте область изменения и всех получателей.';
   const back=button(follow?'Отложить этот шаг':'Оставить серию',review,()=>{clear();message.textContent=follow?'Шаг не отправлен. Уже внесённые изменения сохранены.':'Серия не изменена.';});
   button(caption,review,async node=>{
    if(!check()||current!==view||node.parentNode!==review||!review.contains(summary)||summary.closest('[hidden]')||summary.textContent!==view.summary){clear();return;}
    current=null;clear();message.textContent='Отправляем и сверяем…';report(await api.changeCommit(view.token));
   });back.focus();
  }
  root.append(elem('h3','Управление серией'),elem('p','Укажите исходную дату экземпляра в часовом поясе серии. При переносах или пропусках нельзя менять длину или отменять весь ряд. Для разделения даты проверяются отдельно.'));
  if(d.canChange){
   button('Завершить перед выбранной датой',ordinary,()=>stage('endBefore'));
   const future=elem('label','Сколько встреч оставить с выбранной даты, включая её (1–366)');
   future.append(remaining);ordinary.append(future);
   button('Проверить новое число встреч',ordinary,()=>stage('remaining'));
   button('Разделить: этот и следующие',nextFields,()=>stage('split'));
   nextFields.append(elem('p','Если отличаются участники или есть встроенные изображения, создайте отдельные встречи. Обычные даты останутся в непересекающихся диапазонах. Изменённые встречи потеряют связь с серией. На пропуски приглашений не будет.'));
   button('Разделить с отдельными встречами',nextFields,()=>stage('splitIsolated'));ordinary.append(nextFields);
  }
  if(d.canCancel){ordinary.append(label);button('Проверить отмену всей серии',ordinary,()=>stage('cancelAll'));}
  root.append(ordinary);
  const resume=button('Проверить следующий шаг',root,()=>stage('splitNext'));resume.hidden=!d.splitReady;
  if(d.splitPending)message.textContent=d.splitReady?'Разделение начато. Проверьте следующий шаг.':'Разделение не завершено. Сначала сверьте обе части серии.';
  button('Сверить состояние серии',root,async()=>{clear();report(await api.seriesReconcile(key,d.id));});
  root.append(message,review);panel.append(root);
 }
 let calendarExpansion=null;
 function clearExceptionDates(){
  const old=calendarExpansion;calendarExpansion=null;
  if(!old)return;
  old.body.textContent='';old.box.open=false;old.box.hidden=true;
  old.box.replaceChildren();old.box.remove?.();
 }
 function showExceptionDates(d){
  clearExceptionDates();
  const parent=$('orgDetail'),text=d.exceptionAllUtc;
  if(!parent?.append||!d.exceptionSummaryUtc||typeof text!=='string'||!text.trim()||text.length>12000)return;
  const box=elem('details'),body=elem('pre',text);
  box.className='series-exceptions-all';
  box.setAttribute('aria-label','Все даты исключений');
  if(body.style){body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';}
  box.append(elem('summary','Показать все переносы и пропуски (UTC)'),body);
  calendarExpansion={box,body};parent.append(box);
 }
 function reset(result=''){
  endSeries?.();clearExceptionDates();
  clearEditNotice();
  leaveOccurrencePreview();
  occEdit=null;
  for(const id of occFields)set(id,'value','');
  initialEdit=lastEdit=null;
  for(const id of singleFields)set(id,'value','');
  if(closeSingleReview())say('');
  openGeneration++;active=null;
  masterCardAdapter?.revoke();
  if(typeof revokeOrganizerMasterCard==='function')revokeOrganizerMasterCard();
  resetMasterEdit(result);resetMasterRoster();RosterUI.clear();PlannerUI.setEdit(null);for(const id of ['orgDetail','orgEdit','orgCancelBox']){const el=$(id);if(el)el.hidden=true;}set('orgRoster','hidden',false);const cancel=$('orgCancelBox'),reason=$('orgReason');if(cancel)cancel.open=false;if(reason)reason.value='';detailWarning='';renderWarning();set('orgAbout','textContent','');set('occMessage','textContent','');showOccFutureNotice(false);$('orgRoster')?.tBodies?.[0]?.replaceChildren();}
 function selectMeeting(select){
  const row=select?.selectedOptions?.[0]?.dataset;
  const explicit=!occEdit&&isSeriesRow(row)?$('occDate')?.value:'';
  reset();
  beginOccurrence(select);
  if(!isSeriesRow(row))return;
  showOccFutureNotice(true);
  const box=$('occBox');if(!box)return;
  box.hidden=false;box.open=true;
  const date=$('occDate');if(!date)return;
  if(explicit)date.value=explicit;
  else if(row.dateOnly==='true')date.value=recDate(row.start)?row.start:'';
  else if(date.value===''&&row.start&&row.startTz){
   // Это только подсказка: у перенесённого исключения исходная дата может отличаться.
   const start=Date.parse(row.start);
   if(Number.isFinite(start))try{
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:row.startTz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(start);
    const part=key=>parts.find(p=>p.type===key).value;
    date.value=part('year')+'-'+part('month')+'-'+part('day');
   }catch(e){if(!(e instanceof RangeError))throw e;}
  }
  if(occEdit&&!explicit)occEdit.initial.occDate=date.value;
  date.focus?.();
 }
 async function reloadAndReport(text,report=say){reset();try{await list(null,false);}catch{text+=' Не удалось обновить список встреч: строки могут быть неактуальны.';}report(text);}
 async function list(guard,showEmpty=true,pendingOnly=false){
  const k=$('owner')?.value,select=$('orgEvent'),pending=$('orgPending');
  if(pendingOnly&&(!pending||!guard?.()))return;
  const generation=++listGeneration,buttons=[],boxes=[];
  if(!pendingOnly){select?.replaceChildren();pending?.replaceChildren();recoveryButtons=buttons;}
  const current=()=>generation===listGeneration&&k===$('owner')?.value&&(!guard||guard())&&
   (!pendingOnly||pending===$('orgPending')&&select===$('orgEvent'));
  function bindRecovery(box,button,recover){
   buttons.push(button);writeButton(button);
   box.append(button);if(pendingOnly)boxes.push(box);else pending?.append(box);
   let checking=false;
   const availableNow=()=>!writeWarning&&!$('writeWarning')?.textContent&&k===$('owner')?.value&&
    recoveryButtons.includes(button)&&pending===$('orgPending')&&button.isConnected!==false&&
    Array.from(pending?.children??[]).includes(box)&&Array.from(box.children).includes(button);
   button.onclick=()=>{
    if(checking||!availableNow())return;
    if(button.disabled){if(typeof busy!=='undefined'&&busy)leaveMasterPreview();return;}
    const gen=openGeneration,card=active,value=select.value;
    const option=()=>Array.from(select.options??select.children??[]).find(row=>row.value===value);
    const selected=option();
    // Проверяем ту же карточку и строку и после подтверждения, и после чтения.
    const sameCard=()=>availableNow()&&gen===openGeneration&&card===active&&
     select===$('orgEvent')&&select.value===value&&option()===selected;
    return navigateEditor('orgPending',async()=>{
     if(checking||button.disabled||!sameCard())return;
     const edit=unsavedEdit(),stillCurrent=()=>sameCard()&&edit===unsavedEdit();
     checking=true;
     try{await run(()=>recover(stillCurrent));}finally{checking=false;}
    });
   };
  }
  if(!pendingOnly){const mode=updateWriteMode(current);if(mode&&!await mode)return;}
  if(!k||!select)return;const r=await api.orgList(k);if(!current())return;
  if(!pendingOnly)for(const v of r.items){
   const o=elem('option');let when;
   if(v.dateOnly===true){
    o.dataset.dateOnly='true';
    when=(recDate(v.start)?v.start:'—')+' (весь день)';
   }else{
    const start=new Date(v.start);
    when=Number.isFinite(start.getTime())?localInstant(start):'—';
   }
   o.textContent=when+' — '+v.title;
   o.value=v.id;o.dataset.title=v.title;o.dataset.start=v.start;
   const type=v.type??v.itemType,tz=v.seriesTimeZone??v.startTz;
   if(type)o.dataset.type=type;if(tz)o.dataset.startTz=tz;
   select.append(o);
  }
  for(const p of r.pending){
   if(!p)continue;
   if(p.kind==='split'){
    const box=elem('p','Не завершено разделение серии. '),btn=elem('button','Сверить разделение без отправки');btn.type='button';
    bindRecovery(box,btn,async stillCurrent=>{
     const reply=await api.seriesReconcile(k,p.id);
     if(stillCurrent())return reloadAndReport(reply?.status==='matches'?'Все части серии подтверждены. Повтора не было.':
      reply?.status==='stepReady'?'Шаг подтверждён. Откройте исходную серию для следующего шага.':'Разделение не подтверждено. Не повторяйте отправку.');
    });continue;
   }
   if(p.kind==='endBefore'||p.kind==='cancelAll'||p.kind==='remaining'){
    const box=elem('p',(p.kind==='cancelAll'?'Отмена всей серии':p.kind==='remaining'?'Изменение числа встреч':'Досрочное завершение серии')+' — результат неизвестен. ');
    const btn=elem('button','Сверить серию без повторной отправки');btn.type='button';
    bindRecovery(box,btn,async stillCurrent=>{
     const reply=await api.seriesReconcile(k,p.id);
     if(stillCurrent())return reloadAndReport(reply?.status==='matches'?'Состояние серии совпадает. Повторной отправки не было.':
      'Изменение серии не подтверждено. Проверьте календарь и «Отправленные». Не повторяйте отправку.');
    });continue;
   }
   const rosterChange=p.kind==='masterRosterChange',master=rosterChange||p.kind==='masterChange';
   const scope=rosterChange?'состава участников всей серии':'всей серии';
   const title=p.title?' «'+p.title+'»':'',date=p.start?new Date(p.start).toLocaleString():'';
   const box=elem('p',master
    ?'Изменение '+scope+' не подтверждено: Exchange мог применить его. Повторно не отправляется; проверьте серию в календаре и «Отправленных»'+(title||date?'. Серия'+title+(date?' ('+date+')':'')+'.':'')+' '
    :(p.kind==='cancel'?'Отмена':'Изменение')+title+(date?' (встреча '+date+')':'')+' — результат ещё не подтверждён. ');
   const b=elem('button','Проверить без повторной отправки');b.type='button';b.dataset.item=p.id;
   bindRecovery(box,b,master?async stillCurrent=>{
     // В списке может быть экземпляр, а в pending — идентификатор мастера.
     const id=masterEdit?.id===p.id&&masterEdit.isCurrent()?select.value:'';
     let result;
     try{result=await api.orgRecover(k,p.id);}catch(e){if(stillCurrent())throw e;return;}
     if(!stillCurrent())return;
     const verified=result?.verified===true,retry=result?.applied===false&&result?.retry===true;
     const text=result?.verified===false&&result?.missingChangeKey===true
      ?'Exchange не вернул ChangeKey серии — результат не подтверждён. Повторной отправки не было.'
      :verified?'Изменение '+scope+' подтверждено чтением Exchange. Повторной отправки не было.'
      :retry?'Изменение '+scope+' не применилось. Можно проверить заново без повторной отправки.'
      :'Результат изменения '+scope+' не подтверждён. Проверьте серию в календаре и «Отправленных».';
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
   }:async stillCurrent=>{
    const unknown='Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';let result;
    try{result=await api.orgRecover(k,p.id);}catch(e){
     if(!stillCurrent())return;
     // API уже объясняет неопределённость для этих исходов и может не передать код.
     if(/не подтверждён\./.test(e?.message||''))throw e;
     say(unknown+(e?.message?' '+e.message:''));return;
    }
    if(!stillCurrent())return;
    await reloadAndReport(result?.missingChangeKey===true?'Результат операции не подтверждён: Exchange не вернул версию встречи. Ничего не отправлялось повторно.':result?.verified===true?(result.kind==='cancel'?'Отмена проверена':'Изменение проверено')+' чтением Exchange. Повторного уведомления не было.':result?.retry===true?'Встреча в Exchange не изменилась. Ничего не отправлялось повторно. Повторная отправка возможна только вручную.':unknown);
   });
  }
  const occ=await api.occPending(k);if(!current())return;for(const p of occ){const box=elem('p',(p.kind==='occCancel'?'Отмена экземпляра':'Изменение экземпляра')+' '+(p.date||'')+(p.title?' «'+p.title+'»':'')+' — результат не подтверждён. '),btn=elem('button','Проверить чтением');btn.type='button';
   bindRecovery(box,btn,async stillCurrent=>{
    let x;
    try{x=await api.occRecover(k,p.id,p.index,p.date);}catch{/* Ошибка чтения не подтверждает результат. */}
    if(!stillCurrent())return;
    let text='Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.';
    if(x!==null&&typeof x==='object'&&(p.kind==='occCancel'||p.kind==='occChange')){
     if(x.retry===true&&x.applied===false)text='При чтении состояние экземпляра совпало с исходным. Блокировка снята. Повтор возможен только вручную, с новым подтверждением.';
     else if(x.applied===true&&(!('retry' in x)||x.retry===false))text=(p.kind==='occCancel'?'Отмена экземпляра уже применена на сервере.':'Экземпляр уже изменён на сервере.')+' Повторной отправки не было.';
    }
    await reloadAndReport(text);
   });
  }
  if(pendingOnly){
   if(!current())return;
   pending.replaceChildren();recoveryButtons=buttons;
   for(const box of boxes)pending.append(box);
  }
  if(showEmpty&&!r.items.length&&!r.pending.length&&!occ.length)say('В загруженной копии календаря отправленных встреч не найдено. За пределами загруженного периода встречи могут быть.');
 }
 const weekdays={Monday:'Понедельник',Tuesday:'Вторник',Wednesday:'Среда',Thursday:'Четверг',Friday:'Пятница',Saturday:'Суббота',Sunday:'Воскресенье'};
 const months={January:'январь',February:'февраль',March:'март',April:'апрель',May:'май',June:'июнь',July:'июль',August:'август',September:'сентябрь',October:'октябрь',November:'ноябрь',December:'декабрь'};
 const positions={First:'1-й',Second:'2-й',Third:'3-й',Fourth:'4-й',Last:'последний'};
 function showSeries(d){
  const r=d.recurrence,b=r.range,e=d.exceptions;
 // Старые карточки передают только численные счётчики.
 const modified=d.exceptionLists?.modified===false?'неизвестно':e.modified;
 const deleted=d.exceptionLists?.deleted===false?'неизвестно':e.deleted;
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
   modified||deleted?`Исключения: изменённых: ${modified}, удалённых: ${deleted}`:'Исключений нет'];
  if(typeof d.exceptionSummaryUtc==='string'&&d.exceptionSummaryUtc.trim()){
   lines.push('Время исключений (UTC):',d.exceptionSummaryUtc);
  }
  if(Array.isArray(d.exceptionLines)&&d.exceptionLines.length){
   let zone;
   try{zone=Intl.DateTimeFormat().resolvedOptions().timeZone;}catch{}
   lines.push('Даты исключений — часовой пояс компьютера'+(zone?': '+zone:''),...d.exceptionLines);
  }
  lines.push('Известные адреса: '+(d.roster.addresses.join(', ')||'—'));
  if(d.roster.resources.length)lines.push('Ресурсы: '+d.roster.resources.join(', '));
  for(const id of ['orgSubject','orgLocation','orgStart','orgEnd'])set(id,'value','');
  set('orgRoster','hidden',true);set('orgAbout','textContent',lines.join('\n'));
  showExceptionDates(d);
  detailWarning='Состав серии может быть неполным. Это не список рассылки.';renderWarning();set('orgDetail','hidden',false);
 }
 function showSeriesCard(key,d,isCurrent){
  showSeries(d);
  if(masterEdit)resetMasterEdit();
  set('occBox','open',true);showOccFutureNotice(true);
  showMasterEdit(key,d,isCurrent);
  lifecycle(key,d,isCurrent);
  return showMasterRoster(key,d,isCurrent);
 }
 function allDayDates(days){
  const {start,end}=days??{},unknown='Весь день: —';
  if(typeof start!=='string'||typeof end!=='string')return unknown;
  const first=recDate(start),last=recDate(end);
  if(!first||!last||last<=first)return unknown;
  const date=iso=>iso.slice(0,10).split('-').reverse().join('.');
  last.setUTCDate(last.getUTCDate()-1);
  const firstDate=date(start),lastDate=date(last.toISOString());
  return 'Весь день: '+firstDate+(firstDate===lastDate?'':' — '+lastDate);
 }
 async function open(result=''){
  const select=$('orgEvent'),k=$('owner')?.value,id=select?.value;
  const hint=occEdit&&occEdit.owner===k&&occEdit.source===id&&occEdit.initial.occDate;
  reset(result);const gen=openGeneration;if(!k||!id)throw Error('Выберите отправленную встречу из своего календаря.');
  if(hint)set('occDate','value',hint);
  beginOccurrence(select);
  const isCurrent=()=>gen===openGeneration&&k===$('owner')?.value&&id===$('orgEvent')?.value;
  let d;
  try{
   const mode=updateWriteMode(isCurrent);if(mode&&!await mode)return;
   d=await (masterCardAdapter??api).orgInspect(k,id);
  }catch(e){if(!isCurrent())return;throw e;}
  if(!isCurrent())return;
  if(d.kind==='seriesReadOnly'){showSeriesCard(k,d,isCurrent);return;}
  if(isSeriesRow($('orgEvent')?.selectedOptions?.[0]?.dataset)){
   set('occBox','open',true);showOccFutureNotice(true);
   showMasterEdit(k,d,isCurrent);
  }

  active=d;const when=d.allDay===true?allDayDates(d.allDayDates):timedInvitationRange(d.start,d.end);
  set('orgAbout','textContent',`${d.subject}\nОрганизатор: ${d.owner}\n${when}${d.location?'\nМесто: '+d.location:''}`);for(const p of d.att){const tr=elem('tr');tr.dataset.email=p.email;for(const text of [p.name&&p.name!==p.email?`${p.name} · ${p.email||'адрес не определён'}`:p.email||'Адрес не определён',role[p.role],status[p.status]||'Нет данных',p.time?new Date(p.time).toLocaleString():'—'])tr.append(elem('td',text));$('orgRoster')?.tBodies?.[0]?.append(tr);}set('orgDetail','hidden',false);
  const pendingWarning=d.pending?'Есть неподтверждённая операция.'+(writeWarning?'':' Проверьте её без повторной отправки.'):'';
  detailWarning=d.allDay===true?'Встреча на весь день: изменение и отмена из этого окна недоступны'+(pendingWarning?'. '+pendingWarning:''):
   pendingWarning||(!d.complete?'Не все адреса удалось подтвердить. Доступен только просмотр.':(!d.canChange||!d.canCancel)?'Некоторые операции недоступны для этой встречи или учётной записи.':'');renderWarning();
  if(writeWarning||d.allDay===true)return;
  set('orgEdit','hidden',!d.canChange);set('orgCancelBox','hidden',!d.canCancel);set('orgSubject','value',d.subject);set('orgLocation','value',d.location);set('orgStart','value',formatLocal(new Date(d.start)));set('orgEnd','value',formatLocal(new Date(d.end)));RosterUI.start(d);if(d.canChange)PlannerUI.setEdit(d);
  if(!masterEdit&&(d.canChange||d.canCancel))initialEdit={source:id,owner:k,...Object.fromEntries(
   [...singleFields,'orgReason','rosterEmail'].map(id=>[id,$(id)?.value]))};
 }

 const singleNotice='Результат операции пока не подтверждён. Повторной рассылки не будет. Используйте «Проверить без повторной отправки» и сверьтесь с календарём и отправленными сообщениями в Exchange.';
 const singleUncertain=e=>e?.code==='OrganizerUncertain'||(e?.code===undefined&&
  (typeof e==='string'?e:e?.message)===singleNotice);
 function singleRequest(){
  if(!initialEdit||masterEdit)return;
  const {owner,source}=initialEdit,card=active,gen=openGeneration,select=$('orgEvent');
  const selected=()=>select?.selectedOptions?select.selectedOptions[0]:
   Array.from(select?.options??select?.children??[]).find(o=>o.value===source);
  const option=selected(),origin=typeof epoch==='undefined'?null:epoch;
  const sameOwner=()=>owner===$('owner')?.value&&(origin===null||origin===epoch)&&!$('orgPanel')?.hidden;
  const fields=[...singleFields,'orgReason','rosterEmail'];
  const snapshot=()=>JSON.stringify([fields.map(id=>$(id)?.value),$('rosterNotifyAll')?.checked,
   ['Required','Optional','Resource'].map(role=>RosterUI.list?.(role))]);
  const draft=snapshot();
  const sameCard=()=>sameOwner()&&gen===openGeneration&&card===active;
  const current=()=>sameCard()&&select===$('orgEvent')&&
   source===select?.value&&option===selected()&&!masterBlocked()&&
   (typeof meetingWritesBlocked!=='function'||!meetingWritesBlocked())&&draft===snapshot();
  return {sameOwner,sameCard,current,generation:listGeneration};
 }
 async function reportSingle(request,confirmed){
  const {current,sameOwner,generation}=request;
  if(!sameOwner())return;
  if(request.sameCard())PlannerUI.invalidate?.();
  if(current()&&generation===listGeneration){
   const read=refreshPending(generation,current),reading=listGeneration;
   await read;
   if(current()&&reading===listGeneration){
    say(singleNotice);
    focusVisible($('status'),el=>el.setAttribute?.('tabindex','-1'));
    return;
   }
  }
  // Правки отменяют чтение журнала, но не предупреждение об уже отправленной операции.
  if(confirmed&&sameOwner())say(singleNotice);
 }

 function originalOrDate(el,old){return el.value===formatLocal(new Date(old))&&!PlannerUI.guard()?old:localIso(el);}
 async function prepare(kind,keepsFocus){if(writeWarning)return;const d=active,k=$('owner')?.value,gen=openGeneration;if(!d||!k)throw Error('Откройте встречу заново.');let g=null,v;
  if(d.allDay===true||!(kind==='cancel'?d.canCancel:d.canChange))return;
  if(typeof pendingSwitch!=='undefined'&&pendingSwitch?.navigate)clearEditNotice();
  if(kind==='cancel'){const reason=$('orgReason');if(!reason)throw Error('Откройте встречу заново.');v={reason:reason.value};}
  else{const subject=$('orgSubject'),location=$('orgLocation'),start=$('orgStart'),end=$('orgEnd');if(!subject||!location||!start||!end)throw Error('Откройте встречу заново.');g=PlannerUI.guard();v={subject:subject.value,location:location.value,start:g?localIso(start):originalOrDate(start,d.start),end:g?localIso(end):originalOrDate(end,d.end)};const members=RosterUI.draft();if(members){v.members=members;if($('rosterNotifyAll')?.checked)v.notifyAll=true;}}
 const generation=reviewGeneration,previous=pending;
 const current=(expected=previous)=>gen===openGeneration&&k===$('owner')?.value&&d===active&&
  generation===reviewGeneration&&pending===expected;
 const request=singleRequest();
 let view;
 try{
  const manual=kind==='change'&&!g&&RosterUI.manual?.();
  view=await api.orgPreview(k,d.id,d.stamp,kind,v,g||{});
  // Скрытие формы может сбросить фокус с выбранного пользователем элемента на body.
  const canFocus=keepsFocus?.();
  if(!current())return;
  review(view);
  if(manual&&view.kind==='change'&&!view.proposal)
   $('reviewText').textContent+='\nВремя выбрано вручную без проверки занятости.';
  if(request&&view?.kind===kind&&!view.proposal&&typeof singleReviews!=='undefined')
   singleReviews.set(view,e=>singleUncertain(e)&&reportSingle(request,true));
  if(canFocus&&view?.kind===kind&&!view.proposal){
   const text=$('reviewText')?.textContent;
   return ()=>current(view)&&singleReviewOpen()&&text&&available('reviewText')&&$('reviewText').textContent===text&&keepsFocus();
  }
 }catch(e){
  // При ошибке отображения review уже мог установить pending.
  if(!current()&&!current(view))return;
  if(view&&pending===view)closeSingleReview();
  if(request&&singleUncertain(e))return reportSingle(request,false);
  if(g)PlannerUI.invalidate();throw e;
 }
 }
 function reviewOrg(v){const c=v.kind==='cancel',a=v.old;let lines=[c?'Отмена встречи для всех участников':'Обновление существующей встречи',`Ящик организатора: ${v.owner}`];
  const range=({start,end})=>`${localInstant(new Date(start))} — ${localInstant(new Date(end))}`;
  lines.push(`Тема: ${c?a.subject:v.subject}`);
  if(!c&&a.subject!==v.subject)lines.push(`Прежняя тема: ${a.subject}`);
  lines.push(`Часовой пояс компьютера: ${zoneName()}`);
  if(c)lines.push(range(a),`Причина: ${v.reason||'не указана'}`);
  else{
   if(a.start!==v.start||a.end!==v.end)lines.push(`Было: ${range(a)}`,`Будет: ${range(v)}`);
   else lines.push(range(v));
   if(a.location!==v.location)lines.push(`Место: ${a.location||'не указано'} → ${v.location||'не указано'}`);if(v.proposal){lines.push(`Предложил участник: ${v.proposal.from||'адрес не определён'}`+(v.proposal.responseType&&v.proposal.responseType!=='Unknown'?` (ответ: ${status[v.proposal.responseType]||'нет данных'})`:''),'Принятие изменит время для всех и разошлёт обновление всем участникам.');}}
  if(c&&RosterUI.changed())lines.push('Черновые изменения состава не применены. Отмена адресована сохранённым участникам.');if(v.audience){const a=v.audience;lines.push(a.mode==='SendToChangedAndSaveCopy'?'Рассылка: только добавленным и исключённым адресатам.':'Рассылка: всем затронутым адресатам, включая остающихся.');for(const [title,arr] of [['Приглашение',a.added],['Отмена участия',a.removed],['Обновление',a.updates],['Без письма',a.silent]])lines.push(title+': '+(arr.join(', ')||'—'));for(const x of a.moved)lines.push('Смена роли: '+x.email+' · '+role[x.from]+' → '+role[x.to]);}else lines.push('Получатели: '+v.recipients.join(', '));if(v.resources.length)lines.push('Ресурсы: '+v.resources.join(', '));if(v.optionalConflicts?.length)lines.push('Необязательным участникам время может не подойти: '+v.optionalConflicts.join(', '));
  if(c||v.kind==='change')lines.push(externalNote({recipients:v.recipients}).replace(/^\n/,''));
  const text=$('reviewText'),send=$('send'),controls=$('controls'),panel=$('review');if(!text||!send||!controls||!panel)throw Error('Не удалось показать подтверждение.');text.textContent=lines.join('\n');send.textContent=c?'Отменить встречу и уведомить всех':v.audience?.mode==='SendToChangedAndSaveCopy'?'Обновить состав и уведомить изменённых адресатов':'Отправить обновление всем';controls.hidden=true;panel.hidden=false;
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
   reviseOccurrence();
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
 function revokeMasterCard(){masterCardAdapter?.revoke();}
 function bind(adapter=null){const select=$('orgEvent'),warning=$('orgWarning'),detail=$('orgDetail');
  if(masterCardAdapter!==adapter)revokeMasterCard();
  masterCardAdapter=adapter;
  if(adapter&&typeof window!=='undefined')window.addEventListener('pagehide',revokeMasterCard);
  if(typeof window!=='undefined')window.addEventListener?.('pagehide',()=>{endSeries?.();clearExceptionDates();});
  const occurrenceChanged=()=>{reviseOccurrence();leaveOccurrencePreview();};
  for(const id of occFields)for(const event of ['input','change'])$(id)?.addEventListener?.(event,occurrenceChanged);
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
 for(const [id,clearLocation] of [['orgMasterPreviewBtn',false],['orgMasterClearLocationBtn',true]]){
  const opener=$(id);if(opener)opener.onclick=()=>reviewMaster(opener,clearLocation);
 }
 click('orgMasterConfirmBtn',confirmMaster);
 syncMasterAvailability();
 const masterInput=()=>{if(masterEdit&&!masterPreview?.confirming)masterDraftChanged();};
 for(const id of [...Object.values(masterFields),'orgMasterAudience'])$(id)?.addEventListener?.('input',masterInput);
 $('orgMasterAudience')?.addEventListener?.('change',masterInput);
 for(const id of ['orgEvent','owner'])$(id)?.addEventListener?.('input',()=>{leaveOccurrencePreview();leaveMasterPreview();});
 $('owner')?.addEventListener?.('change',()=>{
  if(masterEdit&&masterEdit.key!==$('owner')?.value){
   if(typeof bound==='string'&&bound===masterEdit.key+'|manage')return leaveMasterPreview();
   else resetMasterEdit();
  }
  if(masterRoster&&!masterRoster.isCurrent())resetMasterRoster();
 });
  click('orgLoad',open);click('orgRefresh',async()=>{reset();const k=$('owner')?.value;if(!k)throw Error('Выберите ящик.');await api.refresh(k).catch(e=>{if(e?.code!=='NoPublication')throw e;});await list();});
  const preview=(button,kind)=>async()=>{
   if(singleReviewOpen())return;
   const keepsFocus=()=>!document.activeElement||document.activeElement===document.body||document.activeElement===button;
   let ready;
   await run(async()=>{ready=await prepare(kind,keepsFocus);});
   if(ready?.()&&!busy&&$('cancel')?.disabled===false&&$('send')?.disabled===false){
    focusVisible($('reviewHeading'));
   }
  };
  for(const [id,kind] of [['orgChange','change'],['orgCancel','cancel']]){
   const button=$(id);if(button)button.onclick=preview(button,kind);
  }
  const back=$('cancel'),backHandler=back?.onclick;
  if(typeof backHandler==='function')back.onclick=function(...args){
   const restore=singleReviewOpen()&&$(pending.kind==='change'?'orgChange':'orgCancel');
   const result=backHandler.apply(this,args);
   if(restore)focusVisible(restore);
   return result;
  };
  // work() очищает статус до вызова обработчика; сначала отзываем подтверждение.
  const beforeNavigation=(id,event)=>{
   const el=$(id),handler=el?.[event];if(typeof handler!=='function')return;
   el[event]=function(...args){
    // Даже после отката селектора не публикуем ответ, полученный в момент смены ящика.
    if(id==='owner'&&active&&!masterEdit&&typeof busy!=='undefined'&&busy&&typeof bound==='string'&&el.value!==bound.split('|')[0])openGeneration++;
    if(id==='orgEvent'||id==='orgLoad'||id==='orgRefresh')return navigateEditor(id,()=>handler.apply(this,args));
    if(id!=='tabOrg'){leaveOccurrencePreview();leaveMasterPreview();}
    if((typeof busy==='undefined'||!busy)&&(id!=='owner'||el.value))closeSingleReview();
    return handler.apply(this,args);
   };
  };
  for(const id of ['tabNew','tabPersonal','tabOrg','tabReply','orgLoad','orgRefresh'])beforeNavigation(id,'onclick');
  beforeNavigation('owner','onchange');
  beforeNavigation('orgEvent','onchange');
  for(const id of ['orgStart','orgEnd'])$(id)?.addEventListener('input',()=>PlannerUI.invalidate());}
 return {bind,reset,list,open,review:reviewOrg,isAction,finish,unsavedEdit};
})();
