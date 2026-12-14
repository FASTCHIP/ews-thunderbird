/* EWS read-only wire format. No host privileges, credentials or profile I/O. */
var Ews = (() => {
  'use strict';
  const soap='http://schemas.xmlsoap.org/soap/envelope/',t='http://schemas.microsoft.com/exchange/services/2006/types',m='http://schemas.microsoft.com/exchange/services/2006/messages';
  const xsi='http://www.w3.org/2001/XMLSchema-instance';
  const DAY=86400000, PAGE=200, MAX=2500;
  class Fault extends Error {constructor(code,delay=0){super(code);this.code=code;this.delay=delay;}}
  class ItemTimeZoneFault extends Fault {constructor(){super('UnknownTimeZone');}}
  function fail(code){throw new Fault(code);}
  function endpoint(v){let u;try{u=new URL(String(v).trim());}catch{fail('Endpoint');}if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.hostname||u.pathname==='/'||u.href.length>2048)fail('Endpoint');return u.href;}
  function mail(v){const s=String(v||'').trim().toLowerCase();return s.length<=254&&/^[^\s@<>\x00-\x1f]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)?s:'';}
  function domains(value){const a=Array.isArray(value)?value:String(value||'').split(/[\s,;]+/);const s=[...new Set(a.map(x=>String(x).trim().toLowerCase()).filter(Boolean))];if(s.length>64||s.some(x=>!mail('a@'+x)))fail('Domains');return s;}
  function config(v){if(!v||typeof v!=='object')fail('Configuration');const ds=domains(v.domains),auth=v.auth||'system',url=v.endpoint?endpoint(v.endpoint):'';if(!['basic','system'].includes(auth)||Boolean(ds.length)!==Boolean(url))fail('Configuration');return {endpoint:url,domains:ds,auth};}
  const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  const shape=arr=>arr.map(x=>`<t:FieldURI FieldURI="${x}"/>`).join('');
  function wrap(body){return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="${soap}" xmlns:m="${m}" xmlns:t="${t}"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>${body}</s:Body></s:Envelope>`;}
  function folderRequest(email){return wrap(`<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape><m:FolderIds><t:DistinguishedFolderId Id="calendar"><t:Mailbox><t:EmailAddress>${esc(email)}</t:EmailAddress></t:Mailbox></t:DistinguishedFolderId></m:FolderIds></m:GetFolder>`);}
  function findRequest(folder,start,end){return wrap(`<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape><m:CalendarView MaxEntriesReturned="${PAGE}" StartDate="${new Date(start).toISOString()}" EndDate="${new Date(end).toISOString()}"/><m:ParentFolderIds><t:FolderId Id="${esc(folder)}"/></m:ParentFolderIds></m:FindItem>`);}
  const fields=['item:Subject','item:Body','item:Sensitivity','calendar:Start','calendar:End','calendar:IsAllDayEvent','calendar:Location','calendar:CalendarItemType','calendar:StartTimeZone','calendar:EndTimeZone','calendar:LegacyFreeBusyStatus','calendar:IsCancelled','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees','calendar:Resources'];
  function itemRequest(ids){return wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>${shape(fields)}</t:AdditionalProperties></m:ItemShape><m:ItemIds>${ids.map(id=>`<t:ItemId Id="${esc(id)}"/>`).join('')}</m:ItemIds></m:GetItem>`);}
  const kids=(p,ns,tag)=>Array.from(p?.children||[]).filter(n=>n.namespaceURI===ns&&n.localName===tag);
  function one(p,ns,tag){const a=kids(p,ns,tag);if(a.length!==1)fail('InvalidResponse');return a[0];}
  function txt(p,tag,limit=16384){return (kids(p,t,tag)[0]?.textContent||'').slice(0,limit);}
  function xmlBool(value){
    const match=/^[\t\n\r ]*(true|false|1|0)[\t\n\r ]*$/.exec(value??'');
    if(!match)fail('InvalidResponse');
    return match[1]==='true'||match[1]==='1';
  }
  function flag(node,tag,missing){
    const fields=kids(node,t,tag),field=fields[0];
    if(!field&&missing!==undefined)return missing;
    if(fields.length!==1||field.children.length||/^[\t\n\r ]*(true|1)[\t\n\r ]*$/.test(field.getAttributeNS?.(xsi,'nil')??''))fail('InvalidResponse');
    return xmlBool(field.textContent);
  }
  function messages(parser,op,text){if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text))fail('InvalidResponse');const root=parser.parseFromString(text,'application/xml').documentElement;if(root?.localName!=='Envelope'||root.namespaceURI!==soap)fail('InvalidResponse');const body=one(root,soap,'Body');if(kids(body,soap,'Fault').length)fail('SoapFault');const rs=kids(one(one(body,m,op+'Response'),m,'ResponseMessages'),m,op+'ResponseMessage');if(!rs.length)fail('InvalidResponse');for(const r of rs){const code=one(r,m,'ResponseCode').textContent.trim();if(code!=='NoError'||r.getAttribute('ResponseClass')!=='Success'){let delay=0;for(const v of r.getElementsByTagNameNS(t,'Value'))if(v.getAttribute('Name')==='BackOffMilliseconds')delay=Number(v.textContent)||0;throw new Fault(/^Error[A-Za-z0-9]{1,72}$/.test(code)?code:'EwsError',Math.max(0,delay));}}return rs;}
  function key(node){const id=one(node,t,'ItemId'),v=id.getAttribute('Id');if(!v||v.length>4096)fail('InvalidId');return {id:v,ck:id.getAttribute('ChangeKey')||''};}
  function boundaryText(node,tag){
    const fields=Array.from(node.children).filter(el=>el.localName===tag),field=fields[0];
    if(!field)return ''; // Отсутствующую дату отклоняет instant с InvalidDate.
    if(fields.length!==1||field.namespaceURI!==t||field.children.length)fail('InvalidResponse');
    const nil=field.getAttributeNS?.(xsi,'nil');
    if(nil!=null&&xmlBool(nil))fail('InvalidResponse');
    return field.textContent;
  }
  function instant(v){
    const parts=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-](\d\d):(\d\d))$/.exec(v);
    if(!parts)fail('InvalidDate');
    // Date.parse может перенести невозможную местную дату на следующий день.
    const [year,month,day,hour,minute,second,offsetHour,offsetMinute]=parts.slice(1).map(n=>Number(n??0));
    const leap=year%4===0&&(year%100!==0||year%400===0);
    const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
    if(!year||month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59||
       offsetMinute>59||offsetHour*60+offsetMinute>14*60)fail('InvalidDate');
    const ms=Date.parse(v);
    if(!Number.isFinite(ms))fail('InvalidDate');
    return ms;
  }
  function civil(v,zone,fallback){
    const ms=instant(v),tz=EwsZones[zone]||zone||fallback||'UTC';let a;
    try{a=new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(ms));}
    catch(e){
      // Явное смещение уже задаёт местную дату; Z сообщает только момент UTC.
      if(e?.name==='RangeError'&&zone){
        if(!v.endsWith('Z'))return new Date(v.slice(0,-6)+'Z').toISOString().split('T')[0];
        throw new ItemTimeZoneFault();
      }
      fail('UnknownTimeZone');
    }
    const val=k=>a.find(p=>p.type===k).value;return val('year')+'-'+val('month')+'-'+val('day');
  }
  function mailbox(el){const b=kids(el,t,'Mailbox')[0],routing=txt(b,'RoutingType',12),address=mail(txt(b,'EmailAddress',255));return address&&(!routing||routing.toUpperCase()==='SMTP')?{address,name:txt(b,'Name',256)}:null;}
  function guests(node){const result=[],seen=new Set();for(const [field,role] of [['RequiredAttendees','REQ-PARTICIPANT'],['OptionalAttendees','OPT-PARTICIPANT'],['Resources','NON-PARTICIPANT']])for(const x of kids(kids(node,t,field)[0],t,'Attendee')){const b=mailbox(x);if(b&&!seen.has(b.address)){if(result.length>=500)fail('TooLarge');seen.add(b.address);result.push({...b,role,resource:field==='Resources',part:({Accept:'ACCEPTED',Decline:'DECLINED',Tentative:'TENTATIVE',Organizer:'ACCEPTED'})[txt(x,'ResponseType',30)]||'NEEDS-ACTION'});}}return result;}
  function item(node,k,localZone,missingFlag){let a=boundaryText(node,'Start'),b=boundaryText(node,'End');const dateOnly=flag(node,'IsAllDayEvent',missingFlag);if(instant(b)<instant(a))fail('InvalidDate');
    const itemType=txt(node,'CalendarItemType');if(itemType==='RecurringMaster')fail('InvalidCalendarView');
    const zone=(name)=>kids(node,t,name)[0]?.getAttribute('Id')||'',startTz=zone('StartTimeZone').slice(0,256);
    const cancelled=flag(node,'IsCancelled',missingFlag),attendees=guests(node);
    if(dateOnly){
      try{a=civil(a,startTz,localZone);b=civil(b,zone('EndTimeZone')||startTz,localZone);}
      catch(e){if(e instanceof ItemTimeZoneFault)return null;throw e;}
      if(b<=a)fail('InvalidAllDay');
    }else{a=new Date(instant(a)).toISOString();b=new Date(instant(b)).toISOString();}
    return {...k,a,b,dateOnly,title:txt(node,'Subject',1024),location:txt(node,'Location',2048),description:txt(node,'Body'),privacy:txt(node,'Sensitivity',32),busy:txt(node,'LegacyFreeBusyStatus',32),cancelled,organizer:mailbox(kids(node,t,'Organizer')[0]),guests:attendees,itemType,startTz};}
  async function syncWindow(call,parser,folder,body,previous,start,end,localZone,{bootstrapCalls,onAmbiguousDelete}={}){
    let rows,sentSyncState;
    // Доказательство типа не зависит от попадания в окно и действует только до Delete.
    const nonMasters=onAmbiguousDelete&&new Set(previous.map(row=>row.id));
    for(let calls=1;;calls++){
      const xml=await call('SyncFolderItems',body);
      let doc;
      const parsed={parseFromString:(text,mime)=>doc||(doc=parser.parseFromString(text,mime))};
      const page=MeetingWire.parseSync(parsed,xml);
      const cannotContinue=!page.includesLastItemInRange&&(calls>=(bootstrapCalls??1)||page.syncState===sentSyncState);
      rows??=new Map(previous.map(row=>[row.id,row]));
      // Повторно используем DOM: parseSync проверяет страницу, а item сохраняет формат строк,
      // включая имена и роли участников. Порядок изменений берём из ответа.
      const [msg]=messages(parsed,'SyncFolderItems',xml);let skipped=0,ambiguous=false;
      for(const change of kids(msg,m,'Changes')[0]?.children||[]){
        if(change.localName==='Delete'){
          const id=key(change).id;
          if(nonMasters&&!nonMasters.delete(id)){
            if(cannotContinue)ambiguous=true;else onAmbiguousDelete();
          }
          rows.delete(id);
          continue;
        }
        const node=one(change,t,'CalendarItem'),parent=kids(node,t,'ParentFolderId');
        if(parent.length&&(parent.length!==1||parent[0].getAttribute('Id')!==folder))fail('InvalidResponse');
        if(bootstrapCalls!==undefined){
          const types=kids(node,t,'CalendarItemType');
          if(types.length!==1||types[0].textContent!=='Single')fail('InvalidCalendarView');
        }
        // SyncFolderItems может опустить оба признака; GetItem требует их явно.
        const k=key(node),row=item(node,k,localZone,false);
        if(!row){skipped++;rows.delete(k.id);continue;}
        if(nonMasters&&!nonMasters.has(row.id)){
          const types=kids(node,t,'CalendarItemType');
          if(types.length===1&&!types[0].children.length&&
            !/^[\t\n\r ]*(true|1)[\t\n\r ]*$/.test(types[0].getAttributeNS?.(xsi,'nil')??'')&&
            ['Single','Occurrence','Exception'].includes(row.itemType))nonMasters.add(row.id);
        }
        const txt=boundaryText;
        if(instant(txt(node,'Start'))<end&&instant(txt(node,'End'))>start)rows.set(row.id,row);
        else rows.delete(row.id);
        if(bootstrapCalls&&rows.size>MAX)fail('ViewLimit');
      }
      if(rows.size>MAX)fail('ViewLimit');
      if(skipped){
        if(ambiguous)onAmbiguousDelete();
        return {rows:Array.from(rows.values()),calls,skipped};
      }
      if(cannotContinue)return null;
      if(page.includesLastItemInRange)return {rows:Array.from(rows.values()),syncState:page.syncState,calls};
      sentSyncState=page.syncState;
      body=MeetingWire.syncRequest(folder,sentSyncState);
    }
  }
  // previousSync — снимок с курсором этой же привязки и окна. Сохранять курсор нужно вместе со строками.
  async function snapshot({call,parser,email,previousSync,previous=previousSync?.rows??[],now=Date.now(),localZone='UTC',from,to,maxCalls,previousCoverage,initialSync=false,cursor=false,restricted=false}){
    /* P2/5: явный период from/to (оба вместе, <=400 суток), лимит запросов maxCalls (1..512, по умолчанию 128).
       Неверные границы отвергаются до первого запроса; недопустимый previousCoverage игнорируется целиком. */
    let start,end;
    if(from!==undefined||to!==undefined){if(!Number.isFinite(from)||!Number.isFinite(to))fail('InvalidRange');from=Math.floor(from);to=Math.floor(to);if(!(from<to&&to-from<=400*DAY))fail('InvalidRange');start=from;end=to;}
    else{const edge=Math.floor(now/DAY)*DAY;start=edge-30*DAY;end=edge+366*DAY;}
    if(maxCalls===undefined)maxCalls=128;else if(!Number.isInteger(maxCalls)||maxCalls<1||maxCalls>512)fail('InvalidRange');
    let prev=[];if(previousCoverage&&Array.isArray(previousCoverage.covered)&&previousCoverage.covered.every(c=>c&&Number.isFinite(c.from)&&Number.isFinite(c.to)&&c.from<=c.to))prev=previousCoverage.covered.map(c=>({from:c.from,to:c.to}));
    const request=async(op,xml)=>messages(parser,op,await call(op,xml));
    const f=await request('GetFolder',folderRequest(email));if(f.length!==1)fail('InvalidResponse');const folder=one(one(one(f[0],m,'Folders'),t,'CalendarFolder'),t,'FolderId').getAttribute('Id');if(!folder)fail('InvalidId');
    const ids=new Map(),covered=[];let calls=0,ambiguousDelete=false;
    const matching=previousSync?.syncState&&previousSync.folder===folder&&previousSync.start===start&&previousSync.end===end;
    /* В режиме только чтения (TB163) транспорт отвергает SyncFolderItems до сети. Не пробуем его
       вовсе: курсор и его bootstrap не нужны, полное чтение окна даёт те же строки без отказа. */
    if(restricted!==true&&(matching||initialSync===true)){
      let synced,body;
      try{
        if(matching){
          try{body=MeetingWire.syncRequest(folder,previousSync.syncState);}
          catch(e){if(initialSync!==true||e?.code!=='InvalidSyncState')throw e;}
        }
        // Без курсора начинаем с пустого снимка: старые строки не относятся к этому чтению.
        synced=body===undefined
          ? await syncWindow(call,parser,folder,MeetingWire.syncRequest(folder),[],start,end,localZone,{bootstrapCalls:maxCalls})
          : await syncWindow(call,parser,folder,body,previous,start,end,localZone,{onAmbiguousDelete(){ambiguousDelete=true;}});
      }catch(e){
        if(['Cancelled','Authentication'].includes(e?.code)||
          body!==undefined&&['HTTP429','HTTP503','ErrorServerBusy'].includes(e?.code))throw e;
        // Повторяем обычное чтение окна без частичных изменений.
      }
      // Delete содержит только Id: возможный мастер требует перечитать экземпляры окна.
      if(synced&&!ambiguousDelete){
        calls=synced.calls;
        if(synced.skipped)return result(synced.rows,synced.skipped);
        covered.push({from:start,to:end});return {...result(synced.rows),syncState:synced.syncState};
      }
    }
    async function window(a,b){if(++calls>maxCalls)fail('ViewLimit');let entries=[],complete=false;try{const rs=await request('FindItem',findRequest(folder,a,b));if(rs.length!==1)fail('InvalidResponse');const root=one(rs[0],m,'RootFolder'),containers=kids(root,t,'Items');
      const last=root.getAttribute('IncludesLastItemInRange'),total=root.getAttribute('TotalItemsInView');
      const lastPage=last===null?null:xmlBool(last);
      if(containers.length>1||(!containers.length&&!(total==='0'&&lastPage===true)))fail('IncompleteResponse');
      for(const el of containers[0]?.children||[]){if(el.namespaceURI!==t||el.localName!=='CalendarItem')fail('InvalidCalendarView');entries.push(key(el));}
      const count=Number(total);
      if(lastPage===true&&total?.trim()&&Number.isFinite(count)&&count!==entries.length)fail('IncompleteResponse');
      complete=lastPage??(total!==null&&count===entries.length&&entries.length<PAGE);
    }catch(e){if(!['ErrorCalendarViewRangeTooBig','ErrorExceededFindCountLimit'].includes(e.code))throw e;}
      if(!complete){if(b-a<=60000)fail('ViewLimit');const mid=Math.floor((a+b)/2);await window(a,mid);await window(mid,b);return;}
      covered.push({from:a,to:b});
      for(const row of entries){ids.set(row.id,row);if(ids.size>MAX)fail('ViewLimit');}}
    await window(start,end);
    const old=new Map(previous.map(x=>[x.id,x])),next=new Map(),fetchIds=[];for(const [id,k] of ids){const existing=old.get(id);if(k.ck&&existing&&existing.ck===k.ck)next.set(id,existing);else fetchIds.push(id);}
    let skipped=0;
    for(let i=0;i<fetchIds.length;i+=40){
      const part=fetchIds.slice(i,i+40),pending=new Set(part),rs=await request('GetItem',itemRequest(part));
      for(const r of rs)for(const node of one(r,m,'Items').children){
        if(node.namespaceURI!==t||node.localName!=='CalendarItem')fail('InvalidResponse');
        const k=key(node);if(!pending.delete(k.id))fail('InvalidResponse');
        const data=item(node,k,localZone);if(data)next.set(k.id,data);else skipped++;
      }
      if(pending.size)fail('IncompleteResponse');
    }
    if(skipped||ambiguousDelete)return result(Array.from(next.values()),skipped);
    let syncState;
    if(cursor===true&&restricted!==true&&calls<maxCalls){
      try{
        const body=MeetingWire.syncRequest(folder);
        calls++;
        const xml=await call('SyncFolderItems',body);
        const page=MeetingWire.parseSync(parser,xml);
        if(page.includesLastItemInRange===true&&typeof page.syncState==='string'&&page.syncState&&probeCoherent(parser,xml,folder,next))syncState=page.syncState;
      }catch(e){
        /* Проба необязательна: строки полного чтения уже получены и публикуются без курсора.
           Необязательны и её собственные отказы: отсутствие поддержки (ErrorInvalidOperation,
           ErrorInvalidSyncStateData, прочие ошибки EWS), ограничение частоты (HTTP429/HTTP503,
           ErrorServerBusy) и транспортные сбои — курсор просто не выдаётся.
           Но отмена, отказ аутентификации и неожиданный сбой (не Fault) не маскируются: их нельзя
           выдавать за «курсора нет», иначе вызывающий код опубликует устаревшие строки. */
        if(!(e instanceof Fault)||e.code==='Cancelled'||e.code==='Authentication')throw e;
      }
    }
    /* Проба описывает состояние после FindItem/GetItem. Курсор пригоден только при точном
       совпадении полного чтения и итоговых записей пробы в окне по Id и ChangeKey.
       Удаления и изменения мастеров нельзя скрывать свёрткой по Id. */
    function probeCoherent(parser,xml,folder,rows){
      const [msg]=messages(parser,'SyncFolderItems',xml),latest=new Map(),deletes=[],masters=[];
      for(const change of kids(msg,m,'Changes')[0]?.children||[]){
        if(change.localName==='Delete'){
          const id=key(change).id;
          deletes.push({id,nonMaster:latest.has(id)});
          latest.delete(id);
          continue;
        }
        const node=one(change,t,'CalendarItem'),parent=kids(node,t,'ParentFolderId');
        if(parent.length&&(parent.length!==1||parent[0].getAttribute('Id')!==folder))return false;
        const txt=boundaryText;
        const {id,ck}=key(node),a=instant(txt(node,'Start')),b=instant(txt(node,'End'));
        if(b<a)return false;
        const inside=a<end&&b>start;
        const types=kids(node,t,'CalendarItemType');
        if(types.length!==1||types[0].children.length||/^[\t\n\r ]*(true|1)[\t\n\r ]*$/.test(types[0].getAttributeNS?.(xsi,'nil')??''))return false;
        const type=types[0].textContent;
        if(!['Single','Exception','Occurrence','RecurringMaster'].includes(type))return false;
        if(type==='RecurringMaster'){masters.push({id,inside});continue;}
        latest.set(id,{ck,inside});
      }
      // Start/End мастера не доказывают отсутствие экземпляров в окне. Проба не запрашивает
      // данные, достаточные для такого доказательства, поэтому любой мастер блокирует курсор.
      if(masters.length)return false;
      for(const {id,nonMaster} of deletes)if(rows.has(id)||!nonMaster)return false;
      const probe=new Map();
      for(const [id,{ck,inside}] of latest)if(inside)probe.set(id,ck);
      for(const [id,ck] of probe)if(rows.get(id)?.ck!==ck)return false;
      for(const id of rows.keys())if(!probe.has(id))return false;
      return true;
    }
    const full=result(Array.from(next.values()));
    return syncState===undefined?full:{...full,syncState};
    function result(rows,skipped=0){
      /* Покрытие по датам: какие интервалы реально прочитаны целиком. Сливаем соседние окна и интервалы
       previousCoverage, чтобы вызывающий код мог отличить «в этом периоде событий нет» от «период не загружен». */
      // Прежнее покрытие не доказывает полноту текущего окна после пропуска.
      const intervals=skipped?prev.flatMap(c=>c.to<=start||c.from>=end?[c]:[
        ...(c.from<start?[{from:c.from,to:start}]:[]),...(c.to>end?[{from:end,to:c.to}]:[])
      ]):prev.concat(covered);
      const merged=[];for(const s of intervals.sort((x,y)=>x.from-y.from||x.to-y.to)){const last=merged[merged.length-1];if(last&&s.from<=last.to){if(s.to>last.to)last.to=s.to;}else merged.push({from:s.from,to:s.to});}
      const coverage={from:start,to:end,covered:merged,complete:merged.some(c=>c.from<=start&&c.to>=end),calls};
      return {folder,start,end,coverage,rows,...(skipped?{skipped:{count:skipped,reason:'UnknownTimeZone'}}:{})};
    }
  }
  /* P2/5: чистая проверка «период [a,b] целиком загружен». false при любом недопустимом входе, исключений нет. */
  function coveredRange(coverage,a,b){
    try{if(!Number.isFinite(a)||!Number.isFinite(b)||a>b)return false;if(!coverage||!Array.isArray(coverage.covered))return false;return coverage.covered.some(c=>c&&Number.isFinite(c.from)&&Number.isFinite(c.to)&&c.from<=a&&b<=c.to);}catch{return false;}
  }
  return {endpoint,mail,domains,config,folderRequest,findRequest,itemRequest,civil,snapshot,coveredRange,Fault,soap,m,t,MAX,esc,wrap,shape,kids,one,txt,messages,key};
})();
