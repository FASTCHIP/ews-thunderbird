'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const env=vm.createContext({Intl,URL});
for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller',
  'recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port','recurrence-master-card-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
const {t,m,soap}=env.Ews,parser={parseFromString:x=>x};
const master='RecurringMaster',email='org@example.invalid',guest='guest@example.invalid',key='a';
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
  children:Array.isArray(value)?value:[],textContent:Array.isArray(value)?'':String(value)});
const msg=(tag,children,attrs)=>n(tag,children,attrs,m);
const mailbox=address=>n('Mailbox',[n('RoutingType','SMTP'),n('EmailAddress',address)]);
const day=d=>`2028-01-0${d}T10:00:00Z`;
function item(id){
  const start=day(id===master?1:id==='Exception'?4:3);
  return n('CalendarItem',[n('ItemId',[],{Id:id,ChangeKey:'ck-'+id}),n('ParentFolderId',[],{Id:'calendar'}),
    n('CalendarItemType',id),n('UID','series'),n('Subject','Встреча'),n('Start',start),n('End',start.replace('T10','T11')),
    n('Organizer',[mailbox(email)]),n('RequiredAttendees',[n('Attendee',[mailbox(guest)])]),n('MyResponseType','Organizer'),
    n('IsMeeting',true),n('MeetingRequestWasSent',true),n('IsRecurring',id!=='Single'),n('IsCancelled',false),n('IsAllDayEvent',false),
    ...(id===master?[n('Recurrence',[n('DailyRecurrence',[n('Interval',1)]),n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),
      n('DeletedOccurrences',[n('DeletedOccurrence',[n('Start',day(7))])])]:
      id==='Single'?[]:[n('SeriesId',[],{Id:master}),n('RecurrenceId',day(3))])]);
}
function fixture(){
  const calls=[],binding={key,email,ready:true,gen:1,c:{getProperty:()=>false},
    rows:['Exception','Occurrence',master,'Single'].map(id=>({id,itemType:id,organizer:{address:email},guests:[guest]}))};
  const host={binding:()=>binding,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    parser:()=>parser,hash:v=>require('node:crypto').createHash('sha256').update(v).digest('hex'),readJournal:async()=>({}),
    async call(b,auth,op,body){
      const folder=op==='GetFolder';
      assert.ok(folder||op==='GetItem');
      const id=folder?'calendar':/<t:ItemId Id="([^"]+)"/.exec(body)[1];
      calls.push(folder?op:(body.includes('calendar:RecurrenceId')?'series:':'detail:')+id);
      const value=folder?n('CalendarFolder',[n('FolderId',[],{Id:id})]):item(id);
      const result=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg(folder?'Folders':'Items',[value])],{ResponseClass:'Success'});
      return {documentElement:n('Envelope',[n('Body',[msg(op+'Response',[msg('ResponseMessages',[result])])],{},soap)],{},soap)};
    }};
  function page(notify=true){
    const context=Object.create(host),controller=new env.OrganizerController(context),loads=[];
    const port=env.RecurrenceMasterPort.organizer(parser,{controller,onRevoke:()=>{if(notify)ui.revoke();}});
    context.recurrenceMasterHost=port.recurrenceMasterHost;
    const root={children:[],replaceChildren(...nodes){this.children=nodes;},
      ownerDocument:{createElement:tag=>({tag,textContent:'',setAttribute(){}})}};
    const bridge={async selection(...args){return port.page.selection(...args);},
      async load(...args){loads.push(args);return port.page.load(...args);}};
    const api={async orgInspect(k,id){return structuredClone(await port.orgInspect(k,id));}};
    const ui=env.RecurrenceMasterCardUI.organizer(root,bridge,api);
    return {root,loads,port,bridge,api,open:id=>ui.orgInspect(key,id)};
  }
  return {page,calls};
}
const reads=id=>['GetFolder','GetFolder',`series:${id}`,`series:${master}`,`detail:${master}`];
function pauseSelection(bridge,after=false){
  const selection=bridge.selection;
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  bridge.selection=async(...args)=>{
    bridge.selection=selection;
    const number=after?await selection(...args):null;
    signal(true);await gate;
    return after?number:selection(...args);
  };
  return {release,wait:action=>Promise.race([started,action.then(()=>false)])};
}
test('До получения номера сменился экземпляр того же мастера, сигнал ещё не доставлен',async()=>{
  const {page,calls}=fixture(),a=page(false),pause=pauseSelection(a.bridge);
  const late=a.open('Exception');
  assert.equal(await pause.wait(late),true);
  const next=await a.api.orgInspect(key,'Occurrence');
  pause.release();
  assert.equal((await late).id,next.id);
  assert.deepEqual(a.root.children,[]);
  assert.deepEqual(a.loads,[]);
  await a.open('Occurrence');
  calls.length=0;
  await a.root.children[0].onclick();
  assert.deepEqual(calls,reads('Occurrence'));
  assert.match(a.root.children[2].textContent,/^Выбрано: экземпляр\n/);
});
test('Номер подтверждается только для проверенных ключа, экземпляра и мастера',async()=>{
  const a=fixture().page(),inspect=a.api.orgInspect;
  a.api.orgInspect=async(...args)=>({...await inspect(...args),id:'other'});
  await a.open('Exception');
  assert.deepEqual(a.root.children,[]);
  const number=await a.bridge.selection(key,'Exception',master);
  assert.ok(Number.isSafeInteger(number)&&number>0);
  for(const args of [['b','Exception',master],[key,'Occurrence',master],[key,'Exception','other'],[key,'Exception']])
    assert.equal(await a.bridge.selection(...args),null);
  assert.equal(await a.bridge.selection(key,'Exception',master),number);
  assert.deepEqual(a.loads,[]);
});
test('Готовый номер в пути: отзыв, смена без сигнала и перекрытие двух открытий',async()=>{
  for(const mode of ['revoke','silent','open']){
    const {page,calls}=fixture(),a=page(mode==='open'),pause=pauseSelection(a.bridge,true);
    const late=a.open('Exception');
    assert.equal(await pause.wait(late),true);
    const old=a.port.page.selection();
    assert.ok(Number.isSafeInteger(old));
    if(mode==='revoke')a.port.revoke();
    else if(mode==='silent')await a.api.orgInspect(key,'Occurrence');
    else await a.open('Occurrence');
    const button=a.root.children[0];
    pause.release();await late;
    calls.length=0;
    assert.equal(await a.port.page.load(old),null);
    assert.deepEqual(calls,[]);
    if(mode==='open')assert.equal(a.root.children[0],button);
    else{
      assert.deepEqual(a.root.children,[]);
      await a.open('Occurrence');
    }
    calls.length=0;
    await a.root.children[0].onclick();
    assert.deepEqual(a.loads,[[a.port.page.selection()]]);
    assert.deepEqual(calls,reads('Occurrence'));
    assert.match(a.root.children[2].textContent,/^Выбрано: экземпляр\n/);
  }
});
test('После orgInspect кнопка появляется сама, перенос не смешивается с пропуском',async()=>{
  const {page,calls}=fixture(),a=page(),b=page();
  const card=await a.open('Exception');
  assert.equal(card.kind,'seriesReadOnly');assert.equal(card.id,master);
  assert.equal(a.root.children[0]?.tag,'button');
  await b.open('Occurrence');
  assert.deepEqual(calls,['Exception','Occurrence'].flatMap(id=>['GetFolder','GetFolder',`detail:${id}`,...reads(id).slice(2)]));
  assert.deepEqual([a.loads,b.loads],[[],[]]);
  calls.length=0;
  await a.root.children[0].onclick();
  assert.deepEqual(calls,reads('Exception'));
  assert.deepEqual(a.loads,[[a.port.page.selection()]]);
  const text=a.root.children[2].textContent;
  assert.match(text,/^Выбрано: исключение\nИсходное начало: 2028-01-03 10:00:00 UTC\nФактическое начало: 2028-01-04 10:00:00 UTC\n/);
  assert.deepEqual(text.split('\n').filter(line=>line.startsWith('Пропуск:')),['Пропуск: 2028-01-07 10:00:00 UTC']);
  assert.equal(b.root.children[2].textContent,'');
  await b.root.children[0].onclick();
  assert.match(b.root.children[2].textContent,/^Выбрано: экземпляр\n.*\nФактическое начало: 2028-01-03 /);
  b.port.revoke();
  assert.deepEqual(b.root.children,[]);
  assert.equal(a.root.children[2].textContent,text);
});
test('Смена карточки сразу убирает текст и отключает старый клик, включая ошибку',async()=>{
  const {page,calls}=fixture(),a=page();
  for(const id of ['Occurrence','Single',master,'unknown']){
    await a.open('Exception');
    const click=a.root.children[0].onclick;
    await click();
    assert.ok(a.root.children[2].textContent);
    const next=a.open(id);
    assert.deepEqual(a.root.children,[]);
    if(id==='unknown')await assert.rejects(next,{code:'NotOrganizer'});
    else await next;
    if(id==='Occurrence')assert.equal(a.root.children[2].textContent,'');
    else assert.deepEqual(a.root.children,[]);
    calls.length=0;await click();assert.deepEqual(calls,[]);
  }
});
test('Нужны и карточка серии, и номер выбора',async()=>{
  const a=fixture().page();
  a.bridge.selection=async()=>17;
  await a.open('Single');assert.deepEqual(a.root.children,[]);
  await a.open(master);assert.deepEqual(a.root.children,[]);
  for(const value of [null,0,'1',1.5]){
    a.bridge.selection=async()=>value;
    await a.open('Exception');assert.deepEqual(a.root.children,[]);
  }
});
test('Запоздалая карточка не заменяет новый выбор и не возвращается после отзыва',async()=>{
  for(const revoke of [true,false]){
    const a=fixture().page(),inspect=a.api.orgInspect;
    let release,signal;
    const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    a.api.orgInspect=async(...args)=>{
      const card=await inspect(...args);signal(true);await gate;return card;
    };
    const late=a.open('Exception');assert.equal(await Promise.race([started,late.then(()=>false)]),true);
    a.api.orgInspect=inspect;
    if(revoke)a.port.revoke();else await a.open('Occurrence');
    const button=a.root.children[0];
    release();await late;
    assert.equal(a.root.children[0],button);
    if(revoke)assert.deepEqual(a.root.children,[]);
    else assert.equal(button.tag,'button');
  }
});
