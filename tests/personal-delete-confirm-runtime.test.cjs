'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const owner='a@example.invalid',key='a',id='one',subject='Планы';
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z',now=Date.parse(start);
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',hash(key),item]));
const neighbor={[alias('other')]:{state:'pending',at:now,personalOp:'subject',item:'other',ck:'old',target:hash(subject)}};
const pending={...neighbor,[alias(id)]:{state:'pending',at:now,personalOp:'delete',item:id,ck:'v',target:hash('MoveToDeletedItems')}};
const reads=['primary','selected','GetItem'],strict=reads.map(x=>x+':права');
const body='<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone">'+
  '<m:ItemIds><t:ItemId Id="one" ChangeKey="v"/></m:ItemIds></m:DeleteItem>';

function boot(s,cached=true){
  const appinfo={version:'162.0'},vc={compare:(a,b)=>parseInt(a,10)-parseInt(b,10)};
  const window={TextEncoder,TextDecoder,AbortController,async fetch(url,{headers,method,body:xml}){
    const op=headers.SOAPAction.split('/').pop().slice(0,-1);
    if(s.fetches){
      const folder=op==='GetFolder',name=folder?(xml.includes('<t:Mailbox>')?'selected':'primary'):op;
      s.fetches.push(name+(xml.includes(':EffectiveRights"')?':права':''));
      if(folder||op==='GetItem'){
        if(s.waitFor===name)await s.pause();
        return response(op);
      }
      if(op!=='DeleteItem')throw Error(op);
    }
    s.trace.push(op);
    s.writes.push({url,method,action:headers.SOAPAction,xml,journal:JSON.parse(s.bytes).entries});
    if(s.mode==='до эффекта')throw Error('Нет ответа');
    if(s.server){
      const {calendar,deleted}=s.server;
      const item=calendar.get(id);
      assert.ok(item);calendar.delete(id);
      deleted.set('moved',{...item,id:'moved',ck:'m1'});
    }
    s.effects++;
    s.afterMove?.();
    if(s.mode==='после эффекта')throw Error('Нет ответа');
    return response(op);
  }};
  function response(op){
    let done=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(done)return {done:true};done=true;return {done:false,value:Buffer.from(op)};
    }})}};
  }
  const IOUtils={exists:async()=>true,stat:async()=>({size:s.bytes.length}),async readJSON(){
    s.journalReads=(s.journalReads??0)+1;
    if(s.waitFor==='journal')await s.pause();
    return JSON.parse(s.bytes);
  },async write(path,data){
    s.trace.push('save');
    if(s.waitFor==='save')await s.pause();
    if(s.saveError)throw s.saveError;
    s.bytes=Buffer.from(data);s.journal=JSON.parse(s.bytes).entries;s.onSave?.();
  }};
  const env=vm.createContext({URL,Intl,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},setTimeout,clearTimeout,
    Services:{appinfo,vc,wm:{getMostRecentWindow:()=>window}},Date:class extends Date{static now(){return s.now;}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(source,env,{filename:'xpi/api.js'});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const reader=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'memory',ensure:async()=>{}});
  const url='https://exchange.example.invalid/EWS/Exchange.asmx';
  const b={url,key,email:owner,hash:hash(key),gen:1,ready:true,c:{getProperty:()=>false},
    rows:cached?[{id,ck:'v',a:start,b:end,itemType:'Single',title:subject,dateOnly:false,cancelled:false,guests:[],organizer:null}]:[]};
  s.bytes??=Buffer.from(JSON.stringify({version:1,owner:b.hash,entries:s.journal}));
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const parser={parseFromString(op){
    const rights=s.strict?[T('EffectiveRights',['Read','Delete','Modify'].map(right=>
      T(right,String(s.deny!==s.request+right))))]:[];
    const item=s.server?s.server.calendar.get(id):s;
    const missing=op==='GetItem'&&!item;
    const fields=[M('ResponseCode',missing?'ErrorItemNotFound':op==='DeleteItem'&&s.mode==='ошибка ACK'?'ErrorAccessDenied':'NoError')];
    if(op==='GetFolder')fields.push(M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'cal'}),
      ...(s.strict?[T('FolderClass','IPF.Appointment')]:[]),...rights])]));
    if(op==='GetItem'&&item)fields.push(M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:item.id??id,ChangeKey:item.ck}),T('ParentFolderId',[],{Id:'cal'}),
      T('CalendarItemType','Single'),T('IsMeeting','false'),T('IsRecurring','false'),
      T('IsCancelled','false'),T('IsAllDayEvent','false'),T('Subject',item.subject),T('Location','Зал'),
      T('Start',start),T('End',end),...rights,
      ...(s.fetches?[T('StartTimeZone',[],{Id:'UTC'}),T('EndTimeZone',[],{Id:'UTC'})]:[]),
      T('Organizer',[T('Mailbox',[T('EmailAddress',item.organizer),T('RoutingType','SMTP')])])])]));
    const msg=M(op+'ResponseMessage',fields,{ResponseClass:missing?'Error':'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>k===key?b:null,
    offline:()=>false,ownerStillMatches:()=>!s.changed,credentials:async()=>({}),parser:()=>parser,refresh(){},
    readJournal:box=>reader.readJournal(box),saveJournal:(box,entries)=>reader.saveJournal(box,entries),
    async call(box,auth,op,xml){
      if(op==='DeleteItem'||s.fetches&&op==='UpdateItem')return reader.call(box,null,op,xml);
      s.calls?.push({op,xml});
      if(!['GetFolder','GetItem'].includes(op)){s.trace.push(op);throw Error(op);}
      assert.equal(box,b);
      const folder=op==='GetFolder';
      s.request=folder?(xml.includes('<t:Mailbox>')?'selected':'primary'):op;
      s.strict=xml.includes(`FieldURI="${folder?'folder':'item'}:EffectiveRights"`);
      s.trace.push(s.request+(s.strict?':права':''));
      assert.doesNotMatch(xml,/<m:(?:Create|Update|Delete|Send|Move|Copy)/);
      if(folder){
        const mailbox=s.request==='primary'?'':`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`;
        assert.ok(xml.includes(`<t:DistinguishedFolderId Id="calendar">${mailbox}</t:DistinguishedFolderId>`));
        if(s.strict)assert.match(xml,/FieldURI="folder:FolderClass"/);
      }else assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
      return s.fetches?reader.call(box,null,op,xml):op;
    }});
  reader.cfg={domains:[]};reader.bindings=new Map([[key,b]]);
  reader.meet=meet;const api=reader.getAPI({}).ewsReader;
  assert.equal(typeof api.personalDeleteConfirm,'function');assert.equal(api.personalDeleteConfirm.length,1);
  for(const name of ['personalDeleteTake','personalDeleteReserve','personalDeleteRequest'])assert.equal(api[name],undefined);
  return {api,meet,appinfo,rows:b.rows,post:{url,method:'POST',action:`"${Ews.m}/DeleteItem"`,xml:Ews.wrap(body),journal:pending},inspect:()=>api.personalInspect(key,id),
    stage:v=>meet.personalDeleteStage(key,id,v.revision),edit:v=>meet.personalSubjectStage(key,id,subject,'Итоги',v.revision),
    confirm:token=>meet.personalDeleteConfirm(token),fault:code=>err=>err instanceof Ews.Fault&&err.code===code};
}
async function prepare(server,fetches){
  const s={now,ck:'v',subject,organizer:owner,journal:structuredClone(neighbor),trace:[],writes:[],effects:0,server,fetches};
  const runtime=boot(s),view=await runtime.inspect(),{token}=await runtime.stage(view);
  if(fetches)assert.deepEqual(fetches.splice(0),[...reads,...strict]);
  assert.deepEqual(s.trace.splice(0),[...reads,...strict]);assert.deepEqual(s.journal,neighbor);
  assert.equal(typeof runtime.meet.personalDeleteConfirm,'function','Нет внутреннего personalDeleteConfirm');
  return {s,view,token,...runtime};
}

