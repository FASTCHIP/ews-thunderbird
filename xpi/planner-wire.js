/* Pure EWS directory and free/busy. Uses the UTC SOAP context and Exchange2010_SP2. */
var PlannerWire=(()=>{
 'use strict';const {m,t,soap,wrap,esc,kids,one,txt,Fault}=Ews;const STEP=15*60000,MAX_ROSTER=30;
 const fail=c=>{throw new Fault(c);};const addr=s=>MeetingWire.address(s);
 function query(s){if(typeof s!=='string'||s.length>128||/[\x00-\x1f\x7f*%\uFFFE\uFFFF]/u.test(s)||/[\uD800-\uDFFF]/u.test(s))fail('DirectoryQuery');s=s.trim();if(s.length<2||!/[\p{L}\p{N}]/u.test(s))fail('DirectoryQuery');return s;}
 function resolveRequest(s,source){if(source!==undefined&&source!=='directory'&&source!=='contacts')fail('DirectoryScope');const scope=source==='contacts'?'Contacts':'ActiveDirectory';return wrap(`<m:ResolveNames SearchScope="${scope}" ReturnFullContactData="true"><m:UnresolvedEntry>${esc(query(s))}</m:UnresolvedEntry></m:ResolveNames>`);}
 function listsRequest(){return wrap('<m:GetRoomLists/>');}
 function roomsRequest(list){return wrap(`<m:GetRooms><m:RoomList><t:EmailAddress>${esc(addr(list))}</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></m:RoomList></m:GetRooms>`);}
 function response(parser,xml,name){if(typeof xml!=='string'||xml.length>8*1024*1024||/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))fail('InvalidResponse');const root=parser.parseFromString(xml,'application/xml').documentElement;if(root?.namespaceURI!==soap||root.localName!=='Envelope')fail('InvalidResponse');const b=one(root,soap,'Body');if(kids(b,soap,'Fault').length)fail('SoapFault');return one(b,m,name+'Response');}
 function readCode(x){const c=one(x,m,'ResponseCode').textContent.trim(),kind=x.getAttribute('ResponseClass');if(!['Success','Warning','Error'].includes(kind))fail('InvalidResponse');return {c,kind};}
 function raiseCode(c,x){let delay=0;for(const v of x.getElementsByTagNameNS(t,'Value'))if(v.getAttribute('Name')==='BackOffMilliseconds')delay=Number(v.textContent)||0;throw new Fault(/^Error[A-Za-z0-9]{1,72}$/.test(c)?c:'InvalidResponse',Math.min(3600000,Math.max(0,delay)));}
 function clean(s){return String(s||'').replace(/[\x00-\x1f\x7f\u202A-\u202E\u2066-\u2069]/g,' ').slice(0,255).trim();}
 function smtp(v){try{return addr(v);}catch{return '';}}
 function contact(mbox,card){if(!mbox)return null;const rt=txt(mbox,'RoutingType',12).toUpperCase(),type=txt(mbox,'MailboxType',40);let email=(!rt||rt==='SMTP')?smtp(txt(mbox,'EmailAddress',255)):'';
  if(!email&&card){const entries=kids(kids(card,t,'EmailAddresses')[0],t,'Entry'),qualified=entries.map(e=>({k:e.getAttribute('Key'),v:e.textContent.trim()})).filter(x=>/^smtp:/i.test(x.v)&&smtp(x.v.slice(5)));const first=qualified.find(x=>x.k==='EmailAddress1')||qualified[0];if(first)email=smtp(first.v.slice(5));}
  if(!email)return null;return {email,name:clean(txt(card,'DisplayName')||txt(mbox,'Name'))||email,first:clean(txt(card,'GivenName')),last:clean(txt(card,'Surname')),department:clean(txt(card,'Department')),job:clean(txt(card,'JobTitle')),kind:type==='PublicDL'?'group':type==='Room'?'room':'person'};}
 function unique(result,limit){const seen=new Set(),out=[];for(const a of result)if(a&&!seen.has(a.email)){seen.add(a.email);out.push(a);}return {items:out.slice(0,limit),clipped:out.length>limit};}
 function resolution(parser,xml){const x=one(one(response(parser,xml,'ResolveNames'),m,'ResponseMessages'),m,'ResolveNamesResponseMessage'),{c,kind}=readCode(x);
  if(c==='ErrorNameResolutionNoResults'&&kind==='Error')return {items:[],complete:true};if(!(kind==='Success'&&c==='NoError')&&!(kind==='Warning'&&c==='ErrorNameResolutionMultipleResults'))raiseCode(c,x);
  const res=one(x,m,'ResolutionSet'),entries=kids(res,t,'Resolution');if(entries.length>100)fail('InvalidResponse');const mapped=entries.map(r=>contact(one(r,t,'Mailbox'),kids(r,t,'Contact')[0])),{items,clipped}=unique(mapped,40);return {items,complete:!clipped&&['true','1'].includes(res.getAttribute('IncludesLastItemInRange')),omitted:mapped.includes(null)};}
 function roomResults(parser,xml,kind){const isList=kind==='lists';if(!isList&&kind!=='rooms')fail('InvalidResponse');const root=response(parser,xml,isList?'GetRoomLists':'GetRooms'),{c,kind:rc}=readCode(root);if(rc!=='Success'||c!=='NoError')raiseCode(c,root);const bucket=one(root,m,isList?'RoomLists':'Rooms'),inRows=kids(bucket,t,isList?'Address':'Room');if(inRows.length>5000)fail('InvalidResponse');const {items,clipped}=unique(inRows.map(el=>contact(isList?el:one(el,t,'Id'),null)),200);return {items:items.map(x=>({name:x.name,email:x.email})),complete:!clipped};}
 function instant(s){if(typeof s!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString()!==s)fail('PlannerRange');return Date.parse(s);}
 function spec(owner,input){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['start','end','required','optional','resources','rooms','duration','includeOptional'].includes(k)))fail('PlannerRange');const {start,end,duration,includeOptional}=input,a=instant(start),b=instant(end);if(a%STEP||b%STEP||b<=a||b-a>25*3600000||!Number.isInteger(duration)||duration<1||duration>480||duration*60000>b-a||typeof includeOptional!=='boolean')fail('PlannerRange');const people=[{email:addr(owner),role:'Organizer'}],seen=new Set([people[0].email]);for(const [field,role] of [['required','Required'],['optional','Optional'],['resources','Resource']]){if(!Array.isArray(input[field])||input[field].length>=MAX_ROSTER)fail('PlannerLimit');for(const v of input[field]){const e=addr(v);if(seen.has(e))fail('DuplicateAddress');seen.add(e);people.push({email:e,role});}}if(people.length>MAX_ROSTER)fail('PlannerLimit');if(input.rooms!==undefined){if(!Array.isArray(input.rooms)||input.rooms.length>=MAX_ROSTER)fail('PlannerLimit');const roomSet=new Set(input.rooms.map(addr));if(roomSet.size!==input.rooms.length)fail('DuplicateAddress');for(const email of roomSet){const p=people.find(x=>x.email===email&&x.role==='Resource');if(!p)fail('PlannerRange');p.role='Room';}}const day=86400000,ws=Math.floor(a/day)*day,we=Math.ceil(b/day)*day;return {start,end,duration,includeOptional,people,count:(b-a)/STEP,interval:15,wireStart:new Date(ws).toISOString(),wireEnd:new Date(we).toISOString(),wireCount:(we-ws)/STEP,offset:(a-ws)/STEP};}
 // WorkingHours is a response element, not a FreeBusyViewOptions child.
 function availabilityRequest(p,includeWorkingHours=false){const date=s=>s.slice(0,19);return wrap(`<m:GetUserAvailabilityRequest><m:MailboxDataArray>${p.people.map(x=>`<t:MailboxData><t:Email><t:Address>${esc(x.email)}</t:Address></t:Email><t:AttendeeType>${x.role}</t:AttendeeType><t:ExcludeConflicts>false</t:ExcludeConflicts></t:MailboxData>`).join('')}</m:MailboxDataArray><t:FreeBusyViewOptions><t:TimeWindow><t:StartTime>${date(p.wireStart)}</t:StartTime><t:EndTime>${date(p.wireEnd)}</t:EndTime></t:TimeWindow><t:MergedFreeBusyIntervalInMinutes>15</t:MergedFreeBusyIntervalInMinutes><t:RequestedView>${includeWorkingHours===true?'FreeBusyMerged':'MergedOnly'}</t:RequestedView></t:FreeBusyViewOptions></m:GetUserAvailabilityRequest>`);}
 function clip(full,p){return typeof full==='string'&&full.length===p.wireCount&&/^[0-4]+$/.test(full)?full.slice(p.offset,p.offset+p.count):'';}
 const WEEK=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
 function field(node,name,ns=t){const xml=one(node,ns,name);if(xml.children.length)fail('InvalidResponse');return xml.textContent.trim();}
 function zoneRule(node){const Bias=field(node,'Bias'),Time=field(node,'Time'),DayOrder=field(node,'DayOrder'),Month=field(node,'Month'),DayOfWeek=field(node,'DayOfWeek');
  if(!/^-?\d{1,4}$/.test(Bias)||!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(Time)||!/^\d{1,2}$/.test(DayOrder)||+DayOrder>31||!/^\d{1,2}$/.test(Month)||+Month>12||!WEEK.includes(DayOfWeek))fail('InvalidResponse');
  const rule={Bias,Time,DayOrder,Month,DayOfWeek};if(kids(node,t,'Year').length){rule.Year=field(node,'Year');if(!/^\d{4}$/.test(rule.Year))fail('InvalidResponse');}return rule;}
 function workingZone(zone){if(!zone.children.length)return zone.getAttribute('Id')?.trim()||zone.textContent.trim()||null;
  // SerializableTimeZone has rules, not a zone ID. Preserve both rules instead of guessing one from Bias.
  const Bias=field(zone,'Bias');if(!/^-?\d{1,4}$/.test(Bias))return null;
  return JSON.stringify({Bias,StandardTime:zoneRule(one(zone,t,'StandardTime')),DaylightTime:zoneRule(one(zone,t,'DaylightTime'))});}
 function workingHours(view){try{const hours=one(view,t,'WorkingHours'),timeZone=workingZone(one(hours,t,'TimeZone')),
   array=one(hours,t,'WorkingPeriodArray'),periods=kids(array,t,'WorkingPeriod');
  if(!timeZone||!periods.length||periods.length!==array.children.length)return null;
  const clock=min=>`${String(Math.floor(min/60)).padStart(2,'0')}:${String(min%60).padStart(2,'0')}`;
  const result=periods.map(period=>{const days=field(period,'DayOfWeek').split(/\s+/).map(day=>WEEK.indexOf(day)),
    start=field(period,'StartTimeInMinutes'),end=field(period,'EndTimeInMinutes');
   if(days.includes(-1)||new Set(days).size!==days.length||!/^\d{1,4}$/.test(start)||!/^\d{1,4}$/.test(end)||+end>1440||+start>=+end)fail('InvalidResponse');
   return {days,start:clock(+start),end:clock(+end),timeZone};});
  return result.length===1?result[0]:result;
 }catch(e){if(e instanceof Fault&&e.code==='InvalidResponse')return null;throw e;}}
 function availability(parser,xml,p,includeWorkingHours=false){const root=response(parser,xml,'GetUserAvailability'),withHours=includeWorkingHours===true;
  if(withHours&&!kids(root,m,'FreeBusyResponseArray').length)return p.people.map(()=>null);
  const group=one(root,m,'FreeBusyResponseArray'),rs=kids(group,m,'FreeBusyResponse');
  // Without a placeholder there is no way to tell which address lost its row.
  if(rs.length!==p.people.length||group.children.length!==rs.length){if(withHours)return p.people.map(()=>null);fail('AvailabilityIncomplete');}
  return rs.map((r,i)=>{let message,code;
   try{message=one(r,m,'ResponseMessage');code=readCode(message);if(withHours&&!field(message,'ResponseCode',m))return null;}catch(e){if(withHours&&e instanceof Fault&&e.code==='InvalidResponse')return null;throw e;}
   const {c,kind}=code,person=p.people[i];let slots='',reason='',view;
   if(kind!=='Success'||c!=='NoError'){if(c==='ErrorServerBusy')raiseCode(c,message);reason=/^Error[A-Za-z0-9]{1,72}$/.test(c)?c:'NoData';}
   else{const vs=kids(r,m,'FreeBusyView');if(vs.length===1){view=vs[0];const ty=kids(view,t,'FreeBusyViewType'),a=kids(view,t,'MergedFreeBusy');if(ty.length===1&&['MergedOnly','FreeBusyMerged','DetailedMerged'].includes(ty[0].textContent.trim())&&a.length===1&&(!withHours||(!ty[0].children.length&&!a[0].children.length)))slots=clip(a[0].textContent,p);}if(!slots)reason='Incomplete';}
   if(withHours)return slots?{...person,slots,reason,working:workingHours(view)}:null;
   return {...person,slots:slots||'4'.repeat(p.count),reason};});}
 function suggestions(p,rows,now=Date.now()){if(rows.length!==p.people.length||rows.some((r,i)=>r!==null&&(r.email!==p.people[i].email||r.role!==p.people[i].role||r.slots.length!==p.count)))fail('AvailabilityIncomplete');const taken=Math.ceil(p.duration/15),first=Date.parse(p.start),out=[];for(let i=0;i+taken<=p.count;i++){if(first+i*STEP<now)continue;const conflict=p.people.filter((_,j)=>rows[j]===null||/[^0]/.test(rows[j].slots.slice(i,i+taken)));if(conflict.some(r=>r.role!=='Optional'||p.includeOptional))continue;out.push({index:i,start:new Date(first+i*STEP).toISOString(),end:new Date(first+i*STEP+p.duration*60000).toISOString(),optionalConflicts:conflict.map(r=>r.email)});}return out;}
 return {query,resolveRequest,listsRequest,roomsRequest,resolution,roomResults,spec,availabilityRequest,availability,suggestions,clip,step:STEP};
})();
