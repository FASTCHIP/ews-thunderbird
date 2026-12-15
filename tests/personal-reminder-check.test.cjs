'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const owner='me@example.invalid',reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(t,dateOnly=false){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly,
    ...(dateOnly?{a:'2028-02-29',b:'2028-03-01',startTz:'UTC'}:{a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'})};
  const s={flag:'true',minutes:'15',ck:row.ck,subject:row.title,owner,type:'Single',calls:[],
    box:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>!!s.blocked});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3),stamp=v=>dateOnly?v+'T00:00:00Z':v;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
      n('CalendarItemType',s.type),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent',String(dateOnly)),n('Start',stamp(row.a)),n('End',stamp(row.b)),n('StartTimeZone',[],{Id:'UTC'}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(kind==='Item')for(const [tag,value] of [['ReminderIsSet',s.flag],['ReminderMinutesBeforeStart',s.minutes]]){
      if(value!==undefined)fields.push(n(tag,value));
      if(s.duplicate===tag)fields.push(n(tag,value));
    }
    if(s.strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const ctl=new ctx.MeetingController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    async call(b,auth,op,body){
      if(s.strict)a.equal(body,[null,W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][s.calls.length]);
      step(op);return '<synthetic/>';
    }});
  const {revision}=await ctl.personalInspect('k','i');s.calls.length=0;s.strict=true;
  t.after(()=>{for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
    a.equal(ctl.personalEditSeq,0n);});
  s.args=['k','i','15','off',revision];
  s.run=(args=s.args)=>{s.calls.length=0;return ctl.personalReminderCheck(...args);};
  return s;
}
test('Обычное и целодневное: только чтение, ноль минут не означает выключение',async t=>{
  for(const day of [false,true]){
    const s=await setup(t,day);
    for(const [flag,minutes,before,after] of [['true','15','15','off'],['1','0','0','20100'],['true','20100','20100','0'],
      ['false',undefined,'off','0'],['0','15','off','20100']]){
      Object.assign(s,{flag,minutes});
      a.deepEqual(structuredClone(await s.run(s.args.with(2,before).with(3,after))),{owner,before,after});
      a.deepEqual(s.calls,reads);
    }
  }
});
test('Ошибки черновика до авторизации',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),v.with(3,'15'),
    ...['',false,null,0,['15'],'OFF','00','01','-1','+1','1.0','1e2','20101',' 1','1\n'].flatMap(x=>[v.with(2,x),v.with(3,x)])]){
    await a.rejects(s.run(args),{code:'InvalidDraft'});a.deepEqual(s.calls,[]);
  }
});
test('Нет признака или минут, дубли и повреждение, включая остаточные минуты',async t=>{
  const s=await setup(t);
  for(const [flag,minutes,duplicate] of [[undefined,undefined],[undefined,'15'],['true',undefined],['yes','15'],
    ['true','15','ReminderIsSet'],['true','15','ReminderMinutesBeforeStart'],
    ...['','015','20101','-1','15.0',' 15','15\n'].flatMap(x=>[['false',x],['true',x]])]){
    Object.assign(s,{flag,minutes,duplicate});
    await a.rejects(s.run(flag==='false'?s.args.with(2,'off').with(3,'15'):s.args),{code:'InvalidResponse'});
    a.deepEqual(s.calls,reads);
  }
});
test('Признак, минуты, ChangeKey и ревизия проверяются независимо',async t=>{
  const s=await setup(t);
  for(const args of [s.args.with(2,'0'),s.args.with(4,'0'.repeat(64))])await a.rejects(s.run(args),{code:'Stale'});
  for(const [k,v] of [['flag','false'],['minutes','16'],['ck','x'],['subject','Иное']]){
    const old=s[k];s[k]=v;await a.rejects(s.run(),{code:'Stale'});s[k]=old;a.deepEqual(s.calls,reads);
  }
});
test('Владелец, одиночное событие, права папки и события',async t=>{
  const s=await setup(t);
  s.owner='other@example.invalid';await a.rejects(s.run(),{code:'WrongPrincipal'});s.owner=owner;
  s.type='Occurrence';await a.rejects(s.run(),{code:'InvalidResponse'});s.type='Single';
  for(const kind of ['Folder','Item'])for(const right of ['Modify','Read']){
    s.deny=kind+right;await a.rejects(s.run(),{code:'InvalidResponse'});
    a.deepEqual(s.calls,kind==='Folder'?reads.slice(0,2):reads);
  }
});
test('Запрет TB163+ и смена привязки прерывают чтение',async t=>{
  for(const at of [0,1,2,3,4])for(const blocked of [true,false]){
    const s=await setup(t);s.at=at;s.change=()=>{if(blocked)s.blocked=true;else s.box={...s.box};};
    if(!at)s.change();
    await a.rejects(s.run(),{code:blocked?'BETA_READONLY':at?'PreviewExpired':'Stale'});
    a.deepEqual(s.calls,reads.slice(0,!blocked&&!at?4:at));
  }
});
