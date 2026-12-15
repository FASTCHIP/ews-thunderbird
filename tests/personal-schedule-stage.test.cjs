'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',zone='Eastern Standard Time',hash=v=>createHash('sha256').update(v).digest('hex');
const reads=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...reads,'journal'],expired={code:'PreviewExpired'};
async function setup(t){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2025-01-15T14:00:00Z',b:'2025-01-15T15:00:00Z',startTz:zone};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,'i']));
  const s={version:162,owner,ck:row.ck,subject:row.title,location:'Зал',start:row.a,end:row.b,startTz:zone,endTz:zone};
  const ctx=vm.createContext({Intl,writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {Ews:{m,t:ns,soap},OccurrenceController}=ctx.makeEwsRuntime(URL);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null});
  const calls=[],writes=[];
  function parseFromString(){
    const op=calls.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
      n('Location',s.location),n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),
      n('IsRecurring','false'),n('IsAllDayEvent','false'),n('Start',s.start),n('End',s.end),
      n('StartTimeZone',[],{Id:s.startTz}),n('EndTimeZone',[],{Id:s.endTz}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(s.deny!==calls.length+r)))));
    const result=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),result],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{calls.push(op);if(calls.length===s.at)s.change();};
  const c=new OccurrenceController({binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash,uuid:()=>'12345678-1234-4234-8123-123456789abc',saveJournal:()=>writes.push('journal'),
    async readJournal(){step('journal');return s.busy?{[alias]:{state:'pending',personalOp:'location'}}:{};},
    credentials:async()=>step('auth'),async call(b,auth,op,body){
      if(!['GetFolder','GetItem'].includes(op))writes.push(op);
      if(s.strict)a.equal(body,[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),
        W.personalModifyRequest('i')][calls.length-calls.indexOf('auth')-1]);
      step(op);return '<synthetic/>';
    }});
  const W=c.W,trace=(expected=order)=>a.deepEqual(calls.splice(0),expected);
  const v=await c.personalInspect('k','i');trace(reads);s.strict=true;
  const args=['k','i',v.subject,v.location,v.start,v.end,zone,'Новые планы','','2025-07-15T09:15','2025-07-15T10:30',v.revision];
  const stage=async()=>{const p=await c.personalScheduleStage(...args);trace();return p;};
  t.after(()=>{trace([]);a.deepEqual(writes,[]);
    for(const map of [c.personalEdits,c.activePersonalEdits,c.journalQueues,c.locks])a.equal(map.size,0);});
  return Object.assign(s,{c,args,trace,stage,take:token=>c.personalScheduleTake(token)});
}
test('Результат Check с токеном; подмена вложенных данных не влияет на одноразовый Take',async t=>{
  const {c,args,stage,take,trace}=await setup(t);
  a.equal(c.personalScheduleStage.length,12);
  const expected=structuredClone(await c.personalScheduleCheck(...args));trace(reads);
  const p=await stage(),{token}=p;
  a.equal(typeof token,'string');a.equal(c.personalEdits.get(token).field,'schedule');
  a.deepEqual(structuredClone(p),{...expected,token});
  for(const part of [p.before,p.after])for(const key of Object.keys(part))part[key]='подмена';
  p.zoneId='UTC';p.owner='чужой';
  const first=take(token);await a.rejects(take(token),expired);
  a.deepEqual(structuredClone(await first),expected);trace();await a.rejects(take(token),expired);
});
test('Арность, типы и неверный черновик до журнала',async t=>{
  const {c,args:v}=await setup(t);
  for(const args of [v.slice(1),[...v,undefined],...v.map((x,i)=>v.with(i,[x])),v.with(11,'x'),
    v.with(7,v[2]),v.with(8,v[3]),v.with(6,' UTC'),v.with(9,'2025-02-29T10:00')])
    await a.rejects(c.personalScheduleStage(...args),{code:'InvalidDraft'});
});
test('Чужой Discard сохраняет токен, чужой Take расходует в обе стороны',async t=>{
  const {c,args,stage,take,trace}=await setup(t),p=await stage();
  a.equal(c.personalDescriptionDiscard(p.token),false);a.equal(c.personalScheduleDiscard(p.token),true);
  a.equal(c.personalScheduleDiscard(p.token),false);await a.rejects(take(p.token),expired);
  const q=await stage();await a.rejects(c.personalDescriptionTake(q.token),expired);await a.rejects(take(q.token),expired);
  const r=await c.personalDetailsStage('k','i',args[2],args[3],args[7],args[8],args[11]);trace();
  a.equal(c.personalScheduleDiscard(r.token),false);await a.rejects(take(r.token),expired);
  await a.rejects(c.personalDetailsTake(r.token),expired);
});
for(const taking of [false,true])test(`${taking?'Take':'Stage'}: версия, значения, зоны, владелец, права и блокировки`,async t=>{
  const s=await setup(t);
  async function reject(change,code,count){
    const p=taking&&await s.stage(),saved={...s};Object.assign(s,change);
    await a.rejects(taking?s.take(p.token):s.c.personalScheduleStage(...s.args),{code});s.trace(order.slice(0,count));
    Object.assign(s,saved,{deny:null,busy:false,at:null});
    if(taking)await a.rejects(s.take(p.token),expired);
  }
  if(!taking)await reject({args:s.args.with(11,'0'.repeat(64))},'Stale',5);
  for(const change of [{ck:'v2'},{subject:'Другое'},{location:'Дом'},{start:'2025-01-15T14:10:00Z'},
    {end:'2025-01-15T15:10:00Z'},{startTz:'America/New_York'},{endTz:'America/New_York'}])await reject(change,'Stale',5);
  await reject({owner:'other@example.invalid'},'WrongPrincipal',5);
  for(const at of [3,4,5])for(const right of ['Read','Modify'])await reject({deny:at+right},'InvalidResponse',at);
  await reject({busy:true},'Uncertain',1);await reject({at:5,change:()=>s.busy=true},'Uncertain',6);
  await reject({version:163},'BETA_READONLY',0);
  for(const at of [1,5,6]){
    await reject({at,change:()=>s.version=163},'BETA_READONLY',at);
    await reject({at,change:()=>s.c.revokePreviews('k')},'PreviewExpired',at);
  }
});
test('Два токена одного события нельзя взять одновременно',async t=>{
  const {stage,take,trace}=await setup(t),p=await stage(),q=await stage();
  const first=take(p.token);await a.rejects(take(q.token),{code:'Uncertain'});
  await first;trace();await a.rejects(take(q.token),expired);
});
