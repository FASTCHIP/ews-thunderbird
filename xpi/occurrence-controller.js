/* Один экземпляр серии (P2, строка 09): организатор, явная аудитория, чтение после записи.
   Изменение и отмена адресуются по OccurrenceItemId (мастер + ChangeKey + InstanceIndex).
   «Вся серия» и «будущая часть» не выполняются: семантика сдвига не подтверждена на целевой
   версии Exchange, поэтому scope с kind='series' отвергается с отдельным кодом. */
var OccurrenceController = class extends OrganizerController {
  /* Мастер берётся только из своего календаря и только организатором. Мастера серии нет в
     синхронизированных строках (CalendarView не отдаёт RecurringMaster), поэтому вход — любой
     идентификатор элемента серии: мастер или его экземпляр. */
  async seriesMaster(ctx,id){
    const W=MeetingWire,b=ctx.b;
    if(typeof id!=='string'||!id||id.length>4096)this.fail('InvalidId');
    const folder=await this.owned(ctx);
    let d=W.series(ctx.parser,await ctx.read('GetItem',W.seriesRequest(id)));
    if(d.itemType==='Occurrence'||d.itemType==='Exception'){
      if(!d.seriesId||d.seriesId===id)this.fail('InvalidResponse');
      d=W.series(ctx.parser,await ctx.read('GetItem',W.seriesRequest(d.seriesId)));}
    if(d.itemType!=='RecurringMaster')this.fail('NotSeries');
    if(d.folder!==folder)this.fail('WrongFolder');
    if(d.organizer!==b.email)this.fail('NotOrganizer');
    if(d.cancelled)this.fail('SeriesCancelled');
    if(!d.uid||!d.recurrence||!Number.isFinite(Date.parse(d.start))||!Number.isFinite(Date.parse(d.end))||Date.parse(d.end)<=Date.parse(d.start))this.fail('InvalidResponse');
    if(d.allDay)this.fail('AllDayUnsupported');
    return d;}
  /* Номер экземпляра считается по шаблону серии в её собственной зоне, а не по экранному порядку:
     пропущенный календарём месяц или год номер не занимает (см. recurrence.js). */
  slot(master,date){
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))this.fail('InvalidScope');
    const slots=Recurrence.seriesSlots(master.recurrence,{start:master.start,end:master.end,startTz:master.startTz||'UTC'},date,date);
    const hit=slots.find(s=>s.date===date);
    if(!hit)this.fail('SlotChanged');
    return hit;}
  async occurrenceView(ctx,master,index){
    let d;try{d=MeetingWire.occurrenceRead(ctx.parser,await ctx.read('GetItem',MeetingWire.occurrenceReadRequest(master.id,master.ck,index)));}
    catch(e){if(e?.code==='ErrorItemNotFound')this.fail('OccurrenceDeleted');throw e;}
    if(d.itemType!=='Occurrence'&&d.itemType!=='Exception')this.fail('InvalidResponse');
    if(d.uid!==master.uid||d.organizer!==master.organizer)this.fail('InvalidResponse');
    if(d.seriesId&&d.seriesId!==master.id)this.fail('InvalidResponse');
    if(d.cancelled)this.fail('OccurrenceDeleted');
    return d;}
  /* Свежий мастер и экземпляр: после записи ChangeKey мастера меняется, поэтому читать
     экземпляр старым OccurrenceItemId нельзя. */
  async occState(ctx,id,index){const master=await this.seriesMaster(ctx,id);return {master,occ:await this.occurrenceView(ctx,master,index)};}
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
    const ctx=await this.io(key),b=ctx.b;
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['date','change','audience','scope'].includes(k)))this.fail('InvalidDraft');
    const scope=input.scope===undefined?'occurrence':input.scope;
    if(scope==='series')this.fail('SeriesScopeUnsupported');
    if(scope!=='occurrence')this.fail('InvalidScope');
    const master=await this.seriesMaster(ctx,id),hit=this.slot(master,input.date),aud=this.audience(master,input.audience);
    const seen=await this.occurrenceView(ctx,master,hit.index);
    if(Date.parse(seen.recurrenceId)!==Date.parse(hit.start))this.fail('SlotChanged');
    const change=this.change(input.change);
    if(change.start===seen.start&&change.end===seen.end)this.fail('NoChange');
    const recipients=aud==='SendToNone'?[]:master.guests;
    return this.remember({key,kind:'occurrence',id:master.id,ck:master.ck,index:hit.index,date:input.date,change,audience:aud,old:{start:seen.start,end:seen.end}},
      {kind:'occurrence',owner:b.email,subject:master.subject,date:input.date,index:hit.index,old:{start:seen.start,end:seen.end},start:change.start,end:change.end,audience:aud,recipients,notify:aud!=='SendToNone'});}
  async occCancelPreview(key,id,input){
    const ctx=await this.io(key),b=ctx.b;
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['date','audience','scope','reason'].includes(k)))this.fail('InvalidDraft');
    const scope=input.scope===undefined?'occurrence':input.scope;
    if(scope==='series')this.fail('SeriesScopeUnsupported');
    if(scope!=='occurrence')this.fail('InvalidScope');
    const master=await this.seriesMaster(ctx,id),hit=this.slot(master,input.date),aud=this.audience(master,input.audience);
    const seen=await this.occurrenceView(ctx,master,hit.index);
    if(Date.parse(seen.recurrenceId)!==Date.parse(hit.start))this.fail('SlotChanged');
    const recipients=aud==='SendToNone'?[]:master.guests;
    return this.remember({key,kind:'occCancel',id:master.id,ck:master.ck,index:hit.index,date:input.date,audience:aud,old:{start:seen.start,end:seen.end}},
      {kind:'occCancel',owner:b.email,subject:master.subject,date:input.date,index:hit.index,old:{start:seen.start,end:seen.end},audience:aud,recipients,notify:aud!=='SendToNone'});}
  submit(p){return ['occurrence','occCancel'].includes(p.kind)?this.occSubmit(p):super.submit(p);}
  async occClear(b,alias,sig){await this.journal(b,entries=>{if(entries[alias])delete entries[alias];if(sig&&entries[sig]&&entries[sig].state!=='sent')delete entries[sig];return {write:true};});}
  async occFinish(b,alias,record){await this.journal(b,entries=>{delete entries[alias];entries[record.sig]={state:'sent',at:Date.now(),verified:true};return {write:true};});}
  async occSubmit(p){
    const ctx=await this.io(p.key),b=ctx.b,W=MeetingWire,cancel=p.kind==='occCancel';
    const sig=cancel?this.h.hash(JSON.stringify(['occ-cancel-v1',b.key,p.id,p.ck,p.index,p.audience])):this.sig(b,p.id,p.ck,p.index,p.change,p.audience),alias=this.guard(b,p.id,p.index);
    const prev=await this.get(b,sig),pend=await this.get(b,alias);
    if(prev?.state==='sent')return {accepted:true,duplicate:true,verified:!!prev.verified};
    if(pend&&pend.sig!==sig)this.fail('OccurrenceUncertain');
    /* Чтение до записи: уже применённая отмена или изменение не отправляются второй раз. */
    let before=null;try{before=await this.occState(ctx,p.id,p.index);}
    catch(e){if(e?.code!=='OccurrenceDeleted'||!cancel)throw e;await this.occFinish(b,alias,{sig});this.h.refresh(p.key);return {accepted:true,duplicate:true,verified:true};}
    /* Уже применённое изменение не отправляется повторно, даже если ChangeKey мастера успел
       смениться: важно фактическое время экземпляра, а не давность предпросмотра. */
    if(!cancel&&before.occ.start===p.change.start&&before.occ.end===p.change.end){await this.occFinish(b,alias,{sig});this.h.refresh(p.key);return {accepted:true,duplicate:true,verified:true};}
    if(before.master.ck!==p.ck)this.fail('Stale');
    if(before.occ.start!==p.old.start||before.occ.end!==p.old.end)this.fail('Stale');
    const record={state:'pending',at:Date.now(),orgOp:cancel?'occCancel':'occChange',item:p.id,index:p.index,date:p.date,title:before.master.subject.slice(0,255),old:p.old,expected:cancel?null:p.change,sig,audience:p.audience};
    /* Одна операция — одна запись ожидания (как в organizer-пути): блокировка хранится под
       alias, а sig появляется только после завершения. Иначе список «результат не подтверждён»
       и счётчик в настройках показывали бы каждую операцию дважды. */
    await this.journal(b,entries=>{if(Object.keys(entries).length+1>4096)this.fail('JournalFull');entries[alias]=record;return {write:true};});
    let ack=null;try{ack=cancel?(W.deleteAck(ctx.parser,await ctx.read('DeleteItem',W.cancelOccurrence(p.id,p.ck,p.index,p.audience))),null):W.occurrenceAck(ctx.parser,await ctx.read('UpdateItem',W.occurrenceChange(p.id,p.ck,p.index,p.change,p.audience)));}
    catch(e){if(/^(?:Error(?:AccessDenied|SendAsDenied|StaleObject|ChangeKeyRequired|InvalidChangeKey|IrresolvableConflict|ItemNotFound|InvalidReferenceItem|InvalidPropertyForOperation|InvalidPropertyRequest|InvalidRecipients|RecipientNotFound|MessageSubmissionBlocked|CalendarIsNotOrganizer|MeetingIsOutOfDate)|Authentication|HTTP40[0134]|IdentityChanged|Unavailable)$/.test(e?.code||'')){await this.occClear(b,alias,sig);throw e;}this.h.refresh(b.key);this.fail('OccurrenceUncertain');}
    /* Подтверждение пишется до чтения: неудачное чтение не повод отправлять команду снова. */
    try{await this.journal(b,entries=>{delete entries[alias];entries[sig]={state:'sent',at:Date.now(),verified:false};return {write:true};});}catch{this.fail('OccurrenceUncertain');}
    let verified=false;
    if(cancel){try{await this.occState(ctx,p.id,p.index);}catch(e){verified=e?.code==='OccurrenceDeleted';}}
    else try{const d=await this.detail(ctx,ack.id,'calendar');verified=d.folder===before.master.folder&&d.uid===before.master.uid&&Date.parse(d.start)===Date.parse(p.change.start)&&Date.parse(d.end)===Date.parse(p.change.end);}
    catch{/* ответ получен, чтение не удалось: повторной отправки нет */}
    if(verified)await this.journal(b,entries=>{if(entries[sig]?.state==='sent')entries[sig]={state:'sent',at:Date.now(),verified:true};return {write:true};}).catch(()=>{});
    this.h.refresh(b.key);return {accepted:true,verified,duplicate:false};}
  /* Чтение после потери ответа: совпало с целью — не отправлять; совпало с исходным — снять
     блокировку и разрешить только явный повтор; иначе — оставить блокировку и не угадывать. */
  async occRecover(key,id,index,date){
    return this.serial(key,async()=>{
      const ctx=await this.io(key),b=ctx.b,alias=this.guard(b,id,index),rec=await this.get(b,alias);
      if(!rec||!['occChange','occCancel'].includes(rec.orgOp)||rec.index!==index)this.fail('NothingPending');
      if(rec.date!==date)this.fail('Stale');
      let master,occ;try{const s=await this.occState(ctx,id,index);master=s.master;occ=s.occ;}
      catch(e){if(e?.code!=='OccurrenceDeleted')throw e;
        if(rec.orgOp==='occCancel'){await this.occFinish(b,alias,rec);this.h.refresh(key);return {applied:true,verified:true};}
        await this.occClear(b,alias,rec.sig);this.h.refresh(key);return {applied:false,retry:true};}
      if(rec.orgOp==='occCancel'){if(occ.start===rec.old.start&&occ.end===rec.old.end){await this.occClear(b,alias,rec.sig);this.h.refresh(key);return {applied:false,retry:true};}this.fail('OccurrenceUncertain');}
      if(occ.start===rec.expected.start&&occ.end===rec.expected.end){await this.occFinish(b,alias,rec);this.h.refresh(key);return {applied:true,verified:true};}
      if(occ.start===rec.old.start&&occ.end===rec.old.end){await this.occClear(b,alias,rec.sig);this.h.refresh(key);return {applied:false,retry:true};}
      this.fail('OccurrenceUncertain');},this.locks);}
  async occPending(key){const b=this.h.binding(key);if(!b)return [];
    return this.journal(b,entries=>({value:Object.values(entries).filter(e=>e.state==='pending'&&['occChange','occCancel'].includes(e.orgOp)).map(e=>({id:e.item,index:e.index,date:e.date,kind:e.orgOp,title:e.title||'',at:e.at}))}));}
};