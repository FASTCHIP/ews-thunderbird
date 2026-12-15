'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',key='k',id='i',box=hash('box');
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',box,item]));
const neighbor={[alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash('Сосед')}};
const views={sensitivity:{owner,before:'Personal',after:'Confidential'},busy:{owner,before:'Busy',after:'Free'}};
const pending=(field,at=1)=>({...neighbor,[alias(id)]:{state:'pending',at,personalOp:field,item:id,ck:'old',target:hash(views[field].after)}});
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['journal','auth','GetFolder','GetFolder','GetItem','journal'];
const start='2030-01-02T10:00:00Z',end='2030-01-02T11:00:00Z';

// Синтетический DOM транспорта. Папки, права, поля и подтверждение разбирает MeetingWire.
function response({soap,m,t},{op,strict,item}){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const kind=op==='GetFolder'?'Folder':'Item';
  const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:
    [n('ItemId',[],{Id:id,ChangeKey:item.ck})];
  if(op==='GetItem')fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject','Планы'),n('Sensitivity',item.sensitivity),
    n('LegacyFreeBusyStatus',item.busy),n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsRecurring','false'),
    n('IsCancelled','false'),n('IsAllDayEvent','false'),n('Start',start),n('End',end),
    n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]));
  if(strict)fields.push(n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
  const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
  const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
  const reply=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
  return {documentElement:n('Envelope',[n('Body',[reply],{},soap)],{},soap)};
}
function setup(entries=neighbor){
  const item={ck:'old',sensitivity:'Personal',busy:'Busy'};
  const s={item,entries:structuredClone(entries),log:[],requests:[],writes:[],saves:[]};
  s.reset=()=>{s.log.length=s.requests.length=0;};
  s.restart=()=>{
    const ctx=vm.createContext({writeRestricted:()=>false});vm.runInContext(source,ctx);
    const b=s.b={key,gen:1,email:owner,hash:box,ready:true,c:{getProperty:()=>false},rows:[]};
    const W=ctx.MeetingWire;
    s.readBodies=[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest(id)];
    const bodies=s.bodies={sensitivity:W.personalSensitivityUpdate(id,'old','Confidential'),busy:W.personalBusyUpdate(id,'old','Free')};
    s.c=new ctx.MeetingController({binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,hash,uuid:()=>'u',
      credentials:async()=>{s.log.push('auth');},parser:()=>({parseFromString:xml=>response(ctx.Ews,JSON.parse(xml))}),
      readJournal:async()=>{s.log.push('journal');return structuredClone(s.entries);},
      saveJournal:async(_,next)=>{s.log.push('save');s.entries=structuredClone(next);s.saves.push(structuredClone(next));},
      async call(_,auth,op,body){
        s.log.push(op);s.requests.push(body);
        if(op==='GetFolder'||op==='GetItem'){
          const snapshot=JSON.stringify({op,item,strict:body.includes(':EffectiveRights')});
          if(op==='GetItem'&&s.pause)await s.pause();
          return snapshot;
        }
        s.writes.push({op,body,entries:structuredClone(s.entries)});
        if(s.loss==='before')throw Error('Обрыв до применения');
        const field=Object.keys(bodies).find(f=>bodies[f]===body);
        if(!field||op!=='UpdateItem')throw Error('Неожиданный SOAP');
        Object.assign(item,{ck:'new',[field]:views[field].after});
        if(s.loss==='after')throw Error('Ответ потерян после применения');
        return JSON.stringify({op,item});
      }});
    s.reset();
  };
  s.restart();
  s.cache=async()=>{
    s.b.rows=[{id,ck:item.ck,title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:start,b:end}];
    s.revision=(await s.c.personalInspect(key,id)).revision;s.reset();
  };
  s.stage=async field=>{
    const v=views[field],args=[key,id,v.before,v.after,s.revision];
    const p=field==='busy'?await s.c.personalBusyStage(...args):await s.c.personalSensitivityStage(...args);
    a.match(p.token,/^\S+$/);a.deepEqual({...p},{...v,token:p.token});return p.token;
  };
  s.confirm=(field,token)=>field==='busy'?s.c.personalBusyConfirm(token):s.c.personalSensitivityConfirm(token);
  return s;
}
function attempt(s,field){
  const at=s.writes[0]?.entries[alias(id)]?.at;
  a.ok(Number.isSafeInteger(at)&&at>0);
  const entries=pending(field,at);
  a.deepEqual(s.writes,[{op:'UpdateItem',body:s.bodies[field],entries}]);
  a.deepEqual(s.saves[0],entries);return entries;
}
async function success(s,field,result){
  a.deepEqual({...await result},{...views[field],verified:true});
  a.deepEqual(s.saves,[attempt(s,field),neighbor]);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.requests,[...s.readBodies,s.bodies[field],s.readBodies[2]]);
  a.deepEqual(s.log.slice(s.log.indexOf('UpdateItem')),['UpdateItem','GetItem','journal','save']);
}
async function reconcile(s,state,field='sensitivity'){
  const entries=structuredClone(s.entries),saves=s.saves.length,writes=s.writes.length;
  a.deepEqual(s.b.rows,[]);s.reset();
  const result=field==='busy'?s.c.personalBusyReconcile(key,id):s.c.personalSensitivityReconcile(key,id);
  if(state==='Uncertain')await a.rejects(result,uncertain);
  else a.deepEqual({...await result},{owner,state,verified:false});
  a.deepEqual(s.log,reads);a.deepEqual(s.requests,s.readBodies);a.deepEqual(s.b.rows,[]);
  a.deepEqual(s.entries,entries);a.equal(s.saves.length,saves);a.equal(s.writes.length,writes);
}

