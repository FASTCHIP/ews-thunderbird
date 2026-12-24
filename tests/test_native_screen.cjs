const fs=require('node:fs'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),os=require('node:os');
const [xpi,expected,out,chrome,hashLib]=process.argv.slice(2);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
assert.equal(hash(fs.readFileSync(xpi)),expected);assert.equal(hash(fs.readFileSync(hashLib)),'ba93f4e2e21d8908a1306d49c0d90056f43d2b1f5eb45ec0a1d0371ea849a050');
// Authoritative offline UI path. Both XPIs are read-only and loaded from disjoint directories.
const previous=process.argv[7]||[path.resolve(__dirname,'../dist/ews-calendar-0.7.1.xpi'),path.resolve(__dirname,'../../dist/ews-calendar-0.7.1.xpi')].find(p=>fs.existsSync(p));
const oldSha='3b4db0ce74e538fa11bf0e6e3cec9e57bf2df0c4ccc49a4b5b992310575f09a2';assert.equal(hash(fs.readFileSync(previous)),oldSha);
const unbox=archive=>JSON.parse(execFileSync('python',['-B','-c',`import json,zipfile,sys
with zipfile.ZipFile(sys.argv[1]) as z:
 assert z.testzip() is None and len(z.namelist())==len(set(z.namelist()))
 print(json.dumps({f:z.read(f).decode() for f in z.namelist() if f.endswith(('.js','.html','.css','.json'))}))`,archive],{maxBuffer:6e6}));
