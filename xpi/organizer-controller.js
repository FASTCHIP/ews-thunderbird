/* Organizer-only actions share the same writable-intent journal and transient locks as scheduling. */
var OrganizerController=class extends MeetingController {
  ownCandidates(key,b=this.h.binding(key)){if(!b)return [];
    const rows=b.rows.filter(r=>!r.cancelled&&r.organizer?.address===b.email&&r.guests?.length);
    return this.orderedRows(rows).map(r=>({id:r.id,title:r.title,start:r.a,type:r.itemType||'',startTz:r.startTz||'',dateOnly:r.dateOnly===true}));}
  async orgList(key){
    const b=this.h.binding(key);
    if(!b)return {items:[],pending:[]};
    const {email,hash,gen}=b;
    const check=()=>{
      if(this.h.binding(key)!==b||b.dead||b.clearing||b.email!==email||b.hash!==hash||b.gen!==gen)this.fail('IdentityChanged');
    };
    const pending=await this.journal(b,entries=>({value:Object.values(entries)
      .filter(e=>e.state==='pending'&&(['change','cancel','masterChange','masterRosterChange'].includes(e.orgOp)||
        (e.feature==='series'&&['cancelAll','endBefore','remaining','split'].includes(e.operation))))
      .map(e=>({id:e.item,kind:e.feature==='series'?e.operation:e.orgOp,at:e.at,ack:!!e.ack,title:e.title||'',start:e.start||''}))}),check);
    // A binding can be replaced while the queued journal read is pending.
    check();
    return {items:this.ownCandidates(key,b),pending};
  }
  guardKey(b,id){return this.h.hash(JSON.stringify(['org-lock-v1',b.key,id]));}
  roster(d){return d.att.map(a=>a.role+' '+a.email).sort();}
  anchor(b,d){return this.h.hash(JSON.stringify([b.key,d.folder,d.id,d.uid,d.org]));}
  versionStamp(b,d){return this.h.hash(JSON.stringify([this.anchor(b,d),d.ck,OrganizerWire.values(d),this.roster(d),d.sent,d.meeting,d.cancelled,d.type,d.mine,d.recurring,d.allDay,d.complete,d.modify,d.remove,d.cancelAction]));}
  effect(d,v){return this.h.hash(JSON.stringify([OrganizerWire.values(v),this.roster(d)]));}
  hasChangeKey(ck){return typeof ck==='string'&&ck.length>0;}
  // Ответ без ChangeKey допустим только на чтение: версия не синтезируется, ck остаётся пустой
  // строкой, и потребители считают такой элемент неподтверждённым (permissions/orgProof/orgRecover).
  async orgDetail(ctx,id,includeDays=false){const xml=await ctx.read('GetItem',OrganizerWire.detailXml(id,includeDays));
    return OrganizerWire.detail(ctx.parser,xml,id,{ckOptional:true,includeDays});}
  // OrganizerWire always returns a boolean Modify right (false if absent).
  permissions(d){const ready=this.hasChangeKey(d.ck)&&d.complete&&d.att.length>0&&d.att.length<=100;return {change:ready&&d.modify&&d.subject.length<=255&&d.location.length<=255,cancel:ready&&d.modify!==false&&d.remove&&d.cancelAction};}
  async ownMeeting(ctx,id,onSeries,allowMaster=false,allowAllDayRead=false){const b=ctx.b,selected=this.ownCandidates(b.key,b).some(x=>x.id===id);if(!selected&&!allowMaster)this.fail('NotOrganizer');const folder=await this.owned(ctx),d=await this.orgDetail(ctx,id,allowAllDayRead===true);if(d.folder!==folder)this.fail('WrongFolder');if(d.org!==b.email||d.mine!=='Organizer'||(!selected&&d.type!=='RecurringMaster'))this.fail('NotOrganizer');
    if(d.type!=='Single'||d.recurring!==false){
      // Обработчик серии получает только проверенный элемент своего календаря.
      if(onSeries&&d.id===id&&d.uid&&['RecurringMaster','Occurrence','Exception'].includes(d.type))return onSeries(d,folder);
      this.fail('OrganizerSeries');
    }
    if(d.allDay!==false&&!(allowAllDayRead&&d.allDay===true))this.fail('OrganizerAllDay');if(d.meeting!==true||d.sent!==true||d.cancelled!==false||!d.att.length)this.fail('NotSentMeeting');return d;}
  async orgSeriesDetail(ctx,detail,folder,project){const W=this.W,owner=ctx.b.email;
    const check=d=>{if(d.allDay!==false)this.fail('OrganizerAllDay');if(d.meeting!==true||d.sent!==true||d.cancelled!==false)this.fail('NotSentMeeting');};
    check(detail);
    const read=async id=>{const xml=await ctx.read('GetItem',W.seriesRequest(id)),d=W.series(ctx.parser,xml);
      if(d.id!==id)this.fail('InvalidResponse');if(d.folder!==folder)this.fail('WrongFolder');if(d.organizer!==owner)this.fail('NotOrganizer');
      if(d.allDay)this.fail('OrganizerAllDay');return {item:d,xml};};
    const {item:row,xml:rowXml}=await read(detail.id);
    if(row.itemType!==detail.type||row.uid!==detail.uid)this.fail('InvalidResponse');
    let master=row,masterXml=rowXml;
    if(row.itemType!=='RecurringMaster'){
      // Как в OccurrenceController: только явная связь, не поиск по теме или времени.
      if(!row.seriesId||row.seriesId===row.id||!row.ck||!Number.isFinite(Date.parse(row.recurrenceId)))this.fail('InvalidResponse');
      ({item:master,xml:masterXml}=await read(row.seriesId));
    }
    if(master.itemType!=='RecurringMaster')this.fail('NotSeries');
    if(master.uid!==row.uid||!master.recurrence||!Number.isFinite(Date.parse(master.start))||!Number.isFinite(Date.parse(master.end))||Date.parse(master.end)<=Date.parse(master.start))this.fail('InvalidResponse');
    if(master.cancelled)this.fail('SeriesCancelled');
    if(!master.isMeeting)this.fail('NotSentMeeting');
    const d=master===row?detail:await this.orgDetail(ctx,master.id);
    if(master!==row){
      if(d.folder!==folder)this.fail('WrongFolder');if(d.org!==owner||d.mine!=='Organizer')this.fail('NotOrganizer');
      if(d.type!=='RecurringMaster'||d.uid!==master.uid)this.fail('InvalidResponse');check(d);
    }
    if(!this.hasChangeKey(master.ck)||!this.hasChangeKey(d.ck)||master.ck!==d.ck)this.fail('InvalidResponse');
    ctx.checkCurrent?.();
    const result={master,d};
    if(project){
      let all;
      const expanded=body=>{all=body;};
      const text=project(ctx.parser,rowXml,masterXml,{owner,folder,detail,d,expanded});
      if(typeof text==='string'&&text.trim()){
        result.exceptionSummaryUtc=text;
        if(typeof all==='string'&&all.length<=12000&&all.trim()&&all!==text)result.exceptionAllUtc=all;
      }
    }
    return result;}
  async orgSeriesCard(ctx,detail,folder){
    const {master,d,exceptionSummaryUtc,exceptionAllUtc}=await this.orgSeriesDetail(ctx,detail,folder,this.orgSeriesSummary),b=ctx.b,owner=b.email;
    const {id,subject,location,start,end,recurrence,exceptions,guests,resources}=master,startTz=master.startTz||'UTC';
    // The series wire preserves the original timestamp. Only normalize an
    // explicit UTC offset for the read-only card, never a zone-less value.
    const local=instant=>{
      const utc=instant.endsWith('+00:00')?instant.slice(0,-6)+'Z':instant;
      const {date,time}=Recurrence.utcToWall(utc,startTz);
      return date+' '+time;
    };
    const exceptionLines=[];
    // «и ещё N» считается по разобранным датам: счётчик сервера включает и записи без даты.
    // Отсутствующие списки (другой построитель провода) читаются как пустые.
    for(const [label,list] of [['Изменённые экземпляры',master.modifiedDates],['Отменённые экземпляры',master.deletedDates]]){
      const dates=Array.isArray(list)?list:[];
      if(!dates.length)continue;
      const visible=dates.slice(0,5).map(iso=>new Date(iso).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}));
      const rest=dates.length-visible.length;
      exceptionLines.push(`${label}: ${visible.join(', ')}${rest?' и ещё '+rest:''}`);
    }
    const startLocal=local(start),endLocal=local(end);
    const liveOperation=await this.get(b,this.guardKey(b,id),ctx.checkCurrent),pending=!!liveOperation,allowed=this.permissions(d);
    // Разбор серии пропускает неразрешённые адреса; это не подтверждённый список получателей.
    return {kind:'seriesReadOnly',id,key:b.key,owner,subject,location,start,end,startTz,startLocal,endLocal,
      recurrence,exceptions,exceptionLines,roster:{addresses:guests,resources,complete:false},
      ...(exceptionSummaryUtc?{exceptionSummaryUtc}:{}),
      ...(exceptionAllUtc?{exceptionAllUtc}:{}),
      ...(master.exceptionLists?{exceptionLists:master.exceptionLists}:{}),
      ...(liveOperation?.feature==='series'&&liveOperation.operation==='split'&&liveOperation.item===id?
        {splitPending:true,splitReady:liveOperation.phase==='ready'&&allowed.change}:{}),
      stamp:this.versionStamp(b,d),pending,canChange:allowed.change&&!pending,canCancel:allowed.cancel&&!pending};}

  remember(p,view){
    // Gate occurrence previews before a confirmation token exists, even without notifications.
    if((p.kind==='occurrence'||p.kind==='occCancel')&&(p.audience==='SendToAllAndSaveCopy'||p.audience==='SendToNone'))return this.rememberOccurrenceSend(p,view);
    return super.remember(p,view);
  }
  async rememberOccurrenceSend(p,view){
    /* Идентичность экземпляра уже закреплена предпросмотром (BU): occState сверяет
       мастер, слот и RecurrenceId, а также согласованность двух чтений экземпляра. */
    const send=p.audience==='SendToAllAndSaveCopy';
    // Снимок поколения очистки из внешнего предпросмотра: очистка между ним и этими чтениями
    // не должна выдавать новый токен, которого отзыв уже не касался.
    const hasOuter=Object.hasOwn(p,'bindingGen'),outer=hasOuter?p.bindingGen:undefined;
    if(hasOuter&&p.binding?.gen!==outer)this.fail('PreviewExpired');
    const ctx=await this.io(p.key,p.binding);ctx.checkPreview?.();
    if(hasOuter&&ctx.bindingGen!==outer)this.fail('PreviewExpired');
    const bindingGen=hasOuter?outer:ctx.bindingGen;
    const {master,occ}=await this.occState(ctx,p);ctx.checkPreview?.();
    if(occ.start!==p.old.start||occ.end!==p.old.end||(!send&&(master.ck!==p.ck||occ.ck!==p.occCk)))this.fail('Stale');
    const details=await this.occurrenceDetails(ctx,p,master,occ);ctx.checkPreview?.();
    if(!send)return super.remember({...p,bindingGen},view);
    const {d,series,roster}=details;
    return super.remember({...p,bindingGen,roster},{...view,
      masterRoster:{label:'Состав мастера серии (справочно, не список рассылки)',addresses:series.att.map(a=>a.email)},
      recipients:d.att.map(a=>a.email),resources:d.att.filter(a=>a.role==='Resource').map(a=>a.email)});
  }
  async occurrenceDetails(ctx,p,master,occ){
    const send=p.audience==='SendToAllAndSaveCopy',cancel=p.kind==='occCancel';
    if(occ.folder!==master.folder)this.fail('WrongFolder');
    if(!occ.id||occ.id===master.id||!occ.ck)this.fail('RosterInvalid');
    // The series reader drops unresolved mailboxes; read the full roster and rights by item ID.
    const d=await this.orgDetail(ctx,occ.id);ctx.checkPreview?.();
    if(d.id!==occ.id||d.ck!==occ.ck||d.uid!==occ.uid||d.type!==occ.itemType)this.fail('Stale');
    if(d.folder!==master.folder)this.fail('WrongFolder');
    if(d.org!==ctx.b.email||d.mine!=='Organizer')this.fail('NotOrganizer');
    // DeleteItem не меняет время отменяемого экземпляра.
    if(d.allDay!==false&&!(cancel&&d.allDay===true))this.fail('OrganizerAllDay');
    if(d.meeting!==true||d.sent!==true||d.cancelled!==false)this.fail('NotSentMeeting');
    if(send&&(d.complete!==true||!Array.isArray(d.att)||!d.att.length||d.att.length>100))this.fail('RosterInvalid');
    // This cancellation uses DeleteItem, not the single-meeting CancelCalendarItem action.
    if((cancel?d.remove:d.modify)!==true)this.fail('OrganizerRights');
    if(!send)return;
    const series=await this.orgDetail(ctx,master.id);ctx.checkPreview?.();
    if(series.id!==master.id||series.ck!==master.ck||series.uid!==master.uid||series.type!=='RecurringMaster')this.fail('Stale');
    if(series.folder!==master.folder||series.org!==d.org)this.fail('RosterInvalid');
    const roster=this.roster(d);
    if(series.complete!==true||!Array.isArray(series.att)||JSON.stringify(this.roster(series))!==JSON.stringify(roster))this.fail('RosterInvalid');
    return {d,series,roster};
  }
  // У каждого контекста свой host порта. Поколение меняется ещё до первого await.
  #inspections=new WeakMap();
  async orgInspect(key,id){
    const host=this.h.recurrenceMasterHost?.(key),ticket={};
    if(host){this.#inspections.set(host,ticket);host.revoke();}
    let source;
    const ctx=await this.io(key),d=await this.ownMeeting(ctx,id,(detail,folder)=>{
      if(host&&(detail.type==='Occurrence'||detail.type==='Exception'))source={owner:detail.org,folder,detail};
      return this.orgSeriesCard(ctx,detail,folder);
    },false,true);
    if(d.kind==='seriesReadOnly'){
      // Только после проверки серии и журнала; публичная карточка остаётся карточкой мастера.
      if(source&&this.#inspections.get(host)===ticket){
        ctx.checkCurrent?.();
        if(this.#inspections.get(host)===ticket&&ctx.b.email===source.owner&&ctx.b.gen===ctx.bindingGen&&!ctx.b.clearing)
          host.select(source);
      }
      return d;
    }
    const pending=!!(await this.get(ctx.b,this.guardKey(ctx.b,id))),allowed=this.permissions(d),allDay=d.allDay===true;
    return {id,owner:ctx.b.email,...OrganizerWire.values(d),stamp:this.versionStamp(ctx.b,d),att:d.att,complete:d.complete,pending,
      allDay,canChange:!allDay&&allowed.change&&!pending,canCancel:!allDay&&allowed.cancel&&!pending,...(allDay?{reason:'OrganizerAllDay',allDayDates:d.allDayDates??null}:{})};}
  // d — снимок из orgDetail, не поля формы. Предложения не обращаются к EWS и не выдают токены.
  checkMasterProposal(ctx,d){
    if(d.type!=='RecurringMaster')this.fail('NotSeries');
    if(d.mine!=='Organizer'||d.org!==ctx.b.email)this.fail('NotOrganizer');
    if(!this.hasChangeKey(d.ck))this.fail('InvalidId');
    if(!this.permissions(d).change)this.fail('OrganizerRights');
    if(d.allDay!==false)this.fail('OrganizerAllDay');
    if(d.meeting!==true||d.sent!==true||d.cancelled!==false)this.fail('NotSentMeeting');
  }
  orgMasterPropose(ctx,d,input){
    this.checkMasterProposal(ctx,d);
    const old={subject:d.subject,location:d.location},values={...old,...this.W.masterFields(input)};
    if(old.subject===values.subject&&old.location===values.location)this.fail('NoChange');
    return {kind:'masterChange',id:d.id,owner:ctx.b.email,itemType:d.type,recurring:d.recurring,old,values,
      att:d.att.map(({role,email})=>({role,email})),stamp:this.versionStamp(ctx.b,d)};
  }
  orgMasterRosterPropose(ctx,d,input){
    this.checkMasterProposal(ctx,d);
    if(!input||typeof input!=='object'||Array.isArray(input)||!Object.hasOwn(input,'members')||
      Reflect.ownKeys(input).some(k=>!['members','notifyAll','subject','location'].includes(k)))this.fail('RosterInvalid');
    const {members}=input,notifyAll=Object.hasOwn(input,'notifyAll')?input.notifyAll:false;
    if(typeof notifyAll!=='boolean'||!members||typeof members!=='object'||Array.isArray(members))this.fail('RosterInvalid');
    const roles=Reflect.ownKeys(members);
    if(roles.length!==3||roles.some(k=>!['required','optional','resources'].includes(k)))this.fail('RosterInvalid');
    const fields={};
    for(const k of ['subject','location'])if(Object.hasOwn(input,k)){
      const value=input[k];if(typeof value!=='string')this.fail('RosterInvalid');fields[k]=value;
    }
    const old={subject:d.subject,location:d.location},values={...old,...(Object.keys(fields).length?this.W.masterFields(fields):{})};
    const changedFields=old.subject!==values.subject||old.location!==values.location;
    let plan;
    try{plan=RosterWire.plan(d.org,d.att,members,changedFields,notifyAll);}
    catch(e){if(e?.code==='InvalidAddress')this.fail('RosterInvalid');throw e;}
    if(!plan.changed&&!changedFields)this.fail('NoChange');
    if(!notifyAll&&(plan.moved.length||changedFields))this.fail('RosterNotifyAllRequired');
    return {kind:'masterRosterChange',id:d.id,owner:d.org,itemType:d.type,recurring:d.recurring,old,values,plan,
      stamp:this.versionStamp(ctx.b,d)};
  }
  async orgMasterPreviewState(key,id,stamp){
    const ctx=await this.previewIO(key),b=ctx.b,check=()=>{
      ctx.checkPreview?.();if(b.gen!==ctx.bindingGen)this.fail('PreviewExpired');
    };
    check();
    const d=await this.ownMeeting(ctx,id,async(row,folder)=>row.type==='RecurringMaster'?row:(await this.orgSeriesDetail(ctx,row,folder)).d,true);
    check();if(d.type!=='RecurringMaster')this.fail('NotSeries');if(stamp!==this.versionStamp(b,d))this.fail('Stale');
    const pending=await this.get(b,this.guardKey(b,d.id),check);check();if(pending)this.fail('OrganizerUncertain');
    return {ctx,d,check};
  }
  // В форме указываются только изменяемые поля и явная аудитория.
  async orgMasterPreview(key,id,stamp,input){
    const {ctx,d,check}=await this.orgMasterPreviewState(key,id,stamp),b=ctx.b;check();
    if(!input||typeof input!=='object'||Array.isArray(input))this.fail('InvalidDraft');
    if(Reflect.ownKeys(input).some(k=>!['audience','subject','location'].includes(k)))this.fail('InvalidDraft');
    const {audience,...fields}=input;
    if(!Object.hasOwn(input,'audience')||!['SendToNone','SendToAllAndSaveCopy','SendToChangedAndSaveCopy'].includes(audience))this.fail('InvalidAudience');
    if(audience==='SendToChangedAndSaveCopy')this.fail('MasterNotifyAllRequired');
    const view=this.orgMasterPropose(ctx,d,fields),{old,values}=view;
    const change=Object.fromEntries(Object.keys(values).filter(k=>old[k]!==values[k]).map(k=>[k,values[k]]));
    const recipients=d.att.map(a=>a.email),audienceGroups=audience==='SendToAllAndSaveCopy'?
      {notified:[...recipients],silent:[]}:{notified:[],silent:[...recipients]};
    return this.remember({key,binding:b,bindingGen:ctx.bindingGen,kind:view.kind,id:d.id,stamp,ck:d.ck,values,change,audience},
      {...view,old:{...old},values:{...values},audience,series:true,recipients,resources:d.att.filter(a=>a.role==='Resource').map(a=>a.email),audienceGroups});
  }
  async orgMasterRosterPreview(key,id,stamp,input){
    const {ctx,d,check}=await this.orgMasterPreviewState(key,id,stamp);check();
    const {plan,...proposal}=this.orgMasterRosterPropose(ctx,d,input);
    const {kind,values}=proposal,{mode,before,after,added,removed,updates,silent,moved}=plan;
    const copy=({required,optional,resources})=>({required:[...required],optional:[...optional],resources:[...resources]});
    return this.remember({key,binding:ctx.b,bindingGen:ctx.bindingGen,kind,id:proposal.id,stamp:proposal.stamp,ck:d.ck,values,plan},
      {...proposal,values:{...values},series:true,before:copy(before),after:copy(after),
        audience:{mode,added:[...added],removed:[...removed],updates:[...updates],silent:[...silent],moved:moved.map(a=>({...a}))},
        recipients:[...added,...removed,...updates],resources:[...after.resources]});
  }
  async orgProposalSource(ctx,internetId){const W=this.W,inbox=await this.owned(ctx,'inbox'),mid=W.messageId(internetId);let f;try{f=await this.lookup(ctx,inbox,'internet',mid,'MeetingResponse');}catch(e){if(e?.code==='NotInvitation')this.fail('NotProposal');throw e;}if(!f)this.fail('RequestMissing');const m=OrganizerWire.proposalMessage(ctx.parser,await ctx.read('GetItem',OrganizerWire.proposalXml(f.id)),{id:f.id,folder:inbox,internetId:mid});if(!m.proposal)this.fail('NoProposal');return m;}
  async orgProposalPreview(key,internetId){const ctx=await this.previewIO(key),b=ctx.b,O=OrganizerWire,m=await this.orgProposalSource(ctx,internetId);ctx.checkPreview?.();
    // Очистка во время чтения ответа: поколение сменилось — токен не выдаём (иначе ownMeeting
    // упрётся в очищенные строки и вернёт менее точный NotOrganizer).
    if(b.gen!==ctx.bindingGen)this.fail('PreviewExpired');
    const d=await this.ownMeeting(ctx,m.link.id);ctx.checkPreview?.();if(!this.permissions(d).change)this.fail('OrganizerRights');if(m.proposal.start===d.start&&m.proposal.end===d.end)this.fail('NoChange');const values={subject:d.subject,location:d.location,start:m.proposal.start,end:m.proposal.end},stamp=this.versionStamp(b,d),proposal={item:m.id,message:m.internetId,start:m.proposal.start,end:m.proposal.end};return this.remember({key,binding:b,bindingGen:ctx.bindingGen,kind:'change',id:d.id,stamp,values,proposal},{kind:'change',owner:b.email,...values,old:O.values(d),recipients:d.att.map(a=>a.email),resources:d.att.filter(a=>a.role==='Resource').map(a=>a.email),audience:null,proposal:{from:m.from,responseType:m.responseType,start:m.proposal.start,end:m.proposal.end},optionalConflicts:[]});}
  async proposalMail(account,header){const b=this.h.forAccount(account);if(!b)this.fail('NotManaged');let v;try{v=await this.orgProposalPreview(b.key,header);}catch(e){if(e?.code==='NotProposal'||e?.code==='NoProposal')return null;throw e;}return {key:b.key,view:v};}
  async orgPreview(key,id,stamp,kind,input,guard){if(!['change','cancel'].includes(kind))this.fail('InvalidAction');const ctx=await this.previewIO(key),b=ctx.b,d=await this.ownMeeting(ctx,id),check=ctx.checkPreview;
    check?.();if(stamp!==this.versionStamp(b,d))this.fail('Stale');const pending=await this.get(b,this.guardKey(b,id),check);check?.();if(pending)this.fail('OrganizerUncertain');if(!this.permissions(d)[kind])this.fail('OrganizerRights');let v=OrganizerWire.values(d),note='',plan=null,delta=null,target=null,wide=false;
    if(kind==='change'){if(input&&Object.hasOwn(input,'members')){const {members,notifyAll=false,...fields}=input;v=OrganizerWire.edit(fields);const p=RosterWire.plan(b.email,d.att,members,!OrganizerWire.eq(d,v),notifyAll);if(p.changed){delta=p;target=p.after;wide=notifyAll;}}else v=OrganizerWire.edit(input);if(OrganizerWire.eq(d,v)&&!delta)this.fail('NoChange');if(guard&&Object.keys(guard).length){if(!Array.isArray(guard.optionalConflicts)||guard.optionalConflicts.length>30||!guard.spec)this.fail('PlannerRange');const p=PlannerWire.spec(b.email,guard.spec),people=p.people.filter(x=>x.role!=='Organizer').map(x=>(x.role==='Room'?'Resource':x.role)+' '+x.email).sort();if(JSON.stringify(people)!==JSON.stringify(this.roster(target?{att:RosterWire.members(target)}:d))||p.duration*60000!==Date.parse(v.end)-Date.parse(v.start))this.fail('SlotChanged');await this.checkPlanned(ctx,p,v,guard.optionalConflicts);plan={p,conflicts:[...guard.optionalConflicts]};}}
    else{if(typeof input!=='object'||!input||Object.keys(input).join()!=='reason'||guard&&Object.keys(guard).length)this.fail('InvalidDraft');note=OrganizerWire.reason(input.reason);}
    if(plan)check?.();
    const audience=delta?{mode:delta.mode,added:delta.added,removed:delta.removed,updates:delta.updates,silent:delta.silent,moved:delta.moved}:null;return this.remember({key,binding:b,bindingGen:ctx.bindingGen,kind,id,stamp,values:v,note,plan,target,wide},{kind,owner:b.email,...v,old:OrganizerWire.values(d),reason:note,recipients:delta?[...delta.added,...delta.removed,...delta.updates]:d.att.map(a=>a.email),resources:target?target.resources:d.att.filter(a=>a.role==='Resource').map(a=>a.email),audience,optionalConflicts:plan?.conflicts||[]});}
  async confirm(token){
    const p=this.previews.get(token);
    if(p?.kind!=='change'||!p.plan)return super.confirm(token);
    if(p.confirming)this.fail('PreviewExpired');
    if(p.expires<=Date.now()){this.previews.delete(token);this.fail('PreviewExpired');}
    // Только отказ планировщика до записи допускает повтор с тем же неизменённым планом.
    // Оставляем токен в карте, чтобы очистка могла отозвать его и во время проверки.
    p.confirming=()=>{if(this.previews.get(token)!==p)this.fail('PreviewExpired');};
    return this.serial(p.key,async()=>{
      let retry=false;
      try{
        p.confirming();
        const now=this.h.binding(p.key);
        if(now&&now!==p.binding)this.fail('PreviewExpired');
        return await this.submit(p);
      }catch(e){retry=e?.code==='SlotChanged';throw e;}
      finally{delete p.confirming;if(!retry&&this.previews.get(token)===p)this.previews.delete(token);}
    },this.locks);
  }
  submit(p){return ['change','cancel','masterChange','masterRosterChange'].includes(p.kind)?this.orgSubmit(p):super.submit(p);}
  async orgFinish(b,alias,record,success){await this.journal(b,entries=>{if(entries[alias]?.sig!==record.sig)this.fail('OrganizerUncertain');delete entries[alias];if(success)entries[record.sig]={state:'sent',at:Date.now(),verified:true};return {write:true};});}
  async orgProof(ctx,record,folder){const {b}=ctx;
    // A foreign ID is not proof even if the ACK lacks a ChangeKey.
    if(record.orgOp==='cancel'&&(!record.ack||record.slotStatus==='different-slot'||(record.ackId!=null&&record.ackId!==record.item)))return false;
    let d;try{d=await this.orgDetail(ctx,record.item);}catch(e){if(record.orgOp==='cancel'&&record.ack&&e.code==='ErrorItemNotFound')return true;throw e;}
    // Unlike a mismatch, a read without a version cannot lead to a retry.
    if(!this.hasChangeKey(d.ck))return null;
    if(d.id!==record.item||d.org!==b.email||this.h.hash(JSON.stringify([b.key,folder,d.id,d.uid,d.org]))!==record.anchor)return false;
    if(record.orgOp==='cancel')return !!record.ack&&(d.folder!==folder||d.cancelled===true);
    return d.folder===folder&&d.type==='Single'&&d.meeting===true&&d.cancelled===false&&d.mine==='Organizer'&&d.complete&&d.mark===record.sig&&this.effect(d,d)===record.expected;}
  async orgRecover(key,id){return this.serial(key,async()=>{const ctx=await this.io(key),b=ctx.b,alias=this.guardKey(b,id),r=await this.get(b,alias);if(!r?.orgOp||r.item!==id)this.fail('NothingPending');const folder=await this.owned(ctx),unstamped={verified:false,missingChangeKey:true};if(r.orgOp==='cancel'&&!r.ack){let d;try{d=await this.orgDetail(ctx,id);}catch(e){if(e.code==='ErrorItemNotFound')this.fail('CancelUnverifiedMissing');throw e;}if(!this.hasChangeKey(d.ck))return unstamped;if(d.org===b.email&&this.h.hash(JSON.stringify([b.key,folder,id,d.uid,d.org]))===r.anchor&&(d.folder!==folder||d.cancelled===true))this.fail('CancelUnverifiedMissing');this.fail('OrganizerUncertain');}
    if(r.orgOp==='masterChange'||r.orgOp==='masterRosterChange')return this.orgMasterRecover(ctx,alias,r,folder);
    const canRetry=r.orgOp==='change'&&!!r.oldEffect;
    const proved=await this.orgProof(ctx,r,folder);
    if(proved===null)return unstamped;
    if(!proved){
      if(!canRetry)this.fail('OrganizerUncertain');
      // Only a fresh read of the unchanged meeting can unlock an explicit retry.
      let d;try{d=await this.orgDetail(ctx,id);}catch(e){if(e?.code)throw e;const fault=new Ews.Fault('OrganizerUncertain');fault.cause=e;throw fault;}
      if(!this.hasChangeKey(d.ck))return unstamped;
      if(d.id!==id||d.folder!==folder||d.org!==b.email||this.anchor(b,d)!==r.anchor||
        d.mine!=='Organizer'||d.type!=='Single'||d.recurring!==false||d.allDay!==false||
        d.meeting!==true||d.sent!==true||d.cancelled!==false||d.complete!==true||this.effect(d,d)!==r.oldEffect)this.fail('OrganizerUncertain');
      await this.orgFinish(b,alias,r,false);this.h.refresh(key);return {applied:false,retry:true};
    }
    await this.orgFinish(b,alias,r,true);this.h.refresh(key);return {verified:true,kind:r.orgOp};},this.locks);}
  masterEffect(d,att){return this.h.hash(JSON.stringify([d.subject,d.location,...(att?[this.roster({att})]:[])]));}
  masterMatches(b,d,r,folder){return d.id===r.item&&d.folder===folder&&d.org===b.email&&this.anchor(b,d)===r.anchor&&
    d.type==='RecurringMaster'&&d.mine==='Organizer'&&d.meeting===true&&d.sent===true&&d.cancelled===false&&d.allDay===false;}
  masterProved(d,r){
    const roster=r.orgOp==='masterRosterChange';
    return r.ack===true&&this.hasChangeKey(r.ck)&&d.ck!==r.ck&&(!roster||d.complete===true)&&
      this.masterEffect(d,roster?d.att:undefined)===r.expected;
  }
  async orgMasterRecover(ctx,alias,r,folder){const b=ctx.b;let d;
    try{d=await this.orgDetail(ctx,r.item);ctx.checkCurrent?.();}catch{this.fail('OrganizerUncertain');}
    if(!this.hasChangeKey(d.ck))return {verified:false,missingChangeKey:true};
    if(!this.masterMatches(b,d,r,folder))this.fail('OrganizerUncertain');
    if(this.masterProved(d,r)){await this.orgFinish(b,alias,r,true);this.h.refresh(b.key);return {verified:true,kind:r.orgOp};}
    // Без квитанции совпадение новых полей не доказывает, что сработала наша команда.
    if(this.versionStamp(b,d)!==r.oldStamp||d.ck!==r.ck||!this.permissions(d).change)this.fail('OrganizerUncertain');
    await this.orgFinish(b,alias,r,false);this.h.refresh(b.key);return {applied:false,retry:true};
  }
  async orgMasterSubmit(ctx,p,alias,check){const b=ctx.b,folder=await this.owned(ctx),d=await this.orgDetail(ctx,p.id);
    check?.();if(d.folder!==folder)this.fail('WrongFolder');if(d.org!==b.email||d.mine!=='Organizer')this.fail('NotOrganizer');
    if(d.allDay!==false)this.fail('OrganizerAllDay');
    const pending=await this.get(b,alias,check);check?.();if(pending)this.fail('OrganizerUncertain');
    const roster=p.kind==='masterRosterChange';
    // У предложения состава ChangeKey входит в штамп; в запрос идёт версия свежего чтения.
    if(d.id!==p.id||d.type!=='RecurringMaster'||!this.hasChangeKey(d.ck)||
      ((!roster||Object.hasOwn(p,'ck'))&&d.ck!==p.ck)||this.versionStamp(b,d)!==p.stamp)this.fail('Stale');
    if(!this.permissions(d).change)this.fail('OrganizerRights');
    const sig=this.h.hash(JSON.stringify(roster?['org-master-roster-v1',p.stamp,p.values,p.plan.after,p.plan.mode]:
      ['org-master-v1',p.stamp,p.values,p.audience])),prev=await this.get(b,sig,check);
    check?.();if(prev?.state==='sent')return {accepted:true,duplicate:true,verified:!!prev.verified};
    const change=roster?Object.fromEntries(['subject','location'].filter(k=>d[k]!==p.values[k]).map(k=>[k,p.values[k]])):p.change;
    const xml=roster?this.W.masterRosterChange(p.id,d.ck,change,p.plan,sig):this.W.masterChange(d.id,d.ck,change,p.audience);
    const record={state:'pending',at:Date.now(),orgOp:p.kind,item:d.id,title:d.subject.slice(0,255),start:d.start,
      anchor:this.anchor(b,d),sig,expected:this.masterEffect(p.values,roster?RosterWire.members(p.plan.after):undefined),oldStamp:p.stamp,ck:d.ck,ack:false};
    await this.journal(b,entries=>{if(entries[alias])this.fail('OrganizerUncertain');if(Object.keys(entries).length>=4096)this.fail('JournalFull');entries[alias]=record;return {write:true};},check);
    try{check?.();}catch(e){await this.orgFinish(b,alias,record,false);throw e;}
    try{OrganizerWire.masterAck(ctx.parser,await ctx.read('UpdateItem',xml,check),d.id);}
    catch(e){
      const code=e?.code;
      const stale=['ErrorIrresolvableConflict','ErrorChangeKeyRequired','ErrorInvalidChangeKey','ErrorItemNotFound'].includes(code)||
        (roster&&code==='ErrorStaleObject');
      const rights=code==='ErrorAccessDenied'||(roster&&['ErrorSendAsDenied','ErrorCalendarIsNotOrganizer'].includes(code));
      if(stale||rights||['ErrorInvalidPropertyRequest','Unavailable','IdentityChanged','PreviewExpired'].includes(code)){
        await this.orgFinish(b,alias,record,false);
        if(stale)this.fail('Stale');
        if(rights)this.fail('OrganizerRights');
        throw e;
      }
      this.h.refresh(b.key);this.fail('OrganizerUncertain');
    }
    try{
      record.ack=true;await this.store(b,alias,record);
      const actual=await this.orgDetail(ctx,d.id);check?.();
      if(!this.hasChangeKey(actual.ck)||!this.masterMatches(b,actual,record,folder)||!this.masterProved(actual,record))this.fail('OrganizerUncertain');
      await this.orgFinish(b,alias,record,true);
    }catch{this.h.refresh(b.key);this.fail('OrganizerUncertain');}
    this.h.refresh(b.key);return {accepted:true,verified:true,duplicate:false};
  }
  async orgSubmit(p){const ctx=await this.io(p.key,p.binding),b=ctx.b,O=OrganizerWire,alias=this.guardKey(b,p.id),checkPreview=Object.hasOwn(p,'binding')?ctx.checkPreview:undefined;
    const check=p.confirming?()=>{checkPreview?.();p.confirming();}:checkPreview;
    check?.();const pending=await this.get(b,alias,check);check?.();if(pending){
      // Кэш уточняет только причину отказа у одиночной встречи, но не разрешает запись и не читает сервер.
      if(b.rows.some(r=>r.id===p.id&&r.itemType==='Single'&&r.organizer?.address===b.email&&r.dateOnly===true))this.fail('OrganizerAllDay');
      this.fail('OrganizerUncertain');
    }
    if(p.kind==='masterChange'||p.kind==='masterRosterChange')return this.orgMasterSubmit(ctx,p,alias,check);
    const d=await this.ownMeeting(ctx,p.id);check?.();if(this.versionStamp(b,d)!==p.stamp)this.fail('Stale');if(!this.permissions(d)[p.kind])this.fail('OrganizerRights');
    if(p.proposal){const m=await this.orgProposalSource(ctx,p.proposal.message);check?.();if(m.id!==p.proposal.item||m.link.id!==d.id||!m.proposal||m.proposal.start!==p.values.start||m.proposal.end!==p.values.end)this.fail('Stale');}
    const sig=this.h.hash(JSON.stringify(p.target?['org-roster-v1',b.key,d.id,d.uid,d.ck,p.values,p.target,p.wide]:['org-command-v1',b.key,d.id,d.uid,d.ck,p.kind,p.values,p.note,...(p.proposal?[p.proposal.item]:[])])),prev=await this.get(b,sig,check);
    check?.();if(prev?.state==='sent')return {accepted:true,duplicate:true,verified:!!prev.verified};const xml=p.kind==='change'?O.changeXml(d.id,d.ck,d,p.values,sig,p.target||undefined,p.wide):O.cancelXml(d.id,d.ck,p.note);if(p.plan){await this.checkPlanned(ctx,p.plan.p,p.values,p.plan.conflicts);check?.();}
    const record={state:'pending',at:Date.now(),orgOp:p.kind,item:d.id,title:d.subject.slice(0,255),start:d.start,anchor:this.anchor(b,d),sig,expected:this.effect(p.target?{att:RosterWire.members(p.target)}:d,p.values),ack:false,...(p.kind==='change'?{oldEffect:this.effect(d,d)}:{})};await this.journal(b,entries=>{if(entries[alias])this.fail('OrganizerUncertain');if(Object.keys(entries).length>=4096)this.fail('JournalFull');entries[alias]=record;return {write:true};},check);
    try{check?.();}catch(e){await this.orgFinish(b,alias,record,false);throw e;}
    let cancelAck;
    try{
      const response=await ctx.read(p.kind==='change'?'UpdateItem':'CreateItem',xml);
      if(p.kind==='cancel')cancelAck=O.cancelAck(ctx.parser,response,{id:d.id,ck:d.ck});
      else O.ack(ctx.parser,response,p.kind,d.id);
    }catch(e){if(/^(?:Error(?:AccessDenied|SendAsDenied|StaleObject|ChangeKeyRequired|InvalidChangeKey|IrresolvableConflict|ItemNotFound|InvalidReferenceItem|CalendarCannotUpdateDeletedItem|CalendarCannotUpdateInconsistentAvailability|CalendarIsCancelledForDecline|CalendarIsCancelledForRemove|CalendarIsNotOrganizer|MeetingIsOutOfDate|InvalidPropertyForOperation|InvalidPropertyRequest|InvalidPropertyAppend|InvalidPropertyDelete|InvalidRecipients|RecipientNotFound|MessageSubmissionBlocked)|Authentication|IdentityChanged|Unavailable)$/.test(e?.code||'')){await this.orgFinish(b,alias,record,false);throw e;}this.h.refresh(b.key);this.fail('OrganizerUncertain');}
    record.ack=true;
    if(cancelAck){const {id,ck}=cancelAck.identity;record.slotStatus=cancelAck.slotStatus;if(id!=null)record.ackId=id;if(ck!=null)record.ackCk=ck;}
    try{await this.store(b,alias,record);}catch{this.fail('OrganizerUncertain');}let verified=false;try{verified=(await this.orgProof(ctx,record,d.folder))===true;if(verified)await this.orgFinish(b,alias,record,true);}catch{verified=false;}this.h.refresh(b.key);return {accepted:true,verified,duplicate:false,...(cancelAck?{slotStatus:record.slotStatus}:{})};}
};
