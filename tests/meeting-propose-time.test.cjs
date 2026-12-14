// tests/meeting-propose-time.test.cjs — «предложить другое время» (EWS propose new time).
// Провод: реальные xpi/core.js + xpi/meeting-wire.js (запрос и проверка данных).
// Контроллер: xpi/meeting-controller.js с поддельным host, но с РЕАЛЬНЫМ MeetingWire.reply,
// поэтому тело CreateItem проверяется по настоящему сериализатору.
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const ctx={URL,Intl};vm.createContext(ctx);for(const n of ['zones.js','core.js','meeting-wire.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx);const M=ctx.MeetingWire;
const T='http://schemas.microsoft.com/exchange/services/2006/types',SOAP='http://schemas.xmlsoap.org/soap/envelope/',MSG='http://schemas.microsoft.com/exchange/services/2006/messages';

// ---- мини-DOM ровно для разбора GetItem (никакого общего XML-парсера в тесте) ----
function el(ns,name,text='',attrs={},children=[]){const node={namespaceURI:ns,localName:name,children,getAttribute:k=>Object.hasOwn(attrs,k)?attrs[k]:null,getElementsByTagNameNS:()=>[]};Object.defineProperty(node,'textContent',{get(){return text+children.map(c=>c.textContent).join('')}});return node;}
const node=kids=>el(T,kids[0],'',{},kids[1]||[]);
function item({proposable=true,props={}}={}){
  const ro=el(T,'ResponseObjects','',{},[el(T,'AcceptItem'),el(T,'TentativelyAcceptItem'),el(T,'DeclineItem'),...(proposable?[el(T,'ProposeNewTime')]:[])]);
  const cal=el(T,'CalendarItem','',{},[
    el(T,'ItemId','',{Id:'inv-1',ChangeKey:'ck1'}),el(T,'ParentFolderId','',{Id:'cal-primary'}),
    el(T,'Subject','Совещание'),el(T,'Start','2030-02-01T09:00:00.000Z'),el(T,'End','2030-02-01T10:00:00.000Z'),
    el(T,'MyResponseType','NeedsAction'),el(T,'UID','UID-1'),el(T,'IsMeeting','true'),el(T,'CalendarItemType','Single'),
    el(T,'Organizer','',{},[el(T,'Mailbox','',{},[el(T,'EmailAddress','boss@dept.invalid')])]),
    el(T,'RequiredAttendees','',{},[el(T,'Attendee','',{},[el(T,'Mailbox','',{},[el(T,'EmailAddress','a@dept.invalid')])])]),
    ro]);
  for(const [k,v] of Object.entries(props))cal.children.push(el(T,k,v));
  return cal;
}
function getItemXml(cal){const body=el(SOAP,'Body','',{},[el(MSG,'GetItemResponse','',{},[el(MSG,'ResponseMessages','',{},[el(MSG,'GetItemResponseMessage','',{ResponseClass:'Success'},[el(MSG,'ResponseCode','NoError'),el(MSG,'Items','',{},[cal])])])])]);return el(SOAP,'Envelope','',{},[body]);}
const parserFor=node=>({parseFromString:()=>({documentElement:node})});

// ---- 1. провод: предложение времени в ответе ----
const P={start:'2030-02-01T14:00:00.000Z',end:'2030-02-01T15:00:00.000Z',comment:'После обеда & <удобнее>'};
test('ответ без предложения остаётся прежним XML: ни Body, ни Proposed*',()=>{
  const x=M.reply('accept','inv-1','ck1');
  a.doesNotMatch(x,/Proposed/);a.doesNotMatch(x,/<t:Body/);a.match(x,/^<\?xml version="1\.0" encoding="utf-8"\?><s:Envelope/);
  a.match(x,/<t:AcceptItem><t:ReferenceItemId Id="inv-1" ChangeKey="ck1"\/><\/t:AcceptItem>/);
  a.match(x,/MessageDisposition="SendAndSaveCopy"/);
});
test('предложение: порядок Body → ReferenceItemId → ProposedStart → ProposedEnd, комментарий экранирован',()=>{
  const x=M.reply('tentative','inv-1','ck"1',P);
  a.match(x,/<t:TentativelyAcceptItem>/);
  const iB=x.indexOf('<t:Body BodyType="Text">'),iR=x.indexOf('<t:ReferenceItemId'),iS=x.indexOf('<t:ProposedStart>'),iE=x.indexOf('<t:ProposedEnd>');
  a.ok(iB>0&&iB<iR&&iR<iS&&iS<iE,'порядок элементов');
  a.match(x,/После обеда &amp; &lt;удобнее&gt;/);
  a.match(x,/<t:ProposedStart>2030-02-01T14:00:00\.000Z<\/t:ProposedStart>/);
  a.match(x,/<\/t:AcceptItem>|<\/t:TentativelyAcceptItem>/);
  a.match(x,/MessageDisposition="SendAndSaveCopy"/);
});
test('пустой комментарий: Body нет, время есть',()=>{
  const x=M.reply('decline','inv-1','ck1',{start:P.start,end:P.end,comment:''});
  a.doesNotMatch(x,/<t:Body/);a.match(x,/ProposedStart/);a.match(x,/ProposedEnd/);
});
test('проверка предложения: границы, формат, ключи, длина комментария',()=>{
  a.throws(()=>M.reply('accept','i','c',{start:P.end,end:P.start}));                                   // конец раньше начала
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:P.start}));                                 // пустой интервал
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:'2030-03-05T14:00:00.000Z'}));              // больше 30 суток
  a.throws(()=>M.reply('accept','i','c',{start:'2030-02-01T14:00:00Z',end:P.end}));                    // не канонический ISO
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:P.end,subject:'x'}));                       // лишний ключ
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:P.end,comment:'x'.repeat(1025)}));          // комментарий 1025
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:P.end,comment:'bad\u0001'}));               // управляющий символ
  a.throws(()=>M.reply('accept','i','c',null));                                                       // null — не предложение
  a.equal(M.reply('accept','i','c',{start:P.start,end:P.end,comment:'  ok  '}).includes('>ok<'),true);// trim
  a.equal(M.proposal({start:P.start,end:P.end,comment:'x'.repeat(1024)}).comment.length,1024);        // граница 1024
});
test('details(): ProposeNewTime в ResponseObjects даёт proposable, без него — false',()=>{
  a.equal(M.details(parserFor(getItemXml(item())),'x','calendar').proposable,true);
  a.equal(M.details(parserFor(getItemXml(item({proposable:false}))),'x','calendar').proposable,false);
  const d=M.details(parserFor(getItemXml(item())),'x','calendar');
  a.deepEqual([...d.actions].sort(),['accept','decline','tentative']);
});

