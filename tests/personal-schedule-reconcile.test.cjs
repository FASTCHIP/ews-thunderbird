'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash,randomUUID}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid',zone='Eastern Standard Time';
const alias=id=>hash(JSON.stringify(['personal-edit-lock-v1',hash('k'),id]));
const before={subject:'Планы',location:'Зал',start:'2025-01-15T14:00:00Z',end:'2025-01-15T15:00:00Z',ck:'v'};
const subject='А & Б',start='2025-07-15T13:15:00.000Z',end='2025-07-15T14:30:00.000Z';
const neighbors={
  [alias('other')]:{state:'pending',at:1,personalOp:'subject',item:'other',ck:'v',target:hash(subject)},
  [hash('sent')]:{state:'sent',at:1,verified:false}
};
function boot(s,rows){
  const IOUtils={exists:async()=>!!s.bytes,stat:async()=>({size:s.bytes.length}),
    async readJSON(){
      s.log.push('journal');
      const data=JSON.parse(s.bytes);
      s.interrupt?.(data.entries,s.log.length);
      return data;
    },
    async write(path,data){s.log.push('write');s.bytes=Buffer.from(data);}};
  const env=vm.createContext({URL,Intl,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{appinfo:{version:'162.0'},vc:{compare:(a,b)=>parseInt(a)-parseInt(b)},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(source,env);
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL),{m,t,soap}=Ews;
  const reader=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'memory'});
  const box={key:'k',gen:1,email:owner,hash:hash('k'),ready:true,c:{getProperty:()=>false},rows};
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(xml){
    const {op,step,strict}=JSON.parse(xml),kind=op==='GetFolder'?'Folder':'Item',d=s.item;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:d.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',d.subject),
      n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent',String(!!d.allDay)),n('Start',d.start),n('End',d.end),n('LegacyFreeBusyStatus',d.busy),
      n('StartTimeZone',[],{Id:d.startTz}),n('EndTimeZone',[],{Id:d.endTz}),...(d.location?[n('Location',d.location)]:[]),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(strict)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,String(s.deny!==step+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const c=new OccurrenceController({hash,uuid:randomUUID,binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>({}),refresh:()=>s.log.push('refresh'),
    readJournal:b=>reader.readJournal(b),saveJournal:(b,e)=>reader.saveJournal(b,e),
    async call(b,auth,op,body){
      const folder=op==='GetFolder',step=folder?(body.includes('<t:Mailbox>')?'selected':'primary'):op;
      s.log.push(step);
      if(op==='UpdateItem'){
        s.attempts++;
        if(s.apply)Object.assign(s.item,{subject:s.subject,location:s.location,ck:'new',start:start.replace('.000Z','Z'),end:end.replace('.000Z','.0000000+00:00')});
        throw Error('Ответ потерян');
      }
      s.calls.push(body);
      return JSON.stringify({op,step,strict:body.includes(`FieldURI="${folder?'folder':'item'}:EffectiveRights"`)});
    }});
  return {c,reader,box};
}
async function lose(apply,location='Дом',pair=null){
  const initialLocation=pair?.initialLocation??before.location,finalSubject=pair?.subject??subject;
  const s={apply,subject:finalSubject,location,attempts:0,log:[],calls:[],
    item:{...before,location:initialLocation,startTz:zone,endTz:zone,busy:'Busy'}};
  const {c,reader,box}=boot(s,[{id:'i',ck:'v',title:before.subject,itemType:'Single',cancelled:false,guests:[],
    dateOnly:false,a:before.start,b:before.end,startTz:zone}]);
  const initial=pair?{...neighbors,[alias('near')]:{state:'pending',at:2,personalOp:'schedule',
    item:'near',ck:'v',target:hash(JSON.stringify([subject,'Дом',zone,start,end]))}}:neighbors;
  await reader.saveJournal(box,initial);
  const {revision}=await c.personalInspect('k','i');
  const stage=pair?'personalSchedulePairStage':'personalScheduleStage';
  const {token}=await c[stage]('k','i',before.subject,initialLocation,before.start,before.end,zone,
    finalSubject,location,'2025-07-15T09:15','2025-07-15T10:30',revision);
  s.log=[];s.calls=[];
  await a.rejects(pair?c.personalSchedulePairConfirm(token):c.personalScheduleConfirm(token),{code:'Uncertain'});
  a.equal(s.attempts,1);
  a.deepEqual(s.log.filter(x=>x!=='journal'),['primary','selected','GetItem','write','UpdateItem']);
  const {entries}=JSON.parse(s.bytes);
  a.ok(Number.isSafeInteger(entries[alias('i')].at));
  a.deepEqual(entries,{...initial,[alias('i')]:{state:'pending',at:entries[alias('i')].at,personalOp:pair?'schedulePair':'schedule',
    item:'i',ck:'v',target:hash(JSON.stringify([finalSubject,location,zone,start,end]))}});
  const snapshot=Buffer.from(s.bytes),expected=s.calls;
  a.deepEqual(expected,[c.W.personalModifyFolderRequest(''),c.W.personalModifyFolderRequest(owner),c.W.personalModifyRequest('i')]);
  const fresh=boot(s,[]);
  s.checkList=async()=>{
    s.log=[];s.calls=[];
    a.deepEqual(structuredClone(await fresh.c.personalEditPending('k')),{owner,items:[
      {id:'i',at:entries[alias('i')].at,field:'schedulePair'},
      {id:'near',at:2,field:'schedule'},{id:'other',at:1,field:'subject'}
    ]});
    a.deepEqual(structuredClone(await fresh.c.personalDeletePending('k')),{owner,items:[]});
    const foreign=boot(s,[]);
    Object.assign(foreign.box,{key:'foreign',hash:hash('foreign'),email:'foreign@example.invalid'});
    // В чужом ящике проверяем именно пару, без соседних правок.
    s.interrupt=e=>{delete e[alias('near')];delete e[alias('other')];};
    await a.rejects(foreign.c.personalEditPending('foreign'),{code:'JournalInvalid'});
    s.interrupt=null;
    a.deepEqual(s.log,['journal','journal','journal']);
    a.deepEqual(s.calls,[]);a.equal(s.attempts,1);a.deepEqual(s.bytes,snapshot);
  };
  s.check=async(state,code,count=3,second=true)=>{
    s.log=[];s.calls=[];
    const result=pair?fresh.c.personalSchedulePairReconcile('k','i'):fresh.c.personalScheduleReconcile('k','i');
    if(code)await a.rejects(result,{code});
    else a.deepEqual(structuredClone(await result),{owner,state,verified:false});
    a.deepEqual(s.log,['journal',...['primary','selected','GetItem'].slice(0,count),...(second?['journal']:[])]);
    a.deepEqual(s.calls,expected.slice(0,count));
    a.equal(s.attempts,1);
    a.deepEqual(s.bytes,snapshot);
  };
  return s;
}
test('После перезапуска без строки кэша: потеря ответа до и после эффекта, включая удаление Location',async()=>{
  for(const apply of [false,true])for(const location of ['Дом','']){
    const s=await lose(apply,location);
    await s.check(apply?'target-present':'unchanged');
    s.item.ck=apply?'v':'new';
    if(apply)await s.check(null,'Uncertain');else await s.check('changed');
  }
});
test('После потери ответа без кэша список правок показывает schedule только в своём ящике',async()=>{
  const s=await lose(true),snapshot=Buffer.from(s.bytes),{entries}=JSON.parse(snapshot);
  const {c}=boot(s,[]),pending=()=>c.personalEditPending('k');
  s.log=[];s.calls=[];
  a.deepEqual(structuredClone(await pending()),{owner,items:[
    {id:'i',field:'schedule',at:entries[alias('i')].at},{id:'other',field:'subject',at:1}
  ]});
  a.deepEqual(structuredClone(await c.personalDeletePending('k')),{owner,items:[]});
  const foreign=boot(s,[]);
  Object.assign(foreign.box,{key:'foreign',hash:hash('foreign'),email:'foreign@example.invalid'});
  await a.rejects(foreign.c.personalEditPending('foreign'),{code:'JournalInvalid'});
  s.interrupt=e=>{e[alias('i')].target='bad';};
  await a.rejects(pending(),{code:'JournalInvalid'});
  s.interrupt=e=>{e[alias('wrong')]=e[alias('i')];delete e[alias('i')];};
  await a.rejects(pending(),{code:'JournalInvalid'});
  a.deepEqual(s.log,Array(5).fill('journal'));
  a.deepEqual(s.calls,[]);
  a.deepEqual(s.bytes,snapshot);
});
test('Каждая составляющая цели важна, постороннее поле не участвует',async()=>{
  const s=await lose(true),original=s.item;
  for(const diff of [{subject:'А'},{location:''},{start:'2025-07-15T13:16:00Z'},{end:'2025-07-15T14:31:00Z'},
    {startTz:'UTC'},{endTz:'UTC'},{startTz:'UTC',endTz:'UTC'},{endTz:null},
    {allDay:true,start:'2025-07-15T04:00:00Z',end:'2025-07-16T04:00:00Z'}]){
    s.item={...original,...diff};await s.check('changed');
    s.item.ck='v';await s.check('unchanged');
  }
  s.item={...original,busy:'Free'};await s.check('target-present');
});
test('Строгие права обеих папок и элемента, проверка резерва до и после чтений',async()=>{
  const s=await lose(true);
  for(const [i,step] of ['primary','selected','GetItem'].entries())for(const right of ['Read','Modify']){
    s.deny=step+right;await s.check(null,'InvalidResponse',i+1,false);
  }
  s.deny=null;
  for(const second of [false,true]){
    s.interrupt=(entries,n)=>{if((n>1)===second)entries[alias('i')].personalOp='time';};
    await s.check(null,'JournalInvalid',second?3:0,second);
  }
  for(const patch of [{ck:'other'},{at:1},{target:hash('other')}]){
    s.interrupt=(entries,n)=>{if(n>1)Object.assign(entries[alias('i')],patch);};
    await s.check(null,'Uncertain');
  }
  s.interrupt=null;await s.check('target-present');
});
const pairs=[
  {name:'тема',subject,location:before.location},
  {name:'тема при пустом месте',subject,initialLocation:'',location:''},
  {name:'место',subject:before.subject,location:'Дом'},
  {name:'очистка места',subject:before.subject,location:''}
];
test('После потери ответа и перезапуска без кэша schedulePair видна рядом с schedule только в своём ящике',async()=>{
  for(const pair of pairs)for(const apply of [false,true])await (await lose(apply,pair.location,pair)).checkList();
});
for(const pair of pairs)for(const apply of [false,true]){
  test(`Перенос и ${pair.name}: потеря ответа ${apply?'после':'до'} применения, повторная сверка без кэша`,async()=>{
    const s=await lose(apply,pair.location,pair),state=apply?'target-present':'unchanged';
    await s.check(state);
    await s.check(state);
    if(!apply){s.item.ck='new';await s.check('changed');return;}
    const target=s.item;
    s.item={...target,ck:'v'};await s.check(null,'Uncertain');
    const untouched=pair.subject===before.subject?{subject:'Другая тема'}:{location:'Другое место'};
    for(const diff of [untouched,{start:'2025-07-15T13:16:00Z'},{end:'2025-07-15T14:31:00Z'},{endTz:'UTC'}]){
      s.item={...target,...diff};await s.check('changed');
    }
  });
}
