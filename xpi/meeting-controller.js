/* Privileged orchestration is injected by api.js; this module has no network of its own. */
var MeetingController = class {
  constructor(host){this.h=host;this.W=MeetingWire;this.previews=new Map();this.locks=new Map();this.journalQueues=new Map();}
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
  async owned(ctx,folder='calendar'){const {read,parser,b}=ctx,W=this.W;
    const id=async owner=>W.parseFolder(parser,await read('GetFolder',W.folderRequest(folder,owner)),folder);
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
  revokePreviews(key){let count=0;for(const [token,p] of this.previews)if(p.key===key){this.previews.delete(token);count++;}return count;}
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
    const summary=this.recurrenceSummary(v.recurrence);if(summary)view.recurrenceSummary=summary;
    return view;}
  recurrenceSummary(repeat){
    if(!repeat?.range)return '';
    const {type,interval:n,range}=repeat;
    const plural=(x,one,few,many)=>x%100>=11&&x%100<=14?many:x%10===1?one:x%10>=2&&x%10<=4?few:many;
    const days={Monday:'понедельник',Tuesday:'вторник',Wednesday:'среда',Thursday:'четверг',Friday:'пятница',Saturday:'суббота',Sunday:'воскресенье'};
    const text=type==='Daily'?(n===1?'ежедневно':`каждые ${n} ${plural(n,'день','дня','дней')}`):
      type==='Weekly'&&Array.isArray(repeat.days)?`${n===1?'еженедельно':`раз в ${n} ${plural(n,'неделю','недели','недель')}`}, дни: ${repeat.days.map(d=>days[d]).join(', ')}`:
      type==='AbsoluteMonthly'?`${n===1?'ежемесячно':`раз в ${n} ${plural(n,'месяц','месяца','месяцев')}`} ${repeat.dayOfMonth}-го числа`:'';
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
  personalCandidates(b,target){
    const ref=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\s\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u.test(v);
    const civil=v=>typeof v==='string'&&/^(?!0000)\d{4}-\d\d-\d\d$/.test(v)&&
      Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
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
  async personalInspect(key,id){
    const b=this.personalMailbox(key),{email:owner,gen}=b,W=this.W;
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
    const ctx=await this.io(key,b,true,check);
    const read=async(op,body)=>{const xml=await ctx.read(op,body,check);check();return xml;};
    check();
    const folder=await this.owned({...ctx,read});
    check();
    const xml=await read('GetItem',W.personalReadRequest(id,true,true));
    check();
    const d=W.personalRead(ctx.parser,xml,true,true,true);
    if(d.id!==id)this.fail('InvalidResponse');
    if(d.folder!==folder)this.fail('WrongFolder');
    if(d.ck!==ck)this.fail('Stale');
    if(d.organizer!==''&&d.organizer!==owner)this.fail('WrongPrincipal');
    const {subject,start,end,location,busy,sensitivity}=d;
    if((d.allDay===true)!==dateOnly)this.fail('Stale');
    const same=(actual,cached)=>dateOnly?actual===cached:Date.parse(actual)===Date.parse(cached);
    if(!same(start,from)||!same(end,to))this.fail('Stale');
    const view={owner,subject,start,end,location,busy,sensitivity,...(dateOnly?{allDay:true}:{})};
    if(!dateOnly){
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
    return view;}
  personalView(v,owner){const {subject,start,end,allDay,busy,sensitivity,location,body,reminder,categories}=v;
    const view={kind:'personal',owner,subject,start,end,allDay,busy,sensitivity,location,body,reminder,categories,attachments:this.attachmentSummary(v.attachments)};
    const summary=this.recurrenceSummary(v.recurrence);if(summary)view.recurrenceSummary=summary;
    return view;}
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
    if(!pend&&old){if(p.kind==='create'){const match=await this.lookup(ctx,folder,'marker',sig,'CalendarItem');check?.();if(match){const d=await this.detail(ctx,match.id,'calendar',p.draft.allDay);check?.();if(d.folder===folder&&this.matchesNew(d,p.draft,b.email)){await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);this.h.refresh(b.key);return {accepted:true,duplicate:true,verified:true};}}}this.fail('Uncertain');}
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
    let verified=false;try{if(p.kind==='create'){const d=await this.detail(ctx,result.id,'calendar',p.draft.allDay);verified=d.folder===folder&&this.matchesNew(d,p.draft,b.email);}else{let id=target.linked?.id||(target.d.kind==='calendar'?target.d.id:null);if(id){try{const d=await this.detail(ctx,id,'calendar');verified=d.folder===folder&&d.org===target.d.org&&d.uid===target.d.uid&&d.mine===W.response[p.action];}catch(e){if(p.action==='decline'&&e.code==='ErrorItemNotFound')verified=true;else throw e;}}}if(verified)await this.store(b,sig,{at:Date.now(),state:'sent',verified:true},check);}catch{/* acknowledged but verification still outstanding; no retry of the command */}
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
