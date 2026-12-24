/* Один экземпляр серии (P2, строка 09): организатор, явная аудитория, чтение после записи.
   Изменение и отмена адресуются по OccurrenceItemId (мастер + ChangeKey + InstanceIndex).
   «Вся серия» и «будущая часть» не выполняются: семантика сдвига не подтверждена на целевой
   версии Exchange, поэтому scope с kind='series' отвергается с отдельным кодом. */
/* Соль создаётся один раз при загрузке: время и счётчик могут совпасть после перезапуска. */
const occurrenceSessionSalt=(()=>{
  const crypto=globalThis.crypto;
  if(typeof crypto?.getRandomValues==='function'){
    const bytes=new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  let salt='';
  for(let i=0;i<4;i++)salt+=Math.floor(Math.random()*0x100000000).toString(16).padStart(8,'0');
  return salt;
})();
var OccurrenceController = class extends OrganizerController {
  static nextSession=0;
  constructor(host){super(host);this.startedAt=Date.now();
    this.session=host?.session?.()??`${this.startedAt.toString(36)}.${occurrenceSessionSalt}.${(++OccurrenceController.nextSession).toString(36)}`;}
  /* Мастер берётся только из своего календаря и только организатором. Мастера серии нет в
     синхронизированных строках (CalendarView не отдаёт RecurringMaster), поэтому вход — любой
     идентификатор элемента серии: мастер или его экземпляр. */
  async seriesItem(ctx,id,folder,selected=null){
    const W=MeetingWire,d=W.series(ctx.parser,await ctx.read('GetItem',W.seriesRequest(id)));
    if(d.id!==(selected?selected.seriesId:id)||(selected&&d.uid!==selected.uid))this.fail('InvalidResponse');
    if(d.folder!==folder)this.fail('WrongFolder');
    return d;}
  async seriesMaster(ctx,id,allowOccurrence=false){
    const b=ctx.b;
    if(typeof id!=='string'||!id||id.length>4096)this.fail('InvalidId');
    const folder=await this.owned(ctx);
    let d=await this.seriesItem(ctx,id,folder),selected=null;
    if(d.itemType==='Occurrence'||d.itemType==='Exception'){
      if(!allowOccurrence||!d.seriesId||d.seriesId===id)this.fail('InvalidResponse');
      selected=d;d=await this.seriesItem(ctx,selected.seriesId,folder,selected);}
    if(d.itemType!=='RecurringMaster')this.fail('NotSeries');
    if(d.organizer!==b.email)this.fail('NotOrganizer');
    if(d.cancelled)this.fail('SeriesCancelled');
    if(!d.ck||!d.uid||!d.recurrence||!Number.isFinite(Date.parse(d.start))||!Number.isFinite(Date.parse(d.end))||Date.parse(d.end)<=Date.parse(d.start))this.fail('InvalidResponse');
    if(d.allDay)this.fail('AllDayUnsupported');
    if(selected)this.checkOccurrence(d,selected);
    return {master:d,selected};}
  /* Номер экземпляра считается по шаблону серии в её собственной зоне, а не по экранному порядку:
     пропущенный календарём месяц или год номер не занимает (см. recurrence.js). */
  slot(master,date){
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))this.fail('InvalidScope');
    const slots=Recurrence.seriesSlots(master.recurrence,{start:master.start,end:master.end,startTz:master.startTz||'UTC'},date,date);
    const hit=slots.find(s=>s.date===date);
    if(!hit)this.fail('SlotChanged');
    return hit;}
  checkOccurrence(master,d){
    if(d.itemType!=='Occurrence'&&d.itemType!=='Exception')this.fail('InvalidResponse');
    if(d.folder!==master.folder)this.fail('WrongFolder');
    if(!d.id||d.id===master.id||!d.ck||d.uid!==master.uid||d.organizer!==master.organizer||d.seriesId!==master.id||!Number.isFinite(Date.parse(d.recurrenceId)))this.fail('InvalidResponse');
    return d;}
  // Сравниваем исходный момент без потери долей секунды из RecurrenceId.
  sameSlot(a,b){const utc=s=>s.replace(/(\.\d*?[1-9])0+Z$/,'$1Z').replace(/\.0+Z$/,'Z');return utc(a)===utc(b);}
  sameOccurrenceRead(a,b,recovering=false){
    if(!this.sameSlot(a.recurrenceId,b.recurrenceId))this.fail(recovering?'OccurrenceUncertain':'SlotChanged');
    if(a.ck!==b.ck||a.cancelled!==b.cancelled||Date.parse(a.start)!==Date.parse(b.start)||Date.parse(a.end)!==Date.parse(b.end))this.fail(recovering?'OccurrenceUncertain':'Stale');}
  async occurrenceView(ctx,master,hit,identity){
    const W=MeetingWire;
    let d;try{d=this.checkOccurrence(master,W.occurrenceRead(ctx.parser,await ctx.read('GetItem',W.occurrenceReadRequest(master.id,master.ck,hit.index))));}
    catch(e){if(e?.code==='ErrorItemNotFound')this.fail('OccurrenceDeleted');throw e;}
    if(!this.sameSlot(d.recurrenceId,hit.start)||identity&&(d.id!==identity.id||!this.sameSlot(d.recurrenceId,identity.recurrenceId)))this.fail('SlotChanged');
    return d;}
  async occItem(ctx,master,id){return this.checkOccurrence(master,await this.seriesItem(ctx,id,master.folder));}
  async occSelection(ctx,id,date,audience){
    const {master,selected}=await this.seriesMaster(ctx,id,true),hit=this.slot(master,date),aud=this.audience(master,audience);
    const seen=await this.occurrenceView(ctx,master,hit,selected);
    // OccurrenceItemId содержит индекс, не ItemId. Сверяем его ответ с чтением по конкретному Id.
    const item=selected||await this.occItem(ctx,master,seen.id);
    this.sameOccurrenceRead(item,seen);
    if(seen.cancelled)this.fail('OccurrenceDeleted');
    return {master,hit,aud,seen,item,identity:{id:master.id,ck:master.ck,folder:master.folder,occId:item.id,occCk:item.ck,recurrenceId:item.recurrenceId}};}
  async occState(ctx,p,recovering=false){
    if(!p.occId||!p.recurrenceId||!p.ck||!p.occCk)this.fail('OccurrenceUncertain');
    const {master}=await this.seriesMaster(ctx,p.id);
    if(master.folder!==p.folder)this.fail('WrongFolder');
    const hit=this.slot(master,p.date);
    if(hit.index!==p.index)this.fail('SlotChanged');
    const occ=await this.occurrenceView(ctx,master,hit,{id:p.occId,recurrenceId:p.recurrenceId});
    const item=await this.occItem(ctx,master,p.occId);
    this.sameOccurrenceRead(item,occ,recovering);
    return {master,occ,item};}
  guard(b,id,index){return this.h.hash(JSON.stringify(['occ-lock-v1',b.key,id,index]));}
  sig(b,id,ck,index,change,aud){return this.h.hash(JSON.stringify(['occ-command-v1',b.key,id,ck,index,change.start,change.end,aud]));}
  audience(master,aud){if(aud!=='SendToNone'&&aud!=='SendToAllAndSaveCopy')this.fail('InvalidAudience');
    if(!master.guests.length&&aud!=='SendToNone')this.fail('InvalidAudience');return aud;}
  change(input){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='start'&&k!=='end'))this.fail('InvalidDraft');
    const v={start:String(input.start||''),end:String(input.end||'')};
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.start)||!Number.isFinite(Date.parse(v.start))||new Date(v.start).toISOString()!==v.start||
       !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.end)||!Number.isFinite(Date.parse(v.end))||new Date(v.end).toISOString()!==v.end)this.fail('InvalidDate');
    if(v.end<=v.start)this.fail('InvalidDate');return v;}
  /* Предпросмотр: сначала чтение, затем обязательная аудитория, затем единственный экземпляр. */
  async occPreview(key,id,input){
    const ctx=await this.previewIO(key),b=ctx.b;
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['date','change','audience','scope'].includes(k)))this.fail('InvalidDraft');
    const scope=input.scope===undefined?'occurrence':input.scope;
    if(scope==='series')this.fail('SeriesScopeUnsupported');
    if(scope!=='occurrence')this.fail('InvalidScope');
    const {master,hit,aud,seen,item,identity}=await this.occSelection(ctx,id,input.date,input.audience);
    if(seen.allDay===true||item.allDay===true)this.fail('AllDayUnsupported');
    const change=this.change(input.change);
    if(change.start===seen.start&&change.end===seen.end)this.fail('NoChange');
    const recipients=aud==='SendToNone'?[]:master.guests;
    return this.remember({key,binding:b,bindingGen:ctx.bindingGen,kind:'occurrence',...identity,index:hit.index,date:input.date,change,audience:aud,old:{start:seen.start,end:seen.end}},
      {kind:'occurrence',owner:b.email,subject:master.subject,date:input.date,index:hit.index,old:{start:seen.start,end:seen.end},start:change.start,end:change.end,audience:aud,recipients,notify:aud!=='SendToNone'});}
  async occCancelPreview(key,id,input){
    const ctx=await this.previewIO(key),b=ctx.b;
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['date','audience','scope','reason'].includes(k)))this.fail('InvalidDraft');
    const scope=input.scope===undefined?'occurrence':input.scope;
    if(scope==='series')this.fail('SeriesScopeUnsupported');
    if(scope!=='occurrence')this.fail('InvalidScope');
    const {master,hit,aud,seen,identity}=await this.occSelection(ctx,id,input.date,input.audience);
    const recipients=aud==='SendToNone'?[]:master.guests;
    return this.remember({key,binding:b,bindingGen:ctx.bindingGen,kind:'occCancel',...identity,index:hit.index,date:input.date,audience:aud,old:{start:seen.start,end:seen.end}},
      {kind:'occCancel',owner:b.email,subject:master.subject,date:input.date,index:hit.index,old:{start:seen.start,end:seen.end},audience:aud,recipients,notify:aud!=='SendToNone'});}
  submit(p){return ['occurrence','occCancel'].includes(p.kind)?this.occSubmit(p):super.submit(p);}
  async occWriteChecked(b,edit,check){
    if(!check)return this.journal(b,entries=>{edit(entries);return {write:true};});
    // Запись и откат занимают одно место в очереди: другие операции не видят
    // неподтверждённое состояние и не могут записать поверх него до отката.
    return this.withJournalQueue(b.hash,async()=>{
      check();
      const previous=await this.h.readJournal(b);check();
      const entries=Object.assign(Object.create(null),previous),before=Date.now()-400*86400000;
      for(const [k,e] of Object.entries(entries))if(e.state!=='pending'&&e.at<before)delete entries[k];
      edit(entries);
      await this.h.saveJournal(b,entries);
      try{check();}catch(e){
        try{await this.h.saveJournal(b,previous);}
        catch(rollbackError){Object.defineProperty(e,'cause',{value:rollbackError,writable:true,configurable:true});}
        throw e;
      }
    });}
  async occClear(b,alias,sig,retry=false,check){await this.occWriteChecked(b,entries=>{if(entries[alias])delete entries[alias];const receipt=sig&&entries[sig];if(receipt&&(receipt.state!=='sent'||retry&&receipt.verified===false))delete entries[sig];},check);}
  async occFinish(b,alias,record,check){await this.occWriteChecked(b,entries=>{
    if(!Object.hasOwn(entries,alias)&&!Object.hasOwn(entries,record.sig)&&Object.keys(entries).length>=4096)this.fail('JournalFull');
    delete entries[alias];entries[record.sig]={state:'sent',at:Date.now(),verified:true};
  },check);}
  async occSubmit(p){
    const ctx=await this.io(p.key,p.binding),b=ctx.b,W=MeetingWire,cancel=p.kind==='occCancel';
    const check=Object.hasOwn(p,'binding')?ctx.checkPreview:undefined;
    check?.();
    const sig=cancel?this.h.hash(JSON.stringify(['occ-cancel-v1',b.key,p.id,p.ck,p.index,p.audience])):this.sig(b,p.id,p.ck,p.index,p.change,p.audience),alias=this.guard(b,p.id,p.index);
    const prev=await this.get(b,sig,check);check?.();
    // Проверяем alias до очистки старых квитанций: под ним не должно быть даже просроченного sent.
    const pend=await this.withJournalQueue(b.hash,async()=>{
      check?.();const entries=await this.h.readJournal(b);check?.();
      if(Object.values(entries).some(e=>e?.state==='pending'&&e.feature==='series'&&e.item===p.id))this.fail('OccurrenceUncertain');
      return entries[alias]||null;
    });check?.();
    if(pend&&(pend.state!=='pending'||pend.sig!==sig||pend.occId!==p.occId||!pend.occCk||pend.occCk!==p.occCk||pend.recurrenceId!==p.recurrenceId||pend.folder!==p.folder))this.fail('OccurrenceUncertain');
    // Запись из предыдущего сеанса может скрывать принятый ACK. Снять её может только occRecover.
    if(pend?.state==='pending'&&(Object.hasOwn(pend,'session')?pend.session!==this.session:
      pend.folder&&pend.recurrenceId&&pend.at<this.startedAt))this.fail('OccurrenceUncertain');
    /* Чтение до записи: уже применённая отмена или изменение не отправляются второй раз. */
    const before=await this.occState(ctx,p);check?.();
    if(!cancel&&before.occ.cancelled)this.fail('OccurrenceDeleted');
    if(!cancel&&(before.occ.allDay===true||before.item.allDay===true))this.fail('AllDayUnsupported');
    const locked=pend&&this.acked?.has(sig);
    /* Уже применённое изменение не отправляется повторно, даже если ChangeKey мастера успел
       смениться: важно фактическое время экземпляра, а не давность предпросмотра. */
    if(cancel?before.occ.cancelled:before.occ.start===p.change.start&&before.occ.end===p.change.end){
      if(locked&&prev?.state!=='sent')this.fail('OccurrenceUncertain');
      await this.occFinish(b,alias,{sig},check);this.h.refresh(p.key);return {accepted:true,duplicate:true,verified:true};}
    if(prev?.state==='sent')return {accepted:true,duplicate:true,verified:false};
    if(before.master.ck!==p.ck||before.occ.ck!==p.occCk)this.fail('Stale');
    if(before.occ.start!==p.old.start||before.occ.end!==p.old.end)this.fail('Stale');
    // ACK без квитанции или неизвестный исход POST: прежнее состояние не разрешает повтор.
    if(locked)this.fail('OccurrenceUncertain');
    if(p.audience==='SendToAllAndSaveCopy'){
      const {series,roster}=await this.occurrenceDetails(ctx,p,before.master,before.occ);check?.();
      if(series.mine!=='Organizer')this.fail('NotOrganizer');
      if(series.allDay!==false)this.fail('OrganizerAllDay');
      if(series.meeting!==true||series.sent!==true||series.cancelled!==false)this.fail('NotSentMeeting');
      if((cancel?series.remove:series.modify)!==true)this.fail('OrganizerRights');
      // Даже совпадающие между собой составы могли измениться после предпросмотра.
      if(JSON.stringify(roster)!==JSON.stringify(p.roster))this.fail('RosterInvalid');
    }
    const record={state:'pending',at:Date.now(),orgOp:cancel?'occCancel':'occChange',item:p.id,ck:p.ck,folder:p.folder,occId:p.occId,occCk:p.occCk,recurrenceId:p.recurrenceId,index:p.index,date:p.date,title:before.master.subject.slice(0,255),old:p.old,expected:cancel?null:p.change,sig,audience:p.audience,session:this.session};
    /* Одна операция — одна запись ожидания (как в organizer-пути): блокировка хранится под
       alias, а квитанция под sig появляется только после ACK. Иначе список «результат не подтверждён»
       и счётчик в настройках показывали бы каждую операцию дважды. */
    await this.journal(b,entries=>{if(Object.keys(entries).length+1>4096)this.fail('JournalFull');entries[alias]=record;return {write:true};},check);
    /* Запись идёт с ConflictResolution=NeverOverwrite: сервер обязан отвергнуть UpdateItem,
       если мастер серии изменился между проверкой выше и POST (окно, которое локально закрыть
       нельзя). Отказ по версии не повторяется: ожидание снимается, клиент получает Stale и
       должен заново прочитать экземпляр (новый предпросмотр), а не перезаписать чужое изменение. */
    const expected={seriesId:p.id,recurrenceId:p.recurrenceId};
    // POST ещё не было: откатываем только alias, сохраняя ожидание прежней команды.
    try{check?.();}catch(e){
      try{await this.store(b,alias,pend);}
      catch(rollbackError){Object.defineProperty(e,'cause',{value:rollbackError,writable:true,configurable:true});}
      throw e;
    }
    let ack;
    try{
      if(cancel){const xml=await ctx.read('DeleteItem',W.cancelOccurrence(p.id,p.ck,p.index,p.audience));
        ack=W.cancelOccurrenceAck?W.cancelOccurrenceAck(ctx.parser,xml,expected):W.deleteAck(ctx.parser,xml);}
      else ack=W.occurrenceAck(ctx.parser,await ctx.read('UpdateItem',W.occurrenceChange(p.id,p.ck,p.index,p.change,p.audience)),expected);}
    catch(e){const c=e?.code||'';
      let rejection=e;
      if(/^Error(?:StaleObject|ChangeKeyRequired|InvalidChangeKey|IrresolvableConflict)$/.test(c))rejection=new Ews.Fault('Stale');
      else if(!cancel&&c==='ErrorItemNotFound')rejection=new Ews.Fault('OccurrenceDeleted');
      else if(!/^(?:Error(?:AccessDenied|SendAsDenied|ItemNotFound|InvalidReferenceItem|InvalidPropertyForOperation|InvalidPropertyRequest|InvalidRecipients|RecipientNotFound|MessageSubmissionBlocked|CalendarIsNotOrganizer|MeetingIsOutOfDate)|Authentication|HTTP40[0134]|IdentityChanged|Unavailable)$/.test(c)){
        (this.acked??(this.acked=new Set())).add(sig);
        this.h.refresh(b.key);this.fail('OccurrenceUncertain');}
      // Отказ проверки привязки (включая откат) по-прежнему важнее серверного кода.
      let bindingFailed=false;
      const checkClear=check&&(()=>{try{check();}catch(error){bindingFailed=true;throw error;}});
      try{await this.occClear(b,alias,sig,false,checkClear);}
      catch(cleanupError){
        if(bindingFailed)throw cleanupError;
        Object.defineProperty(rejection,'cause',{value:cleanupError,writable:true,configurable:true});
      }
      throw rejection;
    }
    (this.acked??(this.acked=new Set())).add(sig);
    const ackId=ack?.identity?.id??ack?.id;
    const ackIdDiffers=ackId!=null&&ackId!==p.occId;
    const differentSlot=ack?.slotStatus==='different-slot'||ackIdDiffers;
    /* Подтверждение пишется до чтения: неудачное чтение не повод отправлять команду снова.
       При чужом слоте сохраняем блокировку для восстановления, если хватает места для ACK. */
    try{await this.journal(b,entries=>{
      const hasAlias=Object.hasOwn(entries,alias);
      let dropAlias=!differentSlot&&hasAlias;
      const growth=(Object.hasOwn(entries,sig)?0:1)-(dropAlias?1:0);
      if(growth>0&&Object.keys(entries).length>=4096){
        if(!hasAlias)this.fail('JournalFull');
        dropAlias=true;
      }
      if(dropAlias)delete entries[alias];
      entries[sig]={state:'sent',at:Date.now(),verified:false};
      return {write:true};
    });}catch(journalError){
      const e=new Ews.Fault('OccurrenceUncertain');
      Object.defineProperty(e,'cause',{value:journalError,writable:true,configurable:true});
      if(differentSlot){e.slotStatus='different-slot';e.ackIdDiffers=ackIdDiffers;}
      throw e;
    }
    if(differentSlot){this.h.refresh(b.key);return {accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers};}
    let verified=false;
    // Только после успешного DeleteItem исчезновение подтверждённого ItemId дополняет ответ сервера.
    try{const d=await this.occItem(ctx,before.master,cancel?p.occId:ack.id);
      verified=this.sameSlot(d.recurrenceId,p.recurrenceId)&&(cancel?d.cancelled:!d.cancelled&&Date.parse(d.start)===Date.parse(p.change.start)&&Date.parse(d.end)===Date.parse(p.change.end));}
    catch(e){verified=cancel&&e?.code==='ErrorItemNotFound';}
    if(verified)await this.journal(b,entries=>{if(entries[sig]?.state==='sent')entries[sig]={state:'sent',at:Date.now(),verified:true};return {write:true};}).catch(()=>{});
    this.h.refresh(b.key);return {accepted:true,verified,duplicate:false};}
  /* Чтение после потери ответа: совпало с целью — не отправлять; совпало с исходным — снять
     блокировку и разрешить только явный повтор; иначе — оставить блокировку и не угадывать. */
  async occRecover(key,id,index,date){
    return this.serial(key,async()=>{
      const ctx=await this.io(key),b=ctx.b,check=ctx.checkPreview,alias=this.guard(b,id,index),rec=await this.get(b,alias,check);
      if(rec?.state!=='pending'||!['occChange','occCancel'].includes(rec.orgOp)||!Number.isInteger(rec.index)||rec.index!==index)this.fail('NothingPending');
      // Запись операции есть, но без опознавательных полей: это неопределённый исход, а не «нечего восстанавливать».
      if(!['item','ck','folder','occId','occCk','recurrenceId','date','sig'].every(k=>typeof rec[k]==='string'&&rec[k]))this.fail('OccurrenceUncertain');
      if(rec.date!==date||rec.item!==id)this.fail('Stale');
      const cancel=rec.orgOp==='occCancel';
      const hasTimes=v=>v&&typeof v==='object'&&!Array.isArray(v)&&
        typeof v.start==='string'&&v.start&&typeof v.end==='string'&&v.end;
      if(!hasTimes(rec.old)||(!cancel&&!hasTimes(rec.expected)))this.fail('OccurrenceUncertain');
      let occ;try{({occ}=await this.occState(ctx,{...rec,id},true));}
      catch(e){if(e?.code==='OccurrenceDeleted'||e?.code==='ErrorItemNotFound')this.fail('OccurrenceUncertain');throw e;}
      check?.();
      if(cancel?occ.cancelled:!occ.cancelled&&occ.start===rec.expected.start&&occ.end===rec.expected.end){await this.occFinish(b,alias,rec,check);this.h.refresh(key);return {applied:true,verified:true};}
      if(!occ.cancelled&&occ.start===rec.old.start&&occ.end===rec.old.end){await this.occClear(b,alias,rec.sig,true,check);this.h.refresh(key);return {applied:false,retry:true};}
      this.fail('OccurrenceUncertain');},this.locks);}
  async occPending(key){const b=this.h.binding(key);if(!b)return [];
    return this.journal(b,entries=>({value:Object.values(entries).filter(e=>e.state==='pending'&&['occChange','occCancel'].includes(e.orgOp)).map(e=>({id:e.item,index:e.index,date:e.date,kind:e.orgOp,title:e.title||'',at:e.at}))}));}
};