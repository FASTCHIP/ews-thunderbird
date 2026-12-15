'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid';
const before={subject:'Планы',location:'Зал'},after={subject:'А & Б',location:'<Дом>'};
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'},reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(target=after){
  const row={id:'i',ck:'v',title:before.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,'i']));
  const s={box,alias,...before,ck:'v',busy:'Busy',version:162,calls:[],writes:[],entries:{},saves:0};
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
        n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
        n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
        n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),n('LegacyFreeBusyStatus',s.busy),
        ...(s.location===null?[]:[n('Location',s.location)]),
        n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(s.strict&&!update)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,String(s.deny!==kind+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',update&&s.duplicate?[msg,msg]:[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const restart=()=>new ctx.MeetingController({hash,uuid:()=>'token',binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>s.calls.push('auth'),readJournal:async()=>structuredClone(s.entries),
    saveJournal:async(_,entries)=>{s.saves++;s.entries=structuredClone(entries);s.onSave?.();},
    async call(b,auth,op,body){
      s.calls.push(op);
      if(op==='UpdateItem'){
        s.writes.push(body);s.pending=structuredClone(s.entries[alias]);Object.assign(s,{ck:'new'},target,s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(s.strict&&op==='GetItem')a.equal(body,W.personalModifyRequest('i'));
      return '<synthetic/>';
    }});
  const c=restart(),{revision}=await c.personalInspect('k','i');s.calls.length=0;s.strict=true;
  return Object.assign(s,{c,restart,stage:()=>c.personalDetailsStage('k','i',before.subject,before.location,target.subject,target.location,revision),
    stageBusy:()=>c.personalBusyStage('k','i','Busy','Free',revision),confirm:t=>c.personalDetailsConfirm(t)});
}
test('Общий замок, одноразовый токен, резерв до отправки и полные байты UpdateItem',async()=>{
  for(const target of [after,{...after,location:''},{subject:'Я'.repeat(255),location:'Ю'.repeat(255)}]){
    const s=await setup(target),p=await s.stage(),other=await s.stageBusy();s.calls.length=0;
    p.after.subject='Подмена';p.after.location='Подмена';if(!target.location)s.diff={location:null};
    const wire=s.c.W,builds=[];
    s.c.W={...wire,personalDetailsUpdate(...args){
      builds.push({args,reserve:s.entries[s.alias]});return wire.personalDetailsUpdate(...args);
    }};
    const result=s.confirm(p.token);
    await a.rejects(s.c.personalBusyConfirm(other.token),uncertain);
    await a.rejects(s.c.personalDetailsReconcile('k','i'),uncertain);
    await a.rejects(s.confirm(p.token),expired);
    a.deepEqual(structuredClone(await result),{owner,before,after:target,verified:true});
    a.deepEqual(s.calls,[...reads,'UpdateItem','GetItem']);
    const xml='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
      '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
      '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone"><m:ItemChanges><t:ItemChange><t:ItemId Id="i" ChangeKey="v"/><t:Updates>'+
      `<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>${target.subject.replace('&','&amp;')}</t:Subject></t:CalendarItem></t:SetItemField>`+
      (target.location?`<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>${target.location.replace('<','&lt;').replace('>','&gt;')}</t:Location></t:CalendarItem></t:SetItemField>`:
        '<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>')+
      '</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>';
    a.deepEqual(s.writes,[xml]);a.ok(Number.isSafeInteger(s.pending.at));
    a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'details',item:'i',ck:'v',target:hash(JSON.stringify([target.subject,target.location]))});
    a.deepEqual(builds,[{args:['i','v',target.subject,target.location],reserve:s.pending}]);
    a.equal(s.saves,2);a.deepEqual(s.entries,{});
  }
});
test('Права, версия и TB163+ проверяются повторно',async()=>{
  for(const [change,code] of [[{subject:'Иное'},'Stale'],[{location:'Дом'},'Stale'],[{ck:'next'},'Stale'],
    [{version:163},'BETA_READONLY'],...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse'])]){
    const s=await setup(),{token}=await s.stage();Object.assign(s,change);
    await a.rejects(s.confirm(token),{code});await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
  const s=await setup(),{token}=await s.stage();s.onSave=()=>s.version=164;
  await a.rejects(s.confirm(token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Резерв принимает только каноническую пару',async()=>{
  for(const raw of ['["А", "Б"]','["А"]','["А","Б",0]','["","Б"]','[" А","Б"]','["А","Б "]','["А",null]','["А","Б\u202e"]']){
    const s=await setup(),{token}=await s.stage(),reserve=s.c.personalSubjectReserve.bind(s.c);
    s.c.personalSubjectReserve=(b,id,ck,target,guard)=>reserve(b,id,ck,raw,guard);
    await a.rejects(s.confirm(token),{code:'InvalidDraft'});a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
});
test('Ошибки ACK и несовпадение любого поля контрольного чтения сохраняют резерв',async()=>{
  for(const fault of [{ackId:'other'},{ackCk:'v'},{ackCk:''},{duplicate:true},
    ...[{subject:'Иное'},{location:'Дом'},{location:null},{ck:'third'},{ck:'v'},{busy:'Free'},{deny:'ItemModify'}].map(diff=>({diff}))]){
    const s=await setup(),{token}=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.confirm(token),expired);await a.rejects(s.stageBusy(),uncertain);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem',...fault.diff?['GetItem']:[]]);
    a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('Потеря ответа: чтение без кэша не устанавливает автора и не снимает резерв',async()=>{
  for(const target of [after,{...after,location:''}]){
    const s=await setup(target),{token}=await s.stage();s.lost=true;await a.rejects(s.confirm(token),uncertain);
    s.box.rows=[];const c=s.restart(),read=()=>c.personalDetailsReconcile('k','i');
    const pending=()=>c.personalEditPending('k').then(value=>structuredClone(value));
    const projection={owner,items:[{id:'i',at:s.pending.at,field:'details'}]};
    s.calls.length=0;
    a.deepEqual(await pending(),projection);
    a.deepEqual(structuredClone(await c.personalDeletePending('k')),{owner,items:[]});
    a.deepEqual(s.calls,[]);
    await a.rejects(c.personalBusyReconcile('k','i'),{code:'JournalInvalid'});
    for(const [ck,pair,state] of [['new',{...target,location:target.location||null},'target-present'],['v',before,'unchanged'],
      ['new',{...target,subject:'Иное'},'changed'],['new',{...target,location:'Дом'},'changed']]){
      Object.assign(s,{ck},pair);s.calls.length=0;
      a.deepEqual({...await read()},{owner,state,verified:false});a.deepEqual(s.calls,reads);
    }
    Object.assign(s,target,{ck:'v'});await a.rejects(read(),uncertain);
    a.deepEqual(await pending(),projection);
    for(const diff of [{subject:' Тема'},{location:'Зал\u202e'}]){
      Object.assign(s,target,{ck:'new'},diff);await a.rejects(read(),{code:'InvalidResponse'});
    }
    s.version=163;s.calls.length=0;await a.rejects(read(),{code:'BETA_READONLY'});a.deepEqual(s.calls,[]);
    a.deepEqual(s.entries[s.alias],s.pending);a.equal(s.saves,1);a.equal(s.writes.length,1);
  }
});
