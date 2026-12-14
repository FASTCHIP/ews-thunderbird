'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='mailbox',owner='owner@example.invalid',guest='guest@example.invalid';
const date='2030-10-28',start=date+'T10:00:00.000Z',end=date+'T10:30:00.000Z';
const change={start:date+'T11:00:00.000Z',end:date+'T11:30:00.000Z'};
const quiet='SendToNone',send='SendToAllAndSaveCopy';
const cases=[['occPreview','UpdateItem'],['occCancelPreview','DeleteItem']];
const readOps=new Set(['GetFolder','GetItem']);

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({legacy=false}={}){
  const binding={key,hash:key,email:owner,ready:true,c:{getProperty:()=>false},rows:[{id:'slot'}]};
  if(!legacy)binding.gen=0;
  const master={id:'master',ck:'mk',uid:'uid',folder:'calendar',itemType:'RecurringMaster',organizer:owner,
    guests:[guest],subject:'Серия',start,end,startTz:'UTC',cancelled:false,allDay:false,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
  const slot={...master,id:'slot',ck:'ok',itemType:'Occurrence',seriesId:master.id,recurrenceId:start};
  const ctx=createContext({MeetingWire:{
    folderRequest:folder=>folder,parseFolder:(_parser,value)=>value,
    seriesRequest:id=>({id}),series:(_parser,value)=>value,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:(_parser,value)=>value,
    occurrenceChange:(id,ck,index,value,audience)=>({id,ck,index,change:value,audience}),
    cancelOccurrence:(id,ck,index,audience)=>({id,ck,index,audience}),
    occurrenceAck:(_parser,value)=>value,deleteAck:()=>true,
  },OrganizerWire:{detailXml:detail=>({detail}),detail:(_parser,value)=>value}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const calls=[];
  let nextToken=0,gate,journal={},contexts=0;
  async function pauseAt(stage){
    if(gate?.stage!==stage)return;
    const {started,release}=gate;
    gate=null;
    started.resolve();
    await release.promise;
  }
  const ctl=new ctx.OccurrenceController({
    binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>{
      const n=++contexts;
      if(n===1)await pauseAt('preview-io');
      if(n===2)await pauseAt('organizer-io');
    },
    parser:()=>null,uuid:()=>String(++nextToken),hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,value)=>{journal=structuredClone(value);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      calls.push({op,body});
      switch(op){
        case 'GetFolder':return body;
        case 'GetItem':{
          const id=body.detail??body.id;
          await pauseAt(body.detail?'detail:'+id:body.index===undefined?'item:'+id:'slot');
          assert.ok(id===master.id||id===slot.id);
          const item=id===slot.id||body.index!==undefined?slot:master;
          if(body.index!==undefined){
            assert.equal(id,master.id);
            assert.equal(body.ck,master.ck);
            assert.equal(body.index,1);
          }
          if(!body.detail)return {...item};
          return {...item,type:item.itemType,org:owner,mine:'Organizer',meeting:true,sent:true,
            complete:true,modify:true,remove:true,att:[{email:guest,role:'Required'}]};
        }
        case 'UpdateItem':Object.assign(slot,body.change);return {id:slot.id};
        case 'DeleteItem':slot.cancelled=true;return {};
        default:assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  return {ctl,binding,calls,tokensIssued:()=>nextToken,
    preview(name,audience){return ctl[name](key,master.id,{date,audience,...(name==='occPreview'?{change}:{})});},
    clearCache(){
      binding.gen=(binding.gen||0)+1;
      const revoked=ctl.revokePreviews(key);
      binding.rows=[];
      return revoked;
    },
    pause(stage){
      const started=deferred(),release=deferred();
      gate={stage,started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function previewPaused(h,stage,name,audience,duringRead=()=>{}){
  const gate=h.pause(stage),pending=h.preview(name,audience);
  try{
    await Promise.race([gate.started,pending.then(()=>assert.fail('Предпросмотр не дождался чтения'))]);
    assert.equal(h.ctl.previews.size,0);
    duringRead();
  }finally{
    gate.resume();
  }
  return pending;
}

function soapWrites(h){return h.calls.filter(({op})=>!readOps.has(op));}
async function assertExpired(h,pending){
  await assert.rejects(pending,{code:'PreviewExpired'});
  assert.equal(h.binding.gen,1);
  assert.equal(h.tokensIssued(),0);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(soapWrites(h),[]);
}
async function assertConfirmed(h,view,op,audience){
  assert.ok(view.token&&h.ctl.previews.has(view.token));
  assert.equal(h.tokensIssued(),1);
  assert.equal(view.audience,audience);
  assert.deepEqual([...view.recipients],audience===send?[guest]:[]);
  assert.deepEqual(soapWrites(h),[]);
  assert.deepEqual({...await h.ctl.confirm(view.token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(soapWrites(h).map(call=>[call.op,call.body.audience]),[[op,audience]]);
}

for(const [name,op] of cases){
  for(const audience of [quiet,send]){
    const label=`${name} (${audience})`,detail=audience===send?'detail:master':'detail:slot';
    test(`${label}: очистка во время credentials прерывает предпросмотр до SOAP`,{timeout:2000},async()=>{
      const h=setup();
      await assertExpired(h,previewPaused(h,'preview-io',name,audience,()=>assert.equal(h.clearCache(),0)));
      assert.deepEqual(h.calls,[]);
    });
    test(`${label}: очистка во время чтения экземпляра не выдаёт токен`,{timeout:2000},async()=>{
      const h=setup();
      await assertExpired(h,previewPaused(h,'slot',name,audience,()=>assert.equal(h.clearCache(),0)));
    });
    test(`${label}: очистка при получении контекста организатора не выдаёт токен`,{timeout:2000},async()=>{
      const h=setup();
      await assertExpired(h,previewPaused(h,'organizer-io',name,audience,()=>assert.equal(h.clearCache(),0)));
    });
    test(`${label}: очистка на последнем чтении организатора не выдаёт токен`,{timeout:2000},async()=>{
      const h=setup();
      await assertExpired(h,previewPaused(h,detail,name,audience,()=>assert.equal(h.clearCache(),0)));
    });
    test(`${label}: без очистки выданный токен подтверждается`,{timeout:2000},async()=>{
      const h=setup();
      await assertConfirmed(h,await previewPaused(h,detail,name,audience),op,audience);
    });
    test(`${label}: очистка отзывает выданный токен`,async()=>{
      const h=setup(),{token}=await h.preview(name,audience);
      assert.ok(token&&h.ctl.previews.has(token));
      assert.equal(h.clearCache(),1);
      assert.equal(h.ctl.previews.size,0);
      const before=h.calls.length;
      await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
      assert.equal(h.calls.length,before);
      assert.deepEqual(soapWrites(h),[]);
    });
    test(`${label}: привязка без gen по-прежнему поддерживается`,async()=>{
      const h=setup({legacy:true});
      assert.equal(Object.hasOwn(h.binding,'gen'),false);
      await assertConfirmed(h,await h.preview(name,audience),op,audience);
    });
  }
}
