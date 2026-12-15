'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
// Берём фабрику из родителя; в архиве она уже содержит все модули.
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',reads=['auth','GetFolder','GetFolder','GetItem'];
const text=' \tПлан <А> & Б\n😀  \n',limit='😀'.repeat(8000);
const invalid=[limit+'я',...['\0','\b','\v','\f','\r','\r\n','\x1f','\x7f','\x85','\x9f','\u2028','\u2029','\u061c','\u200f','\u202e','\u2069','\ufffe','\uffff','\ud800','\udfff'].map(c=>'а'+c+'б')];
async function setup(t,dateOnly=false){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly,
    ...(dateOnly?{a:'2028-02-29',b:'2028-03-01',startTz:'UTC'}:{a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'})};
  const s={ck:row.ck,subject:row.title,owner,calls:[],version:162,
    box:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {Ews:{m,t:ns,soap},OccurrenceController}=ctx.makeEwsRuntime(URL);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  s.body=(v,attrs={})=>n('Body',v,{BodyType:'Text',IsTruncated:'false',...attrs});s.fields=[s.body(text)];
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3),stamp=v=>dateOnly?v+'T00:00:00Z':v;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),...s.fields,
      n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent',String(dateOnly)),n('Start',stamp(row.a)),n('End',stamp(row.b)),n('StartTimeZone',[],{Id:'UTC'}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===s.calls.length+r?'false':'true'))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const forbidden=()=>a.fail('Токен и журнал не нужны');
  const ctl=new OccurrenceController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    uuid:forbidden,readJournal:forbidden,saveJournal:forbidden,
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    async call(b,auth,op,body){
      a.equal(op,reads[s.calls.length]);
      if(s.strict&&op==='GetFolder')a.equal(body,W.personalModifyFolderRequest(s.calls.length===1?'':owner));
      if(s.strict&&op==='GetItem'){
        a.equal(body,W.personalDescriptionRequest('i'));
        a.match(body,/<t:BodyType>Best<\/t:BodyType>/);a.match(body,/FieldURI="item:Body"/);
      }
      step(op);return '<synthetic/>';
    }});
  const W=ctl.W;
  const {revision,description}=await ctl.personalInspect('k','i');a.equal(description,text);
  s.calls.length=0;s.strict=true;
  t.after(()=>{for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
    a.equal(ctl.personalEditSeq,0n);});
  s.args=['k','i',description,'',revision];
  s.run=(args=s.args)=>{s.calls.length=0;return ctl.personalDescriptionCheck(...args);};
  s.reject=async(code,args,count=4)=>{await a.rejects(s.run(args),{code});a.deepEqual(s.calls,reads.slice(0,count));};
  return s;
}
test('До авторизации: пять строк, разный текст, безопасные символы и граница UTF-16',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),
    v.with(2,''),v.with(3,text),...v.map((x,i)=>v.with(i,new String(x))),
    ...[undefined,null,false,1,[],{},...invalid].flatMap(x=>[v.with(2,x),v.with(3,x)])])await s.reject('InvalidDraft',args,0);
});
test('TB163+, смена привязки и ChangeKey кэша останавливают чтение',async t=>{
  const s=await setup(t);s.version=163;await s.reject('BETA_READONLY',s.args,0);
  for(const at of [1,2,3,4])for(const code of ['BETA_READONLY','PreviewExpired','Stale']){
    const x=await setup(t);x.at=at;x.change=()=>{
      if(code==='BETA_READONLY')x.version=164;
      else if(code==='PreviewExpired')x.box={...x.box};else x.box.rows[0].ck='новый';
    };
    await x.reject(code,x.args,at);
  }
});
test('Обе папки требуют Read и Modify',async t=>{
  const s=await setup(t);
  for(const at of [2,3])for(const right of ['Read','Modify']){s.deny=at+right;await s.reject('InvalidResponse',s.args,at);}
});
test('Ревизия просмотра, точные строки и очистка без записи',async t=>{
  for(const day of [false,true]){
    const s=await setup(t,day);
    for(const [before,after] of [[text,''],['',limit],[limit,' \t\n'],['А','а'],[text,text.trim()]]){
      s.fields=[s.body(before,{IsTruncated:before?'false':'0'})];
      a.deepEqual(structuredClone(await s.run(s.args.with(2,before).with(3,after))),{owner,before,after});
      a.deepEqual(s.calls,reads);
    }
  }
});
test('Описание обязательно, только полный текст',async t=>{
  const s=await setup(t),{body}=s,args=s.args.with(2,'').with(3,text);
  for(const fields of [[],[body(''),body('')],...[{BodyType:'HTML'},{BodyType:null},{IsTruncated:null},
    {IsTruncated:'true'},{IsTruncated:'1'}].map(attrs=>[body('',attrs)]),...invalid.map(v=>[body(v)])]){
    s.fields=fields;await s.reject('InvalidResponse',args);
  }
});
test('Текст, ревизия, серверный ChangeKey, права и владелец элемента',async t=>{
  const s=await setup(t);
  await s.reject('Stale',s.args.with(4,'0'.repeat(64)));
  await s.reject('Stale',s.args.with(2,text.trim()));
  const replaced=await setup(t);replaced.box.rows[0].ck=replaced.ck='changed';
  await replaced.reject('Stale',replaced.args);
  for(const [k,v,code] of [['fields',[s.body(text+' ')],'Stale'],['ck','x','Stale'],['subject','Иное','Stale'],
    ['deny','4Modify','InvalidResponse'],['deny','4Read','InvalidResponse'],['owner','other@example.invalid','WrongPrincipal']]){
    const old=s[k];s[k]=v;await s.reject(code);s[k]=old;
  }
});
