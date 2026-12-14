/* Решение организатора по предложенному времени (P2/3, строка 08).
   Продукт: xpi/organizer-wire.js (proposalXml, proposalMessage) и xpi/organizer-controller.js
   (orgProposalPreview, повторная сверка в orgSubmit). Сеть и Thunderbird не используются:
   XML строится программно, поддельный host хранит состояние «сервера» и журнал. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const SRC=n=>fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8');
class Fault extends Error{constructor(code){super(code);this.code=code;}}

/* ---------- разбор (wire) ---------- */
const wctx={URL,Intl};
vm.createContext(wctx);
for(const n of ['zones.js','core.js','meeting-wire.js','organizer-wire.js'])
  vm.runInContext(SRC(n),wctx,{filename:n});
const O=wctx.OrganizerWire;
const sample=O.proposalXml('probe');
const S=/xmlns:s="([^"]+)"/.exec(sample)[1], MM=/xmlns:m="([^"]+)"/.exec(sample)[1], T=/xmlns:t="([^"]+)"/.exec(sample)[1];
function node(local,attrs,children,text,ns){const n={namespaceURI:ns,localName:local,children:children||[],getAttribute:k=>Object.hasOwn(attrs||{},k)?String(attrs[k]):null};
  Object.defineProperty(n,'textContent',{get:()=>text!==undefined?text:n.children.map(c=>c.textContent).join('')});return n;}
const leaf=(tag,text)=>node(tag,{},[],String(text),T);
const box=e=>node('Mailbox',{},[leaf('EmailAddress',e)],undefined,T);
const keyNode=(id,ck)=>node('ItemId',{Id:id,ChangeKey:ck},[],undefined,T);
function envelope(op,child,extra=[]){
  const msg=node(op+'ResponseMessage',{ResponseClass:'Success'},[node('ResponseCode',{},[],'NoError',MM),child,...extra],undefined,MM);
  const resp=node(op+'Response',{},[node('ResponseMessages',{},[msg],undefined,MM)],undefined,MM);
  return {documentElement:node('Envelope',{},[node('Body',{},[resp],undefined,S)],undefined,S)};
}
const parserFor=(op,child,extra=[])=>({parseFromString:()=>envelope(op,child,extra)});
const items=(...list)=>node('Items',{},list,undefined,MM);
const code=f=>{try{f();}catch(e){return e.code;}return 'NO_THROW';};

function respItem(over={}){
  const kids=[keyNode(over.id||'r1',over.ck===undefined?'rck1':over.ck),
    node('ParentFolderId',{Id:over.folder||'inbox-1'},[],undefined,T),
    leaf('Subject',over.subject||'Планёрка'),
    leaf('InternetMessageId',over.internetId===undefined?'<RESP1@dept.invalid>':over.internetId)];
  if(over.link!==null){const l=over.link||{id:'m1',ck:'ck1'};kids.push(node('AssociatedCalendarItemId',l.ck===undefined?{Id:l.id}:{Id:l.id,ChangeKey:l.ck},[],undefined,T));}
  if(over.start!==undefined)kids.push(leaf('ProposedStart',over.start));
  if(over.end!==undefined)kids.push(leaf('ProposedEnd',over.end));
  if(over.responseType!==undefined)kids.push(leaf('ResponseType',over.responseType));
  if(over.from!==null)kids.push(node('From',{},[box(over.from||'b@dept.invalid')],undefined,T));
  return node(over.type||'MeetingResponse',{},kids,undefined,T);
}
const OK={id:'r1',folder:'inbox-1',internetId:'<RESP1@dept.invalid>'};
const read=(over={},expect={...OK})=>O.proposalMessage(parserFor('GetItem',items(respItem(over))),'',expect);

