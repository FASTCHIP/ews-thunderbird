'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller'].map(f=>readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
const hash=v=>createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',before='Busy',after='Free',expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
const reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,row.id]));
  const s={box,alias,ck:row.ck,busy:before,subject:row.title,owner,type:'Single',calls:[],writes:[],entries:{},saves:0,journal:0};
  const ctx=vm.createContext({writeRestricted:()=>!!s.block});vm.runInContext(source,ctx);
  const {m,t,soap}=ctx.Ews;
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.calls.at(-1),update=op==='UpdateItem',kind=op==='GetFolder'?'Folder':'Item';
    const fields=update?[n('ItemId',[],{Id:s.ackId??'i',ChangeKey:s.ackCk??'new'})]:
      kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
        n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
        n('CalendarItemType',s.type),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
        n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),n('LegacyFreeBusyStatus',s.busy),
        n('Organizer',[n('Mailbox',[n('EmailAddress',s.owner),n('RoutingType','SMTP')])])];
    if(s.strict&&!update)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,s.deny===kind+r?'false':'true'))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const ctl=new ctx.MeetingController({hash,uuid:()=>'token',binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>s.calls.push('auth'),
    readJournal:async()=>{s.journal++;return structuredClone(s.entries);},
    saveJournal:async(_,entries)=>{s.saves++;s.entries=structuredClone(entries);s.onSave?.();},
    async call(b,auth,op,body){
      s.calls.push(op);
      if(op==='UpdateItem'){
        s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
        Object.assign(s,{ck:'new',busy:after},s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(s.strict)a.match(body,/EffectiveRights/);
      return '<synthetic/>';
    }});
  ctl.W={...ctx.MeetingWire,parseFolder:()=>'f'};
  const {revision}=await ctl.personalInspect('k','i');s.calls.length=0;s.strict=true;
  const args=['k','i',before,after,revision];
  return Object.assign(s,{ctl,args,stage:()=>ctl.personalBusyStage(...args),confirm:t=>ctl.personalBusyConfirm(t),
    reconcile:()=>ctl.personalBusyReconcile('k','i'),update:ctx.MeetingWire.personalBusyUpdate('i','v',after)});
}
test('Check без журнала; Stage и Confirm заново читают права, резерв до единственного UpdateItem, затем сверка',async()=>{
  const s=await setup(),view={owner,before,after};
  a.deepEqual({...await s.ctl.personalBusyCheck(...s.args)},view);a.equal(s.journal,0);s.calls.length=0;
  s.entries.other={state:'sent'};
  const p=await s.stage(),{token}=p;a.match(token,/^personal-edit:/);a.deepEqual({...p},{...view,token});
  a.deepEqual(s.calls,reads);a.equal(s.saves,0);
  a.deepEqual({...await s.confirm(token)},{...view,verified:true});await a.rejects(s.confirm(token),expired);
  a.deepEqual(s.calls,[...reads,...reads,'UpdateItem','GetItem']);a.deepEqual(s.writes,[s.update]);
  a.ok(Number.isSafeInteger(s.pending.at));
  a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'busy',item:'i',ck:'v',target:hash(after)});
  a.equal(s.saves,2);a.deepEqual(s.entries,{other:{state:'sent'}});
});
test('Строгий черновик до журнала, статус и ревизия независимо, отзыв по полю',async()=>{
  const s=await setup(),v=s.args,c=s.ctl;
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,' k'),v.with(1,'i\u202e'),v.with(2,'busy'),v.with(3,' Free'),
    v.with(3,['Free']),v.with(3,'WorkingElsewhere'),v.with(3,before),v.with(4,'A'.repeat(64))])
    await a.rejects(c.personalBusyStage(...args),{code:'InvalidDraft'});
  a.equal(s.journal,0);a.deepEqual(s.calls,[]);
  for(const args of [v.with(2,'OOF'),v.with(4,hash('other'))])await a.rejects(c.personalBusyStage(...args),{code:'Stale'});
  const {token}=await s.stage();a.equal(c.personalLocationDiscard(token),false);a.equal(c.personalBusyDiscard(token),true);
  a.equal(c.personalBusyDiscard(token),false);await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
});
test('Повторная проверка перед записью: отказ поглощает токен',async()=>{
  for(const [change,code] of [[{busy:'Tentative'},'Stale'],[{subject:'Другое'},'Stale'],[{ck:'next'},'Stale'],
    [{owner:'other@example.invalid'},'WrongPrincipal'],[{box:null},'PreviewExpired'],[{block:true},'BETA_READONLY'],
    [{type:'Occurrence'},'InvalidResponse'],...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse'])]){
    const s=await setup(),{token}=await s.stage();if(change.box===null)s.box={...s.box};else Object.assign(s,change);
    await a.rejects(s.confirm(token),{code});await a.rejects(s.confirm(token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
  }
  const s=await setup(),{token}=await s.stage();s.onSave=()=>s.block=true;
  await a.rejects(s.confirm(token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Потеря ответа, неверный ACK, другой статус, версия или тема оставляют резерв',async()=>{
  for(const fault of [{lost:true},{ackId:'other'},{ackCk:'v'},{diff:{busy:before}},{diff:{ck:'third'}},{diff:{subject:'Иное'}}]){
    const s=await setup(),{token}=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(token),uncertain);await a.rejects(s.confirm(token),expired);await a.rejects(s.stage(),uncertain);
    a.deepEqual(s.calls,[...reads,...reads,'UpdateItem',...fault.diff?['GetItem']:[]]);
    a.deepEqual(s.writes,[s.update]);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
  }
});
test('Reconcile только наблюдает, показывает в списке только id, время и поле и не принимает неизвестный статус',async()=>{
  const s=await setup(),{token}=await s.stage();s.lost=true;await a.rejects(s.confirm(token),uncertain);
  s.box.rows=[];a.deepEqual(structuredClone(await s.ctl.personalEditPending('k')),{owner,items:[{id:'i',at:s.pending.at,field:'busy'}]});
  for(const [ck,busy,state] of [['new',after,'target-present'],['new','OOF','changed'],['v',before,'unchanged']]){
    Object.assign(s,{ck,busy});s.calls.length=0;a.deepEqual({...await s.reconcile()},{owner,state,verified:false});a.deepEqual(s.calls,reads);
  }
  s.busy=after;await a.rejects(s.reconcile(),uncertain);
  for(const busy of ['',' Free','NoData']){s.busy=busy;await a.rejects(s.reconcile(),{code:'InvalidResponse'});}
  a.deepEqual(s.entries[s.alias],s.pending);a.equal(s.saves,1);a.deepEqual(s.writes,[s.update]);
  s.entries[s.alias].personalOp='location';s.calls.length=0;await a.rejects(s.reconcile(),{code:'JournalInvalid'});a.deepEqual(s.calls,[]);
});