// ---- 2. контроллер: гейт по ResponseObjects, один POST, повтор не отправляет ----
const INV={id:'inv-1',ck:'ck1',folder:'cal-primary',kind:'calendar',isMeeting:true,org:'boss@dept.invalid',subject:'Совещание',
  start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',location:'Комната',
  guests:['a@dept.invalid'],resources:[],uid:'UID-1',cancelled:false,itemType:'Single',
  mine:'NeedsAction',actions:['accept','tentative','decline'],proposable:true,link:'',obsolete:false,processed:false,delegated:false,internetId:''};
const SOURCE={kind:'calendar',id:'inv-1'};
function boot(cfg={}){
  let tokens=0;const journals=new Map();const state={detail:{...INV,guests:[...INV.guests],actions:[...INV.actions]}};
  const count={CreateItem:0,GetItem:0,GetFolder:0,FindItem:0};const posted=[];const journalAtPost=[];
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const W={response:M.response,address:x=>String(x).toLowerCase(),messageId:M.messageId,
    reply:(act,id,ck,p,c)=>M.reply(act,id,ck,p,c),comment:v=>M.comment(v),           // РЕАЛЬНЫЙ сериализатор
    proposal:p=>M.proposal(p),
    folderRequest:(f,o)=>f+'|'+(o||''),parseFolder:()=>'cal-primary',
    detailsRequest:(id,kind)=>({id,kind}),details:()=>state.detail,
    find:()=>({}),found:()=>({id:state.detail.id}),parseWrite:()=>null,draft:()=>({}),create:()=>'create'};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[{id:'inv-1'}],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,credentials:async()=>({}),parser:()=>({}),
    uuid:()=>'tok-'+(++tokens),hash:s=>crypto.createHash('sha256').update(String(s)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),saveJournal:async(bb,e)=>{journals.set(bb.hash,JSON.parse(JSON.stringify(e)));},
    async call(bb,auth,op,body){count[op]=(count[op]||0)+1;
      if(op==='CreateItem'){posted.push(body);journalAtPost.push(JSON.parse(JSON.stringify(journals.get(bb.hash)||{})));if(cfg.throwOn){const e=cfg.throwOn();if(e)throw e;}}
      return op==='CreateItem'?{id:'inv-1'}:{};}};
  const c=vm.createContext({Ews:{Fault},MeetingWire:W,console});vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),c);
  return {ctl:new c.MeetingController(host),count,posted,state,journals,journalAtPost,journal:()=>JSON.parse(JSON.stringify(journals.get('HASH-A')||{}))};
}
test('без ProposeNewTime предложение отклоняется до любых команд записи',async()=>{
  const {ctl,count,state}=boot();state.detail.proposable=false;
  await a.rejects(()=>ctl.previewReply('a@dept.invalid',SOURCE,'accept',P),e=>e.code==='NotProposable');
  a.equal(count.CreateItem,0);a.equal(count.GetItem>0,true);
});
test('предпросмотр с предложением не пишет; подтверждение даёт ровно один CreateItem с Proposed*',async()=>{
  const {ctl,count,posted}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  a.deepEqual({...v.proposal},P);a.equal(count.CreateItem,0);a.equal(count.GetItem>0,true,'приглашение действительно прочитано');
  const r=await ctl.confirm(v.token);a.equal(r.accepted,true);a.equal(count.CreateItem,1);
  a.match(posted[0],/<t:ProposedStart>2030-02-01T14:00:00\.000Z<\/t:ProposedStart>/);
  a.match(posted[0],/<t:ProposedEnd>2030-02-01T15:00:00\.000Z<\/t:ProposedEnd>/);
  a.ok(posted[0].indexOf('<t:ReferenceItemId')<posted[0].indexOf('<t:ProposedStart'));
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='PreviewExpired');a.equal(count.CreateItem,1);
});
test('ответ без предложения отправляет прежний XML (нет Proposed*)',async()=>{
  const {ctl,count,posted}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'decline');
  a.equal(v.proposal,undefined);await ctl.confirm(v.token);a.equal(count.CreateItem,1);
  a.doesNotMatch(posted[0],/Proposed/);a.match(posted[0],/<t:DeclineItem>/);
});
test('негодное предложение отклоняется до сетевых команд записи',async()=>{
  const {ctl,count}=boot();
  for(const p of [{start:P.end,end:P.start},{start:'2030-02-01T14:00:00Z',end:P.end},{start:P.start,end:P.end,comment:'x'.repeat(1025)}])
    await a.rejects(()=>ctl.previewReply('a@dept.invalid',SOURCE,'accept',p),e=>e.code==='InvalidProposal');
  a.equal(count.CreateItem,0);
});
test('если сервер перестал разрешать предложение между предпросмотром и подтверждением — отказать, ноль записи',async()=>{
  const {ctl,count,state}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  state.detail.proposable=false;
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='NotProposable');
  a.equal(count.CreateItem,0);
});
test('неизменное приглашение без предложения и другое действие: InvalidAction не пишет',async()=>{
  const {ctl,count}=boot();
  await a.rejects(()=>ctl.previewReply('a@dept.invalid',SOURCE,'maybe',P),e=>e.code==='InvalidAction');
  a.equal(count.CreateItem,0);
});test('граница 30 суток: ровно 30 проходит, 30 суток + 1 мс — отказ',()=>{
  const day=86400000,start='2030-02-01T00:00:00.000Z';
  a.equal(M.proposal({start,end:new Date(Date.parse(start)+30*day).toISOString().replace(/\.\d{3}Z$/,'.000Z')}).start,start);
  a.throws(()=>M.proposal({start,end:new Date(Date.parse(start)+30*day+1).toISOString()}));
});
test('одиночный суррогат в комментарии отклоняется, пара — допустима',()=>{
  a.throws(()=>M.proposal({start:P.start,end:P.end,comment:'ok \uD83D'}));
  a.throws(()=>M.proposal({start:P.start,end:P.end,comment:'\uDE00 ok'}));
  a.equal(M.proposal({start:P.start,end:P.end,comment:'ok \uD83D\uDE00'}).comment,'ok \uD83D\uDE00');
});
test('ожидание записывается в журнал ДО POST и снимается после',async()=>{
  const {ctl,count,journal,journalAtPost}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  await ctl.confirm(v.token);
  a.equal(count.CreateItem,1);
  const at=journalAtPost[0],keys=Object.keys(at);
  a.equal(keys.length>0,true,'в момент POST журнал не пуст');
  a.equal(Object.values(at).every(e=>e.state==='pending'),true,'запись до POST — pending');
  const after=journal();a.equal(Object.values(after).every(e=>e.state==='sent'),true,'после успеха незавершённых записей нет');a.equal(Object.values(after).some(e=>e.state==='sent'),true,'успешная отправка записана');
});
test('потерянный ответ: автоповтора нет; повтор — только явным предпросмотром и с новым временем',async()=>{
  let thrown=false;
  const {ctl,count,posted}=boot({throwOn:()=>{if(!thrown){thrown=true;return Object.assign(new Error('timeout'),{code:'ETIMEDOUT'});}return null;}});
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='Uncertain');
  a.equal(count.CreateItem,1,'после обрыва автоповтора нет — ровно одна попытка');
  const again=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',{start:'2030-02-01T16:00:00.000Z',end:'2030-02-01T17:00:00.000Z'});
  a.equal(again.token!==v.token,true,'нужен новый предпросмотр');
  a.equal(count.CreateItem,1,'предпросмотр ничего не отправляет');
  await ctl.confirm(again.token);
  a.equal(count.CreateItem,2,'явный повтор по неизменному приглашению разрешён');
  a.match(posted[1],/<t:ProposedStart>2030-02-01T16:00:00\.000Z<\/t:ProposedStart>/);
});
test('потерянный ответ и изменённое приглашение: повтор блокируется без второго POST',async()=>{
  let thrown=false;
  const {ctl,count,state}=boot({throwOn:()=>{if(!thrown){thrown=true;return Object.assign(new Error('timeout'),{code:'ETIMEDOUT'});}return null;}});
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='Uncertain');
  state.detail.ck='ck2';state.detail.start='2030-02-01T09:30:00.000Z';
  const again=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',P);
  await a.rejects(()=>ctl.confirm(again.token),e=>e.code==='Uncertain');
  a.equal(count.CreateItem,1,'второй POST не отправлялся: версия приглашения изменилась');
});
test('ответ из письма (source.kind=request) с предложением проходит те же гейты',async()=>{
  const {ctl,count,posted,state}=boot();state.detail.internetId='mid@dept.invalid';
  const src={kind:'request',internetId:'mid@dept.invalid'};
  const v=await ctl.previewReply('a@dept.invalid',src,'tentative',P);
  a.deepEqual({...v.proposal},P);a.equal(count.CreateItem,0);
  await ctl.confirm(v.token);a.equal(count.CreateItem,1);
  a.match(posted[0],/<t:TentativelyAcceptItem>/);a.match(posted[0],/<t:ProposedStart>/);
});
