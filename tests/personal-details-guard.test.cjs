'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const json=JSON.stringify,hash=x=>createHash('sha256').update(x).digest('hex');
const owner='me@example.invalid',key='k',id='i',box=hash('box');
const start='2030-01-02T10:00:00Z',end='2030-01-02T11:00:00Z';
const before={subject:'Планы',location:'Зал'},replace={subject:'А & Б, «План»',location:'Зал <2>'};
const clear={...replace,location:''},literal={...replace,location:'очистить'};
const details='details',other='sensitivity',expired={code:'PreviewExpired'},busy={code:'Uncertain'};
const reads=['journal','auth','GetFolder','GetFolder','GetItem','journal'];
const alias=item=>hash(json(['personal-edit-lock-v1',box,item]));
const neighbor={[alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash('Сосед')}};
function pending(after,field=details,at=1){
  const target=hash(field===details?json([after.subject,after.location]):'Confidential');
  return {...neighbor,[alias(id)]:{state:'pending',at,personalOp:field,item:id,ck:'old',target}};
}

// Только синтетический DOM ответа. Права, поля и подтверждение разбирает настоящий MeetingWire.
function response({soap,m,t},{op,item,strict}){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const kind=op==='GetFolder'?'Folder':'Item';
  const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:
    [n('ItemId',[],{Id:id,ChangeKey:item.ck})];
  if(op==='GetItem')fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject',item.subject),
    ...(item.location===''?[]:[n('Location',item.location)]),n('Sensitivity',item.sensitivity),
    n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsRecurring','false'),n('IsCancelled','false'),
    n('IsAllDayEvent','false'),n('Start',start),n('End',end),
    n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]));
  if(strict)fields.push(n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
  const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
  const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
  const reply=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
  return {documentElement:n('Envelope',[n('Body',[reply],{},soap)],{},soap)};
}
function setup(after=replace,entries=neighbor){
  const item={...before,ck:'old',sensitivity:'Personal'};
  const s={item,after,entries:structuredClone(entries),log:[],requests:[],writes:[],saves:[]};
  s.reset=()=>{s.log.length=s.requests.length=0;};
  s.restart=()=>{
    const ctx=vm.createContext({writeRestricted:()=>false});vm.runInContext(source,ctx);
    const b=s.b={key,gen:1,email:owner,hash:box,ready:true,c:{getProperty:()=>false},rows:[]};
    const W=ctx.MeetingWire;
    s.readBodies=[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest(id)];
    const bodies=s.bodies={details:W.personalDetailsUpdate(id,'old',after.subject,after.location),
      sensitivity:W.personalSensitivityUpdate(id,'old','Confidential')};
    s.c=new ctx.MeetingController({binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,hash,uuid:()=>'u',
      credentials:async()=>{s.log.push('auth');},parser:()=>({parseFromString:xml=>response(ctx.Ews,JSON.parse(xml))}),
      readJournal:async()=>{s.log.push('journal');return structuredClone(s.entries);},
      saveJournal:async(_,next)=>{s.log.push('save');s.entries=structuredClone(next);s.saves.push(structuredClone(next));},
      async call(_,auth,op,body){
        s.log.push(op);s.requests.push(body);
        if(op==='GetFolder'||op==='GetItem'){
          const snapshot=json({op,item,strict:body.includes(':EffectiveRights')});
          if(op==='GetItem'&&s.pause)await s.pause();
          return snapshot;
        }
        s.writes.push({op,body,entries:structuredClone(s.entries)});
        if(s.loss==='before')throw Error('Обрыв до применения');
        if(op!=='UpdateItem')throw Error('Неожиданная операция');
        if(body===bodies.details)Object.assign(item,after);
        else if(body===bodies.sensitivity)item.sensitivity='Confidential';
        else throw Error('Неожиданный XML');
        item.ck='new';
        if(s.loss==='after')throw Error('Ответ потерян после применения');
        const ack=json({op,item});
        Object.assign(item,s.diff);
        return ack;
      }});
    s.reset();
  };
  s.restart();
  s.cache=async()=>{
    s.b.rows=[{id,ck:item.ck,title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:start,b:end}];
    s.revision=(await s.c.personalInspect(key,id)).revision;s.reset();
  };
  s.view=field=>field===details?{owner,before,after}:{owner,before:'Personal',after:'Confidential'};
  s.stage=async(field=details)=>{
    const p=field===details?await s.c.personalDetailsStage(key,id,before.subject,before.location,after.subject,after.location,s.revision):
      await s.c.personalSensitivityStage(key,id,'Personal','Confidential',s.revision);
    a.match(p.token,/^\S+$/);a.deepEqual(structuredClone(p),{...s.view(field),token:p.token});return p.token;
  };
  s.confirm=(field,token)=>field===details?s.c.personalDetailsConfirm(token):s.c.personalSensitivityConfirm(token);
  return s;
}
function attempt(s,field=details){
  const at=s.writes[0]?.entries[alias(id)]?.at;
  a.ok(Number.isSafeInteger(at)&&at>0);
  const entries=pending(s.after,field,at);
  a.deepEqual(s.writes,[{op:'UpdateItem',body:s.bodies[field],entries}]);
  a.deepEqual(s.saves[0],entries);return entries;
}
async function success(s,field,result){
  a.deepEqual(structuredClone(await result),{...s.view(field),verified:true});
  a.deepEqual(s.saves,[attempt(s,field),neighbor]);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.requests,[...s.readBodies,s.bodies[field],s.readBodies[2]]);
  a.deepEqual(s.log.slice(s.log.indexOf('UpdateItem')),['UpdateItem','GetItem','journal','save']);
}
async function reconcile(s,state){
  const entries=structuredClone(s.entries),saves=s.saves.length,writes=s.writes.length;
  a.deepEqual(s.b.rows,[]);s.reset();
  const result=s.c.personalDetailsReconcile(key,id);
  if(state==='Uncertain')await a.rejects(result,busy);
  else a.deepEqual(structuredClone(await result),{owner,state,verified:false});
  a.deepEqual(s.log,reads);a.deepEqual(s.requests,s.readBodies);a.deepEqual(s.b.rows,[]);
  a.deepEqual(s.entries,entries);a.equal(s.saves.length,saves);a.equal(s.writes.length,writes);
}

