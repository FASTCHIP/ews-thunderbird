/* Восстановление отмены одного экземпляра: сервер и журнал только в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

class Fault extends Error{constructor(code){super(code);this.code=code;}}
const DATE='2026-12-14',INDEX=2,START=DATE+'T09:00:00.000Z',END=DATE+'T09:30:00.000Z';
const KEY='a@dept.invalid',AUDIENCE='SendToAllAndSaveCopy';
const copy=value=>JSON.parse(JSON.stringify(value));

function boot(afterDelete){
  const calls=[],journals=new Map();let tokens=0,cancelled=false,missing=false;
  const b={key:KEY,email:KEY,hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[],c:{getProperty:()=>false}};
  const master={id:'m1',ck:'mk1',folder:'cal-primary',itemType:'RecurringMaster',uid:'u1',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',allDay:false,cancelled:false,isMeeting:true,
    organizer:KEY,guests:['b@dept.invalid'],resources:[],startTz:'UTC',
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occurrence=()=>({id:'o2',ck:'ok2',folder:master.folder,itemType:'Occurrence',seriesId:master.id,
    recurrenceId:START,uid:master.uid,organizer:KEY,start:START,end:END,cancelled});
  const W={seriesRequest:id=>({id}),series:(parser,{id})=>id===master.id?master:occurrence(),
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:()=>occurrence(),
    cancelOccurrence:(id,ck,index,aud)=>({id,ck,index,aud}),deleteAck:()=>true,
    folderRequest:()=>'',parseFolder:()=>master.folder};
  const host={binding:k=>k===KEY?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>copy(journals.get(bb.hash)||{}),
    saveJournal:async(bb,entries)=>{journals.set(bb.hash,copy(entries));},
    async call(bb,auth,op,body){
      calls.push({op,body});
      if(op==='GetFolder')return {};
      if(op==='GetItem'){
        if(body.id==='o2'&&missing)throw new Fault('ErrorItemNotFound');
        return body;
      }
      if(op==='DeleteItem'){
        if(afterDelete==='rejected')throw new Fault('ErrorItemNotFound');
        cancelled=afterDelete==='cancelled';
        missing=afterDelete==='missing';
        throw new Fault('ECONNRESET');
      }
      throw new Fault('UnexpectedOperation');
    }};
  const OW={detailXml:id=>({detail:id}),detail:(parser,{detail})=>{
    const d=detail===master.id?master:occurrence();
    return {id:d.id,ck:d.ck,folder:d.folder,uid:d.uid,type:d.itemType,org:d.organizer,mine:'Organizer',
      allDay:false,meeting:true,sent:true,cancelled:d.cancelled,complete:true,remove:true,
      att:master.guests.map(email=>({email,role:'Required'}))};
  }};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,OrganizerWire:OW,RosterWire:{},PlannerWire:{},Intl,URL,console});
  for(const name of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(fs.readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
  const ctl=new ctx.OccurrenceController(host);
  return {calls,writes:(from=0)=>calls.slice(from).filter(c=>!['GetItem','GetFolder'].includes(c.op)),
    journal:()=>copy(journals.get(b.hash)||{}),alias:host.hash(JSON.stringify(['occ-lock-v1',KEY,master.id,INDEX])),
    preview:()=>ctl.occCancelPreview(KEY,master.id,{date:DATE,audience:AUDIENCE}),
    confirm:token=>ctl.confirm(token),recover:()=>ctl.occRecover(KEY,master.id,INDEX,DATE)};
}

const deletion={op:'DeleteItem',body:{id:'m1',ck:'mk1',index:INDEX,aud:AUDIENCE}};
async function loseResponse(h){
  const {token}=await h.preview();
  a.equal(h.writes().length,0);
  await a.rejects(h.confirm(token),{code:'OccurrenceUncertain'});
  a.deepEqual(h.writes(),[deletion]);
  const pending=h.journal();
  a.deepEqual(Object.keys(pending),[h.alias]);
  a.equal(pending[h.alias].state,'pending');
  a.equal(pending[h.alias].orgOp,'occCancel');
  return {pending,from:h.calls.length};
}

test('прочитанный отменённый экземпляр заменяет блокировку квитанцией без повторной отправки',async()=>{
  const h=boot('cancelled');
  const {pending,from}=await loseResponse(h),{sig}=pending[h.alias];
  a.deepEqual(copy(await h.recover()),{applied:true,verified:true});
  a.equal(h.writes(from).length,0);
  const journal=h.journal();
  a.equal(Object.hasOwn(journal,h.alias),false);
  a.deepEqual(Object.keys(journal),[sig]);
  a.equal(journal[sig].state,'sent');
  a.equal(journal[sig].verified,true);
});

test('активный экземпляр с исходным временем снимает блокировку без отправки',async()=>{
  const h=boot('active');
  const {from}=await loseResponse(h);
  a.deepEqual(copy(await h.recover()),{applied:false,retry:true});
  a.equal(h.writes(from).length,0);
  a.deepEqual(h.journal(),{});
});

test('ErrorItemNotFound при чтении по ItemId оставляет исходную блокировку без отправки',async()=>{
  const h=boot('missing');
  const {pending,from}=await loseResponse(h);
  await a.rejects(h.recover(),{code:'OccurrenceUncertain'});
  a.ok(h.calls.slice(from).some(c=>c.op==='GetItem'&&c.body.id==='o2'));
  a.equal(h.writes(from).length,0);
  a.deepEqual(h.journal(),pending);
});

test('ErrorItemNotFound от DeleteItem пробрасывается и не создаёт квитанцию',async()=>{
  const h=boot('rejected');
  const {token}=await h.preview();
  a.equal(h.writes().length,0);
  await a.rejects(h.confirm(token),{code:'ErrorItemNotFound'});
  a.deepEqual(h.writes(),[deletion]);
  a.deepEqual(h.journal(),{});
});
