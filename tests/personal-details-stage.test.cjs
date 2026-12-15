'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const owner='me@example.invalid',hash=v=>createHash('sha256').update(v).digest('hex');
const reads=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...reads,'journal'];
const expired={code:'PreviewExpired'},busy={code:'Uncertain'};
async function setup(t){
  const row={id:'i',ck:'v',title:'Тема',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,'i']));
  const s={subject:row.title,location:'Зал',ck:row.ck,version:162},calls=[],writes=[];
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null});
  function parseFromString(){
    const op=calls.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
      n('Location',s.location),n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),
      n('IsRecurring','false'),n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(s.deny!==calls.length+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{calls.push(op);if(calls.length===s.at)s.change();};
  const c=new ctx.MeetingController({binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash,uuid:()=>'same',saveJournal:()=>writes.push('journal'),async readJournal(){
      step('journal');await s.wait;return s.busy?{[alias]:{state:'pending',personalOp:'location'}}:{};
    },credentials:async()=>step('auth'),async call(b,auth,op,body){
      if(!['GetFolder','GetItem'].includes(op))writes.push(op);
      if(s.strict)a.equal(body,[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),
        W.personalModifyRequest('i')][calls.length-calls.indexOf('auth')-1]);
      step(op);return '<synthetic/>';
    }});
  const {revision}=await c.personalInspect('k','i');calls.length=0;s.strict=true;
  const args=['k','i',s.subject,s.location,'Новая тема','',revision];
  const trace=(expected=order)=>a.deepEqual(calls.splice(0),expected);
  const stage=async()=>{const p=await c.personalDetailsStage(...args);trace();return p;};
  const take=token=>c.personalDetailsTake(token);
  t.after(()=>{trace([]);a.deepEqual(writes,[]);
    for(const map of [c.personalEdits,c.activePersonalEdits,c.journalQueues,c.locks])a.equal(map.size,0);});
  return Object.assign(s,{c,args,trace,stage,take});
}
test('Две строгие сверки, очистка места, подмена обеих пар не меняет токен',async t=>{
  const {c,args,trace,stage,take}=await setup(t);
  const expected={owner,before:{subject:'Тема',location:'Зал'},after:{subject:'Новая тема',location:''}};
  a.deepEqual(structuredClone(await c.personalDetailsCheck(...args)),expected);trace(reads);
  const p=await stage(),{token}=p,edit=c.personalEdits.get(token);
  a.equal(typeof token,'string');a.equal(edit.field,'details');a.deepEqual(structuredClone(p),{...expected,token});
  for(const [pair,out] of [[edit.expected,p.before],[edit.value,p.after]]){
    a.ok(Object.isFrozen(pair));a.notEqual(pair,out);out.subject='Подмена';out.location='Подмена';
  }
  const first=take(token);await a.rejects(take(token),expired);
  a.deepEqual(structuredClone(await first),expected);trace();await a.rejects(take(token),expired);
});
test('До журнала: строгие аргументы и обязательное изменение обоих полей',async t=>{
  const {c,args:v}=await setup(t);
  for(const args of [v.slice(1),[...v,undefined],v.with(4,v[2]),v.with(5,v[3]),v.with(4,''),v.with(6,'X'),
    ...[2,3,4,5].map(i=>v.with(i,'а\u202eб'))])await a.rejects(c.personalDetailsStage(...args),{code:'InvalidDraft'});
});
test('Очистка и смешение полей: чужой Discard не поглощает токен, чужой Take поглощает',async t=>{
  const {c,args,stage,take,trace}=await setup(t),{token}=await stage();
  a.equal(c.personalLocationDiscard(token),false);a.equal(c.personalDetailsDiscard(token),true);
  a.equal(c.personalDetailsDiscard(token),false);await a.rejects(take(token),expired);
  const other=await c.personalSubjectStage('k','i',args[2],args[4],args[6]);trace();
  a.equal(c.personalDetailsDiscard(other.token),false);await a.rejects(take(other.token),expired);
  const p=await stage();await a.rejects(c.personalDaysTake(p.token),expired);await a.rejects(take(p.token),expired);
});
test('Устаревшие тема, место и версия проверяются независимо',async t=>{
  const s=await setup(t);
  for(const i of [2,3,6]){
    await a.rejects(s.c.personalDetailsStage(...s.args.with(i,i===6?'0'.repeat(64):'Иное')),{code:'Stale'});
    s.trace(order.slice(0,5));
  }
  for(const field of ['subject','location','ck']){
    const {token}=await s.stage(),old=s[field];s[field]='Иное';
    await a.rejects(s.take(token),{code:'Stale'});s.trace(order.slice(0,5));s[field]=old;
    await a.rejects(s.take(token),expired);
  }
});
async function rejectAt(t,taking,prepare,error,count){
  const s=await setup(t),p=taking&&await s.stage();prepare(s);
  await a.rejects(taking?s.take(p.token):s.c.personalDetailsStage(...s.args),error);s.trace(order.slice(0,count));
  if(taking)await a.rejects(s.take(p.token),expired);
}
test('Чужое поле в журнале до чтения и при получении элемента',async t=>{
  for(const take of [false,true]){
    await rejectAt(t,take,s=>s.busy=true,busy,1);
    await rejectAt(t,take,s=>{s.at=5;s.change=()=>s.busy=true;},busy,6);
  }
});
test('Read и Modify обеих папок и элемента обязательны на каждой сверке',async t=>{
  for(const take of [false,true])for(const count of [3,4,5])for(const right of ['Read','Modify'])
    await rejectAt(t,take,s=>s.deny=count+right,{code:'InvalidResponse'},count);
});
test('Отзыв и TB163+ прерывают сверку без дальнейших чтений',async t=>{
  for(const take of [false,true])for(const at of [0,1,2,3,4,5,6])for(const blocked of [true,false]){
    if(!take&&!at&&!blocked)continue;
    await rejectAt(t,take,s=>{
      s.at=at;s.change=()=>blocked?s.version=163:s.c.revokePreviews('k');if(!at)s.change();
    },blocked?{code:'BETA_READONLY'}:expired,at);
  }
});
test('Одновременный Take другого токена того же события отклонён до журнала',async t=>{
  const s=await setup(t),p=await s.stage(),q=await s.stage();let release;
  s.wait=new Promise(resolve=>{release=resolve;});const first=s.take(p.token);
  const second=a.rejects(s.take(q.token),busy);release();await second;await first;s.trace();
  await a.rejects(s.take(q.token),expired);
});
