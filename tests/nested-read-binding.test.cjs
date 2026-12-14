/* P3 grid60: фиксация текущего поведения, а не его одобрение.
   При подмене внутри вложенных чтений IdentityChanged вместо PreviewExpired
   означает, что пользователь видит «привязка изменилась» вместо «предпросмотр устарел». */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',guest='guest@example.invalid';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const firstFolder='GetFolder:primary',masterRead='GetItem:master';
const throughMaster=[firstFolder,`GetFolder:${email}`,masterRead];

function setup(){
  const a={key:'box',hash:'box',email,auth:'basic',ready:true,dead:false,
    c:{getProperty:()=>false},rows:[{id:'single',a:old.start,organizer:{address:email},guests:[{address:guest}]}]};
  const b={...a,auth:'oauth2'};
  let current=a,nextToken=0,journal={},transition;
  const calls=[],saves=[];
  const single={id:'single',ck:'single-key',uid:'single-uid',folder:'calendar',type:'Single',
    org:email,mine:'Organizer',att:[{email:guest,role:'Required'}],subject:'Встреча',location:'',
    allDay:false,recurring:false,meeting:true,sent:true,cancelled:false,complete:true,
    modify:true,remove:true,cancelAction:true,...old};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:single.folder,itemType:'RecurringMaster',
    organizer:email,guests:[guest],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start,cancelled:false};
  const items=new Map([single,master,occ].map(item=>[item.id,item]));
  const values=({subject,location,start,end})=>({subject,location,start,end});
  const response=(_parser,body)=>body;
  const ctx=createContext({MeetingWire:{
    folderRequest:(_folder,owner)=>({owner}),parseFolder:response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:response,occurrenceRead:response,
    occurrenceChange:(_id,_ck,_index,values)=>({id:occ.id,values}),
    cancelOccurrence:()=>({id:occ.id}),occurrenceAck:()=>({id:occ.id}),deleteAck:()=>true,
  },OrganizerWire:{
    values,edit:values,eq:(a,b)=>JSON.stringify(values(a))===JSON.stringify(values(b)),
    detailXml:id=>({id,detail:true}),detail:response,
    changeXml:(id,_ck,_old,values,mark)=>({id,values,mark}),ack:()=>{},
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===a.key?current:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async box=>box.auth,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),
    async saveJournal(box,entries){saves.push(box);journal=structuredClone(entries);},
    async call(box,auth,op,body){
      const target=op==='GetFolder'?body.owner||'primary':body.id;
      const request=`${op}:${target}`;
      calls.push({box,auth,op,request});
      const item=items.get(body.id);
      if(op==='GetFolder'||op==='GetItem'){
        if(op==='GetItem')assert.ok(item,'Неожиданный ItemId: '+body.id);
        const answer=op==='GetFolder'?single.folder:body.detail&&item!==single?
          {...single,id:item.id,ck:item.ck,uid:item.uid,type:item.itemType}:{...item};
        if(transition?.request===request){
          assert.equal(box,a);
          assert.equal(current,a);
          current=transition.next;
          transition=null;
        }
        return answer;
      }
      if(op==='UpdateItem'&&(item===single||item===occ)){
        Object.assign(item,body.values);
        if(body.mark)item.mark=body.mark;
        return {};
      }
      if(op==='DeleteItem'&&item===occ){occ.cancelled=true;return {};}
      assert.fail('Неожиданный SOAP-вызов: '+request);
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  return {ctl,a,b,calls,saves,journal:()=>journal,current:()=>current,
    async preview(kind){
      let view;
      if(kind==='org'){
        const {stamp}=await ctl.orgInspect(a.key,single.id);
        view=await ctl.orgPreview(a.key,single.id,stamp,'change',{...values(single),...change});
      }else if(kind==='occCancel'){
        view=await ctl.occCancelPreview(a.key,master.id,{date,audience:'SendToAllAndSaveCopy'});
      }else{
        view=await ctl.occPreview(a.key,master.id,{date,audience:'SendToNone',change});
      }
      assert.equal(ctl.previews.get(view.token).binding,a);
      return view.token;
    },
    switchOnResponse(request,next){transition={request,next};},
  };
}

async function assertRejected(kind,reads,code){
  const h=setup(),token=await h.preview(kind),before=h.calls.length;
  const next=code==='Unavailable'?null:h.b;
  h.switchOnResponse(reads.at(-1),next);
  await assert.rejects(h.ctl.confirm(token),{code});
  assert.equal(h.current(),next);
  const calls=h.calls.slice(before);
  // Точная последовательность чтений исключает любые команды записи, в том числе UpdateItem и DeleteItem.
  assert.deepEqual(calls.map(call=>call.request),reads);
  assert.ok(calls.every(call=>call.box===h.a&&call.auth===h.a.auth));
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.journal(),{});
}

test('orgSubmit: A → B в ответе первого GetFolder внутри owned() даёт IdentityChanged без записи',async()=>{
  await assertRejected('org',[firstFolder],'IdentityChanged');
});

test('occSubmit: A → B при первом чтении мастера внутри occState даёт IdentityChanged без записи',async()=>{
  for(const kind of ['occChange','occCancel']){
    await assertRejected(kind,[firstFolder],'IdentityChanged');
    await assertRejected(kind,throughMaster,'IdentityChanged');
  }
});

test('неизменная привязка: прежний успешный результат, одна команда записи и одна квитанция',async()=>{
  for(const [kind,request] of [['org','UpdateItem:single'],['occChange','UpdateItem:occ'],['occCancel','DeleteItem:occ']]){
    const h=setup(),token=await h.preview(kind),before=h.calls.length;
    assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
    const writes=h.calls.slice(before).filter(call=>!['GetFolder','GetItem'].includes(call.op));
    assert.deepEqual(writes.map(call=>call.request),[request]);
    assert.equal(writes[0].box,h.a);
    assert.equal(writes[0].auth,h.a.auth);
    assert.ok(h.saves.length>0&&h.saves.every(box=>box===h.a));
    assert.deepEqual(Object.values(h.journal()).map(({state,verified})=>({state,verified})),[{state:'sent',verified:true}]);
  }
});

test('исчезновение привязки в ответе вложенного чтения даёт Unavailable без записи',async()=>{
  await assertRejected('org',[firstFolder],'Unavailable');
  for(const kind of ['occChange','occCancel']){
    await assertRejected(kind,[firstFolder],'Unavailable');
    await assertRejected(kind,throughMaster,'Unavailable');
  }
});
