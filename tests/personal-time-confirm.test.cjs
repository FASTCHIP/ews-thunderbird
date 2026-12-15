'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const hash=v=>require('node:crypto').createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',zoneId='Eastern Standard Time',expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const before={start:'2025-01-15T14:00:00.000Z',end:'2025-01-15T15:00:00.000Z'};
const after={start:'2025-07-15T13:15:00.000Z',end:'2025-07-15T14:30:00.000Z'};
const ctx=vm.createContext({Intl});
const controller=fs.readFileSync('xpi/meeting-controller.js','utf8');
for(const file of ['zones','recurrence','core','meeting-wire'])
  vm.runInContext(fs.readFileSync(`xpi/${file}.js`,'utf8'),ctx,{filename:file});
async function setup(){
  const item={id:'i',ck:'old',folder:'f',organizer:owner,subject:'Планы',location:'Зал',categories:['А'],
    start:before.start.replace('.000Z','+00:00'),end:before.end,startTz:zoneId,endTz:zoneId};
  const row={id:'i',ck:'old',title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:item.start,b:item.end,startTz:zoneId};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,'i']));
  const s={item,b,log:[],entries:{},saves:0,writes:[],alias};
  const Controller=vm.runInNewContext(controller+'\nMeetingController',{...ctx,writeRestricted:()=>!!s.block});
  const host={hash,uuid:()=>'u',binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,parser:()=>null,
    credentials:async()=>s.log.push('auth'),readJournal:async()=>structuredClone(s.entries),
    saveJournal:async(_,entries)=>{s.entries=structuredClone(entries);s.saves++;s.onSave?.();},
    async call(_,auth,op,body){
      s.log.push(op);if(op==='GetFolder')return 'f';if(op==='GetItem')return structuredClone(item);
      a.equal(op,'UpdateItem');s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
      Object.assign(item,{ck:'new'},body.location?body:{start:after.start.replace('.000Z','Z'),end:after.end.replace('.000Z','.0000000+00:00')},s.diff);
      if(s.lost)throw Error('lost');return 'ack';
    }};
  const c=s.c=new Controller(host),read=(_,x)=>x;
  c.W={...ctx.MeetingWire,parseFolder:read,personalRead:read};
  const {revision}=await c.personalInspect('k','i');
  s.args=['k','i',item.start,item.end,zoneId,'2025-07-15T09:15','2025-07-15T10:30',revision];
  s.preview=structuredClone(await c.personalTimePreview(...s.args));s.log.length=0;
  c.W={...ctx.MeetingWire,personalModifyFolder:(_,x)=>{if(s.denied)throw new ctx.Ews.Fault('InvalidResponse');return x;},
    personalModifyRead:read,personalLocationUpdate:(_,ck,location)=>({location}),
    personalSubjectAck:(_, ...args)=>{a.deepEqual(args,['ack','i','old']);s.log.push('ack');return s.badAck?'old':'new';}};
  s.stage=()=>c.personalTimeStage(...s.args);s.confirm=t=>c.personalTimeConfirm(t);
  s.place=()=>c.personalLocationStage('k','i','Зал','Офис',revision);return s;
}
test('Время: две строгие сверки, один перенос, ACK, полные минуты UTC и снятие резерва',async()=>{
  const s=await setup(),{token,...view}=await s.stage();a.match(token,/^personal-edit:/);
  a.deepEqual(structuredClone(view),s.preview);a.deepEqual(s.preview,{owner,zoneId,before,after});
  a.deepEqual(structuredClone(await s.confirm(token)),{...s.preview,verified:true});await a.rejects(s.confirm(token),expired);
  const reads=['auth','GetFolder','GetFolder','GetItem'];a.deepEqual(s.log,[...reads,...reads,'UpdateItem','ack','GetItem']);
  a.deepEqual(s.writes,[ctx.MeetingWire.personalTimeUpdate('i','old',before.start,before.end,after.start,after.end)]);
  a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'time',item:'i',ck:'old',target:hash(JSON.stringify([zoneId,after.start,after.end]))});
  a.deepEqual(s.entries,{});
});
test('Токен привязан к операции, сброс синхронный',async()=>{
  const s=await setup(),c=s.c;
  for(const name of ['personalSubjectTake','personalSubjectConfirm','personalLocationConfirm']){
    const {token}=await s.stage();await a.rejects(c[name](token),expired);await a.rejects(s.confirm(token),expired);
  }
  const p=await s.place();a.equal(c.personalTimeDiscard(p.token),false);await a.rejects(s.confirm(p.token),expired);
  const {token}=await s.stage();a.equal(c.personalLocationDiscard(token),false);a.equal(c.personalTimeDiscard(token),true);
  a.equal(c.personalTimeDiscard(token),false);await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);
});
test('Место и время захватывают один слот до авторизации',async()=>{
  for(const reverse of [false,true]){
    const s=await setup(),p=await s.stage(),q=await s.place();s.log.length=0;
    const calls=[()=>s.confirm(p.token),()=>s.c.personalLocationConfirm(q.token)];if(reverse)calls.reverse();
    const first=calls[0]();await a.rejects(calls[1](),uncertain);a.equal((await first).verified,true);
    a.equal(s.writes.length,1);a.equal(s.log.filter(x=>x==='auth').length,1);
  }
});
test('Черновик, DST, обе границы, зоны, версия, владелец и права',async()=>{
  const s=await setup();await a.rejects(s.c.personalTimeStage(...s.args,0),{code:'InvalidDraft'});
  for(const [i,v,code] of [[5,'2025-03-09T02:30','InvalidDraft'],[6,'2025-11-02T01:30','InvalidDraft'],
    [2,before.start,'Stale'],[3,before.start,'Stale'],[7,hash('other'),'Stale']])
    await a.rejects(s.c.personalTimeStage(...s.args.with(i,v)),{code});
  for(const [diff,code] of [[{startTz:'UTC'},'Stale'],[{endTz:'UTC'},'Stale'],[{ck:'v'},'Stale'],[{organizer:''},'WrongPrincipal'],
    [{subject:'Иное'},'Stale'],[null,'InvalidResponse']]){
    const x=await setup(),p=await x.stage();if(diff)Object.assign(x.item,diff);else x.denied=true;
    await a.rejects(x.stage(),{code});await a.rejects(x.confirm(p.token),{code});a.equal(x.saves,0);a.deepEqual(x.writes,[]);
  }
  const p=await s.stage();s.onSave=()=>s.block=true;await a.rejects(s.confirm(p.token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Неполная сверка оставляет резерв',async()=>{
  for(const fault of [{badAck:true},...[{start:before.start},{end:before.end},{startTz:'UTC'},{endTz:'UTC'},
    {end:after.end.replace('.000Z','.0000001Z')},{start:'2025-07-15T14:15:00+01:00'},{ck:'third'},{categories:[]},{subject:'Иное'}].map(diff=>({diff}))]){
    const s=await setup(),p=await s.stage();Object.assign(s,fault);await a.rejects(s.confirm(p.token),uncertain);
    a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);await a.rejects(s.place(),uncertain);
  }
});
test('Потерянный ответ: без строки кэша сверяются обе зоны и обе границы, без повторной записи',async()=>{
  const s=await setup(),p=await s.stage();s.lost=true;await a.rejects(s.confirm(p.token),uncertain);
  s.b.rows=[];s.log.length=0;await a.rejects(s.c.personalLocationReconcile('k','i'));a.deepEqual(s.log,[]);
  const target={...s.item};
  for(const [diff,state] of [[{},'target-present'],[{startTz:'UTC'},'changed'],[{endTz:'UTC'},'changed'],
    [{start:before.start},'changed'],[{end:'2025-07-15T14:31:00Z'},'changed'],[{...before,ck:'old'},'unchanged']]){
    Object.assign(s.item,target,diff);a.deepEqual({...await s.c.personalTimeReconcile('k','i')},{owner,state,verified:false});
  }
  a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
});
test('Строгий SOAP: зоны берутся из того же ответа, что и права Read/Modify',async()=>{
  const s=await setup(),{soap,m,t}=ctx.Ews;
  const node=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
    getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const msg=(tag,children,attrs)=>node(tag,children,attrs,m);
  let modify='true';
  s.c.h.parser=()=>({parseFromString(){
    const d=s.item,row=node('CalendarItem',[node('ItemId',[],{Id:d.id,ChangeKey:d.ck}),node('ParentFolderId',[],{Id:d.folder}),
      node('Subject',d.subject),node('CalendarItemType','Single'),node('IsMeeting','false'),node('IsCancelled','0'),
      node('IsRecurring','false'),node('IsAllDayEvent','false'),node('Start',d.start),node('End',d.end),
      node('StartTimeZone',[],{Id:d.startTz}),node('EndTimeZone',[],{Id:d.endTz}),
      node('Organizer',[node('Mailbox',[node('EmailAddress',owner),node('RoutingType','SMTP')])]),
      node('EffectiveRights',[node('Read','true'),node('Modify',modify)])]);
    const answer=msg('GetItemResponseMessage',[msg('ResponseCode','NoError'),msg('Items',[row])],{ResponseClass:'Success'});
    const body=node('Body',[msg('GetItemResponse',[msg('ResponseMessages',[answer])])],{},soap);
    return {documentElement:node('Envelope',[body],{},soap)};
  }});
  const call=s.c.h.call;
  s.c.h.call=async(...args)=>{const result=await call(...args);return args[2]==='GetItem'?'<synthetic/>':result;};
  s.c.W.personalModifyRead=ctx.MeetingWire.personalModifyRead;
  const p=await s.stage();modify='false';await a.rejects(s.confirm(p.token),{code:'InvalidResponse'});
  modify='true';a.equal((await s.confirm((await s.stage()).token)).verified,true);a.equal(s.writes.length,1);
});
