'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(before='15',after='off'){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,row.id]));
  const s={box,alias,ck:'v',subject:row.title,owner,busy:'Busy',flag:String(before!=='off'),minutes:before==='off'?'15':before,
    calls:[],writes:[],entries:{},saves:0};
  const ctx=vm.createContext({writeRestricted:()=>!!s.block});vm.runInContext(source,ctx);
  const {m,t,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.calls.at(-1),update=op==='UpdateItem',kind=op==='GetFolder'?'Folder':'Item';
    const fields=update?[n('ItemId',[],{Id:s.ackId??'i',ChangeKey:s.ackCk??'new'})]:
      kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
        n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
        n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
        n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),n('LegacyFreeBusyStatus',s.busy),
        n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(!update&&kind==='Item'){
      if(s.flag!==undefined)fields.push(n('ReminderIsSet',s.flag));
      if(s.minutes!==undefined)fields.push(n('ReminderMinutesBeforeStart',s.minutes));
    }
    if(s.strict&&!update)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',update&&s.duplicate?[msg,msg]:[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  s.restart=()=>new ctx.MeetingController({hash,uuid:()=>'token',binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>s.calls.push('auth'),readJournal:async()=>structuredClone(s.entries),
    saveJournal:async(_,entries)=>{s.saves++;s.entries=structuredClone(entries);s.onSave?.();},
    async call(b,auth,op,body){
      s.calls.push(op);
      if(op==='UpdateItem'){
        s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
        Object.assign(s,{ck:'new',flag:String(after!=='off'),minutes:after==='off'?before:after},s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(s.strict&&op==='GetItem')a.equal(body,W.personalModifyRequest('i'));
      return '<synthetic/>';
    }});
  const ctl=s.restart(),{revision}=await ctl.personalInspect('k','i');s.calls.length=0;s.strict=true;
  return Object.assign(s,{ctl,revision,stage:()=>ctl.personalReminderStage('k','i',before,after,revision),
    confirm:t=>ctl.personalReminderConfirm(t),update:W.personalReminderUpdate('i','v',after)});
}
test('Резерв до единственного UpdateItem, выключение с остатком и без, ноль и предел минут',async()=>{
  for(const [before,after,minutes] of [['15','off','15'],['0','off',undefined],['off','0','0'],['0','20100','20100']]){
    const s=await setup(before,after),p=await s.stage();s.diff={minutes};p.after='42';
    a.deepEqual({...await s.confirm(p.token)},{owner,before,after,verified:true});
    await a.rejects(s.confirm(p.token),expired);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem','GetItem']);a.deepEqual(s.writes,[s.update]);
    a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'reminder',item:'i',ck:'v',target:hash(after)});
    a.equal(s.saves,2);a.deepEqual(s.entries,{});
  }
});
test('Повторная сверка прав, TB163+, привязки, версии и напоминания поглощает токен при отказе',async()=>{
  for(const [change,code] of [[{minutes:'16'},'Stale'],[{subject:'Другое'},'Stale'],[{ck:'next'},'Stale'],
    [{owner:'other@example.invalid'},'WrongPrincipal'],[{box:null},'PreviewExpired'],[{block:true},'BETA_READONLY'],
    [{flag:undefined},'InvalidResponse'],...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse'])]){
    const s=await setup(),{token}=await s.stage();if(change.box===null)s.box={...s.box};else Object.assign(s,change);
    await a.rejects(s.confirm(token),{code});await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
  const s=await setup(),{token}=await s.stage();s.onSave=()=>s.block=true;
  await a.rejects(s.confirm(token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Чужой токен и общий замок до чтений',async()=>{
  const s=await setup(),busy=()=>s.ctl.personalBusyStage('k','i','Busy','Free',s.revision);
  const wrong=await busy();await a.rejects(s.confirm(wrong.token),expired);await a.rejects(s.ctl.personalBusyConfirm(wrong.token),expired);
  const p=await s.stage(),q=await busy();s.calls.length=0;
  await Promise.all([s.confirm(p.token),a.rejects(s.ctl.personalBusyConfirm(q.token),uncertain),a.rejects(s.ctl.personalReminderReconcile('k','i'),uncertain)]);
  a.deepEqual(s.calls,[...reads,'UpdateItem','GetItem']);
});
test('Потеря ответа, неверный ACK или проекция GetItem оставляют резерв',async()=>{
  for(const fault of [{lost:true},{duplicate:true},{ackId:'other'},{ackCk:'v'},{ackCk:''},
    ...[{flag:undefined},{flag:'true'},{minutes:'015'},{ck:'third'},{subject:'Иное'},{busy:'Free'},{deny:'ItemModify'}].map(diff=>({diff})),
    ...[undefined,'1','00'].map(minutes=>({enable:true,diff:{minutes}}))]){
    const s=fault.enable?await setup('off','0'):await setup(),{token}=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.confirm(token),expired);await a.rejects(s.stage(),uncertain);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem',...fault.diff?['GetItem']:[]]);
    a.deepEqual(s.writes,[s.update]);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('Сверка после перезапуска без кэша не подтверждает и не снимает резерв',async()=>{
  const s=await setup(),{token}=await s.stage();s.lost=true;await a.rejects(s.confirm(token),uncertain);
  s.box.rows=[];const ctl=s.restart(),run=()=>ctl.personalReminderReconcile('k','i');
  a.deepEqual(structuredClone(await ctl.personalEditPending('k')),{owner,items:[{id:'i',at:s.pending.at,field:'reminder'}]});
  a.deepEqual(structuredClone(await ctl.personalDeletePending('k')),{owner,items:[]});
  for(const [ck,flag,minutes,state] of [['new','false','0','target-present'],['new','true','0','changed'],['v','true','15','unchanged']]){
    Object.assign(s,{ck,flag,minutes});s.calls.length=0;a.deepEqual({...await run()},{owner,state,verified:false});a.deepEqual(s.calls,reads);
  }
  s.flag='false';await a.rejects(run(),uncertain);
  for(const [flag,minutes] of [[undefined,'0'],['true',undefined],['false','015']]){
    Object.assign(s,{ck:'new',flag,minutes});await a.rejects(run(),{code:'InvalidResponse'});
  }
  a.deepEqual(s.entries[s.alias],s.pending);a.equal(s.saves,1);a.deepEqual(s.writes,[s.update]);
  s.entries[s.alias].personalOp='busy';s.calls.length=0;await a.rejects(run(),{code:'JournalInvalid'});a.deepEqual(s.calls,[]);
});
