'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='mailbox',owner='owner@example.invalid',guest='guest@example.invalid',folder='calendar';
const date='2030-10-28',start=date+'T10:00:00.000Z',end=date+'T10:30:00.000Z';
const draft={subject:'Встреча',location:'',start,end,required:[guest],optional:[]};
const personal={subject:'Личная запись',start,end};
const change={start:date+'T11:00:00.000Z',end:date+'T11:30:00.000Z'};
const planner={spec:{duration:30,people:[{email:guest,role:'Required'}]},optionalConflicts:[]};
const messageId='<proposal@example.invalid>';
const selection={date,audience:'SendToNone'};
const echo=(_parser,value)=>value;
const values=({subject,location,start,end})=>({subject,location,start,end});

function setup({loseUpdateAck=false}={}){
  const item={...values(draft),id:'meeting',ck:'meeting-ck',uid:'meeting-uid',folder,org:owner,
    mine:'Organizer',type:'Single',complete:true,att:[{role:'Required',email:guest}],
    modify:true,remove:true,allDay:false,recurring:false,meeting:true,sent:true,cancelled:false};
  const invitation={...values(draft),id:'invitation',kind:'calendar',ck:'invite-ck',uid:'invite-uid',
    folder,org:guest,isMeeting:true,guests:[owner],itemType:'Single',actions:['accept'],mine:'NoResponseReceived'};
  const master={id:'master',ck:'master-ck',uid:'series-uid',folder,itemType:'RecurringMaster',organizer:owner,
    guests:[guest],subject:'Серия',start,end,startTz:'UTC',cancelled:false,allDay:false,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
  const slot={...master,id:'slot',ck:'slot-ck',itemType:'Occurrence',seriesId:master.id,recurrenceId:start};
  const binding={key,hash:key,email:owner,ready:true,gen:0,c:{getProperty:()=>false},rows:[
    {id:invitation.id},{id:item.id,title:item.subject,a:item.start,organizer:{address:owner},guests:item.att},
  ]};
  const ctx=createContext({MeetingWire:{
    draft:value=>value,personalDraft:value=>value,folderRequest:kind=>kind,parseFolder:echo,
    detailsRequest:id=>({id}),details:echo,personalCheckRequest:id=>({id}),personalCheck:echo,
    messageId:value=>value,find:(_folder,_by,value)=>value,found:echo,
    response:{accept:'Accept'},comment:()=>'',reply:(_action,id)=>({kind:'reply',id}),
    create:(_folder,value)=>({kind:'meeting',value}),personal:(_folder,value)=>({kind:'personal',value}),parseWrite:echo,
    seriesRequest:id=>({id}),series:echo,occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:echo,
    occurrenceChange:(id,ck,index,value)=>({id,ck,index,value}),occurrenceAck:echo,
    cancelOccurrence:(id,ck,index)=>({id,ck,index}),deleteAck:()=>true,
  },OrganizerWire:{
    detailXml:id=>({id,organizer:true}),detail:echo,values,edit:values,
    eq:(a,b)=>JSON.stringify(values(a))===JSON.stringify(values(b)),proposalXml:id=>({id}),proposalMessage:echo,
    changeXml:(id,ck,_item,value,mark)=>({id,ck,value,mark}),ack:echo,
  },PlannerWire:{
    spec:(_owner,spec)=>spec,availabilityRequest:()=>null,availability:echo,suggestions:(_spec,rows)=>rows,
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);

  let token=0,journal={},created;
  const ctl=new ctx.OccurrenceController({
    binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>`token-${++token}`,hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{journal=structuredClone(entries);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      switch(op){
        case 'GetFolder':return body;
        case 'GetUserAvailability':return [{start,end,optionalConflicts:[]}];
        case 'FindItem':assert.equal(body,messageId);return {id:'proposal'};
        case 'GetItem':
          if(body.id==='proposal')return {id:body.id,link:{id:item.id},internetId:messageId,from:guest,proposal:change};
          if(body.id===invitation.id)return {...invitation};
          if(body.id===item.id)return {...item};
          if(body.id===created?.id)return {...created};
          assert.ok(body.id===slot.id||body.id===master.id);
          if(body.index!==undefined)assert.equal(body.index,1);
          if(body.organizer)return {...slot,org:owner,mine:'Organizer',type:slot.itemType,
            meeting:true,sent:true,modify:true,remove:true};
          return {...(body.index!==undefined||body.id===slot.id?slot:master)};
        case 'CreateItem':
          if(body.kind==='reply'){
            assert.equal(body.id,invitation.id);
            invitation.mine='Accept';
            return {};
          }
          created={...body.value,id:'created',folder,org:owner,itemType:'Single',isMeeting:body.kind==='meeting',
            guests:body.value.required||[]};
          return {id:created.id};
        case 'UpdateItem':{
          const target=body.index===undefined?item:slot;
          assert.equal(body.id,target===item?item.id:master.id);
          Object.assign(target,body.value,{mark:body.mark});
          if(loseUpdateAck)throw new Error('Синтетическая потеря ответа после применения');
          return {id:target.id};
        }
        case 'DeleteItem':assert.equal(body.id,master.id);slot.cancelled=true;return {};
        default:assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  const calls=[],io=ctl.io;
  ctl.io=function(...args){calls.push(args);return io.apply(this,args);};
  return {ctl,calls};
}

const previews={
  // Чтения папок, приглашения из календаря, доступности и данных организатора
  // используют уже полученный контекст previewIO, не вызывая io повторно.
  previewCreate:{run:ctl=>ctl.previewCreate(key,draft),flags:[true]},
  previewReply:{run:ctl=>ctl.previewReply(key,{kind:'calendar',id:'invitation'},'accept'),flags:[true]},
  previewPersonal:{run:ctl=>ctl.previewPersonal(key,personal),flags:[true]},
  previewPlanned:{run:ctl=>ctl.previewPlanned(key,draft,planner),flags:[true]},
  orgPreview:{run:(ctl,stamp)=>ctl.orgPreview(key,'meeting',stamp,'change',{...values(draft),...change}),flags:[true]},
  orgProposalPreview:{run:ctl=>ctl.orgProposalPreview(key,messageId),flags:[true]},
  // rememberOccurrenceSend открывает второй контекст через обычный io
  // для повторных чтений серии и экземпляра. Флаг нужен только первому io.
  occPreview:{run:ctl=>ctl.occPreview(key,'master',{...selection,change}),flags:[true,false]},
  occCancelPreview:{run:ctl=>ctl.occCancelPreview(key,'master',selection),flags:[true,false]},
};

async function issuePreview(name,ctl,observe){
  let stamp;
  if(name==='orgPreview')({stamp}=await observe('orgInspect',()=>ctl.orgInspect(key,'meeting')));
  const {run,flags}=previews[name];
  const view=await observe(name,()=>run(ctl,stamp),{expectedFlags:flags});
  assert.ok(view.token&&ctl.previews.has(view.token),name);
  return view.token;
}

test('Только пути предпросмотра передают в io третий аргумент true',async()=>{
  function observeCalls({calls}){
    return async(name,run,{needsIO=true,expectedFlags}={})=>{
      const before=calls.length,result=await run(),args=calls.slice(before);
      if(needsIO)assert.ok(args.length,`${name}: нет вызовов io`);
      const flags=args.map(([,,forPreview])=>{
        if(forPreview)assert.equal(forPreview,true,`${name}: флаг предпросмотра не равен true`);
        return forPreview===true;
      });
      assert.equal(flags.filter(Boolean).length,expectedFlags?.filter(Boolean).length??0,
        `${name}: число вызовов io с флагом true`);
      if(expectedFlags)assert.deepEqual(flags,expectedFlags,`${name}: порядок флагов вызовов io`);
      return result;
    };
  }
  for(const name of Object.keys(previews)){
    const h=setup(),{ctl}=h,observe=observeCalls(h);
    const token=await issuePreview(name,ctl,observe);
    // checkPreview при подтверждении проверяет привязку, но не включает preview-режим io,
    // в том числе когда confirm передаёт токен в occSubmit.
    const result=await observe(`confirm (${name})`,()=>ctl.confirm(token));
    assert.deepEqual({...result},{accepted:true,verified:true,duplicate:false},name);
  }
  for(const {preview,pending,recover,code} of [
    {preview:'occPreview',pending:'occPending',recover:'occRecover',code:'OccurrenceUncertain'},
    {preview:'orgPreview',pending:'orgList',recover:'orgRecover',code:'OrganizerUncertain'},
  ]){
    const h=setup({loseUpdateAck:true}),{ctl}=h,observe=observeCalls(h);
    const token=await issuePreview(preview,ctl,observe);
    await observe(`confirm (${preview}, потеря ответа)`,()=>assert.rejects(ctl.confirm(token),{code}));
    const list=()=>observe(pending,()=>ctl[pending](key),{needsIO:false});
    const entries=value=>pending==='orgList'?value.pending:value;
    assert.equal(entries(await list()).length,1,pending);
    const result=await observe(recover,()=>recover==='occRecover'?ctl.occRecover(key,'master',1,date):ctl.orgRecover(key,'meeting'));
    assert.equal(result.verified,true,recover);
    assert.equal(entries(await list()).length,0,pending);
  }
});
