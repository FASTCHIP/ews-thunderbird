'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const owner='org@example.invalid',folder='calendar',guest='guest@example.invalid';
const master='RecurringMaster',types=['Exception','Occurrence',master,'Single'];
const xpiDir=process.env.EWS_SERIES_XPI_DIR;
const archive=xpiDir===undefined?null:loadArchive(xpiDir);
function loadArchive(dir){
  assert.ok(dir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
  const read=name=>fs.readFileSync(require('node:path').join(dir,name),'utf8');
  const api=read('api.js');
  function unique(anchor){
    const index=api.indexOf(anchor);
    assert.ok(index>=0&&index===api.lastIndexOf(anchor),`В api.js ожидается ровно один якорь: ${anchor}`);
    return index;
  }
  const start=unique('function makeEwsRuntime(URL){');
  const end=unique('return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};');
  assert.ok(start<end,'Неверный порядок якорей makeEwsRuntime');
  // Только в тестовой VM меняем возврат фабрики, не запуская код Thunderbird.
  const runtime=api.slice(start,end)+'return {RecurrenceMasterPort,MeetingWire,OrganizerController,Ews};\n}';
  const parent=new vm.Script(`(${runtime})(URL)`,{filename:'api.js'});
  const filename='recurrence-master-card-ui.js';
  const ui=new vm.Script(read(filename),{filename});
  return (env,connected)=>{
    Object.assign(env,parent.runInContext(env));
    if(connected)ui.runInContext(env);
  };
}
function fixture(connected=true){
  const env=vm.createContext({Intl,URL});
  if(archive)archive(env,connected);
  else for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller',
    ...(connected?['recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port','recurrence-master-card-ui']:[])])
    vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
  const {t,m,soap}=env.Ews,parser={parseFromString:x=>x};
  const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
    children:Array.isArray(value)?value:[],textContent:Array.isArray(value)?'':String(value)});
  const msg=(tag,children,attrs)=>n(tag,children,attrs,m);
  function response(op,box,item){
    const result=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg(box,[item])],{ResponseClass:'Success'});
    return {documentElement:n('Envelope',[n('Body',[msg(op+'Response',[msg('ResponseMessages',[result])])],{},soap)],{},soap)};
  }
  const mailbox=email=>n('Mailbox',[n('RoutingType','SMTP'),n('EmailAddress',email)]);
  const day=d=>`2028-01-0${d}T10:00:00Z`;
  function item(id,email){
    const start=day(id===master?1:id==='Exception'?4:3);
    return n('CalendarItem',[n('ItemId',[],{Id:id,ChangeKey:'ck-'+id}),n('ParentFolderId',[],{Id:folder}),
      n('CalendarItemType',id),n('UID','series'),n('Subject','Встреча'),n('Start',start),n('End',start.replace('T10','T11')),
      n('Organizer',[mailbox(email)]),n('RequiredAttendees',[n('Attendee',[mailbox(guest)])]),
      n('MyResponseType','Organizer'),n('IsMeeting',true),n('MeetingRequestWasSent',true),n('IsRecurring',id!=='Single'),
      n('IsCancelled',false),n('IsAllDayEvent',false),
      ...(id===master?[n('Recurrence',[n('DailyRecurrence',[n('Interval',1)]),n('NoEndRecurrence',[n('StartDate','2028-01-01')])])]:
        id==='Single'?[]:[n('SeriesId',[],{Id:master}),n('RecurrenceId',day(3))])]);
  }
  const calls=[],ports={},bindings={},rows=types.map(id=>({id,itemType:id,organizer:{address:owner},guests:[guest]}));
  const folders={a:[folder,folder],b:[folder,folder]},requests=[];
  const host={binding:key=>bindings[key],offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    parser:()=>parser,hash:v=>require('node:crypto').createHash('sha256').update(v).digest('hex'),readJournal:async()=>({}),
    async call(b,auth,op,body){
      requests.push([b.key,op,body]);
      if(op==='GetFolder'){
        calls.push(op);
        const Id=folders[b.key][body.includes(b.email)?1:0];
        return response(op,'Folders',n('CalendarFolder',[n('FolderId',[],{Id})]));
      }
      assert.equal(op,'GetItem');
      const id=/<t:ItemId Id="([^"]+)"/.exec(body)[1];
      calls.push((body.includes('calendar:RecurrenceId')?'series:':'detail:')+id);
      return response(op,'Items',item(id,b.email));
    }};
  const controllers={},views={},signals={a:[],b:[]};
  for(const key of ['a','b']){
    const email=key==='a'?owner:'other@example.invalid';
    bindings[key]={key,email,ready:true,gen:1,c:{getProperty:()=>false},
      rows:rows.map(row=>({...row,organizer:{address:email}}))};
    const context=Object.create(host),ctl=controllers[key]=new env.OrganizerController(context);
    if(!connected)continue;
    ports[key]=env.RecurrenceMasterPort.organizer(parser,{
      controller:ctl,
      onRevoke(...args){signals[key].push(args);views[key]?.revoke();}
    });
    context.recurrenceMasterHost=ports[key].recurrenceMasterHost;
  }
  function pageFor(key,beforeDelivery){
    const {page}=ports[key],loads=[],selections=[],writes=[];
    const root={children:[],replaceChildren(...nodes){this.children=nodes;},
      ownerDocument:{createElement(tag){
        let text='';
        return {tag,setAttribute(){},get textContent(){return text;},
          set textContent(value){if(tag==='pre')writes.push(value);text=value;}};
      }}};
    const ui=env.RecurrenceMasterCardUI.page(root,{
      async selection(...args){
        const number=structuredClone(await page.selection(...structuredClone(args)));
        selections.push([args,number]);
        return number;
      },
      async load(...args){
        const request=structuredClone(args);
        loads.push(request);
        const answer=structuredClone(await page.load(...request));
        if(beforeDelivery)await beforeDelivery(answer);
        return answer;
      }
    });
    views[key]=ui;
    return {root,loads,selections,writes,refresh:ui.refresh,async open(id,mailbox=key){
      const card=structuredClone(await controllers[key].orgInspect(mailbox,id));
      assert.equal(card.kind,'seriesReadOnly');
      assert.equal(card.id,master);
      await ui.refresh();
      const [button,,output]=root.children;
      assert.equal(button.tag,'button');
      assert.equal(output.textContent,'');
      return button.onclick;
    }};
  }
  return {calls,host,ports,bindings,controllers,folders,requests,wire:env.MeetingWire,pageFor,signals,
    inspect:(id,key='a')=>controllers[key].orgInspect(key,id)};
}
const reads=id=>[`series:${id}`,`series:${master}`,`detail:${master}`];
const checked=id=>['GetFolder','GetFolder',...reads(id)];
for(const mode of ['владелец','разные папки','новая папка'])test(`${mode}: тот же ключ и поколение до клика`,async()=>{
  const {host,pageFor,ports,signals,calls,bindings,folders,requests,wire}=fixture(),a=pageFor('a'),b=pageFor('b');
  const click=await a.open('Exception'),number=ports.a.page.selection();
  await (await b.open('Occurrence'))();
  const other=ports.b.page.selection(),before=bindings.a.gen;
  calls.length=requests.length=0;
  if(mode==='владелец')host.ownerStillMatches=b=>b.key!=='a';
  else folders.a=mode==='новая папка'?['changed','changed']:[folder,'changed'];
  await click();await click();
  assert.equal(await ports.a.page.load(number),null);
  assert.deepEqual(requests,mode==='владелец'?[]:['',owner].map(email=>['a','GetFolder',wire.folderRequest('calendar',email)]));
  assert.equal(bindings.a.key,'a');assert.equal(bindings.a.gen,before);
  assert.deepEqual(calls,mode==='владелец'?[]:['GetFolder','GetFolder']);
  assert.deepEqual(signals,{a:[[]],b:[]});
  assert.deepEqual(a.root.children,[]);
  assert.deepEqual(a.loads,[[number]]);
  assert.equal(ports.a.page.selection(),null);
  assert.equal(ports.b.page.selection(),other);
  checkDate(b.root,false);
});
function checkDate(root,moved){
  checkText(root.children[2].textContent,moved);
}
function checkText(text,moved){
  const [kind,original,actual]=text.split('\n');
  assert.equal(kind,moved?'Выбрано: исключение':'Выбрано: экземпляр');
  assert.equal(original,'Исходное начало: 2028-01-03 10:00:00 UTC');
  assert.equal(actual,`Фактическое начало: 2028-01-0${moved?4:3} 10:00:00 UTC`);
}
test('От orgInspect до клика: обычная и перенесённая даты в независимых контекстах',async()=>{
  const {pageFor,calls}=fixture(),a=pageFor('a'),b=pageFor('b');
  const ordinary=await a.open('Occurrence'),moved=await b.open('Exception');
  assert.deepEqual(calls,['Occurrence','Exception'].flatMap(id=>['GetFolder','GetFolder',`detail:${id}`,...reads(id)]));
  assert.deepEqual([a.loads,b.loads],[[],[]]);
  calls.length=0;
  await ordinary();
  checkDate(a.root,false);
  assert.equal(b.root.children[2].textContent,'');
  await moved();
  checkDate(b.root,true);
  checkDate(a.root,false);
  assert.deepEqual(calls,[...checked('Occurrence'),...checked('Exception')]);
});
test('Без прав изменения каждый клик заново подтверждает календарь через io',async()=>{
  const {host,inspect,ports,calls,bindings}=fixture(),{page}=ports.a;
  const card=await inspect('Exception'),number=page.selection();
  assert.equal(card.canChange,false);
  assert.equal(card.canCancel,false);
  const call=host.call,auths=[],used=[];
  host.credentials=async b=>{
    assert.equal(b,bindings.a);
    const auth={};auths.push(auth);return auth;
  };
  host.call=(b,auth,...args)=>{used.push(auth);return call(b,auth,...args);};
  for(const count of [1,2]){
    calls.length=used.length=0;
    assert.match(await page.load(number),/^Выбрано: исключение/);
    assert.equal(auths.length,count);
    assert.deepEqual(calls,checked('Exception'));
    assert.ok(used.every(auth=>auth===auths.at(-1)));
  }
});
test('Смена поколения на каждом ответе GetFolder прерывает чтение до серии',async()=>{
  for(const step of [1,2]){
    const {host,pageFor,bindings,calls,signals,ports}=fixture(),a=pageFor('a');
    const click=await a.open('Exception'),call=host.call;
    calls.length=0;
    host.call=async(...args)=>{
      const answer=await call(...args);
      if(calls.length===step)bindings.a.gen++;
      return answer;
    };
    await click();
    assert.deepEqual(calls,Array(step).fill('GetFolder'));
    assert.deepEqual(signals,{a:[[]],b:[]});
    assert.deepEqual(a.root.children,[]);
    assert.equal(ports.a.page.selection(),null);
  }
});
for(const changed of [true,false]){
  test(`Доставка готового текста исключения: ${changed?'смена поколения без сигнала':'выбор сохранён'}`,async()=>{
    const {pageFor,bindings,ports,signals,calls,requests}=fixture();
    let signal,release;
    const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    const a=pageFor('a',text=>{signal(text);return gate;}),b=pageFor('b');
    const click=await a.open('Exception'),number=ports.a.page.selection(),output=a.root.children[2];
    await (await b.open('Occurrence'))();
    const other=ports.b.page.selection(),ordinary=b.root.children[2].textContent;
    assert.ok(Number.isSafeInteger(number)&&Number.isSafeInteger(other));
    checkText(ordinary,false);
    calls.length=requests.length=0;
    const action=click();
    const text=await Promise.race([started,action.then(()=>assert.fail('Клик завершился до задержки доставки'))]);
    checkText(text,true);
    assert.deepEqual(calls,checked('Exception'));
    assert.deepEqual(requests.map(([key,op])=>[key,op]),
      ['GetFolder','GetFolder','GetItem','GetItem','GetItem'].map(op=>['a',op]));
    assert.deepEqual(a.selections,[[[],number]]);
    assert.deepEqual(a.writes,['']);
    // До возврата ответа не вызываем selection или recheck сами.
    if(changed)bindings.a.gen++;
    assert.deepEqual(signals,{a:[],b:[]});
    assert.equal(a.root.children[2],output);
    release();
    await action;
    const expected=changed?null:number;
    assert.deepEqual(a.selections,[[[],number],[[],expected]]);
    assert.deepEqual(signals,{a:changed?[[]]:[],b:[]});
    if(changed){
      assert.deepEqual(a.root.children,[]);
      await click();
      assert.equal(await ports.a.page.load(number),null);
    }else assert.equal(a.root.children[2],output);
    assert.deepEqual(a.writes,changed?['']:['',text]);
    assert.equal(output.textContent,changed?'':text);
    assert.equal(ports.a.page.selection(),expected);
    assert.equal(ports.b.page.selection(),other);
    assert.deepEqual(b.selections,[[[],other],[[],other]]);
    assert.deepEqual(b.writes,['',ordinary]);
    assert.equal(b.root.children[2].textContent,ordinary);
    assert.deepEqual([a.loads,b.loads],[[[number]],[[other]]]);
    assert.deepEqual(calls,checked('Exception'));
    assert.equal(requests.length,5);
  });
}
function pauseItem(host,step=1){
  const call=host.call;
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  host.call=async(...args)=>{
    if(args[2]!=='GetItem'||--step>0)return call(...args);
    host.call=call;
    const answer=await call(...args);
    signal(args[2]);
    await gate;
    return answer;
  };
  return {release,wait:action=>Promise.race([started,action.then(()=>assert.fail('Клик завершился до GetItem'))])};
}
for(const [change,invalidate] of [
  ['замена привязки',bindings=>{bindings.a={...bindings.a};}],
  ['смена ящика',bindings=>{bindings.a.email=guest;}],
  ['смена читателя контроллера',(_,controllers)=>{controllers.a.io=controllers.b.io.bind(controllers.b);}],
  ['потеря готовности',bindings=>{bindings.a.ready=false;}],
  ['очистка',bindings=>{bindings.a.clearing=true;}],
  ['удаление',bindings=>{bindings.a.dead=true;}],
  ['смена поколения',bindings=>{bindings.a.gen++;}]
])for(const late of [true,false]){
  test(`${change} ${late?'во время GetItem':'после показа'} отзывает только первую страницу`,async()=>{
    const {pageFor,host,bindings,controllers,calls,ports}=fixture(),a=pageFor('a'),b=pageFor('b');
    const click=await a.open('Exception'),other=await b.open('Occurrence');
    const output=a.root.children[2],number=ports.a.page.selection();
    calls.length=0;
    const pause=late?pauseItem(host):null,action=click();
    if(late)assert.equal(await pause.wait(action),'GetItem');
    else{
      await action;
      checkDate(a.root,true);
    }
    invalidate(bindings,controllers);
    if(late){
      pause.release();
      await action;
      assert.equal(output.textContent,'');
    }else assert.equal(ports.a.recheck(),false);
    assert.deepEqual(a.root.children,[]);
    assert.equal(ports.a.page.selection(),null);
    await click();
    assert.deepEqual(a.loads,[[number]]);
    assert.deepEqual(calls,late?['GetFolder','GetFolder','series:Exception']:checked('Exception'));
    calls.length=0;
    await b.refresh();
    await other();
    checkDate(b.root,false);
    assert.deepEqual(calls,checked('Occurrence'));
    assert.deepEqual(a.root.children,[]);
  });
}
test('Смена читателя на ответе мастера и orgDetail останавливает показ',async()=>{
  for(const step of [2,3]){
    const {host,controllers,pageFor,calls,signals}=fixture(),a=pageFor('a');
    const click=await a.open('Exception');
    calls.length=0;
    const pause=pauseItem(host,step),action=click();
    assert.equal(await pause.wait(action),'GetItem');
    controllers.a.io=controllers.b.io.bind(controllers.b);
    pause.release();await action;
    assert.deepEqual(calls,['GetFolder','GetFolder',...reads('Exception').slice(0,step)]);
    assert.deepEqual(signals.a,[[]]);
    assert.deepEqual(a.root.children,[]);
  }
});
test('А→Б→А: старый клик и ответ не относятся к новому выбору той же страницы',async()=>{
  const {pageFor,ports,host,calls,signals}=fixture(),a=pageFor('a'),b=pageFor('b');
  const {page}=ports.a;
  assert.deepEqual(Object.keys(page).sort(),['load','selection']);
  await (await b.open('Exception'))();
  const other=ports.b.page.selection(),firstClick=await a.open('Exception'),first=page.selection();
  await firstClick();
  checkDate(a.root,true);
  const switching=a.open('Occurrence','b');
  assert.deepEqual(a.root.children,[]);
  const secondClick=await switching,second=page.selection();
  await secondClick();
  checkDate(a.root,false);
  const pause=pauseItem(host),late=secondClick();
  assert.equal(await pause.wait(late),'GetItem');
  const lastClick=await a.open('Exception','a'),last=page.selection();
  assert.ok(Number.isSafeInteger(first)&&first<second&&second<last);
  await lastClick();
  checkDate(a.root,true);
  calls.length=0;
  pause.release();await late;
  await firstClick();await secondClick();
  assert.equal(await page.load(first),null);
  assert.equal(await page.load(second),null);
  assert.deepEqual(calls,[]);
  assert.deepEqual(a.loads,[[first],[second],[second],[last]]);
  assert.equal(page.selection(),last);
  assert.deepEqual(signals,{a:[[],[]],b:[]});
  assert.equal(ports.b.page.selection(),other);
  checkDate(a.root,true);
  checkDate(b.root,true);
});
for(const event of ['close','revoke'])test(`${event}: сигнал без данных очищает показанную сводку`,async()=>{
  const {pageFor,ports,signals,calls,inspect}=fixture(),a=pageFor('a'),b=pageFor('b');
  const click=await a.open('Exception'),number=ports.a.page.selection();
  await click();await (await b.open('Occurrence'))();
  checkDate(a.root,true);
  calls.length=0;
  ports.a[event]();
  assert.deepEqual(a.root.children,[]);
  assert.deepEqual(signals,{a:[[]],b:[]});
  await click();
  assert.equal(await ports.a.page.load(number),null);
  assert.deepEqual(a.loads,[[number]]);
  assert.deepEqual(calls,[]);
  await inspect('Exception');
  if(event==='close')assert.equal(ports.a.page.selection(),null);
  else assert.ok(ports.a.page.selection()>number);
  checkDate(b.root,false);
});
test('До клика владелец заново проверяет читателя, готовность и поколение',async()=>{
  for(const field of ['io','ready','gen']){
    const {pageFor,bindings,controllers,calls,signals}=fixture(),a=pageFor('a');
    const click=await a.open('Exception');
    calls.length=0;
    if(field==='io')controllers.a.io=controllers.b.io.bind(controllers.b);
    else bindings.a[field]={ready:false,gen:2}[field];
    await click();
    assert.deepEqual(calls,[]);
    assert.deepEqual(a.root.children,[]);
    assert.deepEqual(signals.a,[[]]);
  }
});
test('Исходный экземпляр доступен только порту; до клика нет дополнительных чтений',async()=>{
  const h=fixture(),plain=fixture(false),{page}=h.ports.a;
  for(const id of types){
    h.calls.length=plain.calls.length=0;
    const card=await h.inspect(id),baseline=await plain.inspect(id);
    assert.deepEqual(structuredClone(card),structuredClone(baseline));
    assert.equal(card.id,id==='Single'?id:master);
    const number=page.selection();
    assert.deepEqual(h.calls,plain.calls);
    if(id===master||id==='Single'){assert.equal(number,null);continue;}
    assert.ok(Number.isSafeInteger(number),id);
    const reads=[`series:${id}`,`series:${master}`,`detail:${master}`];
    assert.deepEqual(h.calls,['GetFolder','GetFolder',`detail:${id}`,...reads]);
    h.calls.length=0;
    assert.match(await page.load(number),id==='Exception'?/^Выбрано: исключение/:/^Выбрано: экземпляр/);
    assert.deepEqual(h.calls,['GetFolder','GetFolder',...reads]);
  }
});
test('Новый выбор сразу отзывает старый; поздний ответ не заменяет новый и не затрагивает другой контекст',async()=>{
  const {inspect,ports,host}=fixture(),{page}=ports.a;
  await inspect('Exception');
  const first=page.selection();
  assert.ok(Number.isSafeInteger(first));
  let resume;
  host.credentials=()=>new Promise(resolve=>{resume=resolve;});
  const late=inspect('Exception');
  assert.equal(page.selection(),null);
  host.credentials=async()=>null;
  await inspect('Occurrence');
  const next=page.selection();
  assert.ok(next>first);
  await inspect('Exception','b');
  const other=ports.b.page.selection();
  assert.ok(Number.isSafeInteger(other));
  resume();await late;
  assert.equal(page.selection(),next);
  assert.equal(await page.load(first),null);
  await assert.rejects(inspect('unknown'),{code:'NotOrganizer'});
  assert.equal(page.selection(),null);
  assert.equal(ports.b.page.selection(),other);
  await inspect('Single','b');
  assert.equal(ports.b.page.selection(),null);
});
