'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid',json=JSON.stringify;
const reads=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...reads,'journal'];
const names=['План, А; Б','план, А; Б'];
async function setup(t){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const s={log:[],entries:{},owner,type:'Single',names,ck:'v',version:162,
    box:{key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.log.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',row.title),
      ...(s.names?[n('Categories',s.names.map(x=>n('String',x)))]:[]),n('CalendarItemType',s.type),
      n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.log.push(op);s.hook?.(op);},writes=[];
  const c=new ctx.MeetingController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash,uuid:()=>'same',credentials:async()=>step('auth'),readJournal:async()=>{step('journal');return {...s.entries};},
    saveJournal:()=>writes.push('journal'),async call(b,auth,op,body){
      if(!['GetFolder','GetItem'].includes(op))writes.push(op);
      if(s.strict)a.equal(body,[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][s.log.length-s.log.lastIndexOf('auth')-1]);
      step(op);return '<synthetic/>';
    }});
  const {revision}=await c.personalInspect('k','i');s.log.length=0;s.strict=true;
  c.personalSubjectReserve=()=>writes.push('reserve');
  t.after(()=>{a.deepEqual(writes,[]);for(const map of [c.personalEdits,c.activePersonalEdits,c.locks,c.journalQueues])a.equal(map.size,0);});
  const pending=()=>{s.entries[hash(json(['personal-edit-lock-v1',s.box.hash,'i']))]=
    {state:'pending',at:Date.now(),personalOp:'subject',item:'i',ck:'v',target:hash('Итоги')};};
  const args=['k','i',json(names),json(['Новая']),revision];
  return Object.assign(s,{c,args,pending,stage:(v=args)=>c.personalCategoriesStage(...v)});
}
test('Замена и очистка: только чтения, массивы результата не изменяют токен',async t=>{
  const s=await setup(t),{c}=s;
  for(const [before,after] of [[names,names.toReversed()],[names,[]],[[],names]]){
    s.names=before;const args=s.args.with(2,json(before)).with(3,json(after));
    a.deepEqual(structuredClone(await c.personalCategoriesCheck(...args)),{owner,before,after});
    a.deepEqual(s.log.splice(0),reads);
    const p=await s.stage(args),{token}=p;a.deepEqual(s.log.splice(0),order);
    a.equal(typeof token,'string');a.ok(token);a.deepEqual(structuredClone(p),{owner,before,after,token});
    const edit=c.personalEdits.get(token);a.equal(edit.field,'categories');
    const snapshot=structuredClone([edit.expected,edit.value]);
    p.before.push('Чужая');p.after.splice(0,p.after.length,'Подмена');
    a.deepEqual(structuredClone([edit.expected,edit.value]),snapshot);
    a.equal(c.personalCategoriesDiscard(token),true);a.equal(c.personalCategoriesDiscard(token),false);a.deepEqual(s.log,[]);
  }
});
test('Check и Stage одинаково отклоняют неверный черновик до журнала и авторизации',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),
    v.with(3,v[2]),...v.map((x,i)=>v.with(i,new String(x))),
    ...[names,null,1,'','{}','[1]','[ "А"]','[]\n','["\\u0410"]','["а","а"]','[" а"]','["а\u202e"]',
      json(['я'.repeat(256)]),json(Array.from({length:21},(_,i)=>String(i)))].flatMap(x=>[v.with(2,x),v.with(3,x)])]){
    await a.rejects(s.c.personalCategoriesCheck(...args),{code:'InvalidDraft'});
    await a.rejects(s.stage(args),{code:'InvalidDraft'});
  }
  a.deepEqual(s.log,[]);
});
test('Single владельца с Read и Modify; отсутствие не равно []; список, ChangeKey и ревизия независимы',async t=>{
  for(const [change,code='InvalidResponse',count=5] of [[{owner:'other@example.invalid'},'WrongPrincipal'],[{type:'Occurrence'}],
    [{names:null}],[{names:names.toReversed()},'Stale'],[{ck:'x'},'Stale'],[{revision:'0'.repeat(64)},'Stale'],
    [{deny:'FolderRead'},undefined,3],[{deny:'FolderModify'},undefined,3],[{deny:'ItemRead'}],[{deny:'ItemModify'}]]){
    const s=Object.assign(await setup(t),change);
    if(s.names===null)s.args[2]='[]';if(s.revision)s.args[4]=s.revision;
    await a.rejects(s.stage(),{code});a.deepEqual(s.log,order.slice(0,count));
  }
});
test('Токены темы и категорий не взаимозаменяемы; смена привязки отзывает токен',async t=>{
  const s=await setup(t),{c}=s,p=await s.stage(),q=await c.personalSubjectStage('k','i','Планы','Итоги',s.args[4]);
  a.equal(c.personalCategoriesTake,undefined);a.equal(typeof c.personalCategoriesConfirm,'function');
  a.equal(c.personalCategoriesConfirm.length,1);a.equal(c.personalCategoriesReconcile.length,2);
  a.equal(c.personalCategoriesDiscard(q.token),false);a.equal(c.personalSubjectDiscard(q.token),true);
  a.equal(c.personalSubjectDiscard(p.token),false);a.equal(c.personalCategoriesDiscard(p.token),true);
  for(const method of ['personalSubjectTake','personalSubjectConfirm']){
    const {token}=await s.stage();s.log.length=0;
    await a.rejects(c[method](token),{code:'PreviewExpired'});a.deepEqual(s.log,[]);
  }
  const {token}=await s.stage();s.box={...s.box};a.equal(c.revokePreviews('k'),1);a.equal(c.personalCategoriesDiscard(token),false);
});
test('Незавершённая правка темы до или во время чтения блокирует только Stage',async t=>{
  for(const early of [true,false]){
    const s=await setup(t);
    if(early)s.pending();else s.hook=op=>{if(op==='GetItem')s.pending();};
    await a.rejects(s.stage(),{code:'Uncertain'});a.deepEqual(s.log.splice(0),early?['journal']:order);
    await s.c.personalCategoriesCheck(...s.args);a.deepEqual(s.log,reads);a.equal(s.c.personalEditSeq,0n);
  }
});
test('TB163+, смена привязки и отзыв во время сверки не дают получить токен',async t=>{
  for(const [change,code,at] of [[s=>s.version=163,'BETA_READONLY',0],[s=>s.version=164,'BETA_READONLY',2],
    [s=>s.box={...s.box},'PreviewExpired',4],[s=>s.c.revokePreviews('k'),'PreviewExpired',6]]){
    const s=await setup(t);if(!at)change(s);else s.hook=()=>{if(s.log.length===at)change(s);};
    await a.rejects(s.stage(),{code});a.deepEqual(s.log,order.slice(0,at));
  }
});
