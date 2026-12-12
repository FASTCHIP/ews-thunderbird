/* EWS read-only wire format. No host privileges, credentials or profile I/O. */
var Ews = (() => {
  'use strict';
  const soap='http://schemas.xmlsoap.org/soap/envelope/',t='http://schemas.microsoft.com/exchange/services/2006/types',m='http://schemas.microsoft.com/exchange/services/2006/messages';
  const DAY=86400000, PAGE=200, MAX=2500;
  class Fault extends Error {constructor(code,delay=0){super(code);this.code=code;this.delay=delay;}}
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
  function messages(parser,op,text){if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text))fail('InvalidResponse');const root=parser.parseFromString(text,'application/xml').documentElement;if(root?.localName!=='Envelope'||root.namespaceURI!==soap)fail('InvalidResponse');const body=one(root,soap,'Body');if(kids(body,soap,'Fault').length)fail('SoapFault');const rs=kids(one(one(body,m,op+'Response'),m,'ResponseMessages'),m,op+'ResponseMessage');if(!rs.length)fail('InvalidResponse');for(const r of rs){const code=one(r,m,'ResponseCode').textContent.trim();if(code!=='NoError'||r.getAttribute('ResponseClass')!=='Success'){let delay=0;for(const v of r.getElementsByTagNameNS(t,'Value'))if(v.getAttribute('Name')==='BackOffMilliseconds')delay=Number(v.textContent)||0;throw new Fault(/^Error[A-Za-z0-9]{1,72}$/.test(code)?code:'EwsError',Math.max(0,delay));}}return rs;}
  function key(node){const id=one(node,t,'ItemId'),v=id.getAttribute('Id');if(!v||v.length>4096)fail('InvalidId');return {id:v,ck:id.getAttribute('ChangeKey')||''};}
  function instant(v){if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)||!Number.isFinite(Date.parse(v)))fail('InvalidDate');return Date.parse(v);}
  function civil(v,zone,fallback){const ms=instant(v),tz=EwsZones[zone]||zone||fallback||'UTC';let a;try{a=new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(ms));}catch{fail('UnknownTimeZone');}const val=k=>a.find(p=>p.type===k).value;return val('year')+'-'+val('month')+'-'+val('day');}
  function mailbox(el){const b=kids(el,t,'Mailbox')[0],routing=txt(b,'RoutingType',12),address=mail(txt(b,'EmailAddress',255));return address&&(!routing||routing.toUpperCase()==='SMTP')?{address,name:txt(b,'Name',256)}:null;}
  function guests(node){const result=[],seen=new Set();for(const [field,role] of [['RequiredAttendees','REQ-PARTICIPANT'],['OptionalAttendees','OPT-PARTICIPANT'],['Resources','NON-PARTICIPANT']])for(const x of kids(kids(node,t,field)[0],t,'Attendee')){const b=mailbox(x);if(b&&!seen.has(b.address)){if(result.length>=500)fail('TooLarge');seen.add(b.address);result.push({...b,role,resource:field==='Resources',part:({Accept:'ACCEPTED',Decline:'DECLINED',Tentative:'TENTATIVE',Organizer:'ACCEPTED'})[txt(x,'ResponseType',30)]||'NEEDS-ACTION'});}}return result;}
  function item(node,localZone){const k=key(node);let a=txt(node,'Start'),b=txt(node,'End');const dateOnly=txt(node,'IsAllDayEvent')==='true';if(instant(b)<instant(a))fail('InvalidDate');if(txt(node,'CalendarItemType')==='RecurringMaster')fail('InvalidCalendarView');if(dateOnly){const zone=(name)=>kids(node,t,name)[0]?.getAttribute('Id')||'';const startz=zone('StartTimeZone');a=civil(a,startz,localZone);b=civil(b,zone('EndTimeZone')||startz,localZone);if(b<=a)fail('InvalidAllDay');}else{a=new Date(instant(a)).toISOString();b=new Date(instant(b)).toISOString();}return {...k,a,b,dateOnly,title:txt(node,'Subject',1024),location:txt(node,'Location',2048),description:txt(node,'Body'),privacy:txt(node,'Sensitivity',32),busy:txt(node,'LegacyFreeBusyStatus',32),cancelled:txt(node,'IsCancelled')==='true',organizer:mailbox(kids(node,t,'Organizer')[0]),guests:guests(node)};}
  async function snapshot({call,parser,email,previous=[],now=Date.now(),localZone='UTC',from,to,maxCalls,previousCoverage}){
    /* P2/5: явный период from/to (оба вместе, <=400 суток), лимит запросов maxCalls (1..512, по умолчанию 128).
       Неверные границы отвергаются до первого запроса; недопустимый previousCoverage игнорируется целиком. */
    let start,end;
    if(from!==undefined||to!==undefined){if(!Number.isFinite(from)||!Number.isFinite(to))fail('InvalidRange');from=Math.floor(from);to=Math.floor(to);if(!(from<to&&to-from<=400*DAY))fail('InvalidRange');start=from;end=to;}
    else{const edge=Math.floor(now/DAY)*DAY;start=edge-30*DAY;end=edge+366*DAY;}
    if(maxCalls===undefined)maxCalls=128;else if(!Number.isInteger(maxCalls)||maxCalls<1||maxCalls>512)fail('InvalidRange');
    let prev=[];if(previousCoverage&&Array.isArray(previousCoverage.covered)&&previousCoverage.covered.every(c=>c&&Number.isFinite(c.from)&&Number.isFinite(c.to)&&c.from<=c.to))prev=previousCoverage.covered.map(c=>({from:c.from,to:c.to}));
    const request=async(op,xml)=>messages(parser,op,await call(op,xml));
    const f=await request('GetFolder',folderRequest(email));if(f.length!==1)fail('InvalidResponse');const folder=one(one(one(f[0],m,'Folders'),t,'CalendarFolder'),t,'FolderId').getAttribute('Id');if(!folder)fail('InvalidId');
    const ids=new Map(),covered=[];let calls=0;
    async function window(a,b){if(++calls>maxCalls)fail('ViewLimit');let entries=[],complete=false;try{const rs=await request('FindItem',findRequest(folder,a,b));if(rs.length!==1)fail('InvalidResponse');const root=one(rs[0],m,'RootFolder'),containers=kids(root,t,'Items');if(containers.length>1||(!containers.length&&!(root.getAttribute('TotalItemsInView')==='0'&&['true','1'].includes(root.getAttribute('IncludesLastItemInRange')))))fail('IncompleteResponse');for(const el of containers[0]?.children||[]){if(el.namespaceURI!==t||el.localName!=='CalendarItem')fail('InvalidCalendarView');entries.push(key(el));}const last=root.getAttribute('IncludesLastItemInRange');const total=root.getAttribute('TotalItemsInView');complete=last==='true'||last==='1'||(last===null&&total!==null&&Number(total)===entries.length&&entries.length<PAGE);}catch(e){if(!['ErrorCalendarViewRangeTooBig','ErrorExceededFindCountLimit'].includes(e.code))throw e;}
      if(!complete){if(b-a<=60000)fail('ViewLimit');const mid=Math.floor((a+b)/2);await window(a,mid);await window(mid,b);return;}
      covered.push({from:a,to:b});
      for(const row of entries){ids.set(row.id,row);if(ids.size>MAX)fail('ViewLimit');}}
    await window(start,end);
    const old=new Map(previous.map(x=>[x.id,x])),next=new Map(),fetchIds=[];for(const [id,k] of ids){const existing=old.get(id);if(k.ck&&existing&&existing.ck===k.ck)next.set(id,existing);else fetchIds.push(id);}
    for(let i=0;i<fetchIds.length;i+=40){const part=fetchIds.slice(i,i+40),pending=new Set(part);const rs=await request('GetItem',itemRequest(part));for(const r of rs){for(const node of one(r,m,'Items').children){if(node.namespaceURI!==t||node.localName!=='CalendarItem')fail('InvalidResponse');const data=item(node,localZone);if(!pending.delete(data.id))fail('InvalidResponse');next.set(data.id,data);}}if(pending.size)fail('IncompleteResponse');}
    /* Покрытие по датам: какие интервалы реально прочитаны целиком. Сливаем соседние окна и интервалы
       previousCoverage, чтобы вызывающий код мог отличить «в этом периоде событий нет» от «период не загружен». */
    const merged=[];for(const s of prev.concat(covered).sort((x,y)=>x.from-y.from||x.to-y.to)){const last=merged[merged.length-1];if(last&&s.from<=last.to){if(s.to>last.to)last.to=s.to;}else merged.push({from:s.from,to:s.to});}
    const coverage={from:start,to:end,covered:merged,complete:merged.some(c=>c.from<=start&&c.to>=end),calls};
    return {folder,start,end,coverage,rows:Array.from(next.values())};
  }
  /* P2/5: чистая проверка «период [a,b] целиком загружен». false при любом недопустимом входе, исключений нет. */
  function coveredRange(coverage,a,b){
    try{if(!Number.isFinite(a)||!Number.isFinite(b)||a>b)return false;if(!coverage||!Array.isArray(coverage.covered))return false;return coverage.covered.some(c=>c&&Number.isFinite(c.from)&&Number.isFinite(c.to)&&c.from<=a&&b<=c.to);}catch{return false;}
  }
  return {endpoint,mail,domains,config,folderRequest,findRequest,itemRequest,civil,snapshot,coveredRange,Fault,soap,m,t,MAX,esc,wrap,shape,kids,one,txt,messages,key};
})();
