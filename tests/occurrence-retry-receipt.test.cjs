/* Повтор после ACK чужого слота: контроллер, разбор ACK и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

const S='http://schemas.xmlsoap.org/soap/envelope/';
const M='http://schemas.microsoft.com/exchange/services/2006/messages';
const T='http://schemas.microsoft.com/exchange/services/2006/types';
const copy=value=>JSON.parse(JSON.stringify(value));
function node(namespaceURI,localName,children=[],attrs={},textContent=''){
  return {namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null};
}
function reply(rid){
  const item=node(T,'CalendarItem',[
    node(T,'ItemId',[],{Id:'o2',ChangeKey:'ok2'}),node(T,'SeriesId',[],{Id:'m1'}),node(T,'RecurrenceId',[],{},rid)]);
  const msg=node(M,'UpdateItemResponseMessage',[
    node(M,'ResponseCode',[],{},'NoError'),node(M,'Items',[item])],{ResponseClass:'Success'});
  const response=node(M,'UpdateItemResponse',[node(M,'ResponseMessages',[msg])]);
  return {documentElement:node(S,'Envelope',[node(S,'Body',[response])])};
}

function boot(){
  const ctx=vm.createContext({Intl,URL});
  for(const name of ['zones.js','core.js','recurrence.js','meeting-wire.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(fs.readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'mailbox'};
  const date='2026-12-14',rid=date+'T09:00:00.000Z',audience='SendToNone',index=2;
  const change={start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'};
  const common={folder:'cal-primary',uid:'u1',organizer:b.email,subject:'Планёрка',cancelled:false};
  const master={...common,id:'m1',ck:'mk1',itemType:'RecurringMaster',guests:[],startTz:'UTC',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occ={...common,id:'o2',ck:'ok2',itemType:'Occurrence',seriesId:master.id,recurrenceId:rid,start:rid,end:date+'T09:30:00.000Z'};
  const writes=[];
  let entries={},tokens=0;
  const ctl=new ctx.OccurrenceController({
    // Привязка ящика та же на всё время сценария: объект не подменяется.
    binding:()=>b,
    hash:x=>crypto.createHash('sha256').update(x).digest('hex'),refresh:()=>{},uuid:()=>'tok-'+(++tokens),
    readJournal:async()=>copy(entries),saveJournal:async(_,next)=>{entries=copy(next);}
  });
  ctl.owned=async()=>master.folder;
  ctl.seriesItem=async(_,id)=>({...id===master.id?master:occ});
  // Предпросмотр SendToNone сверяет идентичность и право записи по серверному GetItem;
  // здесь чтение подменено готовыми записями, поэтому деталь отдаётся из той же фикстуры.
  ctl.orgDetail=async(_,id)=>{const d=id===master.id?master:occ;
    return {...d,org:d.organizer,mine:'Organizer',type:d.itemType,allDay:false,
      meeting:true,sent:true,cancelled:false,modify:true,remove:true,complete:true,att:[]};};
  ctx.MeetingWire.occurrenceRead=(_,item)=>item;
  ctl.io=async()=>({b,parser:{parseFromString:xml=>xml},read:async(op,body)=>{
    if(op==='GetItem')return {...occ};
    a.equal(op,'UpdateItem');
    writes.push(body);
    if(writes.length===1)return reply('2026-12-21T09:00:00.000Z');
    Object.assign(occ,change);
    return reply(rid);
  }});
  const sig=ctl.sig(b,master.id,master.ck,index,change,audience),alias=ctl.guard(b,master.id,index);
  return {ctl,occ,writes,sig,alias,journal:()=>copy(entries),seed:receipts=>{entries=copy(receipts);},
    preview:()=>ctl.occPreview(b.key,master.id,{date,change,audience}),
    recover:async()=>copy(await ctl.occRecover(b.key,master.id,index,date))};
}
async function confirm(h){return copy(await h.ctl.confirm((await h.preview()).token));}
async function mismatch(h){
  a.deepEqual(await confirm(h),{accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers:false});
  a.equal(h.writes.length,1);
}

test('ACK чужого слота оставляет блокировку и квитанцию, подавляющую повтор',async()=>{
  const h=boot();
  await mismatch(h);
  const journal=h.journal();
  a.equal(journal[h.alias].sig,h.sig);
  a.equal(journal[h.alias].state,'pending');
  a.equal(journal[h.sig].state,'sent');
  a.equal(journal[h.sig].verified,false);
  a.deepEqual(await confirm(h),{accepted:true,verified:false,duplicate:true});
  a.equal(h.writes.length,1);
});

test('восстановление неизменённого слота разрешает одну новую явную отправку',async()=>{
  const h=boot();
  await mismatch(h);
  a.deepEqual(await h.recover(),{applied:false,retry:true});
  a.equal(h.writes.length,1);
  a.deepEqual(h.journal(),{});
  const {token}=await h.preview();
  a.deepEqual(copy(await h.ctl.confirm(token)),{accepted:true,verified:true,duplicate:false});
  a.equal(h.writes.length,2);
  a.equal(h.writes[1],h.writes[0]);
  await a.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  a.equal(h.writes.length,2);
});

test('неудачное восстановление сохраняет квитанцию и не разрешает отправку',async()=>{
  const h=boot();
  await mismatch(h);
  const journal=h.journal();
  h.occ.start='2026-12-14T11:00:00.000Z';
  h.occ.end='2026-12-14T11:30:00.000Z';
  await a.rejects(h.recover(),{code:'OccurrenceUncertain'});
  a.deepEqual(h.journal(),journal);
  a.equal(h.writes.length,1);
  a.deepEqual(await confirm(h),{accepted:true,verified:false,duplicate:true});
  a.equal(h.writes.length,1);
});

test('повтор после восстановления не затрагивает квитанции других подписей',async()=>{
  const h=boot();
  const receipts={
    'other-unverified':{state:'sent',at:Date.now(),verified:false},
    'other-verified':{state:'sent',at:Date.now(),verified:true}
  };
  h.seed(receipts);
  await mismatch(h);
  a.deepEqual(await h.recover(),{applied:false,retry:true});
  a.equal(h.writes.length,1);
  a.deepEqual(h.journal(),receipts);
});
