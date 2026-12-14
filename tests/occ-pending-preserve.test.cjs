'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const date='2030-10-25',email='owner@example.invalid';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({loseResponse=false}={}){
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const replacement={...box};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  let current=box,gate,token=0,bytes='{}',now=Date.parse(old.start);
  const calls=[];
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const ctx=createContext({Ews:{Fault},Date:class extends Date{static now(){return now;}},MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(_id,_ck,_index,values)=>values,occurrenceAck:()=>({id:occ.id}),
  },OrganizerWire:{
    detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
      mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true}),
  }});
  for(const name of ['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const host={
    binding:key=>key===box.key?current:null,
    offline:()=>false,ownerStillMatches:()=>true,parser:()=>null,uuid:()=>String(++token),
    credentials:async()=>null,hash:value=>value,refresh:()=>{},
    async readJournal(b){assert.equal(b.hash,box.hash);return JSON.parse(bytes);},
    async saveJournal(b,entries){
      assert.equal(b,box);
      if(gate){
        const {started,release}=gate;
        gate=null;
        started.resolve(JSON.stringify(entries));
        await release.promise;
      }
      bytes=JSON.stringify(entries);
    },
    async call(b,_auth,op,body){
      assert.equal(b,box);
      calls.push(op);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        assert.ok(body.id===master.id||body.id===occ.id);
        return {...(body.id===master.id?master:occ)};
      }
      if(op==='UpdateItem'){
        if(loseResponse){loseResponse=false;throw new Fault('ErrorTimeoutExpired');}
        Object.assign(occ,body);
        return {};
      }
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  };
  const ctl=new ctx.OccurrenceController(host);
  ctl.slot=()=>({index:1,start:old.start});
  return {ctl,calls,key:box.key,id:master.id,
    alias:ctl.guard(box,master.id,1),readJournal:()=>host.readJournal(box),
    preview:()=>ctl.occPreview(box.key,master.id,{date,change,audience:'SendToNone'}),
    pending:async()=>Array.from(await ctl.occPending(box.key),entry=>({...entry})),
    writes:()=>calls.filter(op=>op!=='GetFolder'&&op!=='GetItem'),
    advance(){now++;},replace(){current=replacement;},restore(){current=box;},
    pauseSave(){
      const started=deferred(),release=deferred();
      gate={started,release};
      return {started:started.promise,release:release.resolve};
    },
  };
}

async function loseFirstResponse(h){
  const {token}=await h.preview();
  await assert.rejects(h.ctl.confirm(token),{code:'OccurrenceUncertain'});
  assert.deepEqual(h.writes(),['UpdateItem']);
  const rec=(await h.readJournal())[h.alias];
  assert.equal(rec.state,'pending');
  return rec;
}

async function rejectAtSave(h,token){
  const gate=h.pauseSave(),active=h.ctl.confirm(token);
  const rejected=assert.rejects(active,{code:'PreviewExpired'});
  let attempted,before;
  try{
    attempted=JSON.parse(await Promise.race([gate.started,active.then(()=>assert.fail('Нет ожидания записи pending'))]));
    before=h.calls.length;
    h.replace();
  }finally{gate.release();}
  await rejected;
  assert.equal(h.calls.length,before,'после паузы нет новых SOAP-вызовов');
  assert.equal(attempted[h.alias].state,'pending');
  return attempted[h.alias];
}

test('потеря ответа: повторное подтверждение не пишет поверх прежней записи',{timeout:2000},async()=>{
  const h=setup({loseResponse:true}),rec=await loseFirstResponse(h);
  const saved=JSON.stringify(await h.readJournal());
  h.advance();
  const {token}=await h.preview();
  await assert.rejects(h.ctl.confirm(token),{code:'OccurrenceUncertain'});
  assert.equal(JSON.stringify(await h.readJournal()),saved);
  assert.deepEqual(await h.pending(),[{id:h.id,index:1,date,kind:'occChange',title:'Серия',at:rec.at}]);
  assert.deepEqual(h.writes(),['UpdateItem']);
  h.restore();
  assert.deepEqual({...await h.ctl.occRecover(h.key,h.id,1,date)},{applied:false,retry:true});
  assert.deepEqual(h.writes(),['UpdateItem']);
});

test('подмена при первом подтверждении оставляет журнал пустым',{timeout:2000},async()=>{
  const h=setup(),{token}=await h.preview();
  await rejectAtSave(h,token);
  assert.deepEqual(await h.readJournal(),{});
  assert.deepEqual(await h.pending(),[]);
  assert.deepEqual(h.writes(),[]);
});

test('без подмены блокировку снимает occRecover, затем подтверждение отправляет команду',async()=>{
  const h=setup({loseResponse:true}),rec=await loseFirstResponse(h);
  const {token}=await h.preview();
  await assert.rejects(h.ctl.confirm(token),{code:'OccurrenceUncertain'});
  assert.deepEqual(h.writes(),['UpdateItem']);
  assert.deepEqual({...await h.ctl.occRecover(h.key,h.id,1,date)},{applied:false,retry:true});
  assert.deepEqual(await h.pending(),[]);
  assert.deepEqual(h.writes(),['UpdateItem']);
  const retry=await h.preview();
  assert.deepEqual({...await h.ctl.confirm(retry.token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.writes(),['UpdateItem','UpdateItem']);
  const journal=await h.readJournal();
  assert.deepEqual(Object.keys(journal),[rec.sig]);
  assert.equal(journal[rec.sig].state,'sent');
  assert.equal(journal[rec.sig].verified,true);
});
