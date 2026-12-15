'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const hash=v=>require('node:crypto').createHash('sha256').update(v).digest('hex');
const source=['zones','recurrence','core','meeting-wire','meeting-controller'].map(f=>fs.readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const owner='me@example.invalid',key='k',id='i',box=hash('box');
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',box,item]));
const neighbor={[alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash('Сосед')}};
const before={busy:'Busy',subject:'Планы'},after={busy:'Free',subject:'Итоги'};
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const view=field=>({owner,before:before[field],after:after[field]});
function response({soap,m,t},d,ack){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:'',getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const msg=(tag,v,attrs)=>n(tag,v,attrs,m),op=ack?'UpdateItem':'GetItem';
  const fields=[n('ItemId',[],{Id:id,ChangeKey:d.ck})];
  if(!ack)fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject',d.subject),n('LegacyFreeBusyStatus',d.busy),
    n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsRecurring','false'),n('IsCancelled','false'),
    n('IsAllDayEvent','false'),n('Start',d.start),n('End',d.end),
    n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]),
    n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
  const reply=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg('Items',[n('CalendarItem',fields)])],{ResponseClass:'Success'});
  return {documentElement:n('Envelope',[n('Body',[msg(op+'Response',[msg('ResponseMessages',[reply])])],{},soap)],{},soap)};
}
async function setup(){
  const item={...before,ck:'old',start:'2030-01-02T10:00:00Z',end:'2030-01-02T11:00:00Z'};
  const s={item,entries:structuredClone(neighbor),log:[],writes:[],saves:0};
  s.cache=()=>{s.b.rows=[{id,ck:item.ck,title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:item.start,b:item.end}];};
  s.restart=()=>{
    const ctx=vm.createContext({writeRestricted:()=>false});vm.runInContext(source,ctx);
    const b=s.b={key,gen:1,email:owner,hash:box,ready:true,c:{getProperty:()=>false},rows:[]};
    const c=s.c=new ctx.MeetingController({binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,hash,uuid:()=>'u',
      credentials:async()=>{s.log.push('auth');},parser:()=>({parseFromString:xml=>response(ctx.Ews,item,xml==='<ack/>')}),
      readJournal:async()=>{s.log.push('readJournal');return structuredClone(s.entries);},
      saveJournal:async(_,entries)=>{s.log.push('saveJournal');s.saves++;s.entries=structuredClone(entries);},
      async call(_,auth,op,body){
        s.log.push(op);if(op==='GetFolder')return 'f';
        if(op==='GetItem'){if(s.pause)await s.pause();return '<item/>';}
        const field=body.includes('<t:LegacyFreeBusyStatus>')?'busy':'subject';
        const expected=field==='busy'?ctx.MeetingWire.personalBusyUpdate(id,'old',after.busy):ctx.MeetingWire.personalSubjectUpdate(id,'old',after.subject);
        s.writes.push({op,field,correct:body===expected,entries:structuredClone(s.entries)});
        Object.assign(item,{ck:'new',[field]:after[field]});
        if(s.lost)throw Error('Ответ потерян');return '<ack/>';
      }});
    c.W={...ctx.MeetingWire,parseFolder:()=>'f',personalModifyFolder:()=>'f',personalRead:(p,x)=>ctx.MeetingWire.personalModifyRead(p,x,false)};
  };
  s.restart();s.cache();
  const {revision}=await s.c.personalInspect(key,id);
  s.stage=async field=>{
    const p=field==='busy'?await s.c.personalBusyStage(key,id,before.busy,after.busy,revision):
      await s.c.personalSubjectStage(key,id,before.subject,after.subject,revision);
    a.match(p.token,/^\S+$/);a.deepEqual({...p},{...view(field),token:p.token});
    return p.token;
  };
  s.confirm=(field,token)=>field==='busy'?s.c.personalBusyConfirm(token):s.c.personalSubjectConfirm(token);
  return s;
}
function attempt(s,field){
  a.equal(s.writes.length,1);
  const at=s.writes[0].entries[alias(id)]?.at;a.ok(Number.isSafeInteger(at)&&at>0);
  const entries={...neighbor,[alias(id)]:{state:'pending',at,personalOp:field,item:id,ck:'old',target:hash(after[field])}};
  a.deepEqual(s.writes[0],{op:'UpdateItem',field,correct:true,entries});
  return entries;
}
function immediate(promise){
  return Promise.race([promise,new Promise((_,reject)=>setImmediate(()=>reject(Error('Подтверждение ждёт снятия блокировки'))))]);
}
for(const [winner,loser] of [['subject','subject'],['busy','subject'],['subject','busy']]){
  test(`До резерва: ${winner} удерживает GetItem, второй токен ${loser} поглощается без чтений`,async()=>{
    const s=await setup(),first=await s.stage(winner),second=await s.stage(loser);
    a.notEqual(first,second);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    s.pause=()=>{s.pause=null;entered.resolve();return release.promise;};
    const result=s.confirm(winner,first);
    try{
      await immediate(Promise.race([entered.promise,result]));
      a.equal(s.log.at(-1),'GetItem');a.equal(s.saves,0);a.deepEqual(s.entries,neighbor);a.deepEqual(s.writes,[]);
      const log=s.log.slice();
      for(const error of [uncertain,expired]){
        await a.rejects(immediate(s.confirm(loser,second)),error);a.deepEqual(s.log,log);
      }
    }finally{release.resolve();}
    a.deepEqual({...await result},{...view(winner),verified:true});
    await a.rejects(s.confirm(loser,second),expired);await a.rejects(s.confirm(winner,first),expired);
    attempt(s,winner);a.equal(s.saves,2);a.deepEqual(s.entries,neighbor);
  });
}
test('Отмена занятости одноразовая и не затрагивает тему',async()=>{
  const s=await setup(),token=await s.stage('busy'),subject=await s.stage('subject');
  a.equal(s.c.personalBusyDiscard(subject),false);a.equal(s.c.personalSubjectDiscard(token),false);
  a.equal(s.c.personalBusyDiscard(token),true);a.equal(s.c.personalBusyDiscard(token),false);
  await a.rejects(s.confirm('busy',token),expired);a.equal(s.c.personalSubjectDiscard(subject),true);
  a.equal(s.saves,0);a.deepEqual(s.writes,[]);
});
for(const field of ['subject','busy']){
  test(`${field}: после потери ответа и перезапуска сверка без кэша не разрешает повтор`,async()=>{
    const s=await setup(),token=await s.stage(field),spare=await s.stage('subject');s.lost=true;
    await a.rejects(s.confirm(field,token),uncertain);
    const pending=attempt(s,field);a.deepEqual(s.entries,pending);a.equal(s.item[field],after[field]);
    await a.rejects(s.confirm(field,token),expired);await a.rejects(s.confirm('subject',spare),uncertain);
    await a.rejects(s.stage(field),uncertain);
    s.lost=false;s.restart();
    const read=()=>field==='busy'?s.c.personalBusyReconcile(key,id):s.c.personalSubjectReconcile(key,id);
    for(const [ck,value,state] of [['new',after[field],'target-present'],['new',after[field],'target-present'],
      ['third',before[field],'changed'],['old',before[field],'unchanged']]){
      Object.assign(s.item,{ck,[field]:value});s.log.length=0;
      a.deepEqual({...await read()},{owner,state,verified:false});a.deepEqual(s.log,['readJournal','auth','GetFolder','GetFolder','GetItem','readJournal']);
      a.deepEqual(s.entries,pending);a.equal(s.saves,1);a.equal(s.writes.length,1);
    }
    s.item[field]=after[field];await a.rejects(read(),uncertain);
    s.item.ck='new';s.cache();
    const {revision}=await s.c.personalInspect(key,id);
    await a.rejects(field==='busy'?s.c.personalBusyStage(key,id,after.busy,before.busy,revision):
      s.c.personalSubjectStage(key,id,after.subject,before.subject,revision),uncertain);
    a.deepEqual(s.entries,pending);a.equal(s.saves,1);a.equal(s.writes.length,1);
  });
}
