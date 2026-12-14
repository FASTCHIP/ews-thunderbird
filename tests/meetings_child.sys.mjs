// Test only: interact with the real rendered controls without calling the add-on API.
export class EwsMeetQaChild extends JSWindowActorChild {
 receiveMessage(msg){const d=this.document,$=k=>d.getElementById(k),ev=()=>new this.contentWindow.Event('change',{bubbles:true});const v=msg.data||{};
  if(msg.name==='setRosterRole'){const row=[...d.querySelectorAll('#rosterMembers li')].find(x=>x.dataset.email===v.mail),s=row?.querySelector('select');if(!s)throw Error('Missing role control');s.value=v.role;s.dispatchEvent(ev());return true;}
  if(msg.name==='orgSelect'){const el=$('orgEvent'),o=[...el.options].find(x=>v.id?x.value===v.id:x.dataset.title===v.title);if(!o)throw Error('Missing organizer selection '+JSON.stringify(v));el.value=o.value;el.dispatchEvent(ev());$('orgLoad').click();return true;}
  if(msg.name==='stage'){for(const [id,value] of Object.entries(v)){const el=$(id);if(!el)throw Error('Missing fixture control '+id);if(el.tagName==='DETAILS')el.open=value;else if(el.type==='checkbox')el.checked=value;else el.value=value;el.dispatchEvent(new this.contentWindow.Event('input',{bubbles:true}));}return true;}
  if(msg.name==='selector'){const el=d.querySelector(v.selector);if(!el)throw Error('Missing fixture result '+v.selector);el.click();return true;}
  if(msg.name==='selectChange'){const el=$(v.id);if(el?.tagName!=='SELECT'||![...el.options].some(o=>o.value===v.value))throw Error('Missing fixture option '+v.id);el.value=v.value;el.dispatchEvent(ev());return true;}
  if(msg.name==='allDayState')return {checked:$('allDay').checked,datesVisible:!$('meetingDateRow').hidden&&!!$('meetingStartDate').getClientRects().length,
   message:$('recMessage').textContent,summary:$('recSummary').hidden?'':$('recSummary').textContent,
   recurrence:['recPattern','recInterval','recEndKind','recCount'].map(id=>$(id).value)};
  if(msg.name==='masterRosterState'){
   const panel=$('orgMasterRoster'),preview=$('orgMasterRosterPreviewBtn'),confirm=$('orgMasterRosterConfirmBtn'),notify=$('orgMasterRosterNotifyAll');
   const visible=el=>!!el?.getClientRects().length&&el.checkVisibility({visibilityProperty:true});
   const text=el=>(el?.textContent||'').trim();
   return {visible:visible(panel),heading:text(panel?.querySelector('h3')),
    headingVisible:visible(panel?.querySelector('h3')),previewVisible:visible(preview),previewDisabled:preview?.disabled,
    confirmVisible:visible(confirm),confirmDisabled:confirm?.disabled,confirmTextVisible:visible($('orgMasterRosterConfirmText')),
    notifyVisible:visible(notify)&&notify.type==='checkbox',notifyChecked:notify?.checked,
    notifyLabel:text(notify?.closest('label')),notifySeparate:!notify?.closest('label')?.querySelector('textarea'),
    roles:[...(panel?.querySelectorAll('textarea')||[])].filter(visible).map(el=>({label:text(el.closest('label')),value:el.value})),
    resultVisible:visible($('orgMasterRosterResult')),message:text($('orgMasterRosterMessage')),
    tokenVisible:/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\bBETA_READONLY\b/i.test(panel?.innerText||''),
    lists:[...($('orgMasterRosterAudience')?.querySelectorAll('ul')||[])].filter(visible).map(ul=>({
     label:ul.getAttribute('aria-label'),items:[...ul.children].map(text)}))};
  }
  if(msg.name==='masterRosterAddress'){
   const el=[...d.querySelectorAll('#orgMasterRoster textarea')].find(input=>input.closest('label')?.textContent.trim()===v.label);
   if(!el||el.matches(':disabled')||!el.getClientRects().length)throw Error('Missing active series role '+v.label);
   el.value=v.value;el.dispatchEvent(new this.contentWindow.Event('input',{bubbles:true}));return true;
  }
  if(msg.name==='masterRosterConfirmProbe'){
   const el=$('orgMasterRosterConfirmBtn');
   if(!el)return {attempts:1,clickEvents:0};
   if(!el.disabled||el.getClientRects().length)throw Error('Refusing to click an available series confirmation');
   let clickEvents=0;const count=()=>clickEvents++;
   el.addEventListener('click',count);try{el.click();}finally{el.removeEventListener('click',count);}
   return {attempts:1,clickEvents};
  }
  if(msg.name==='masterRosterWarningInput'){
   // OrganizerUI reads this upstream notice on card load; do not write to the panel under test.
   const notice=$('writeWarning'),old={text:notice.textContent,hidden:notice.hidden};
   notice.textContent=v.text;notice.hidden=v.hidden;return old;
  }
  if(msg.name==='dayStep'||msg.name==='dayStepState'){
   const buttons=[...$('planDayNav').querySelectorAll('button')];
   // These native text buttons take their accessible names from visible content.
   const name=b=>b.getClientRects().length&&!b.closest('[aria-hidden="true"], [inert]')&&!b.hasAttribute('aria-labelledby')
    ?(b.getAttribute('aria-label')||b.innerText).trim():'';
   if(msg.name==='dayStep'){const b=buttons.find(b=>name(b)===v.name);if(!b)throw Error('Missing day button '+v.name);b.click();return true;}
   return {buttons:buttons.map(b=>({name:name(b),type:b.getAttribute('type')})),
    selectionHidden:$('planSelection').hidden,selection:$('planSelection').textContent,legendHidden:$('planLegend').hidden,
    nearest:[...$('plannerPanel').querySelectorAll('button')].some(b=>b.textContent.trim()==='Ближайшее подходящее время')};
  }
  if(msg.name==='testAttachment'){
   const w=this.contentWindow,dt=new w.DataTransfer(),target=$(v.personal?'pAttachPick':'outAttachPick');
   dt.items.add(new w.File(['isolated fixture'],v.personal?'private-note.txt':'agenda.txt',{type:'text/plain'}));
   target.files=dt.files;target.dispatchEvent(ev());return true;
  }
  if(msg.name==='state')return {
   masterMessage:$('orgMasterMessage')?.textContent||'',masterEnabled:$('orgMasterEdit')?.hidden===false&&$('orgMasterPreviewBtn')?.disabled===false,
   masterConfirm:$('orgMasterConfirmBtn')?.hidden===false&&$('orgMasterConfirmBtn')?.disabled===false,
   switchPrompt:$('switchNotice')?.hidden===false?$('switchText')?.textContent||'':'',personalVisible:$('personalForm')?.hidden===false,
   meetingFile:$('outAttachList')?.textContent||'',privateFile:$('pAttachList')?.textContent||'',
   timelineCaption:d.querySelector('#timeline caption')?.textContent||'',directoryOpen:!!$('directoryPanel')?.open&&!!$('directoryQuery')?.getClientRects().length,plannerOpen:!!$('plannerPanel')?.open&&!!$('planCheck')?.getClientRects().length,planDate:$('planDate')?.value,orgStartDate:$('orgStart')?.value.slice(0,10),timelineSelected:[...d.querySelectorAll('#timeline button[aria-pressed=true]')].map(b=>+b.dataset.index),writeWarning:$('writeWarning')?.hidden?'':$('writeWarning')?.textContent||'',draftPeople:[...d.querySelectorAll('#rosterMembers li[data-email]')].map(e=>[e.dataset.email,e.dataset.role]),rosterStatus:$('rosterStatus')?.textContent||'',timeGate:!!$('rosterTimeGate')&&!$('rosterTimeGate').hidden,sendLabel:$('send')?.textContent||'',inEdit:$('addressPickers')?.parentElement?.id==='orgAddressHost',orgs:[...($('orgEvent')?.options||[])].map(o=>({title:o.dataset.title,id:o.value})),orgId:$('orgEvent')?.value,orgAbout:$('orgAbout')?.textContent||'',orgWarning:$('orgWarning')?.textContent||'',orgOpen:!!$('orgDetail')&&!$('orgDetail').hidden,orgEdit:!!$('orgEdit')&&!$('orgEdit').hidden,orgCancel:!!$('orgCancelBox')&&!$('orgCancelBox').hidden,orgCancelExpanded:!!$('orgCancelBox')?.open,orgStart:$('orgStart')?.value,orgEnd:$('orgEnd')?.value,orgAtt:[...d.querySelectorAll('#orgRoster tbody tr')].map(tr=>({mail:tr.dataset.email,cells:[...tr.cells].map(x=>x.textContent)})),orgPending:[...d.querySelectorAll('#orgPending button')].map(b=>b.dataset.item),contacts:[...d.querySelectorAll('#directoryHits li')].map(e=>e.dataset.email),contactText:$('directoryHits')?.textContent||'',directory:$('directoryMessage')?.textContent||'',rooms:[...d.querySelectorAll('#roomHits li')].map(e=>e.dataset.email),roomGroups:[...($('roomGroup')?.options||[])].map(e=>e.value),plan:$('planMessage')?.textContent||'',planDuration:$('planDuration')?.value,planFrom:$('planFrom')?.value,planGate:!!$('planTimeGate')&&!$('planTimeGate').hidden,slots:[...d.querySelectorAll('#planChoices button')].map(b=>+b.dataset.index),rows:[...d.querySelectorAll('#timeline tbody tr')].map(tr=>({mail:tr.dataset.email,code:[...tr.querySelectorAll('td')].map(e=>e.dataset.code).join('')})),resources:$('resources')?.value,start:$('start')?.value,end:$('end')?.value,owners:[...($('owner')?.options||[])].map(o=>o.textContent),owner:$('owner')?.selectedOptions?.[0]?.textContent,locked:$('owner')?.disabled,events:[...($('event')?.options||[])].map(o=>o.textContent),verbs:[...(d.querySelectorAll('#verbs button'))].map(b=>b.dataset.action),status:$('status')?.textContent||'',details:$('details')?.textContent||'',review:!$('review')?.hidden,reviewText:$('reviewText')?.textContent||'',ready:!!$('owner')&&!$('tabNew')?.disabled,sendDisabled:$('send')?.disabled};
  if(msg.name==='owner'){const opt=[...$('owner').options].find(o=>o.textContent===v.mail);if(!opt)throw Error('owner not found');$('owner').value=opt.value;$('owner').dispatchEvent(ev());return true;}
  if(msg.name==='draft'){for(const k of ['subject','start','end','required','location','body'])$(k).value=v[k];$('optional').value=v.optional||'';$('previewCreate').click();return true;}
  if(msg.name==='event'){const o=[...$('event').options].find(o=>v.id?o.value===v.id:o.textContent.includes(' — '+v.title+' ('));if(!o)throw Error('event not found: '+v.title);$('event').value=o.value;$('event').dispatchEvent(ev());$('loadEvent').click();return true;}
  if(msg.name==='action'){d.querySelector('#verbs button[data-action="'+v.action+'"]').click();return true;}
  if(msg.name==='click'){const b=$(v.id);if(!b)throw Error('button not found');b.click();if(v.twice)b.click();return true;}throw Error('Unknown test action');}
}
