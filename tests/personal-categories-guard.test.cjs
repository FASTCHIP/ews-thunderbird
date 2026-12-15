'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const json=JSON.stringify,hash=x=>createHash('sha256').update(x).digest('hex');
const owner='me@example.invalid',key='k',id='i',box=hash('box');
const start='2030-01-02T10:00:00Z',end='2030-01-02T11:00:00Z';
const before=['План, А; Б','Архив'],replace=['Зал, А; Б & В','Срочно'],reverse=[...before].reverse();
const categories='categories',sensitivity='sensitivity';
const alias=item=>hash(json(['personal-edit-lock-v1',box,item]));
const neighbor={[alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash('Сосед')}};
const pending=(field,after,at=1)=>({...neighbor,[alias(id)]:{state:'pending',at,personalOp:field,item:id,ck:'old',
  target:hash(field===categories?json(after):'Confidential')}});
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['journal','auth','GetFolder','GetFolder','GetItem','journal'];

// Транспорт возвращает снимок DOM. Разбор папок, прав, полей и ответа UpdateItem выполняет MeetingWire.
function response({soap,m,t},{op,item,strict}){
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const kind=op==='GetFolder'?'Folder':'Item';
  const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:
    [n('ItemId',[],{Id:id,ChangeKey:item.ck})];
  if(op==='GetItem')fields.push(n('ParentFolderId',[],{Id:'f'}),n('Subject','Планы'),n('Sensitivity',item.sensitivity),
    ...(item.categories?[n('Categories',item.categories.map(x=>n('String',x)))]:[]),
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
  const item={ck:'old',categories:before,sensitivity:'Personal'};
  const s={after,item,entries:structuredClone(entries),log:[],requests:[],writes:[],saves:[]};
  s.reset=()=>{s.log.length=s.requests.length=0;};
  s.restart=()=>{
    const ctx=vm.createContext({writeRestricted:()=>false});vm.runInContext(source,ctx);
    const b=s.b={key,gen:1,email:owner,hash:box,ready:true,c:{getProperty:()=>false},rows:[]};
    const W=ctx.MeetingWire;
    s.readBodies=[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest(id)];
    const bodies=s.bodies={categories:W.personalCategoriesUpdate(id,'old',json(after)),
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
        if(body===bodies.categories)item.categories=after.length?after:null;
        else if(body===bodies.sensitivity)item.sensitivity='Confidential';
        else throw Error('Неожиданный SOAP');
        item.ck='new';
        if(s.loss==='after')throw Error('Ответ потерян после применения');
        return json({op,item});
      }});
    s.reset();
  };
  s.restart();
  s.cache=async()=>{
    s.b.rows=[{id,ck:item.ck,title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:start,b:end}];
    s.revision=(await s.c.personalInspect(key,id)).revision;s.reset();
  };
  s.view=field=>field===categories?{owner,before,after}:{owner,before:'Personal',after:'Confidential'};
  s.stage=async field=>{
    const p=field===categories?await s.c.personalCategoriesStage(key,id,json(before),json(after),s.revision):
      await s.c.personalSensitivityStage(key,id,'Personal','Confidential',s.revision);
    a.match(p.token,/^\S+$/);a.deepEqual(structuredClone(p),{...s.view(field),token:p.token});return p.token;
  };
  s.confirm=(field,token)=>field===categories?s.c.personalCategoriesConfirm(token):s.c.personalSensitivityConfirm(token);
  return s;
}
function attempt(s,field){
  const at=s.writes[0]?.entries[alias(id)]?.at;
  a.ok(Number.isSafeInteger(at)&&at>0);
  const entries=pending(field,s.after,at);
  a.deepEqual(s.writes,[{op:'UpdateItem',body:s.bodies[field],entries}]);
  a.deepEqual(s.saves[0],entries);return entries;
}
async function success(s,field,result){
  a.deepEqual(structuredClone(await result),{...s.view(field),verified:true});
  a.deepEqual(s.saves,[attempt(s,field),neighbor]);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.requests,[...s.readBodies,s.bodies[field],s.readBodies[2]]);
  a.deepEqual(s.log.slice(s.log.indexOf('UpdateItem')),['UpdateItem','GetItem','journal','save']);
}
async function reconcile(s,state,field=categories){
  const entries=structuredClone(s.entries),saves=s.saves.length,writes=s.writes.length;
  a.deepEqual(s.b.rows,[]);s.reset();
  const result=field===categories?s.c.personalCategoriesReconcile(key,id):s.c.personalSensitivityReconcile(key,id);
  if(state==='отказ')await a.rejects(result,e=>['Uncertain','InvalidResponse'].includes(e.code));
  else if(state==='Uncertain')await a.rejects(result,uncertain);
  else a.deepEqual(structuredClone(await result),{owner,state,verified:false});
  if(state!=='отказ')a.deepEqual(s.log,reads);
  else a.deepEqual(s.log.filter(op=>op!=='journal'),reads.slice(1,-1));
  a.deepEqual(s.requests,s.readBodies);a.deepEqual(s.b.rows,[]);
  a.deepEqual(s.entries,entries);a.equal(s.saves.length,saves);a.equal(s.writes.length,writes);
}

