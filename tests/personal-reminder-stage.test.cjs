'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid';
const reads=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...reads,'journal'];
async function setup(t){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const s={log:[],entries:{},owner,type:'Single',flag:'false',minutes:'0',ck:'v',
    box:{key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>!!s.blocked});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.log.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',row.title),
      n('CalendarItemType',s.type),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),n('ReminderIsSet',s.flag),
      n('ReminderMinutesBeforeStart',s.minutes),n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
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
  t.after(()=>{a.deepEqual(writes,[]);for(const map of [c.personalEdits,c.activePersonalEdits,c.journalQueues])a.equal(map.size,0);});
  const pending=()=>{s.entries[hash(JSON.stringify(['personal-edit-lock-v1',s.box.hash,'i']))]=
    {state:'pending',at:Date.now(),personalOp:'subject',item:'i',ck:'v',target:hash('Итоги')};};
  const args=['k','i','off','0',revision];
  return Object.assign(s,{c,args,pending,stage:(v=args)=>c.personalReminderStage(...v)});
}
test('Два чтения журнала только для Stage; выключение отлично от нуля',async t=>{
  const s=await setup(t),{c,args}=s;
  for(const [before,after] of [['off','0'],['0','off'],['20100','1']]){
    s.flag=String(before!=='off');s.minutes=before==='off'?'0':before;
    const v=args.with(2,before).with(3,after);
    a.deepEqual({...await c.personalReminderCheck(...v)},{owner,before,after});a.deepEqual(s.log.splice(0),reads);
    const p=await s.stage(v),{token}=p;a.deepEqual(s.log.splice(0),order);
    a.equal(typeof token,'string');a.ok(token);a.deepEqual({...p},{owner,before,after,token});
    a.equal(c.personalEdits.get(token).field,'reminder');a.equal(c.personalReminderDiscard(token),true);
    a.equal(c.personalReminderDiscard(token),false);
  }
});
test('Одинаковые ошибки черновика до любых чтений',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),v.with(3,'off'),
    ...['',false,null,0,['15'],'OFF','00','01','-1','+1','1.0','1e2','20101',' 1','1\n'].flatMap(x=>[v.with(2,x),v.with(3,x)])]){
    await a.rejects(s.c.personalReminderCheck(...args),{code:'InvalidDraft'});
    await a.rejects(s.stage(args),{code:'InvalidDraft'});
  }
  a.deepEqual(s.log,[]);
});
test('Строгие права, владелец, Single, минуты, ChangeKey и ревизия',async t=>{
  for(const [change,code='InvalidResponse',count=5] of [[{owner:'other@example.invalid'},'WrongPrincipal'],[{type:'Occurrence'}],
    [{minutes:'01'}],[{flag:'true'},'Stale'],[{ck:'x'},'Stale'],[{revision:'0'.repeat(64)},'Stale'],
    [{deny:'FolderRead'},undefined,3],[{deny:'FolderModify'},undefined,3],[{deny:'ItemRead'}],[{deny:'ItemModify'}]]){
    const s=Object.assign(await setup(t),change);
    await a.rejects(s.stage(s.revision?s.args.with(4,s.revision):s.args),{code});a.deepEqual(s.log,order.slice(0,count));
  }
});
test('Токены разных полей не взаимозаменяемы; отзыв при смене привязки',async t=>{
  const s=await setup(t),{c}=s,p=await s.stage(),q=await c.personalSubjectStage('k','i','Планы','Итоги',s.args[4]);
  a.equal(c.personalReminderTake,undefined);a.equal(typeof c.personalReminderConfirm,'function');a.equal(c.personalReminderConfirm.length,1);
  a.equal(typeof c.personalReminderReconcile,'function');a.equal(c.personalReminderReconcile.length,2);
  a.equal(c.personalReminderDiscard(q.token),false);a.equal(c.personalSubjectDiscard(q.token),true);
  a.equal(c.personalSubjectDiscard(p.token),false);s.log.length=0;
  for(const method of ['personalSubjectTake','personalSubjectConfirm']){
    const token=method==='personalSubjectTake'?p.token:(await s.stage()).token;s.log.length=0;
    await a.rejects(c[method](token),{code:'PreviewExpired'});a.deepEqual(s.log,[]);
  }
  const {token}=await s.stage();s.box={...s.box};a.equal(c.revokePreviews('k'),1);a.equal(c.personalReminderDiscard(token),false);
});
test('Незавершённое изменение темы до и во время чтений не мешает Check, но блокирует Stage',async t=>{
  for(const early of [true,false]){
    const s=await setup(t);
    if(early)s.pending();else s.hook=op=>{if(op==='GetItem')s.pending();};
    await a.rejects(s.stage(),{code:'Uncertain'});a.deepEqual(s.log.splice(0),early?['journal']:order);
    await s.c.personalReminderCheck(...s.args);a.deepEqual(s.log,reads);
  }
});
test('TB163+, замена привязки и отзыв до выдачи токена',async t=>{
  for(const [change,code,at] of [[s=>s.blocked=true,'BETA_READONLY',0],[s=>s.blocked=true,'BETA_READONLY',2],
    [s=>s.box={...s.box},'PreviewExpired',4],[s=>s.c.revokePreviews('k'),'PreviewExpired',6]]){
    const s=await setup(t);if(!at)change(s);else s.hook=()=>{if(s.log.length===at)change(s);};
    await a.rejects(s.stage(),{code});a.deepEqual(s.log,order.slice(0,at));
  }
});