for(const mode of ['ACK','до эффекта','после эффекта','ошибка ACK','нестрогий ACK'])test(mode+': резерв остаётся и после перезапуска',async()=>{
  const {s,meet,confirm,token,fault,post}=await prepare();s.mode=mode;
  if(mode==='нестрогий ACK')meet.W={...meet.W,personalDeleteAck:()=>1};
  if(mode==='ACK')assert.deepEqual(structuredClone(await confirm(token)),{owner,state:'acknowledged',verified:false});
  else await assert.rejects(confirm(token),fault('Uncertain'));
  assert.deepEqual(s.trace.splice(0),[...strict,'save','DeleteItem']);
  assert.deepEqual(s.journal,pending);
  await assert.rejects(confirm(token),fault('PreviewExpired'));
  // Даже если сервер снова показывает исходную запись, журнал запрещает обе операции.
  const bytes=Buffer.from(s.bytes),fresh=boot(s),view=await fresh.inspect();
  await assert.rejects(fresh.stage(view),fresh.fault('Uncertain'));
  await assert.rejects(fresh.edit(view),fresh.fault('Uncertain'));
  assert.deepEqual(s.trace,reads);assert.deepEqual(s.journal,pending);
  assert.deepEqual(s.bytes,bytes);assert.deepEqual(s.writes,[post]);assert.equal(s.effects,mode==='до эффекта'?0:1);
});

for(const [label,change,code,trace] of [
  ...['Read','Delete'].flatMap(right=>reads.map((name,i)=>[name+' без '+right,{deny:name+right},'InvalidResponse',strict.slice(0,i+1)])),
  ['ChangeKey',{ck:'v2'},'Stale',strict],['Ревизия',{subject:'Иное'},'Stale',strict],
  ['Организатор',{organizer:'b@example.invalid'},'WrongPrincipal',strict],['Владелец',{changed:true},'IdentityChanged',[]],
  ['Истечение',{now:now+300000},'PreviewExpired',[]],['TB 163',{version:'163.0'},'BETA_READONLY',[]]
])test(label+' после Stage',async()=>{
  const {s,appinfo,confirm,token,fault}=await prepare();Object.assign(change.version?appinfo:s,change);
  await assert.rejects(confirm(token),fault(code));await assert.rejects(confirm(token),fault('PreviewExpired'));
  assert.deepEqual(s.trace,trace);assert.deepEqual(s.writes,[]);assert.deepEqual(s.journal,neighbor);
});

for(const code of ['PreviewExpired','BETA_READONLY','IdentityChanged'])test('Запрет при сохранении: '+code,async()=>{
  const {s,appinfo,meet,confirm,token,fault}=await prepare();
  s.onSave=()=>{
    if(code==='PreviewExpired')meet.revokePreviews(key);
    else if(code==='BETA_READONLY')appinfo.version='164.0';
    else s.changed=true;
  };
  await assert.rejects(confirm(token),fault(code));
  assert.deepEqual(s.trace,[...strict,'save']);assert.deepEqual(s.journal,pending);assert.deepEqual(s.writes,[]);
});

test('Токен правки и использованный Take не разрешают удаление',async()=>{
  const {s,meet,edit,view,confirm,token,fault}=await prepare();
  const other=await edit(view);await meet.personalDeleteTake(token);
  await assert.rejects(confirm(other.token),fault('PreviewExpired'));await assert.rejects(confirm(token),fault('PreviewExpired'));
  assert.deepEqual(s.trace,[...strict,...strict]);assert.deepEqual(s.writes,[]);assert.deepEqual(s.journal,neighbor);
});

for(const first of ['delete','subject'])test('Общий слот до первого ожидания: '+first,async()=>{
  const {s,meet,edit,view,confirm,token,fault}=await prepare(),other=await edit(view);
  assert.deepEqual(s.trace.splice(0),strict);s.deny='primaryRead';
  const del=()=>confirm(token),update=()=>meet.personalSubjectConfirm(other.token);
  const [winner,loser]=first==='delete'?[del,update]:[update,del];
  await Promise.all([assert.rejects(winner(),fault('InvalidResponse')),assert.rejects(loser(),fault('Uncertain'))]);
  await assert.rejects(loser(),fault('PreviewExpired'));
  assert.deepEqual(s.trace,[strict[0]]);assert.deepEqual(s.writes,[]);assert.deepEqual(s.journal,neighbor);
});

