'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=v=>createHash('sha256').update(v).digest('hex');
const key='k',id='i',owner='me@example.invalid',zoneId='Eastern Standard Time';
const subject='А & Б',location='Зал',start='2025-07-15T13:15:00.000Z',end='2025-07-15T14:30:00.000Z';
const aliasFor=item=>hash(JSON.stringify(['personal-edit-lock-v1',hash(key),item]));
const alias=aliasFor(id);
const pending={state:'pending',at:1700000000000,personalOp:'schedule',item:id,ck:'old',
  target:hash(JSON.stringify([subject,location,zoneId,start,end]))};
const throughItem=['journal','auth','primary','selected','GetItem'],full=[...throughItem,'journal'];
const present={owner,state:'target-present',verified:false};

const methods={schedule:'personalScheduleReconcile',schedulePair:'personalSchedulePairReconcile'};
function fixture(personalOp,{version=162,deny}={}){
  const reserve={...pending,personalOp};
  const ctx=vm.createContext({Intl,writeRestricted:()=>version>=163});
  vm.runInContext(source,ctx);
  const {Ews,OccurrenceController}=ctx.makeEwsRuntime(URL),{m,t,soap}=Ews;
  let box={key,hash:hash(key),email:owner,ready:true,gen:1,c:{getProperty:()=>false},rows:[]};
  const other=personalOp==='schedule'?'schedulePair':'schedule';
  const neighbor={...pending,item:'other',personalOp:other};
  const snapshot=diff=>({[alias]:{...reserve,...diff},[aliasFor(neighbor.item)]:{...neighbor}});
  const entries=snapshot(),log=[],writes=[];
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(step){
    const kind=step==='GetItem'?'Item':'Folder',op='Get'+kind;
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:id,ChangeKey:'new'}),n('ParentFolderId',[],{Id:'f'}),
      n('Subject',subject),n('Location',location),n('CalendarItemType','Single'),n('IsMeeting','false'),
      n('IsCancelled','false'),n('IsRecurring','false'),n('IsAllDayEvent','false'),n('LegacyFreeBusyStatus','Busy'),
      n('Start',start),n('End',end),n('StartTimeZone',[],{Id:zoneId}),n('EndTimeZone',[],{Id:zoneId}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    fields.push(n('EffectiveRights',['Read','Modify'].map(r=>n(r,String(deny!==step+':'+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const s={swap(){box={...box};},replace(diff){entries[alias]={...reserve,...diff};}};
  const c=new OccurrenceController({hash,binding:k=>k===key?box:null,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>{log.push('auth');return {};},
    readJournal:async()=>{log.push('journal');return structuredClone(entries);},
    saveJournal:async()=>writes.push('saveJournal'),refresh:()=>writes.push('refresh'),
    async call(b,auth,op,body){
      if(op!=='GetFolder'&&op!=='GetItem'){writes.push(op);throw Error(op);}
      const step=op==='GetItem'?op:body.includes('<t:Mailbox>')?'selected':'primary';
      log.push(step);
      a.equal(body,step==='GetItem'?c.W.personalModifyRequest(id):c.W.personalModifyFolderRequest(step==='primary'?'':owner));
      if(step==='GetItem'&&s.onItem){
        const hook=s.onItem;s.onItem=null; // Даже без блокировки не запускаем рекурсию.
        await hook();
      }
      return step;
    }});
  s.run=(op=personalOp)=>{
    const method=methods[op];
    a.equal(typeof c[method],'function',`Нет OccurrenceController.${method}(key,id)`);
    return c[method](key,id);
  };
  s.check=(trace,diff={})=>{
    a.deepEqual(writes,[]);a.deepEqual(entries,snapshot(diff));a.deepEqual(log,trace);
  };
  return s;
}

for(const personalOp of Object.keys(methods))test.describe(personalOp,()=>{
const setup=options=>fixture(personalOp,options);
test('Без кэша: совпадение цели не подтверждает перенос и не снимает резерв',async()=>{
  const s=setup();a.deepEqual(structuredClone(await s.run()),present);s.check(full);
});
for(const step of ['primary','selected','GetItem'])for(const right of ['Read','Modify']){
  test(`Нет ${right}: остановка на ${step}`,async()=>{
    const s=setup({deny:step+':'+right});
    await a.rejects(s.run(),{code:'InvalidResponse'});
    s.check(throughItem.slice(0,throughItem.indexOf(step)+1));
  });
}
for(const version of [163,164])test(`TB ${version}: отказ до журнала и авторизации`,async()=>{
  const s=setup({version});await a.rejects(s.run(),{code:'BETA_READONLY'});s.check([]);
});
test('Подмена привязки с теми же реквизитами во время GetItem',async()=>{
  const s=setup();s.onItem=s.swap;
  await a.rejects(s.run(),{code:'PreviewExpired'});s.check(throughItem);
});
for(const diff of [{at:pending.at+1},{ck:'other'},{target:hash('иная цель')}]){
  test(`Во время GetItem изменено только ${Object.keys(diff)[0]} резерва`,async()=>{
    const s=setup();s.onItem=()=>s.replace(diff);
    await a.rejects(s.run(),{code:'Uncertain'});s.check(full,diff);
  });
}
for(const other of Object.keys(methods)){
  if(other!==personalOp){
    const diff={personalOp:other};
    test(`Та же цель, но ${other} при первом чтении: отказ до авторизации`,async()=>{
      const s=setup();s.replace(diff);
      await a.rejects(s.run(),{code:'JournalInvalid'});s.check(['journal'],diff);
    });
    test(`Та же цель, но ${other} при втором чтении: чужой резерв не принят`,async()=>{
      const s=setup();s.onItem=()=>s.replace(diff);
      await a.rejects(s.run(),{code:'JournalInvalid'});s.check(full,diff);
    });
  }
test(`Пока идёт GetItem, вторая сверка ${other} отказывает без чтений`, {timeout:3000},async()=>{
  const s=setup();let refused=false;
  s.onItem=async()=>{
    // Если вторая сверка встала в очередь за первой, освободить GetItem и провалить тест.
    let timer;
    try{
      await Promise.race([a.rejects(s.run(other),{code:'Uncertain'}),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Вторая сверка не отказала сразу')),1000);
      })]);
      s.check(throughItem);refused=true;
    }finally{clearTimeout(timer);}
  };
  a.deepEqual(structuredClone(await s.run()),present);a.ok(refused);s.check(full);
});
}
});
