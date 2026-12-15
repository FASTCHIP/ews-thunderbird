'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',key='k',id='i',box=hash('box');
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',box,item]));
const neighbor={[alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash('Сосед')}};
const pending=(personalOp,value,at=1)=>({...neighbor,[alias(id)]:{state:'pending',at,personalOp,item:id,ck:'old',target:hash(value)}});
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['journal','auth','GetFolder','GetFolder','GetItem','journal'];
const start='2030-01-02T10:00:00Z',end='2030-01-02T11:00:00Z';

// Только синтетический DOM ответа. Поля и права разбирает MeetingWire.
function response({soap,m,t},op,strict,d){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    nodeType:1,childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const kind=op==='GetFolder'?'Folder':'Item';
  const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:
    [n('ItemId',[],{Id:id,ChangeKey:d.ck})];
  if(op==='GetItem')fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject','Планы'),n('LegacyFreeBusyStatus',d.busy),
    n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
    n('IsAllDayEvent','false'),n('Start',start),n('End',end),n('ReminderIsSet',String(d.reminder!=='off')),
    n('ReminderMinutesBeforeStart',d.reminder==='off'?'0':d.reminder),
    n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]));
  if(strict)fields.push(n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
  const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
  const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
  const reply=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
  return {documentElement:n('Envelope',[n('Body',[reply],{},soap)],{},soap)};
}
function setup(before='off',after='0'){
  const item={ck:'old',busy:'Busy',reminder:before};
  const s={item,entries:structuredClone(neighbor),log:[],writes:[],saves:[],requests:[]};
  const views={reminder:{owner,before,after},busy:{owner,before:'Busy',after:'Free'}};
  s.restart=()=>{
    const ctx=vm.createContext({writeRestricted:()=>false});vm.runInContext(source,ctx);
    const b=s.b={key,gen:1,email:owner,hash:box,ready:true,c:{getProperty:()=>false},rows:[]};
    const W=s.W=ctx.MeetingWire;
    s.c=new ctx.MeetingController({binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,hash,uuid:()=>'u',
      credentials:async()=>{s.log.push('auth');},parser:()=>({parseFromString:xml=>{
        const {op,strict,data}=JSON.parse(xml);return response(ctx.Ews,op,strict,data);
      }}),
      readJournal:async()=>{s.log.push('journal');return structuredClone(s.entries);},
      saveJournal:async(_,entries)=>{s.log.push('save');s.entries=structuredClone(entries);s.saves.push(structuredClone(entries));},
      async call(_,auth,op,body){
        s.log.push(op);s.requests.push(body);
        if(op==='GetItem'||op==='GetFolder'){
          const reply=JSON.stringify({op,strict:body.includes(':EffectiveRights'),data:item});
          if(op==='GetItem'&&s.pause)await s.pause();
          return reply;
        }
        s.writes.push({op,body,entries:structuredClone(s.entries)});
        if(s.loss==='before')throw Error('Обрыв до применения');
        if(body===W.personalBusyUpdate(id,'old','Free'))item.busy='Free';
        else if(body===W.personalReminderUpdate(id,'old',after))item.reminder=after;
        else throw Error('Неожиданный SOAP');
        item.ck='new';
        if(s.loss==='after')throw Error('Ответ потерян после применения');
        return JSON.stringify({op,data:item});
      }});
  };
  s.restart();
  s.cache=async()=>{
    s.b.rows=[{id,ck:item.ck,title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:start,b:end}];
    s.revision=(await s.c.personalInspect(key,id)).revision;
    s.log.length=s.requests.length=0;
  };
  s.stage=async field=>{
    const v=views[field],args=[key,id,v.before,v.after,s.revision];
    const p=field==='busy'?await s.c.personalBusyStage(...args):await s.c.personalReminderStage(...args);
    a.match(p.token,/^\S+$/);a.deepEqual({...p},{...v,token:p.token});return p.token;
  };
  s.confirm=(field,token)=>field==='busy'?s.c.personalBusyConfirm(token):s.c.personalReminderConfirm(token);
  s.attempt=field=>{
    const value=views[field].after,at=s.writes[0]?.entries[alias(id)]?.at;
    a.ok(Number.isSafeInteger(at)&&at>0);
    const entries=pending(field,value,at);
    const body=field==='busy'?s.W.personalBusyUpdate(id,'old',value):s.W.personalReminderUpdate(id,'old',value);
    a.deepEqual(s.writes,[{op:'UpdateItem',body,entries}]);a.deepEqual(s.saves[0],entries);
    return entries;
  };
  s.success=async(field,result)=>{
    a.deepEqual({...await result},{...views[field],verified:true});
    a.deepEqual(s.saves,[s.attempt(field),neighbor]);a.deepEqual(s.entries,neighbor);
    a.deepEqual(s.log.slice(s.log.indexOf('UpdateItem')),['UpdateItem','GetItem','journal','save']);
  };
  return s;
}