for(const [mode,event,state] of [
  ['до эффекта','без изменений','unchanged'],
  ['до эффекта','правка','changed'],
  ['до эффекта','исчезновение без переноса','source-missing'],
  ['после эффекта','перенос','source-missing'],
  ['ACK','перенос','source-missing']
])test(`Сверка без кэша: ${mode}, ${event}`,async()=>{
  const original={id,ck:'v',subject,organizer:owner},other={...original,id:'other',ck:'old'};
  const calendar=new Map([[id,{...original}],['other',{...other}]]),deleted=new Map();
  const server={calendar,deleted},moved=event==='перенос';
  const {s,confirm,token,fault,post}=await prepare(server);
  s.mode=mode;s.calls=[];
  if(mode==='ACK')assert.deepEqual(structuredClone(await confirm(token)),{owner,state:'acknowledged',verified:false});
  else await assert.rejects(confirm(token),fault('Uncertain'));
  assert.deepEqual(s.trace,[...strict,'save','DeleteItem']);assert.deepEqual(s.writes,[post]);
  assert.deepEqual(s.journal,pending);assert.equal(s.effects,moved?1:0);
  assert.deepEqual(calendar.get('other'),other);
  assert.deepEqual(calendar.get(id),moved?undefined:original);
  assert.deepEqual(deleted,new Map(moved?[['moved',{...original,id:'moved',ck:'m1'}]]:[]));
  if(event==='правка')calendar.get(id).ck='v2';
  if(event==='исчезновение без переноса')assert.ok(calendar.delete(id));

  // Новый процесс получает только байты журнала и доступ к тому же серверу.
  const snapshot=structuredClone(server);
  const fresh={now,server,bytes:Buffer.from(s.bytes),trace:[],calls:[],writes:[],effects:0};
  const {api,meet}=boot(fresh,false);
  assert.equal(typeof meet.personalDeleteReconcile,'function','Нет внутреннего personalDeleteReconcile(key,id)');
  for(let attempt=0;attempt<2;attempt++){
    const result=await meet.personalDeleteReconcile(key,id);
    assert.deepEqual(structuredClone(result),{owner,state,verified:false});
    assert.deepEqual(fresh.trace.splice(0),strict);
    assert.deepEqual(fresh.calls.splice(0),s.calls);
    assert.deepEqual(fresh.writes,[]);assert.equal(fresh.effects,0);
    assert.deepEqual(fresh.bytes,s.bytes);assert.deepEqual(server,snapshot);
  }
  await recoveryPage(api,fresh,state,s.calls);
  assert.deepEqual(fresh.bytes,s.bytes);assert.deepEqual(server,snapshot);
  assert.deepEqual(fresh.writes,[]);assert.equal(fresh.effects,0);assert.deepEqual(s.writes,[post]);
});

function pauseAt(s,where){
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  s.waitFor=where;
  s.pause=()=>{entered.resolve();return resume.promise;};
  return {entered:entered.promise,resume:resume.resolve};
}

function noWrite(s,bytes,prefix){
  assert.deepEqual(s.fetches,prefix);assert.deepEqual(s.trace,prefix);
  assert.deepEqual(s.bytes,bytes);assert.deepEqual(s.journal,neighbor);
  assert.deepEqual(s.writes,[]);assert.equal(s.effects,0);
}

for(const right of ['Read','Delete'])for(const [i,name] of reads.entries())
test(`fetch: после Stage ${name} без ${right}, Modify=true`,async()=>{
  const {s,confirm,token,fault}=await prepare(null,[]),bytes=Buffer.from(s.bytes);
  s.deny=name+right;
  await assert.rejects(confirm(token),fault('InvalidResponse'));
  s.deny=null;
  await assert.rejects(confirm(token),fault('PreviewExpired'));
  noWrite(s,bytes,strict.slice(0,i+1));
});

const edits={
  Location:(meet,v)=>meet.personalLocationStage(key,id,'Зал','Кабинет',v.revision),
  Time:(meet,v)=>meet.personalTimeStage(key,id,start,end,'UTC','2030-03-04T12:00','2030-03-04T13:00',v.revision)
};
for(const [field,stage] of Object.entries(edits))for(const first of ['Delete',field]){
  test(`fetch: Delete и ${field}, первым ${first} до чтения EWS`,async()=>{
    const {s,meet,view,token,fault}=await prepare(null,[]),bytes=Buffer.from(s.bytes);
    const other=await stage(meet,view);
    assert.deepEqual(s.fetches.splice(0),strict);assert.deepEqual(s.trace.splice(0),strict);
    const run=name=>meet[`personal${name}Confirm`](name==='Delete'?token:other.token);
    const second=first==='Delete'?field:'Delete',gate=pauseAt(s,'journal');
    s.deny='primaryRead';
    const winner=assert.rejects(run(first),fault('InvalidResponse'));
    const loser=assert.rejects(run(second),fault('Uncertain'));
    // Waiting on the winner's journal queue is already a violation, not a timeout.
    const locked=await Promise.race([Promise.all([gate.entered,loser]).then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]);
    if(!locked){gate.resume();await Promise.allSettled([winner,loser]);}
    assert.equal(locked,true,'Второе подтверждение не должно ждать очереди журнала');
    noWrite(s,bytes,[]);
    gate.resume();await winner;
    await assert.rejects(run(second),fault('PreviewExpired'));
    await assert.rejects(run(first),fault('PreviewExpired'));
    noWrite(s,bytes,[strict[0]]);
  });

  test(`fetch: резерв ${first} блокирует ${first==='Delete'?field:'Delete'} после перезапуска`,async()=>{
    const {s,meet,view,confirm,token,fault}=await prepare(null,[]);
    if(first==='Delete')await confirm(token);
    else{
      const other=await stage(meet,view);
      assert.deepEqual(s.fetches.splice(0),strict);
      await assert.rejects(meet[`personal${field}Confirm`](other.token),fault('Uncertain'));
    }
    assert.deepEqual(s.fetches,[...strict,first==='Delete'?'DeleteItem':'UpdateItem']);
    assert.equal(s.journal[alias(id)].personalOp,first.toLowerCase());
    const state={now,ck:'v',subject,organizer:owner,bytes:Buffer.from(s.bytes),trace:[],fetches:[],writes:[],effects:0};
    const fresh=boot(state),v=await fresh.inspect();
    await assert.rejects(fresh.stage(v),fresh.fault('Uncertain'));
    await assert.rejects(stage(fresh.meet,v),fresh.fault('Uncertain'));
    assert.deepEqual(state.fetches,reads);assert.deepEqual(state.trace,reads);
    assert.deepEqual(state.bytes,s.bytes);assert.deepEqual(state.writes,[]);
  });
}

test('fetch: сбой записи резерва до фиксации',async()=>{
  const {s,confirm,token,fault}=await prepare(null,[]),bytes=Buffer.from(s.bytes);
  s.saveError=Error('Не удалось сохранить журнал');
  await assert.rejects(confirm(token),err=>err===s.saveError);
  s.saveError=null;
  await assert.rejects(confirm(token),fault('PreviewExpired'));
  assert.deepEqual(s.trace.splice(-1),['save']);noWrite(s,bytes,strict);
});

