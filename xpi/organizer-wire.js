/* Organizer operations on an existing calendar item. No network, filesystem or identity overrides. */
var OrganizerWire=(()=>{
 'use strict';const {esc,wrap,shape,kids,one,txt,messages,key,m,t,Fault}=Ews;
 const fail=c=>{throw new Fault(c);},roles=[['RequiredAttendees','Required'],['OptionalAttendees','Optional'],['Resources','Resource']];
 const prop={PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String'},marker='<t:ExtendedFieldURI '+Object.entries(prop).map(([k,v])=>`${k}="${v}"`).join(' ')+'/>';
 const fields=['item:ParentFolderId','item:Subject','item:ResponseObjects','item:EffectiveRights','calendar:UID','calendar:Start','calendar:End','calendar:IsMeeting','calendar:IsCancelled','calendar:IsRecurring','calendar:CalendarItemType','calendar:MeetingRequestWasSent','calendar:IsAllDayEvent','calendar:MyResponseType','calendar:Location','calendar:Organizer',...roles.map(x=>'calendar:'+x[0])];
 function ref(s){if(typeof s!=='string'||!s||s.length>4096||/[\x00-\x1f]/.test(s))fail('InvalidId');return esc(s);}
 function text(v,n,required=false,multiline=false){if(typeof v!=='string'||v.length>n||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(v)||/[\uD800-\uDFFF]/u.test(v)||(!multiline&&/[\n\r\t]/.test(v))||(required&&!v.trim()))fail('InvalidDraft');return v;}
 function instant(s,strict=false){if(typeof s!=='string'||!(strict?/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/:/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/).test(s)||!Number.isFinite(Date.parse(s)))fail('InvalidDate');const v=new Date(s).toISOString();if(strict&&v!==s)fail('InvalidDate');return v;}
 function edit(v){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='end,location,start,subject')fail('InvalidDraft');const d={subject:text(v.subject,255,true),location:text(v.location,255),start:instant(v.start,true),end:instant(v.end,true)};if(d.end<=d.start)fail('InvalidDate');return d;}
 const values=d=>({subject:d.subject,location:d.location,start:d.start,end:d.end});const eq=(a,b)=>['subject','location','start','end'].every(f=>a[f]===b[f]);const reason=s=>text(s,4000,false,true).trim();
 function changeXml(id,ck,d,input,signature,target,notifyAll=false){const v=edit(input),changedFields=!eq(d,v);if(target!==undefined&&d.complete!==true)fail('RosterInvalid');const delta=target===undefined?null:RosterWire.plan(d.org,d.att,target,changedFields,notifyAll);if(!changedFields&&!delta?.changed)fail('NoChange');if(!/^[a-f0-9]{64}$/.test(signature))fail('InvalidId');const set=(f,name,val)=>`<t:SetItemField><t:FieldURI FieldURI="${f}"/><t:CalendarItem><t:${name}>${esc(val)}</t:${name}></t:CalendarItem></t:SetItemField>`;let x='';if(v.subject!==d.subject)x+=set('item:Subject','Subject',v.subject);if(v.start!==d.start||v.end!==d.end){const a=set('calendar:Start','Start',v.start),b=set('calendar:End','End',v.end);x+=v.start>=d.end?b+a:a+b;}if(v.location!==d.location)x+=v.location?set('calendar:Location','Location',v.location):'<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';if(delta?.changed)x+=RosterWire.patches(delta);x+=`<t:SetItemField>${marker}<t:CalendarItem><t:ExtendedProperty>${marker}<t:Value>${signature}</t:Value></t:ExtendedProperty></t:CalendarItem></t:SetItemField>`;return wrap(`<m:UpdateItem MessageDisposition="SaveOnly" ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${delta?.changed?delta.mode:'SendToAllAndSaveCopy'}"><m:ItemChanges><t:ItemChange><t:ItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/><t:Updates>${x}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);}
 function cancelXml(id,ck,note){const s=reason(note);return wrap(`<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:CancelCalendarItem><t:ReferenceItemId Id="${ref(id)}" ChangeKey="${ref(ck)}"/>${s?'<t:NewBodyContent BodyType="Text">'+esc(s)+'</t:NewBodyContent>':''}</t:CancelCalendarItem></m:Items></m:CreateItem>`);}
 function detailXml(id,includeDays=false){
  const requested=includeDays===true?fields.flatMap(f=>f==='calendar:IsAllDayEvent'?[f,'calendar:StartTimeZone','calendar:EndTimeZone']:f):fields;
  return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape(requested)}${marker}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
 function box(parent){const xs=kids(parent,t,'Mailbox');if(xs.length!==1)return null;const el=xs[0],rt=txt(el,'RoutingType',12).toUpperCase(),a=kids(el,t,'EmailAddress');if((rt&&rt!=='SMTP')||a.length!==1)return null;try{return {email:MeetingWire.address(a[0].textContent),name:txt(el,'Name',255)};}catch{return null;}}
 const bool=(p,f)=>{const a=kids(p,t,f);return a.length===1?({true:true,'1':true,false:false,'0':false})[a[0].textContent.trim()]??null:null;};
 // Zone-less all-day bounds are civil dates; keep the legacy ISO format for single items.
 function detailBound(s,allDay,singleAllDay){
  const wall=allDay===true&&/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?$/.exec(s);
  if(!wall)return instant(s);
  if(singleAllDay)return instant(s+'Z');
  const [,y,m,d,h,min,sec]=wall.map(Number),days=[31,y%4===0&&(y%100!==0||y%400===0)?29:28,31,30,31,30,31,31,30,31,30,31];
  if(!(d>=1&&d<=days[m-1])||h>23||min>59||sec>59)fail('InvalidDate');
  return s.slice(0,10);
 }
 function detail(parser,xml,id,opt){const [msg,...rest]=messages(parser,'GetItem',xml);if(rest.length)fail('InvalidResponse');const items=one(msg,m,'Items');if(items.children.length!==1)fail('InvalidResponse');const it=one(items,t,'CalendarItem'),k=key(it);if(k.id!==id)fail('InvalidResponse');if(typeof k.ck==='string'&&k.ck)ref(k.ck);else if(!opt?.ckOptional)fail('InvalidId');const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);const uid=one(it,t,'UID').textContent;if(!uid||uid.length>2048)fail('InvalidResponse');const org=box(one(it,t,'Organizer'))?.email||'';
  const type=txt(it,'CalendarItemType',32),recurring=bool(it,'IsRecurring'),allDay=bool(it,'IsAllDayEvent'),singleAllDay=type==='Single'&&recurring===false&&allDay===true;
  const days=opt?.includeDays===true&&singleAllDay?{allDayDates:MeetingWire.invitationDays(it)}:{};
  const start=detailBound(one(it,t,'Start').textContent,allDay,singleAllDay),end=detailBound(one(it,t,'End').textContent,allDay,singleAllDay);
  if(start.length===10||end.length===10?end.slice(0,10)<=start.slice(0,10):end<=start)fail('InvalidDate');
  const subject=one(it,t,'Subject').textContent,locations=kids(it,t,'Location');if(locations.length>1)fail('InvalidResponse');const location=locations[0]?.textContent||'';const att=[],seen=new Set();let complete=true;
  for(const [f,role] of roles){const groups=kids(it,t,f);if(groups.length>1)fail('InvalidResponse');if(!groups.length)continue;for(const x of groups[0].children){if(att.length>=500)fail('TooLarge');if(x.namespaceURI!==t||x.localName!=='Attendee'){complete=false;continue;}const mb=box(x),email=mb?.email||'';if(!email||seen.has(email)||email===org)complete=false;seen.add(email);const state=txt(x,'ResponseType',40),time=txt(x,'LastResponseTime',64);let stamp='';if(['Accept','Tentative','Decline'].includes(state)&&time&&!/^(?:0001|1601)-01-01T00:00:00/.test(time))try{stamp=instant(time);}catch{}att.push({role,email,name:mb?.name||txt(kids(x,t,'Mailbox')[0],'Name',255),status:['Accept','Tentative','Decline','NoResponseReceived'].includes(state)?state:'Unknown',time:stamp});}}
  const rights=kids(it,t,'EffectiveRights'),acts=kids(it,t,'ResponseObjects');if(rights.length>1||acts.length>1)fail('InvalidResponse');let mark='';for(const ep of kids(it,t,'ExtendedProperty')){const ps=kids(ep,t,'ExtendedFieldURI');if(ps.length===1&&Object.entries(prop).every(([k,v])=>(ps[0].getAttribute(k)||'').toLowerCase()===v.toLowerCase())){if(mark)fail('InvalidResponse');mark=one(ep,t,'Value').textContent;if(!/^[a-f0-9]{64}$/.test(mark))fail('InvalidResponse');}}
  return {...k,ck:typeof k.ck==='string'?k.ck:'',uid,folder,org,subject,location,start,end,att,complete,mark,meeting:bool(it,'IsMeeting'),cancelled:bool(it,'IsCancelled'),recurring,allDay,sent:bool(it,'MeetingRequestWasSent'),mine:txt(it,'MyResponseType',32),type,modify:bool(rights[0],'Modify')===true,remove:bool(rights[0],'Delete')===true,cancelAction:kids(acts[0],t,'CancelCalendarItem').length===1,...days};}
 function ack(parser,xml,kind,id){const [msg,...rest]=messages(parser,kind==='change'?'UpdateItem':'CreateItem',xml);if(rest.length)fail('InvalidResponse');if(kind==='change'){const items=one(msg,m,'Items'),cs=kids(msg,m,'ConflictResults');if(items.children.length!==1||cs.length>1||(cs.length&&one(cs[0],t,'Count').textContent!=='0'))fail('InvalidResponse');const r=key(one(items,t,'CalendarItem'));if(r.id!==id||!r.ck)fail('InvalidResponse');}return true;}
 function masterAck(parser,xml,expected){const [msg,...rest]=messages(parser,'UpdateItem',xml);if(rest.length)fail('InvalidResponse');
  const items=one(msg,m,'Items'),count=one(one(msg,m,'ConflictResults'),t,'Count');
  if(items.children.length!==1||count.children.length||count.textContent!=='0')fail('InvalidResponse');
  const id=one(one(items,t,'CalendarItem'),t,'ItemId'),ck=id.getAttribute('ChangeKey');
  if(id.getAttribute('Id')!==expected||typeof ck!=='string'||!ck.trim()||ck.length>4096||/[\x00-\x1f]/.test(ck))fail('InvalidResponse');
  return true;}
 // Like the occurrence ACK, report only identity supplied by the server.
 function cancelAck(parser,xml,expected){const [msg,...rest]=messages(parser,'CreateItem',xml);
  const lists=Array.from(msg.children).filter(el=>el.localName==='Items');
  if(rest.length||lists.length>1)fail('InvalidResponse');
  const list=lists[0],it=list?.children[0],identity={};
  const nil=el=>/^(?:true|1)$/.test(el.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil')?.trim());
  const hasText=el=>el.children.length?Array.from(el.childNodes||[]).some(n=>(n.nodeType===3||n.nodeType===4)&&n.textContent.trim()):el.textContent?.trim();
  const token=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\s\x00-\x1f\x7f-\x9f\ufffe\uffff\uD800-\uDFFF]/u.test(v);
  if(list&&(list.namespaceURI!==m||list.children.length>1||nil(list)||hasText(list)))fail('InvalidResponse');
  if(it){if(it.namespaceURI!==t||it.localName!=='CancelCalendarItem'||nil(it)||hasText(it))fail('InvalidResponse');
   const ids=Array.from(it.children).filter(el=>el.localName==='ItemId'),item=ids[0];
   if(ids.length>1)fail('InvalidResponse');
   if(item){const id=item.getAttribute('Id'),ck=item.getAttribute('ChangeKey');
    if(item.namespaceURI!==t||item.children.length||nil(item)||hasText(item)||!token(id)||(ck!=null&&!token(ck)))fail('InvalidResponse');
    identity.id=id;if(ck!=null)identity.ck=ck;
   }
  }
  const slotStatus=identity.id&&identity.ck&&token(expected?.id)?(identity.id===expected.id?'verified':'different-slot'):'unverified';
  return Object.freeze({identity:Object.freeze(identity),slotStatus});}
 function proposalXml(id){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${shape(['item:ParentFolderId','item:Subject','message:InternetMessageId','meeting:AssociatedCalendarItemId','meeting:ProposedStart','meeting:ProposedEnd','meeting:ResponseType','message:From'])}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${ref(id)}"/></m:ItemIds></m:GetItem>`);}
 const bare=s=>{const v=String(s||'').trim();return v.startsWith('<')&&v.endsWith('>')?v.slice(1,-1):v;};
 function proposalMessage(parser,xml,expect){const msgs=messages(parser,'GetItem',xml);if(msgs.length!==1)fail('InvalidResponse');const items=one(msgs[0],m,'Items'),xs=kids(items,t,'MeetingResponse');if(xs.length>1)fail('InvalidResponse');if(xs.length!==1)fail('NotProposal');const it=xs[0],k=key(it);if(k.id!==expect.id)fail('InvalidResponse');ref(k.ck);
  const folder=one(it,t,'ParentFolderId').getAttribute('Id');ref(folder);if(folder!==expect.folder)fail('WrongFolder');const imid=bare(txt(it,'InternetMessageId',998));if(!imid||imid!==bare(expect.internetId))fail('Stale');
  const subject=txt(it,'Subject',255),links=kids(it,t,'AssociatedCalendarItemId');if(links.length>1)fail('InvalidResponse');if(links.length!==1)fail('NotProposal');const lid=links[0].getAttribute('Id');if(!lid)fail('NotProposal');ref(lid);const lck=links[0].getAttribute('ChangeKey')||'';if(lck)ref(lck);
  const ss=kids(it,t,'ProposedStart'),ee=kids(it,t,'ProposedEnd');if(ss.length>1||ee.length>1)fail('InvalidResponse');if(ss.length!==ee.length)fail('InvalidResponse');let proposal=null;
  if(ss.length===1){const start=instant(ss[0].textContent.trim()),end=instant(ee[0].textContent.trim());if(end<=start)fail('InvalidDate');proposal={start,end};}
  const rt=txt(it,'ResponseType',40),responseType=['Accept','Tentative','Decline','NoResponseReceived'].includes(rt)?rt:'Unknown';let from='';const fr=kids(it,t,'From');if(fr.length===1)from=box(fr[0])?.email||'';
  return {id:k.id,ck:k.ck,folder,subject,internetId:'<'+imid+'>',link:{id:lid,ck:lck},proposal,responseType,from};}
 return {values,edit,eq,reason,changeXml,cancelXml,detailXml,detail,ack,masterAck,proposalXml,proposalMessage,cancelAck};
})();
