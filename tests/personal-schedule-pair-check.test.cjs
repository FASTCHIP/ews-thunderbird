'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',zone='Eastern Standard Time',reads=['auth','GetFolder','GetFolder','GetItem'];
const before={subject:'Планы',location:'Зал',start:'2025-01-15T14:00:00.000Z',end:'2025-01-15T15:00:00.000Z'};
async function setup(t,changes={},staging=false){
  const item={subject:'Планы',location:'Зал',ck:'v',owner,start:'2025-01-15T14:00:00Z',end:'2025-01-15T15:00:00Z',
    startTz:zone,endTz:zone,...changes};
  const row={id:'i',ck:item.ck,title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:item.start,b:item.end,startTz:item.startTz};
  const box={key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]};
  const s={item,row,box,version:162},calls=[],effects=[];
  if(staging)box.hash='a'.repeat(64);
  let issued=0n;
  const ctx=vm.createContext({Intl,writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {Ews:{m,t:ns,soap},OccurrenceController}=ctx.makeEwsRuntime(URL);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null});
  function parseFromString(){
    const op=calls.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:item.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',item.subject),
      n('Location',item.location),n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),
      n('IsRecurring','false'),n('IsAllDayEvent','false'),n('Start',item.start),n('End',item.end),
      n('StartTimeZone',[],{Id:item.startTz}),n('EndTimeZone',[],{Id:item.endTz}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',item.owner),n('RoutingType','SMTP')])])];
    if(kind==='Item'&&item.busy)fields.push(n('LegacyFreeBusyStatus',item.busy));
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(s.deny!==calls.length+r)))));
    const result=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),result],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{calls.push(op);if(calls.length===s.at)s.change();};
  const ctl=new OccurrenceController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>!!s.offline,parser:()=>({parseFromString}),
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    ...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>effects.push(k)])),
    ...staging&&{
      readJournal(){effects.push('journal:'+calls.length);return {};},
      uuid(){effects.push('uuid');return '12345678-1234-4234-8123-123456789abc';}
    },
    async call(b,auth,op,body){
      if(s.strict)a.equal(body,[null,W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][calls.length]);
      step(op);return '<synthetic/>';
    }});
  const W=ctl.W;
  a.equal(typeof ctl.personalSchedulePairCheck,'function');a.equal(ctl.personalSchedulePairCheck.length,12);
  const names=[];
  for(let p=ctl;p;p=Object.getPrototypeOf(p))names.push(...Object.getOwnPropertyNames(p).filter(k=>k.startsWith('personalSchedulePair')));
  a.deepEqual(names,['personalSchedulePairCheck','personalSchedulePairStage','personalSchedulePairDiscard','personalSchedulePairConfirm','personalSchedulePairReconcile']);
  a.equal(ctl.personalSchedulePairReconcile.length,2);
  a.equal(ctl.personalSchedulePairConfirm.length,1);
  a.equal(ctl.personalSchedulePairStage.length,12);a.equal(ctl.personalSchedulePairDiscard.length,1);
  const v=await ctl.personalInspect('k','i');s.strict=true;
  const inspect=ctl.personalInspection.bind(ctl);
  ctl.personalInspection=async(k,id,selection,strict,time)=>{
    a.equal(strict,true);a.equal(time,true);
    const view=await inspect(k,id,selection,strict,time);s.after?.(view);return view;
  };
  t.after(()=>{a.deepEqual(effects,[]);a.equal(ctl.personalEditSeq,issued);
    for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);});
  s.subject=['k','i',v.subject,v.location,v.start,v.end,zone,'Новые планы',v.location,'2025-07-15T09:15','2025-07-15T10:30',v.revision];
  s.location=s.subject.with(7,v.subject).with(8,'');
  s.run=async(args,count=4,method='personalSchedulePairCheck')=>{calls.length=0;try{return await ctl[method](...args);}
    finally{a.deepEqual(calls,reads.slice(0,count));}};
  s.reject=(code,...params)=>a.rejects(s.run(...params),{code});
  if(staging){
    s.ctl=ctl;s.effects=effects;
    s.stage=async(args,method='personalSchedulePairStage')=>{
      const result=await s.run(args,4,method);
      a.deepEqual(effects.splice(0),['journal:0','journal:4','uuid']);
      a.equal(ctl.personalEditSeq,++issued);a.match(result.token,/^personal-edit:\S+$/);
      calls.length=0;return result;
    };
    s.refuse=async(code,args,count=4)=>{
      await s.reject(code,args,count,'personalSchedulePairStage');
      calls.length=0;a.deepEqual(effects.splice(0),count?['journal:0']:[]);
      a.equal(ctl.personalEdits.size,0);a.equal(ctl.personalEditSeq,issued);
    };
    s.noReads=()=>a.deepEqual(calls,[]);
    t.after(s.noReads);
  }
  return s;
}
test('Stage обеих пар: результат Check, отдельный токен и одноразовый Discard без связи',async t=>{
  for(const [pair,changes] of [['subject',{}],['subject',{location:''}],['location',{}]]){
    const s=await setup(t,changes,true),c=s.ctl,args=s[pair];
    const expected=await s.run(args),result=await s.stage(args),{token}=result;
    a.deepEqual(structuredClone(result),{...structuredClone(expected),token});
    a.equal(c.personalEdits.get(token).field,'schedulePair');
    s.offline=true;s.box=null;s.version=163;
    for(const bad of [null,[token],token+' ',''])a.equal(c.personalSchedulePairDiscard(bad),false);
    a.equal(c.personalSchedulePairDiscard(token),true);a.equal(c.personalSchedulePairDiscard(token),false);
  }
});
test('Чужие Discard, Take и Confirm не расходуют пару; Discard и Confirm пары не расходуют тройку и время',async t=>{
  const s=await setup(t,{},true),c=s.ctl,v=s.subject;
  const {token}=await s.stage(v);
  for(let p=c;p;p=Object.getPrototypeOf(p))for(const name of Object.getOwnPropertyNames(p)){
    if(!/^personal\w+(Discard|Take|Confirm)$/.test(name)||name==='personalSchedulePairDiscard'||name==='personalSchedulePairConfirm')continue;
    if(name.endsWith('Discard'))a.equal(c[name](token),false,name);
    else await a.rejects(c[name](token),{code:'PreviewExpired'},name);
    a.equal(c.personalEdits.get(token)?.field,'schedulePair',name);
  }
  a.equal(c.personalSchedulePairDiscard(token),true);
  s.noReads();
  for(const [kind,args] of [['Schedule',v.with(8,'')],['Time',[...v.slice(0,2),...v.slice(4,7),...v.slice(9)]]]){
    const other=await s.stage(args,`personal${kind}Stage`);
    a.equal(c.personalSchedulePairDiscard(other.token),false);
    await a.rejects(c.personalSchedulePairConfirm(other.token),{code:'PreviewExpired'});
    a.equal(c[`personal${kind}Discard`](other.token),true);
    s.noReads();
  }
});
test('Confirm пары: прежний ChangeKey не скрывает смену Busy или зоны; повтор запрещён',async t=>{
  for(const change of [{busy:'Free'},{startTz:'UTC'},{endTz:'UTC'}]){
    const s=await setup(t,{busy:'Busy'},true),{token}=await s.stage(s.location);
    Object.assign(s.item,change);
    await s.reject('Stale',[token],4,'personalSchedulePairConfirm');
    await s.reject('PreviewExpired',[token],0,'personalSchedulePairConfirm');
    a.deepEqual(s.effects.splice(0),['journal:0']);
  }
});
test('Confirm пары: один UpdateItem после резерва, при потере ответа резерв остаётся',async t=>{
  const s=await setup(t,{},true),{h,W}=s.ctl,{token,after}=await s.stage(s.location);
  const call=h.call,writes=[],saved=[];
  h.saveJournal=(_,entries)=>saved.push(Object.values(entries));
  h.call=async(b,auth,op,body)=>{
    if(op!=='UpdateItem')return call(b,auth,op,body);
    writes.push([saved.length,body]);throw Error('Нет ответа');
  };
  await s.reject('Uncertain',[token],4,'personalSchedulePairConfirm');
  await s.reject('PreviewExpired',[token],0,'personalSchedulePairConfirm');
  a.deepEqual(s.effects.splice(0),['journal:0','journal:4']);
  a.deepEqual(writes,[[1,W.personalSchedulePairUpdate('i','v',before.subject,before.location,before.subject,'',
    before.start,before.end,after.start,after.end)]]);
  a.equal(saved.length,1);a.equal(saved[0].length,1);
  const [entry]=saved[0];
  a.equal(entry.personalOp,'schedulePair');a.equal(entry.state,'pending');
  a.equal(entry.target,h.hash(JSON.stringify([before.subject,'',zone,after.start,after.end])));
});
test('Reconcile пары: без резерва отказ до авторизации и запросов',async t=>{
  const s=await setup(t,{},true);
  await s.reject('Uncertain',['k','i'],0,'personalSchedulePairReconcile');
  a.deepEqual(s.effects.splice(0),['journal:0']);
});
test('Stage: арность, строки, XOR, перенос, Stale, права и 163+ до и во время чтений',async t=>{
  const s=await setup(t,{},true),v=s.subject;
  for(const args of [v.slice(0,-1),[...v,undefined],...v.map((x,i)=>v.with(i,[x])),v.with(7,v[2]),v.with(8,'')])
    await s.refuse('InvalidDraft',args,0);
  for(const args of [v,s.location]){
    await s.reject('InvalidDraft',args,0,'personalScheduleStage');
    await s.refuse('InvalidDraft',args.with(9,'2025-01-15T09:00').with(10,'2025-01-15T10:00'));
    for(const [i,x] of [[2,'Другое'],[3,'Дом'],[4,before.start],[5,before.end],[6,'UTC'],[11,'0'.repeat(64)]]){
      const changed=i<4&&args[i]===args[i+5];
      await s.refuse('Stale',changed?args.with(i,x).with(i+5,x):args.with(i,x));
    }
    for(const i of [2,3,4])for(const right of ['Read','Modify']){s.deny=i+right;await s.refuse('InvalidResponse',args,i);}
    s.deny=null;s.version=164;await s.refuse('BETA_READONLY',args,0);s.version=162;
    for(const i of [1,2,3,4]){
      s.at=i;s.change=()=>s.version=163;await s.refuse('BETA_READONLY',args,i);s.version=162;
      s.change=()=>s.ctl.revokePreviews('k');await s.refuse('PreviewExpired',args,i);
    }
    s.at=null;s.after=()=>s.version=163;await s.refuse('BETA_READONLY',args);s.version=162;s.after=null;
  }
});
test('Тема с пустым местом, очистка места и перенос только одной границы',async t=>{
  const s=await setup(t),empty=await setup(t,{location:''});
  for(const [fixture,location] of [[s,'Зал'],[empty,'']]){
    a.deepEqual(structuredClone(await fixture.run(fixture.subject)),{owner,zoneId:zone,before:{...before,location},
      after:{subject:'Новые планы',location,start:'2025-07-15T13:15:00.000Z',end:'2025-07-15T14:30:00.000Z'}});
  }
  for(const [start,end,after] of [['09:00','11:00',{end:'2025-01-15T16:00:00.000Z'}],['09:30','10:00',{start:'2025-01-15T14:30:00.000Z'}]]){
    a.deepEqual(structuredClone(await s.run(s.location.with(9,'2025-01-15T'+start).with(10,'2025-01-15T'+end))),
      {owner,zoneId:zone,before,after:{...before,location:'',...after}});
  }
});
test('До чтений: ровно одна правка, строгие строки, даты и арность; прежние проверки требуют обе правки',async t=>{
  const s=await setup(t),v=s.subject;
  for(const args of [v.slice(0,-1),[...v,true],...v.map((x,i)=>v.with(i,[x])),v.with(0,'a b'),v.with(1,'i\u202e'),
    v.with(7,v[2]),v.with(8,''),v.with(2,''),v.with(7,''),v.with(2,' А'),v.with(7,'А\nБ'),
    s.location.with(3,'А\u202e'),s.location.with(8,' '),v.with(3,' ').with(8,' '),s.location.with(2,'').with(7,''),
    v.with(4,'2025-02-29T14:00:00Z'),v.with(5,'2025-01-15'),v.with(6,'UTC '),v.with(9,'2025-02-29T09:00'),
    v.with(9,v[10]),v.with(10,v[10]+'Z'),v.with(11,'x')])await s.reject('InvalidDraft',args,0);
  for(const x of [v,s.location]){
    await s.reject('InvalidDraft',x,0,'personalScheduleCheck');
    await s.reject('InvalidDraft',[...x.slice(0,4),x[7],x[8],x[11]],0,'personalDetailsCheck');
  }
});
test('Обе пары: неизменённый текст, точные границы, ревизия, ChangeKey и обе зоны',async t=>{
  const s=await setup(t);
  for(const [v,i] of [[s.subject,3],[s.location,2]]){
    await s.reject('Stale',v.with(i,'Другое').with(i+5,'Другое'));
    for(const [j,x] of [[4,before.start],[5,before.end],[6,'America/New_York'],[11,'0'.repeat(64)]])await s.reject('Stale',v.with(j,x));
    for(const field of ['startTz','endTz']){s.item[field]='America/New_York';await s.reject('Stale',v);s.item[field]=zone;}
    for(const [cached,actual] of [['w','v'],['v','w'],['w','w']]){s.row.ck=cached;s.item.ck=actual;await s.reject('Stale',v);}
    s.row.ck=s.item.ck='v';
  }
});
test('Нет переноса, пропущенный и повторный час DST',async t=>{
  const s=await setup(t);
  for(const v of [s.subject,s.location])for(const [start,end] of [['2025-01-15T09:00','2025-01-15T10:00'],
    ['2025-03-09T02:30','2025-03-09T04:00'],['2025-11-02T00:30','2025-11-02T01:30']])
    await s.reject('InvalidDraft',v.with(9,start).with(10,end));
  for(const h of ['05','06']){
    const repeat=await setup(t,{start:`2025-11-02T${h}:30:00Z`,end:'2025-11-02T08:00:00Z'});
    await repeat.reject('InvalidDraft',repeat.subject);
  }
});
test('Read и Modify, отзыв привязки и TB163+ на каждом шаге и после ожидания',async t=>{
  for(const pair of ['subject','location']){
    const s=await setup(t),v=s[pair],original=s.box;
    for(const i of [2,3,4])for(const right of ['Read','Modify']){s.deny=i+right;await s.reject('InvalidResponse',v,i);}
    s.deny=null;s.version=164;await s.reject('BETA_READONLY',v,0);s.version=162;
    for(const i of [1,2,3,4]){
      s.at=i;s.change=()=>s.version=163;await s.reject('BETA_READONLY',v,i);s.version=162;
      s.change=()=>s.box={...original};await s.reject('PreviewExpired',v,i);s.box=original;
    }
    s.at=null;s.after=()=>s.box.gen++;await s.reject('PreviewExpired',v);s.box.gen--;
    s.after=view=>view.owner='other@example.invalid';await s.reject('IdentityChanged',v);
    s.after=()=>s.version=163;await s.reject('BETA_READONLY',v);
  }
});
