'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const owner='me@example.invalid',reads=['auth','GetFolder','GetFolder','GetItem'],json=JSON.stringify;
const names=['План  А, Б; В','план  А, Б; В'],limit=['😀'.repeat(127)+'я',...Array.from({length:19},(_,i)=>String(i))];
const invalid=[['а','а'],[...limit,'ещё'],['😀'.repeat(128)],[''],[' а'],['а\u00a0'],
  ...['\0','\t','\n','\x7f','\x85','\u061c','\u202e','\u2069','\u2028','\u2029','\ufffe','\uffff','\ud800','\udfff'].map(c=>['а'+c+'б'])];
async function setup(t,dateOnly=false){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly,
    ...(dateOnly?{a:'2028-02-29',b:'2028-03-01',startTz:'UTC'}:{a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'})};
  const s={ck:row.ck,subject:row.title,owner,type:'Single',calls:[],version:162,
    box:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews,W=ctx.MeetingWire;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  s.n=n;s.list=items=>n('Categories',items.map(x=>n('String',x)));s.fields=[s.list(names)];
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3),stamp=v=>dateOnly?v+'T00:00:00Z':v;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),...s.fields,
      n('CalendarItemType',s.type),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent',String(dateOnly)),n('Start',stamp(row.a)),n('End',stamp(row.b)),n('StartTimeZone',[],{Id:'UTC'}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const forbidden=()=>a.fail('Токен и журнал не нужны');
  const ctl=new ctx.MeetingController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    uuid:forbidden,readJournal:forbidden,saveJournal:forbidden,
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    async call(b,auth,op,body){
      if(s.strict)a.equal(body,[null,W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][s.calls.length]);
      if(op==='GetItem')a.match(body,/FieldURI="item:Categories"/);
      step(op);return '<synthetic/>';
    }});
  const {revision}=await ctl.personalInspect('k','i');s.calls.length=0;s.strict=true;
  t.after(()=>{for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
    a.equal(ctl.personalEditSeq,0n);});
  s.args=['k','i',json(names),'[]',revision];
  s.run=(args=s.args)=>{s.calls.length=0;return ctl.personalCategoriesCheck(...args);};
  s.reject=async(code,args,count=4)=>{await a.rejects(s.run(args),{code});a.deepEqual(s.calls,reads.slice(0,count));};
  return s;
}
test('Обычное и целодневное: порядок, регистр, разделители, границы и явная очистка',async t=>{
  for(const day of [false,true]){
    const s=await setup(t,day);
    for(const [before,after] of [[names,[]],[[],limit],[limit,names],[names,names.toReversed()],[['А'],['а']]]){
      s.fields=[s.list(before)];
      a.deepEqual(structuredClone(await s.run(s.args.with(2,json(before)).with(3,json(after)))),{owner,before,after});
      a.deepEqual(s.calls,reads);
    }
  }
});
test('До авторизации: ровно пять строк, канонический JSON, разные списки',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),
    v.with(2,'[]'),v.with(3,v[2]),...v.map((x,i)=>v.with(i,new String(x))),
    ...['',undefined,false,null,1,['А'],'А,Б','А;Б','{}','null','"А"','[1]','[null]','[[]]','[ "А"]','[]\n','["\\u0410"]',
      ...invalid.map(x=>json(x))].flatMap(x=>[v.with(2,x),v.with(3,x)])])await s.reject('InvalidDraft',args,0);
});
test('Пропуск, дубли и повреждения не заменяются пустым списком',async t=>{
  const s=await setup(t),{n,list}=s,args=s.args.with(2,'[]').with(3,json(names));
  for(const fields of [[],[list([]),list([])],[n('Categories','текст')],[n('Categories',[],{nil:'true'})],
    [n('Categories',[],{},'urn:other')],[n('Categories',[n('Other','а')])],[n('Categories',[n('String',[n('String','а')])])],
    ...invalid.map(x=>[list(x)])]){
    s.fields=fields;await s.reject('InvalidResponse',args);
  }
});
test('Значение, ChangeKey и ревизия проверяются независимо',async t=>{
  const s=await setup(t);
  await s.reject('Stale',s.args.with(4,'0'.repeat(64)));
  await s.reject('Stale',s.args.with(2,json(names.toReversed())));
  for(const [k,v] of [['fields',[s.list(names.toReversed())]],['fields',[s.list(['ПЛАН  А, Б; В',names[1]])]],['ck','x'],['subject','Иное']]){
    const old=s[k];s[k]=v;await s.reject('Stale');s[k]=old;
  }
});
test('Только Single владельца с Read и Modify папки и элемента',async t=>{
  const s=await setup(t);
  for(const kind of ['Folder','Item'])for(const right of ['Modify','Read']){
    s.deny=kind+right;await s.reject('InvalidResponse',s.args,kind==='Folder'?2:4);
  }
  s.deny=null;s.type='Occurrence';await s.reject('InvalidResponse');
  s.type='Single';s.owner='other@example.invalid';await s.reject('WrongPrincipal');
});
test('TB163+ и смена привязки останавливают чтение',async t=>{
  const s=await setup(t);s.version=163;await s.reject('BETA_READONLY',s.args,0);
  for(const at of [1,2,3,4])for(const blocked of [true,false]){
    const x=await setup(t);x.at=at;x.change=()=>{if(blocked)x.version=164;else x.box={...x.box};};
    await x.reject(blocked?'BETA_READONLY':'PreviewExpired',x.args,at);
  }
});