test('Stage: обе замены показаны, нет резерва и записи',async()=>{
  const s=setup();await s.cache();const token=await s.stage();
  a.deepEqual(s.log,reads);a.deepEqual(s.requests,s.readBodies);
  a.equal(s.c.personalDetailsDiscard(token),true);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.writes,[]);a.deepEqual(s.saves,[]);
});
test('Контроль стенда: подтверждение другого поля с контрольным чтением',async()=>{
  const s=setup();await s.cache();const token=await s.stage(other);s.reset();
  await success(s,other,s.confirm(other,token));
});
for(const [name,after] of [['замена пары',replace],['очистка без Location',clear],['буквальное «очистить»',literal]]){
  test(`Подтверждение: ${name}, одна запись и одноразовый токен`,async()=>{
    const s=setup(after);await s.cache();const token=await s.stage();s.reset();
    await success(s,details,s.confirm(details,token));
    s.reset();await a.rejects(s.confirm(details,token),expired);a.deepEqual(s.log,[]);
  });
}
for(const [name,diff] of [['заменена только тема',{location:before.location}],['заменено только место',{subject:before.subject}],
  ['сменился ключ после ответа',{ck:'third'}]]){
  test(`Контрольный GetItem: ${name} — резерв остаётся`,async()=>{
    const s=setup();await s.cache();const token=await s.stage();s.reset();s.diff=diff;
    await a.rejects(s.confirm(details,token),busy);
    a.deepEqual(s.requests,[...s.readBodies,s.bodies.details,s.readBodies[2]]);
    const entries=attempt(s);a.deepEqual(s.saves,[entries]);a.deepEqual(s.entries,entries);
    s.reset();await a.rejects(s.confirm(details,token),expired);a.deepEqual(s.log,[]);
  });
}
function immediate(p){
  return Promise.race([p,new Promise((_,reject)=>setImmediate(()=>reject(Error('Ожидание снятия блокировки'))))]);
}
for(const [winner,loser] of [[details,other],[other,details]]){
  test(`До резерва: ${winner} на GetItem, токен ${loser} поглощён без чтений`,async()=>{
    const s=setup();await s.cache();const first=await s.stage(winner),second=await s.stage(loser);
    a.notEqual(first,second);s.reset();
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    s.pause=()=>{s.pause=null;entered.resolve();return release.promise;};
    const result=s.confirm(winner,first);
    try{
      await immediate(Promise.race([entered.promise,result]));
      a.deepEqual(s.log,reads.slice(0,-1));a.deepEqual(s.entries,neighbor);a.deepEqual(s.saves,[]);a.deepEqual(s.writes,[]);
      for(const error of [busy,expired]){
        await a.rejects(immediate(s.confirm(loser,second)),error);a.deepEqual(s.log,reads.slice(0,-1));
      }
    }finally{release.resolve();}
    await success(s,winner,result);s.reset();
    await a.rejects(s.confirm(loser,second),expired);await a.rejects(s.confirm(winner,first),expired);a.deepEqual(s.log,[]);
  });
}
for(const [name,after,current,ck,state] of [
  ['исходная пара',replace,before,'old','unchanged'],['изменён только ключ',replace,before,'new','changed'],
  ['только тема',replace,{...before,subject:replace.subject},'new','changed'],
  ['только место',replace,{...before,location:replace.location},'new','changed'],
  ['обе замены',replace,replace,'new','target-present'],['цель со старым ключом',replace,replace,'old','Uncertain'],
  ['нет Location',clear,clear,'new','target-present'],['буквальное «очистить»',literal,literal,'new','target-present'],
  ['вместо очистки записано слово',clear,literal,'new','changed'],['вместо слова нет Location',literal,clear,'new','changed']]){
  test(`Сверка без кэша: ${name} → ${state}`,async()=>{
    const s=setup(after,pending(after));Object.assign(s.item,current,{ck});
    await reconcile(s,state);await reconcile(s,state);
  });
}
for(const [loss,after] of [['before',replace],['after',replace],['after',clear],['after',literal]]){
  test(`Обрыв ${loss==='after'?'после':'до'} применения ${json(after)}: повтор запрещён и после перезапуска`,async()=>{
    const s=setup(after);await s.cache();
    const token=await s.stage(),spare=await s.stage(),another=await s.stage(other);
    s.reset();s.loss=loss;await a.rejects(s.confirm(details,token),busy);
    const entries=attempt(s),applied=loss==='after';
    a.deepEqual(s.requests,[...s.readBodies,s.bodies.details]);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);
    a.deepEqual(s.item,{...applied?after:before,ck:applied?'new':'old',sensitivity:'Personal'});
    s.loss=null;s.reset();await a.rejects(s.confirm(details,token),expired);a.deepEqual(s.log,[]);
    await a.rejects(s.confirm(details,spare),busy);await a.rejects(s.confirm(other,another),busy);
    await a.rejects(s.stage(),busy);a.deepEqual(s.log,['journal','journal','journal']);
    s.restart();await reconcile(s,applied?'target-present':'unchanged');
    Object.assign(s.item,before,{ck:'third'});await reconcile(s,'changed');
    await s.cache();await a.rejects(s.stage(),busy);await a.rejects(s.stage(other),busy);
    a.deepEqual(s.log,['journal','journal']);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);attempt(s);
  });
}