for(const where of ['journal',...reads,'save'])test(`fetch: отзыв во время ожидания ${where}`,async()=>{
  const {s,meet,confirm,token,fault}=await prepare(null,[]),bytes=Buffer.from(s.bytes);
  const gate=pauseAt(s,where),result=assert.rejects(confirm(token),fault('PreviewExpired'));
  await gate.entered;
  const prefix=where==='save'?strict:strict.slice(0,reads.indexOf(where)+1);
  assert.deepEqual(s.fetches,prefix);assert.deepEqual(s.bytes,bytes);
  meet.revokePreviews(key);gate.resume();await result;
  await assert.rejects(confirm(token),fault('PreviewExpired'));
  if(where!=='save')return noWrite(s,bytes,prefix);
  assert.deepEqual(s.fetches,strict);assert.deepEqual(s.trace,[...strict,'save']);
  assert.deepEqual(s.journal,pending);assert.deepEqual(s.writes,[]);assert.equal(s.effects,0);
});

// Настоящие методы родителя и страница из сборки. Нет строк календаря или открытой карточки.
async function testPage(api,calls,recover){
  const html=readFileSync('xpi/meetings.html','utf8'),e={},browser={ewsReader:{...api}};
  for(const name of ['personalDeletePending','personalDeleteReconcile','personalDeleteStage','personalDeleteConfirm','personalDeleteDiscard']){
    assert.equal(typeof api[name],'function');
    browser.ewsReader[name]=async(...args)=>{
      calls.push([name,...args]);let result;
      try{result=await api[name](...args);}catch(err){
        if(name==='personalDeleteConfirm')e.confirmError=err;
        throw err;
      }
      if(recover)assert.deepEqual(structuredClone(result),name==='personalDeletePending'?{owner,items:[{id,at:now}]}:{owner,state:recover,verified:false});
      if(name==='personalDeleteStage')e.staged=structuredClone(result);
      return result;
    };
  }
  function element(tag){return {tag,value:'',hidden:false,disabled:false,dataset:{},textContent:'',children:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
    setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
  for(const [markup,tag,name] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))
    e[name]={...element(tag),hidden:/\bhidden\b/.test(markup),disabled:/\bdisabled\b/.test(markup)};
  e.pAttachments.querySelector=()=>element('button');
  const document=e.document={hidden:false,getElementById:name=>e[name],createElement:element,querySelectorAll:q=>Object.values(e)
    .filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
  const ui={bind(){},clearResults(){},reset(){}};
  await vm.runInNewContext(read('meetings'),{document,location:{hash:''},browser,PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
  e.owner.value=key;await e.owner.onchange();await e.tabPersonal.onclick();e.pSubject.value='Оставить черновик';
  assert.deepEqual(calls,[]);return e;
}
async function recoveryPage(api,fresh,state,expected){
  const calls=[],e=await testPage(api,calls,state);
  assert.equal(e.pRecovery.hidden,false);assert.equal(e.pPendingList.disabled,false);
  assert.equal(e.pPendingCheck.disabled,true);await e.pPendingList.onclick();
  assert.deepEqual(calls,[['personalDeletePending',key]]);assert.deepEqual(fresh.trace,[]);assert.deepEqual(fresh.calls,[]);
  const choice=e.pPendingChoice;assert.equal(choice.children.length,2,e.pPendingStatus.textContent);
  assert.match(choice.children[1].textContent,/2030/);assert.doesNotMatch(JSON.stringify(choice.children),/one|Планы|other/);
  choice.value=choice.children[1].value;choice.onchange();assert.equal(e.pPendingCheck.disabled,false);
  const action=e.pPendingCheck.onclick;await Promise.all([action(),action()]);await action();
  assert.deepEqual(calls,[['personalDeletePending',key],['personalDeleteReconcile',key,id]]);
  assert.deepEqual(fresh.trace,strict);assert.deepEqual(fresh.calls,expected);
  const label={unchanged:'не изменилось',changed:'изменилось','source-missing':'не найдено'}[state];
  assert.equal(e.pPendingStatus.textContent,`Исходное событие ${label}. Перенос не подтверждён. Перенос не повторялся.`);
  assert.equal(e.pSubject.value,'Оставить черновик');assert.equal(e.pCandidate.value,'');
  e.pPendingClear.onclick();await action();assert.equal(choice.children.length,0);assert.equal(calls.length,2);
  assert.equal(e.pPendingStatus.textContent,'');assert.deepEqual(fresh.trace,strict);
}

for(const mode of ['неизвестный personalOp','нет personalOp','посторонний ключ'])
test(`Общие списки восстановления без карточки: ${mode}`,async()=>{
  const clean=mode==='посторонний ключ',entry={...pending[alias(id)],personalOp:'unknown'};
  if(mode==='нет personalOp')delete entry.personalOp;
  const moved={...pending[alias(id)],item:'move',at:now-60000};
  const journal={...neighbor,[alias(moved.item)]:moved,[clean?hash('unrelated'):alias(id)]:entry};
  const s={now,journal,trace:[],fetches:[],calls:[],writes:[],effects:0};
  const {api,meet,rows}=boot(s,false),bytes=Buffer.from(s.bytes),requests=[],results=[],observed={...api};
  const {readJournal,uuid}=meet.h;
  let reads=0,tokens=0;
  meet.h.readJournal=box=>{reads++;return readJournal(box);};
  meet.h.uuid=()=>{tokens++;return uuid();};
  for(const [name,fn] of Object.entries(api))if(typeof fn==='function')observed[name]=async(...args)=>{
    requests.push([name,...args]);
    const result=await api[name](...args);
    if(name.endsWith('Pending'))results.push(structuredClone(result));
    return result;
  };
  const e=await testPage(observed,[]),expected=[['inspect']];
  function verify(count){
    assert.deepEqual(requests,expected);assert.equal(reads,count);assert.equal(tokens,0);
    assert.deepEqual(rows,[]);assert.deepEqual(s.trace,[]);assert.deepEqual(s.calls,[]);
    assert.deepEqual(s.fetches,[]);assert.deepEqual(s.writes,[]);assert.equal(s.effects,0);
    assert.deepEqual(s.bytes,bytes);assert.deepEqual(s.journal,JSON.parse(bytes).entries);
  }
  verify(0);
  const prefixes=['pEditPending','pPending'];
  assert.equal(e.pEditRecovery.hidden,false);assert.equal(e.pRecovery.hidden,false);
  for(const [i,prefix] of prefixes.entries()){
    const list=e[prefix+'List'];
    assert.equal(list.disabled,false);assert.equal(e[prefix+'Check'].disabled,true);
    assert.deepEqual(e[prefix+'Choice'].children,[]);
    await list.onclick();expected.push([i?'personalDeletePending':'personalEditPending',key]);verify(i+1);
  }
  for(const prefix of prefixes)await e[prefix+'Check'].onclick();
  verify(2);
  const date=at=>new Date(at).toLocaleString('ru-RU');
  const options=label=>clean?[['','Выберите попытку'],['1',label]]:[];
  const failure='Не удалось получить список.';
  assert.deepEqual(prefixes.map(prefix=>{
    const choice=e[prefix+'Choice'];
    return {status:e[prefix+'Status'].textContent,options:choice.children.map(n=>[n.value,n.textContent]),
      disabled:choice.disabled,check:e[prefix+'Check'].disabled};
  }),[
    {status:(clean?'Неподтверждённых изменений: 1.':failure)+' Изменение не подтверждено. Повторной записи не было.',
      options:options(`1. Тема — ${date(now)}`),disabled:!clean,check:true},
    {status:(clean?'Неподтверждённых перемещений: 1.':failure)+' Перенос не подтверждён. Перенос не повторялся.',
      options:options(`1. ${date(moved.at)}`),disabled:!clean,check:true}
  ]);
  assert.deepEqual(results,clean?[{owner,items:[{id:'other',at:now,field:'subject'}]},
    {owner,items:[{id:moved.item,at:moved.at}]}]:[]);
});

const journalLabel='Проверить журнал этого события',checkLabel='Сверить это событие без повтора';
const instruction=mode=>(mode==='ACK'?'Запрос принят.':'Результат запроса неизвестен.')+
  ` Перенос не подтверждён. Не повторяйте запрос. Нажмите «${journalLabel}».`;

// В общем списке после отказа единственный выбор вёл к сверке other вместо one.
for(const mode of ['нет Delete','отзыв','отзыв при save','ACK','до эффекта','после эффекта','TB163 после Stage'])
for(const hidden of mode==='ACK'?[false,true]:[false])
for(const variant of mode==='ACK'?['','future-edit у other','неверный item после ACK']:
  mode==='отзыв'?['','резерв другой карточки для того же ID']:[''])
test(`Адресная сверка: ${mode}${hidden?', Confirm в скрытой вкладке':''}${variant?', '+variant:''}`,async()=>{
  const initial={id,ck:'v',subject,organizer:owner},other={...initial,id:'other',ck:'old'};
  const server={calendar:new Map([[id,{...initial}],['other',{...other}]]),deleted:new Map()};
  const adjacent={[alias('other')]:{...pending[alias(id)],item:'other',ck:'old',at:now}};
  if(variant==='future-edit у other')adjacent[alias('other')].personalOp='future-edit';
  const s={now,server,mode,journal:structuredClone(adjacent),trace:[],fetches:[],calls:[],writes:[],effects:0};
  const {api,meet,post,appinfo}=boot(s),calls=[],before=Buffer.from(s.bytes);
  const observed={...api},requests=[],results=[];
  const corrupt=variant==='неверный item после ACK';
  let rejected=false;
  for(const [name,fn] of Object.entries(api))if(typeof fn==='function')observed[name]=async(...args)=>{
    requests.push([name,...args]);
    if(name==='personalItemPending')calls.push([name,...args]);
    try{
      const value=await api[name](...args);
      if(name==='personalItemPending'||name==='personalDeleteReconcile')results.push(structuredClone(value));
      return value;
    }catch(err){if(name==='personalItemPending')rejected=err;throw err;}
  };
  const e=await testPage(observed,calls);
  requests.length=0;
  await e.pList.onclick();e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();
  const button=pattern=>e.pBrowse.children.find(n=>n.tag==='button'&&n.type==='button'&&!n.hidden&&pattern.test(n.textContent));
  const controls=label=>e.pBrowse.children.filter(n=>!n.hidden&&n.textContent===label);
  function handler(label){
    const nodes=controls(label);assert.equal(nodes.length,1,label);
    const [node]=nodes;assert.equal(node.tag,'button');assert.equal(node.type,'button');
    assert.equal(node.disabled,false);assert.equal(typeof node.onclick,'function');return node.onclick;
  }
  await button(/^Предпросмотр перемещения/).onclick();
  const confirm=handler('Переместить в «Удалённые»'),[stage]=calls;
  assert.deepEqual(stage.slice(0,3),['personalDeleteStage',key,id]);assert.equal(stage.length,4);
  assert.match(stage[3],/^[a-f0-9]{64}$/);
  const expected=[['personalList',key,true],['personalInspect',key,id],stage];
  assert.deepEqual(requests,expected);assert.deepEqual(s.bytes,before);
  assert.deepEqual(controls(journalLabel),[]);assert.deepEqual(controls(checkLabel),[]);
  const prepared=[...reads,...strict],opening=s.calls.slice(),rights=opening.slice(3);
  assert.deepEqual(s.fetches,prepared);assert.equal(opening.length,6);
  const saving=mode==='отзыв при save',beta=mode==='TB163 после Stage';
  const sent=['ACK','до эффекта','после эффекта'].includes(mode),reserved=saving||sent;
  const moved=sent&&mode!=='до эффекта',gate=saving&&pauseAt(s,'save');
  if(beta)appinfo.version='163.0';
  if(mode==='нет Delete')s.deny='selectedDelete';
  const another=variant==='резерв другой карточки для того же ID',matched=reserved||another;
  const entries=matched?{...adjacent,[alias(id)]:pending[alias(id)]}:adjacent;
  let bytes=before;
  if(mode==='отзыв')assert.equal(meet.revokePreviews(key),1);
  if(another){
    bytes=Buffer.from(JSON.stringify({...JSON.parse(before),entries}));
    s.bytes=Buffer.from(bytes);s.journal=structuredClone(entries);
  }
  if(hidden)s.afterMove=()=>{e.document.hidden=true;};
  const running=Promise.all([confirm(),confirm()]);
  if(gate){
    await gate.entered;assert.deepEqual(s.bytes,before);assert.deepEqual(s.writes,[]);
    meet.revokePreviews(key);gate.resume();
  }
  await running;
  assert.equal(e.document.hidden,hidden);e.document.hidden=false;
  if(!hidden)await confirm();
  expected.push(['personalDeleteConfirm',e.staged.token]);
  // getAPI не передаёт внутренний код InvalidResponse странице.
  if(mode==='нет Delete')assert.equal(e.confirmError.message,'Не удалось выполнить операцию EWS: неизвестная ошибка');
  else if(mode==='ACK')assert.equal(e.confirmError,undefined);
  else assert.equal(e.confirmError.code,beta?'BETA_READONLY':sent?'Uncertain':'PreviewExpired');
  assert.equal(e.writeWarning.textContent,'');
  if(reserved)bytes=Buffer.from(s.bytes);
  const checks=reserved?strict:mode==='нет Delete'?strict.slice(0,2):[];
  const prefix=[...prepared,...checks],write=sent?['DeleteItem']:[];
  function verify(reconciled=false){
    assert.deepEqual(requests,expected);assert.deepEqual(calls,expected.slice(2));
    assert.deepEqual(s.fetches,[...prefix,...write,...(reconciled?strict:[])]);
    assert.deepEqual(s.trace,[...prefix,...(reserved?['save']:[]),...write,...(reconciled?strict:[])]);
    assert.deepEqual(s.calls,[...opening,...rights.slice(0,checks.length),...(reconciled?rights:[])]);
    assert.deepEqual(s.writes,sent?[{...post,journal:entries}]:[]);
    const journal=JSON.parse(bytes).entries;
    assert.deepEqual(s.journal,journal);assert.deepEqual(JSON.parse(s.bytes).entries,journal);assert.deepEqual(s.bytes,bytes);
    assert.equal(s.effects,moved?1:0);
    assert.deepEqual(server.calendar,new Map([['other',other],...(moved?[]:[[id,initial]])]));
    assert.deepEqual(server.deleted,new Map(moved?[['moved',{...initial,id:'moved',ck:'m1'}]]:[]));
    assert.equal(e.pSubject.value,'Оставить черновик');assert.deepEqual(controls('Переместить в «Удалённые»'),[]);
  }
  assert.deepEqual(JSON.parse(bytes).entries,entries);
  verify();assert.deepEqual(results,[]);assert.deepEqual(controls(checkLabel),[]);
  const message=e.pBrowseStatus.textContent;
  const lookup=handler(journalLabel);assert.equal(message,instruction(mode));
  if(corrupt){
    s.journal[alias(id)].item='other';
    s.bytes=Buffer.from(JSON.stringify({...JSON.parse(bytes),entries:s.journal}));
    bytes=Buffer.from(s.bytes);
  }
  await Promise.all([lookup(),lookup()]);await lookup();await confirm();
  const reconcile=matched&&!corrupt&&handler(checkLabel);
  expected.push(['personalItemPending',key,id]);verify();
  if(corrupt||beta){
    assert.ok(rejected);assert.deepEqual(results,[]);assert.deepEqual(controls(checkLabel),[]);
    if(beta)assert.equal(rejected.code,'BETA_READONLY');
    else assert.equal(e.pBrowseStatus.textContent,'Сверка недоступна. Перенос не подтверждён. Не повторяйте запрос.');
    return;
  }
  const result={owner,id,field:matched?'delete':null};
  assert.deepEqual(results,[result]);
  if(!matched){
    assert.deepEqual(controls(checkLabel),[]);
    assert.equal(e.pBrowseStatus.textContent,'Для этого события в журнале нет попытки перемещения. Перенос не подтверждён. Не повторяйте запрос.');
    return;
  }
  assert.equal(e.pBrowseStatus.textContent,'В журнале есть попытка перемещения этого события. Она могла быть сделана в другой карточке.'+
    ` Перенос не подтверждён. Не повторяйте запрос. Нажмите «${checkLabel}».`);
  await Promise.all([reconcile(),reconcile()]);await reconcile();await lookup();await confirm();
  expected.push(['personalDeleteReconcile',key,id]);verify(true);
  assert.deepEqual(results,[result,{owner,state:moved?'source-missing':'unchanged',verified:false}]);
  assert.equal(e.pBrowseStatus.textContent,'Сверена попытка перемещения из журнала. '+
    `Исходное событие ${moved?'не найдено':'не изменилось'}. Перенос не подтверждён. Перенос не повторялся.`);
});

for(const [field,kind,root] of [['subject','Subject',/тем/iu],['delete','Delete',/перемещ/iu]])
test(`Отказ personalDeleteStage после перезапуска: прежняя операция ${field}`,async()=>{
  // При равных датах первым в обоих сценариях идёт чужой ID.
  const deleting=field==='delete',other='aaa',item={id,ck:'v',subject,organizer:owner};
  const adjacent={...(deleting?pending[alias(id)]:neighbor[alias('other')]),item:other,ck:'old'};
  const old={now,...item,journal:{[alias(other)]:adjacent},mode:'до эффекта',trace:[],fetches:[],calls:[],writes:[],effects:0};
  const previous=boot(old),view=await previous.inspect();
  const {token}=await (deleting?previous.stage(view):previous.edit(view));
  await assert.rejects(previous.api[`personal${kind}Confirm`](token),{code:'Uncertain'});
  assert.deepEqual(old.fetches,[...reads,...strict,...strict,deleting?'DeleteItem':'UpdateItem']);
  assert.deepEqual(old.trace.filter(x=>x==='save'),['save']);
  const bytes=Buffer.from(old.bytes),entries=JSON.parse(bytes).entries;
  assert.deepEqual(entries,{[alias(other)]:adjacent,[alias(id)]:{...pending[alias(id)],personalOp:field,
    target:hash(deleting?'MoveToDeletedItems':'Итоги')}});

  const s={now,...item,bytes:Buffer.from(bytes),trace:[],fetches:[],calls:[],writes:[],effects:0};
  const {api,meet}=boot(s),requests=[],results=[],observed={...api};
  let failure;
  for(const [name,fn] of Object.entries(api))if(typeof fn==='function')observed[name]=async(...args)=>{
    requests.push([name,...args]);
    try{
      const value=await api[name](...args);
      if(/Pending$|Reconcile$/.test(name))results.push(structuredClone(value));
      return value;
    }catch(err){if(name==='personalDeleteStage')failure=err;throw err;}
  };
  const e=await testPage(observed,[]),lookup='Проверить предыдущую попытку',check='Сверить предыдущую попытку без повтора';
  const controls=pattern=>e.pBrowse.children.filter(n=>!n.hidden&&pattern.test(n.textContent));
  async function click(pattern){
    const nodes=controls(pattern);assert.equal(nodes.length,1,String(pattern));
    const [node]=nodes;assert.equal(node.tag,'button');assert.equal(node.type,'button');
    assert.equal(node.disabled,false);await node.onclick();
  }
  requests.length=0;
  await e.pList.onclick();e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();
  assert.deepEqual(s.fetches,reads);assert.equal(s.calls.length,3);
  await click(/^Предпросмотр перемещения/);
  const expected=[['personalList',key,true],['personalInspect',key,id],['personalDeleteStage',key,id,view.revision]];
  function verify(reconciled=false){
    assert.deepEqual(requests,expected);
    const trace=reconciled?[...reads,...strict]:reads;
    assert.deepEqual(s.fetches,trace);assert.deepEqual(s.trace,trace);
    assert.deepEqual(s.calls,old.calls.slice(0,trace.length));
    assert.deepEqual(s.bytes,bytes);assert.deepEqual(s.writes,[]);assert.equal(s.effects,0);
    assert.equal(meet.personalEdits.size,0);assert.equal(meet.personalEditSeq,0n);assert.equal(e.staged,undefined);
    assert.deepEqual(controls(/^Переместить в «Удалённые»$/),[]);
    assert.equal(e.pSubject.value,'Оставить черновик');
  }
  verify();assert.equal(failure?.code,'Uncertain');assert.deepEqual(results,[]);
  assert.match(e.pBrowseStatus.textContent,/Новая операция не отправлена\./);
  assert.deepEqual(controls(new RegExp(`^${check}$`)),[]);
  const beforeLookup=s.journalReads??0;
  await click(new RegExp(`^${lookup}$`));
  expected.push(['personalItemPending',key,id]);verify();
  assert.equal(s.journalReads,beforeLookup+1);
  const found={owner,id,field};
  assert.deepEqual(results,[found]);assert.match(e.pBrowseStatus.textContent,root);
  await click(new RegExp(`^${check}$`));
  expected.push([`personal${kind}Reconcile`,key,id]);verify(true);
  assert.deepEqual(results,[found,{owner,state:'unchanged',verified:false}]);
  assert.match(e.pBrowseStatus.textContent,/не подтвержд/iu);
  assert.doesNotMatch(e.pBrowseStatus.textContent,/успешн|(?<!не )подтвержд[её]н/iu);
});

for(const field of ['delete','subject',null])
for(const background of field?[false,true]:[false])
test(`Прямой поиск: ${field||'только чужой ID'}${background?', отказ Stage в фоне и возврат':''}`,async()=>{
  const other='aaa',item={id,ck:'v',subject,organizer:owner},editing=field==='subject';
  const adjacent={...(editing?neighbor[alias('other')]:pending[alias(id)]),item:other,ck:'old'};
  const state=()=>({now,...item,trace:[],fetches:[],calls:[],writes:[],effects:0});
  const old={...state(),journal:{[alias(other)]:adjacent},mode:'до эффекта'};
  const previous=boot(old),view=await previous.inspect();
  if(field){
    const {token}=await (editing?previous.edit(view):previous.stage(view));
    await assert.rejects(previous.api[editing?'personalSubjectConfirm':'personalDeleteConfirm'](token),{code:'Uncertain'});
    const prepared=[...reads,...strict,...strict];
    assert.deepEqual(old.fetches,[...prepared,editing?'UpdateItem':'DeleteItem']);
    // Синтетический fetch отклоняет UpdateItem до регистрации в writes.
    assert.deepEqual(old.trace,[...prepared,'save',...(editing?[]:['DeleteItem'])]);
    assert.equal(old.writes.length,editing?0:1);assert.equal(old.effects,0);
  }
  const bytes=Buffer.from(old.bytes),entries={[alias(other)]:adjacent};
  if(field)entries[alias(id)]={...pending[alias(id)],personalOp:field,target:hash(editing?'Итоги':'MoveToDeletedItems')};
  assert.deepEqual(JSON.parse(bytes).entries,entries);

  const s={...state(),bytes:Buffer.from(bytes)},{api,meet}=boot(s),requests=[],results=[],observed={...api};
  let failure;
  for(const [name,fn] of Object.entries(api))if(typeof fn==='function')observed[name]=async(...args)=>{
    requests.push([name,...args]);
    try{
      const result=await api[name](...args);
      if(/Pending$|Reconcile$/.test(name))results.push(structuredClone(result));
      return result;
    }catch(err){if(name==='personalDeleteStage')failure=err;throw err;}
  };
  const e=await testPage(observed,[]),create=e.document.createElement;
  e.document.createElement=tag=>{
    const attrs=new Map();
    return {...create(tag),setAttribute:(k,v)=>attrs.set(k,String(v)),getAttribute:k=>attrs.get(k)??null,
      removeAttribute:k=>attrs.delete(k)};
  };
  const lookup='Найти попытку для этого события',check='Сверить предыдущую попытку без повтора';
  const controls=label=>e.pBrowse.children.filter(n=>!n.hidden&&n.textContent===label);
  function button(label){
    const nodes=controls(label);assert.equal(nodes.length,1,label);
    const [node]=nodes;assert.equal(node.tag,'button');assert.equal(node.type,'button');
    assert.equal(node.disabled,false);assert.equal(typeof node.onclick,'function');
    if(label===lookup)assert.equal(node.getAttribute('aria-describedby'),'pBrowseStatus');
    return node;
  }
  const expected=[['personalList',key,true],['personalInspect',key,id]];
  function verify(reconciled=false){
    assert.deepEqual(requests,expected);
    const trace=reconciled?[...reads,...strict]:reads;
    assert.deepEqual(s.trace,trace);assert.deepEqual(s.fetches,trace);
    assert.deepEqual(s.calls,old.calls.slice(0,trace.length));
    assert.deepEqual(s.bytes,bytes);assert.deepEqual(s.writes,[]);assert.equal(s.effects,0);
    assert.equal(meet.personalEdits.size,0);assert.equal(meet.personalEditSeq,0n);assert.equal(e.staged,undefined);
    assert.deepEqual(controls('Переместить в «Удалённые»'),[]);assert.equal(e.pSubject.value,'Оставить черновик');
    assert.doesNotMatch(e.pBrowseStatus.textContent,/Новая операция не отправлена\./);
  }
  requests.length=0;
  await e.pList.onclick();e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();
  verify();assert.equal(e.pDetail.hidden,false);
  if(background){
    const gate=pauseAt(s,'journal'),preview=e.pBrowse.children.find(n=>!n.hidden&&/^Предпросмотр перемещения/.test(n.textContent));
    const running=preview.onclick();await gate.entered;e.document.hidden=true;gate.resume();await running;
    assert.equal(failure?.code,'Uncertain');e.document.hidden=false;
    expected.push(['personalDeleteStage',key,id,view.revision]);verify();
  }
  assert.deepEqual(results,[]);assert.deepEqual(controls(check),[]);
  const beforeLookup=s.journalReads??0;
  await button(lookup).onclick();
  expected.push(['personalItemPending',key,id]);verify();
  assert.equal(s.journalReads,beforeLookup+1);
  const found={owner,id,field};
  assert.deepEqual(results,[found]);
  if(!field){
    assert.equal(e.pBrowseStatus.textContent,'Для этого события в журнале нет незавершённых попыток.');
    assert.deepEqual(controls(check),[]);return;
  }
  assert.match(e.pBrowseStatus.textContent,editing?/тем/iu:/перемещ/iu);
  await button(check).onclick();
  expected.push([editing?'personalSubjectReconcile':'personalDeleteReconcile',key,id]);verify(true);
  assert.deepEqual(results,[found,{owner,state:'unchanged',verified:false}]);
  assert.match(e.pBrowseStatus.textContent,/не подтвержд/iu);
});

// Из формы через реальный getAPI до синтетического fetch. Не подменяем Stage или Confirm.
for(const mode of ['ACK','до эффекта','после эффекта','Назад','отзыв','нет Delete','новая версия','TB163','TB163 после проверки'])
test(`Из формы до fetch: ${mode}`,async()=>{
  const initial={id,ck:'v',subject,organizer:owner},server={calendar:new Map([[id,{...initial}]]),deleted:new Map()};
  const s={now,server,journal:structuredClone(neighbor),mode,trace:[],fetches:[],calls:[],writes:[],effects:0};
  const {api,appinfo,meet,post,rows}=boot(s),calls=[],bytes=Buffer.from(s.bytes);
  if(mode==='TB163')appinfo.version='163.0';
  const e=await testPage(api,calls);
  await e.pList.onclick();assert.ok(e.pCandidate.children.some(n=>n.value===id),e.pBrowseStatus.textContent);
  e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();
  assert.equal(e.pDetail.hidden,false,e.pBrowseStatus.textContent);assert.deepEqual(s.fetches,reads);
  const button=pattern=>e.pBrowse.children.find(n=>n.type==='button'&&!n.hidden&&pattern.test(n.textContent));
  const start=button(/^Предпросмотр перемещения/),move=()=>button(/^Переместить в «Удалённые»$/);
  assert.equal(move(),undefined);assert.deepEqual(calls,[]);assert.deepEqual(s.writes,[]);
  if(mode==='TB163'){
    assert.equal(start,undefined);assert.equal(e.pRecovery.hidden,true);
    await assert.rejects(api.personalDeleteConfirm(`personal-edit:${randomUUID()}:1`),{code:'BETA_READONLY'});
    assert.deepEqual(s.fetches,reads);assert.deepEqual(s.journal,neighbor);return;
  }
  assert.ok(start&&!start.disabled);await start.onclick();const submit=move();assert.ok(submit&&!submit.disabled);
  const {token}=e.staged;assert.match(token,/^personal-edit:/);
  const review=e.pBrowse.children.find(n=>n.id==='pDeleteReview').textContent;
  assert.match(review,/a@example.invalid.*Планы.*2030/);assert.ok(!review.includes(token));
  const prepared=[...reads,...strict];assert.deepEqual(s.fetches,prepared);assert.deepEqual(s.trace,prepared);
  assert.equal(calls.length,1);const stage=calls[0];assert.deepEqual(stage.slice(0,3),['personalDeleteStage',key,id]);
  assert.match(stage[3],/^[a-f0-9]{64}$/);assert.equal(stage.length,4);assert.deepEqual(s.journal,neighbor);
  const action=submit.onclick,back=button(/^Назад$/).onclick;
  if(mode==='Назад')back();
  if(mode==='отзыв')meet.revokePreviews(key);
  if(mode==='нет Delete')s.deny='selectedDelete';
  if(mode==='новая версия')server.calendar.get(id).ck='v2';
  if(mode==='TB163 после проверки')appinfo.version='163.0';
  await Promise.all([action(),action()]);await action();back();
  assert.deepEqual(calls,[stage,[mode==='Назад'?'personalDeleteDiscard':'personalDeleteConfirm',token]]);
  assert.equal(e.pSubject.value,'Оставить черновик');assert.equal(move(),undefined);
  const attempt=['ACK','до эффекта','после эффекта'].includes(mode);
  const check=attempt||mode==='новая версия'?strict:mode==='нет Delete'?strict.slice(0,2):[];
  const expected=[...prepared,...check];
  assert.deepEqual(s.fetches,attempt?[...expected,'DeleteItem']:expected);
  assert.deepEqual(s.trace,attempt?[...expected,'save','DeleteItem']:expected);
  const seen=s.fetches.slice();await assert.rejects(api.personalDeleteConfirm(token),{code:mode==='TB163 после проверки'?'BETA_READONLY':'PreviewExpired'});
  assert.deepEqual(s.fetches,seen);assert.deepEqual(s.writes,attempt?[post]:[]);
  assert.deepEqual(s.journal,attempt?pending:neighbor);
  if(mode==='новая версия'){
    const status=e.pBrowseStatus.textContent;
    assert.equal(e.confirmError?.code,'Stale');
    assert.equal(rows[0].ck,'v');
    assert.deepEqual(s.calls.slice(6),s.calls.slice(3,6));
    assert.deepEqual(structuredClone(await api.personalDeletePending(key)),{owner,items:[]});
    noWrite(s,bytes,expected);

    rows[0].ck=server.calendar.get(id).ck;
    assert.equal(e.pList.disabled,false);await e.pList.onclick();
    assert.equal(e.pDetail.hidden,true);assert.ok(e.pCandidate.children.some(n=>n.value===id));
    e.pCandidate.value=id;e.pCandidate.onchange();assert.equal(e.pOpen.disabled,false);
    noWrite(s,bytes,expected);await e.pOpen.onclick();
    assert.equal(e.pDetail.hidden,false,e.pBrowseStatus.textContent);
    assert.match(e.pDetail.textContent,/a@example.invalid.*Планы.*2030/);
    const preview=button(/^Предпросмотр перемещения/);
    assert.ok(preview&&!preview.disabled);await action();
    assert.deepEqual(calls,[stage,['personalDeleteConfirm',token]]);
    assert.equal(move(),undefined);assert.equal(e.pSubject.value,'Оставить черновик');
    noWrite(s,bytes,[...expected,...reads]);
    assert.deepEqual(server.calendar,new Map([[id,{...initial,ck:'v2'}]]));
    assert.equal(status,'Данные события устарели. Запрос на перемещение не отправлен. Обновите список и откройте событие заново.');
  }else if(mode!=='Назад'){
    assert.match(e.pBrowseStatus.textContent,mode==='ACK'?/^Запрос принят\./:/^Результат запроса неизвестен\./);
    assert.equal(e.pBrowseStatus.textContent,instruction(mode));
    assert.ok(!e.pBrowseStatus.textContent.includes(token));
  }
  const moved=attempt&&mode!=='до эффекта';assert.equal(s.effects,moved?1:0);
  assert.equal(server.calendar.has(id),!moved);assert.deepEqual(server.deleted,new Map(moved?[['moved',{...initial,id:'moved',ck:'m1'}]]:[]));
  if(!attempt)return;
  const fresh={now,server,bytes:Buffer.from(s.bytes),trace:[],calls:[],fetches:[],writes:[],effects:0};
  await recoveryPage(boot(fresh,false).api,fresh,moved?'source-missing':'unchanged',s.calls.slice(-3));
  assert.deepEqual(fresh.fetches,strict);assert.deepEqual(fresh.bytes,s.bytes);assert.deepEqual(fresh.writes,[]);assert.equal(fresh.effects,0);
});
