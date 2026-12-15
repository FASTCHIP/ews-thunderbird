'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',zone='Eastern Standard Time',reads=['auth','GetFolder','GetFolder','GetItem'];
async function setup(t,changes={}){
  const item={subject:'Планы',location:'Зал',ck:'v',owner,start:'2025-01-15T14:00:00Z',end:'2025-01-15T15:00:00Z',
    startTz:zone,endTz:zone,...changes};
  const row={id:'i',ck:item.ck,title:item.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:item.start,b:item.end,startTz:item.startTz};
  const box={key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]};
  const s={item,row,box,version:162},calls=[],effects=[];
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
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(s.deny!==calls.length+r)))));
    const result=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),result],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{calls.push(op);if(calls.length===s.at)s.change();};
  const ctl=new OccurrenceController({binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    ...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>effects.push(k)])),
    async call(b,auth,op,body){
      if(s.strict)a.equal(body,[null,W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('i')][calls.length]);
      step(op);return '<synthetic/>';
    }});
  const W=ctl.W;
  const v=await ctl.personalInspect('k','i');s.strict=true;
  const inspect=ctl.personalInspection.bind(ctl);
  ctl.personalInspection=async(k,id,selection,strict,time)=>{
    a.equal(strict,true);a.equal(time,true);
    const view=await inspect(k,id,selection,strict,time);s.after?.(view);return view;
  };
  t.after(()=>{a.deepEqual(effects,[]);a.equal(ctl.personalEditSeq,0n);
    for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);});
  s.args=['k','i',v.subject,v.location,v.start,v.end,item.startTz,'Новые планы','','2025-07-15T09:15','2025-07-15T10:30',v.revision];
  s.run=async(args=s.args,count=4)=>{calls.length=0;try{return await ctl.personalScheduleCheck(...args);}
    finally{a.deepEqual(calls,reads.slice(0,count));}};
  s.reject=(code,args,count)=>a.rejects(s.run(args,count),{code});
  return s;
}
test('Одна строгая сверка: очистка места, зимнее и летнее UTC, изменение одной границы',async t=>{
  const s=await setup(t),before={subject:'Планы',location:'Зал',start:'2025-01-15T14:00:00.000Z',end:'2025-01-15T15:00:00.000Z'};
  a.deepEqual(structuredClone(await s.run()),{owner,zoneId:zone,before,after:{subject:'Новые планы',location:'',
    start:'2025-07-15T13:15:00.000Z',end:'2025-07-15T14:30:00.000Z'}});
  a.deepEqual(structuredClone(await s.run(s.args.with(8,'Офис').with(9,'2025-01-15T09:00').with(10,'2025-01-15T11:00'))),
    {owner,zoneId:zone,before,after:{subject:'Новые планы',location:'Офис',start:before.start,end:'2025-01-15T16:00:00.000Z'}});
});
test('До чтения: арность, строки, обязательные изменения текста, даты, порядок и TB163+',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(1),[...v,''],...v.map((x,i)=>v.with(i,[x])),v.with(0,'a b'),v.with(1,'i\u202e'),
    v.with(2,''),v.with(3,' зал'),v.with(7,v[2]),v.with(8,v[3]),v.with(7,'А\nБ'),v.with(8,' '),v.with(11,'x'),
    v.with(4,'2025-02-29T14:00:00Z'),v.with(5,'2025-01-15'),v.with(6,''),v.with(9,'2025-02-29T09:00'),
    v.with(9,v[10]),v.with(10,v[10]+'Z')])await s.reject('InvalidDraft',args,0);
  s.version=163;await s.reject('BETA_READONLY',v,0);
});
test('Старые значения, обе зоны, ревизия и подмена ChangeKey по отдельности и вместе',async t=>{
  const s=await setup(t);
  for(const [i,x] of [[2,'Другое'],[3,'Кафе'],[4,'2025-01-15T14:00:00.000Z'],[5,'2025-01-15T15:00:00.000Z'],
    [6,'America/New_York'],[11,'0'.repeat(64)]])await s.reject('Stale',s.args.with(i,x));
  for(const field of ['startTz','endTz']){s.item[field]='America/New_York';await s.reject('Stale');s.item[field]=zone;}
  for(const [cached,actual] of [['w','v'],['v','w'],['w','w']]){s.row.ck=cached;s.item.ck=actual;await s.reject('Stale');}
});
test('Без изменения времени, пропуск и повтор часа, в том числе в исходном интервале',async t=>{
  const s=await setup(t);
  for(const [start,end] of [['2025-01-15T09:00','2025-01-15T10:00'],['2025-03-09T02:30','2025-03-09T04:00'],
    ['2025-11-02T00:30','2025-11-02T01:30']])await s.reject('InvalidDraft',s.args.with(9,start).with(10,end));
  for(const h of ['05','06'])await (await setup(t,{start:`2025-11-02T${h}:30:00Z`,end:'2025-11-02T08:00:00Z'})).reject('InvalidDraft');
});
test('Read и Modify на каждом шаге, владелец, отзыв во время чтения и после ожидания',async t=>{
  const s=await setup(t);
  for(const i of [2,3,4])for(const right of ['Read','Modify']){s.deny=i+right;await s.reject('InvalidResponse',s.args,i);}
  s.deny=null;s.item.owner='other@example.invalid';await s.reject('WrongPrincipal');s.item.owner=owner;
  for(const i of [1,2,3,4]){s.at=i;s.change=()=>s.version=163;await s.reject('BETA_READONLY',s.args,i);s.version=162;}
  s.at=null;s.after=v=>v.owner='other@example.invalid';await s.reject('IdentityChanged');
  s.after=()=>s.version=163;await s.reject('BETA_READONLY');s.version=162;
  s.after=()=>s.box.rows=[{...s.row}];await s.reject('Stale');
});
