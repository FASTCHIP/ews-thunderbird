'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid';
const before='Private',after='Normal',expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,row.id]));
  const s={box,alias,ck:'v',id:'i',folder:'f',subject:row.title,owner,start:row.a,end:row.b,location:'Зал',busy:'Busy',
    level:before,version:162,calls:[],writes:[],entries:{},saves:0,journal:0};
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {m,t,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.calls.at(-1),update=op==='UpdateItem',kind=op==='GetFolder'?'Folder':'Item';
    const fields=update?[n('ItemId',[],{Id:s.ackId??'i',ChangeKey:s.ackCk??'new'})]:
      kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
        n('ItemId',[],{Id:s.id,ChangeKey:s.ck}),n('ParentFolderId',[],{Id:s.folder}),n('Subject',s.subject),
        n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
        n('IsAllDayEvent','false'),n('Start',s.start),n('End',s.end),n('LegacyFreeBusyStatus',s.busy),n('Location',s.location),
        ...(s.level===null?[]:[n('Sensitivity',s.level)]),
        n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict&&!update)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',update&&s.duplicate?[msg,msg]:[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const restart=()=>new ctx.MeetingController({hash,uuid:()=>'token',binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>s.calls.push('auth'),
    readJournal:async()=>{s.journal++;s.enter?.();await s.gate;return structuredClone(s.entries);},
    saveJournal:async(_,entries)=>{s.saves++;s.entries=structuredClone(entries);s.onSave?.();},
    async call(b,auth,op,body){
      s.calls.push(op);
      if(op==='UpdateItem'){
        s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
        Object.assign(s,{ck:'new',level:after},s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(s.strict&&op==='GetItem')a.equal(body,W.personalModifyRequest('i'));
      return '<synthetic/>';
    }});
  const c=restart(),{revision}=await c.personalInspect('k','i');s.calls.length=0;s.strict=true;
  return Object.assign(s,{c,restart,stage:()=>c.personalSensitivityStage('k','i',before,after,revision),
    stageBusy:()=>c.personalBusyStage('k','i','Busy','Free',revision),confirm:t=>c.personalSensitivityConfirm(t),
    update:W.personalSensitivityUpdate('i','v',after)});
}
test('Общий замок до чтений, резерв до единственного UpdateItem, снятие после GetItem',async()=>{
  const s=await setup(),{token}=await s.stage(),other=await s.stageBusy();
  s.calls.length=0;s.entries.other={state:'sent'};
  const entered=new Promise(resolve=>s.enter=resolve);
  s.gate=new Promise(resolve=>s.release=resolve);
  const first=s.confirm(token);
  await entered;
  const count=s.journal;
  await Promise.all([a.rejects(s.c.personalBusyConfirm(other.token),uncertain),a.rejects(s.confirm(token),expired)]);
  a.equal(s.journal,count);a.deepEqual(s.calls,[]);s.release();
  a.deepEqual({...await first},{owner,before,after,verified:true});await a.rejects(s.confirm(token),expired);
  a.deepEqual(s.calls,[...reads,'UpdateItem','GetItem']);a.deepEqual(s.writes,[s.update]);
  a.ok(Number.isSafeInteger(s.pending.at));
  a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'sensitivity',item:'i',ck:'v',target:hash(after)});
  a.equal(s.saves,2);a.deepEqual(s.entries,{other:{state:'sent'}});
});
test('Подмена поля или привязки, изменение прав, версии и уровня поглощают токен',async()=>{
  const x=await setup(),p=await x.stageBusy();x.calls.length=0;
  await a.rejects(x.confirm(p.token),expired);await a.rejects(x.c.personalBusyConfirm(p.token),expired);a.deepEqual(x.calls,[]);
  for(const [change,code] of [[{level:'Personal'},'Stale'],[{subject:'Другое'},'Stale'],[{ck:'next'},'Stale'],
    [{level:null},'InvalidResponse'],[{level:'Unknown'},'InvalidResponse'],[{owner:'other@example.invalid'},'WrongPrincipal'],
    [{box:null},'PreviewExpired'],[{version:163},'BETA_READONLY'],
    ...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse'])]){
    const s=await setup(),{token}=await s.stage();if(change.box===null)s.box={...s.box};else Object.assign(s,change);
    await a.rejects(s.confirm(token),{code});await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
  const s=await setup(),{token}=await s.stage();s.onSave=()=>s.version=164;
  await a.rejects(s.confirm(token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Неверный ACK или расхождение полей при контрольном чтении оставляют резерв',async()=>{
  const changes=[{level:before},{level:null},{level:'Unknown'},{ck:'third'},{ck:'v'},{subject:'Иное'},{busy:'Free'},
    {location:'Дом'},{start:'2028-02-29T09:15:00Z'},{end:'2028-02-29T10:15:00Z'},{id:'other'},{folder:'other'},
    {owner:'other@example.invalid'},{deny:'ItemModify'}];
  for(const fault of [{ackId:'other'},{ackCk:'v'},{ackCk:''},{duplicate:true},...changes.map(diff=>({diff}))]){
    const s=await setup(),{token}=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.confirm(token),expired);await a.rejects(s.stage(),uncertain);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem',...fault.diff?['GetItem']:[]]);
    a.deepEqual(s.writes,[s.update]);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('После потери ответа без кэша: только метаданные правки, сверка без записи',async()=>{
  const s=await setup(),{token}=await s.stage();s.lost=true;await a.rejects(s.confirm(token),uncertain);
  s.box.rows=[];const c=s.restart(),reconcile=()=>c.personalSensitivityReconcile('k','i');
  s.calls.length=0;
  a.deepEqual(structuredClone(await c.personalEditPending('k')),{owner,items:[{id:'i',at:s.pending.at,field:'sensitivity'}]});
  a.deepEqual(structuredClone(await c.personalDeletePending('k')),{owner,items:[]});
  await a.rejects(c.personalBusyReconcile('k','i'),{code:'JournalInvalid'});a.deepEqual(s.calls,[]);
  for(const [ck,level,state] of [['new',after,'target-present'],['new','Confidential','changed'],['v',before,'unchanged']]){
    Object.assign(s,{ck,level});s.calls.length=0;a.deepEqual({...await reconcile()},{owner,state,verified:false});a.deepEqual(s.calls,reads);
  }
  s.level=after;await a.rejects(reconcile(),uncertain);s.ck='new';
  for(const level of [null,'',' Normal','Unknown']){s.level=level;await a.rejects(reconcile(),{code:'InvalidResponse'});}
  a.deepEqual(s.entries[s.alias],s.pending);a.equal(s.saves,1);a.deepEqual(s.writes,[s.update]);
  s.entries[s.alias].personalOp='busy';s.calls.length=0;await a.rejects(reconcile(),{code:'JournalInvalid'});a.deepEqual(s.calls,[]);
});