test('Контроль Stage: off и ноль различаются, резерв и запись отсутствуют',async()=>{
  for(const [before,after] of [['off','0'],['0','off']]){
    const s=setup(before,after);await s.cache();
    const token=await s.stage('reminder');a.deepEqual(s.log,reads);
    a.equal(s.c.personalReminderDiscard(token),true);a.deepEqual(s.entries,neighbor);
    a.deepEqual(s.writes,[]);a.deepEqual(s.saves,[]);
  }
});
for(const field of ['busy','reminder']){
  test(`${field}: подтверждение, контрольное чтение и снятие только своего резерва`,async()=>{
    const s=setup();await s.cache();const token=await s.stage(field);
    await s.success(field,s.confirm(field,token));
  });
}
test('Контроль busy: потерянный ответ, резерв и сверка без кэша',async()=>{
  const s=setup();await s.cache();const token=await s.stage('busy');s.loss='after';
  await a.rejects(s.confirm('busy',token),uncertain);
  const entries=s.attempt('busy');s.restart();s.log.length=0;
  a.deepEqual({...await s.c.personalBusyReconcile(key,id)},{owner,state:'target-present',verified:false});
  a.deepEqual(s.log,reads);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);
});
function immediate(p){
  return Promise.race([p,new Promise((_,reject)=>setImmediate(()=>reject(Error('Ожидание снятия блокировки'))))]);
}
for(const [winner,loser] of [['reminder','busy'],['busy','reminder']]){
  test(`До резерва: ${winner} задержан на GetItem, ${loser} поглощён без чтений`,async()=>{
    const s=setup();await s.cache();const first=await s.stage(winner),second=await s.stage(loser);
    a.notEqual(first,second);s.log.length=0;
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    s.pause=()=>{s.pause=null;entered.resolve();return release.promise;};
    const result=s.confirm(winner,first);
    try{
      await immediate(Promise.race([entered.promise,result]));
      a.deepEqual(s.log,reads.slice(0,-1));a.deepEqual(s.entries,neighbor);a.deepEqual(s.saves,[]);a.deepEqual(s.writes,[]);
      for(const error of [uncertain,expired]){
        await a.rejects(immediate(s.confirm(loser,second)),error);a.deepEqual(s.log,reads.slice(0,-1));
      }
    }finally{release.resolve();}
    await s.success(winner,result);
    const log=s.log.slice();await a.rejects(s.confirm(loser,second),expired);await a.rejects(s.confirm(winner,first),expired);
    a.deepEqual(s.log,log);
  });
  test(`Токен ${winner} нельзя подтвердить как ${loser}`,async()=>{
    const s=setup();await s.cache();const token=await s.stage(winner);s.log.length=0;
    await a.rejects(s.confirm(loser,token),expired);await a.rejects(s.confirm(winner,token),expired);a.deepEqual(s.log,[]);
  });
}
async function reconcile(s,state){
  const entries=structuredClone(s.entries),saves=s.saves.length,writes=s.writes.length,W=s.W;
  a.deepEqual(s.b.rows,[]);s.log.length=s.requests.length=0;
  const result=s.c.personalReminderReconcile(key,id);
  if(state==='Uncertain')await a.rejects(result,uncertain);
  else a.deepEqual({...await result},{owner,state,verified:false});
  a.deepEqual(s.log,reads);
  a.deepEqual(s.requests,[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest(id)]);
  a.deepEqual(s.entries,entries);a.equal(s.saves.length,saves);a.equal(s.writes.length,writes);
}
for(const [before,after] of [['off','0'],['0','off']]){
  test(`Независимая сверка резерва ${before} → ${after} без токена и кэша`,async()=>{
    const s=setup(before,after);s.entries=pending('reminder',after);s.restart();
    await reconcile(s,'unchanged');
    s.item.ck='new';await reconcile(s,'changed');
    s.item.reminder=after;await reconcile(s,'target-present');await reconcile(s,'target-present');
    s.item.ck='old';await reconcile(s,'Uncertain');
  });
  for(const loss of ['after','before']){
    test(`${before} → ${after}: обрыв ${loss==='after'?'после':'до'} применения, повтор запрещён и после перезапуска`,async()=>{
      const s=setup(before,after);await s.cache();
      const token=await s.stage('reminder'),spare=await s.stage('reminder'),busy=await s.stage('busy');
      s.loss=loss;await a.rejects(s.confirm('reminder',token),uncertain);
      const entries=s.attempt('reminder');a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);
      const applied=loss==='after';a.equal(s.item.reminder,applied?after:before);a.equal(s.item.ck,applied?'new':'old');
      await a.rejects(s.confirm('reminder',token),expired);
      await a.rejects(s.confirm('reminder',spare),uncertain);await a.rejects(s.confirm('busy',busy),uncertain);
      await a.rejects(s.stage('reminder'),uncertain);
      s.loss=null;s.restart();
      await reconcile(s,applied?'target-present':'unchanged');
      await a.rejects(s.c.personalBusyReconcile(key,id),{code:'JournalInvalid'});
      a.deepEqual(s.log,[...reads,'journal']);
      s.item.ck='third';s.item.reminder=before;await reconcile(s,'changed');
      await s.cache();await a.rejects(s.stage('reminder'),uncertain);await a.rejects(s.stage('busy'),uncertain);
      a.deepEqual(s.log,['journal','journal']);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);s.attempt('reminder');
    });
  }
}
test('Сверка напоминания отклоняет резерв занятости до обращения к EWS',async()=>{
  const s=setup();s.entries=pending('busy','Free');s.restart();
  await a.rejects(s.c.personalReminderReconcile(key,id),{code:'JournalInvalid'});
  a.deepEqual(s.log,['journal']);a.deepEqual(s.entries,pending('busy','Free'));
});
