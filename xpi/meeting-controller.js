/* Privileged orchestration is injected by api.js; this module has no network of its own. */
var MeetingController = class {
  constructor(host){this.h=host;this.W=MeetingWire;this.previews=new Map();this.locks=new Map();this.journalQueues=new Map();
    this.personalEdits=new Map();this.activePersonalEdits=new Set();this.personalEditSeq=0n;
    this.personalBindingIds=new WeakMap();this.personalBindingSeq=0;}
  fail(code){throw new Ews.Fault(code);}
  mailbox(key,expected){const b=this.h.binding(key);if(b&&expected!==undefined&&b!==expected)this.fail('PreviewExpired');if(!b||b.dead||!b.ready||b.c.getProperty('disabled')||this.h.offline())this.fail('Unavailable');if(!this.h.ownerStillMatches(b))this.fail('IdentityChanged');if(b.backoff>Date.now())this.fail('ServerBusy');return b;}
  async io(key,expected,forPreview=false,beforeAuth){const b=this.mailbox(key,expected);
    if(forPreview&&b.clearing)this.fail('PreviewExpired');
    beforeAuth?.(b);
    const bindingGen=b.gen,auth=await this.h.credentials(b),checkPreview=()=>this.mailbox(key,b);
    if(expected!==undefined)checkPreview();
    if(forPreview&&b.gen!==bindingGen)this.fail('PreviewExpired');
    const checkCurrent=()=>{if(this.mailbox(key)!==b)this.fail('IdentityChanged');};
    const call=(op,body)=>this.h.call(b,auth,op,body);
    return {b,bindingGen,parser:this.h.parser(),checkPreview,checkCurrent,call,read:(op,body,check)=>{(check||checkCurrent)();return call(op,body);}};}
  previewIO(key){return this.io(key,undefined,true);}
  async owned(ctx,folder='calendar',strictPersonal=false){const {read,parser,b}=ctx,W=this.W;
    const id=async owner=>{
      if(!strictPersonal)return W.parseFolder(parser,await read('GetFolder',W.folderRequest(folder,owner)),folder);
      const xml=await read('GetFolder',W.personalModifyFolderRequest(owner));
      return strictPersonal==='delete'?W.personalDeleteFolder(parser,xml):W.personalModifyFolder(parser,xml);
    };
    const primary=await id(''),selected=await id(b.email);if(primary!==selected)this.fail('WrongPrincipal');return primary;}
  async detail(ctx,id,kind,checkAllDay){const W=this.W;const d=W.details(ctx.parser,await ctx.read('GetItem',W.detailsRequest(id,kind,checkAllDay)),kind,checkAllDay);if(d.id!==id)this.fail('InvalidResponse');return d;}
  async attachment(key,itemId,attachmentId){const ctx=await this.io(key),W=this.W;
    if(ctx.b.key!==key)this.fail('IdentityChanged');
    if(!ctx.b.rows.some(row=>row.id===itemId))this.fail('RequestMissing');
    const item=await this.detail(ctx,itemId,'calendar');
    if(this.mailbox(key)!==ctx.b)this.fail('IdentityChanged');
    const folder=await this.owned(ctx);
    if(this.mailbox(key)!==ctx.b)this.fail('IdentityChanged');
    if(item.folder!==folder)this.fail('WrongFolder');
    const xml=await ctx.read('GetAttachment',W.attachmentRequest(item,attachmentId));
    if(this.mailbox(key)!==ctx.b)this.fail('IdentityChanged');
    return W.parseAttachment(ctx.parser,xml,item,attachmentId);}
  async attachmentMail(key,internetId,attachmentId){const W=this.W;
    internetId=W.messageId(internetId);
    // invitation() повторно валидирует уже нормализованный Message-ID; проверяем его до сети.
    W.messageId(internetId);
    if(typeof attachmentId!=='string'||!attachmentId||attachmentId.length>4096)this.fail('InvalidItem');
    const ctx=await this.io(key);
    if(ctx.b.key!==key)this.fail('IdentityChanged');
    const v=await this.invitation(ctx,{kind:'request',internetId});
    const xml=await ctx.read('GetAttachment',W.attachmentRequest(v.d,attachmentId));
    if(this.mailbox(key)!==ctx.b)this.fail('IdentityChanged');
    try{return W.parseAttachment(ctx.parser,xml,v.d,attachmentId);}
    catch(e){if(e instanceof Ews.Fault&&e.code==='InvalidAttachmentResponse')this.fail('InvalidResponse');throw e;}}
  async lookup(ctx,folder,by,v,expect){return this.W.found(ctx.parser,await ctx.read('FindItem',this.W.find(folder,by,v)),expect);}
  async invitation(ctx,source){const {b}=ctx,W=this.W;const calFolder=await this.owned(ctx);let d,linked=null;
    if(source.kind==='request'){const inbox=await this.owned(ctx,'inbox'),internetId=W.messageId(source.internetId);const f=await this.lookup(ctx,inbox,'internet',internetId,'MeetingRequest');if(!f)this.fail('RequestMissing');d=await this.detail(ctx,f.id,'request');if(d.folder!==inbox||W.messageId(d.internetId)!==internetId)this.fail('WrongFolder');if(d.link){linked=await this.detail(ctx,d.link,'calendar',true);if(linked.folder!==calFolder||!linked.isMeeting||!linked.guests.includes(b.email)||linked.org!==d.org||linked.subject!==d.subject||Date.parse(linked.start)!==Date.parse(d.start)||Date.parse(linked.end)!==Date.parse(d.end)||!linked.uid||linked.uid!==d.uid||linked.cancelled)this.fail('Stale');}}
    else if(source.kind==='calendar'){const row=b.rows.find(x=>x.id===source.id);if(!row)this.fail('RequestMissing');d=await this.detail(ctx,row.id,'calendar',true);if(d.folder!==calFolder)this.fail('WrongFolder');}else this.fail('InvalidItem');
    if(d.obsolete)this.fail('Stale');if(d.delegated)this.fail('WrongPrincipal');
    if(!d.isMeeting||!d.org||d.org===b.email||!d.guests.includes(b.email)||d.cancelled||!d.uid||!d.subject||!Number.isFinite(Date.parse(d.start))||!Number.isFinite(Date.parse(d.end)))this.fail('NotInvitation');
    if(d.itemType!=='Single'||(linked&&linked.itemType!=='Single'))this.fail('SeriesUnsupported');if(d.processed&&!linked)this.fail('Stale');const reference=d.processed?linked:d;const mine=linked?.mine||d.mine;const actions=reference.actions.filter(a=>W.response[a]!==mine);
    const stamp=this.h.hash(JSON.stringify([b.key,d.folder,d.id,d.ck,d.uid,d.org,d.guests,d.start,d.end,d.actions,linked?.id||'',linked?.ck||'',reference.id,reference.actions,mine]));return {d,linked,reference,actions,stamp,calFolder,mine};}
  async inspectInvitation(key,source){const ctx=await this.io(key),v=await this.invitation(ctx,source);return this.view(v,ctx.b.email);}
  view(v,owner){const d=v.d,source=v.linked??v.reference??d,dates=source.allDayDates;
    return {owner,subject:d.subject,start:d.start,end:d.end,location:d.location,organizer:d.org,actions:v.actions,status:v.mine,attachments:d.attachments||null,proposable:d.proposable===true,
      ...(source.allDay===true?{allDay:true,allDayDates:dates?{start:dates.start,end:dates.end}:null}:{})};}
  async mailSource(account,header){const b=this.h.forAccount(account);if(!b)this.fail('NotManaged');const src={kind:'request',internetId:this.W.messageId(header)};const info=await this.inspectInvitation(b.key,src);return {key:b.key,source:src,info};}
  list(key,withCoverage){
    const b=this.h.binding(key);
    if(withCoverage===true){
      // Читаем только локальную копию: сеть и задержка сервера не меняют её возраст.
      if(!b||b.dead||b.ready!==true||b.c.getProperty('disabled'))this.fail('Unavailable');
      if(b.clearing)this.fail('PreviewExpired');
      if(typeof key!=='string'||!key||b.key!==key||!b.email||Ews.mail(b.email)!==b.email||
        !this.h.ownerStillMatches(b))this.fail('IdentityChanged');
    }else if(!b)return [];
    const incoming=b.rows.filter(r=>!r.cancelled&&r.organizer&&r.organizer.address!==b.email&&r.guests?.some(g=>g.address===b.email));
    const rows=this.orderedRows(incoming).map(r=>({id:r.id,title:r.title,start:r.a,organizer:r.organizer.address}));
    return withCoverage===true?{key,rows,copy:this.snapshotCopy(b,Date.now())}:rows;}
  remember(p,view){if(typeof p.key!=='string'||!p.key)this.fail('InvalidItem');
    // Base meeting previews, orgPreview/orgProposalPreview, and both occurrence previews pass bindingGen.
    // Check any own bindingGen property, even when undefined, regardless of preview kind.
    const {bindingGen,...intent}=p;
    if(Object.hasOwn(p,'bindingGen')&&p.binding?.gen!==bindingGen)this.fail('PreviewExpired');
    const now=Date.now();for(const [id,x] of this.previews)if(x.expires<=now)this.previews.delete(id);if(this.previews.size>=100)this.fail('TooManyPreviews');const token=this.h.uuid();this.previews.set(token,{...intent,expires:now+5*60*1000});return {...view,token};}
  revokePreviews(key){let count=0;
    for(const map of [this.previews,this.personalEdits]){
      for(const [token,p] of map)if(p.key===key){map.delete(token);count++;}
    }
    for(const p of this.activePersonalEdits)if(p.key===key)p.revoked=true;
    return count;}
  async directory(key,raw,source){if(source!==undefined&&source!=='directory'&&source!=='contacts')this.fail('DirectoryScope');
    const q=PlannerWire.query(raw),ctx=await this.io(key);await this.owned(ctx);
    const xml=await ctx.read('ResolveNames',PlannerWire.resolveRequest(q,source));
    if(this.h.binding(key)!==ctx.b)this.fail('IdentityChanged');if(ctx.b.gen!==ctx.bindingGen)this.fail('PreviewExpired');
    if(!this.h.ownerStillMatches(ctx.b))this.fail('IdentityChanged');
    return {...PlannerWire.resolution(ctx.parser,xml),source:source==='contacts'?'contacts':'directory'};}
  async roomLists(key){const ctx=await this.io(key);await this.owned(ctx);const r=PlannerWire.roomResults(ctx.parser,await ctx.read('GetRoomLists',PlannerWire.listsRequest()),'lists');ctx.b.plannerLists={at:Date.now(),ids:new Set(r.items.map(x=>x.email))};return r;}
  async rooms(key,list){const e=this.W.address(list),checkList=b=>{const cache=b.plannerLists;if(!cache?.ids.has(e)||cache.at<Date.now()-10*60000)this.fail('RoomListExpired');};
    const ctx=await this.io(key,undefined,false,checkList);checkList(ctx.b);await this.owned(ctx);return PlannerWire.roomResults(ctx.parser,await ctx.read('GetRooms',PlannerWire.roomsRequest(e)),'rooms');}
  async availability(key,input){const ctx=await this.io(key),p=PlannerWire.spec(ctx.b.email,input);await this.owned(ctx);const rows=PlannerWire.availability(ctx.parser,await ctx.read('GetUserAvailability',PlannerWire.availabilityRequest(p)),p);return {start:p.start,end:p.end,duration:p.duration,count:p.count,interval:p.interval,rows,choices:PlannerWire.suggestions(p,rows),checked:Date.now()};}
  async checkPlanned(ctx,p,v,expect){const rows=PlannerWire.availability(ctx.parser,await ctx.read('GetUserAvailability',PlannerWire.availabilityRequest(p)),p);const choice=PlannerWire.suggestions(p,rows).find(c=>c.start===v.start&&c.end===v.end);if(!choice||JSON.stringify(choice.optionalConflicts)!==JSON.stringify(expect))this.fail('SlotChanged');}
  attachmentSummary(files){
    if(!files?.length)return null;
    const bytes=files.reduce((sum,{base64})=>sum+base64.length/4*3-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),0);
    return {count:files.length,names:files.map(file=>file.name),bytes};
  }
  createView(v,owner){const {subject,start,end,location,body,required,optional,resources=[]}=v;
    const view={kind:'create',owner,subject,start,end,location,body,required,optional,resources,recipients:[...required,...optional,...resources],attachments:this.attachmentSummary(v.attachments)};
    for(const k of ['allDay','reminder','busy','sensitivity','categories'])if(v[k]!==undefined)view[k]=v[k];
    return this.recurrenceView(view,v.recurrence);}
  recurrenceView(view,repeat){
    const summary=this.recurrenceSummary(repeat);
    if(!summary)return view;
    view.recurrenceSummary=summary;
    // Прогноз по шаблону без учёта серверных исключений.
    try{
      const rows=Recurrence.nextDates(repeat,3);
      if(Array.isArray(rows)&&rows.length>0&&rows.length<=3&&
         rows.every(({date,index},i)=>index===i+1&&typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)))
        view.recurrenceDates=rows.map(row=>row.date);
    }catch{ /* Без расчёта оставляем прежнюю сводку. */ }
    return view;
  }
  recurrenceSummary(repeat){
    if(!repeat?.range)return '';
    const {type,interval:n,range}=repeat;
    const plural=(x,one,few,many)=>x%100>=11&&x%100<=14?many:x%10===1?one:x%10>=2&&x%10<=4?few:many;
    const days={Monday:'понедельник',Tuesday:'вторник',Wednesday:'среда',Thursday:'четверг',Friday:'пятница',Saturday:'суббота',Sunday:'воскресенье'};
    const month=({January:'января',February:'февраля',March:'марта',April:'апреля',May:'мая',June:'июня',July:'июля',August:'августа',September:'сентября',October:'октября',November:'ноября',December:'декабря'})[repeat.month];
    const text=type==='Daily'?(n===1?'ежедневно':`каждые ${n} ${plural(n,'день','дня','дней')}`):
      type==='Weekly'&&Array.isArray(repeat.days)?`${n===1?'еженедельно':`раз в ${n} ${plural(n,'неделю','недели','недель')}`}, дни: ${repeat.days.map(d=>days[d]).join(', ')}`:
      type==='AbsoluteMonthly'?`${n===1?'ежемесячно':`раз в ${n} ${plural(n,'месяц','месяца','месяцев')}`} ${repeat.dayOfMonth}-го числа`:
      type==='AbsoluteYearly'?`ежегодно, ${repeat.dayOfMonth} ${month}`:
      ['RelativeMonthly','RelativeYearly'].includes(type)?`${type==='RelativeYearly'?'ежегодно, месяц: '+month:'интервал в месяцах: '+n}, ${days[repeat.days[0]]}, ${{First:'первый',Second:'второй',Third:'третий',Fourth:'четвёртый',Last:'последний'}[repeat.index]}`:'';
    const end=range.kind==='none'?'без окончания':range.kind==='count'?`${range.count} ${plural(range.count,'раз','раза','раз')}`:range.kind==='date'?`до ${range.end}`:'';
    return text&&end?`Повтор: ${text}; ${end}`:'';
  }
  async previewPlanned(key,input,g){const ctx=await this.previewIO(key),v=this.W.draft(input,ctx.b.email);if(!g||!Array.isArray(g.optionalConflicts)||g.optionalConflicts.length>30||!g.spec)this.fail('PlannerRange');const p=PlannerWire.spec(ctx.b.email,g.spec);if(p.duration*60000!==Date.parse(v.end)-Date.parse(v.start)||[['Required',v.required],['Optional',v.optional],['Resource',v.resources||[]]].some(([role,list])=>JSON.stringify(p.people.filter(x=>x.role===role||(role==='Resource'&&x.role==='Room')).map(x=>x.email).sort())!==JSON.stringify(list)))this.fail('SlotChanged');await this.owned(ctx);await this.checkPlanned(ctx,p,v,g.optionalConflicts);return this.remember({key,binding:ctx.b,bindingGen:ctx.bindingGen,kind:'create',draft:v,plan:{p,conflicts:[...g.optionalConflicts]}},{...this.createView(v,ctx.b.email),optionalConflicts:g.optionalConflicts});}
  async previewCreate(key,input){const ctx=await this.previewIO(key),v=this.W.draft(input,ctx.b.email);await this.owned(ctx);return this.remember({key,binding:ctx.b,bindingGen:ctx.bindingGen,kind:'create',draft:v},this.createView(v,ctx.b.email));}
  async previewReply(key,source,action,input,comment){if(!Object.hasOwn(this.W.response,action))this.fail('InvalidAction');const ctx=await this.previewIO(key),W=this.W;
    // «Другое время»: приглашение обязано само объявить ProposeNewTime в ResponseObjects, иначе отказ до любых команд записи.
    const proposal=input===undefined||input===null?null:W.proposal(input);
    // Комментарий к ответу — отдельный необязательный текст; одновременно с предложением времени два Body не отправляются.
    const given=W.comment(comment);if(proposal&&given)this.fail('CommentConflict');const note=proposal?'':given;
    const v=await this.invitation(ctx,source);
    if(proposal&&v.d.proposable!==true)this.fail('NotProposable');
    if(proposal&&(v.linked??v.reference).allDay===true)this.fail('ProposeAllDay');
    const alias=this.replyAlias(key,v.d.uid,v.d.start,v.d.org,action);
    if(!v.actions.includes(action)){
      // Readback before any retry: after a lost response the answer may already be applied on the server.
      const pend=await this.get(ctx.b,alias);
      if(v.mine===W.response[action]){if(pend)try{await this.clearReply(ctx.b,alias,pend);}catch{/* applied answer stands even if the local record cannot be cleared now */}this.fail('AlreadyReplied');}
      if(pend)this.fail('Uncertain');this.fail('NoReply');}
    const clean=source.kind==='request'?{kind:'request',internetId:W.messageId(source.internetId)}:{kind:'calendar',id:v.d.id};return this.remember({kind:'reply',key,binding:ctx.b,bindingGen:ctx.bindingGen,source:clean,action,alias,stamp:v.stamp,...(proposal?{proposal}:{}),...(note?{note}:{})},{kind:'reply',action,...this.view(v,ctx.b.email),...(proposal?{proposal}:{}),...(note?{note}:{}),recipients:[v.d.org]});}
  personalMailbox(key,expected){const b=this.mailbox(key,expected);
    if(b.key!==key||!b.email||Ews.mail(b.email)!==b.email)this.fail('IdentityChanged');
    if(b.clearing)this.fail('PreviewExpired');
    return b;}
  #personalDay(v){return typeof v==='string'&&/^(?!0000)\d{4}-\d\d-\d\d$/.test(v)&&
    Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;}
  personalCandidates(b,target){
    const ref=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\s\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u.test(v);
    const civil=this.#personalDay;
    const timed=v=>typeof v==='string'&&civil(v.slice(0,10))&&
      /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(v.slice(10));
    // Учитываем совпадения Id до фильтрации: вторая строка может не пройти отбор.
    const rows=new Map();
    for(const r of b.rows){
      if(!r||(target!==undefined&&r.id!==target)||!ref(r.id))continue;
      rows.set(r.id,rows.has(r.id)?null:r);
    }
    return [...rows.values()].filter(r=>r&&ref(r.ck)&&r.itemType==='Single'&&r.cancelled===false&&
      Array.isArray(r.guests)&&!r.guests.length&&(r.organizer==null||r.organizer.address===b.email)&&
      typeof r.title==='string'&&(r.dateOnly===true
        ?typeof r.startTz==='string'&&r.startTz.trim()&&civil(r.a)&&civil(r.b)&&r.a<r.b
        :r.dateOnly===false&&timed(r.a)&&timed(r.b)&&Date.parse(r.a)<Date.parse(r.b)));}
  orderedRows(rows){
    return rows.map(r=>{
        const a=r.a,invalid={r,day:Number.MAX_SAFE_INTEGER,rank:0,time:0};
        if(typeof a!=='string')return invalid;
        const date=a.slice(0,10);
        if(!/^(?!0000)\d{4}-\d\d-\d\d$/.test(date))return invalid;
        const civil=new Date(date);
        if(!Number.isFinite(civil.getTime())||civil.toISOString().slice(0,10)!==date)return invalid;
        // День показа в виде ГГГГММДД: у записи на весь день дата уже местная.
        if(r.dateOnly===true)return a===date?{r,day:Number(date.replace(/-/g,'')),rank:0,time:0}:invalid;
        if(a[10]!=='T')return invalid;
        const start=new Date(a),time=start.getTime();
        if(!Number.isFinite(time))return invalid;
        const day=start.getFullYear()*10000+(start.getMonth()+1)*100+start.getDate();
        return {r,day,rank:1,time};
      })
      .sort((a,b)=>a.day-b.day||a.rank-b.rank||a.time-b.time)
      .map(({r})=>r);}
  personalList(key,withCoverage){
    const b=this.personalMailbox(key),rows=this.orderedRows(this.personalCandidates(b))
      .map(r=>({id:r.id,title:r.title,start:r.a,end:r.b,...(r.dateOnly?{allDay:true}:{})}));
    return withCoverage===true?{key,rows,copy:this.snapshotCopy(b,Date.now())}:rows;}
  snapshotCopy(b,now){
    const {coverage,status}=b;
    const ms=v=>Number.isInteger(v)&&Number.isFinite(new Date(v).getTime());
    const interval=c=>ms(c?.from)&&ms(c.to)&&c.from<c.to;
    const {from,to}=interval(coverage)?coverage:{from:null,to:null};
    const last=ms(b.last)&&b.last>0&&b.last<=now?b.last:null;
    const stale=last!==null&&now-last>30*86400000;
    // Восстановленное покрытие само по себе не доказывает отсутствие пропусков.
    let state='unknown';
    if(b.partialReason||(typeof status==='string'&&status.startsWith('Копия неполная'))||coverage?.complete===false)state='partial';
    else if(from!==null&&last!==null&&coverage.complete===true&&status==='Синхронизировано'&&
      !b.needsFullSync&&!b.skipped&&!coverage.skipped&&!b.skippedCount&&!coverage.skippedCount&&
      Array.isArray(coverage.covered)&&coverage.covered.length<=4096&&coverage.covered.findIndex(c=>!interval(c))===-1&&
      Ews.coveredRange(coverage,from,to))state='complete';
    return {from,to,last,state,stale};
  }
  personalSelection(key,id){
    const b=this.personalMailbox(key),{email:owner,gen}=b;
    const [row]=this.personalCandidates(b,id);
    if(!row||row.id!==id)this.fail('RequestMissing');
    const {ck,dateOnly,a:from,b:to,startTz}=row;
    const check=()=>{
      this.personalMailbox(key,b);
      if(b.email!==owner)this.fail('IdentityChanged');
      if(b.gen!==gen)this.fail('PreviewExpired');
      if(this.personalCandidates(b,id)[0]!==row||row.ck!==ck||row.dateOnly!==dateOnly||
        row.a!==from||row.b!==to||row.startTz!==startTz)this.fail('Stale');
    };
    return {b,owner,ck,dateOnly,from,to,startTz,check};
  }
  validPersonalRevision(value){return typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);}
  async personalSubjectReserve(b,id,ck,after,check){
    return this.personalSubjectLock(b,id,check,{ck,after});
  }
  async personalSubjectUnlocked(b,id,check){
    return this.personalSubjectLock(b,id,check);
  }
  async personalSubjectLock(b,id,check,change){
    const hash=b?.hash;
    const ref=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\s\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u.test(v);
    if(!this.validPersonalRevision(hash)||typeof check!=='function')this.fail('InvalidDraft');
    if(!ref(id)||change&&!ref(change.ck))this.fail('InvalidId');
    const after=change?.after;
    const operation=this.#personalConfirmations.get(check),personalOp=operation?.field??'subject';
    if(change&&personalOp==='categories')this.#parsePersonalCategories(after);
    else if(change&&personalOp==='details')this.#checkDetailsTarget(after);
    else if(change&&(personalOp==='schedule'||personalOp==='schedulePair')){
      if(typeof after!=='string'||after!==operation.scheduleTarget)this.fail('InvalidDraft');
    }
    else if(change&&(typeof after!=='string'||(!after&&personalOp!=='location')||after.length>255||after!==after.trim()||
       /[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff]/u.test(after)))this.fail('InvalidDraft');
    const sync=value=>{
      if(typeof value?.then==='function'){
        Promise.resolve(value).catch(()=>{});
        this.fail('InvalidDraft');
      }
      return value;
    };
    const guard=()=>{
      if(sync(check())===false)this.fail('Stale');
      if(b.hash!==hash)this.fail('IdentityChanged');
    };
    const digest=value=>{
      let result;
      try{result=sync(this.h.hash(value));}catch{this.fail('JournalInvalid');}
      if(!this.validPersonalRevision(result))this.fail('JournalInvalid');
      return result;
    };
    guard();
    const alias=digest(JSON.stringify(['personal-edit-lock-v1',hash,id]));
    const target=change&&digest(after);
    // journal() удаляет старые квитанции до проверки ключа; здесь нужен полный снимок.
    await this.withJournalQueue(hash,async()=>{
      guard();
      const entries=await this.h.readJournal(b);
      guard();
      if(Object.prototype.hasOwnProperty.call(entries,alias)){
        if(operation)this.#failPersonalEditOccupied();
        this.fail('Uncertain');
      }
      if(!change)return;
      if(Object.keys(entries).length>=4096)this.fail('JournalFull');
      const entry={state:'pending',at:Date.now(),personalOp,item:id,ck:change.ck,target};
      if(operation)Object.assign(operation,{alias,pending:{...entry}});
      guard();
      await this.h.saveJournal(b,{...entries,[alias]:entry});
      guard();
    });
    guard();
  }
  async personalSubjectPreview(key,id,expectedSubject,newSubject,revision){
    return this.comparePersonalSubject(key,id,expectedSubject,newSubject,revision,false);
  }
  async personalLocationPreview(key,id,expectedLocation,newLocation,revision){
    if(arguments.length!==5)this.fail('InvalidDraft');
    return this.#comparePersonalEdit('location',key,id,expectedLocation,newLocation,revision,false);
  }
  personalEditAllowed(){
    try{
      const restricted=writeRestricted();
      if(restricted===false)return;
      if(typeof restricted?.then==='function')Promise.resolve(restricted).catch(()=>{});
    }catch{/* Без явного разрешения запись запрещена. */}
    this.fail('BETA_READONLY');
  }
  async personalSubjectStage(key,id,expectedSubject,newSubject,revision){
    return this.#stagePersonalEdit('subject',key,id,expectedSubject,newSubject,revision);
  }
  async personalLocationStage(key,id,expectedLocation,newLocation,revision){
    if(arguments.length!==5)this.fail('InvalidDraft');
    return this.#stagePersonalEdit('location',key,id,expectedLocation,newLocation,revision);
  }
  async personalReminderStage(key,id,expectedReminder,newReminder,revision){
    this.#personalReminderDraft(...arguments);
    return this.#stagePersonalEdit('reminder',key,id,expectedReminder,newReminder,revision);
  }
  #stagePersonalEdit(field,key,id,expected,value,revision){
    this.personalEditAllowed();
    if(field==='location')this.#personalDraft(field,key,id,expected,value,revision);
    const selection=this.personalSelection(key,id);
    return this.#verifyPersonalEdit({field,key,id,expected,value,revision,selection,hash:selection.b.hash},true);
  }
  personalSubjectDiscard(token){return this.#discardPersonalEdit(token,'subject');}
  personalLocationDiscard(token){return this.#discardPersonalEdit(token,'location');}
  personalReminderDiscard(token){return this.#discardPersonalEdit(token,'reminder');}
  personalBusyDiscard(token){return this.#discardPersonalEdit(token,'busy');}
  personalSensitivityDiscard(token){return this.#discardPersonalEdit(token,'sensitivity');}
  personalCategoriesDiscard(token){return this.#discardPersonalEdit(token,'categories');}
  personalTimeDiscard(token){return this.#discardPersonalEdit(token,'time');}
  personalDeleteDiscard(token){return this.#discardPersonalEdit(token,'delete');}
  #discardPersonalEdit(token,field){
    if(typeof token!=='string'||!token||/[\s\x00-\x1f\x7f-\x9f]/u.test(token))return false;
    if(this.personalEdits.get(token)?.field!==field)return false;
    return this.personalEdits.delete(token);
  }
  #consumePersonalEdit(token,field){
    const p=this.personalEdits.get(token);
    // Только для пары проверяем совместимость в обе стороны до поглощения.
    if(!p||(p.field==='schedulePair')!==(field==='schedulePair'))this.fail('PreviewExpired');
    this.personalEdits.delete(token);
    return p;
  }
  async personalSubjectTake(token){
    const p=this.#consumePersonalEdit(token);
    if(p.field!=='subject')this.fail('PreviewExpired');
    return this.#verifyPersonalEdit(p,false);
  }
  #confirmingEdits=new Set();
  #occupiedPersonalEdits=new WeakSet();
  #failPersonalEditOccupied(){
    const error=new Ews.Fault('Uncertain');
    this.#occupiedPersonalEdits.add(error);
    throw error;
  }
  isPersonalEditOccupied(error){return this.#occupiedPersonalEdits.has(error);}
  async personalSubjectReconcile(key,id){return this.#reconcilePersonalEdit('subject',key,id);}
  async personalLocationReconcile(key,id){return this.#reconcilePersonalEdit('location',key,id);}
  async personalBusyReconcile(key,id){return this.#reconcilePersonalEdit('busy',key,id);}
  async personalSensitivityReconcile(key,id){return this.#reconcilePersonalEdit('sensitivity',key,id);}
  async personalCategoriesReconcile(key,id){return this.#reconcilePersonalEdit('categories',key,id);}
  async personalDetailsReconcile(key,id){return this.#reconcilePersonalEdit('details',key,id);}
  async personalReminderReconcile(key,id){return this.#reconcilePersonalEdit('reminder',key,id);}
  async personalTimeReconcile(key,id){return this.#reconcilePersonalEdit('time',key,id);}
  async personalScheduleReconcile(key,id){return this.#reconcilePersonalEdit('schedule',key,id);}
  async personalDaysReconcile(key,id){return this.#reconcilePersonalEdit('days',key,id);}
  async personalDeleteReconcile(key,id){return this.#reconcilePersonalEdit('delete',key,id);}
  async personalTimeStage(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision){
    this.#personalTimeDraft(...arguments);
    return this.#stagePersonalEdit('time',key,id,{expectedStart,expectedEnd,zoneId},{newStart,newEnd},revision);
  }
  async personalTimePreview(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision){
    this.#personalTimeDraft(...arguments);
    return this.#comparePersonalEdit('time',key,id,{expectedStart,expectedEnd,zoneId},{newStart,newEnd},revision,false);
  }
  #minute=/^[1-9]\d{3}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/;
  #personalTimeDraft(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision){
    if(arguments.length!==8||Array.from(arguments).some(v=>typeof v!=='string'||!v)||
       !this.validPersonalRevision(revision)||!this.#minute.test(newStart)||!this.#minute.test(newEnd)||newStart>=newEnd)
      this.fail('InvalidDraft');
  }
  #utcMinute(value){
    if(typeof value!=='string'||!this.#minute.test(value.slice(0,16))||
       !/^:00(?:\.0{1,7})?(?:Z|\+00:00)$/.test(value.slice(16)))return null;
    return value.slice(0,16)+':00.000Z';
  }
  #timeTarget(zoneId,{start,end}){return JSON.stringify([zoneId,start,end]);}
  #personalTimeView(v,selection,{expectedStart,expectedEnd,zoneId},{newStart,newEnd},revision){
    if(v.revision!==revision||v.start!==expectedStart||v.end!==expectedEnd)this.fail('Stale');
    if(v.allDay||selection.dateOnly)this.fail('InvalidDraft');
    if(v.startZone?.id!==zoneId||v.endZone?.id!==zoneId)this.fail('Stale');
    const {timeZone}=v.startZone;
    if(typeof timeZone!=='string'||!timeZone||timeZone!==v.endZone.timeZone)this.fail('InvalidDraft');
    const zones={[zoneId]:timeZone};
    const convert=(date,time)=>{
      const {iso,ambiguous}=Recurrence.localToUtc(date,time,zoneId,zones);
      if(ambiguous||!time.endsWith(':00')||!this.#minute.test(iso.slice(0,16))||iso.slice(16)!==':00.000Z')
        this.fail('InvalidDraft');
      return iso;
    };
    // Даже однозначный момент UTC может попасть в повторяющуюся местную минуту.
    const original=value=>{
      const iso=this.#utcMinute(value);
      if(!iso)this.fail('InvalidDraft');
      const {date,time}=Recurrence.utcToWall(iso,zoneId,zones);
      if(convert(date,time)!==iso)this.fail('InvalidDraft');
      return iso;
    };
    const proposed=value=>convert(value.slice(0,10),value.slice(11)+':00');
    let before,after;
    try{
      before={start:original(v.start),end:original(v.end)};
      after={start:proposed(newStart),end:proposed(newEnd)};
    }catch{this.fail('InvalidDraft');}
    if(before.start>=before.end||after.start>=after.end||before.start===after.start&&before.end===after.end)
      this.fail('InvalidDraft');
    return {owner:v.owner,zoneId,before,after};
  }
  #personalRef(v){return typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\s\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u.test(v);}
  #personalJournalContext(key){
    // После перезапуска локальная строка может отсутствовать или уже иметь новый ChangeKey.
    const b=this.personalMailbox(key),{hash,email:owner,gen}=b,p={key};
    if(!this.validPersonalRevision(hash)||typeof owner!=='string')this.fail('IdentityChanged');
    const guard=()=>{
      this.personalEditAllowed();
      this.personalMailbox(key,b);
      if(b.hash!==hash||b.email!==owner)this.fail('IdentityChanged');
      if(p.revoked||b.gen!==gen||b.ready!==true)this.fail('PreviewExpired');
    };
    const digest=value=>{
      const result=this.h.hash(value);
      if(!this.validPersonalRevision(result)){
        if(typeof result?.then==='function')Promise.resolve(result).catch(()=>{});
        this.fail('JournalInvalid');
      }
      return result;
    };
    const aliasFor=id=>digest(JSON.stringify(['personal-edit-lock-v1',hash,id]));
    const validate=(e,field,id)=>{
      const fields=['state','at','personalOp','item','ck','target'];
      if(!e||typeof e!=='object'||Array.isArray(e)||Reflect.ownKeys(e).length!==fields.length||
         !fields.every(k=>Object.hasOwn(e,k)))this.fail('JournalInvalid');
      const {state,at,personalOp,item,ck,target}=e;
      if(state!=='pending'||personalOp!==field||item!==id||!Number.isSafeInteger(at)||at<=0||at>Date.now()||
         !this.#personalRef(ck)||!this.validPersonalRevision(target)||field==='delete'&&target!==digest('MoveToDeletedItems'))this.fail('JournalInvalid');
      return {at,ck,target};
    };
    return {b,hash,owner,p,guard,digest,aliasFor,validate};
  }
  #personalPendingFields=new Set(['subject','location','time','days','busy','reminder','sensitivity','categories','details','schedule','schedulePair','delete','fileAdd','fileRemove','bodyText']);
  async personalItemPending(key,id){
    this.personalEditAllowed();
    if(arguments.length!==2||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v)))this.fail('InvalidId');
    const {b,hash,owner,p,guard,aliasFor,validate}=this.#personalJournalContext(key);
    const slot=JSON.stringify([hash,id]);
    const check=()=>{guard();if(this.#confirmingEdits.has(slot))this.fail('Uncertain');};
    this.activePersonalEdits.add(p);
    try{
      check();
      const field=await this.withJournalQueue(hash,async()=>{
        check();
        const entries=await this.h.readJournal(b);
        check();
        if(!entries||typeof entries!=='object'||Array.isArray(entries))this.fail('JournalInvalid');
        const alias=aliasFor(id);
        if(!Object.hasOwn(entries,alias))return null;
        const entry=entries[alias],op=entry?.personalOp;
        if(!this.#personalPendingFields.has(op))this.fail('JournalInvalid');
        validate(entry,op,id);
        return op;
      });
      check();
      return {owner,id,field};
    }finally{this.activePersonalEdits.delete(p);}
  }
  personalDeletePending(key){return this.#personalPending(true,key,arguments.length);}
  personalEditPending(key){return this.#personalPending(false,key,arguments.length);}
  async #personalPending(deleting,key,count){
    this.personalEditAllowed();
    if(count!==1||!this.#personalRef(key))this.fail('InvalidId');
    const {b,hash,owner,p,guard,aliasFor,validate}=this.#personalJournalContext(key);
    const checkSlot=id=>{if(this.#confirmingEdits.has(JSON.stringify([hash,id])))this.fail('Uncertain');};
    this.activePersonalEdits.add(p);
    try{
      guard();
      const items=await this.withJournalQueue(hash,async()=>{
        guard();
        const entries=await this.h.readJournal(b);
        guard();
        if(!entries||typeof entries!=='object'||Array.isArray(entries))this.fail('JournalInvalid');
        const result=[];
        for(const alias of Reflect.ownKeys(entries)){
          const e=entries[alias];
          if(e?.state==='sent')continue;
          const field=e?.personalOp;
          if(!this.#personalPendingFields.has(field)){
            if(e?.state==='pending'&&this.#personalRef(e.item)&&alias===aliasFor(e.item))this.fail('JournalInvalid');
            continue;
          }
          if(deleting!==(field==='delete'))continue;
          const id=e.item;
          if(!this.#personalRef(id)||/\p{Bidi_Control}/u.test(id)||alias!==aliasFor(id))this.fail('JournalInvalid');
          const {at}=validate(e,field,id);
          checkSlot(id);
          result.push(deleting?{id,at}:{id,at,field});
        }
        return result.sort((a,b)=>b.at-a.at||(a.id<b.id?-1:a.id>b.id?1:0));
      });
      guard();
      for(const {id} of items)checkSlot(id);
      return {owner,items};
    }finally{this.activePersonalEdits.delete(p);}
  }
  async #reconcilePersonalEdit(field,key,id){
    this.personalEditAllowed();
    const ref=this.#personalRef;
    if(!ref(key)||!ref(id))this.fail('InvalidId');
    const {b,hash,owner,p,guard,digest,aliasFor,validate}=this.#personalJournalContext(key),W=this.W;
    const slot=JSON.stringify([hash,id]),deleting=field==='delete';
    if(this.#confirmingEdits.has(slot))this.fail('Uncertain');
    this.#confirmingEdits.add(slot);
    this.activePersonalEdits.add(p);
    try{
      guard();
      const alias=aliasFor(id);
      const pending=()=>this.withJournalQueue(hash,async()=>{
        guard();
        const entries=await this.h.readJournal(b);
        guard();
        if(!entries||typeof entries!=='object'||Array.isArray(entries)||!Object.hasOwn(entries,alias))this.fail('Uncertain');
        return validate(entries[alias],field,id);
      });
      const original=await pending();
      guard();
      const ctx=await this.io(key,b,true,guard);
      guard();
      const read=async(op,body)=>{const xml=await ctx.read(op,body,guard);guard();return xml;};
      const folder=await this.owned({...ctx,read},'calendar',deleting?'delete':true);
      guard();
      if(!ref(folder))this.fail('InvalidResponse');
      const xml=await read('GetItem',W.personalModifyRequest(id));
      guard();
      let missing=false,same=false,match=false;
      if(deleting){
        // Строгий разбор ErrorItemNotFound отклоняет и успешный GetItem.
        try{missing=W.personalDeleteMissing(ctx.parser,xml)===true;}
        catch(e){if(!(e instanceof Ews.Fault&&e.code==='InvalidResponse'))throw e;}
      }
      if(!missing){
        const schedule=field==='schedule'||field==='schedulePair',range=schedule||field==='time'||field==='days',reminder=field==='reminder';
        const d=deleting?W.personalDeleteRead(ctx.parser,xml):W.personalModifyRead(ctx.parser,xml,range,reminder);
        let target=deleting?null:reminder?this.#personalReminderValue(d):d[field];
        if(field==='details')target=this.#detailsTarget(d,'InvalidResponse');
        if(field==='categories'){
          // Отсутствие поля совместимо только с очисткой в новой версии.
          if(!Object.hasOwn(d,'categories')){
            if(d.ck===original.ck||original.target!==digest('[]'))this.fail('InvalidResponse');
            target=[];
          }
          if(!this.#validPersonalCategories(target))this.fail('InvalidResponse');
          target=JSON.stringify(target);
        }
        if(d.id!==id||!ref(d.ck)||!deleting&&!range&&typeof target!=='string')this.fail('InvalidResponse');
        if(d.folder!==folder)this.fail('WrongFolder');
        if(d.organizer!==owner)this.fail('WrongPrincipal');
        same=d.ck===original.ck;

        if(field==='busy'&&!this.#knownBusy(target))this.fail('InvalidResponse');
        if(field==='sensitivity'&&!this.#knownSensitivity(target))this.fail('InvalidResponse');
        if(range){
          // Для целого дня wire проверяет обе местные полуночи до преобразования в даты.
          const days=field==='days',start=days?d.start:this.#utcMinute(d.start),end=days?d.end:this.#utcMinute(d.end);
          const valid=days?d.allDay===true&&this.#personalDay(start)&&this.#personalDay(end):!d.allDay&&start&&end;
          target=valid&&start<end&&typeof d.startTz==='string'&&d.startTz&&d.startTz===d.endTz
            ?schedule?JSON.stringify([d.subject,d.location,d.startTz,start,end]):this.#timeTarget(d.startTz,{start,end})
            :null;
        }
        match=target!==null&&digest(target)===original.target;
      }
      const current=await pending();
      guard();
      if(current.at!==original.at||current.ck!==original.ck||current.target!==original.target||same&&match)this.fail('Uncertain');
      // Отсутствие исходного ID не доказывает перемещение; резерв остаётся.
      if(missing)return {owner,state:'source-missing',verified:false};
      // Совпадение значения не устанавливает автора изменения и не снимает резерв.
      return {owner,state:same?'unchanged':match?'target-present':'changed',verified:false};
    }finally{
      this.activePersonalEdits.delete(p);
      this.#confirmingEdits.delete(slot);
    }
  }
  async personalSubjectConfirm(token){return this.#takeLockedPersonalEdit(token,'subject',true);}
  async personalLocationConfirm(token){return this.#takeLockedPersonalEdit(token,'location',true);}
  async personalBusyConfirm(token){return this.#takeLockedPersonalEdit(token,'busy',true);}
  async personalSensitivityConfirm(token){return this.#takeLockedPersonalEdit(token,'sensitivity',true);}
  async personalCategoriesConfirm(token){return this.#takeLockedPersonalEdit(token,'categories',true);}
  async personalDetailsConfirm(token){return this.#takeLockedPersonalEdit(token,'details',true);}
  async personalReminderConfirm(token){return this.#takeLockedPersonalEdit(token,'reminder',true);}
  async personalTimeConfirm(token){return this.#takeLockedPersonalEdit(token,'time',true);}
  async personalScheduleConfirm(token){return this.#takeLockedPersonalEdit(token,'schedule',true);}
  async personalDaysConfirm(token){return this.#takeLockedPersonalEdit(token,'days',true);}
  async personalDeleteConfirm(token){return this.#takeLockedPersonalEdit(token,'delete',true);}
  async personalDeleteTake(token){return this.#takeLockedPersonalEdit(token,'delete',false);}
  async #takeLockedPersonalEdit(token,field,confirm){
    const p=this.#consumePersonalEdit(token,field);
    this.personalEditAllowed();
    // Захватываем запись до первого чтения: ответ старого GetItem может прийти
    // уже после того, как другое подтверждение сняло свой резерв в журнале.
    const key=JSON.stringify([p.hash,p.id]);
    if(this.#confirmingEdits.has(key)){
      if(confirm)this.#failPersonalEditOccupied();
      this.fail('Uncertain');
    }
    if(p.field!==field)this.fail('PreviewExpired');
    this.#confirmingEdits.add(key);
    try{return await this.#verifyPersonalEdit(p,false,confirm);}
    finally{this.#confirmingEdits.delete(key);}
  }
  // Только исходный guard связывает строгую сверку и резерв с этой отправкой.
  #personalConfirmations=new WeakMap();
  async #verifyPersonalEdit(p,stage,confirm=false){
    const {field,key,id,expected,value,revision,selection,hash}=p,{b}=selection;
    if(confirm&&!['subject','location','busy','sensitivity','categories','details','reminder','time','schedule','schedulePair','days','delete'].includes(field))
      this.fail('PreviewExpired');
    const guard=()=>{
      this.personalEditAllowed();
      if(p.revoked||!stage&&Date.now()>=p.expires)this.fail('PreviewExpired');
      selection.check();
      if(b.hash!==hash)this.fail('IdentityChanged');
    };
    // Во время сверки токена ещё нет или он уже поглощён, но отзыв действует.
    this.activePersonalEdits.add(p);
    if(confirm)this.#personalConfirmations.set(guard,{field});
    try{
      guard();
      await this.personalSubjectUnlocked(b,id,guard);
      guard();
      const current={...selection,check:guard};
      if((field==='schedule'||field==='schedulePair')&&(stage||confirm))current.scheduleEdit=p;
      const view=field==='delete'?await this.#comparePersonalDelete(key,id,revision,current):
        field==='reminder'?await this.#comparePersonalReminder(key,id,expected,value,revision,current):
        await this.#comparePersonalEdit(field,key,id,expected,value,revision,true,current);
      guard();
      if(confirm&&field==='delete')return await this.#deletePersonalItem(guard,view.owner);
      if(confirm)return await this.#updatePersonalEdit(guard,view);
      await this.personalSubjectUnlocked(b,id,guard);
      guard();
      if(!stage)return view;
      const now=Date.now();
      for(const [token,edit] of this.personalEdits)if(edit.expires<=now)this.personalEdits.delete(token);
      if(this.personalEdits.size>=100)this.fail('TooManyPreviews');
      const token=`personal-edit:${this.h.uuid()}:${++this.personalEditSeq}`;
      guard();
      p.expires=now+5*60*1000;
      this.personalEdits.set(token,p);
      return {...view,token};
    }finally{this.#personalConfirmations.delete(guard);this.activePersonalEdits.delete(p);}
  }
  async #deletePersonalItem(guard,owner){
    const operation=this.#personalConfirmations.get(guard),{ctx,d:{id,ck}}=operation,W=this.W;
    if(typeof W.personalDeleteAck!=='function')this.fail('Unavailable');
    const body=Ews.wrap(W.personalDeleteRequest(id,ck));
    await this.personalSubjectReserve(ctx.b,id,ck,'MoveToDeletedItems',guard);
    if(!operation.pending)this.fail('JournalInvalid');
    guard();
    try{
      const answer=await ctx.call('DeleteItem',body);
      guard();
      if(W.personalDeleteAck(ctx.parser,answer)!==true)this.fail('Uncertain');
      // ACK не доказывает перемещение: резерв остаётся даже при успехе.
      return {owner,state:'acknowledged',verified:false};
    }catch{this.fail('Uncertain');}
  }
  async #updatePersonalEdit(guard,view){
    const operation=this.#personalConfirmations.get(guard),{ctx,d,field}=operation,W=this.W;
    const {b,parser}=ctx,{id,ck}=d,{after}=view,hash=b.hash;
    if(typeof W.personalSubjectAck!=='function')this.fail('Unavailable');
    const pair=field==='schedulePair',schedule=field==='schedule'||pair;
    const time=field==='time'||schedule,days=field==='days',range=time||days,reminder=field==='reminder';
    const categories=field==='categories',details=field==='details';
    if(schedule){
      if(typeof (pair?W.personalSchedulePairUpdate:W.personalScheduleUpdate)!=='function')this.fail('Unavailable');
      operation.scheduleTarget=JSON.stringify([after.subject,after.location,view.zoneId,after.start,after.end]);
    }
    const target=schedule?operation.scheduleTarget:details?this.#detailsTarget(after):categories?JSON.stringify(after):range?this.#timeTarget(view.zoneId,after):after;
    if(details&&typeof W.personalDetailsUpdate!=='function')this.fail('Unavailable');
    let body=details||schedule?null:days?W.personalDaysUpdate(id,ck,view.zoneId,view.before.start,view.before.end,after.start,after.end):
      time?W.personalTimeUpdate(id,ck,view.before.start,view.before.end,after.start,after.end):
      field==='busy'?W.personalBusyUpdate(id,ck,after):
      field==='sensitivity'?W.personalSensitivityUpdate(id,ck,after):
      categories?W.personalCategoriesUpdate(id,ck,target):
      reminder?W.personalReminderUpdate(id,ck,after):
      field==='location'?W.personalLocationUpdate(id,ck,after):
      field==='subject'?W.personalSubjectUpdate(id,ck,after):this.fail('PreviewExpired');
    await this.personalSubjectReserve(b,id,ck,target,guard);
    const {alias,pending}=operation;
    if(!pending)this.fail('JournalInvalid');
    guard();
    try{
      if(details||schedule){
        body=pair?W.personalSchedulePairUpdate(id,ck,view.before.subject,view.before.location,after.subject,after.location,
          view.before.start,view.before.end,after.start,after.end):
          schedule?W.personalScheduleUpdate(id,ck,after.subject,after.location,view.before.start,view.before.end,after.start,after.end):
          W.personalDetailsUpdate(id,ck,after.subject,after.location);
        guard();
      }
      const answer=await ctx.call('UpdateItem',body);
      guard();
      const next=W.personalSubjectAck(parser,answer,id,ck);
      if(typeof next!=='string'||!next||next===ck)this.fail('Uncertain');
      const xml=await ctx.read('GetItem',W.personalModifyRequest(id),guard);
      guard();
      const result=W.personalModifyRead(parser,xml,range,reminder);
      const actual=time?{...result,start:this.#utcMinute(result.start),end:this.#utcMinute(result.end)}:result;
      const expected={...d,...(range||details?after:reminder?{}:{[field]:after}),ck:next};
      if(categories&&!after.length&&!Object.hasOwn(result,'categories'))delete expected.categories;
      if(reminder){
        expected.reminderSet=after!=='off';
        if(expected.reminderSet)expected.reminderMinutes=Number(after);
        else delete expected.reminderMinutes;
      }
      const same=(x,y)=>x===y||!!(x&&y&&typeof x==='object'&&typeof y==='object'&&
        Array.isArray(x)===Array.isArray(y)&&Object.keys(x).length===Object.keys(y).length&&
        Object.keys(x).every(k=>Object.hasOwn(y,k)&&same(x[k],y[k])));
      if(!same(expected,actual))this.fail('Uncertain');
      await this.withJournalQueue(hash,async()=>{
        guard();
        const entries=await this.h.readJournal(b);
        guard();
        if(!Object.hasOwn(entries,alias)||!same(pending,entries[alias]))this.fail('Uncertain');
        const rest={...entries};delete rest[alias];
        try{
          await this.h.saveJournal(b,rest);
          guard();
        }catch(e){
          // Ошибка возможна уже после фиксации. Не затираем чужой резерв и соседей.
          if(b.hash===hash){
            const current=await this.h.readJournal(b);
            if(b.hash===hash&&!Object.hasOwn(current,alias))await this.h.saveJournal(b,{...current,[alias]:pending});
          }
          throw e;
        }
      });
      guard();
      return {...view,verified:true};
    }catch{this.fail('Uncertain');}
  }
  async personalSubjectCheck(key,id,expectedSubject,newSubject,revision,selection){
    return this.comparePersonalSubject(key,id,expectedSubject,newSubject,revision,true,selection);
  }
  async comparePersonalSubject(key,id,expectedSubject,newSubject,revision,strict,selection){
    return this.#comparePersonalEdit('subject',key,id,expectedSubject,newSubject,revision,strict,selection);
  }
  #personalDraft(field,key,id,expected,value,revision){
    if(!this.validPersonalRevision(revision)||[key,id,expected,value].some(v=>typeof v!=='string')||
       /[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff\ufffe\uffff]/u.test(value)||
       field==='location'&&/\p{Bidi_Control}/u.test(value))this.fail('InvalidDraft');
    const after=value.trim();
    if((!after&&(field!=='location'||value!==''))||after.length>255)this.fail('InvalidDraft');
    return after;
  }
  async #comparePersonalEdit(field,key,id,expected,value,revision,strict,selection){
    if(field==='busy')return this.#comparePersonalBusy(key,id,expected,value,revision,selection);
    if(field==='sensitivity')return this.#comparePersonalSensitivity(key,id,expected,value,revision,selection);
    if(field==='categories')return this.#comparePersonalCategories(key,id,expected,value,revision,selection);
    if(field==='days')return this.#comparePersonalDays(key,id,expected,value,revision,selection);
    if(field==='details')return this.#comparePersonalDetails(key,id,expected,value,revision,selection);
    if(field==='schedule'||field==='schedulePair')return this.#comparePersonalSchedule(key,id,expected,value,revision,selection);
    if(field==='description')return this.#comparePersonalDescription(key,id,expected,value,revision,selection);
    const after=field==='time'?null:this.#personalDraft(field,key,id,expected,value,revision);
    selection??=this.personalSelection(key,id);
    const view=await (strict
      ?this.personalInspection(key,id,selection,true,field==='time'):this.personalInspect(key,id,selection));
    selection.check();
    const {owner,[field]:before,revision:current}=view;
    if(owner!==selection.owner)this.fail('IdentityChanged');
    if(field==='time')return this.#personalTimeView(view,selection,expected,value,revision);
    if(before!==expected||current!==revision)this.fail('Stale');
    if(before.trim()===after)this.fail('InvalidDraft');
    return {owner,before,after};
  }
  #personalDeleteDraft(key,id,revision){
    if(arguments.length!==3||typeof key!=='string'||typeof id!=='string'||!this.validPersonalRevision(revision))this.fail('InvalidDraft');
  }
  async personalDeleteStage(key,id,revision){
    this.#personalDeleteDraft(...arguments);
    return this.#stagePersonalEdit('delete',key,id,undefined,undefined,revision);
  }
  personalDaysDiscard(token){return this.#discardPersonalEdit(token,'days');}
  async personalDaysTake(token){return this.#takeLockedPersonalEdit(token,'days',false);}
  async personalDaysStage(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision){
    const value=this.#personalDaysDraft(...arguments);
    return this.#stagePersonalEdit('days',key,id,{expectedStart,expectedEnd,zoneId},value,revision);
  }
  #personalDaysDraft(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision){
    if(arguments.length!==8||Array.from(arguments).some(v=>typeof v!=='string'||!v.trim())||
       !this.validPersonalRevision(revision)||![expectedStart,expectedEnd,newFirst,newLast].every(this.#personalDay)||
       expectedStart>=expectedEnd||newFirst>newLast||newLast==='9999-12-31')this.fail('InvalidDraft');
    // Следующая календарная дата, а не 24 часа после местной полуночи.
    const next=new Date(newLast);
    next.setUTCDate(next.getUTCDate()+1);
    return {start:newFirst,end:next.toISOString().slice(0,10)};
  }
  async personalDaysCheck(key,id,expectedStart,expectedEnd,zoneId,newFirst,newLast,revision){
    const value=this.#personalDaysDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalDays(key,id,{expectedStart,expectedEnd,zoneId},value,revision,{...selection,check});
  }
  async #comparePersonalDays(key,id,{expectedStart,expectedEnd,zoneId},value,revision,selection){
    if(!selection.dateOnly)this.fail('InvalidDraft');
    const after={...value};
    const v=await this.personalInspection(key,id,selection,true,true);
    selection.check();
    if(v.revision!==revision||v.allDay!==true||v.start!==expectedStart||v.end!==expectedEnd||
       selection.startTz!==zoneId||v.startZone?.id!==zoneId||v.endZone?.id!==zoneId)this.fail('Stale');
    const {owner,start,end}=v,before={start,end},{timeZone}=v.startZone;
    if(!timeZone||timeZone!==v.endZone.timeZone||start===after.start&&end===after.end)this.fail('InvalidDraft');
    const zones={[zoneId]:timeZone};
    const midnight=date=>{
      const {iso,ambiguous}=Recurrence.localToUtc(date,'00:00:00',zoneId,zones);
      const wall=Recurrence.utcToWall(iso,zoneId,zones);
      if(ambiguous||wall.date!==date||wall.time!=='00:00:00')this.fail('InvalidDraft');
      return iso;
    };
    try{
      for(const range of [before,after])if(midnight(range.start)>=midnight(range.end))this.fail('InvalidDraft');
    }catch{this.fail('InvalidDraft');}
    return {owner,zoneId,before,after};
  }
  #knownBusy(value){return ['Free','Tentative','Busy','OOF'].includes(value);}
  #personalBusyDraft(key,id,expectedBusy,newBusy,revision){
    if(arguments.length!==5||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       !this.#knownBusy(expectedBusy)||!this.#knownBusy(newBusy)||expectedBusy===newBusy||
       !this.validPersonalRevision(revision))this.fail('InvalidDraft');
  }
  async personalBusyStage(key,id,expectedBusy,newBusy,revision){
    this.#personalBusyDraft(...arguments);
    return this.#stagePersonalEdit('busy',key,id,expectedBusy,newBusy,revision);
  }
  async personalBusyCheck(key,id,expectedBusy,newBusy,revision){
    this.#personalBusyDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalBusy(key,id,expectedBusy,newBusy,revision,{...selection,check});
  }
  async #comparePersonalBusy(key,id,expectedBusy,newBusy,revision,selection){
    const view=await this.personalInspection(key,id,selection,true);
    selection.check();
    if(view.owner!==selection.owner)this.fail('IdentityChanged');
    if(view.busy!==expectedBusy)this.fail('Stale');
    if(view.revision!==revision)this.fail('Stale');
    return {owner:view.owner,before:view.busy,after:newBusy};
  }
  #knownSensitivity(value){return ['Normal','Personal','Private','Confidential'].includes(value);}
  #personalSensitivityDraft(key,id,expectedSensitivity,newSensitivity,revision){
    if(arguments.length!==5||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       !this.#knownSensitivity(expectedSensitivity)||!this.#knownSensitivity(newSensitivity)||expectedSensitivity===newSensitivity||
       !this.validPersonalRevision(revision))this.fail('InvalidDraft');
  }
  async personalSensitivityStage(key,id,expectedSensitivity,newSensitivity,revision){
    this.#personalSensitivityDraft(...arguments);
    return this.#stagePersonalEdit('sensitivity',key,id,expectedSensitivity,newSensitivity,revision);
  }
  async personalSensitivityCheck(key,id,expectedSensitivity,newSensitivity,revision){
    this.#personalSensitivityDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalSensitivity(key,id,expectedSensitivity,newSensitivity,revision,{...selection,check});
  }
  async #comparePersonalSensitivity(key,id,expectedSensitivity,newSensitivity,revision,selection){
    const view=await this.personalInspection(key,id,selection,true);
    selection.check();
    if(view.owner!==selection.owner)this.fail('IdentityChanged');
    if(!this.#knownSensitivity(view.sensitivity))this.fail('InvalidResponse');
    if(view.sensitivity!==expectedSensitivity||view.revision!==revision)this.fail('Stale');
    return {owner:view.owner,before:view.sensitivity,after:newSensitivity};
  }
  #validPersonalText(v){
    return typeof v==='string'&&v.length>0&&v.length<=255&&v===v.trim()&&
      !/[\p{Cc}\p{Bidi_Control}\p{Surrogate}\u2028\u2029\ufffe\uffff]/u.test(v);
  }
  #detailsTarget({subject,location},code='InvalidDraft'){
    if(!this.#validPersonalText(subject)||location!==''&&!this.#validPersonalText(location))this.fail(code);
    return JSON.stringify([subject,location]);
  }
  #checkDetailsTarget(raw){
    if(typeof raw!=='string'||raw.length>2*255*2+7)this.fail('InvalidDraft');
    let pair;
    try{pair=JSON.parse(raw);}catch{this.fail('InvalidDraft');}
    if(!Array.isArray(pair)||pair.length!==2||this.#detailsTarget({subject:pair[0],location:pair[1]})!==raw)
      this.fail('InvalidDraft');
  }
  personalDetailsDiscard(token){return this.#discardPersonalEdit(token,'details');}
  async personalDetailsTake(token){return this.#takeLockedPersonalEdit(token,'details',false);}
  async personalDetailsStage(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision){
    const {expected,value}=this.#personalDetailsDraft(...arguments);
    return this.#stagePersonalEdit('details',key,id,expected,value,revision);
  }
  #personalDetailsDraft(...args){return this.#personalTextDraft(2,...args);}
  #personalTextDraft(changes,key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision){
    if(arguments.length!==8||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       ![expectedSubject,newSubject].every(v=>this.#validPersonalText(v))||
       ![expectedLocation,newLocation].every(v=>v===''||this.#validPersonalText(v))||
       Number(expectedSubject!==newSubject)+Number(expectedLocation!==newLocation)!==changes||!this.validPersonalRevision(revision))
      this.fail('InvalidDraft');
    return {expected:Object.freeze({subject:expectedSubject,location:expectedLocation}),
      value:Object.freeze({subject:newSubject,location:newLocation})};
  }
  #personalScheduleDraft(...args){return this.#scheduleDraft(2,args);}
  #scheduleDraft(changes,args){
    if(args.length!==12)this.fail('InvalidDraft');
    const [key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
           newSubject,newLocation,newStart,newEnd,revision]=args;
    const {expected,value}=this.#personalTextDraft(changes,key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision);
    this.#personalTimeDraft(key,id,expectedStart,expectedEnd,zoneId,newStart,newEnd,revision);
    const start=this.#utcMinute(expectedStart),end=this.#utcMinute(expectedEnd);
    if(!start||!end||start>=end||![start,end,newStart,newEnd].every(v=>this.#personalDay(v.slice(0,10)))||
       zoneId.length>128||zoneId.endsWith(' ')||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(zoneId))this.fail('InvalidDraft');
    return {expected:Object.freeze({...expected,expectedStart,expectedEnd,zoneId}),
      value:Object.freeze({...value,newStart,newEnd})};
  }
  async personalScheduleStage(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                              newSubject,newLocation,newStart,newEnd,revision){
    const {expected,value}=this.#personalScheduleDraft(...arguments);
    return this.#stagePersonalEdit('schedule',key,id,expected,value,revision);
  }
  personalScheduleDiscard(token){return this.#discardPersonalEdit(token,'schedule');}
  async personalScheduleTake(token){return this.#takeLockedPersonalEdit(token,'schedule',false);}
  async personalScheduleCheck(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                              newSubject,newLocation,newStart,newEnd,revision){
    return this.#checkSchedule(key,id,revision,this.#personalScheduleDraft(...arguments));
  }
  async personalSchedulePairCheck(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                  newSubject,newLocation,newStart,newEnd,revision){
    return this.#checkSchedule(key,id,revision,this.#scheduleDraft(1,arguments));
  }
  async personalSchedulePairStage(key,id,expectedSubject,expectedLocation,expectedStart,expectedEnd,zoneId,
                                 newSubject,newLocation,newStart,newEnd,revision){
    const {expected,value}=this.#scheduleDraft(1,arguments);
    return this.#stagePersonalEdit('schedulePair',key,id,expected,value,revision);
  }
  personalSchedulePairDiscard(token){return this.#discardPersonalEdit(token,'schedulePair');}
  async personalSchedulePairConfirm(token){return this.#takeLockedPersonalEdit(token,'schedulePair',true);}
  async personalSchedulePairReconcile(key,id){return this.#reconcilePersonalEdit('schedulePair',key,id);}
  #checkSchedule(key,id,revision,{expected,value}){
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalSchedule(key,id,expected,value,revision,{...selection,check});
  }
  async #comparePersonalSchedule(key,id,expected,value,revision,selection){
    const operation=this.#personalConfirmations.get(selection.check);
    if(operation)this.#scheduleDraft(operation.field==='schedulePair'?1:2,[key,id,expected.subject,expected.location,
      expected.expectedStart,expected.expectedEnd,expected.zoneId,value.subject,value.location,value.newStart,value.newEnd,revision]);
    const view=await this.personalInspection(key,id,selection,true,true);
    selection.check();
    if(view.owner!==selection.owner)this.fail('IdentityChanged');
    if(view.subject!==expected.subject||view.location!==expected.location)this.fail('Stale');
    const {owner,zoneId,before,after}=this.#personalTimeView(view,selection,expected,value,revision);
    return {owner,zoneId,before:{subject:view.subject,location:view.location,...before},
      after:{subject:value.subject,location:value.location,...after}};
  }
  async personalDetailsCheck(key,id,expectedSubject,expectedLocation,newSubject,newLocation,revision){
    const {expected,value}=this.#personalDetailsDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalDetails(key,id,expected,value,revision,{...selection,check});
  }
  async #comparePersonalDetails(key,id,expected,value,revision,selection){
    const {owner,subject,location,revision:current}=await this.personalInspection(key,id,selection,true);
    selection.check();
    if(owner!==selection.owner)this.fail('IdentityChanged');
    if(subject!==expected.subject||location!==expected.location||current!==revision)this.fail('Stale');
    return {owner,before:{subject,location},after:{...value}};
  }
  #validPersonalCategories(items){
    return Array.isArray(items)&&items.length<=20&&new Set(items).size===items.length&&
      items.every(v=>this.#validPersonalText(v));
  }
  #parsePersonalCategories(raw){
    if(typeof raw!=='string'||raw.length>20*(255*2+3)+1)this.fail('InvalidDraft');
    let items;
    try{items=JSON.parse(raw);}catch{this.fail('InvalidDraft');}
    if(!this.#validPersonalCategories(items)||JSON.stringify(items)!==raw)this.fail('InvalidDraft');
    return items;
  }
  #personalCategoriesDraft(key,id,expectedCategories,newCategories,revision){
    if(arguments.length!==5||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       !this.validPersonalRevision(revision)||expectedCategories===newCategories)this.fail('InvalidDraft');
    this.#parsePersonalCategories(expectedCategories);
    return this.#parsePersonalCategories(newCategories);
  }
  async personalCategoriesStage(key,id,expectedCategories,newCategories,revision){
    const after=this.#personalCategoriesDraft(...arguments);
    return this.#stagePersonalEdit('categories',key,id,expectedCategories,after,revision);
  }
  async personalCategoriesCheck(key,id,expectedCategories,newCategories,revision){
    const after=this.#personalCategoriesDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalCategories(key,id,expectedCategories,after,revision,{...selection,check});
  }
  async #comparePersonalCategories(key,id,expectedCategories,after,revision,selection){
    const view=await this.personalInspection(key,id,selection,true);
    selection.check();
    const {owner,categories:before}=view;
    if(owner!==selection.owner)this.fail('IdentityChanged');
    if(!this.#validPersonalCategories(before))this.fail('InvalidResponse');
    if(JSON.stringify(before)!==expectedCategories||view.revision!==revision)this.fail('Stale');
    return {owner,before:[...before],after:[...after]};
  }
  #validPersonalDescription(v){
    return typeof v==='string'&&v.length<=16000&&
      !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff\p{Surrogate}\p{Bidi_Control}]/u.test(v);
  }
  #personalDescriptionDraft(key,id,expectedDescription,newDescription,revision){
    if(arguments.length!==5||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       !this.#validPersonalDescription(expectedDescription)||!this.#validPersonalDescription(newDescription)||
       expectedDescription===newDescription||
       !this.validPersonalRevision(revision))this.fail('InvalidDraft');
  }
  async personalDescriptionStage(key,id,expectedDescription,newDescription,revision){
    this.#personalDescriptionDraft(...arguments);
    return this.#stagePersonalEdit('description',key,id,expectedDescription,newDescription,revision);
  }
  personalDescriptionDiscard(token){return this.#discardPersonalEdit(token,'description');}
  async personalDescriptionTake(token){return this.#takeLockedPersonalEdit(token,'description',false);}
  async personalDescriptionCheck(key,id,expectedDescription,newDescription,revision){
    this.#personalDescriptionDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalDescription(key,id,expectedDescription,newDescription,revision,{...selection,check});
  }
  async #comparePersonalDescription(key,id,expectedDescription,newDescription,revision,selection){
    const view=await this.personalInspection(key,id,selection,'description');
    selection.check();
    const {owner,description:before}=view;
    if(owner!==selection.owner)this.fail('IdentityChanged');
    if(!this.#validPersonalDescription(before))this.fail('InvalidResponse');
    if(before!==expectedDescription||view.revision!==revision)this.fail('Stale');
    return {owner,before,after:newDescription};
  }
  #personalReminderDraft(key,id,expectedReminder,newReminder,revision){
    const valid=v=>v==='off'||typeof v==='string'&&/^(?:0|[1-9]\d{0,4})$/.test(v)&&Number(v)<=20100;
    if(arguments.length!==5||![key,id].every(v=>this.#personalRef(v)&&!/\p{Bidi_Control}/u.test(v))||
       !valid(expectedReminder)||!valid(newReminder)||expectedReminder===newReminder||
       !this.validPersonalRevision(revision))this.fail('InvalidDraft');
  }
  async personalReminderCheck(key,id,expectedReminder,newReminder,revision){
    this.#personalReminderDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalReminder(key,id,expectedReminder,newReminder,revision,{...selection,check});
  }
  #personalReminderValue({reminderSet,reminderMinutes}){
    if(typeof reminderSet!=='boolean'||reminderSet&&(!Number.isInteger(reminderMinutes)||
       reminderMinutes<0||reminderMinutes>20100))this.fail('InvalidResponse');
    return reminderSet?String(reminderMinutes):'off';
  }
  async #comparePersonalReminder(key,id,expectedReminder,newReminder,revision,selection){
    const view=await this.personalInspection(key,id,selection,'reminder');
    selection.check();
    if(view.owner!==selection.owner)this.fail('IdentityChanged');
    const before=this.#personalReminderValue(view);
    if(before!==expectedReminder||view.revision!==revision)this.fail('Stale');
    return {owner:view.owner,before,after:newReminder};
  }
  async personalDeleteCheck(key,id,revision){
    this.#personalDeleteDraft(...arguments);
    this.personalEditAllowed();
    const selection=this.personalSelection(key,id);
    const check=()=>{this.personalEditAllowed();selection.check();};
    return this.#comparePersonalDelete(key,id,revision,{...selection,check});
  }
  async #comparePersonalDelete(key,id,revision,selection){
    const view=await this.personalInspection(key,id,selection,'delete');
    selection.check();
    if(view.revision!==revision)this.fail('Stale');
    const {owner,subject,start,end}=view;
    return {owner,subject,start,end,allDay:view.allDay===true};
  }
  async personalInspect(key,id,selection=this.personalSelection(key,id)){
    return this.personalInspection(key,id,selection,false);
  }
  async personalInspection(key,id,selection,strict,time=false){
    const {b,owner,ck,dateOnly,from,to,check}=selection,W=this.W;
    const ctx=await this.io(key,b,true,check);
    const read=async(op,body)=>{const xml=await ctx.read(op,body,check);check();return xml;};
    check();
    const folder=await this.owned({...ctx,read},'calendar',strict);
    check();
    if(strict===false && selection.expectedFolderId!==undefined && folder!==selection.expectedFolderId)this.fail('WrongFolder');
    const xml=await read('GetItem',strict==='description'?W.personalDescriptionRequest(id):
      strict?W.personalModifyRequest(id):W.personalReadRequest(id,true,true));
    check();
    const d=strict==='delete'?W.personalDeleteRead(ctx.parser,xml):
      strict==='description'?W.personalDescriptionRead(ctx.parser,xml):
      strict?W.personalModifyRead(ctx.parser,xml,time,strict==='reminder'):W.personalRead(ctx.parser,xml,true,true,true);
    const operation=strict&&this.#personalConfirmations.get(check);
    if(operation)Object.assign(operation,{ctx,d:{...d,...(Array.isArray(d.categories)?{categories:[...d.categories]}:{})}});
    if(d.id!==id)this.fail('InvalidResponse');
    if(d.folder!==folder)this.fail('WrongFolder');
    if(d.ck!==ck)this.fail('Stale');
    if(d.organizer!==owner&&(strict||d.organizer!==''))this.fail('WrongPrincipal');
    if(selection.scheduleEdit){
      // Ревизия не охватывает занятость, категории и другие поля строгого чтения.
      const snapshot=JSON.stringify(Object.keys(d).sort().map(k=>[k,d[k]]));
      if(!operation)selection.scheduleEdit.snapshot=snapshot;
      else if(selection.scheduleEdit.snapshot!==snapshot)this.fail('Stale');
    }
    const {subject,start,end,location,busy,sensitivity}=d;
    if((d.allDay===true)!==dateOnly)this.fail('Stale');
    const same=(actual,cached)=>dateOnly?actual===cached:Date.parse(actual)===Date.parse(cached);
    if(!same(start,from)||!same(end,to))this.fail('Stale');
    const view={owner,subject,start,end,location,busy,sensitivity,...(dateOnly?{allDay:true}:{})};
    if(!dateOnly||(!strict||time===true)&&(!d.endTz||d.startTz===d.endTz)){
      const zones=typeof EwsZones!=='undefined'?EwsZones:null;
      for(const [key,id] of [['startZone',d.startTz],['endZone',d.endTz]]){
        if(typeof id!=='string'||id.length>128||id.endsWith(' ')||!/^[A-Za-z][A-Za-z0-9 ._+()/-]*$/.test(id))continue;
        const timeZone=zones&&Object.hasOwn(zones,id)?zones[id]:id;
        view[key]={id};
        if(typeof timeZone!=='string')continue;
        try{new Intl.DateTimeFormat(undefined,{timeZone});}catch{continue;}
        view[key].timeZone=timeZone;
      }
    }
    const {categories,reminderSet,reminderMinutes,description}=d;
    if(typeof description==='string'&&description.length<=16000)view.description=description;
    const info=d.attachmentInfo;
    if(info&&typeof info==='object'&&!Array.isArray(info)&&typeof info.partial==='boolean'&&
       Array.isArray(info.files)&&info.files.length<=20){
      const files=[];
      for(const file of info.files){
        if(!file||typeof file!=='object'||Array.isArray(file))break;
        const {name,size}=file;
        if(typeof name!=='string'||!name||name.length>255||name!==name.trim()||
           /[\x00-\x1f\x7f\p{Bidi_Control}\p{Surrogate}]/u.test(name)||
           !Number.isInteger(size)||size<0||size>52428800)break;
        files.push({name,size});
      }
      if(files.length===info.files.length)view.attachmentInfo={partial:info.partial,files};
    }
    if(Array.isArray(categories)){
      const copy=[...categories];
      if(copy.every(c=>typeof c==='string'))view.categories=copy;
    }
    if(typeof reminderSet==='boolean')view.reminderSet=reminderSet;
    if(reminderSet===true&&Number.isSafeInteger(reminderMinutes)&&reminderMinutes>=0)view.reminderMinutes=reminderMinutes;
    if(typeof this.h.hash==='function'){
      if(!this.personalBindingIds.has(b)){
        if(strict)this.fail('Stale');
        this.personalBindingIds.set(b,++this.personalBindingSeq);
      }
      const revision=this.h.hash(JSON.stringify(['personal-subject-v1',this.personalBindingIds.get(b),b.gen,
        key,owner,folder,id,ck,start,end,dateOnly,subject]));
      if(this.validPersonalRevision(revision))view.revision=revision;
    }
    return view;}
  personalView(v,owner){const {subject,start,end,allDay,busy,sensitivity,location,body,reminder,categories}=v;
    const view={kind:'personal',owner,subject,start,end,allDay,busy,sensitivity,location,body,reminder,categories,attachments:this.attachmentSummary(v.attachments)};
    return this.recurrenceView(view,v.recurrence);}
  async previewPersonal(key,input){const ctx=await this.previewIO(key),v=this.W.personalDraft(input);await this.owned(ctx);return this.remember({key,binding:ctx.b,bindingGen:ctx.bindingGen,kind:'personal',draft:v},this.personalView(v,ctx.b.email));}
  async serial(key,op,map){const old=map.get(key)||Promise.resolve(),task=old.catch(()=>{}).then(op);map.set(key,task);try{return await task;}finally{if(map.get(key)===task)map.delete(key);}}
  withJournalQueue(hash,op){return this.serial(hash,op,this.journalQueues);}
  async journal(b,op,check,undo,keys){return this.withJournalQueue(b.hash,async()=>{check?.();const entries=await this.h.readJournal(b);check?.();const before=Date.now()-400*86400000;for(const [k,e] of Object.entries(entries))if(e.state!=='pending'&&e.at<before)delete entries[k];
    const previous=undo&&keys.filter(k=>!undo.has(k)).map(k=>[k,entries[k]]);
    const result=await op(entries);if(result.write){check?.();await this.h.saveJournal(b,entries);if(previous)for(const [k,entry] of previous)if(entries[k]!==entry)undo.set(k,{before:entry,after:entries[k]});}return result.value;});}
  async get(b,sig,check){return this.journal(b,entries=>({value:entries[sig]||null}),check);}
  async store(b,sig,entry,check,undo){await this.journal(b,entries=>{if(!entries[sig]&&Object.keys(entries).length>=4096)this.fail('JournalFull');if(entry)entries[sig]=entry;else delete entries[sig];return {write:true};},check,undo,[sig]);}
  async confirm(token){const p=this.previews.get(token);this.previews.delete(token);if(!p||p.expires<=Date.now())this.fail('PreviewExpired');return this.serial(p.key,()=>{
    // Базовые операции проверяют токен в io(), не перечитывая привязку на входе в очередь.
    if(!['create','reply','personal'].includes(p.kind)&&Object.hasOwn(p,'binding')){const now=this.h.binding(p.key);if(now&&now!==p.binding)this.fail('PreviewExpired');}
    return p.kind==='personal'?this.submitPersonal(p):this.submit(p);
  },this.locks);}
  replyAlias(key,uid,start,org,action){return this.h.hash(JSON.stringify(['uncertain-rsvp',key,uid,start,org,action]));}
  sameJournalEntry(a,b){
    // Compare persisted fields, not object identity: each read loads a fresh snapshot.
    return a===b||!!(a&&b&&Object.entries(a).every(([k,v])=>b[k]===v)&&Object.entries(b).every(([k,v])=>a[k]===v));
  }
  async clearReply(b,alias,pend,check,undo){
    if(pend?.state!=='pending')return;
    const keys=typeof pend.sig==='string'&&pend.sig?[alias,pend.sig]:[alias];
    await this.journal(b,entries=>{
      let write=false;
      for(const key of keys){
        const entry=entries[key];
        if(entry?.state==='pending'&&this.sameJournalEntry(entry,pend)){
          delete entries[key];write=true;
        }
      }
      return {write};
    },check,undo,keys);}
  async rollbackPending(b,undo,error){if(undo.size)try{await this.journal(b,entries=>{
    let write=false;
    for(const [key,{before,after}] of undo){
      const current=entries[key];
      if(this.sameJournalEntry(current,before)||current&&!this.sameJournalEntry(current,after))continue;
      if(before)entries[key]=before;else delete entries[key];write=true;
    }
    return {write};
  });}catch(cause){/* Сбой отката не подменяет исходный отказ. */ error.cause=cause;}}
  async submit(p){const ctx=await this.io(p.key,p.binding),b=ctx.b,W=this.W,check=Object.hasOwn(p,'binding')?ctx.checkPreview:undefined;
    check?.();let folder,xml,sig,old,target=null,pendingAlias=null,pend=null;
    if(p.kind==='create'){
      folder=await this.owned(ctx);
      const draft=p.draft;
      const keyOf=v=>this.h.hash(JSON.stringify(['new',p.key,v]));
      sig=keyOf(draft);
      const candidates=new Set([sig]);let writeSig=sig;
      if((draft.busy===undefined||draft.busy==='Busy') &&
         (draft.sensitivity===undefined||draft.sensitivity==='Normal') &&
         draft.reminder===undefined && !draft.categories?.length){
        const legacy={...draft};
        delete legacy.busy;delete legacy.sensitivity;delete legacy.categories;
        // Keep exact and legacy priority, plus the forms with one or both defaults.
        // New writes still use the legacy marker when no equivalent record exists.
        writeSig=keyOf(legacy);
        candidates.add(writeSig);
        candidates.add(keyOf({...legacy,busy:'Busy'}));
        candidates.add(keyOf({...legacy,sensitivity:'Normal'}));
        candidates.add(keyOf({...legacy,busy:'Busy',sensitivity:'Normal'}));
      }
      ({sig,old}=await this.journal(b,entries=>{
        for(const candidate of candidates)if(entries[candidate])return {value:{sig:candidate,old:entries[candidate]}};
        return {value:{sig:writeSig,old:null}};
      },check));
      xml=W.create(folder,draft,sig);
    }
    else{target=await this.invitation(ctx,p.source);pendingAlias=p.alias||this.replyAlias(p.key,target.d.uid,target.d.start,target.d.org,p.action);pend=await this.get(b,pendingAlias,check);check?.();
      // An interrupted reply is pinned by identity (UID, start, organizer, action), not by the preview stamp.
      if(!pend&&target.stamp!==p.stamp)this.fail('Stale');
      if(p.proposal&&target.d.proposable!==true)this.fail('NotProposable');
      if(p.proposal&&(target.linked??target.reference).allDay===true)this.fail('ProposeAllDay');
      sig=this.h.hash(JSON.stringify(['rsvp',p.key,target.d.uid,target.d.start,target.d.org,p.action,target.linked?.ck||target.d.ck,...(p.proposal?[p.proposal.start,p.proposal.end,p.proposal.comment]:[]),...(p.note?[p.note]:[])]));folder=target.calFolder;xml=W.reply(p.action,target.reference.id,target.reference.ck,p.proposal,p.note);}
    if(target)old=await this.get(b,sig,check);
    check?.();
    if(old?.state==='sent')return {accepted:true,duplicate:true,verified:!!old.verified};
    const undo=new Map(),applied=pend&&target.mine===W.response[p.action];
    if(applied){
      try{await this.clearReply(b,pendingAlias,pend,check,undo);check?.();}
      catch(e){await this.rollbackPending(b,undo,e);throw e;}
      this.h.refresh(b.key);this.fail('AlreadyReplied');}
    // Read back the invitation itself: an applied answer is never resent, a changed one is never overwritten.
    if(target&&!pend&&!target.actions.includes(p.action))this.fail('NoReply');
    // A replaced invitation (new UID) must not silently create a second unresolved reply for the same slot;
    // a moved start of the SAME meeting (same UID) must not slip past the pending record either — the alias
    // is keyed by start, so a changed start alone would otherwise hide an unresolved earlier attempt.
    if(target&&!pend){const clash=await this.journal(b,entries=>({value:Object.values(entries).some(e=>e.state==='pending'&&!e.orgOp&&e.action===p.action&&e.org===target.d.org&&(e.uid===target.d.uid||e.start===target.d.start))}),check);check?.();if(clash)this.fail('Uncertain');}
    if(!pend&&old){if(p.kind==='create'){const match=await this.lookup(ctx,folder,'marker',sig,'CalendarItem');check?.();if(match){const d=await this.detail(ctx,match.id,'calendar',p.draft.allDay);check?.();if(d.folder===folder&&this.matchesNew(d,p.draft,b.email)&&await this.checkCreatedRule(ctx,d,p.draft,check)){await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);this.h.refresh(b.key);return {accepted:true,duplicate:true,verified:true};}}}this.fail('Uncertain');}
    // До вызова сервера можно восстановить прежние записи, включая снятый pending ответа.
    let pending;
    try{
      if(pend){
        if(pend.ck!==target.reference.ck||pend.uid!==target.d.uid||pend.org!==target.d.org)this.fail('Uncertain');
        if(Object.values(W.response).includes(target.mine))this.fail('Uncertain');}
      if(p.plan){await this.checkPlanned(ctx,p.plan.p,p.draft,p.plan.conflicts);check?.();}
      const keys=new Set([sig]);if(pendingAlias)keys.add(pendingAlias);if(pend?.sig)keys.add(pend.sig);
      await this.startPending(b,entries=>{
        if(pend?.sig){
          const entry=entries[pend.sig];
          if(entry?.state==='pending'&&this.sameJournalEntry(entry,pend))delete entries[pend.sig];
          else if(entry&&(pend.sig===sig||pend.sig===pendingAlias))this.fail('Uncertain');
        }
        // A retry can reuse the signature in the same millisecond; keep the two attempts distinguishable.
        const at=Number.isFinite(pend?.at)?Math.max(Date.now(),pend.at+1):Date.now();
        pending={at,state:'pending',ck:target?.reference.ck,uid:target?.d.uid,org:target?.d.org,start:target?.d.start,sig,action:target?p.action:undefined};
        entries[sig]=pending;if(pendingAlias)entries[pendingAlias]=pending;
        if(Object.keys(entries).length>4096)this.fail('JournalFull');return {write:true};
      },pend?(check||ctx.checkCurrent):check,undo,[...keys]);
      (check||ctx.checkCurrent)();
    }catch(e){await this.rollbackPending(b,undo,e);throw e;}
    // Снятие pending и сохранение ACK относятся к исходному журналу даже после замены привязки.
    let result;const finish=async(entry)=>{
      if(!entry&&pendingAlias)return this.clearReply(b,pendingAlias,pending);
      return this.journal(b,entries=>{if(entry)entries[sig]=entry;else delete entries[sig];if(pendingAlias)delete entries[pendingAlias];return {write:true};});
    };
    try{const answer=await ctx.call('CreateItem',xml);result=W.parseWrite(ctx.parser,answer,p.kind==='create');}
    catch(e){if((check&&e?.code==='PreviewExpired')||/^(?:Error(?:AccessDenied|SendAsDenied|InvalidChangeKey|ChangeKeyRequired|InvalidIdMalformed|IrresolvableConflict|ItemNotFound|InvalidReferenceItem|InvalidRecipients|InvalidRecipientSubfilter|InvalidPropertyForOperation|InvalidPropertyRequest|CalendarIsCancelledForAccept|MessageSubmissionBlocked)|Authentication|HTTP40[0134]|IdentityChanged|Unavailable)$/.test(e?.code||'')){await finish(null);throw e;}this.fail('Uncertain');}
    // Persist acknowledgement before any readback. A failing read must never trigger another send.
    try{await finish({at:Date.now(),state:'sent',verified:false});}catch{this.fail('Uncertain');}
    let verified=false;try{if(p.kind==='create'){const d=await this.detail(ctx,result.id,'calendar',p.draft.allDay);verified=d.folder===folder&&this.matchesNew(d,p.draft,b.email)&&await this.checkCreatedRule(ctx,d,p.draft,check);}else{let id=target.linked?.id||(target.d.kind==='calendar'?target.d.id:null);if(id){try{const d=await this.detail(ctx,id,'calendar');verified=d.folder===folder&&d.org===target.d.org&&d.uid===target.d.uid&&d.mine===W.response[p.action];}catch(e){if(p.action==='decline'&&e.code==='ErrorItemNotFound')verified=true;else throw e;}}}if(verified)await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);}catch{/* acknowledged but verification still outstanding; no retry of the command */}
    this.h.refresh(b.key);return {accepted:true,verified,duplicate:false};}
  async startPending(b,op,check,undo,keys){try{await this.journal(b,op,check,undo,keys);}catch(e){
    const code=e?.code||'';
    if(/^(?:JournalFull|JournalInvalid|Uncertain)$/.test(code)||check&&/^(?:PreviewExpired|Unavailable|IdentityChanged|ServerBusy)$/.test(code))throw e;this.fail('JournalWrite');}}
  async submitPersonal(p){const ctx=await this.io(p.key,p.binding),b=ctx.b,W=this.W,check=Object.hasOwn(p,'binding')?ctx.checkPreview:undefined;
    check?.();const folder=await this.owned(ctx),sig=this.h.hash(JSON.stringify(['personal',p.key,p.draft])),xml=W.personal(folder,p.draft,sig);
    let old=await this.get(b,sig,check);check?.();if(old?.state==='sent')return {accepted:true,duplicate:true,verified:!!old.verified};
    if(old){const match=await this.lookup(ctx,folder,'marker',sig,'CalendarItem');check?.();if(match){const d=W.personalCheck(ctx.parser,await ctx.read('GetItem',W.personalCheckRequest(match.id)));check?.();if(d.id===match.id&&d.folder===folder&&this.matchesPersonal(d,p.draft)&&!await this.verifyPersonalAttachments(ctx,d,p.draft)){await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);this.h.refresh(b.key);return {accepted:true,duplicate:true,verified:true};}}this.fail('Uncertain');}
    const undo=new Map();
    await this.startPending(b,entries=>{if(Object.keys(entries).length>=4096)this.fail('JournalFull');entries[sig]={at:Date.now(),state:'pending',sig};return {write:true};},check,undo,[sig]);
    try{(check||ctx.checkCurrent)();}catch(e){await this.rollbackPending(b,undo,e);throw e;}
    let result;const finish=async entry=>this.journal(b,entries=>{if(entry)entries[sig]=entry;else delete entries[sig];return {write:true};});
    try{const answer=await ctx.call('CreateItem',xml);result=W.parseWrite(ctx.parser,answer,true);}
    catch(e){if((check&&e?.code==='PreviewExpired')||/^(?:Error(?:AccessDenied|SendAsDenied|InvalidChangeKey|ChangeKeyRequired|InvalidIdMalformed|IrresolvableConflict|ItemNotFound|InvalidReferenceItem|InvalidRecipients|InvalidRecipientSubfilter|InvalidPropertyForOperation|InvalidPropertyRequest|CalendarIsCancelledForAccept|MessageSubmissionBlocked)|Authentication|HTTP40[0134]|IdentityChanged|Unavailable)$/.test(e?.code||'')){await finish(null);throw e;}this.fail('Uncertain');}
    try{await finish({at:Date.now(),state:'sent',verified:false});}catch{this.fail('Uncertain');}
    let verified=false,issue;
    try{const d=W.personalCheck(ctx.parser,await ctx.read('GetItem',W.personalCheckRequest(result.id)));
      if(d.id===result.id&&d.folder===folder){
        issue=await this.verifyPersonalAttachments(ctx,d,p.draft);
        if(!issue)({verified,issue}=this.comparePersonal(d,p.draft));
      }
      if(verified)await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);
    }catch{if(!verified&&p.draft.attachments?.length)issue='AttachmentsNotReported';}
    this.h.refresh(b.key);return {accepted:true,verified,duplicate:false,...(issue?{verificationReason:issue}:{})};}
  personalAttachmentIssue(d,v){
    if(!v.attachments?.length)return;
    if(d.attachments===undefined)return 'AttachmentsNotReported';
    if(d.attachments.length!==v.attachments.length)return 'AttachmentCountMismatch';
    const sizes=new Map(d.attachments.map(f=>[f.name,f.size]));
    if(v.attachments.some(f=>!sizes.has(f.name)))return 'AttachmentNameMismatch';
    for(const {name,base64} of v.attachments){
      const size=base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);
      if(sizes.get(name)!==size)return 'AttachmentSizeMismatch';
    }
  }
  async verifyPersonalAttachments(ctx,d,v){
    const files=v.attachments;
    if(!files?.length)return;
    const mismatch='AttachmentContentMismatch';
    // Проверяем общий предел и все ссылки до первого GetAttachment.
    if(files.length>20||files.reduce((sum,f)=>sum+f.base64.length,0)>12*1024*1024)return mismatch;
    const issue=this.personalAttachmentIssue(d,v);
    if(issue)return issue;
    const ids=new Map(d.attachments.map(({name,id})=>[name,id]));
    if(files.some(({name})=>!ids.get(name))||new Set(ids.values()).size!==files.length)return 'AttachmentsNotReported';
    try{
      const platform=globalThis.crypto?.subtle&&typeof globalThis.atob==='function'?globalThis:win();
      const decode=s=>{
        const binary=platform.atob(s),bytes=new Uint8Array(binary.length);
        for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
        return bytes;
      };
      const digest=async bytes=>new Uint8Array(await platform.crypto.subtle.digest('SHA-256',bytes));
      for(const {name,base64} of files){
        const id=ids.get(name),W=this.W;
        const xml=await ctx.read('GetAttachment',W.getAttachmentRequest(id));
        ctx.checkCurrent();
        const expected=decode(base64),actual=decode(W.personalAttachmentContent(ctx.parser,xml,d.id,id,base64.length));
        if(actual.length!==expected.length)return mismatch;
        const left=await digest(expected),right=await digest(actual);
        ctx.checkCurrent();
        if(!left.every((byte,i)=>byte===right[i]))return mismatch;
      }
    }catch{return mismatch;}
  }
  sameAdvancedPattern(rule,repeat){
    if(!rule||!repeat||rule.type!==repeat.type||rule.interval!==repeat.interval||!rule.range||!repeat.range)return false;
    if(['kind','start','end','count'].some(k=>rule.range[k]!==repeat.range[k]))return false;
    if(repeat.type.endsWith('Yearly')&&(!repeat.month||repeat.month!==rule.month))return false;
    if(repeat.type==='AbsoluteYearly')return !!repeat.dayOfMonth&&rule.dayOfMonth===repeat.dayOfMonth;
    return !!repeat.index&&repeat.index===rule.index&&Array.isArray(rule.days)&&Array.isArray(repeat.days)&&
      rule.days.length===1&&repeat.days.length===1&&rule.days[0]===repeat.days[0];
  }
  async checkCreatedRule(ctx,d,v,check){
    if(!['AbsoluteYearly','RelativeMonthly','RelativeYearly'].includes(v.recurrence?.type))return true;
    const W=this.W;
    check?.();const xml=await ctx.read('GetItem',W.seriesRequest(d.id),check);check?.();
    const master=W.series(ctx.parser,xml);
    return d.itemType==='RecurringMaster'&&master.itemType===d.itemType&&master.id===d.id&&master.ck===d.ck&&
      master.folder===d.folder&&master.organizer===d.org&&!master.cancelled&&master.isMeeting===true&&
      this.sameAdvancedPattern(master.recurrence,v.recurrence);
  }
  matchesPersonal(d,v){return this.comparePersonal(d,v).verified;}
  comparePersonal(d,v){
    const mismatch={verified:false};
    if(!d||!v||![d.start,d.end,v.start,v.end].every(x=>typeof x==='string'))return mismatch;
    const repeat=v.recurrence;
    const sameStrings=(a,b)=>{
      if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false;
      const left=[...a],right=[...b];
      if(!left.every(x=>typeof x==='string')||!right.every(x=>typeof x==='string'))return false;
      right.sort();return left.sort().every((x,i)=>x===right[i]);
    };
    if(d.isMeeting!==false||d.cancelled===true||d.hasAttendees||(d.guests||[]).length||(d.resources||[]).length||d.subject!==v.subject||Date.parse(d.start)!==Date.parse(v.start)||Date.parse(d.end)!==Date.parse(v.end)||d.itemType!==(repeat?'RecurringMaster':'Single'))return mismatch;
    /* Для одиночной записи прежняя сверка допускает отсутствие необязательных признаков. */
    if(d.allDay!==undefined&&d.allDay!==v.allDay)return mismatch;
    if(d.busy!==undefined&&d.busy!==v.busy)return mismatch;
    if(d.sensitivity!==undefined&&d.sensitivity!==v.sensitivity)return mismatch;
    if(repeat){
      // Для серии пропуск проверяемого поля не равен совпадению. ACK при этом остаётся в журнале.
      if(d.cancelled!==false||d.location!==v.location||['allDay','busy','sensitivity','reminderSet','categories'].some(k=>d[k]===undefined))return mismatch;
      const rule=d.recurrence,r=rule?.range,w=repeat.range;
      if(!r||!w||rule.type!==repeat.type||rule.interval!==repeat.interval||r.kind!==w.kind||r.start!==w.start||r.count!==w.count||r.end!==w.end)return mismatch;
      if(repeat.type==='Weekly'&&(rule.firstDay!==repeat.firstDay||!sameStrings(rule.days,repeat.days)))return mismatch;
      if(repeat.type==='AbsoluteMonthly'&&rule.dayOfMonth!==repeat.dayOfMonth)return mismatch;
      if(['AbsoluteYearly','RelativeMonthly','RelativeYearly'].includes(repeat.type)&&!this.sameAdvancedPattern(rule,repeat))return mismatch;
    }else{
      const {location:expected=''}=v,{location:actual=''}=d;
      if(d.recurrence||typeof expected!=='string')return mismatch;
      if(actual!==expected)return {verified:false,issue:'PersonalLocationMismatch'};
    }
    const {reminder={set:false},categories=[]}=v;
    if(typeof reminder?.set!=='boolean')return mismatch;
    if(!sameStrings(d.categories===undefined?[]:d.categories,categories))return repeat?mismatch:{verified:false,issue:'PersonalCategoriesMismatch'};
    const reminderMismatch=reminder.set?
      d.reminderSet!==true||!Number.isSafeInteger(reminder.minutes)||reminder.minutes<0||d.reminderMinutes!==reminder.minutes:
      d.reminderSet!==undefined&&d.reminderSet!==false;
    if(reminderMismatch)return repeat?mismatch:{verified:false,issue:'PersonalReminderMismatch'};
    return {verified:true};}
  matchesNew(d,v,owner){return (!v.allDay||d.allDay===true)&&d.isMeeting&&d.org===owner&&d.subject===v.subject&&Date.parse(d.start)===Date.parse(v.start)&&Date.parse(d.end)===Date.parse(v.end)&&JSON.stringify(d.guests)===JSON.stringify([...v.required,...v.optional,...(v.resources||[])].sort())&&JSON.stringify(d.resources||[])===JSON.stringify(v.resources||[]);}
};