const profile=fs.mkdtempSync(path.join(process.env.TMPDIR,'ews-local-regression-'));
const rootUrl=require('node:url').pathToFileURL(profile+path.sep).href;
const folders=new Map(),localFiles=new Set();let src,baseUrl,scriptNames;
function useArchive(name,archive){
 if(!folders.has(name)){
  const web=path.join(profile,name);fs.mkdirSync(web);
  const data=unbox(archive);
  for(const [member,body] of Object.entries(data)){
   assert.match(member,/^[a-z0-9_.-]+$/i);fs.writeFileSync(path.join(web,member),body,{flag:'wx'});
  }
  folders.set(name,{web,data});
 }
 const {web,data}=folders.get(name);src=data;baseUrl=require('node:url').pathToFileURL(web+path.sep).href;
 scriptNames=Array.from(src['meetings.html'].matchAll(/<script src="([\w-]+\.js)"><\/script>/g),m=>m[1]);
 assert.ok(scriptNames.includes('meetings.js')&&scriptNames.includes('organizer-ui.js'));
 for(const n of ['meetings.html','meetings.css',...scriptNames])localFiles.add(name+'/'+n);
}
function verifyFiles(){for(const {web,data} of folders.values())for(const [n,s] of Object.entries(data))assert.equal(fs.readFileSync(path.join(web,n),'utf8'),s);}
useArchive('candidate',xpi);
const child=spawn(chrome,['--user-data-dir='+profile,'--remote-debugging-pipe','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND','about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe']});
let id=0,buf='',sessionId;const pending=new Map(),events=[];
child.stderr.on('data',x=>{if(x.toString().includes('ERROR'))console.error(x.toString().slice(0,200))});
child.stdio[4].setEncoding('utf8');child.stdio[4].on('data',x=>{buf+=x;let k;while((k=buf.indexOf('\0'))>=0){const e=JSON.parse(buf.slice(0,k));buf=buf.slice(k+1);if(e.id){const [resolve,reject]=pending.get(e.id);pending.delete(e.id);if(e.error)reject(Error(JSON.stringify(e.error)));else resolve(e.result)}else if(e.method==='Runtime.exceptionThrown'||e.method==='Network.requestWillBeSent')events.push(e.method==='Network.requestWillBeSent'?e.params.request.url.startsWith(rootUrl)?'xpi:'+e.params.request.url.slice(rootUrl.length):e.params.request.url.slice(0,64):e.params.exceptionDetails.exception?.description||e.params.exceptionDetails.text)}});
function cmd(method,params={},session=sessionId){return new Promise((ok,no)=>{pending.set(++id,[ok,no]);child.stdio[3].write(JSON.stringify({id,method,params,sessionId:session})+'\0')})}
async function js(expression){const res=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description||res.exceptionDetails.text);return res.result.value}
const timer=setTimeout(()=>{child.kill();process.exitCode=2;console.error('timeout')},150000);
async function press(expr){const pos=await js(`(()=>{const b=${expr};if(!b||b.disabled)throw Error('unavailable:'+document.querySelector('#sharedRoot')?.innerText+' '+document.body.innerText.slice(-650));b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);for(const type of ['mouseMoved','mousePressed','mouseReleased'])await cmd('Input.dispatchMouseEvent',{type,...pos,button:'left',clickCount:1});await js('new Promise(r=>setTimeout(r,60))')}
function setupPlatform(preset,readerKey,version,options){
 const domain=options.office?'corp.example':'example.invalid';
 const mail='a@'+domain,service='https://exchange.'+domain+'/EWS/Exchange.asmx';
 const account={key:'acc',incomingServer:{type:'imap'},defaultIdentity:{key:'identity',email:mail}};
 const fakeCalendar={uri:{spec:readerKey},id:'synthetic',type:'ews-client-reader',mItems:new Map(),startBatch(){},endBatch(){},observers:{notify(){}},getProperty(k){return this[k]},setProperty(k,v){this[k]=v},addObserver(){},removeObserver(){}};
 const manager={registerCalendarProvider(){},getCalendars:()=>[fakeCalendar]},observers=new Map();
 const ExtensionCommon={ExtensionAPI:class{constructor(){this.extension={readJSON:async n=>n==='site.json'?preset:null,id:'ews-calendar@client.local'}}},EventManager:class{constructor({register}){this.register=register}api(){return {addListener:fn=>this.register({async:async(...a)=>fn(...a)})}}}};
 const MailServices={accounts:{accounts:[account]}};
 const cal={manager,getUUID:()=>crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g,()=>Math.floor(16*Math.random()).toString(16)),createDateTime:()=>({})};
 const ExtensionSupport={registerWindowListener(){}};
 const CalEvent=class {setProperty(){} makeImmutable(){} addAttendee(){}};
 const apiModules={cal,MailServices,ExtensionCommon,ExtensionSupport,CalEvent,CalAttendee:class{},ExtensionUtils:{ExtensionError:Error},setTimeout,clearTimeout};
 const ns='extensions.ewsclient.reader.',policies={};
 const prefs={prefIsLocked:k=>Object.hasOwn(policies,k)&&!(options.unlockApproval&&k===ns+'calendarAccess'),getStringPref:(k,f)=>policies[k]??f,addObserver(k,o){observers.set(k,o)},removeObserver(k){observers.delete(k)}};
 const values={endpoint:service,domains:[domain],auth:'system'};policies[ns+'policy']=JSON.stringify(values);
 const entries=['x','y'].map((s,i)=>({id:'folder-'+s,owner:s+'@'+(options.otherTenant?'foreign.example':domain),label:'Отдел '+s.toUpperCase()}));
 const common={version:1,service,reader:mail,generation:4,expires:Date.now()+3600000};
 const policy=(kind,v)=>{const k=ns+kind;if(v)policies[k]=JSON.stringify(v);else delete policies[k];observers.get(k)?.observe?.(null,'nsPref:changed',k)};
 const grant={...common,entries:entries.map(({id,owner})=>({id,owner,read:true})).reverse()};
 policy('directory',{...common,entries});policy('ownership',grant);
 policy('operations',{...common,content:true,series:true});
 const approval={...common,mode:'default-calendar-read-only'};
 if(options.staleApproval)approval.generation--;
 if(options.expiredApproval)approval.expires=Date.now()-1;
 if(options.office&&!options.noApproval)policy('calendarAccess',{version:1,profiles:[approval,...(options.duplicateApproval?[approval]:[])]});
 const cache=new Map(),history=[],cacheRows=[];
 const Services={wm:{getMostRecentWindow:()=>hostWindow,getEnumerator:()=>[]},scriptSecurityManager:{createNullPrincipal:()=>({})},appinfo:{version},vc:{compare:(a,b)=>parseFloat(a)-parseFloat(b)},prefs,io:{offline:true},obs:{addObserver(){},removeObserver(){}}};
 const files={makeDirectory:async()=>{},exists:async p=>cache.has(p),stat:async p=>({size:cache.get(p)?.length||1}),readJSON:async p=>p.endsWith('.sendlog')?JSON.parse(cache.get(p)):{schema:2,owner:readerKey.split('/').pop(),rows:structuredClone(cacheRows),at:Date.now()},write:async(p,b)=>{cache.set(p,new TextDecoder().decode(b));history.push('journal')}};
 const winHash={createInstance(){let data;return {init(){},update(b){data=b},finish(){return String.fromCharCode(...sha256(data))}}}};
 const hostWindow={TextEncoder,TextDecoder,URL,AbortController,DOMParser,btoa:btoa.bind(window),atob:atob.bind(window),fetch:(...args)=>machine.request(...args)};
 Object.assign(window,{ChromeUtils:{importESModule:()=>apiModules},Services,Cu:{Sandbox:()=>({URL})},PathUtils:{profileDir:'offline',join:(...s)=>s.join('/')},IOUtils:files,Ci:{},Cc:{'@mozilla.org/security/hash;1':winHash}});
 const state={cacheRows,cache,history,grant,policy,common,service,mail,readerKey,policies,ns,Services,entries,approval,mapped:[]};
 window.machine=state;
}
function synthetic(){
 const state=window.machine,{history}=state;
 const root='http://schemas.microsoft.com/exchange/services/2006/',s='http://schemas.xmlsoap.org/soap/envelope/';
 const wrap=(op,payload)=>`<s:Envelope xmlns:s="${s}" xmlns:m="${root}messages" xmlns:t="${root}types"><s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${payload}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
 const q=(e,n)=>e.getElementsByTagNameNS('*',n)[0];
 const ok=(op,body)=>new Response(wrap(op,body),{status:200});
 const assert=(b,hint)=>{if(!b)throw Error('transport: '+hint)};
 const x=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 function calendars(op,id){
  const side=id.slice(-1),start=side==='x'?'09:00':'09:30',finish=side==='x'?'10:00':'11:00';
  if(op==='GetFolder')return ok(op,`<m:Folders><t:CalendarFolder><t:FolderId Id="${id}"/><t:FolderClass>IPF.Appointment</t:FolderClass><t:EffectiveRights><t:Read>${state.denied!==id}</t:Read></t:EffectiveRights></t:CalendarFolder></m:Folders>`);
  assert(op==='FindItem','read-only');return ok(op,`<m:RootFolder IncludesLastItemInRange="${!state.incomplete}" TotalItemsInView="1"><t:Items><t:CalendarItem><t:ItemId Id="${side}-entry"/><t:ParentFolderId Id="${id}"/><t:Start>2024-02-29T${start}:00.000Z</t:Start><t:End>2024-02-29T${finish}:00.000Z</t:End><t:IsCancelled>false</t:IsCancelled><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus></t:CalendarItem></t:Items></m:RootFolder>`);
 }
  const files=[{id:'one',name:'План.txt',content:'AQID'},{id:'two',name:'План.txt',content:'BwgJ'}];
  const row={id:'item-1',itemType:'Single',title:'Задача',a:'2030-03-04T10:00:00Z',b:'2030-03-04T11:00:00Z',ck:'v1',dateOnly:false,cancelled:false,organizer:null,guests:[]};
  state.cacheRows.push({...row});state.attachments=files;state.setVersion=v=>{row.ck=v};state.text='До';state.writes=[];state.fmt='Text';
  const fields='<t:FolderId Id="cal"/><t:FolderClass>IPF.Appointment</t:FolderClass>';
  const rights=()=>`<t:EffectiveRights><t:Read>true</t:Read><t:Modify>${!state.noModify}</t:Modify><t:Delete>true</t:Delete></t:EffectiveRights>`;
  const fileInfo=f=>`<t:Name>${x(f.name)}</t:Name><t:ContentType>${f.type||'text/plain'}</t:ContentType>${f.cid?'<t:ContentId>'+x(f.cid)+'</t:ContentId>':''}<t:Size>${atob(f.content).length}</t:Size><t:IsInline>${!!f.inline}</t:IsInline>`;
  const listing=()=>`<t:HasAttachments>${!!files.length}</t:HasAttachments>`+(files.length?`<t:Attachments>${files.map(f=>`<t:FileAttachment><t:AttachmentId Id="${f.id}"/>${fileInfo(f)}</t:FileAttachment>`).join('')}</t:Attachments>`:'');
  const property=(tag,type,data)=>`<t:ExtendedProperty><t:ExtendedFieldURI PropertyTag="${tag}" PropertyType="${type}"/><t:Value>${data}</t:Value></t:ExtendedProperty>`;
  const utf8=s=>btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  function original(body){
   const n=state.format||(state.rich?2:1),tag=n===3?'0x1013':'0x1009';
   const bin=n===3&&state.html?utf8(state.html):state.rtf;
   return (body.includes('0x1016')?property('0x1016','Integer',n):'')+
     (bin&&body.includes(tag)?property(tag,'Binary',bin):'');
  }
  state.seedContent=()=>{
   if(state.format===3&&!state.restore){files.push({id:'in',type:'image/png',cid:'logo@local',inline:true,name:'logo.png',content:'iVBORw0KGgo='});}
  };
  const itemKey=()=>`<t:ItemId Id="${row.id}" ChangeKey="${row.ck}"/>`;
  const who=`<t:Organizer><t:Mailbox><t:EmailAddress>${state.mail}</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Organizer>`;
  const mutation=(op,fn)=>{
   assert([...state.cache].some(([n,v])=>n.endsWith('.sendlog')&&Object.values(JSON.parse(v).entries).some(e=>e.state==='pending')),'missing reservation');
   state.writes.push(op);const res=fn();if(state.drop){state.drop=false;state.lost=true;throw Error('offline: reply lost')}return res;
  };
  // Independent oracle for segmented invitations. No product helpers here:
  // recipients, dates and bytes come from the posted XML, not the plan.
  const scopedDocs=(r,i)=>{
   const start=new Date(Date.parse(r.start)+(i-1)*86400000).toISOString();
   const move=i&&r.moves.find(m=>m.original===start);
   return move?.docs??(r.doc?[r.doc]:[]);
  };
  const linkedFileAction=(op,b)=>{
   const bank=state.split,row=bank.second,move=row?.moves[0],slot='next-slot-1',itemId=q(b,'ParentItemId');
   const post=op!=='GetAttachment';
   if(post){
    const entries=[...state.cache.values()].flatMap(s=>Object.values(JSON.parse(s).entries||{}));
    assert(entries.some(r=>r.phase==='files'&&r.item==='master')&&entries.some(r=>r.item==='next'&&r.operation==='splitPeer'),'file journal before POST');
    assert(move&&bank.first.count===5&&!q(b,'Body')&&!q(b,'CalendarItem')&&!q(b,'EmailAddress')&&!q(b,'OccurrenceItemId'),'file scope');
    const docs=move.docs??=structuredClone(row.doc?[row.doc]:[]);
    if(bank.beforeFile){bank.beforeFile=false;state.lost=true;throw Error('no effect');}
    if(op==='DeleteAttachment'){
     assert(q(b,'AttachmentId').getAttribute('Id')===slot+'.part'+(docs.length-1)&&q(b,'AttachmentIds').children.length===1,'delete inherited last attachment only');
     docs.pop();row.ck='next-v'+(++row.seq);return ok(op,`<m:RootItemId RootItemId="${slot}" RootItemChangeKey="${row.ck}"/>`);
    }
    assert(op==='CreateAttachment'&&itemId.getAttribute('Id')===slot&&itemId.getAttribute('ChangeKey')===row.ck&&q(b,'Attachments').children.length===1,'wrong file owner');
    const node=q(b,'FileAttachment'),file={name:q(node,'Name').textContent,type:q(node,'ContentType').textContent,content:q(node,'Content').textContent};
    assert(!q(node,'AttachmentId')&&q(node,'IsInline').textContent==='false'&&JSON.stringify(file)===JSON.stringify(bank.first.moves[1].docs[docs.length]),'new file bytes or metadata differ');
    const i=docs.push(file)-1;row.ck='next-v'+(++row.seq);
    return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${slot}.part${i}" RootItemId="${slot}" RootItemChangeKey="${row.ck}"/></t:FileAttachment></m:Attachments>`);
   }
   const aid=q(b,'AttachmentId').getAttribute('Id'),[parent,n]=aid.split('.part'),[key,index]=parent.split('-slot-');
   const owner=key==='master'?bank.first:row,f=scopedDocs(owner,Number(index||0))[Number(n)];
   assert(owner.id===key&&f&&parent+'.part'+Number(n)===aid,'missing scoped attachment');
   return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${aid}" RootItemId="${parent}" RootItemChangeKey="${owner.ck}"/>${fileInfo(f)}<t:Content>${f.content}</t:Content></t:FileAttachment></m:Attachments>`);
  };
  const segmentProps=(key,props)=>{
   const docs=props.docs||[],format=props.html?3:props.rtf?2:1;
   const parts=docs.map((f,i)=>`<t:FileAttachment><t:AttachmentId Id="${key}.file${i}"/>${fileInfo(f)}</t:FileAttachment>`).join('');
   const bytes=format===3?property('0x1013','Binary',utf8(props.html)):format===2?property('0x1009','Binary',props.rtf):'';
   return `<t:Body BodyType="Text" IsTruncated="false">${x(props.note)}</t:Body><t:HasAttachments>${docs.some(f=>!f.inline)}</t:HasAttachments>${parts?'<t:Attachments>'+parts+'</t:Attachments>':''}<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Sensitivity>Normal</t:Sensitivity><t:ReminderIsSet>false</t:ReminderIsSet><t:Categories/>${property('0x1016','Integer',format)}${bytes}${rights()}`;
  };
  const segmentPeople=p=>['RequiredAttendees','OptionalAttendees','Resources'].map((tag,i)=>{
   const list=p.seats[i];return !list.length?'':`<t:${tag}>${list.map(email=>`<t:Attendee><t:Mailbox><t:EmailAddress>${x(email)}</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Attendee>`).join('')}</t:${tag}>`;
  }).join('');
  const segmentFile=(op,b)=>{
   const bank=state.split,aid=q(b,'AttachmentId').getAttribute('Id'),[parent,index]=aid.split('.file');
   const [id,n]=parent.split('-slot-'),row=[bank.first,...bank.segments].find(s=>s.id===id);
   const day=n&&new Date(Date.parse(row.start)+(+n-1)*86400000).toISOString();
   const source=n?row.moves.find(m=>m.original===day):row,f=source.docs[+index];
   assert(f&&aid===parent+'.file'+Number(index),'unknown file for segment');
   return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${aid}" RootItemId="${f.wrong?'other':parent}" RootItemChangeKey="${row.ck}"/>${fileInfo(f)}<t:Content>${f.content}</t:Content></t:FileAttachment></m:Attachments>`);
  };
  const segmentedWrite=(op,b,bank)=>{
   const src=bank.first,posts=bank.segments,recipients=el=>['RequiredAttendees','OptionalAttendees','Resources'].map(tag=>Array.from(q(el,tag)?.getElementsByTagNameNS('*','EmailAddress')||[],e=>e.textContent));
   const expected=bank.oracle[posts.length];
   if(op==='UpdateItem'){
    assert(!expected&&q(b,'Updates').children.length===1&&!q(b,'OccurrenceItemId')&&!q(b,'Attachments')&&!q(b,'Body')&&!q(b,'EmailAddress'),'premature or overbroad trim');
    assert(b.getAttribute('ConflictResolution')==='NeverOverwrite'&&b.getAttribute('SendMeetingInvitationsOrCancellations')==='SendToAllAndSaveCopy'&&q(b,'ItemId').getAttribute('Id')==='master'&&q(b,'ItemId').getAttribute('ChangeKey')===src.ck,'wrong original');
    assert(q(b,'FieldURI').getAttribute('FieldURI')==='calendar:Recurrence'&&q(b,'StartDate').textContent==='2030-03-04'&&q(b,'NumberOfOccurrences').textContent==='2','bad source range');
    src.count=2;src.unbounded=false;src.moves=src.moves.filter(m=>m.original.slice(0,10)<'2030-03-06');src.skips=[];src.ck='trimmed';
    if(bank.damagePast)src.moves[0].note='corrupt';
    return ok(op,`<m:Items><t:CalendarItem><t:ItemId Id="master" ChangeKey="${src.ck}"/></t:CalendarItem></m:Items><m:ConflictResults><t:Count>0</t:Count></m:ConflictResults>`);
   }
   assert(op==='CreateItem'&&expected&&q(b,'Items').children.length===1&&b.getAttribute('SendMeetingInvitations')==='SendToAllAndSaveCopy'&&q(b,'FolderId').getAttribute('Id')==='cal','unexpected segment POST');
   const marker=Array.from(b.getElementsByTagNameNS('*','ExtendedProperty')).find(p=>q(p,'ExtendedFieldURI').getAttribute('PropertyName')==='EwsTbMeetingSubmission');
   const key=q(marker,'Value').textContent;assert(/^[a-f0-9]{64}$/.test(key)&&!posts.some(row=>row.marker===key),'duplicate marker');
   const start=q(b,'Start').textContent,end=q(b,'End').textContent,tz=q(b,'StartTimeZone').getAttribute('Id');
   const seats=recipients(b);assert(JSON.stringify(seats)===JSON.stringify(expected.seats)&&b.getElementsByTagNameNS('*','EmailAddress').length===seats.flat().length,'wrong segment audience');
   const repeat=q(b,'Recurrence'),count=repeat?(q(repeat,'NoEndRecurrence')?null:Number(q(repeat,'NumberOfOccurrences').textContent)):1;
   assert(start===expected.start&&end===expected.end&&count===expected.count&&tz===src.zone&&tz===q(b,'EndTimeZone').getAttribute('Id'),'segment range or zone');
   if(repeat)assert(q(repeat,'StartDate').textContent===start.slice(0,10)&&q(q(repeat,'DailyRecurrence'),'Interval').textContent==='1','unexpected recurrence');
   const title=q(b,'Subject').textContent,room=q(b,'Location').textContent;
   assert(title===expected.title&&room===expected.room&&q(b,'LegacyFreeBusyStatus').textContent==='Busy'&&q(b,'Sensitivity').textContent==='Normal','wrong event fields');
   const desc=q(b,'Body'),rich=Array.from(b.getElementsByTagNameNS('*','ExtendedProperty')).find(p=>q(p,'ExtendedFieldURI').getAttribute('PropertyTag')==='0x1009');
   const html=desc?.getAttribute('BodyType')==='HTML'?desc.textContent:undefined,rtf=rich?q(rich,'Value').textContent:undefined;
   assert(html===expected.html&&rtf===expected.rtf&&(rtf?!desc:html||desc.getAttribute('BodyType')==='Text'&&desc.textContent===expected.note),'segment formatting changed');
   const docs=Array.from(q(b,'Attachments')?.children||[],f=>{
    assert(f.localName==='FileAttachment'&&!q(f,'AttachmentId')&&!q(f,'ContentLocation'),'old file identity');
    const file={name:q(f,'Name').textContent,type:q(f,'ContentType').textContent,content:q(f,'Content').textContent};
    if(q(f,'IsInline')?.textContent==='true')Object.assign(file,{inline:true,cid:q(f,'ContentId').textContent});else assert(!q(f,'ContentId'),'stray CID');
    return file;
   });
   assert(JSON.stringify(docs)===JSON.stringify(expected.docs),'wrong segment attachments');
   const id='new'+posts.length,ck='ck-'+id;
   posts.push({id,ck,title,room,start,end,zone:tz,seats,count,unbounded:count===null,single:!repeat,marker:key,moves:[],skips:[],docs,html,rtf,note:html||rtf?expected.note:desc.textContent});
   return ok(op,`<m:Items><t:CalendarItem><t:ItemId Id="${id}" ChangeKey="${ck}"/></t:CalendarItem></m:Items>`);
  };
  state.itemResponse=(op,b,body)=>{
   const k=q(b,'ItemId')?.getAttribute('Id');
   if(op==='GetFolder')return ok(op,`<m:Folders><t:CalendarFolder>${q(b,'FieldURI')?fields+rights():'<t:FolderId Id="cal"/>'}</t:CalendarFolder></m:Folders>`);
   if(op==='GetItem'&&k===row.id){
    const prop=name=>body.includes(`FieldURI="${name}"`);
    const item=prop('calendar:Start')?`<t:ParentFolderId Id="cal"/><t:Subject>Задача</t:Subject>${state.place?'<t:Location>'+x(state.place)+'</t:Location>':''}<t:CalendarItemType>Single</t:CalendarItemType><t:IsMeeting>false</t:IsMeeting><t:IsCancelled>false</t:IsCancelled><t:IsRecurring>false</t:IsRecurring><t:IsAllDayEvent>false</t:IsAllDayEvent><t:Start>${row.a}</t:Start><t:End>${row.b}</t:End>${who}`:'';
    const text=prop('item:Body')?`<t:Body BodyType="${q(b,'BodyType')?.textContent==='Best'?state.fmt:'Text'}" IsTruncated="false">${x(state.text)}</t:Body>`:'';
    const native=original(body);
    return ok(op,`<m:Items><t:CalendarItem>${itemKey()}${item}${text}${prop('item:EffectiveRights')?rights():''}${prop('item:HasAttachments')?listing():''}${native}</t:CalendarItem></m:Items>`);
   }
   if(state.split?.linkFiles&&['GetAttachment','DeleteAttachment','CreateAttachment'].includes(op))return op==='GetAttachment'?linkedFileAction(op,b):mutation(op,()=>linkedFileAction(op,b));
   if(op==='GetAttachment'&&state.split?.segments)return segmentFile(op,b);
   if(op==='GetAttachment'&&state.split){
    const aid=q(b,'AttachmentId').getAttribute('Id');assert(aid.endsWith('.doc'),'series file ID');
    const parent=aid.slice(0,-4),s=[state.split.first,state.split.second].find(s=>s&&(parent===s.id||parent.startsWith(s.id+'-slot-')));
    assert(s?.doc,'unknown series file');
    return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${aid}" RootItemId="${s.doc.wrong?'different':parent}" RootItemChangeKey="${s.ck}"/>${fileInfo(s.doc)}<t:Content>${s.doc.content}</t:Content></t:FileAttachment></m:Attachments>`);
   }
   if(op==='GetAttachment'){
    const f=files.find(g=>g.id===q(b,'AttachmentId').getAttribute('Id'));assert(f,'unknown file');
    return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${f.id}" RootItemId="${row.id}" RootItemChangeKey="${row.ck}"/>${fileInfo(f)}<t:Content>${f.content}</t:Content></t:FileAttachment></m:Attachments>`);
   }
   if(op==='CreateAttachment'||op==='DeleteAttachment'||op==='UpdateItem'&&k===row.id)return mutation(op,()=>{
    const next='v'+(Number(row.ck.slice(1))+1);
    if(op!=='UpdateItem')assert(!q(b,'Body')&&!q(b,'ExtendedProperty')&&!q(b,'CalendarItem'),'file write touched description');
    if(state.corrupt==='inline')files.find(f=>f.inline).content='iVBORw0KGgs=';
    if(state.corrupt==='html')state.html=state.html.replace('strong','em');
    if(state.corrupt==='rtf')state.rtf=state.rtf.slice(0,-4)+'QUJD';
    if(op==='CreateAttachment'){
     assert(q(b,'ParentItemId').getAttribute('Id')===row.id&&q(b,'ParentItemId').getAttribute('ChangeKey')===row.ck,'incorrect add key');
     assert(q(b,'FileAttachment')&&q(b,'ContentType').textContent==='text/plain','wrong file metadata');
     const f={id:'file'+next,name:q(b,'Name').textContent,content:q(b,'Content').textContent};files.push(f);row.ck=next;
     return ok(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${f.id}" RootItemId="${row.id}" RootItemChangeKey="${next}"/></t:FileAttachment></m:Attachments>`);
    }
    if(op==='DeleteAttachment'){
     const index=files.findIndex(f=>f.id===q(b,'AttachmentId').getAttribute('Id'));assert(index>=0&&!files[index].inline,'wrong file');files.splice(index,1);row.ck=next;
     return ok(op,`<m:RootItemId RootItemId="${row.id}" RootItemChangeKey="${next}"/>`);
    }
    assert(b.getAttribute('ConflictResolution')==='NeverOverwrite'&&b.getAttribute('SendMeetingInvitationsOrCancellations')==='SendToNone','unsafe update');
    if(state.format===2){
     assert(q(b,'ItemId').getAttribute('ChangeKey')===row.ck&&q(b,'Updates').children.length===1&&!q(b,'Body')&&!q(b,'Attachments'),'RTF only');
     const props=Array.from(b.getElementsByTagNameNS('*','ExtendedFieldURI'));
     assert(props.length===2&&props.every(p=>p.getAttribute('PropertyTag')==='0x1009'&&p.getAttribute('PropertyType')==='Binary'),'RTF property kind');
     const binary=q(q(b,'ExtendedProperty'),'Value').textContent;
     assert(state.rtfGoal&&binary===state.rtfGoal,'RTF changed unrelated bytes');
     state.rtf=state.alterFormat?state.rtf:binary;state.text=state.plainGoal;row.ck=next;
     return ok(op,`<m:Items><t:CalendarItem>${itemKey()}</t:CalendarItem></m:Items>`);
    }
    if(q(b,'FieldURI').getAttribute('FieldURI')==='calendar:Location'){
     assert(q(b,'ItemId').getAttribute('ChangeKey')===row.ck&&q(b,'Location').textContent==='Кабинет 7','location only');
     state.place=q(b,'Location').textContent;row.ck=next;return ok(op,`<m:Items><t:CalendarItem>${itemKey()}</t:CalendarItem></m:Items>`);
    }
    if(state.format===3){
     assert(q(b,'ItemId').getAttribute('ChangeKey')===row.ck&&q(b,'Body').getAttribute('BodyType')==='HTML'&&q(b,'FieldURI').getAttribute('FieldURI')==='item:Body'&&q(b,'Updates').children.length===1,'HTML only');
     assert(q(b,'Body').textContent===(state.htmlGoal||state.html.replace('До','А &amp; &lt;Б&gt;')),'HTML should preserve every other byte');
     state.html=q(b,'Body').textContent;state.text=state.plainGoal||state.text.replace('До','А & <Б>');row.ck=next;
     return ok(op,`<m:Items><t:CalendarItem>${itemKey()}</t:CalendarItem></m:Items>`);
    }
    assert(q(b,'ItemId').getAttribute('ChangeKey')===row.ck&&q(b,'Body').getAttribute('BodyType')==='Text'&&q(b,'FieldURI').getAttribute('FieldURI')==='item:Body','only body');
    state.text=q(b,'Body').textContent;row.ck=next;return ok(op,`<m:Items><t:CalendarItem>${itemKey()}</t:CalendarItem></m:Items>`);
   });
   if(op==='CreateItem'&&q(b,'AbsoluteYearlyRecurrence'))return mutation(op,()=>{
    const rule=q(b,'AbsoluteYearlyRecurrence'),event=q(b,'CalendarItem');
    assert(b.getAttribute('SendMeetingInvitations')==='SendToNone'&&!q(b,'RequiredAttendees')&&!q(b,'OptionalAttendees')&&!q(b,'Resources'),'personal audience');
    assert(q(rule,'Month').textContent==='February'&&q(rule,'DayOfMonth').textContent==='29'&&!q(rule,'Interval'),'native annual rule');
    assert(q(b,'StartDate').textContent==='2028-02-29','series start');
    const fields=['Subject','Start','End','Location','ReminderIsSet','ReminderMinutesBeforeStart','LegacyFreeBusyStatus','Sensitivity','IsAllDayEvent','Recurrence'];
    state.annual=Array.from(event.children).filter(el=>fields.includes(el.localName)).map(el=>new XMLSerializer().serializeToString(el)).join('');
    return ok(op,'<m:Items><t:CalendarItem><t:ItemId Id="leap" ChangeKey="n1"/></t:CalendarItem></m:Items>');
   });
   if(op==='GetItem'&&k==='leap'&&state.annual){
    const row=state.differentRule?state.annual.replace('>February<','>March<'):state.annual;
    return ok(op,`<m:Items><t:CalendarItem><t:ItemId Id="leap" ChangeKey="n1"/><t:ParentFolderId Id="cal"/><t:CalendarItemType>RecurringMaster</t:CalendarItemType><t:IsMeeting>false</t:IsMeeting><t:IsCancelled>false</t:IsCancelled><t:Categories/>${row}</t:CalendarItem></m:Items>`);
   }
   if(state.annual&&op==='FindItem')return ok(op,`<m:RootFolder IncludesLastItemInRange="true" TotalItemsInView="0"><t:Items/></m:RootFolder>`);
   if(state.seriesRequest)return state.seriesRequest(op,b,body);
   throw Error('unexpected operation '+op);
  };
  const masterRow={id:'master',itemType:'RecurringMaster',title:'Планёрка',a:'2030-03-04T10:00:00Z',b:'2030-03-04T11:00:00Z',ck:'m1',dateOnly:false,cancelled:false,organizer:{address:state.mail},guests:[{address:'guest@example.invalid',role:'REQ-PARTICIPANT'}]};
  state.cacheRows.push(masterRow);state.limit=5;state.people='guest@example.invalid';
  // A stateful pair of independent masters. Only the fixture sees this store.
  // Membership of a move is determined by the ORIGINAL slot, not its new day.
  const splitRequest=(op,b,body)=>{
   const bank=state.split,all=[bank.first,bank.second,...(bank.segments||[])].filter(Boolean);
   const key=q(b,'ItemId')?.getAttribute('Id'),occ=q(b,'OccurrenceItemId');
   const mid=occ?.getAttribute('RecurringMasterId')||key;
   const row=all.find(s=>mid===s.id||mid?.startsWith(s.id+'-slot-'));
   const stamp=s=>`<t:ItemId Id="${s.id}" ChangeKey="${s.ck}"/>`;
   const day=(s,i)=>new Date(Date.parse(s.start)+(i-1)*86400000).toISOString();
   const plus=s=>new Date(Date.parse(s)+3600000).toISOString();
   const okItem=text=>ok(op,`<m:Items><t:CalendarItem>${text}</t:CalendarItem></m:Items>`);
   const rev=s=>{s.ck=s.id+'-v'+(++s.seq);return s.ck;};
   const move=(s,i)=>s.moves.find(v=>v.original===day(s,i));
   const people=s=>`<t:${s.optional?'Optional':'Required'}Attendees><t:Attendee><t:Mailbox><t:EmailAddress>${s.person}</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Attendee></t:${s.optional?'Optional':'Required'}Attendees><t:Resources><t:Attendee><t:Mailbox><t:EmailAddress>room@example.invalid</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Attendee></t:Resources>`;
   if(op==='FindItem'){
    const prop=q(b,'ExtendedFieldURI'),signature=q(b,'Constant').getAttribute('Value');
    assert(q(b,'FolderId').getAttribute('Id')==='cal'&&prop.getAttribute('PropertyName')==='EwsTbMeetingSubmission'&&/^[a-f0-9]{64}$/.test(signature),'marker only');
    let rows=all.filter(s=>s.marker===signature);
    if(bank.duplicate&&rows.length)rows.push({...rows[0],id:'lookalike'});
    return ok(op,`<m:RootFolder TotalItemsInView="${rows.length}" IncludesLastItemInRange="true"><t:Items>${rows.map(s=>`<t:CalendarItem>${stamp(s)}</t:CalendarItem>`).join('')}</t:Items></m:RootFolder>`);
   }
   if(op==='GetItem'&&row){
    const i=occ?Number(occ.getAttribute('InstanceIndex')):key===row.id?0:Number(key.split('-slot-').pop());
    if(occ)assert(i>=1&&(row.unbounded||i<=row.count)&&occ.getAttribute('ChangeKey')===row.ck,'incorrect occurrence selection');
    const changed=i&&move(row,i),original=i&&day(row,i),start=changed?.start||original||row.start,end=changed?.end||row.end||plus(start);
    const t=row.single?'Single':i?(changed?'Exception':'Occurrence'):'RecurringMaster',id=i?row.id+'-slot-'+i:row.id;
    const intro=stamp({id,ck:row.ck})+'<t:ParentFolderId Id="cal"/>';
    if(body.includes('item:Body')){
     assert(body.includes('0x1016')&&body.includes('item:HasAttachments'),'need precise copy evidence');
     if(bank.segments)return okItem(intro+segmentProps(id,changed||row));
     const native=changed?.html?property('0x1013','Binary',utf8(changed.html)):changed?.rtf?property('0x1009','Binary',changed.rtf):'';
     const tag=native?(changed.html?3:2):1;
     if(bank.linkFiles){
      const docs=scopedDocs(row,i),info=docs.map((f,n)=>`<t:FileAttachment><t:AttachmentId Id="${id}.part${n}"/>${fileInfo(f)}</t:FileAttachment>`).join('');
      const fields=info?'<t:Attachments>'+info+'</t:Attachments>':'';
      return okItem(`${intro}<t:Body BodyType="Text" IsTruncated="false">${x(changed?.note??row.note)}</t:Body><t:HasAttachments>${!!docs.length}</t:HasAttachments>${fields}<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Sensitivity>Normal</t:Sensitivity><t:ReminderIsSet>false</t:ReminderIsSet><t:Categories/>${property('0x1016','Integer',tag)}${native}${rights()}`);
     }
     return okItem(`${intro}<t:Body BodyType="Text" IsTruncated="false">${x(changed?.note??row.note)}</t:Body><t:HasAttachments>${!!row.files||!!row.doc}</t:HasAttachments>${row.doc?`<t:Attachments><t:FileAttachment><t:AttachmentId Id="${id}.doc"/>${fileInfo(row.doc)}</t:FileAttachment></t:Attachments>`:''}<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Sensitivity>Normal</t:Sensitivity><t:ReminderIsSet>false</t:ReminderIsSet><t:Categories/>${property('0x1016','Integer',tag)}${body.includes('0x1009')?native:''}${rights()}`);
    }
    const rec=`<t:Recurrence><t:DailyRecurrence><t:Interval>1</t:Interval></t:DailyRecurrence>${row.unbounded?`<t:NoEndRecurrence><t:StartDate>${row.start.slice(0,10)}</t:StartDate></t:NoEndRecurrence>`:`<t:NumberedRecurrence><t:StartDate>${row.start.slice(0,10)}</t:StartDate><t:NumberOfOccurrences>${row.count}</t:NumberOfOccurrences></t:NumberedRecurrence>`}</t:Recurrence><t:ModifiedOccurrences>${row.moves.map(v=>`<t:Occurrence><t:OriginalStart>${v.original}</t:OriginalStart><t:Start>${v.start}</t:Start><t:End>${v.end}</t:End></t:Occurrence>`).join('')}</t:ModifiedOccurrences>${row.missing?'':`<t:DeletedOccurrences>${row.skips.map(v=>`<t:DeletedOccurrence><t:Start>${v}</t:Start></t:DeletedOccurrence>`).join('')}</t:DeletedOccurrences>`}`;
    const related=row.single?'':i?`<t:SeriesId Id="${row.id}"/><t:RecurrenceId>${original}</t:RecurrenceId>`:rec;
    const data=body.includes('calendar:Recurrence')?`${related}<t:StartTimeZone Id="${row.zone}"/><t:EndTimeZone Id="${row.zone}"/>`:`<t:MyResponseType>Organizer</t:MyResponseType><t:MeetingRequestWasSent>true</t:MeetingRequestWasSent><t:ResponseObjects><t:CancelCalendarItem/></t:ResponseObjects>${rights()}`;
    const roster=i&&row.foreign?{person:'other@example.invalid'}:{...row,optional:!!changed?.optional};
    const notice=bank.linkFiles&&i===1&&row.stamp&&body.includes('EwsTbOrganizerChange')?`<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbOrganizerChange" PropertyType="String"/><t:Value>${row.stamp}</t:Value></t:ExtendedProperty>`:'';
    return okItem(`${intro}<t:UID>uid-${row.alias||row.id}</t:UID><t:Subject>${x(changed?.title??row.title)}</t:Subject><t:Location>${x(changed?.room??row.room)}</t:Location><t:Start>${start}</t:Start><t:End>${end}</t:End><t:CalendarItemType>${t}</t:CalendarItemType><t:IsMeeting>true</t:IsMeeting><t:IsAllDayEvent>false</t:IsAllDayEvent><t:IsRecurring>${!row.single}</t:IsRecurring><t:IsCancelled>false</t:IsCancelled>${who}${bank.segments?segmentPeople(changed||row):people(roster)}${data}${notice}`);
   }
   return mutation(op,()=>{
    const records=Array.from(state.cache.values()).flatMap(v=>Object.values(JSON.parse(v).entries||{}));
    assert(records.some(e=>e.item==='master'&&e.operation==='split'&&e.state==='pending'&&e.phase!=='ready'),'missing durable split intent');
    if(bank.beforeLoss){bank.beforeLoss=false;state.lost=true;throw Error('no effect');}
    if(bank.segments)return segmentedWrite(op,b,bank);
    if(op==='CreateItem'){
     assert(!bank.second&&q(b,'FolderId').getAttribute('Id')==='cal'&&b.getAttribute('SendMeetingInvitations')==='SendToAllAndSaveCopy','duplicate or unannounced creation');
     const marker=q(b,'ExtendedProperty'),source=bank.first;
     assert(q(marker,'ExtendedFieldURI').getAttribute('PropertyName')==='EwsTbMeetingSubmission','marker');
     assert(q(b,'StartDate').textContent==='2030-03-06'&&q(b,'Interval').textContent==='1'&&(source.unbounded?!!q(b,'NoEndRecurrence')&&!q(b,'NumberOfOccurrences'):q(b,'NumberOfOccurrences').textContent==='3'&&!q(b,'NoEndRecurrence')),'wrong future range');
     assert(q(b,'Start').textContent==='2030-03-06T10:00:00.000Z'&&q(b,'End').textContent==='2030-03-06T11:00:00.000Z','wrong first instant');
     assert(q(b,'StartTimeZone').getAttribute('Id')===source.zone&&q(b,'EndTimeZone').getAttribute('Id')===source.zone,'changed zone');
     assert(q(q(b,'RequiredAttendees'),'EmailAddress').textContent===source.person&&q(q(b,'Resources'),'EmailAddress').textContent==='room@example.invalid'&&b.getElementsByTagNameNS('*','EmailAddress').length===2,'wrong audience');
     assert(q(b,'Body').textContent===source.note&&q(b,'Location').textContent===source.room&&q(b,'Subject').textContent==='План & контроль','wrong copied fields');
     bank.second={id:'next',seq:1,ck:'next-v1',start:q(b,'Start').textContent,unbounded:!!q(b,'NoEndRecurrence'),count:q(b,'NumberOfOccurrences')?Number(q(b,'NumberOfOccurrences').textContent):null,room:q(b,'Location').textContent,note:q(b,'Body').textContent,title:q(b,'Subject').textContent,person:source.person,zone:source.zone,marker:q(marker,'Value').textContent,moves:[],skips:[]};
     if(source.doc){
      const file=q(b,'FileAttachment');assert(file&&q(b,'Attachments').children.length===1&&!q(file,'AttachmentId'),'file missing or reused');
      bank.second.doc={name:q(file,'Name').textContent,type:q(file,'ContentType').textContent,content:q(file,'Content').textContent};
      assert(JSON.stringify(bank.second.doc)===JSON.stringify(source.doc),'file not identical');
     }else assert(!q(b,'Attachments'),'unexpected file');
     return okItem(stamp(bank.second));
    }
    if(occ){
     const index=Number(occ.getAttribute('InstanceIndex'));
     assert(row===bank.second&&occ.getAttribute('ChangeKey')===row.ck&&bank.first.count===5,'wrong master or stale occurrence');
     const original=day(row,index);
     if(op==='DeleteItem'){
      assert(index===(bank.first.skips[0]==='2030-03-29T10:00:00.000Z'?24:2)&&original===bank.first.skips[0]&&!row.skips.length&&b.getAttribute('SendMeetingCancellations')==='SendToAllAndSaveCopy','wrong skip');
      row.skips.push(original);rev(row);return ok(op,'');
     }
     if(bank.linkFiles&&row.moves.length){
      const prop=q(b,'ExtendedProperty'),field=q(prop,'ExtendedFieldURI'),mark=q(prop,'Value').textContent;
      assert(op==='UpdateItem'&&index===1&&q(b,'Updates').children.length===2&&q(b,'Subject').textContent===row.title&&!q(b,'EmailAddress')&&!q(b,'Attachments')&&!q(b,'Body')&&field.getAttribute('PropertyName')==='EwsTbOrganizerChange'&&/^[a-f0-9]{64}$/.test(mark),'wrong notification');
      assert(!bank.notices&&JSON.stringify(row.moves[0].docs)===JSON.stringify(bank.first.moves[1].docs)&&b.getAttribute('SendMeetingInvitationsOrCancellations')==='SendToAllAndSaveCopy'&&b.getAttribute('ConflictResolution')==='NeverOverwrite','wrong linked set');
      bank.notices=1;row.stamp=mark;rev(row);
      return okItem(stamp({id:'next-slot-1',ck:row.ck})+`<t:SeriesId Id="next"/><t:RecurrenceId>${original}</t:RecurrenceId>`);
     }
     assert(op==='UpdateItem'&&b.getAttribute('SendMeetingInvitationsOrCancellations')===(bank.linkFiles?'SendToNone':'SendToAllAndSaveCopy')&&b.getAttribute('ConflictResolution')==='NeverOverwrite'&&index===1&&!row.moves.length,'wrong slot');
     const move={original,start:q(b,'Start').textContent,end:q(b,'End').textContent};
     assert(move.start==='2030-03-05T16:00:00.000Z'&&move.end==='2030-03-05T17:00:00.000Z','moved to wrong time');
     const source=bank.first.moves.find(v=>v.original===original);
     if(source?.html||source?.rtf){
      assert(q(b,'Updates').children.length===3&&!q(b,'Attachments')&&!q(b,'EmailAddress'),'linked should change bounds and body only');
      if(source.html){
       assert(q(b,'Body').getAttribute('BodyType')==='HTML'&&q(b,'Body').textContent===source.html&&!q(b,'ExtendedProperty'),'preserve HTML bytes');
       Object.assign(move,{note:source.note,html:q(b,'Body').textContent});
      }else{
       const props=Array.from(b.getElementsByTagNameNS('*','ExtendedFieldURI'));
       assert(props.length===2&&props.every(p=>p.getAttribute('PropertyTag')==='0x1009'&&p.getAttribute('PropertyType')==='Binary')&&!q(b,'Body'),'RTF only');
       const rtf=q(q(b,'ExtendedProperty'),'Value').textContent;assert(rtf===source.rtf,'preserve native exception bytes');Object.assign(move,{note:source.note,rtf});
      }
     }
     if(source?.optional){
      assert(q(b,'Body').getAttribute('BodyType')==='Text'&&q(b,'DeleteItemField')&&q(q(b,'DeleteItemField'),'FieldURI').getAttribute('FieldURI')==='calendar:RequiredAttendees','unexpected role patch');
      assert(q(q(b,'OptionalAttendees'),'EmailAddress').textContent===row.person&&!q(b,'Resources')&&!q(b,'Attachments'),'unexpected recipients');
      Object.assign(move,{note:q(b,'Body').textContent,title:q(b,'Subject').textContent,room:q(b,'Location').textContent,optional:true});
      assert(JSON.stringify(move)===JSON.stringify(source),'lost per-occurrence changes');
     }
     row.moves.push(move);rev(row);return okItem(stamp({id:'next-slot-1',ck:row.ck})+`<t:SeriesId Id="next"/><t:RecurrenceId>${original}</t:RecurrenceId>`);
    }
    assert(row===bank.first&&bank.second&&op==='UpdateItem'&&q(b,'ItemId').getAttribute('ChangeKey')===row.ck&&b.getAttribute('ConflictResolution')==='NeverOverwrite','unsafe truncation');
    assert(b.getAttribute('SendMeetingInvitationsOrCancellations')==='SendToAllAndSaveCopy'&&q(b,'Updates').children.length===1&&q(b,'FieldURI').getAttribute('FieldURI')==='calendar:Recurrence'&&q(b,'StartDate').textContent==='2030-03-04'&&q(b,'NumberOfOccurrences').textContent==='2','wrong past range');
    assert(row.moves.filter(v=>v.original>=bank.second.start).length===bank.second.moves.length&&row.skips.filter(v=>v>=bank.second.start).length===bank.second.skips.length,'truncation before copying exceptions');
    row.count=2;row.unbounded=false;row.moves=row.moves.filter(v=>v.original<bank.second.start);row.skips=row.skips.filter(v=>v<bank.second.start);rev(row);
    if(bank.changePast)row.moves=[];
    return ok(op,`<m:Items><t:CalendarItem>${stamp(row)}</t:CalendarItem></m:Items><m:ConflictResults><t:Count>0</t:Count></m:ConflictResults>`);
   });
  };
  state.seriesRequest=(op,b,body)=>{
   if(state.split)return splitRequest(op,b,body);
   if(op==='GetItem'&&q(b,'ItemId').getAttribute('Id')==='master'){
    const guest=`<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>${state.people}</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Attendee></t:RequiredAttendees>`;
    const rule=`<t:Recurrence><t:DailyRecurrence><t:Interval>1</t:Interval></t:DailyRecurrence><t:NumberedRecurrence><t:StartDate>2030-03-04</t:StartDate><t:NumberOfOccurrences>${state.limit}</t:NumberOfOccurrences></t:NumberedRecurrence></t:Recurrence><t:ModifiedOccurrences/>${state.missing?'':'<t:DeletedOccurrences/>'}<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/>`;
    const org=`<t:MyResponseType>Organizer</t:MyResponseType><t:MeetingRequestWasSent>true</t:MeetingRequestWasSent><t:ResponseObjects><t:CancelCalendarItem/></t:ResponseObjects>${rights()}`;
    return ok(op,`<m:Items><t:CalendarItem><t:ItemId Id="master" ChangeKey="${masterRow.ck}"/><t:ParentFolderId Id="cal"/><t:UID>test-series</t:UID><t:Subject>Планёрка</t:Subject><t:Location>Комната</t:Location><t:Start>${masterRow.a}</t:Start><t:End>${masterRow.b}</t:End><t:CalendarItemType>RecurringMaster</t:CalendarItemType><t:IsMeeting>true</t:IsMeeting><t:IsAllDayEvent>false</t:IsAllDayEvent><t:IsRecurring>true</t:IsRecurring><t:IsCancelled>${masterRow.cancelled}</t:IsCancelled>${who}${guest}${body.includes('calendar:Recurrence')?rule:org}</t:CalendarItem></m:Items>`);
   }
   if(op==='CreateItem'&&q(b,'CancelCalendarItem'))return mutation(op,()=>{
    assert(q(b,'ReferenceItemId').getAttribute('Id')==='master'&&q(b,'ReferenceItemId').getAttribute('ChangeKey')===masterRow.ck&&b.getAttribute('MessageDisposition')==='SendAndSaveCopy','cancel scope');
    masterRow.cancelled=true;masterRow.ck='m2';return ok(op,'<m:Items><t:CancelCalendarItem/></m:Items>');
   });
   if(op==='UpdateItem'&&q(b,'ItemId').getAttribute('Id')==='master')return mutation(op,()=>{
    assert(q(b,'ItemId').getAttribute('ChangeKey')===masterRow.ck&&b.getAttribute('ConflictResolution')==='NeverOverwrite'&&b.getAttribute('SendMeetingInvitationsOrCancellations')==='SendToAllAndSaveCopy','master revision');
    assert(q(b,'FieldURI').getAttribute('FieldURI')==='calendar:Recurrence'&&q(b,'Interval').textContent==='1'&&q(b,'StartDate').textContent==='2030-03-04','range only');
    state.limit=Number(q(b,'NumberOfOccurrences').textContent);masterRow.ck='m2';
    return ok(op,'<m:Items><t:CalendarItem><t:ItemId Id="master" ChangeKey="m2"/></t:CalendarItem></m:Items><m:ConflictResults><t:Count>0</t:Count></m:ConflictResults>');
   });
   throw Error('unexpected series command '+op);
  };
 // Synthetic store only; body of the real HTTP POST is parsed, never supplied by a page mock.
 state.request=async(url,config)=>{
  try{
   assert(url===state.service&&config.method==='POST'&&config.redirect==='error','endpoint');
   const xml=new DOMParser().parseFromString(config.body,'application/xml'),body=q(xml,'Body')?.firstElementChild,op=body?.localName;
   assert(body?.namespaceURI===root+'messages'&&config.headers.SOAPAction==='"'+root+'messages/'+op+'"','envelope');
   const id=q(body,'FolderId')?.getAttribute('Id');history.push(op);
   if(state.office&&op==='GetFolder'&&q(body,'DistinguishedFolderId')&&
      (q(body,'FieldURI')||!['',state.mail].includes(q(body,'EmailAddress')?.textContent||''))){
    const folder=q(body,'DistinguishedFolderId'),who=q(folder,'EmailAddress')?.textContent||'primary';
    assert(folder.getAttribute('Id')==='calendar'&&!id&&config.body.includes('folder:EffectiveRights')&&config.body.includes('folder:FolderClass'),'only the default calendar with explicit rights');
    const names=['primary',state.mail,'x@corp.example','y@corp.example'];assert(names.includes(who),'unlisted account');
    state.mapped.push(who);const step=state.mapped.length;
    if(step===state.holdOwner)await new Promise(r=>state.resume=r);
    const actual=who==='primary'||who===state.mail?'cal':who==='x@corp.example'?'folder-x':'folder-y';
    const resolved=step===state.aliasAt?'unexpected-id':actual;
    return ok(op,`<m:Folders><t:CalendarFolder><t:FolderId Id="${resolved}"/><t:FolderClass>${state.classAt===step?'IPF.Note':'IPF.Appointment'}</t:FolderClass><t:EffectiveRights><t:Read>${state.deniedAt!==step}</t:Read></t:EffectiveRights></t:CalendarFolder></m:Folders>`);
   }
   if(state.office&&id){
    assert(op==='FindItem'&&id==='folder-'+state.mapped.at(-1)[0]&&q(body,'CalendarView'),'wrong or unbound folder');
    const fields=Array.from(body.getElementsByTagNameNS('*','FieldURI'),n=>n.getAttribute('FieldURI')).sort();
    assert(fields.join(',')===['item:ParentFolderId','calendar:Start','calendar:End','calendar:IsCancelled','calendar:LegacyFreeBusyStatus'].sort().join(','),'unexpected private fields');
   }
   if(['folder-x','folder-y'].includes(id)){
    assert(!config.body.includes('item:Subject')&&!config.body.includes('item:Body'),'privacy');
    const response=calendars(op,id);
    if(state.delay){state.delay=false;await new Promise(r=>state.resume=r);}
    if(state.withdraw){state.withdraw=false;state.policy('ownership',null)}
    return response;
   }
   if(state.holdRead&&op==='GetFolder'){state.holdRead=false;await new Promise(r=>state.resumeRead=r);}
   return state.itemResponse(op,body,config.body);
  }catch(e){if(!state.lost)state.error=String(e.stack);throw e;}
 };
}
const school='https://exchange.example.invalid/EWS/Exchange.asmx',readerKey='ews-reader://mailbox/'+hash(school+'\na@example.invalid');
const check=async expression=>{if(!await js(expression))throw Error('check failed: '+expression)};
const clickId=id=>press(`document.getElementById('${id}')`);
async function waitFor(expr){for(let i=0;i<80;i++){if(await js(expr))return;await new Promise(r=>setTimeout(r,25))}throw Error('waiting: '+expr)}
const btn=(label,scope='body')=>`[...document.querySelectorAll('${scope} button')].find(e=>e.textContent===${JSON.stringify(label)}&&!e.disabled&&e.getClientRects().length)`;
const fire=(id,val)=>js(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.value=${JSON.stringify(val)};for(const k of ['input','change'])e.dispatchEvent(new Event(k,{bubbles:true}))})()`);
const records=[];const record=async step=>{const state=await js(`({ops:machine.history.splice(0),error:machine.error})`);assert.equal(state.error,undefined);records.push({step,ops:state.ops});console.log(step,state.ops.join(' '));return state.ops};
async function tab(version='162.0',options={}){
 const domain=options.office?'corp.example':'example.invalid';
 const readerKey='ews-reader://mailbox/'+hash('https://exchange.'+domain+'/EWS/Exchange.asmx\na@'+domain);
 const {targetId}=await cmd('Target.createTarget',{url:'about:blank'});sessionId=(await cmd('Target.attachToTarget',{targetId,flatten:true})).sessionId;
 for(const domain of ['Page','Runtime','Network'])await cmd(domain+'.enable');
 await cmd('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
 await cmd('Emulation.setDeviceMetricsOverride',{width:1060,height:950,mobile:false,deviceScaleFactor:1});
 // Load real files by their original relative URLs. Only the Thunderbird host
 // and in-memory SOAP responses live outside the byte-identical package.
 const boot=`if(window!==window.top){
 window.extensionParent=parent.extensionParent;
 window.browser={ewsReader:extensionParent.getAPI({callOnClose(c){addEventListener('pagehide',()=>c.close(),{once:true})}}).ewsReader};
 }else{
${fs.readFileSync(hashLib,'utf8')}
 ;(${setupPlatform})(${src['site.json']},${JSON.stringify(readerKey)},${JSON.stringify(version)},${JSON.stringify(options)});
 (${synthetic})();Object.assign(machine,${JSON.stringify(options)});machine.seedContent();
 if(machine.disablePolicy){for(const n of ['directory','ownership','operations'])machine.policy(n,null)}
 if(machine.splitLog)for(const [k,v] of machine.splitLog)machine.cache.set(k,v);
 if(machine.restoreSeries){const f=machine.restoreSeries;Object.assign(machine.cacheRows[1],{ck:'m2',cancelled:f.cancelled});machine.limit=f.limit;for(const [k,v] of f.log)machine.cache.set(k,v);}
 if(machine.restore){const f=machine.restore;machine.attachments.splice(0,machine.attachments.length,...f.attachments);machine.text=f.text;for(const [k,v] of f.log)machine.cache.set(k,v);machine.cacheRows[0].ck='v2';machine.setVersion('v2');}
 window.extensionParent=(()=>{const scope={};(function(){\n${src['api.js']}\n}).call(scope);return new scope.ewsReader()})();
 window.browser={ewsReader:extensionParent.getAPI({callOnClose(c){machine.close=c}}).ewsReader};
 browser.ewsReader.start().then(()=>{machine.Services.io.offline=false});
}`;
 await cmd('Page.addScriptToEvaluateOnNewDocument',{source:boot});
 const nav=await cmd('Page.navigate',{url:baseUrl+'meetings.html'});assert.ok(!nav.errorText,nav.errorText);
 await waitFor(`document.readyState==='complete'&&!!window.machine&&!!document.getElementById('owner')`);
 assert.deepEqual(await js(`Array.from(document.scripts,s=>s.getAttribute('src'))`),scriptNames);
 await waitFor(`extensionParent.bindings.get(machine.readerKey)?.ready`);
 await waitFor(`document.querySelector('#owner')?.options.length>1&&!document.querySelector('#owner').disabled`);
 await fire('owner',readerKey);await waitFor(`document.getElementById('owner').value===machine.readerKey&&!document.getElementById('owner').disabled`);
}
async function calendar(mode){
 if(await js(`document.querySelector('#sharedRegion').hidden`))await clickId('sharedToggle');
 await js(`(async()=>{const root=document.querySelector('#sharedRoot'),mode=root.firstElementChild;mode.value='${mode}';mode.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,50));let i=0;for(const el of root.children[1].querySelectorAll('select,input')){if(el.tagName==='SELECT')el.selectedIndex=i++;else el.value='2024-02-29';el.dispatchEvent(new Event('change',{bubbles:true}));el.dispatchEvent(new Event('input',{bubbles:true}))}})()`);
 await press(btn('Загрузить','#sharedRoot'));
}
async function commonChecks(){
 await calendar('single');await check(`document.querySelector('#sharedRoot').innerText.includes('09:00')`);
 const one=['GetFolder','FindItem','GetFolder'];assert.deepEqual(await record('single'),one);
 await calendar('compare');await check(`document.querySelector('#sharedRoot').innerText.includes('09:30')`);
 await press(btn('30 мин','#sharedRoot'));await check(`document.querySelector('#sharedRoot').innerText.includes('11:00–11:30')`);
 assert.deepEqual(await record('pair'),one.concat(one));
 await js(`machine.denied='folder-x'`);await calendar('compare');await check(`!document.querySelector('#sharedRoot').innerText.includes('09:30')`);assert.deepEqual(await record('no access'),['GetFolder']);
 await js(`machine.denied=null;machine.incomplete=true`);await calendar('single');await check(`!document.querySelector('#sharedRoot').innerText.includes('09:00')`);assert.deepEqual(await record('partial'),one.slice(0,2));
 await js(`machine.incomplete=false;machine.withdraw=true`);await calendar('compare');await check(`!document.querySelector('#sharedRoot').innerText.includes('09:30')`);assert.deepEqual(await record('revoked'),['GetFolder']);
 await js(`machine.policy('ownership',{...machine.grant,entries:[]})`);await clickId('sharedToggle');await check(`!document.querySelector('#sharedRoot input')`);assert.deepEqual(await record('unconfirmed owner'),[]);
 await tab();await js(`machine.delay=true`);await calendar('compare');await waitFor(`typeof machine.resume==='function'`);
 await js(`(()=>{const n=document.querySelector('#sharedRoot input');n.value='2024-03-01';n.dispatchEvent(new Event('input',{bubbles:true}));machine.resume()})()`);
 await js('new Promise(r=>setTimeout(r,90))');await check(`!document.querySelector('#sharedRoot').innerText.includes('09:30')`);assert.deepEqual(await record('date change during comparison'),['GetFolder']);
 await tab();await js(`machine.denied='folder-y'`);await calendar('compare');await check(`!document.querySelector('#sharedRoot').innerText.includes('09:30')`);assert.deepEqual(await record('second calendar denied'),one.concat('GetFolder'));
 await tab();await calendar('compare');await check(`document.querySelector('#sharedRoot').innerText.includes('09:30')`);
 await js(`machine.policy('ownership',null)`);await waitFor(`!document.querySelector('#sharedRoot').innerText.includes('09:30')`);assert.deepEqual(await record('retract visible result'),one.concat(one));
 await tab();await js(`machine.policy('ownership',{version:1,profiles:[{...machine.grant,reader:'alt@example.invalid'},machine.grant]})`);
 await calendar('single');await check(`document.querySelector('#sharedRoot').innerText.includes('09:00')`);assert.deepEqual(await record('only current managed profile'),one);
 await js(`machine.policy('ownership',{version:1,profiles:[machine.grant,machine.grant]})`);await waitFor(`document.querySelector('#sharedRegion').hidden`);await clickId('sharedToggle');
 await check(`!document.querySelector('#sharedRoot input')`);assert.deepEqual(await record('ambiguous profiles'),[]);

}
async function officeChecks(){
 const show=opts=>tab('162.0',{office:true,...opts});
 const open=()=>clickId('sharedToggle');
 const area=`document.getElementById('sharedRoot')`;
 const empty=()=>check(`!${area}.innerText.includes('09:00')&&!${area}.innerText.includes('09:30')&&machine.writes.length===0`);
 const seq=['GetFolder','GetFolder','GetFolder','FindItem','GetFolder','GetFolder','GetFolder'];
 const expected=['primary','a@corp.example','x@corp.example'];
 await show();await open();await check(`!!${area}.querySelector('input')&&${area}.innerText.includes('Только занятость')`);
 await calendar('single');await check(`${area}.innerText.includes('09:00')&&!/corp\.example|folder-[xy]/.test(${area}.innerText)`);
 assert.deepEqual(await js('machine.mapped.splice(0)'),expected.concat(expected));assert.deepEqual(await record('managed default folder identity'),seq);
 await calendar('compare');await check(`${area}.innerText.includes('09:30')`);
 assert.deepEqual(await js('machine.mapped.splice(0)'),[...expected,...expected,...expected.slice(0,2),'y@corp.example',...expected.slice(0,2),'y@corp.example','x@corp.example']);
 assert.deepEqual(await record('managed compare both owners'),seq.concat(seq,'GetFolder'));
 await js(`machine.policy('calendarAccess',null)`);await waitFor(`document.getElementById('sharedRegion').hidden`);await empty();assert.deepEqual(await record('managed revoke clears displayed pair'),[]);
 for(const [name,opts] of [['without approval',{noApproval:true}],['wrong generation',{staleApproval:true}],['unlocked permission',{unlockApproval:true}],['foreign owner',{otherTenant:true}],['ambiguous profile',{duplicateApproval:true}],['expired approval',{expiredApproval:true}]]){
  await show(opts);await open();await check(`!${area}.querySelector('input')`);await empty();assert.deepEqual(await record('managed '+name),[]);
 }
 for(const [name,opts,n] of [['SSO mismatch',{aliasAt:2},2],['owner mismatch',{aliasAt:3},3],['noncalendar',{classAt:3},3],['denied',{deniedAt:3},3],['wrong owner after read',{aliasAt:6},7],['reader revoked',{deniedAt:5},6],['partial page',{incomplete:true},4]]){
  await show(opts);await calendar('single');await empty();assert.deepEqual(await record('managed '+name),seq.slice(0,n));
 }
 await show({deniedAt:13});await calendar('compare');await empty();assert.deepEqual(await record('managed left revoked during right'),seq.concat(seq,'GetFolder'));
 await show({holdOwner:4});await calendar('single');await waitFor(`typeof machine.resume==='function'`);
 await js(`machine.policy('directory',null);machine.resume()`);await waitFor(`document.getElementById('sharedRegion').hidden`);await empty();assert.deepEqual(await record('managed lost catalog on postcheck'),seq.slice(0,5));
 await show();await open();await calendar('single');await check(`${area}.innerText.includes('09:00')`);
 await js(`machine.deniedAt=9`);await press(btn('Загрузить','#sharedRoot'));await empty();assert.deepEqual(await record('managed repeat after revoked rights'),seq.concat(seq.slice(0,3)));
 await show({holdOwner:3});await calendar('single');await waitFor(`typeof machine.resume==='function'`);
 await js(`(()=>{const a=machine.approval;machine.policy('calendarAccess',null);machine.policy('calendarAccess',a);machine.resume()})()`);
 await waitFor(`document.getElementById('sharedRegion').hidden`);await empty();assert.deepEqual(await record('managed ABA before CalendarView'),seq.slice(0,3));
 await show();await openPersonal();await press(btn('Проверить файлы и описание'));await check(`!(${btn('Удалить №2')})&&!(${btn('Скачать №2: План.txt')})&&machine.writes.length===0`);await record('managed read does not grant content access');
 await tab('163.0',{office:true});await open();await check(`!${area}.querySelector('input')`);assert.deepEqual(await record('managed restricted client'),[]);
}
async function openPersonal(){
 await clickId('tabPersonal');await clickId('pList');await fire('pCandidate','item-1');await clickId('pOpen');
 await waitFor(`!document.getElementById('pDetail').hidden`);
 await check(`document.getElementById('pDetail').innerText.includes('План.txt')`);
}
async function upgrade(){
 useArchive('previous',previous);await tab();await openPersonal();await fire('pNewLocation','Кабинет 7');
 await press(btn('Подготовить сохранение места'));await js('machine.drop=true');await press(btn('Сохранить место'));
 await check(`machine.writes.length===1&&machine.place==='Кабинет 7'`);
 const receipt=await js(`({log:[...machine.cache],attachments:machine.attachments,text:machine.text})`);
 assert.ok(receipt.log.some(([k,v])=>v.includes('pending')&&v.includes('location')));await record('0.7.1 lost reply from location editor');
 useArchive('candidate',xpi);await tab('162.0',{restore:receipt,place:'Кабинет 7'});await clickId('tabPersonal');await clickId('pEditPendingList');
 await check(`document.querySelector('#pEditPendingChoice').textContent.includes('Место')`);
 await fire('pEditPendingChoice','1');await clickId('pEditPendingCheck');
 await check(`machine.writes.length===0&&document.querySelector('#pEditPendingStatus').textContent.includes('совпадает')`);
 const ops=await record('0.7.1 to candidate original journal');assert.ok(ops.includes('GetItem')&&ops.every(op=>['GetItem','GetFolder','journal'].includes(op)));
}
async function seriesChecks(){
 const show=async()=>{await tab();await clickId('tabOrg');await clickId('orgRefresh');await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const ask=async label=>{await press(btn(label));await check(`document.querySelector('.series-actions').innerText.includes('guest@example.invalid')`)};
 const remaining=async value=>{await fire('occDate','2030-03-06');await fire('seriesRemaining',value);await press(btn('Проверить новое число встреч'))};
 await show();await remaining('2');await check(`document.querySelector('.series-actions').innerText.includes('2030-03-07')`);
 await press(btn('Подтвердить число встреч'));await check(`machine.limit===4&&machine.writes.join()==='UpdateItem'&&document.querySelector('.series-actions').innerText.includes('подтвержден')`);await record('shorten remaining including selected');
 await show();await remaining('4');await check(`document.querySelector('.series-actions').innerText.includes('2030-03-09')`);
 await press(btn('Подтвердить число встреч'));await check(`machine.limit===6&&machine.writes.join()==='UpdateItem'&&document.querySelector('.series-actions').innerText.includes('подтвержден')`);await record('extend remaining including selected');
 await show();await remaining('3');await check(`!(${btn('Подтвердить число встреч')})&&machine.writes.length===0`);await record('unchanged length');
 await show();await remaining('1');await fire('seriesRemaining','2');await check(`!(${btn('Подтвердить число встреч')})&&machine.writes.length===0`);await record('remaining count changed after preview');
 await show();await ask('Проверить отмену всей серии');await press(btn('Оставить серию'));await check(`machine.writes.length===0`);await record('series discard');
 await ask('Проверить отмену всей серии');await js(`machine.people='changed@example.invalid'`);await press(btn('Подтвердить отмену всей серии'));await check(`machine.writes.length===0`);await record('series audience changed');
 await show();await ask('Проверить отмену всей серии');await press(btn('Подтвердить отмену всей серии'));
 await check(`machine.writes.join()==='CreateItem'&&document.querySelector('.series-actions').innerText.includes('подтвержден')`);await record('series cancelled');
 await show();await fire('occDate','2030-03-06');await ask('Завершить перед выбранной датой');await press(btn('Подтвердить завершение серии'));
 await check(`machine.writes.join()==='UpdateItem'&&machine.limit===2&&document.querySelector('.series-actions').innerText.includes('подтвержден')`);await record('series end from third');
 await show();await js(`machine.missing=true`);await fire('occDate','2030-03-06');await press(btn('Завершить перед выбранной датой'));
 await check(`!(${btn('Подтвердить завершение серии')})&&machine.writes.length===0`);await record('unknown exceptions');
 await show();await ask('Проверить отмену всей серии');await js(`machine.policy('operations',null)`);await waitFor(`!(${btn('Подтвердить отмену всей серии')})`);await check(`machine.writes.length===0`);await record('retract cancellation');
 await show();await js(`machine.missing=true`);await press(btn('Проверить отмену всей серии'));await check(`!(${btn('Подтвердить отмену всей серии')})&&machine.writes.length===0`);await record('unverified exception audience');
 await show();await fire('occDate','2030-03-04');await press(btn('Завершить перед выбранной датой'));await check(`!(${btn('Подтвердить завершение серии')})&&machine.writes.length===0`);await record('cannot truncate before first');
 await show();await fire('occDate','2030-03-06');await ask('Завершить перед выбранной датой');await js(`machine.drop=true`);await press(btn('Подтвердить завершение серии'));
 await check(`machine.writes.length===1&&machine.limit===2&&document.querySelector('.series-actions').innerText.includes('не подтверждён')`);
 const lens=await js(`({log:[...machine.cache],limit:machine.limit,cancelled:false})`);assert.ok(lens.log.some(([k,v])=>v.includes('pending')));await record('series reply lost');
 await tab('162.0',{restoreSeries:lens});await clickId('tabOrg');await clickId('orgRefresh');await press(btn('Сверить серию без повторной отправки'));
 await check(`machine.writes.length===0&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await record('series journal after restart');
 await show();await ask('Проверить отмену всей серии');await smallScreen('series','.series-actions');await press(btn('Оставить серию'));await check(`machine.writes.length===0`);await record('series narrow screen');
 await tab();await clickId('tabPersonal');await fire('pSubject','План праздников');await fire('pStart','2028-02-29T10:00');await fire('pEnd','2028-02-29T11:00');await fire('pRecPattern','AbsoluteYearly');await clickId('pPreview');
 await check(`document.getElementById('reviewText').innerText.includes('2032-02-29')&&machine.writes.length===0`);await record('leap year preview');
 await clickId('send');await check(`machine.writes.join()==='CreateItem'&&document.getElementById('status').textContent.includes('Изменение проверено чтением')`);await record('personal leap year create readback');
 await tab();await clickId('tabPersonal');await fire('pSubject','План праздников');await fire('pStart','2028-02-29T10:00');await fire('pEnd','2028-02-29T11:00');await fire('pRecPattern','AbsoluteYearly');await clickId('pPreview');
 await js('machine.differentRule=true');await clickId('send');await check(`machine.writes.join()==='CreateItem'&&document.getElementById('status').textContent.includes('не подтверждено чтением')`);await record('personal leap year changed month');
}
async function smallScreen(name,selector){
 await cmd('Emulation.setDeviceMetricsOverride',{width:320,height:900,deviceScaleFactor:2,mobile:false});
 const rect=await js(`(()=>{const root=document.querySelector('${selector}');root.scrollIntoView({block:'start'});const r=root.getBoundingClientRect(); return {width:innerWidth,scroll:document.documentElement.scrollWidth,root:[r.x,r.right],excess:[...root.querySelectorAll('button,pre,input,textarea,a')].filter(e=>{const a=e.getBoundingClientRect();return a.x<0||a.right>innerWidth+1}).map(e=>e.tagName+':'+e.textContent)}})()`);
 const image=await cmd('Page.captureScreenshot',{format:'png'});fs.writeFileSync(out+'.'+name+'.png',Buffer.from(image.data,'base64'));
 console.log('layout',name,JSON.stringify(rect));assert.ok(rect.root[0]>=-1&&rect.root[1]<=321&&!rect.excess.length);assert.ok(rect.scroll<=321);
}
async function writeChecks(){
 const approve=async()=>press(btn('Подтвердить изменение'));
 const noPost=()=>check(`machine.writes.length===0`);
 const verify=()=>check(`document.querySelector('.item-actions').innerText.includes('подтверждены чтением')`);
 const pane=async()=>{await openPersonal();await press(btn('Проверить файлы и описание'));};
 const stage=async id=>{await press(btn(id));await check(`!!(${btn('Подтвердить изменение')})`)};
 await stage('Удалить №2');await press(btn('Назад без изменения'));await noPost();await record('discard');
 await stage('Удалить №2');await js('machine.attachments.reverse()');await approve();await noPost();await record('changed order');
 await tab();await pane();await stage('Удалить №2');await js(`machine.attachments[0].content='CQkJ'`);await approve();await noPost();await record('changed bytes');
 await tab();await pane();await stage('Удалить №2');await approve();await verify();
 await check(`machine.attachments.length===1&&machine.attachments[0].id==='one'&&machine.text==='До'&&machine.writes.join()==='DeleteAttachment'`);await record('delete second');
 await tab();await pane();
 await js(`(()=>{const e=document.querySelector('.item-actions input[type=file]'),dt=new DataTransfer();dt.items.add(new File([new Uint8Array([0,5,129,255])],'Схема.txt',{type:'text/plain'}));e.files=dt.files;e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
 await stage('Добавить выбранный файл');await approve();await verify();
 await check(`machine.attachments.length===3&&machine.attachments[2].content==='AAWB/w=='&&machine.attachments[2].name==='Схема.txt'&&machine.writes.join()==='CreateAttachment'`);await record('add');
 await tab();await pane();await fire('pEditDescription','Новый <текст> & описание');await stage('Сохранить текст описания');await approve();await verify();
 await check(`machine.attachments.length===2&&machine.text==='Новый <текст> & описание'&&machine.writes.join()==='UpdateItem'`);await record('text');
 await tab('162.0',{rich:true});await pane();await check(`!(${btn('Сохранить текст описания')})&&!(${btn('Удалить №2')})`);await noPost();await record('native format veto');
 await tab();await pane();await stage('Удалить №2');await js('machine.noModify=true');await approve();await noPost();await record('rights revoked');
 await tab();await pane();await stage('Удалить №2');await js('machine.drop=true');await approve();
 await check(`machine.writes.length===1&&document.querySelector('.item-actions').innerText.includes('Не повторяйте')`);
 const files=await js(`({attachments:machine.attachments,log:[...machine.cache],text:machine.text})`);
 assert.equal(files.attachments.length,1);assert.ok(files.log.some(([k,v])=>k.endsWith('.sendlog')&&v.includes('pending')));
 assert.ok(!JSON.stringify(files.log).includes('План.txt'));await record('reply lost');
 await tab('162.0',{restore:files});await openPersonal();await press(btn('Сверить файлы и текст'));
 await check(`document.querySelector('.item-actions').innerText.includes('Повтора не было')&&machine.writes.length===0`);await record('reopen reconcile');
 await tab();await pane();await press(btn('Скачать №2: План.txt'));await check(`!!document.querySelector('.item-actions a[download]')`);
 await js(`machine.attachments[1].content='CQkJ'`);await press(btn('Удалить №2'));await check(`!(${btn('Подтвердить изменение')})`);await noPost();await record('read fingerprint drift before review');
 await tab('162.0',{noModify:true});await pane();
 await check(`!!(${btn('Скачать №2: План.txt')})&&!(${btn('Удалить №2')})&&!(${btn('Добавить выбранный файл')})`);
 await press(btn('Скачать №2: План.txt'));await check(`!!document.querySelector('.item-actions a[download]')`);await noPost();await record('read without modify');
 await js(`machine.policy('operations',null)`);await waitFor(`!document.querySelector('.item-actions a[download]')`);await noPost();await record('retract link');
 await tab('162.0',{disablePolicy:true});await clickId('sharedToggle');
 await check(`!document.querySelector('#sharedRoot input')`);assert.deepEqual(await record('no trusted directory'),[]);
 if(await js(`!document.querySelector('#sharedRegion').hidden`))await clickId('sharedToggle');
 await pane();await check(`!(${btn('Удалить №2')})&&!(${btn('Скачать №2: План.txt')})`);await noPost();await record('no operations authority');
 await tab();await js(`machine.policy('ownership',{...machine.grant,expires:Date.now()-1})`);await clickId('sharedToggle');
 await check(`!document.querySelector('#sharedRoot input')`);assert.deepEqual(await record('expired read grant'),[]);
 await tab();await pane();await stage('Удалить №2');await js(`machine.policy('operations',null)`);await waitFor(`!(${btn('Подтвердить изменение')})`);await noPost();await record('retract approved action');
 await tab();await pane();await fire('pEditDescription','Другая редакция');await stage('Сохранить текст описания');await fire('pEditDescription','Отредактировано');await check(`!(${btn('Подтвердить изменение')})`);await noPost();await record('review cancelled by edit');
 await tab();await pane();await fire('pEditDescription','Уточнение плана');await stage('Сохранить текст описания');await js('machine.drop=true');await approve();
 const copy=await js(`({attachments:machine.attachments,log:[...machine.cache],text:machine.text})`);
 await check(`machine.writes.length===1&&machine.text==='Уточнение плана'`);assert.ok(!JSON.stringify(copy.log).includes(copy.text));await record('lost body response');
 await tab('162.0',{restore:copy});await clickId('tabPersonal');await clickId('pEditPendingList');
 await check(`document.querySelector('#pEditPendingChoice').textContent.includes('Текст описания')`);
 await fire('pEditPendingChoice','1');await clickId('pEditPendingCheck');
 await check(`document.querySelector('#pEditPendingStatus').textContent.includes('совпадает')&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await noPost();await record('recover through original journal list');
 await tab('162.0',{restore:{...copy,text:'Подмена'}});await openPersonal();await press(btn('Сверить файлы и текст'));
 await check(`document.querySelector('.item-actions').innerText.includes('Не повторяйте')&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await noPost();await record('conflict after restart');
 await tab();await pane();await stage('Удалить №2');
 await smallScreen('files','.item-actions');await press(btn('Назад без изменения'));await noPost();await record('files narrow screen');
 await tab('163.0');await openPersonal();await check(`!(${btn('Проверить файлы и описание')})`);await noPost();await record('restricted channel');
}
const withHTML={format:3,html:"<html><body><p><strong>До</strong><img src=\"cid:logo@local\"></p></body></html>"},withRTF={format:2,rtf:"IgAAABYAAABNRUxBAAAAAHtccnRmMVxhbnNpXGIgTm90ZVxiMH0=",text:'Note'};
function uncompressedRTF(s){
 assert.ok(!/[^\x0a\x0d\x20-\x7e]/.test(s));
 const header=Buffer.alloc(16);header.writeUInt32LE(s.length+12,0);header.writeUInt32LE(s.length,4);header.write('MELA',8,'ascii');
 return Buffer.concat([header,Buffer.from(s,'ascii')]).toString('base64');
}
async function paragraphs(){
 const html='<html><body><p style="text-align: center"><strong>Отчёт</strong><img src="cid:logo@local"></p>\n<p><span style="color:#1654ad; font-family:Calibri; font-size:11pt"><em>Сумма</em></span><br/><u>Итог</u></p></body></html>';
 const sample={format:3,html,text:'Отчёт\nСумма\nИтог',plainGoal:'А & Б\nСумма\n<конец>',htmlGoal:html.replace('Отчёт','А &amp; Б').replace('Итог','&lt;конец&gt;')};
 const load=async data=>{await tab('162.0',data);await openPersonal();await press(btn('Проверить файлы и описание'));};
 const act=n=>press(btn(n,'.item-actions')),yes='Подтвердить изменение',htmlSave='Сохранить фрагменты HTML',rtfSave='Сохранить фрагменты RTF';
 const none=()=>check(`!machine.writes.length&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const ok=()=>check(`machine.writes.join()==='UpdateItem'&&document.querySelector('.item-actions').innerText.includes('подтверждены чтением')&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const edit=async()=>{await fire('pBodyPart1','А & Б');await fire('pBodyPart3','<конец>');await check(`document.getElementById('pEditDescription').value===machine.plainGoal`);await act(htmlSave);};
 await load(sample);await check(`!!(${btn(htmlSave)})&&!document.querySelector('.item-actions img')`);const before=await js('machine.attachments');
 await edit();await none();await check(`document.querySelector('.item-actions pre').textContent.includes(machine.plainGoal)`);await smallScreen('paragraphs','.description-parts');await act(yes);await ok();
 assert.equal(await js('machine.html'),sample.htmlGoal);assert.deepEqual(await js('machine.attachments'),before);await record('HTML multiblock styles with line and CID');
 await load(sample);await edit();await fire('pBodyPart2','Вне обзора');await check(`!(${btn(yes)})`);await none();await record('HTML paragraph review invalidated');
 await load(sample);await fire('pEditDescription','ОтчётСумма\nИтог');await act('Сохранить текст с оформлением HTML');await check(`!(${btn(yes)})`);await none();await record('HTML paragraph structural newline veto');
 for(const [name,data] of [['injected style',{html:html.replace('color:#1654ad','background-image:url(never)')}],['malformed nesting',{html:html.replace('</em></span>','</span></em>')}],['mismatched projection',{text:'Отчёт\nДругое\nИтог'}]]){
  await load({...sample,...data});await check(`!(${btn(htmlSave)})&&!(${btn('Сохранить текст с оформлением HTML')})`);await none();await record(name==='injected style'?'HTML paragraph refuses injected style':'HTML paragraph '+name+' refused');
 }
 await load(sample);await edit();await js(`machine.attachments[2].cid='substituted'`);await act(yes);await none();await record('HTML paragraph CID drift before confirm');
 await load({...sample,plainGoal:sample.text.replace('Сумма','План'),htmlGoal:html.replace('Сумма','План')});await fire('pEditDescription',sample.text.replace('Сумма','План'));await act('Сохранить текст с оформлением HTML');await act(yes);await ok();await record('HTML paragraph single field edit');
 await load(sample);await edit();await js(`machine.drop=true`);await act(yes);await check(`machine.writes.length===1&&machine.html===machine.htmlGoal`);
 const restore=await js(`({log:[...machine.cache],attachments:machine.attachments,text:machine.text})`);assert.ok(restore.log.some(([k,v])=>v.includes('pending'))&&!JSON.stringify(restore.log).includes('Сумма'));await record('HTML paragraph loss');
 await tab('162.0',{format:3,html:sample.htmlGoal,restore});await openPersonal();await act('Сверить файлы и текст');await none();await check(`document.querySelector('.item-actions').innerText.includes('Повтора не было')`);await record('HTML paragraph recover no resend');
 const rtf=String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fswiss Calibri;}{\f1\froman Times New Roman;}}{\colortbl;\red32\green64\blue128;}\pard\qc\f0\fs24{\b Head}\par `+'\r\n'+String.raw`\pard\ql\f1\cf1{\i Value}\tab 42\line {\ul End}\par}`;
 const data={format:2,rtf:uncompressedRTF(rtf),text:'Head\nValue\t42\nEnd',plainGoal:'План\nValue\t43\nИтог',rtfGoal:uncompressedRTF(rtf.replace('Head',String.raw`\u1055?\u1083?\u1072?\u1085?`).replace('42','43').replace('End',String.raw`\u1048?\u1090?\u1086?\u1075?`))};
 const apply=async()=>{await fire('pBodyPart1','План');await fire('pBodyPart3','43');await fire('pBodyPart4','Итог');await check(`document.getElementById('pEditDescription').value===machine.plainGoal`);await act(rtfSave);await none();await act(yes);};
 await load(data);await check(`!!(${btn(rtfSave)})`);const old=await js('machine.attachments');await apply();await ok();assert.equal(await js('machine.rtf'),data.rtfGoal);assert.deepEqual(await js('machine.attachments'),old);await record('RTF multiblock color font unicode and tab');
 await load({...data,plainGoal:data.text.replace('42','88'),rtfGoal:uncompressedRTF(rtf.replace('42','88'))});await fire('pEditDescription',data.text.replace('42','88'));await act('Сохранить текст с оформлением RTF');await act(yes);await ok();await record('RTF second paragraph only');
 for(const [name,raw] of [['invalid table',rtf.replace('red32','red512')],['unexpected object',rtf.replace('Head',String.raw`{\object x}Head`)]]){
  await load({...data,rtf:uncompressedRTF(raw)});await check(`!(${btn(rtfSave)})&&!(${btn('Сохранить текст с оформлением RTF')})`);await none();await record('RTF paragraph '+name);
 }
 await load({...data,alterFormat:true});await apply();await check(`machine.writes.length===1&&document.querySelector('.item-actions').innerText.includes('Не повторяйте')&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await record('RTF paragraph drift after ack');
 await load(data);await fire('pEditDescription','Head\nValue42\t\nEnd');await act('Сохранить текст с оформлением RTF');await check(`!(${btn(yes)})`);await none();await record('RTF structural tab cannot move');
}
async function richerDescriptions(){
 const pane=async options=>{await tab('162.0',options);await openPersonal();await press(btn('Проверить файлы и описание'));};
 const action=label=>press(btn(label,'.item-actions'));
 const confirm=()=>action('Подтвердить изменение');
 const intact=()=>check(`machine.writes.length===0&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const verified=()=>check(`document.querySelector('.item-actions').innerText.includes('подтверждены чтением')&&machine.writes.join()==='UpdateItem'`);
 const rich={...withHTML,html:withHTML.html.replace('<strong>До</strong>','<i>Один</i><b>Два</b><em>Три</em>'),text:'ОдинДваТри',
  htmlGoal:withHTML.html.replace('<strong>До</strong>','<i>А &amp; Б</i><b>Два</b><em>&lt;В&gt;</em>'),plainGoal:'А & БДва<В>'};
 const pieces=async()=>{await fire('pBodyPart1','А & Б');await fire('pBodyPart3','<В>');await check(`document.getElementById('pEditDescription').value==='А & БДва<В>'`);await action('Сохранить фрагменты HTML');};
 await pane(rich);const files=await js('machine.attachments');await pieces();await intact();await check(`document.querySelector('.item-actions pre').textContent.includes('А & БДва<В>')&&!document.querySelector('.item-actions img')`);
 await smallScreen('parts','.item-actions');await confirm();await verified();assert.equal(await js('machine.html'),rich.htmlGoal);assert.deepEqual(await js('machine.attachments'),files);await record('HTML edit first and last with CID');
 await pane(rich);await pieces();await fire('pBodyPart2','Отмена');await check(`!(${btn('Подтвердить изменение')})`);await intact();await record('HTML segment review invalidation');
 await pane(rich);await pieces();await press(btn('Сбросить черновик описания'));
 await check(`!(${btn('Подтвердить изменение')})&&document.getElementById('pBodyPart1').value==='Один'&&document.getElementById('pBodyPart3').value==='Три'`);await intact();await record('fragment reset clears review');
 await pane(rich);await fire('pBodyPart1','А & Б');await fire('pBodyPart3','<В>');await js('machine.holdRead=true');await action('Сохранить фрагменты HTML');
 await waitFor(`typeof machine.resumeRead==='function'`);await fire('pBodyPart2','Редакция');await fire('pBodyPart2','Два');await js('machine.resumeRead()');
 await waitFor(`!!(${btn('Сохранить фрагменты HTML')})`);await check(`!(${btn('Подтвердить изменение')})`);await intact();await record('fragment restored during read');
 await pane(rich);await pieces();await js(`machine.attachments[2].content='iVBORw0KGgs='`);await confirm();await intact();await record('HTML segment refuses replaced CID bytes');
 await pane(rich);await pieces();await js(`machine.drop=true`);await confirm();await check(`machine.writes.length===1&&machine.html===machine.htmlGoal`);
 const saved=await js(`({log:[...machine.cache],attachments:machine.attachments,text:machine.text})`);
 assert.ok(saved.log.some(([k,v])=>v.includes('pending'))&&!JSON.stringify(saved.log).includes('Два'));await record('HTML parts reply lost');
 await tab('162.0',{format:3,html:rich.htmlGoal,restore:saved});await openPersonal();await action('Сверить файлы и текст');await intact();await check(`document.querySelector('.item-actions').innerText.includes('Повтора не было')`);await record('HTML parts recovered');
 const desired="План {А} \\ встреча",goal="ewAAAG8AAABNRUxBAAAAAHtccnRmMVxhbnNpXGIgXHUxMDU1P1x1MTA4Mz9cdTEwNzI/XHUxMDg1PyBce1x1MTA0MD9cfSBcXCBcdTEwNzQ/XHUxMDg5P1x1MTA5MD9cdTEwODg/XHUxMDc3P1x1MTA5NT9cdTEwNzI/XGIwfQ==",compressed="HQAAABYAAABMWkZ11GyovQEACVxiIE5vdGUQXGIwfQ5Q";
 const simple={...withRTF,rtfGoal:goal,plainGoal:desired};
 for(const [kind,rtf] of [['MELA',withRTF.rtf],['LZFu',compressed]]){
  await pane({...simple,rtf});const initial=await js('machine.attachments');await fire('pEditDescription',desired);await action('Сохранить текст с оформлением RTF');await intact();await confirm();await verified();
  assert.equal(await js('machine.rtf'),goal);assert.deepEqual(await js('machine.attachments'),initial);await record('RTF native edit '+kind);
 }
 await pane({...simple,rtf:compressed});await fire('pEditDescription',desired);await action('Сохранить текст с оформлением RTF');await js('machine.drop=true');await confirm();
 const state=await js(`({log:[...machine.cache],attachments:machine.attachments,text:machine.text})`);assert.ok(state.log.some(([k,v])=>v.includes('pending'))&&!JSON.stringify(state.log).includes(goal));await record('RTF lost acknowledgement');
 await tab('162.0',{format:2,rtf:goal,restore:state});await openPersonal();await action('Сверить файлы и текст');await intact();await check(`document.querySelector('.item-actions').innerText.includes('Повтора не было')`);await record('RTF restart without retry');
 const bytes=Buffer.from(compressed,'base64');bytes[12]^=1;
 await pane({...withRTF,rtf:bytes.toString('base64')});await check(`!(${btn('Сохранить текст с оформлением RTF')})&&!(${btn('Удалить №2')})`);await intact();await record('RTF bad compressed check');
 await pane({...withRTF,rtf:"KgAAAB4AAABNRUxBAAAAAHtccnRmMVxhbnNpe1xvYmplY3QgVGVzdH1Ob3RlfQ=="});await check(`!(${btn('Сохранить текст с оформлением RTF')})`);await intact();await record('RTF unsupported embedded object');
 await pane({...withRTF,rtf:"LAAAACAAAABNRUxBAAAAAHtccnRmMVxhbnNpXGIgTm90ZVxiMFxpIE1vcmVcaTB9",text:'NoteMore',rtfGoal:"KwAAAB8AAABNRUxBAAAAAHtccnRmMVxhbnNpXGIgTmV3XGIwXGkgVGV4dFxpMH0=",plainGoal:'NewText'});
 await fire('pBodyPart1','New');await fire('pBodyPart2','Text');await action('Сохранить фрагменты RTF');await confirm();await verified();await check(`machine.rtf===machine.rtfGoal`);await record('RTF distinct styles');
 await pane({...simple,alterFormat:true});await fire('pEditDescription',desired);await action('Сохранить текст с оформлением RTF');await confirm();
 await check(`machine.writes.length===1&&document.querySelector('.item-actions').innerText.includes('Не повторяйте')&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await record('RTF changed after ack');
}
async function formattedChecks(){
 const pane=async options=>{await tab('162.0',options);await openPersonal();await press(btn('Проверить файлы и описание'));};
 const approve=async()=>press(btn('Подтвердить изменение'));
 const noPost=()=>check(`machine.writes.length===0&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const start=async()=>{await press(btn('Удалить №2'));await check(`!!(${btn('Подтвердить изменение')})`)};
 const verified=()=>check(`document.querySelector('.item-actions').innerText.includes('подтверждены чтением')`);
 const pending=()=>check(`document.querySelector('.item-actions').innerText.includes('Не повторяйте')&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const setFile=()=>js(`(()=>{const e=document.querySelector('.item-actions input[type=file]'),dt=new DataTransfer();dt.items.add(new File(['sample'],'текст.txt',{type:'text/plain'}));e.files=dt.files;e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
 await pane(withHTML);await check(`!!(${btn('Удалить №2')})&&!(${btn('Удалить №3')})&&!(${btn('Скачать №3: logo.png')})&&!(${btn('Сохранить текст описания')})`);
 const before=await js(`machine.attachments[2]`);await start();await approve();await verified();
 assert.deepEqual(await js('machine.attachments[1]'),before);assert.equal(await js('machine.html'),withHTML.html);
 await check(`machine.attachments.map(f=>f.id).join()==='one,in'&&machine.writes.join()==='DeleteAttachment'`);await record('HTML CID preserve on delete');
 await pane(withHTML);await fire('pEditDescription','А & <Б>');await press(btn('Сохранить текст с оформлением HTML'));await approve();await verified();
 assert.equal(await js('machine.html'),withHTML.html.replace('До','А &amp; &lt;Б&gt;'));assert.deepEqual(await js('machine.attachments[2]'),before);
 await check(`machine.writes.join()==='UpdateItem'&&!document.querySelector('.item-actions img')`);await record('HTML edit escaped text with CID');
 await pane(withRTF);await check(`!(${btn('Сохранить текст описания')})`);await setFile();await press(btn('Добавить выбранный файл'));await approve();await verified();
 assert.equal(await js('machine.rtf'),withRTF.rtf);await check(`machine.attachments[2].content==='c2FtcGxl'&&machine.writes.join()==='CreateAttachment'`);await record('RTF preserve on add');
 const styled={...withHTML,html:withHTML.html.replace('<strong>До</strong>','<i>Блок:</i><strong>До</strong>'),text:'Блок:До'};
 await pane(styled);await fire('pEditDescription','Новый текст');await press(btn('Сохранить текст с оформлением HTML'));await check(`!(${btn('Подтвердить изменение')})`);await noPost();await record('HTML refuses ambiguous style change');
 await fire('pEditDescription','Блок:А & <Б>');await press(btn('Сохранить текст с оформлением HTML'));await approve();await verified();
 assert.equal(await js('machine.html'),styled.html.replace('До','А &amp; &lt;Б&gt;'));assert.deepEqual(await js('machine.attachments[2]'),before);await record('HTML two styles preserve neighbor');
 await pane(withHTML);await start();await js('machine.policy("operations",null)');await waitFor(`!(${btn('Подтвердить изменение')})`);await noPost();await record('HTML review revoked');
 await pane(withHTML);await setFile();await press(btn('Добавить выбранный файл'));await approve();await verified();
 assert.equal(await js('machine.html'),withHTML.html);assert.deepEqual(await js('machine.attachments[2]'),before);await check(`machine.writes.join()==='CreateAttachment'`);await record('HTML preserve on add');
 await pane(withRTF);await start();await approve();await verified();assert.equal(await js('machine.rtf'),withRTF.rtf);await check(`machine.writes.join()==='DeleteAttachment'`);await record('RTF preserve on delete');
 for(const [label,script] of [['inline bytes',`machine.attachments[2].content='iVBORw0KGgs='`],['inline binding',`machine.attachments[2].cid='other@local'`],['body bytes',`machine.html=machine.html.replaceAll('strong','b')`]]){
  await pane(withHTML);await start();await js(script);await approve();await noPost();await record('before commit '+label);
 }
 await pane(withHTML);await js(`machine.html=machine.html.replaceAll('strong','b')`);await press(btn('Удалить №2'));
 await check(`!(${btn('Подтвердить изменение')})`);await noPost();await record('HTML drift before preview');
 for(const corrupt of ['inline','html','rtf']){
  await pane(corrupt==='rtf'?withRTF:withHTML);await start();await js('machine.corrupt='+JSON.stringify(corrupt));await approve();await pending();
  await check(`machine.writes.join()==='DeleteAttachment'`);await press(btn('Сверить файлы и текст'));await pending();await check(`machine.writes.length===1`);await record('lost preservation '+corrupt);
 }
 await pane({...withHTML,html:withHTML.html.replace('logo@local','unknown@local')});await check(`!(${btn('Удалить №2')})&&!(${btn('Добавить выбранный файл')})`);await noPost();await record('unbound inline');
 await pane(withHTML);await start();await js('machine.drop=true');await approve();await pending();
 const copy=await js(`({attachments:machine.attachments,log:[...machine.cache],text:machine.text})`);
 assert.ok(!JSON.stringify(copy.log).includes('logo@local')&&!JSON.stringify(copy.log).includes('strong')&&!JSON.stringify(copy.log).includes(before.content));await record('HTML reply lost');
 await tab('162.0',{...withHTML,restore:copy});await openPersonal();await press(btn('Сверить файлы и текст'));
 await check(`document.querySelector('.item-actions').innerText.includes('Повтора не было')`);await noPost();await record('HTML recover independently');
}
async function competingCards(){
 await tab();await openPersonal();await press(btn('Проверить файлы и описание'));await press(btn('Удалить №2'));
 const frame='document.getElementById("competing")',doc=frame+'.contentDocument';
 const control=id=>`${doc}.getElementById('${id}')`;
 const secondLabel=text=>`[...${doc}.querySelectorAll('button')].find(e=>e.textContent===${JSON.stringify(text)}&&e.getClientRects().length&&!e.disabled)`;
 const choose=(id,value)=>js(`(()=>{const e=${control(id)};e.value=${JSON.stringify(value)};for(const k of ['input','change'])e.dispatchEvent(new Event(k,{bubbles:true}))})()`);
 // No replaced page functions. The second complete HTML document receives a
 // fresh extension context but shares the same Experiment, cache and transport.
 await js(`(()=>{const host=document.createElement('iframe');host.id='competing';host.style.cssText='position:fixed;inset:0;width:100%;height:100%;border:0;z-index:20000';host.srcdoc=${JSON.stringify(src['meetings.html'])};document.body.append(host)})()`);
 await waitFor(`${control('owner')}?.options.length>1&&!${control('owner')}.disabled`);
 assert.equal(await js(`${frame}.srcdoc`),src['meetings.html']);assert.deepEqual(await js(`Array.from(${doc}.scripts,e=>e.getAttribute('src'))`),scriptNames);
 await check(`${frame}.contentWindow.extensionParent===window.extensionParent&&${frame}.contentWindow.browser.ewsReader!==browser.ewsReader`);
 await choose('owner',readerKey);await waitFor(`!${control('owner')}.disabled`);
 await press(control('tabPersonal'));await press(control('pList'));await choose('pCandidate','item-1');await press(control('pOpen'));
 await press(secondLabel('Проверить файлы и описание'));await choose('pEditDescription','Конкурирующий текст');await press(secondLabel('Сохранить текст описания'));
 await check(`!!(${secondLabel('Подтвердить изменение')})&&!!(${btn('Подтвердить изменение')})`);
 await js(`machine.drop=true;machine.holdRead=true`);await press(secondLabel('Подтвердить изменение'));await waitFor(`typeof machine.resumeRead==='function'`);
 const count=await js(`machine.history.length`);await js(`${frame}.style.left='-5000px'`);
 await press(btn('Подтвердить изменение'));await check(`machine.history.length===${count}&&!machine.writes.length`);
 await js('machine.resumeRead()');await waitFor(`machine.writes.length===1&&${doc}.querySelector('.item-actions').innerText.includes('Не повторяйте')`);
 await waitFor(`document.querySelector('.item-actions').innerText.includes('не разрешено')`);
 await check(`machine.writes.join()==='UpdateItem'&&machine.text==='Конкурирующий текст'&&machine.attachments.length===2&&Array.from(machine.cache.values()).some(s=>s.includes('bodyText'))`);
 await record('competing pages one journal entry');
 await press(btn('Сверить файлы и текст'));await check(`machine.writes.length===1&&machine.attachments.length===2&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 await record('other page read-only verification');
}
function pairFixture(){
 return {first:{id:'master',ck:'m1',seq:1,title:'Планёрка',room:'Комната',zone:'UTC',person:'guest@example.invalid',note:'Порядок & вопросы',start:'2030-03-04T10:00:00.000Z',count:5,
  moves:[{original:'2030-03-05T10:00:00.000Z',start:'2030-03-06T14:00:00.000Z',end:'2030-03-06T15:00:00.000Z'},
    {original:'2030-03-06T10:00:00.000Z',start:'2030-03-05T16:00:00.000Z',end:'2030-03-05T17:00:00.000Z'}],
  skips:['2030-03-07T10:00:00.000Z']}};
}
function segmentsFixture(open=false){
 const {first}=pairFixture(),[earlier,one]=first.moves;
 const doc={name:'Общий.txt',type:'text/plain',content:'AQMEBA=='},shared=[['guest@example.invalid'],[],['room@example.invalid']];
 const html='<html><body><p><strong>Только группа</strong></p><p><em>Отчёт</em><img src="cid:part@demo"></p></body></html>';
 const rich=uncompressedRTF(String.raw`{\rtf1\ansi\pard{\b Sale}\par {\ul Today}}`);
 Object.assign(first,{seats:shared,docs:[doc],count:9,unbounded:open});
 Object.assign(earlier,{note:'До границы',seats:shared,docs:[]});
 Object.assign(one,{title:'Закрыто',room:'Зал А',note:'Только группа\nОтчёт',html,seats:[['private@example.invalid'],['note@example.invalid'],[]],docs:[{name:'Личный.txt',type:'text/plain',content:'BwgJ'},{name:'Лого.png',type:'image/png',content:'iVBORw0KGgo=',inline:true,cid:'part@demo'}]});
 const two={original:'2030-03-10T10:00:00.000Z',start:'2030-03-10T15:00:00.000Z',end:'2030-03-10T16:00:00.000Z',title:'Отдельная',room:'Зал Б',note:'Sale\nToday',rtf:rich,seats:[['guest@example.invalid','sales@example.invalid'],[],[]],docs:[]};first.moves.push(two);
 const block=day=>({title:'План & контроль',room:'Комната',start:`2030-03-${day}T10:00:00.000Z`,end:`2030-03-${day}T11:00:00.000Z`,seats:shared,docs:[doc],note:first.note,count:2});
 const oracle=[block('08'),{...one,count:1},{...two,count:1},{...block('11'),count:open?null:2}];
 return structuredClone({first,segments:[],oracle});
}
async function occurrenceFileChecks(){
 const act=n=>press(btn(n,'.series-actions')),panel=`document.querySelector('.series-actions').innerText`;
 const create='Создать новую часть',review='Проверить следующий шаг',move='Перенести экземпляр',trim='Завершить исходную серию';
 const remove='Удалить файл экземпляра',add='Добавить файл экземпляра',notify='Уведомить о файлах экземпляра';
 const load=async data=>{await tab('162.0',data);await clickId('tabOrg');await clickId('orgRefresh');};
 const open=async()=>{await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const hold=()=>check(`machine.split.first.count===5&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const save=()=>js(`({split:machine.split,splitLog:[...machine.cache]})`);
 const recover=async saved=>{await load(saved);await check(`!machine.history.length`);await press(btn('Сверить разделение без отправки'));await check(`!machine.writes.length`);await open();};
 const sample=pairFixture();sample.linkFiles=true;sample.first.skips=[];sample.first.doc={name:'План.txt',type:'text/plain',content:'AQMEBA=='};
 const docs=[{name:'План.txt',type:'text/plain',content:'AQMEBQ=='},{name:'Дополнение.txt',type:'text/plain',content:'BwgJ'}];
 Object.assign(sample.first.moves[1],{docs,note:'Part\nOnly',html:'<html><body><p><strong>Part</strong></p><p><i>Only</i></p></body></html>'});
 const start=async split=>{await load({split});await open();await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');await act('Разделить: этот и следующие');};
 await start(sample);await check(`!!(${btn(create)})&&${panel}.includes('Дополнение.txt')&&${panel}.includes('HTML')&&!machine.writes.length`);
 await act(create);await hold();await act(review);await act(move);await hold();await check(`machine.writes.join()==='CreateItem,UpdateItem'&&machine.split.second.moves.length===1&&!machine.split.second.moves[0].docs`);
 const moved=await save();await record('linked file exception staged without notification');
 await act(review);await check(`!!(${btn(remove)})&&${panel}.includes('План.txt')&&!(${btn(trim)})`);await js('machine.drop=true');await act(remove);await hold();
 await check(`machine.split.second.moves[0].docs.length===0&&machine.split.second.doc.content==='AQMEBA=='`);const removed=await save();await record('linked removes inherited only on occurrence lost reply');
 await recover(removed);await act(review);await check(`!!(${btn(add)})&&!machine.writes.length`);await act(add);await hold();await check(`machine.writes.join()==='CreateAttachment'&&machine.split.second.moves[0].docs[0].content==='AQMEBQ=='`);await record('linked first file same name different bytes');
 await act(review);await js('machine.drop=true');await act(add);await hold();const added=await save();assert.deepEqual(added.split.second.moves[0].docs,docs);assert.ok(!/План|Дополнение|Only|BwgJ|AQME/.test(JSON.stringify(added.splitLog)));await record('linked second file lost ack');
 await recover(added);await act(review);await check(`!!(${btn(notify)})&&${panel}.includes('guest@example.invalid')&&!(${btn(trim)})`);await js('machine.drop=true');await act(notify);await hold();const sent=await save();assert.equal(sent.split.notices,1);await record('linked scoped notification after byte check');
 await recover(sent);await act(review);await act(trim);await check(`machine.writes.join()==='UpdateItem'&&machine.split.first.count===2&&machine.split.notices===1&&${panel}.includes('подтвержден')&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const result=await js('machine.split');assert.deepEqual(result.second.moves[0],sample.first.moves[1]);assert.deepEqual(result.second.doc,sample.first.doc);await record('linked changed files preserved inside series');
 await load(moved);await open();await act(review);await js(`machine.split.second.doc.content='BwgJ'`);await act(remove);await hold();await check(`!machine.writes.length`);await record('linked inherited changed before removal');
 await load(moved);await open();await act(review);await js('machine.split.beforeFile=true');await act(remove);await hold();const noEffect=await save();await record('linked file attempt no effect');
 await recover(noEffect);await check(`!(${btn(review)})&&!machine.writes.length`);await hold();await record('linked unproven deletion no automatic retry');
 const wrong=structuredClone(added);wrong.split.second.moves[0].docs[1].content='BwgK';await recover(wrong);await hold();await check(`!(${btn(review)})&&!machine.writes.length`);await record('linked file discrepancy blocks notice');
 const noMark=structuredClone(sent);delete noMark.split.second.stamp;await recover(noMark);await hold();await check(`!(${btn(review)})&&!machine.writes.length`);await record('linked no notice marker no replay');
 const changed=structuredClone(added);changed.split.second.moves[0].docs.reverse();await recover(changed);await hold();await check(`!(${btn(review)})&&!machine.writes.length`);await record('linked order matters on restart');
 const empty=structuredClone(sample);empty.first.moves[1].docs=[];await start(empty);await act(create);await act(review);await act(move);await act(review);await act(remove);await act(review);await act(notify);await act(review);await act(trim);
 await check(`machine.writes.join()==='CreateItem,UpdateItem,DeleteAttachment,UpdateItem,UpdateItem'&&machine.split.first.count===2&&machine.split.notices===1&&machine.split.second.moves[0].docs.length===0&&machine.split.second.doc.content==='AQMEBA=='`);await record('linked explicit empty file set');
}
async function linkedChecks(){
 const act=n=>press(btn(n,'.series-actions')),panel=`document.querySelector('.series-actions').innerText`;
 const create='Создать новую часть',review='Проверить следующий шаг',move='Перенести экземпляр',trim='Завершить исходную серию';
 const open=async()=>{await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const ask=async options=>{await tab('162.0',options);await clickId('tabOrg');await clickId('orgRefresh');await open();await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');await act('Разделить: этот и следующие');};
 const sample=kind=>{
  const split=pairFixture();split.first.skips=[];split.first.doc={name:'Общий.txt',type:'text/plain',content:'AQMEBA=='};
  const form=kind==='HTML'?{html:'<html><body><p><strong>Part</strong></p><p><i>Only</i></p></body></html>'}:{rtf:uncompressedRTF(String.raw`{\rtf1\ansi{\b Part}\par {\i Only}}`)};
  Object.assign(split.first.moves[1],{note:'Part\nOnly',...form});return {split};
 };
 for(const kind of ['HTML','RTF']){
  const init=sample(kind);await ask(init);await check(`!!(${btn(create)})&&${panel}.includes('${kind}')&&${panel}.includes('Общий.txt')`);
  await act(create);await act(review);await check(`!!(${btn(move)})&&${panel}.includes('${kind}')`);await js('machine.drop=true');await act(move);
  await check(`machine.writes.join()==='CreateItem,UpdateItem'&&machine.split.first.count===5&&machine.split.second.moves.length===1`);
  const saved=await js(`({split:machine.split,splitLog:[...machine.cache]})`);
  assert.deepEqual(saved.split.second.moves,[init.split.first.moves[1]]);assert.ok(!/Only|Общий|AQMEBA|example\.invalid/.test(JSON.stringify(saved.splitLog)));await record('linked '+kind+' exception with common file');
  await tab('162.0',saved);await clickId('tabOrg');await clickId('orgRefresh');await press(btn('Сверить разделение без отправки'));await open();await act(review);await act(trim);
  await check(`machine.writes.join()==='UpdateItem'&&machine.split.first.count===2&&machine.split.second.moves.length===1&&${panel}.includes('подтвержден')&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
  assert.deepEqual(await js('machine.split.second.moves[0]'),init.split.first.moves[1]);await record('linked '+kind+' restored and trimmed');
 }
 await ask(sample('HTML'));await act(create);await act(review);await js(`machine.split.first.moves[1].html=machine.split.first.moves[1].html.replaceAll('strong','em')`);await act(move);
 await check(`machine.writes.join()==='CreateItem'&&!machine.split.second.moves.length&&machine.split.first.count===5`);await record('linked exception style edit after review');
}
async function isolatedChecks(){
 const use='Разделить с отдельными встречами',start='Создать первую часть',next='Проверить следующий шаг',one='Создать отдельную встречу',many='Создать следующий диапазон',finish='Завершить исходную серию';
 const pane=`document.querySelector('.series-actions').innerText`,act=label=>press(btn(label,'.series-actions'));
 const load=async data=>{await tab('162.0',data);await clickId('tabOrg');await clickId('orgRefresh');};
 const open=async()=>{await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const init=async(split=segmentsFixture())=>{await load({split});await open();await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');};
 const absent=()=>check(`machine.writes.length===0&&machine.split.segments.length===0&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const hold=()=>check(`machine.split.first.count===9&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const clean=()=>check(`machine.split.first.count===2&&!machine.split.first.unbounded&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const saved=()=>js(`({split:machine.split,splitLog:[...machine.cache]})`);
 const get=async state=>{await load(state);await check(`machine.history.length===0`);await press(btn('Сверить разделение без отправки'));await check(`!machine.writes.length`);};
 const noSecret=log=>assert.ok(!/Закрыто|Только группа|Отчёт|План &|@example|Личный|Лого|BwgJ|iVBOR|Today/.test(JSON.stringify(log)));
 await init();await check(`!!(${btn(use)})`);await act('Разделить: этот и следующие');await check(`!(${btn('Создать новую часть')})`);await absent();await record('segmented common route stays closed');
 await act(use);await check(`!!(${btn(start)})&&${pane}.includes('Личный.txt')&&${pane}.includes('Лого.png')&&${pane}.includes('private@example.invalid')&&${pane}.includes('sales@example.invalid')&&${pane}.includes('2030-03-07')&&${pane}.includes('HTML')&&${pane}.includes('RTF')`);
 await smallScreen('segmented','.series-actions pre');await act('Оставить серию');await absent();await record('segmented explicit preview and cancel');
 await act(use);await fire('occDate','2030-03-08');await check(`!(${btn(start)})`);await absent();await record('segmented invalidated review');
 await init();await act(use);await act(start);await hold();await check(`machine.split.segments.length===1&&machine.split.segments[0].start==='2030-03-08T10:00:00.000Z'&&machine.split.segments[0].count===2&&machine.writes.join()==='CreateItem'`);await record('segmented first common range excludes private slots');
 const first=await saved();noSecret(first.splitLog);await act(next);await check(`${pane}.includes('private@example.invalid')&&${pane}.includes('Личный.txt')&&${pane}.includes('Только группа')&&!${pane}.includes('guest@example.invalid')&&!${pane}.includes('room@example.invalid')`);
 await act('Отложить этот шаг');await check(`machine.writes.length===1`);await record('segmented private review only and pause');
 await act(next);await js('machine.drop=true');await act(one);await hold();await check(`machine.split.segments.length===2&&machine.split.segments[1].html===machine.split.oracle[1].html`);
 const lost=await saved();noSecret(lost.splitLog);assert.deepEqual(lost.split.segments[1].docs,lost.split.oracle[1].docs);assert.deepEqual(lost.split.segments[1].seats,lost.split.oracle[1].seats);await record('segmented private HTML files and CID lost reply');
 await get(lost);await open();await act(next);await check(`${pane}.includes('RTF')&&${pane}.includes('sales@example.invalid')&&!${pane}.includes('private@example.invalid')&&!machine.writes.length`);await record('segmented reconcile then target RTF only');
 await act(one);await hold();await check(`machine.split.segments.length===3&&machine.split.segments[2].rtf===machine.split.oracle[2].rtf&&!machine.split.segments[2].docs.length&&machine.writes.join()==='CreateItem'`);await record('segmented private RTF removes inherited files');
 await act(next);await act(many);await hold();await check(`machine.split.segments.length===4&&machine.split.segments[3].count===2`);const done=await saved();noSecret(done.splitLog);await record('segmented last common range');
 await act(next);await check(`${pane}.includes('guest@example.invalid')&&${pane}.includes('room@example.invalid')&&!${pane}.includes('private@example.invalid')`);await js(`machine.drop=true`);await act(finish);await check(`machine.writes.join()==='CreateItem,CreateItem,UpdateItem'&&machine.split.first.count===2&&machine.split.first.moves.length===1`);const trimmed=await saved();await record('segmented final trim response lost');
 await get(trimmed);await clean();await check(`!machine.writes.length`);await record('segmented verifies all parts after restart');
 for(const [name,mutate] of [['audience',`machine.split.first.moves[1].seats[0][0]='other@example.invalid'`],['original bytes',`machine.split.first.moves[1].docs[0].content='BwgK'`],['child version',`machine.split.segments[0].ck='late'`],['child id',`machine.split.segments[0].alias='master'`],['changed formatting',`machine.split.first.moves[1].html=machine.split.first.moves[1].html.replaceAll('em>','u>')`]]){
  await load(first);await open();await act(next);await js(mutate);await act(one);await hold();await check('!machine.writes.length&&machine.split.segments.length===1');await record('segmented refuse '+name);
 }
 for(const [name,mutate] of [['prior output',`machine.split.segments[1].docs[0].content='BwgK'`],['changed role',`machine.split.segments[1].seats.reverse()`],['duplicate',`machine.split.duplicate=true`],['late RTF',`machine.split.segments[2].rtf=machine.split.segments[2].rtf.slice(0,-4)+'QUJD'`],['zone',`machine.split.segments[0].zone='Russian Standard Time'`]]){
  await load(done);await open();await act(next);await js(mutate);await act(finish);await hold();await check('!machine.writes.length');await record('segmented refuse trim '+name);
 }
 const bad=structuredClone(trimmed);bad.split.first.moves[0].note='corrupt';await get(bad);await check(`Array.from(machine.cache.values()).some(s=>s.includes('pending'))&&!machine.writes.length`);await record('segmented failed earlier half remains pending');
 const swapped=structuredClone(lost);swapped.split.segments[1].docs[1].cid='other@demo';await get(swapped);await hold();await open();await check(`!(${btn(next)})`);await record('segmented altered CID cannot continue');
 await load(first);await open();await act(next);await js(`machine.split.beforeLoss=true`);await act(one);await hold();const before=await saved();assert.equal(before.split.segments.length,1);await record('segmented loss before effect');
 await get(before);await hold();await open();await check(`!(${btn(next)})&&!machine.writes.length`);await record('segmented unknown attempt no replay');
 for(const [name,change] of [['wrong parent',m=>m.docs[1].wrong=true],['duplicate address',m=>m.seats[0].push(m.seats[1][0])],['bad cid',m=>m.docs[1].cid='disconnected'],['active markup',m=>m.html=m.html.replace('<em>','<em onclick="bad()">')],['hidden RTF payload',m=>{delete m.html;m.docs=[];m.rtf=uncompressedRTF(String.raw`{\rtf1\ansi{\object x}Secret}`)}]]){
  const split=segmentsFixture();change(split.first.moves[1]);await init(split);await act(use);await check(`!(${btn(start)})`);await absent();await record('segmented invalid '+name);
 }
 const subset=segmentsFixture();subset.first.count=3;subset.first.moves.length=2;subset.first.skips=[];subset.oracle=[subset.oracle[1]];
 await init(subset);await fire('seriesSplitSubject','Планёрка');await act(use);await check(`!!(${btn(start)})&&!machine.writes.length`);await act(start);await check(`machine.split.first.count===3&&machine.split.segments.length===1&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);await act(next);await act(finish);await clean();
 await check(`machine.writes.join()==='CreateItem,UpdateItem'&&machine.split.segments.length===1&&machine.split.segments[0].single&&machine.split.segments[0].seats[0][0]==='private@example.invalid'`);await record('segmented only exception no common range');
 const uniform=segmentsFixture();uniform.first.moves[1].title=uniform.first.title;uniform.first.moves[1].room=uniform.first.room;
 uniform.oracle[1].title=uniform.first.title;uniform.oracle[1].room=uniform.first.room;
 await init(uniform);await fire('seriesSplitLocation','Не передавать');await act(use);
 await check(`!!(${btn(start)})&&${pane}.includes('Планёрка · Комната')&&!machine.writes.length`);await absent();await record('segmented never give new common title to private guests');
 await load(first);await open();await act(next);await js(`machine.policy('operations',null)`);await waitFor(`!(${btn(one)})`);await hold();await check(`!machine.writes.length`);await record('segmented authorization withdrawn');
 const broken=structuredClone(first);broken.splitLog=broken.splitLog.map(([k,v])=>{if(!k.endsWith('.sendlog'))return [k,v];const state=JSON.parse(v);for(const [id,e] of Object.entries(state.entries))if(e.operation==='splitPeer')delete state.entries[id];return [k,JSON.stringify(state)];});
 await load(broken);await open();await act(next);await hold();await check(`!(${btn(one)})&&!machine.writes.length`);await record('segmented missing peer cannot proceed');
 await init(segmentsFixture(true));await act(use);await check(`${pane}.includes('без окончания')`);await act(start);await hold();const ongoing=await saved();await record('segmented ongoing first range');
 await load(ongoing);await open();for(const label of [one,one,many]){await act(next);await act(label);await hold();}
 await act(next);await act(finish);await clean();await check(`machine.writes.join()==='CreateItem,CreateItem,CreateItem,UpdateItem'&&machine.split.segments[3].unbounded&&machine.split.segments[3].count===null&&${pane}.includes('подтвержден')`);await record('segmented ongoing full disjoint ranges');
}
async function advancedSplitChecks(){
 function sample(){
  const split=pairFixture();split.first.unbounded=true;
  split.first.doc={name:'План & итоги.txt',type:'text/plain',content:'AQMEBA=='};
  Object.assign(split.first.moves[1],{note:'Исключение & только оно',title:'Отдельная тема',room:'Зал <Б>',optional:true});
  return split;
 }
 const pane=async split=>{await tab('162.0',{split});await clickId('tabOrg');await clickId('orgRefresh');await open();};
 const open=async()=>{await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const act=n=>press(btn(n,'.series-actions'));
 const ask=async()=>{await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');await act('Разделить: этот и следующие');};
 const panel=`document.querySelector('.series-actions').innerText`;
 const create='Создать новую часть',review='Проверить следующий шаг',move='Перенести экземпляр',skip='Применить пропуск',trim='Завершить исходную серию';
 const noPost=()=>check(`machine.writes.length===0&&!machine.split.second&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const hold=()=>check(`machine.split.first.count===5&&Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const save=()=>js(`({split:machine.split,splitLog:[...machine.cache]})`);
 await pane(sample());await ask();await check(`${panel}.includes('без окончания')&&${panel}.includes('План & итоги.txt')&&${panel}.includes('Отдельная тема')&&${panel}.includes('Необязательный: guest@example.invalid')`);
 await noPost();await act(create);await hold();await check(`machine.writes.join()==='CreateItem'&&machine.split.second.unbounded&&machine.split.second.doc.content==='AQMEBA=='`);await record('ongoing create copies files');
 await act(review);await check(`${panel}.includes('Исключение & только оно')&&${panel}.includes('Зал <Б>')`);
 await js('machine.drop=true');await act(move);await hold();await check(`machine.writes.join()==='CreateItem,UpdateItem'`);
 const moved=await save();assert.deepEqual(moved.split.second.moves,[sample().first.moves[1]]);
 assert.ok(!/Исключение|guest@example|AQMEBA==|итоги\.txt/.test(JSON.stringify(moved.splitLog)));await record('ongoing custom metadata lost reply');
 await tab('162.0',moved);await clickId('tabOrg');await clickId('orgRefresh');await press(btn('Сверить разделение без отправки'));
 await open();await act(review);await check(`machine.writes.length===0&&!!(${btn(skip)})`);await record('ongoing custom metadata reconcile');
 await act(skip);await hold();await check(`machine.writes.join()==='DeleteItem'`);const copied=await save();await record('ongoing skip after move');
 await act(review);await act(trim);await check(`machine.writes.join()==='DeleteItem,UpdateItem'&&machine.split.first.count===2&&!machine.split.first.unbounded&&machine.split.second.unbounded&&${panel}.includes('подтвержден')&&!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const pair=await js('machine.split');assert.deepEqual(pair.first.moves,[sample().first.moves[0]]);assert.deepEqual(pair.second.moves,[sample().first.moves[1]]);assert.deepEqual(pair.second.skips,sample().first.skips);assert.deepEqual(pair.second.doc,sample().first.doc);await record('ongoing finite left unrestricted right');
 for(const [name,mutate] of [['exception text',`machine.split.second.moves[0].note='Чужой текст'`],['role drift',`machine.split.second.moves[0].optional=false`],['file bytes',`machine.split.second.doc.content='AQMEBQ=='`],['end introduced',`machine.split.second.unbounded=false;machine.split.second.count=3`]]){
  await tab('162.0',copied);await clickId('tabOrg');await clickId('orgRefresh');await open();await act(review);await js(mutate);await act(trim);await hold();await check(`!machine.writes.length`);await record('ongoing refuses '+name);
 }
 await pane(sample());await ask();await js(`machine.split.first.doc.content='AQMEBQ=='`);await act(create);await noPost();await record('ongoing file changed before create');
 const denied=sample();denied.first.foreign=true;await pane(denied);await ask();await check(`!(${btn(create)})`);await noPost();await record('ongoing refuses different addresses');
 const unbound=sample();unbound.first.doc.wrong=true;await pane(unbound);await ask();await check(`!(${btn(create)})`);await noPost();await record('ongoing wrong attachment parent');
 await pane(sample());await ask();await act(create);await hold();await act(review);await js(`machine.split.first.moves[1].note='Уже другой текст'`);await act(move);await hold();await check(`machine.writes.join()==='CreateItem'&&!machine.split.second.moves.length`);await record('ongoing old exception changed before copy');
 const conflict=sample();conflict.first.doc.inline=true;await pane(conflict);await ask();await check(`!(${btn(create)})`);await noPost();await record('ongoing inline file refused');
 const far=pairFixture();far.first.unbounded=true;far.first.moves=[];far.first.skips=['2030-03-29T10:00:00.000Z'];
 await pane(far);await ask();await act(create);await hold();await act(review);await act(skip);await hold();await act(review);await act(trim);
 await check(`machine.writes.join()==='CreateItem,DeleteItem,UpdateItem'&&machine.split.first.count===2&&machine.split.second.unbounded&&machine.split.second.skips.join()==='2030-03-29T10:00:00.000Z'&&${panel}.includes('подтвержден')`);await record('ongoing distant exception outside first window');
 const bare=pairFixture();bare.first.unbounded=true;bare.first.moves=[];bare.first.skips=[];
 await pane(bare);await ask();await act(create);await act(review);await act(trim);
 await check(`machine.writes.join()==='CreateItem,UpdateItem'&&machine.split.second.unbounded&&machine.split.first.count===2&&!machine.split.first.unbounded&&${panel}.includes('подтвержден')`);await record('ongoing plain split');
}
async function splitChecks(){
 const show=async(options={split:pairFixture()})=>{
  await tab('162.0',options);await clickId('tabOrg');await clickId('orgRefresh');await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);
 };
 const ask=async()=>{await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');await press(btn('Разделить: этот и следующие'));};
 const panel=`document.querySelector('.series-actions').innerText`;
 const first='Создать новую часть',next='Проверить следующий шаг',end='Завершить исходную серию';
 const ready=async()=>{await check(`${panel}.includes('guest@example.invalid')&&${panel}.includes('room@example.invalid')&&${panel}.includes('UTC')&&${panel}.includes('2030-03-05')&&${panel}.includes('2030-03-07')`);};
 const none=()=>check(`machine.writes.length===0&&!machine.split.second`);
 const receipt=()=>js(`({split:machine.split,splitLog:[...machine.cache]})`);
 const recover=async saved=>{
  await tab('162.0',saved);await clickId('tabOrg');await clickId('orgRefresh');await check(`machine.history.length===0`);
  await press(btn('Сверить разделение без отправки'));await check(`machine.writes.length===0&&machine.history.includes('FindItem')`);
 };
 const openAgain=async()=>{await fire('orgEvent','master');await clickId('orgLoad');await waitFor(`!document.getElementById('orgDetail').hidden`);};
 const pending=()=>check(`Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 const clean=()=>check(`!Array.from(machine.cache.values()).some(s=>s.includes('pending'))`);
 await show();await fire('seriesSplitSubject','Сохранить этот ввод');await clickId('orgRefresh');await check(`document.getElementById('switchStay').getClientRects().length>0`);
 await clickId('switchStay');await check(`document.getElementById('seriesSplitSubject').value==='Сохранить этот ввод'`);await none();await record('split navigation retains draft');
 await fire('seriesSplitSubject','Планёрка');await clickId('orgRefresh');await check(`!document.getElementById('switchStay').getClientRects().length&&document.getElementById('orgDetail').hidden`);await none();await record('split clean draft permits refresh');
 await show();await ask();await ready();await none();await smallScreen('split','.series-actions');await smallScreen('splitReview','.series-actions pre');await press(btn('Оставить серию'));await none();await clean();await record('split plan cancel narrow');
 await show();await ask();await fire('seriesSplitSubject','Другой заголовок');await check(`!(${btn(first)})`);await none();await record('split draft invalidated');
 for(const [name,mutate] of [['audience',`machine.split.first.person='other@example.invalid'`],['zone',`machine.split.first.zone='Russian Standard Time'`],['moved end',`machine.split.first.moves[1].end='2030-03-05T17:10:00.000Z'`],['exception recipients','machine.split.first.foreign=true']]){
  await show();await ask();await js(mutate);await press(btn(first));await none();await clean();await record('split no post '+name);
 }
 for(const [name,change] of [['attachments',{files:true}],['unknown skips',{missing:true}],['duplicate slot',{skips:['2030-03-06T10:00:00.000Z']} ]]){
  const split=pairFixture();Object.assign(split.first,change);await show({split});await ask();await check(`!(${btn(first)})`);await none();await clean();await record('split refuses '+name);
 }
 await show();await ask();await js('machine.split.beforeLoss=true');await press(btn(first));await pending();await check(`!machine.split.second&&machine.writes.join()==='CreateItem'`);const noEffect=await receipt();await record('split attempt before effect');
 await recover(noEffect);await pending();await check(`machine.split.first.count===5&&!machine.split.second`);await record('split no retry without proof');
 await show();await ask();await ready();await js('machine.drop=true');await press(btn(first));await pending();
 await check(`machine.writes.join()==='CreateItem'&&machine.split.first.count===5&&machine.split.second.count===3&&machine.split.second.moves.length===0`);
 const created=await receipt();assert.ok(!/Планёрка|Порядок|guest@example|План & контроль/.test(JSON.stringify(created.splitLog)));await record('split create only reply lost');
 {const two=structuredClone(created);two.split.duplicate=true;await recover(two);await pending();await openAgain();await check(`!(${btn(next)})&&machine.split.first.count===5`);await record('split ambiguous new master');}
 await recover(created);await pending();await openAgain();await press(btn(next));await check(`${panel}.includes('2030-03-05')&&${panel}.includes('2030-03-06')`);await record('split recover creation review only');
 await js('machine.drop=true');await press(btn('Перенести экземпляр'));await check(`machine.writes.join()==='UpdateItem'&&machine.split.second.moves.length===1&&machine.split.first.count===5`);await pending();
 const moved=await receipt();await record('split copy moved by original date');
 await recover(moved);await openAgain();await press(btn(next));await check(`${panel}.includes('2030-03-07')`);
 await press(btn('Применить пропуск'));await check(`machine.writes.join()==='DeleteItem'&&machine.split.second.skips.join()==='2030-03-07T10:00:00.000Z'&&machine.split.first.count===5`);await pending();
 const copied=await receipt();await record('split copy skipped with confirmation');
 await press(btn(next));await js(`machine.split.second.person='wrong@example.invalid'`);await press(btn(end));await check(`machine.writes.join()==='DeleteItem'&&machine.split.first.count===5`);await pending();await record('split changed second master protects first');
 await show(moved);await press(btn('Сверить состояние серии'));await press(btn(next));await js('machine.drop=true');await press(btn('Применить пропуск'));
 await check(`machine.writes.join()==='DeleteItem'&&machine.split.first.count===5`);await pending();const skipped=await receipt();await record('split lost skip');
 await recover(skipped);await openAgain();await press(btn(next));await press(btn('Отложить этот шаг'));await pending();await check(`machine.writes.length===0&&machine.split.first.count===5`);await record('split verify skip postpone trim');
 await show(copied);await press(btn(next));await js(`machine.policy('operations',null)`);await waitFor(`!(${btn(end)})`);await pending();await check(`machine.writes.length===0&&machine.split.first.count===5`);await record('split revoke before trim');
 await show(copied);await press(btn(next));await js(`machine.split.second.note='Разошлось'`);await press(btn(end));await pending();await check(`machine.writes.length===0&&machine.split.first.count===5`);await record('split changed future body');
 await show(copied);await press(btn(next));await js(`machine.split.changePast=true`);await press(btn(end));await check(`machine.writes.join()==='UpdateItem'&&${panel}.includes('не подтверждён')`);await pending();await record('split missing earlier move unverified');
 await show(copied);await press(btn(next));await js(`machine.drop=true`);await press(btn(end));await pending();
 await check(`machine.writes.join()==='UpdateItem'&&machine.split.first.count===2&&machine.split.second.count===3`);
 const done=await receipt();assert.deepEqual(done.split.first.moves,[pairFixture().first.moves[0]]);assert.deepEqual(done.split.second.moves,[pairFixture().first.moves[1]]);assert.deepEqual(done.split.second.skips,pairFixture().first.skips);await record('split final write lost response');
 await recover(done);await clean();await check(`machine.writes.length===0&&machine.split.first.count===2&&machine.split.second.count===3`);await record('split verified both after restart');
 const regular=pairFixture();regular.first.moves=[];regular.first.skips=[];await show({split:regular});await ask();await press(btn(first));await check(`machine.writes.join()==='CreateItem'&&machine.split.first.count===5`);await record('split regular no automatic second write');
 await press(btn(next));await press(btn(end));await clean();await check(`machine.writes.join()==='CreateItem,UpdateItem'&&${panel}.includes('подтвержден')&&machine.split.first.count===2`);await record('split regular completed');
 const moscow=pairFixture();moscow.first.zone='Russian Standard Time';moscow.first.skips=[];moscow.first.moves=[];
 await show({split:moscow});await ask();await check(`${panel}.includes('Russian Standard Time')`);await press(btn(first));await check(`machine.split.second.zone==='Russian Standard Time'&&machine.writes.join()==='CreateItem'`);await press(btn(next));await press(btn(end));await clean();
 await check(`machine.writes.join()==='CreateItem,UpdateItem'&&machine.split.first.count===2&&machine.split.second.count===3`);await record('split explicit non UTC zone');
 await show();await fire('occDate','2030-03-06');await fire('seriesSplitSubject','План & контроль');await js('machine.holdRead=true');await press(btn('Разделить: этот и следующие'));await waitFor(`typeof machine.resumeRead==='function'`);
 await fire('seriesSplitSubject','Временная правка');await fire('seriesSplitSubject','План & контроль');await js('machine.resumeRead()');await waitFor(`!!(${btn('Разделить: этот и следующие')})`);await check(`!(${btn(first)})`);await none();await record('split edit restored during review');

}
async function contentTests(){
 await openPersonal();await press(btn('Проверить файлы и описание'));await press(btn('Скачать №2: План.txt'));
 await press(`[...document.querySelectorAll('a[download]')].find(e=>e.download==='План.txt')`);
 const saved=path.join(profile,'download','План.txt');for(let i=0;i<50&&!fs.existsSync(saved);i++)await new Promise(r=>setTimeout(r,40));
 assert.equal(fs.readFileSync(saved).toString('base64'),'BwgJ');assert.equal(await js('machine.writes.length'),0);await record('read selected duplicate');
}
(async()=>{
 fs.mkdirSync(path.join(profile,'download'));await cmd('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.join(profile,'download')});
 await occurrenceFileChecks();await linkedChecks();await isolatedChecks();await paragraphs();await advancedSplitChecks();await richerDescriptions();await officeChecks();await upgrade();await seriesChecks();
 await tab();await contentTests();
 await writeChecks();
 await tab();await commonChecks();
 await formattedChecks();await competingCards();
 await splitChecks();
 // more native checks
 verifyFiles();assert.ok(events.every(e=>e.startsWith('data:image/svg+xml')||e.startsWith('xpi:')&&localFiles.has(e.slice(4))),JSON.stringify(events.slice(-18)));
 for(const name of localFiles)assert.ok(events.includes('xpi:'+name),'missing '+name);
 fs.writeFileSync(out,JSON.stringify({sha:expected,previous:oldSha,records,events:[...new Set(events)],members:[...folders].map(([n,{data}])=>[n,Object.fromEntries(Object.entries(data).map(([m,t])=>[m,hash(t)]))])},null,2));console.log('PASS',expected,records.length);
})().catch(async e=>{console.error(e.stack,events.slice(0,4));try{console.error(await js(`({error:machine?.error,history:machine?.history,options:document.querySelector('#owner')?.value,series:document.querySelector('.series-actions')?.innerText,master:document.querySelector('#orgAbout')?.innerText,review:document.querySelector('#reviewText')?.innerText,panel:document.querySelector('.item-actions')?.innerText,body:document.body.innerText.slice(-240)})`))}catch{}process.exitCode=1;}).finally(async()=>{clearTimeout(timer);await cmd('Browser.close').catch(()=>{});});