test('Положительный контроль Stage: конфиденциальность без резерва и записи',async()=>{
  const s=setup();await s.cache();const token=await s.stage('sensitivity');
  a.deepEqual(s.log,reads);a.deepEqual(s.requests,s.readBodies);
  a.equal(s.c.personalSensitivityDiscard(token),true);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.writes,[]);a.deepEqual(s.saves,[]);
});
for(const field of ['busy','sensitivity']){
  test(`${field}: успешное подтверждение с контрольным чтением и снятием только своего резерва`,async()=>{
    const s=setup();await s.cache();const token=await s.stage(field);s.reset();
    await success(s,field,s.confirm(field,token));
  });
}
test('Контроль занятости: потеря ответа и сверка после перезапуска',async()=>{
  const s=setup();await s.cache();const token=await s.stage('busy');s.loss='after';
  await a.rejects(s.confirm('busy',token),uncertain);const entries=attempt(s,'busy');
  a.deepEqual(s.entries,entries);s.restart();await reconcile(s,'target-present','busy');
});
function immediate(p){
  return Promise.race([p,new Promise((_,reject)=>setImmediate(()=>reject(Error('Ожидание снятия блокировки'))))]);
}
for(const [winner,loser] of [['sensitivity','busy'],['busy','sensitivity']]){
  test(`До резерва: ${winner} задержан на GetItem, токен ${loser} поглощён без чтений`,async()=>{
    const s=setup();await s.cache();const first=await s.stage(winner),second=await s.stage(loser);
    a.notEqual(first,second);s.reset();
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
    await success(s,winner,result);
    const log=s.log.slice();await a.rejects(s.confirm(loser,second),expired);await a.rejects(s.confirm(winner,first),expired);
    a.deepEqual(s.log,log);
  });
  test(`Токен ${winner} нельзя подтвердить как ${loser}`,async()=>{
    const s=setup();await s.cache();const token=await s.stage(winner);s.reset();
    await a.rejects(s.confirm(loser,token),expired);await a.rejects(s.confirm(winner,token),expired);a.deepEqual(s.log,[]);
  });
  test(`Сверка ${loser} отклоняет резерв ${winner} до обращения к EWS`,async()=>{
    const entries=pending(winner),s=setup(entries);
    const result=loser==='busy'?s.c.personalBusyReconcile(key,id):s.c.personalSensitivityReconcile(key,id);
    await a.rejects(result,{code:'JournalInvalid'});a.deepEqual(s.log,['journal']);a.deepEqual(s.entries,entries);
  });
}
for(const [ck,sensitivity,state] of [['new','Confidential','target-present'],['old','Personal','unchanged'],
  ['third','Private','changed'],['old','Confidential','Uncertain']]){
  test(`Независимая сверка без токена и кэша: ${state}`,async()=>{
    const s=setup(pending('sensitivity'));Object.assign(s.item,{ck,sensitivity});
    await reconcile(s,state);await reconcile(s,state);
  });
}
for(const loss of ['after','before']){
  test(`Обрыв ${loss==='after'?'после':'до'} применения: одна попытка, повтор запрещён и после перезапуска`,async()=>{
    const s=setup();await s.cache();
    const token=await s.stage('sensitivity'),spare=await s.stage('sensitivity'),busy=await s.stage('busy');
    s.reset();s.loss=loss;await a.rejects(s.confirm('sensitivity',token),uncertain);
    const entries=attempt(s,'sensitivity'),applied=loss==='after';
    a.deepEqual(s.requests,[...s.readBodies,s.bodies.sensitivity]);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);
    a.deepEqual(s.item,{ck:applied?'new':'old',sensitivity:applied?'Confidential':'Personal',busy:'Busy'});
    s.loss=null;s.reset();await a.rejects(s.confirm('sensitivity',token),expired);
    await a.rejects(s.confirm('sensitivity',spare),uncertain);await a.rejects(s.confirm('busy',busy),uncertain);
    await a.rejects(s.stage('sensitivity'),uncertain);a.deepEqual(s.log,['journal','journal','journal']);
    s.restart();await reconcile(s,applied?'target-present':'unchanged');
    await a.rejects(s.c.personalBusyReconcile(key,id),{code:'JournalInvalid'});a.deepEqual(s.log,[...reads,'journal']);
    Object.assign(s.item,{ck:'third',sensitivity:'Personal'});await reconcile(s,'changed');
    await s.cache();await a.rejects(s.stage('sensitivity'),uncertain);await a.rejects(s.stage('busy'),uncertain);
    a.deepEqual(s.log,['journal','journal']);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);attempt(s,'sensitivity');
  });
}