test('proposalXml: один элемент, только документированные FieldURI в заданном порядке',()=>{
  a.match(sample,/<m:GetItem><m:ItemShape><t:BaseShape>IdOnly<\/t:BaseShape><t:AdditionalProperties>/);
  const f=[...sample.matchAll(/FieldURI="([^"]+)"/g)].map(m=>m[1]);
  a.deepEqual(f,['item:ParentFolderId','item:Subject','message:InternetMessageId','meeting:AssociatedCalendarItemId','meeting:ProposedStart','meeting:ProposedEnd','meeting:ResponseType','message:From']);
  a.match(sample,/<t:ItemId Id="probe"\/><\/m:ItemIds><\/m:GetItem>/);
  a.doesNotMatch(sample,/item:Body|calendar:Start|IncludeMimeContent/);
});
test('proposalMessage: время нормализуется, связь и отправитель разбираются',()=>{
  const d=read({start:'2026-12-14T10:00:00Z',end:'2026-12-14T13:30:00+03:00',responseType:'Accept'});
  a.equal(d.id,'r1');a.equal(d.ck,'rck1');a.equal(d.folder,'inbox-1');
  a.equal(d.subject,'Планёрка');a.equal(d.internetId,'<RESP1@dept.invalid>');
  a.deepEqual({...d.link},{id:'m1',ck:'ck1'});
  a.deepEqual({...d.proposal},{start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'});
  a.equal(d.responseType,'Accept');a.equal(d.from,'b@dept.invalid');
});
test('proposalMessage: ответ без предложенного времени — не ошибка',()=>{
  const d=read({responseType:'Decline'});
  a.equal(d.proposal,null);a.equal(d.responseType,'Decline');
});
test('proposalMessage: половина предложения, обратный интервал и битая дата отвергаются',()=>{
  a.equal(code(()=>read({start:'2026-12-14T10:00:00Z'})),'InvalidResponse');
  a.equal(code(()=>read({end:'2026-12-14T10:00:00Z'})),'InvalidResponse');
  a.equal(code(()=>read({start:'2026-12-14T10:00:00Z',end:'2026-12-14T10:00:00Z'})),'InvalidDate');
  a.equal(code(()=>read({start:'2026-12-14T11:00:00Z',end:'2026-12-14T10:00:00Z'})),'InvalidDate');
  a.equal(code(()=>read({start:'2026-02-31T10:00:00Z',end:'2026-03-01T10:00:00Z'})),'InvalidDate');
});
test('proposalMessage: чужая папка и чужой Message-ID не принимаются',()=>{
  a.equal(code(()=>read({folder:'inbox-2'})),'WrongFolder');
  a.equal(code(()=>read({internetId:'<OTHER@dept.invalid>'})),'Stale');
  a.equal(code(()=>read({}, {...OK,internetId:'RESP1@dept.invalid'})),'NO_THROW','угловые скобки необязательны');
});
test('proposalMessage: приглашение вместо ответа и отсутствие связи — NotProposal',()=>{
  a.equal(code(()=>read({type:'MeetingRequest'})),'NotProposal');
  a.equal(code(()=>read({link:null})),'NotProposal');
  a.equal(code(()=>read({link:{id:''}})),'NotProposal');
});
test('proposalMessage: несколько элементов и слишком длинный Id отвергаются',()=>{
  const many=parserFor('GetItem',items(respItem(),respItem()));
  a.equal(code(()=>O.proposalMessage(many,'',OK)),'InvalidResponse');
  const bad=keyNode('x'.repeat(5000),'rck');
  const it=node('MeetingResponse',{},[bad,node('ParentFolderId',{Id:'inbox-1'},[],undefined,T),leaf('InternetMessageId','<RESP1@dept.invalid>'),node('AssociatedCalendarItemId',{Id:'m1'},[],undefined,T)],undefined,T);
  a.equal(code(()=>O.proposalMessage(parserFor('GetItem',items(it)),'',{...OK,id:'x'.repeat(5000)})),'InvalidId');
});
test('proposalMessage: неизвестный тип ответа и отсутствующий From безопасны',()=>{
  const d=read({responseType:'Delegated',from:null});
  a.equal(d.responseType,'Unknown');a.equal(d.from,'');
});

/* ---------- контроллер ---------- */
function boot(cfg={}){
  const calls=[],journals=new Map();let tokens=0;
  const st={ck:'ck1',start:'2026-12-14T09:00:00.000Z',end:'2026-12-14T09:30:00.000Z',mark:'',location:'',subject:'Планёрка',modify:cfg.modify!==false,remove:true};
  const msg={id:'r1',folder:'inbox-1',internetId:'<RESP1@dept.invalid>',subject:'Планёрка',link:{id:cfg.link||'m1',ck:'ck1'},
    start:'proposalStart' in cfg?cfg.proposalStart:'2026-12-14T10:00:00.000Z',end:'proposalEnd' in cfg?cfg.proposalEnd:'2026-12-14T10:30:00.000Z',type:cfg.msgType||'MeetingResponse'};
  const calItem=()=>{const kids=[keyNode('m1',st.ck),node('ParentFolderId',{Id:'cal-primary'},[],undefined,T),leaf('UID','u1'),leaf('Subject',st.subject),
    leaf('Start',st.start),leaf('End',st.end),leaf('IsAllDayEvent','false'),leaf('IsCancelled','false'),leaf('IsRecurring','false'),leaf('IsMeeting','true'),
    leaf('CalendarItemType','Single'),leaf('MyResponseType','Organizer'),leaf('MeetingRequestWasSent','true'),
    node('Organizer',{},[box('a@dept.invalid')],undefined,T),
    node('RequiredAttendees',{},[node('Attendee',{},[box('b@dept.invalid'),leaf('ResponseType','Accept'),leaf('LastResponseTime','2026-12-13T09:00:00Z')],undefined,T)],undefined,T),
    node('EffectiveRights',{},[leaf('Modify',st.modify?'true':'false'),leaf('Delete',st.remove?'true':'false')],undefined,T),
    node('ResponseObjects',{},[node('CancelCalendarItem',{},[],undefined,T)],undefined,T)];
  if(st.location)kids.push(leaf('Location',st.location));
  if(st.mark)kids.push(node('ExtendedProperty',{},[node('ExtendedFieldURI',{PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String'},[],undefined,T),leaf('Value',st.mark)],undefined,T));
  return node('CalendarItem',{},kids,undefined,T);};
  const respItemNode=()=>{const kids=[keyNode(msg.id,'rck1'),node('ParentFolderId',{Id:msg.folder},[],undefined,T),leaf('Subject',msg.subject),leaf('InternetMessageId',msg.internetId),
    node('AssociatedCalendarItemId',{Id:msg.link.id,ChangeKey:msg.link.ck},[],undefined,T)];
    if(msg.start)kids.push(leaf('ProposedStart',msg.start));if(msg.end)kids.push(leaf('ProposedEnd',msg.end));
    kids.push(leaf('ResponseType','Accept'),node('From',{},[box('b@dept.invalid')],undefined,T));
    return node(msg.type,{},kids,undefined,T);};
  const folderNode=body=>{const inbox=/DistinguishedFolderId Id="inbox"/.test(body);return node('Folders',{},[node(inbox?'Folder':'CalendarFolder',{},[node('FolderId',{Id:inbox?'inbox-1':'cal-primary'},[],undefined,T)],undefined,T)],undefined,MM);};
  const findRoot=()=>node('RootFolder',{IncludesLastItemInRange:'1',TotalItemsInView:cfg.requestMissing?'0':'1'},[node('Items',{},cfg.requestMissing?[]:[node(cfg.findType||'MeetingResponse',{},[keyNode('r1','rck1')],undefined,T)],undefined,T)],undefined,MM);
  const parse=text=>{
    if(text.includes('<m:GetFolder'))return envelope('GetFolder',folderNode(text));
    if(text.includes('<m:FindItem'))return envelope('FindItem',findRoot());
    if(text.includes('meeting:ProposedStart'))return envelope('GetItem',items(respItemNode()));
    if(text.includes('<m:GetItem'))return envelope('GetItem',items(calItem()));
    if(text.includes('<m:UpdateItem'))return envelope('UpdateItem',node('Items',{},[node('CalendarItem',{},[keyNode('m1',st.ck)],undefined,T)],undefined,MM));
    throw new Error('unexpected body '+text.slice(0,60));};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,
    rows:[{id:'m1',title:'Планёрка',a:'2026-12-14T09:00:00.000Z',cancelled:false,organizer:{address:'a@dept.invalid'},guests:[{address:'b@dept.invalid'}]}],
    c:{getProperty:()=>false}};
  const writes=[];
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>!cfg.ownerLost,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({parseFromString:parse}),uuid:()=>'tok-'+(++tokens),
    hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),
    saveJournal:async(bb,e)=>{journals.set(bb.hash,JSON.parse(JSON.stringify(e)));},
    async call(bb,auth,op,body){calls.push({op,body});
      if(op==='FindItem'&&!body.includes('<m:Restriction><t:IsEqualTo><t:FieldURI FieldURI="message:InternetMessageId"/><t:FieldURIOrConstant><t:Constant Value="&lt;RESP1@dept.invalid&gt;"/></t:FieldURIOrConstant></t:IsEqualTo></m:Restriction>'))throw new Fault('InvalidResponse');
      if(op==='GetItem'&&/meeting:ProposedStart/.test(body)&&!body.includes('<m:ItemIds><t:ItemId Id="r1"/></m:ItemIds>'))throw new Fault('InvalidResponse');
      if(op==='UpdateItem'){
        writes.push(body);
        if(cfg.throwOnWrite){const e=cfg.throwOnWrite(st);if(e)throw e;}
        if(!/NeverOverwrite/.test(body))throw new Fault('InvalidResponse');
        if(!new RegExp('ChangeKey="'+st.ck+'"').test(body))throw new Fault('ErrorIrresolvableConflict');
        const s=/<t:SetItemField><t:FieldURI FieldURI="calendar:Start"\/><t:CalendarItem><t:Start>([^<]+)<\/t:Start>/.exec(body);
        const e2=/<t:SetItemField><t:FieldURI FieldURI="calendar:End"\/><t:CalendarItem><t:End>([^<]+)<\/t:End>/.exec(body);
        if(s)st.start=s[1];if(e2)st.end=e2[1];
        const m=/<t:ExtendedProperty>.*?<t:Value>([a-f0-9]{64})<\/t:Value>/s.exec(body);if(m)st.mark=m[1];
        st.ck='ck2';
        if(cfg.commitThenThrow)throw new Fault('ErrorServerBusy');
      }
      return body;}};
  const c={URL,Intl,console};
  vm.createContext(c);
  for(const n of ['zones.js','core.js','meeting-wire.js','organizer-wire.js','roster-wire.js','planner-wire.js','meeting-controller.js','organizer-controller.js'])
    vm.runInContext(SRC(n),c,{filename:n});
  const ctl=new c.OrganizerController(host);
  const pending=()=>Object.values(journals.get('HASH-A')||{}).filter(e=>e.state==='pending');
  const sent=()=>Object.values(journals.get('HASH-A')||{}).filter(e=>e.state==='sent');
  const preview=()=>ctl.orgProposalPreview('a@dept.invalid','<RESP1@dept.invalid>');
  return {ctl,host,st,msg,calls,writes,pending,sent,preview};
}
const codeOf=async p=>p.then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));

test('поддельный host отвергает чужой Message-ID в FindItem и чужой Id в GetItem',async()=>{
  const {host}=boot();
  const wrongFind=wctx.MeetingWire.find('inbox-1','internet','<RESP10@dept.invalid>');
  await a.rejects(host.call(null,null,'FindItem',wrongFind),{code:'InvalidResponse'});
  await a.rejects(host.call(null,null,'GetItem',O.proposalXml('r10')),{code:'InvalidResponse'});
});

test('предпросмотр: время берётся из ответа участника, записи нет',async()=>{
  const h=boot();
  const v=await h.preview();
  a.equal(v.kind,'change');a.equal(v.owner,'a@dept.invalid');
  a.equal(v.start,'2026-12-14T10:00:00.000Z');a.equal(v.end,'2026-12-14T10:30:00.000Z');
  a.equal(v.old.start,'2026-12-14T09:00:00.000Z');
  a.deepEqual(JSON.parse(JSON.stringify(v.proposal)),{from:'b@dept.invalid',responseType:'Accept',start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'});
  a.deepEqual(JSON.parse(JSON.stringify(v.recipients)),['b@dept.invalid']);
  a.equal(h.writes.length,0,'ни одной записи до подтверждения');
  a.equal(h.pending().length,0);
});
test('подтверждение: одно обновление на всех, без Proposed* в запросе, проверка чтением',async()=>{
  const h=boot();
  const v=await h.preview();
  const r=await h.ctl.confirm(v.token);
  a.deepEqual({accepted:r.accepted,verified:r.verified,duplicate:r.duplicate},{accepted:true,verified:true,duplicate:false});
  a.equal(h.writes.length,1);
  const x=h.writes[0];
  a.match(x,/SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"/);
  a.match(x,/ConflictResolution="NeverOverwrite"/);
  a.match(x,/<t:FieldURI FieldURI="calendar:Start"\/><t:CalendarItem><t:Start>2026-12-14T10:00:00.000Z/);
  a.match(x,/<t:FieldURI FieldURI="calendar:End"\/><t:CalendarItem><t:End>2026-12-14T10:30:00.000Z/);
  a.doesNotMatch(x,/ProposedStart|ProposedEnd|CreateItem/);
  a.equal(h.st.start,'2026-12-14T10:00:00.000Z');
  a.equal(h.sent().length,1);a.equal(h.pending().length,0);
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired','токен одноразовый');
  a.equal(h.writes.length,1);
});
test('ответ без предложения времени и Equal-время не принимаются',async()=>{
  const none=boot({proposalStart:undefined,proposalEnd:undefined});
  a.equal((await codeOf(none.preview())).code,'NoProposal');
  const same=boot({proposalStart:'2026-12-14T09:00:00.000Z',proposalEnd:'2026-12-14T09:30:00.000Z'});
  a.equal((await codeOf(same.preview())).code,'NoChange');
  a.equal(none.writes.length+same.writes.length,0);
});
test('чужой элемент, папка и отсутствующее письмо блокируются до записи',async()=>{
  const alien=boot({link:'m2'});
  a.equal((await codeOf(alien.preview())).code,'NotOrganizer');
  const missing=boot({requestMissing:true});
  a.equal((await codeOf(missing.preview())).code,'RequestMissing');
  const wrong=boot({findType:'MeetingRequest'});
  a.equal((await codeOf(wrong.preview())).code,'NotProposal');
  const rights=boot({modify:false});
  a.equal((await codeOf(rights.preview())).code,'OrganizerRights');
  for(const h of [alien,missing,wrong,rights])a.equal(h.writes.length,0);
});
test('изменение письма или встречи после предпросмотра — Stale без записи',async()=>{
  const m=boot();
  const v=await m.preview();
  m.msg.start='2026-12-14T11:00:00.000Z';m.msg.end='2026-12-14T11:30:00.000Z';
  a.equal((await codeOf(m.ctl.confirm(v.token))).code,'Stale');
  a.equal(m.writes.length,0);
  const c=boot();
  const v2=await c.preview();
  c.st.ck='ck9';c.st.start='2026-12-14T08:00:00.000Z';
  a.equal((await codeOf(c.ctl.confirm(v2.token))).code,'Stale','версия встречи изменилась');
  a.equal(c.writes.length,0);
});
test('неподтверждённый результат сохраняет ожидание и проверяется чтением без повтора',async()=>{
  const h=boot({commitThenThrow:true});
  const v=await h.preview();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OrganizerUncertain');
  a.equal(h.writes.length,1,'отправка была одна');
  a.equal(h.pending().length,1,'ожидание сохранено');
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired');
  a.equal(h.writes.length,1,'автоповтора нет');
  const r=await h.ctl.orgRecover('a@dept.invalid','m1');
  a.equal(r.verified,true);a.equal(r.kind,'change');
  a.equal(h.pending().length,0);a.equal(h.sent().length,1);
  a.equal(h.writes.length,1,'повторной рассылки не было');
});
test('proposalMail: ответ без предложения не открывает решение, с предложением — открывает',async()=>{
  const none=boot({proposalStart:undefined,proposalEnd:undefined});
  a.equal(await none.ctl.proposalMail('acct1','<RESP1@dept.invalid>'),null);
  const h=boot();
  const p=await h.ctl.proposalMail('acct1','<RESP1@dept.invalid>');
  a.equal(p.key,'a@dept.invalid');a.equal(p.view.kind,'change');
  a.equal(p.view.start,'2026-12-14T10:00:00.000Z');
  a.equal(h.writes.length,0,'открытие письма ничего не отправляет');
});

test('неизвестный токен и смена владельца ящика блокируют подтверждение',async()=>{
  const bogus=boot();
  a.equal((await codeOf(bogus.ctl.confirm('no-such-token'))).code,'PreviewExpired');
  a.equal(bogus.writes.length,0);
  const lost=boot({ownerLost:true});
  a.equal((await codeOf(lost.preview())).code,'IdentityChanged');
  a.equal(lost.writes.length,0);
});
