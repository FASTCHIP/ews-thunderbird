'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=['core','meeting-wire','meeting-controller'].map(read).join('\n;\n');
const policy=read('api').match(/function writeRestricted\(\)\{[^}]+\}/)[0];
const hash=x=>createHash('sha256').update(x).digest('hex');
const owner='me@example.invalid',id='source',steps=['journal','auth','primary','selected','item','recheck'];
function setup(){
  const appinfo={version:'162.0'},env=vm.createContext({URL,Services:{appinfo,vc:{compare:(x,y)=>parseInt(x)-parseInt(y)}}});
  vm.runInContext(source+'\n'+policy,env);
  const {Ews,MeetingWire:W,MeetingController}=env;
  const b={key:'k',email:owner,hash:hash('box'),gen:1,ready:true,c:{getProperty:()=>false},get rows(){a.fail('кэш');}};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const entry={state:'pending',at:1,personalOp:'delete',item:id,ck:'old',target:hash('MoveToDeletedItems')};
  const s={appinfo,W,b,alias,entry,entries:{[alias]:entry},log:[],ck:'old',folder:'cal',organizer:owner,item:id};
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,getAttribute:k=>attrs[k]??null,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:''});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const parser={parseFromString(step){
    const item=step==='item',op=item?'GetItem':'GetFolder',error=item&&s.error;
    const rights=T('EffectiveRights',['Read','Delete'].map(k=>T(k,String(s.deny!==step+k))));
    const data=item?M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:s.item,ChangeKey:s.ck}),T('ParentFolderId',[],{Id:s.folder}),rights,
      T('Subject','Тема'),T('CalendarItemType','Single'),T('IsMeeting',String(!!s.meeting)),T('IsRecurring','false'),
      T('IsCancelled','false'),T('IsAllDayEvent','false'),T('Start','2030-01-01T10:00:00Z'),T('End','2030-01-01T11:00:00Z'),
      T('Organizer',[T('Mailbox',[T('EmailAddress',s.organizer),T('RoutingType','SMTP')])])])]):
      M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:s.swap===step?'other':'cal'}),T('FolderClass','IPF.Appointment'),rights])]);
    const msg=M(op+'ResponseMessage',[M('ResponseCode',error||'NoError'),...(!error||s.mixed?[data]:[])],
      {ResponseClass:error?'Error':'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const step=async name=>{s.log.push(name);await s.hook?.(name);return name;};
  let reads=0;
  const ctl=s.ctl=new MeetingController({binding:()=>s.b,ownerStillMatches:()=>true,offline:()=>false,hash,parser:()=>parser,
    readJournal:async()=>{a.ok(ctl.journalQueues.has(b.hash));await step(++reads===1?'journal':'recheck');return s.entries;},
    credentials:()=>step('auth'),call:async(box,auth,op,body)=>{
      a.equal(box,b);a.equal(auth,'auth');
      if(op==='GetFolder'){
        const selected=body.includes('<t:Mailbox>');a.equal(body,W.personalModifyFolderRequest(selected?owner:''));
        return step(selected?'selected':'primary');
      }
      a.equal(op,'GetItem');a.equal(body,W.personalModifyRequest(id));return step('item');
    }});
  s.run=()=>ctl.personalDeleteReconcile('k',id);return s;
}
test('Исходный ID без кэша: только наблюдение, резерв остаётся',async()=>{
  for(const [diff,state] of [[{},'unchanged'],[{ck:'new'},'changed'],[{error:'ErrorItemNotFound'},'source-missing']]){
    const s=Object.assign(setup(),diff),before=structuredClone(s.entries);
    a.deepEqual({...await s.run()},{owner,state,verified:false});a.deepEqual(s.log,steps);
    a.deepEqual(s.entries,before);a.equal(s.ctl.activePersonalEdits.size,0);
  }
  const s=setup();s.W.personalDeleteMissing=()=>1;a.equal((await s.run()).state,'unchanged');
});
test('До авторизации и после чтения нужен тот же строгий pending delete',async()=>{
  for(const late of [false,true])for(const diff of [null,{state:'sent'},{personalOp:'subject'},{item:'other'},
    {target:hash('HardDelete')},{at:0},{ck:'bad key'},{extra:true},...(late?[{at:2},{ck:'new'}]:[])]){
    const s=setup();s.error='ErrorItemNotFound';
    const replace=()=>{if(diff)Object.assign(s.entry,diff);else delete s.entries[s.alias];};
    if(late)s.hook=name=>{if(name==='item')replace();};else replace();
    await a.rejects(s.run());a.deepEqual(s.log,late?steps:['journal']);
  }
  const s=setup();s.hook=name=>{if(name==='item')s.entries=Object.create(s.entries);};
  await a.rejects(s.run(),{code:'Uncertain'});a.deepEqual(s.log,steps);
});
test('Read и Delete обязательны на обеих папках и самой записи',async()=>{
  for(const phase of ['primary','selected','item'])for(const right of ['Read','Delete']){
    const s=setup();s.deny=phase+right;await a.rejects(s.run(),{code:'InvalidResponse'});
    a.deepEqual(s.log,steps.slice(0,steps.indexOf(phase)+1));
  }
});
test('Чужие данные, неоднозначный ответ и сбой транспорта не означают отсутствия',async()=>{
  for(const diff of [{swap:'selected'},{item:'other'},{folder:'other'},{organizer:'other@example.invalid'},
    {ck:''},{meeting:true},{error:'ErrorAccessDenied'},{error:'ErrorItemNotFound',mixed:true}]){
    const s=Object.assign(setup(),diff);await a.rejects(s.run());a.equal(s.log.at(-1),diff.swap?'selected':'item');
  }
  const s=setup();s.hook=name=>{if(name==='item')throw Error('ErrorItemNotFound');};await a.rejects(s.run(),/ErrorItemNotFound/);
});
test('TB163+ до журнала и отзыв на каждом ожидании',async()=>{
  for(const version of ['163.0','170.0']){
    const s=setup();s.appinfo.version=version;await a.rejects(s.run(),{code:'BETA_READONLY'});a.deepEqual(s.log,[]);
  }
  for(const phase of steps)for(const revoke of [s=>s.appinfo.version='163.0',s=>s.ctl.revokePreviews('k'),s=>s.b.gen++,s=>s.b=Object.create(s.b)]){
    const s=setup();s.error='ErrorItemNotFound';s.hook=name=>{if(name===phase)revoke(s);};
    await a.rejects(s.run());a.deepEqual(s.log,steps.slice(0,steps.indexOf(phase)+1));a.equal(s.ctl.activePersonalEdits.size,0);
  }
});
test('Общая блокировка от очереди до повторной проверки и освобождение после отказа',async()=>{
  const s=setup(),release=Promise.withResolvers(),queued=s.ctl.withJournalQueue(s.b.hash,()=>release.promise);
  const first=s.run();await a.rejects(s.run(),{code:'Uncertain'});
  s.ctl.revokePreviews('k');release.resolve();await queued;await a.rejects(first,{code:'PreviewExpired'});a.deepEqual(s.log,[]);
  s.hook=async name=>{
    if(name!=='recheck')return;
    s.ctl.personalEdits.set('t',{field:'delete',hash:s.b.hash,id});
    await a.rejects(s.ctl.personalDeleteConfirm('t'),{code:'Uncertain'});
    await a.rejects(s.ctl.personalSubjectReconcile('k',id),{code:'Uncertain'});
  };
  a.equal((await s.run()).state,'unchanged');a.deepEqual(s.log,steps);
});
