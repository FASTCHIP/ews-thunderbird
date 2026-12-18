'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const js=f=>readFileSync(`xpi/${f}.js`,'utf8'),name='personalBusyCheck',owner='me@example.invalid';
const source=['core','meeting-wire','meeting-controller'].map(js).join('\n');
const statuses=['Free','Tentative','Busy','OOF'];
function invalid(v){
  return [v.slice(0,4),[...v,undefined],...v.flatMap((x,i)=>['',null,1,[x],x+'\n'].map(y=>v.with(i,y))),
    v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'A'.repeat(64)),v.with(4,'bad'),v.with(3,v[2]),
    ...['free','OOF ',' Busy','WorkingElsewhere','NoData'].flatMap(x=>[v.with(2,x),v.with(3,x)])];
}
async function setup(t,busy='Busy'){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const s={busy,ck:row.ck,subject:row.title,owner,calls:[],box:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]}};
  const ctx=vm.createContext({writeRestricted:()=>!!s.blocked});vm.runInContext(source,ctx);
  const {m,t:ns,soap}=ctx.Ews;
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3),fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
      n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),n('LegacyFreeBusyStatus',s.busy),
      n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const box=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const ctl=new ctx.MeetingController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    async call(b,auth,op,body){if(s.strict)a.match(body,/EffectiveRights/);step(op);return '<synthetic/>';}});
  ctl.W={...ctx.MeetingWire,parseFolder:()=>'f'};
  const {revision}=await ctl.personalInspect('k','i');s.calls.length=0;s.strict=true;
  t.after(()=>{for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
    a.equal(ctl.personalEditSeq,0n);});
  return Object.assign(s,{ctl,args:['k','i',busy,'Free',revision]});
}
test('Только сверка занятости: все разные пары, без записи и токена',async t=>{
  for(const before of statuses){
    const {ctl,args,calls}=await setup(t,before);
    for(const after of statuses)if(before!==after){
      a.deepEqual(structuredClone(await ctl[name](...args.with(3,after))),{owner,before,after});
      a.deepEqual(calls,['auth','GetFolder','GetFolder','GetItem']);calls.length=0;
    }
  }
});
test('Неверные параметры отклоняются до чтения',async t=>{
  const {ctl,args,calls}=await setup(t);
  for(const values of invalid(args))await a.rejects(ctl[name](...values),{code:'InvalidDraft'});
  a.deepEqual(calls,[]);
});
test('Статус проверяется отдельно от ревизии; подмена версии, владельца или прав',async t=>{
  const s=await setup(t),run=(args=s.args)=>s.ctl[name](...args);
  await a.rejects(run(s.args.with(2,'Tentative')),{code:'Stale'});
  await a.rejects(run(s.args.with(4,'0'.repeat(64))),{code:'Stale'});
  for(const [k,v,code] of [['busy','OOF','Stale'],['ck','x','Stale'],['subject','Иное','Stale'],['owner','other@example.invalid','WrongPrincipal']]){
    const old=s[k];s[k]=v;await a.rejects(run(),{code});s[k]=old;
  }
  for(const kind of ['Folder','Item'])for(const right of ['Modify','Read']){
    s.deny=kind+right;await a.rejects(run(),{code:'InvalidResponse'});
  }
});
test('Смена ящика или запрет во время чтения немедленно останавливают сверку',async t=>{
  for(const at of [1,2,3,4])for(const blocked of [true,false]){
    const s=await setup(t);s.at=at;s.change=()=>{if(blocked)s.blocked=true;else s.box={...s.box};};
    await a.rejects(s.ctl[name](...s.args),{code:blocked?'BETA_READONLY':'PreviewExpired'});a.equal(s.calls.length,at);
  }
});
class ExtensionError extends Error{}
for(const direct of [false,true])test(`Контракт, запрет TB163+ и безопасные ошибки: ${direct?'meetCall':'getAPI'}`,async()=>{
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(js('api'),ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,call=reader.meetCall.bind(reader);
  const f=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(x=>x.namespace==='ewsReader').functions;
  for(const keys of [Object.keys(api),f.map(x=>x.name)]){
    const i=keys.indexOf('personalEditPending');a.ok(i>=0);
    a.deepEqual(keys.slice(i,i+3),['personalEditPending','personalItemPending',name]);
    a.deepEqual(keys.filter(k=>k.startsWith('personalBusy')),[name,'personalBusyStage','personalBusyConfirm','personalBusyDiscard','personalBusyReconcile']);
  }
  a.deepEqual(f.find(x=>x.name===name),{name,type:'function',async:true,parameters:'key id expectedBusy newBusy revision'.split(' ').map(name=>({name,type:'string'}))});
  a.equal(api[name].length,5);
  const args=['k','i','Busy','Free','a'.repeat(64)],invoke=(v=args)=>direct?reader.meetCall(name,...v):api[name](...v);
  reader.ensure=async()=>{trace.push('ensure');};reader.meet={[name](...v){trace.push(v);return true;}};
  if(!direct)reader.meetCall=async()=>{trace.push('bypass');};
  for(const v of invalid(args))await a.rejects(invoke(v),ExtensionError);
  appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
  reader.meetCall=call;appinfo.version='162.0';reader.ensure=async()=>{trace.push('ensure');appinfo.version='164.0';};
  await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,['ensure']);
  appinfo.version='162.0';reader.ensure=async()=>{};a.equal(await invoke(),true);a.deepEqual(trace,['ensure',args]);trace.length=0;
  const fail=()=>{throw Object.assign(Error('private'),{code:'private'});};
  const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!/private/.test(String(e)+JSON.stringify(e)));
  reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[name]=fail;await safe();
  reader.meet[name]=()=>{throw Error('private');};await safe();a.deepEqual(trace,[]);
});