test('Контроль Stage: категории без резерва и записи',async()=>{
  const s=setup();await s.cache();const token=await s.stage(categories);
  a.deepEqual(s.log,reads);a.deepEqual(s.requests,s.readBodies);
  a.equal(s.c.personalCategoriesDiscard(token),true);a.deepEqual(s.entries,neighbor);
  a.deepEqual(s.writes,[]);a.deepEqual(s.saves,[]);
});
test('Контроль соседнего поля: подтверждение и сверка после потери ответа',async()=>{
  const s=setup();await s.cache();const token=await s.stage(sensitivity);s.reset();
  await success(s,sensitivity,s.confirm(sensitivity,token));
  const r=setup();await r.cache();const other=await r.stage(sensitivity);r.loss='after';
  await a.rejects(r.confirm(sensitivity,other),uncertain);a.deepEqual(r.entries,attempt(r,sensitivity));
  r.restart();await reconcile(r,'target-present',sensitivity);
});
for(const [name,after] of [['замена с разделителями',replace],['перестановка',reverse],['очистка без поля',[]]]){
  test(`Подтверждение: ${name}, контрольное чтение и снятие только своего резерва`,async()=>{
    const s=setup(after);await s.cache();const token=await s.stage(categories);s.reset();
    await success(s,categories,s.confirm(categories,token));
    const log=s.log.slice();await a.rejects(s.confirm(categories,token),expired);a.deepEqual(s.log,log);
  });
}
function immediate(p){
  return Promise.race([p,new Promise((_,reject)=>setImmediate(()=>reject(Error('Ожидание снятия блокировки'))))]);
}
for(const [winner,loser] of [[categories,sensitivity],[sensitivity,categories]]){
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
    const entries=pending(winner,replace),s=setup(replace,entries);
    const result=loser===categories?s.c.personalCategoriesReconcile(key,id):s.c.personalSensitivityReconcile(key,id);
    await a.rejects(result,{code:'JournalInvalid'});a.deepEqual(s.log,['journal']);a.deepEqual(s.entries,entries);
  });
}
for(const [after,ck,current,state] of [
  [replace,'new',replace,'target-present'],[replace,'old',before,'unchanged'],
  [replace,'new',['Зал','А; Б & В','Срочно'],'changed'],[replace,'old',replace,'Uncertain'],
  [reverse,'new',reverse,'target-present'],[reverse,'new',before,'changed'],
  [[], 'new',null,'target-present'],[[], 'old',null,'отказ'],[replace,'new',null,'отказ']]){
  test(`Сверка без токена и кэша: цель ${json(after)}, ${ck}, поле ${json(current)} → ${state}`,async()=>{
    const s=setup(after,pending(categories,after));Object.assign(s.item,{ck,categories:current});
    await reconcile(s,state);await reconcile(s,state);
  });
}
for(const [loss,after] of [['before',replace],['after',replace],['after',[]]]){
  test(`Обрыв ${loss==='after'?'после':'до'} применения ${json(after)}: повтор запрещён и после перезапуска`,async()=>{
    const s=setup(after);await s.cache();
    const token=await s.stage(categories),spare=await s.stage(categories),other=await s.stage(sensitivity);
    s.reset();s.loss=loss;await a.rejects(s.confirm(categories,token),uncertain);
    const entries=attempt(s,categories),applied=loss==='after';
    a.deepEqual(s.requests,[...s.readBodies,s.bodies.categories]);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);
    a.deepEqual(s.item,{ck:applied?'new':'old',categories:applied?(after.length?after:null):before,sensitivity:'Personal'});
    s.loss=null;s.reset();await a.rejects(s.confirm(categories,token),expired);
    await a.rejects(s.confirm(categories,spare),uncertain);await a.rejects(s.confirm(sensitivity,other),uncertain);
    await a.rejects(s.stage(categories),uncertain);a.deepEqual(s.log,['journal','journal','journal']);
    s.restart();await reconcile(s,applied?'target-present':'unchanged');
    await a.rejects(s.c.personalSensitivityReconcile(key,id),{code:'JournalInvalid'});a.deepEqual(s.log,[...reads,'journal']);
    Object.assign(s.item,{ck:'third',categories:before});await reconcile(s,'changed');
    await s.cache();await a.rejects(s.stage(categories),uncertain);await a.rejects(s.stage(sensitivity),uncertain);
    a.deepEqual(s.log,['journal','journal']);a.deepEqual(s.entries,entries);a.deepEqual(s.saves,[entries]);attempt(s,categories);
  });
}
