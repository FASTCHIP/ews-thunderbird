/* Роли записей журнала экземпляра: настоящий readJournal, поддельные диск и SOAP. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const now=Date.UTC(2026,11,13,12),date='2026-12-14',audience='SendToAllAndSaveCopy';
const old={start:date+'T09:00:00.000Z',end:date+'T09:30:00.000Z'};
const change={start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'};
const copy=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash('sha256').update(value).digest('hex');
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(){
  const b={key:'ews-reader://mailbox/'+'a'.repeat(64),hash:'a'.repeat(64),email:'a@dept.invalid',ready:true,c:{getProperty:()=>false}};
  const common={folder:'cal-primary',organizer:b.email,uid:'u1',cancelled:false};
  const master={...common,id:'m1',ck:'mk1',itemType:'RecurringMaster',startTz:'UTC',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',guests:['b@dept.invalid'],
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occ={...common,id:'o2',ck:'ok2',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start,...old};
  const index=2,session='sess-1',parse=(_,value)=>value;
  const alias=hash(JSON.stringify(['occ-lock-v1',b.key,master.id,index]));
  const sig=hash(JSON.stringify(['occ-command-v1',b.key,master.id,master.ck,index,change.start,change.end,audience]));
  const pending={state:'pending',at:now,orgOp:'occChange',item:master.id,ck:master.ck,folder:master.folder,
    occId:occ.id,occCk:occ.ck,recurrenceId:occ.recurrenceId,index,date,old,expected:change,sig,audience,session};
  const calls=[],writes=[];
  let bytes,tokens=0;
  const ctx=createContext({Intl,URL,Date:class extends Date{static now(){return now;}},Ews:{Fault},
    MeetingWire:{folderRequest:()=>master.folder,parseFolder:parse,seriesRequest:id=>id,series:parse,
      occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:parse,
      occurrenceChange:(...args)=>args,occurrenceAck:parse},
    OrganizerWire:{detailXml:id=>id,detail:(_,d)=>({...d,type:d.itemType,org:d.organizer,mine:'Organizer',
      allDay:false,meeting:true,sent:true,modify:true,complete:true,att:[{email:master.guests[0],role:'Required'}]})},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async()=>true,stat:async()=>({size:bytes.length}),readJSON:async()=>JSON.parse(bytes),
      async write(_,data){bytes=Buffer.from(data);writes.push(bytes);}}});
  for(const name of ['api.js','zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    runInContext(readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:'profile',E:{Fault}});
  const ctl=new ctx.OccurrenceController({binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>null,uuid:()=>'token-'+(++tokens),session:()=>session,hash,refresh:()=>{},
    readJournal:b=>api.readJournal(b),saveJournal:(b,entries)=>api.saveJournal(b,entries),
    async call(_,__,method,body){
      calls.push(method);
      if(method==='GetFolder')return master.folder;
      if(method==='GetItem'){
        if(body===master.id)return master;
        if(body===occ.id||body?.index===index)return occ;
      }
      if(method==='UpdateItem')return {id:occ.id};
      assert.fail('Неожиданный вызов SOAP: '+method);
    }});
  return {api,b,pending,alias,sig,calls,writes,bytes:()=>Buffer.from(bytes),read:()=>api.readJournal(b),
    seed:entries=>{bytes=Buffer.from(JSON.stringify({version:1,owner:b.hash,entries},null,2));},
    preview:()=>ctl.occPreview(b.key,master.id,{date,change,audience}),
    submit:token=>ctl.confirm(token),recover:()=>ctl.occRecover(b.key,master.id,index,date)};
}

function unchanged(h,bytes,calls,writes){
  assert.deepEqual(h.bytes(),bytes);
  assert.equal(h.calls.length,calls,'без SOAP, в том числе без POST');
  assert.equal(h.writes.length,writes,'без записи журнала');
}

test('корректный pending без session восстанавливается, квитанция под sig блокирует повтор',async()=>{
  const h=boot(),{session,...legacy}=h.pending;
  h.seed({[h.alias]:legacy});
  assert.deepEqual(copy(await h.recover()),{applied:false,retry:true});
  assert.deepEqual(await h.read(),{});
  assert.equal(h.writes.length,1);
  const receipt={state:'sent',at:now,verified:false};
  h.seed({[h.sig]:receipt});
  const {token}=await h.preview(),before=h.bytes();
  assert.deepEqual(copy(await h.submit(token)),{accepted:true,duplicate:true,verified:false});
  assert.deepEqual(h.bytes(),before);
  assert.equal(h.writes.length,1);
  assert.deepEqual(h.calls.filter(method=>!['GetFolder','GetItem'].includes(method)),[]);
});

async function refuses(h,recoverCode,submitCode){
  const {token}=await h.preview(),before=h.bytes(),calls=h.calls.length;
  await assert.rejects(h.recover(),{code:recoverCode});
  unchanged(h,before,calls,0);
  await assert.rejects(h.submit(token),{code:submitCode});
  unchanged(h,before,calls,0);
}

test('sent под alias не является блокировкой даже до истечения срока хранения',async()=>{
  const h=boot();
  for(const at of [now,now-401*86400000]){
    h.seed({[h.alias]:{...h.pending,state:'sent',at}});
    await refuses(h,'NothingPending','OccurrenceUncertain');
  }
});

test('pending под alias без occCk не является пригодной блокировкой',async()=>{
  const h=boot(),{occCk,...incomplete}=h.pending;
  h.seed({[h.alias]:incomplete});
  // Запись операции на месте, но опознать экземпляр нельзя: исход неопределён, а не «нечего восстанавливать».
  await refuses(h,'OccurrenceUncertain','OccurrenceUncertain');
});

for(const [label,session] of [['не строка',42],['пустая строка','']]){
  test('session: '+label+' означает повреждённое содержимое журнала',async()=>{
    const h=boot();
    h.seed({[h.alias]:{...h.pending,session}});
    const before=h.bytes();
    await assert.rejects(h.read(),{code:'JournalInvalid'});
    const state=await h.api.journalState(h.b);
    assert.deepEqual([state.journalError,state.journalErrorKind],[true,'content']);
    unchanged(h,before,0,0);
    await refuses(h,'JournalInvalid','JournalInvalid');
  });
}