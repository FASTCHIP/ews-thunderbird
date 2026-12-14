/* Подтверждение слота сервером: реальные разбор ACK и журнал, сервер в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

const S='http://schemas.xmlsoap.org/soap/envelope/';
const M='http://schemas.microsoft.com/exchange/services/2006/messages';
const T='http://schemas.microsoft.com/exchange/services/2006/types';
const DATE='2026-12-14', RID=DATE+'T09:00:00.000Z';
const expected={seriesId:'m1',recurrenceId:RID};
const copy=value=>JSON.parse(JSON.stringify(value));
function node(namespaceURI,localName,children=[],attrs={},textContent=''){
  return {namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null};
}
const itemId=(id,ck)=>node(T,'ItemId',[],{Id:id,ChangeKey:ck});
const updateItem=rid=>node(T,'CalendarItem',[
  itemId('o2','ok-new'),node(T,'SeriesId',[],{Id:'m1'}),node(T,'RecurrenceId',[],{},rid)]);
function reply(op,item){
  const fields=[node(M,'ResponseCode',[],{},'NoError')];
  if(item)fields.push(node(M,'Items',[item]));
  const msg=node(M,op+'ResponseMessage',fields,{ResponseClass:'Success'});
  const response=node(M,op+'Response',[node(M,'ResponseMessages',[msg])]);
  return {documentElement:node(S,'Envelope',[node(S,'Body',[response])])};
}

function boot(op,item,{readbackMatches=true}={}){
  const writes=[],reads=[],stateReads=[],snapshots=[],acks=[];
  let entries={};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'mailbox'};
  const ctx=vm.createContext({Intl,URL});
  for(const n of ['zones.js','core.js','meeting-wire.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(fs.readFileSync('xpi/'+n,'utf8'),ctx,{filename:n});
  const method=op==='DeleteItem'?'cancelOccurrenceAck':'occurrenceAck',parse=ctx.MeetingWire[method];
  ctx.MeetingWire[method]=(parser,xml,slot)=>{
    const ack=parse(parser,xml,slot);
    acks.push({slot,ack});return ack;
  };
  const response=reply(op,item);
  const parser={parseFromString:xml=>xml===response?xml:null};
  const ctl=new ctx.OccurrenceController({
    // Привязка ящика та же на всё время сценария: объект не подменяется.
    binding:()=>b,
    hash:x=>crypto.createHash('sha256').update(x).digest('hex'),refresh:()=>{},
    uuid:()=>crypto.randomUUID(),
    readJournal:async()=>copy(entries),saveJournal:async(_,next)=>{entries=copy(next);snapshots.push(entries);}
  });
  const cancel=op==='DeleteItem';
  const p={key:b.key,kind:cancel?'occCancel':'occurrence',id:'m1',ck:'mk1',occId:'o2',occCk:'ok2',
    folder:'cal-primary',recurrenceId:RID,index:2,date:DATE,audience:'SendToNone',
    old:{start:RID,end:DATE+'T09:30:00.000Z'},
    change:{start:DATE+'T10:00:00.000Z',end:DATE+'T10:30:00.000Z'}};
  const master={ck:p.ck,folder:'cal-primary',subject:'Планёрка'};
  ctl.io=async()=>({b,parser,read:async name=>{writes.push(name);return response;}});
  ctl.occState=async()=>{
    stateReads.push(writes.length);
    return {master,item:{id:p.occId,recurrenceId:RID,cancelled:false,allDay:false,...(writes.length&&!cancel?p.change:p.old)},occ:{id:p.occId,ck:p.occCk,folder:master.folder,uid:'u1',itemType:'Occurrence',cancelled:false,allDay:false,...(writes.length&&!cancel?p.change:p.old)}};
  };
  // Предпросмотр SendToNone сверяет идентичность и право записи по серверному GetItem; чтения
  // здесь заменены готовыми записями, поэтому деталь отдаётся тем же способом.
  ctl.orgDetail=async(_,id)=>({id,ck:p.occCk,folder:master.folder,uid:'u1',type:'Occurrence',org:b.email,mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true,remove:true,complete:true,att:[]});
  ctl.occItem=async(_,__,id)=>{
    reads.push(id);
    if(cancel)throw {code:'ErrorItemNotFound'};
    return {id,recurrenceId:RID,cancelled:false,...(readbackMatches?p.change:p.old)};
  };
  return {submit:()=>ctl.occSubmit(p),confirm:async()=>ctl.confirm((await ctl.remember(p,{})).token),
    writes,reads,stateReads,snapshots,acks,
    pending:()=>entries[ctl.guard(b,p.id,p.index)],
    sent:()=>Object.values(entries).filter(e=>e.state==='sent').map(e=>e.verified)};
}

function assertAck(h,status){
  a.equal(h.acks.length,1);
  a.deepEqual({...h.acks[0].slot},expected);
  a.equal(h.acks[0].ack.slotStatus,status);
}
function assertUncertain(h,op){
  a.deepEqual(h.writes,[op]);
  a.deepEqual(h.reads,[]);
  a.deepEqual(h.sent(),[false]);
  a.equal(h.pending().state,'pending');
  a.equal(h.pending().occId,'o2');
  a.equal(h.snapshots.length,2);
  a.deepEqual(Object.values(h.snapshots[0]).map(e=>e.state),['pending']);
}

async function assertCancelRepeat(h,before,after){
  // Каждый предпросмотр SendToNone теперь читает состояние до выдачи токена, поэтому у
  // подтверждения два чтения состояния: предпросмотр и сама отправка. Массив задаёт
  // фактические точки чтения (значение — число уже выполненных записей) для конкретного сценария.
  a.deepEqual(h.stateReads,before);
  a.deepEqual({...await h.confirm()},{accepted:true,verified:false,duplicate:true});
  a.deepEqual(h.stateReads,after);
  assertUncertain(h,'DeleteItem');
}

test('UpdateItem: ACK своего слота требует прежней проверки чтением',async()=>{
  for(const readbackMatches of [true,false]){
    const h=boot('UpdateItem',updateItem(RID),{readbackMatches});
    a.deepEqual(copy(await h.submit()),{accepted:true,verified:readbackMatches,duplicate:false});
    assertAck(h,'verified');
    a.deepEqual(h.writes,['UpdateItem']);
    a.deepEqual(h.reads,['o2']);
    a.deepEqual(h.sent(),[readbackMatches]);
    a.equal(h.pending(),undefined);
  }
});
test('UpdateItem: чужой RecurrenceId оставляет непроверенную квитанцию и блокировку',async()=>{
  const h=boot('UpdateItem',updateItem('2026-12-21T09:00:00.000Z'));
  a.deepEqual(copy(await h.submit()),{accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers:false});
  assertAck(h,'different-slot');
  assertUncertain(h,'UpdateItem');
  /* Координатор: без раннего возврата повторное подтверждение перечитывает слот и
     подтверждает фактическое состояние чтением, снимая блокировку. */
  a.deepEqual(copy(await h.submit()),{accepted:true,verified:true,duplicate:true});
  a.deepEqual(h.writes,['UpdateItem']);
  a.equal(h.pending(),undefined);
});
test('DeleteItem: чужой RecurrenceId сохраняет блокировку даже при совпадающем ItemId',async()=>{
  const h=boot('DeleteItem',updateItem('2026-12-21T09:00:00.000Z'));
  a.deepEqual({...await h.confirm()},{accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers:false});
  assertAck(h,'different-slot');
  a.equal(h.acks[0].ack.identity.id,'o2');
  assertUncertain(h,'DeleteItem');
  await assertCancelRepeat(h,[0,0],[0,0,1,1]);
});
test('DeleteItem: чужой ItemId не доказывает отмену даже без RecurrenceId',async()=>{
  const h=boot('DeleteItem',itemId('o3'));
  a.deepEqual(copy(await h.submit()),{accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers:true});
  assertAck(h,'unverified');
  a.equal(h.acks[0].ack.identity.id,'o3');
  assertUncertain(h,'DeleteItem');
  await assertCancelRepeat(h,[0],[0,1,1]);
});
test('DeleteItem: ACK своего слота с совпадающим ItemId снимает блокировку',async()=>{
  const h=boot('DeleteItem',updateItem(RID));
  /* При совпадении ItemId флаг расхождения в успешном результате отсутствует. */
  a.deepEqual({...await h.confirm()},{accepted:true,verified:true,duplicate:false});
  assertAck(h,'verified');
  a.equal(h.acks[0].ack.identity.id,'o2');
  a.deepEqual(h.writes,['DeleteItem']);
  a.deepEqual(h.reads,['o2']);
  a.deepEqual(h.sent(),[true]);
  a.equal(h.pending(),undefined);
});
test('DeleteItem: ACK без ItemId по-прежнему проверяется чтением',async()=>{
  const h=boot('DeleteItem');
  a.deepEqual(copy(await h.submit()),{accepted:true,verified:true,duplicate:false});
  assertAck(h,'unverified');
  a.deepEqual(h.writes,['DeleteItem']);
  a.deepEqual(h.reads,['o2']);
  a.deepEqual(h.sent(),[true]);
  a.equal(h.pending(),undefined);
});
