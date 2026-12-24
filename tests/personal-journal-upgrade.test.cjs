'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{join}=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {EWS_OLD_DIR:oldDir,EWS_NEW_DIR:newDir}=process.env;
const local=oldDir===undefined&&newDir===undefined;
const hash=value=>createHash('sha256').update(value).digest('hex');
const id='one',before='Старая',after='Новая & тема',owner='a@example.invalid';
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z',now=Date.parse(start);
const other={[hash('create')]:{state:'pending',at:now,sig:hash('create')}};
const alias=hash(JSON.stringify(['personal-edit-lock-v1',hash('a'),id]));
const pending={...other,[alias]:{state:'pending',at:now,personalOp:'subject',item:id,ck:'v',target:hash(after)}};
const update='<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="one" ChangeKey="v"/>'+
  '<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Subject"/>'+
  '<t:CalendarItem><t:Subject>Новая &amp; тема</t:Subject></t:CalendarItem>'+
  '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>';

function runtime(dir){
  const read=file=>readFileSync(join(dir,file),'utf8');
  // В извлечённом XPI помощники уже встроены в api.js.
  return read('api.js').replace('/* @ews:static-helpers */',()=>[
    'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
    'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
  ].map(name=>read(name+'.js')).join('\n;\n'));
}

// Синтетический ответ по образцу personal-edit-card-runtime, без клиентской страницы.
function parser(Ews){
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  return {parseFromString(reply){
    const {op,mail,ck,subject,modify}=JSON.parse(reply);
    const rights=modify?[T('EffectiveRights',[T('Read','true'),T('Modify','true')])]:[];
    const data=op==='GetFolder'?M('Folders',[T('CalendarFolder',[
      T('FolderId',[],{Id:'cal'}),T('FolderClass','IPF.Appointment'),...rights])]):
      M('Items',[T('CalendarItem',[
        T('ItemId',[],{Id:id,ChangeKey:ck}),T('ParentFolderId',[],{Id:'cal'}),T('CalendarItemType','Single'),
        T('IsMeeting','false'),T('IsRecurring','false'),T('IsCancelled','false'),T('IsAllDayEvent','false'),
        T('Subject',subject),T('Location','Зал'),T('Start',start),T('End',end),...rights,
        T('Organizer',[T('Mailbox',[T('EmailAddress',mail),T('RoutingType','SMTP')])])])]);
    const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
}
const copy=files=>new Map(Array.from(files,([path,bytes])=>[path,Buffer.from(bytes)]));
const row=({ck,subject})=>({id,ck,title:subject,a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null});
function boot(dir,files,events,first,apply,version='162.0'){
  const calls=[],writes=[],posts=[];
  const IOUtils={exists:async path=>files.has(path),getChildren:async()=>[...files.keys()],
    async stat(path){
      if(!files.has(path))throw Object.assign(Error(path),{name:'NotFoundError'});
      return {size:files.get(path).length};
    },
    readJSON:async path=>JSON.parse(files.get(path)),async write(path,data){
      writes.push(path);files.set(path,Buffer.from(data));
    }};
  const env=vm.createContext({URL,Intl,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    Date:class extends Date{static now(){return now;}},
    Services:{appinfo:{version},vc:{compare:(a,b)=>parseInt(a,10)-parseInt(b,10)},
      wm:{getMostRecentWindow:()=>({TextEncoder})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(runtime(dir),env,{filename:join(dir,'api.js')});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const bindings=new Map(['a','b'].map(key=>[key,{key,email:key+'@example.invalid',hash:hash(key),gen:1,
    ready:true,c:{getProperty:()=>false},rows:first?[row(events[key])]:[]}]));
  const reader=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'profile',ensure:async()=>{},cfg:{domains:[]},bindings});
  const paths=Array.from(bindings.values(),b=>reader.journalFile(b));
  assert.notEqual(paths[0],paths[1]);
  if(first)for(const b of bindings.values())files.set(reader.journalFile(b),Buffer.from(JSON.stringify({version:1,owner:b.hash,entries:other})));
  const expected=Ews.wrap(update);
  reader.meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>bindings.get(k)??null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>parser(Ews),refresh(){},
    readJournal:b=>reader.readJournal(b),saveJournal:(b,e)=>reader.saveJournal(b,e),
    async call(b,auth,op,xml){
      // Регистрируем каждую попытку до ошибки: контроллер может перехватить исключение.
      calls.push({key:b.key,op,xml});
      if(op!=='GetFolder'&&op!=='GetItem'){
        posts.push({key:b.key,op,xml,files:copy(files)});
        if(first&&apply&&b.key==='a'&&op==='UpdateItem'&&xml===expected)Object.assign(events.a,{ck:'v2',subject:after});
        throw Error('Разрыв связи');
      }
      const modify=xml.includes(`FieldURI="${op==='GetFolder'?'folder':'item'}:EffectiveRights"`);
      return JSON.stringify({op,mail:b.email,modify,...events[b.key]});
    }});
  return {api:reader.getAPI({}).ewsReader,bindings,paths,calls,writes,posts,expected};
}

function inspection(calls,key){
  assert.deepEqual(calls.map(c=>[c.key,c.op]),[[key,'GetFolder'],[key,'GetFolder'],[key,'GetItem']]);
  assert.doesNotMatch(calls[0].xml,/<t:Mailbox>/);
  assert.ok(calls[1].xml.includes(`<t:EmailAddress>${key}@example.invalid</t:EmailAddress>`));
  assert.ok(calls[2].xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
}
async function restrictedStart(files,saved,events,paths,args,token){
  const {api,calls,posts,writes,paths:current}=boot(newDir??'xpi',files,structuredClone(events),false,false,'163.0');
  assert.deepEqual(current,paths);
  // Общая инвентаризация доступна, хотя персональная сверка закрыта.
  const inventory=structuredClone(await api.localInventory());
  assert.deepEqual(inventory.orphans,[]);
  assert.deepEqual(inventory.mailboxes.map(({key,journalBytes,pending,unverified,journalError})=>
    [key,journalBytes,pending,unverified,journalError]),[
    ['a',saved.get(paths[0]).length,2,0,false],['b',saved.get(paths[1]).length,1,0,false]
  ]);
  const blocked={code:'BETA_READONLY',message:'В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.'};
  for(const key of ['a','b']){
    assert.deepEqual(structuredClone(await api.occPending(key)),[]);
    assert.deepEqual(structuredClone(await api.personalList(key)),[]);
    await assert.rejects(api.personalEditPending(key),blocked);
    await assert.rejects(api.personalItemPending(key,id),blocked);
    await assert.rejects(api.personalDeletePending(key),blocked);
    await assert.rejects(api.personalSubjectStage(key,...args.slice(1)),blocked);
    await assert.rejects(api.personalSubjectReconcile(key,id),blocked);
  }
  await assert.rejects(api.personalSubjectConfirm(token),blocked);
  assert.equal(await api.personalSubjectDiscard(token),false);
  assert.deepEqual(calls,[]);assert.deepEqual(posts,[]);
  assert.deepEqual(writes,[]);assert.deepEqual(files,saved);
}
for(const via163 of [false,true])for(const apply of [false,true])test(`Журнал: ${local?'текущие исходники':'два извлечённых рантайма'}, ${via163?'через 163.0':'напрямую'}, разрыв ${apply?'после':'до'} применения`,async()=>{
  assert.ok(local||(oldDir?.trim()&&newDir?.trim()),'Нужны оба каталога: EWS_OLD_DIR и EWS_NEW_DIR');
  const events={a:{ck:'v',subject:before},b:{ck:'vb',subject:before}},files=new Map();
  const old=boot(oldDir??'xpi',files,events,true,apply),initial=copy(files);
  const {revision}=await old.api.personalInspect('a',id);
  const args=['a',id,before,after,revision];
  const {token}=await old.api.personalSubjectStage(...args);
  assert.match(token,/^personal-edit:/);assert.deepEqual(old.writes,[]);
  await assert.rejects(old.api.personalSubjectConfirm(token),{code:'Uncertain'});
  for(const n of [0,3,6])inspection(old.calls.slice(n,n+3),'a');
  assert.equal(old.calls.length,10);
  const [a,b]=old.paths,saved=copy(files);
  assert.deepEqual(old.posts,[{key:'a',op:'UpdateItem',xml:old.expected,files:saved}]);
  assert.deepEqual(old.writes,[a]);assert.deepEqual(saved.get(b),initial.get(b));
  assert.deepEqual(JSON.parse(saved.get(a)),{version:1,owner:hash('a'),entries:pending});
  assert.deepEqual(events.a,apply?{ck:'v2',subject:after}:{ck:'v',subject:before});

  // Передаём байты под прежними именами, не пересобираем журнал из JSON.
  const restored=copy(saved);
  if(via163)await restrictedStart(restored,saved,events,old.paths,args,token);
  const next=boot(newDir??'xpi',restored,structuredClone(events),false,false);
  const {api,calls,bindings}=next;
  assert.deepEqual(next.paths,old.paths);
  const list={owner,items:[{id,field:'subject',at:now}]};
  assert.deepEqual(structuredClone(await api.personalEditPending('a')),list);
  assert.deepEqual(structuredClone(await api.personalEditPending('b')),{owner:'b@example.invalid',items:[]});
  for(const [key,field] of [['a','subject'],['b',null]])
    assert.deepEqual(structuredClone(await api.personalItemPending(key,id)),{owner:key+'@example.invalid',id,field});
  await assert.rejects(api.personalSubjectReconcile('b',id),{code:'Uncertain'});
  await assert.rejects(api.personalSubjectConfirm(token),{code:'PreviewExpired'});
  assert.deepEqual(calls,[]);
  assert.deepEqual(bindings.get('a').rows,[]);
  const result=await api.personalSubjectReconcile('a',id);
  assert.deepEqual(structuredClone(result),{owner,state:apply?'target-present':'unchanged',verified:false});
  inspection(calls,'a');
  for(const {xml} of calls)assert.match(xml,/:EffectiveRights"/);
  assert.deepEqual(next.writes,[]);assert.deepEqual(restored,saved);

  // Возвращаем строки только после сверки: отказ Stage не должен объясняться отсутствием кэша.
  for(const key of ['a','b'])bindings.get(key).rows=[row(events[key])];
  const fresh=await api.personalInspect('a',id);
  inspection(calls.slice(3),'a');
  await assert.rejects(api.personalSubjectStage(...args),{code:'Uncertain'});
  await assert.rejects(api.personalSubjectStage('a',id,fresh.subject,'Ещё одна тема',fresh.revision),{code:'Uncertain'});
  assert.deepEqual(structuredClone(await api.personalEditPending('a')),list);
  assert.equal(calls.length,6);
  const second=await api.personalInspect('b',id);
  const review=await api.personalSubjectStage('b',id,before,after,second.revision);
  assert.match(review.token,/^personal-edit:/);assert.equal(await api.personalSubjectDiscard(review.token),true);
  inspection(calls.slice(6,9),'b');inspection(calls.slice(9),'b');
  assert.deepEqual(next.posts,[]);assert.deepEqual(next.writes,[]);assert.deepEqual(restored,saved);
});
