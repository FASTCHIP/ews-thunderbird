'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const hash=v=>require('node:crypto').createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',zoneId='Eastern Standard Time',uncertain={code:'Uncertain'};
const before={start:'2025-03-09',end:'2025-03-10'},after={start:'2025-11-02',end:'2025-11-03'};
const target={start:'2025-11-02T04:00:00Z',end:'2025-11-03T05:00:00.0000000+00:00',ck:'new'};
const source=['zones','recurrence','core','meeting-wire','meeting-controller'].map(f=>fs.readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
function response({soap,m,t},d,ack){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:'',getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const msg=(tag,v,attrs)=>n(tag,v,attrs,m),op=ack?'UpdateItem':'GetItem';
  const fields=[n('ItemId',[],{Id:'i',ChangeKey:ack?ack:d.ck})];
  if(!ack)fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject',d.subject),n('CalendarItemType','Single'),
    n('IsMeeting','false'),n('IsRecurring','false'),n('IsCancelled','false'),n('IsAllDayEvent',d.mode),
    n('Start',d.start),n('End',d.end),n('StartTimeZone',[],{Id:d.startTz}),n('EndTimeZone',[],{Id:d.endTz}),
    n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]),
    n('EffectiveRights',[n('Read','true'),n('Modify',d.modify)]));
  const reply=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg('Items',[n('CalendarItem',fields)])],{ResponseClass:'Success'});
  return {documentElement:n('Envelope',[n('Body',[msg(op+'Response',[msg('ResponseMessages',[reply])])],{},soap)],{},soap)};
}
async function setup(){
  const item={start:'2025-03-09T05:00:00Z',end:'2025-03-10T04:00:00Z',ck:'old',startTz:zoneId,endTz:zoneId,
    mode:'true',modify:'true',subject:'Планы'};
  const row={id:'i',ck:'old',title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:true,startTz:zoneId,a:before.start,b:before.end};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,'i']));
  const s={b,item,alias,entries:{},log:[],writes:[],saves:0,ack:'new'};
  const ctx=vm.createContext({writeRestricted:()=>!!s.block});vm.runInContext(source,ctx);
  const c=s.c=new ctx.MeetingController({binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,hash,uuid:()=>'u',credentials:async()=>{},
    parser:()=>({parseFromString:xml=>response(ctx.Ews,item,xml==='<ack/>'?s.ack:null)}),
    readJournal:async()=>structuredClone(s.entries),saveJournal:async(_,e)=>{s.entries=structuredClone(e);s.saves++;s.onSave?.();},
    async call(_,auth,op,body){
      s.log.push(op);if(op==='GetFolder')return 'f';if(op==='GetItem')return '<item/>';
      a.equal(op,'UpdateItem');s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
      Object.assign(item,target,s.diff);if(s.lost)throw Error('lost');return '<ack/>';
    }});
  c.W={...ctx.MeetingWire,parseFolder:()=>'f',personalModifyFolder:()=>'f',personalRead:(p,x)=>ctx.MeetingWire.personalModifyRead(p,x,true)};
  const {revision}=await c.personalInspect('k','i');s.log.length=0;
  s.stage=()=>c.personalDaysStage('k','i',before.start,before.end,zoneId,after.start,after.start,revision);
  s.confirm=token=>c.personalDaysConfirm(token);s.read=()=>c.personalDaysReconcile('k','i');return s;
}
test('После ACK совпадения дат недостаточно: сдвиг любой полуночи оставляет резерв',async()=>{
  for(const diff of [{start:'2025-11-02T04:00:01Z'},{end:'2025-11-03T05:00:00.0000001Z'}]){
    const s=await setup(),{token}=await s.stage();s.diff=diff;
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.read(),{code:'InvalidResponse'});
    a.equal(s.log.at(-4),'GetItem');
    a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('DST: из 23 часов в 25, исключающий конец, один UpdateItem и новый ChangeKey',async()=>{
  const s=await setup(),{token}=await s.stage(),other=await s.stage();s.log.length=0;
  const first=s.confirm(token);await a.rejects(s.confirm(other.token),uncertain);
  a.deepEqual(structuredClone(await first),{owner,zoneId,before,after,verified:true});
  await a.rejects(s.confirm(token),{code:'PreviewExpired'});
  a.deepEqual(s.log,['GetFolder','GetFolder','GetItem','UpdateItem','GetItem']);
  a.equal(s.writes.length,1);a.match(s.writes[0],/2025-11-02T04:00:00/);a.match(s.writes[0],/2025-11-03T05:00:00/);
  a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'days',item:'i',ck:'old',
    target:hash(JSON.stringify([zoneId,after.start,after.end]))});
  a.deepEqual(s.entries,{});a.equal(s.saves,2);
});
test('Старый ACK, чужая версия, поля, режим, зоны и права: повтор запрещён',async()=>{
  for(const diff of [null,{ck:'third'},{subject:'Другое'},{mode:'false'},{modify:'false'},
    {startTz:'UTC'},{endTz:'UTC'},{startTz:'America/New_York',endTz:'America/New_York'},
    {start:'2025-11-01T04:00:00Z'},{end:'2025-11-04T05:00:00Z'}]){
    const s=await setup(),{token}=await s.stage();if(diff)s.diff=diff;else s.ack='old';
    await a.rejects(s.confirm(token),uncertain);a.equal(s.log.at(-1),diff?'GetItem':'UpdateItem');
    await a.rejects(s.stage(),uncertain);a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('Потерянный ACK: только чтение без кэша, резерв сохраняется при любом результате',async()=>{
  const s=await setup(),old={...s.item},{token}=await s.stage();s.lost=true;
  await a.rejects(s.confirm(token),uncertain);s.b.rows=[];s.log.length=0;
  await a.rejects(s.c.personalTimeReconcile('k','i'),{code:'JournalInvalid'});a.deepEqual(s.log,[]);
  for(const [diff,state] of [[{},'target-present'],[{mode:'false'},'changed'],
    [{startTz:'America/New_York',endTz:'America/New_York'},'changed'],[{end:'2025-11-04T05:00:00Z'},'changed'],[old,'unchanged']]){
    Object.assign(s.item,old,target,diff);a.deepEqual({...await s.read()},{owner,state,verified:false});
  }
  Object.assign(s.item,target,{ck:'old'});await a.rejects(s.read(),uncertain);
  a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
});
test('Истечение, отзыв, права и запрет TB163+ останавливают отправку',async()=>{
  for(const [code,stop] of [['PreviewExpired',(s,t)=>s.c.personalEdits.get(t).expires=0],
    ['PreviewExpired',s=>s.onSave=()=>s.c.revokePreviews('k')],['InvalidResponse',s=>s.item.modify='false'],
    ['BETA_READONLY',s=>s.onSave=()=>s.block=true]]){
    const s=await setup(),{token}=await s.stage();stop(s,token);await a.rejects(s.confirm(token),{code});
    a.deepEqual(s.writes,[]);if(s.onSave)a.equal(s.entries[s.alias].personalOp,'days');
    if(s.block)await a.rejects(s.read(),{code});
  }
});
