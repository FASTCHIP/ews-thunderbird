'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid',json=JSON.stringify;
const before=['А','Б'],after=['Я & Ю','А'],expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(target=after,initial=before){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(json(['personal-edit-lock-v1',box.hash,row.id]));
  const s={box,alias,ck:'v',id:'i',folder:'f',subject:row.title,owner,start:row.a,end:row.b,location:'Зал',busy:'Busy',
    level:'Private',names:initial,version:162,calls:[],writes:[],entries:{},saves:0,journal:0};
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
        n('Sensitivity',s.level),...(s.names===null?[]:[n('Categories',s.names.map(x=>n('String',x)))]),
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
        Object.assign(s,{ck:'new',names:target},s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(s.strict&&op==='GetItem')a.equal(body,W.personalModifyRequest('i'));
      return '<synthetic/>';
    }});
  const c=restart(),{revision}=await c.personalInspect('k','i');s.calls.length=0;s.strict=true;
  return Object.assign(s,{c,restart,stage:()=>c.personalCategoriesStage('k','i',json(initial),json(target),revision),
    stageBusy:()=>c.personalBusyStage('k','i','Busy','Free',revision),confirm:t=>c.personalCategoriesConfirm(t),
    update:W.personalCategoriesUpdate('i','v',json(target))});
}
test('Общий замок до сверки, неизменность токена, один UpdateItem после резерва',async()=>{
  const s=await setup(),p=await s.stage(),other=await s.stageBusy();
  p.before.reverse();p.after.length=0;s.calls.length=0;s.entries.other={state:'sent'};
  const entered=new Promise(resolve=>s.enter=resolve);
  s.gate=new Promise(resolve=>s.release=resolve);
  const first=s.confirm(p.token);await entered;
  const count=s.journal;
  await a.rejects(s.c.personalBusyConfirm(other.token),uncertain);
  await a.rejects(s.c.personalCategoriesReconcile('k','i'),uncertain);
  await a.rejects(s.confirm(p.token),expired);
  a.equal(s.journal,count);a.deepEqual(s.calls,[]);s.release();
  a.deepEqual(structuredClone(await first),{owner,before,after,verified:true});
  a.deepEqual(s.calls,[...reads,'UpdateItem','GetItem']);a.deepEqual(s.writes,[s.update]);
  a.ok(Number.isSafeInteger(s.pending.at));
  a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'categories',item:'i',ck:'v',target:hash(json(after))});
  a.equal(s.saves,2);a.deepEqual(s.entries,{other:{state:'sent'}});
});
test('Длинный JSON, перестановка и очистка: только DeleteItemField допускает отсутствие',async()=>{
  for(const [initial,target,names=target] of [[[],['Я'.repeat(255),'А']], [before,before.toReversed()], [before,[],null], [before,[],[]]]){
    const s=await setup(target,initial),{token}=await s.stage();s.diff={names};
    a.deepEqual(structuredClone(await s.confirm(token)),{owner,before:initial,after:target,verified:true});
    a.deepEqual(s.writes,[s.update]);a.equal(s.update.includes('<t:DeleteItemField>'),!target.length);
    a.equal(s.pending.target,hash(json(target)));a.deepEqual(s.entries,{});
  }
});
test('Подмена, исходное отсутствие, версия, права и TB163+ блокируют запись и поглощают токен',async()=>{
  const x=await setup(),p=await x.stageBusy();await a.rejects(x.confirm(p.token),expired);await a.rejects(x.c.personalBusyConfirm(p.token),expired);
  for(const [change,code] of [[{names:before.toReversed()},'Stale'],[{subject:'Другое'},'Stale'],[{ck:'next'},'Stale'],
    [{names:null},'InvalidResponse'],[{owner:'other@example.invalid'},'WrongPrincipal'],[{box:null},'PreviewExpired'],
    [{version:163},'BETA_READONLY'],...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse'])]){
    const s=await setup(after,change.names===null?[]:before),{token}=await s.stage();
    if(change.box===null)s.box={...s.box};else Object.assign(s,change);
    await a.rejects(s.confirm(token),{code});await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
  const s=await setup(),{token}=await s.stage();s.onSave=()=>s.version=164;
  await a.rejects(s.confirm(token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Неверный ACK, порядок или другие поля контрольного GetItem оставляют резерв',async()=>{
  const changes=[{names:after.toReversed()},{names:null},{names:[]},{ck:'third'},{ck:'v'},{subject:'Иное'},{busy:'Free'},
    {level:'Normal'},{location:'Дом'},{start:'2028-02-29T09:15:00Z'},{end:'2028-02-29T10:15:00Z'},{id:'other'},
    {folder:'other'},{owner:'other@example.invalid'},{deny:'ItemModify'}];
  for(const fault of [{ackId:'other'},{ackCk:'v'},{ackCk:''},{duplicate:true},...changes.map(diff=>({diff})),
    {clear:true,diff:{names:null,level:'Normal'}},{clear:true,diff:{names:before}}]){
    const s=await setup(fault.clear?[]:after),{token}=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.confirm(token),expired);await a.rejects(s.stage(),uncertain);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem',...fault.diff?['GetItem']:[]]);
    a.deepEqual(s.writes,[s.update]);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('После перезапуска без кэша: только чтение, отсутствие требует цели [] и нового ChangeKey',async()=>{
  for(const target of [after,[]]){
    const s=await setup(target),{token}=await s.stage();s.lost=true;await a.rejects(s.confirm(token),uncertain);
    s.box.rows=[];const c=s.restart(),reconcile=()=>c.personalCategoriesReconcile('k','i');
    a.deepEqual(structuredClone(await c.personalEditPending('k')),{owner,items:[{id:'i',at:s.pending.at,field:'categories'}]});
    a.deepEqual(structuredClone(await c.personalDeletePending('k')),{owner,items:[]});
    await a.rejects(c.personalBusyReconcile('k','i'),{code:'JournalInvalid'});
    for(const [ck,names,state] of [['new',target,'target-present'],['new',after.toReversed(),'changed'],['v',before,'unchanged'],
      ['new',null,target.length?null:'target-present'],['v',null,null],['v',target,null],['new',[' А'],null]]){
      Object.assign(s,{ck,names});s.calls.length=0;
      if(state)a.deepEqual({...await reconcile()},{owner,state,verified:false});
      else await a.rejects(reconcile(),names===target?uncertain:{code:'InvalidResponse'});
      a.deepEqual(s.calls,reads);
    }
    s.version=163;s.calls.length=0;await a.rejects(reconcile(),{code:'BETA_READONLY'});a.deepEqual(s.calls,[]);
    a.deepEqual(s.entries[s.alias],s.pending);a.equal(s.saves,1);a.deepEqual(s.writes,[s.update]);
  }
});
