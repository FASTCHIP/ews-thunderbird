'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const owner='me@example.invalid',reads=['auth','GetFolder','GetFolder','GetItem'];
const limit='😀'.repeat(127)+'я';
async function setup(t,dateOnly=false,subject='Тема',location='Зал'){
  const row={id:'i',ck:'v',title:subject,itemType:'Single',cancelled:false,guests:[],dateOnly,
    ...(dateOnly?{a:'2028-02-29',b:'2028-03-01',startTz:'UTC'}:{a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'})};
  const s={subject,location,owner,ck:row.ck,type:'Single',version:162,calls:[],
    box:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null});
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3),stamp=v=>dateOnly?v+'T00:00:00Z':v;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
      ...(s.location?[n('Location',s.location)]:[]),n('CalendarItemType',s.type),n('IsMeeting','false'),
      n('IsCancelled','false'),n('IsRecurring','false'),n('IsAllDayEvent',String(dateOnly)),
      n('Start',stamp(row.a)),n('End',stamp(row.b)),n('StartTimeZone',[],{Id:'UTC'}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(s.deny!==s.calls.length+r)))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const forbidden=()=>step('токен или журнал');
  const ctl=new ctx.MeetingController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    uuid:forbidden,readJournal:forbidden,saveJournal:forbidden,hash:v=>createHash('sha256').update(v).digest('hex'),
    credentials:async()=>step('auth'),async call(b,auth,op,body){
      if(s.strict)a.equal(body,[null,W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][s.calls.length]);
      step(op);return '<synthetic/>';
    }});
  const {revision}=await ctl.personalInspect('k','i');s.strict=true;
  t.after(()=>{for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
    a.equal(ctl.personalEditSeq,0n);});
  s.args=['k','i',subject,location,'Новая  тема','Офис',revision];
  s.run=args=>{s.calls.length=0;return ctl.personalDetailsCheck(...args);};
  s.reject=async(code,args=s.args,count=4)=>{await a.rejects(s.run(args),{code});a.deepEqual(s.calls,reads.slice(0,count));};
  return s;
}
test('Тема и место: одна строгая сверка, граница UTF-16, добавление и очистка',async t=>{
  for(const day of [false,true])for(const [subject,location,newSubject,newLocation] of [
    ['Тема','Зал','тема',''],[limit,'','А  Б',limit],['А',limit,limit,'Б']]){
    const s=await setup(t,day,subject,location);
    a.deepEqual(structuredClone(await s.run(s.args.with(4,newSubject).with(5,newLocation))),
      {owner,before:{subject,location},after:{subject:newSubject,location:newLocation}});
    a.deepEqual(s.calls,reads);
  }
});
test('До авторизации: ровно семь строк, два изменения, четыре строгих текста',async t=>{
  const s=await setup(t),v=s.args;
  const bad=[' а','а\u00a0','😀'.repeat(128),...['\0','\t','\n','\x7f','\x85','\u061c','\u202e','\u2069',
    '\u2028','\u2029','\ufffe','\uffff','\ud800','\udfff'].map(c=>'а'+c+'б')];
  for(const args of [v.slice(0,6),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(6,'A'.repeat(64)),
    v.with(2,''),v.with(4,''),v.with(4,v[2]),v.with(5,v[3]),...v.map((x,i)=>v.with(i,new String(x))),
    ...bad.flatMap(x=>[2,3,4,5].map(i=>v.with(i,x)))])await s.reject('InvalidDraft',args,0);
});
test('Исходная тема, место, версия и ChangeKey проверяются независимо',async t=>{
  const s=await setup(t);
  for(const [i,value] of [[2,'тема'],[3,'зал'],[6,'0'.repeat(64)]])await s.reject('Stale',s.args.with(i,value));
  for(const field of ['subject','location','ck']){
    const old=s[field];s[field]='Другое';await s.reject('Stale');s[field]=old;
  }
});
test('Только Single владельца: Read и Modify обеих папок и элемента',async t=>{
  const s=await setup(t);
  for(const count of [2,3,4])for(const right of ['Read','Modify']){
    s.deny=count+right;await s.reject('InvalidResponse',s.args,count);
  }
  s.deny=null;s.type='Occurrence';await s.reject('InvalidResponse');
  s.type='Single';s.owner='other@example.invalid';await s.reject('WrongPrincipal');
});
test('TB163+ и замена привязки прерывают сверку',async t=>{
  const s=await setup(t);s.version=163;await s.reject('BETA_READONLY',s.args,0);
  for(const at of [1,2,3,4])for(const blocked of [true,false]){
    const x=await setup(t);x.at=at;x.change=()=>{if(blocked)x.version=164;else x.box={...x.box};};
    await x.reject(blocked?'BETA_READONLY':'PreviewExpired',x.args,at);
  }
});
