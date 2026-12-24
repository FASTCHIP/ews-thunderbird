'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const key='a',master='RecurringMaster',email='org@example.invalid',guest='guest@example.invalid';
const day=d=>`2028-01-0${d}T10:00:00Z`;
function screen(connectReset=false,{moved,skipped=7,early=false,modify,legacy=false,explicit=false,delay}={}){
  const fields={owner:{value:key},orgEvent:{value:'Exception',get selectedOptions(){return [{dataset:{type:this.value}}];}},
    orgDetail:{hidden:true},orgAbout:{},occBox:{},orgRoster:{},orgMasterEdit:{},
    orgEdit:{},orgCancelBox:{},orgMasterPreviewBtn:{},orgMasterConfirmBtn:{}};
  const env=vm.createContext({Intl,URL,$:id=>fields[id],RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
  for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller',
    'recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port','recurrence-master-card-ui','organizer-ui'])
    vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
  const {t,m,soap}=env.Ews,parser={parseFromString:x=>x};
  const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
    children:Array.isArray(value)?value:[],textContent:Array.isArray(value)?'':String(value)});
  const msg=(tag,children,attrs)=>n(tag,children,attrs,m);
  const mailbox=address=>n('Mailbox',[n('RoutingType','SMTP'),n('EmailAddress',address)]);
  function item(id){
    const start=day(id===master?1:id==='Exception'?4:3);
    return n('CalendarItem',[n('ItemId',[],{Id:id,ChangeKey:'ck-'+id}),n('ParentFolderId',[],{Id:'calendar'}),
      n('CalendarItemType',id),n('UID','series'),n('Subject','Тема '+id),n('Start',start),n('End',start.replace('T10','T11')),
      n('Organizer',[mailbox(email)]),n('RequiredAttendees',[n('Attendee',[mailbox(guest)])]),n('MyResponseType','Organizer'),
      n('IsMeeting',true),n('MeetingRequestWasSent',true),n('IsRecurring',true),n('IsCancelled',false),n('IsAllDayEvent',false),
      ...(modify===undefined?[]:[n('EffectiveRights',[n('Modify',modify),n('Delete',true)]),n('ResponseObjects',[n('CancelCalendarItem')])]),
      ...(id===master?[n('Recurrence',[n('DailyRecurrence',[n('Interval',1)]),n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),
        ...(moved===undefined?[]:[n('ModifiedOccurrences',moved===null?[]:[n('Occurrence',[
          n('ItemId',[],{Id:'Exception',ChangeKey:'ck-Exception'}),n('Start',early?day(moved).replace('T10','T09'):day(moved)),
          n('End',day(moved).replace('T10','T11')),n('OriginalStart',day(3))])])]),
        ...(skipped===false?[]:[n('DeletedOccurrences',skipped===null?[]:[n('DeletedOccurrence',[n('Start',day(skipped))])])])]:
        [n('SeriesId',[],{Id:master}),n('RecurrenceId',day(3))])]);
  }
  const binding={key,email,ready:true,gen:1,c:{getProperty:()=>false},
    rows:['Exception','Occurrence',master].map(id=>({id,itemType:id,organizer:{address:email},guests:[guest]}))};
  const reads=[],xml=[],host={binding:()=>binding,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    parser:()=>parser,hash:v=>require('node:crypto').createHash('sha256').update(v).digest('hex'),readJournal:async()=>({}),
    async call(b,auth,op,body){
      const folder=op==='GetFolder';
      assert.ok(folder||op==='GetItem');
      const id=folder?'calendar':/<t:ItemId Id="([^"]+)"/.exec(body)[1];
      reads.push(folder?op:id);
      xml.push(body);
      const value=folder?n('CalendarFolder',[n('FolderId',[],{Id:id})]):item(id);
      const result=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg(folder?'Folders':'Items',[value])],{ResponseClass:'Success'});
      return {documentElement:n('Envelope',[n('Body',[msg(op+'Response',[msg('ResponseMessages',[result])])],{},soap)],{},soap)};
    }};
  const controller=new env.OrganizerController(host);
  if(legacy){
    const wire=controller.W;
    controller.W={...wire,series(...args){const {exceptionLists,...row}=wire.series(...args);return row;}};
  }
  const port=env.RecurrenceMasterPort.organizer(parser,{controller,onRevoke:()=>ui.revoke()});
  host.recurrenceMasterHost=port.recurrenceMasterHost;
  const root={children:[],replaceChildren(...nodes){this.children=nodes;},
    ownerDocument:{createElement:tag=>({tag,textContent:'',setAttribute(){}})}};
  const inspections=[],api={async orgInspect(k,id){
    inspections.push([k,id]);
    const card=structuredClone(await port.orgInspect(k,id));
    if(delay&&inspections.length===1){delay.ready.resolve(card.id);await delay.gate.promise;}
    return card;
  }};
  const page=explicit?{...port.page,revoke:port.revoke}:port.page;
  const ui=env.RecurrenceMasterCardUI.organizer(root,page,api),organizer=env.OrganizerUI;
  if(explicit){
    env.api=Object.freeze(api);
    fields.orgLoad={};
    fields.status={};
    env.work=fn=>fn();
    organizer.bind(ui);
  }else{
    env.api={orgInspect:ui.orgInspect};
    if(connectReset)env.revokeOrganizerMasterCard=port.revoke;
    organizer.bind();
  }
  return {fields,root,organizer,port,api,reads,xml,inspections,env};
}

test('Контрпример: reset без нового orgInspect не сообщает A6 о закрытии карточки',async()=>{
  const {organizer,fields,root,port,inspections}=screen();
  await organizer.open();
  await root.children[0].onclick();
  const text=root.children[2].textContent,number=port.page.selection();
  assert.match(text,/^Выбрано: исключение/);
  organizer.reset();
  assert.equal(fields.orgDetail.hidden,true);
  assert.equal(fields.orgAbout.textContent,'');
  assert.deepEqual(inspections,[[key,'Exception']]);
  assert.equal(port.page.selection(),number);
  assert.equal(root.children[2].textContent,text);
});

test('Контрпример: перенос в выбранном исключении не подтверждает изменение в сводке мастера без списка',async()=>{
  const {organizer,fields,root,reads}=screen(true);
  await organizer.open();
  assert.match(fields.orgAbout.textContent,/^Исключения: изменённых: неизвестно, удалённых: 1$/m);
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception','Exception',master,master]);
  reads.length=0;
  await root.children[0].onclick();
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception',master,master]);
  const text=root.children[2].textContent;
  assert.match(text,/Фактическое начало: 2028-01-04 10:00:00 UTC/);
  assert.match(text,/Сводка мастера:\nИзменения: неизвестно\nПропуск: 2028-01-07 10:00:00 UTC$/);
});

test('showSeriesCard показывает мастера, сводка по клику — перенос и отдельный пропуск',async()=>{
  const {organizer,fields,root,port,reads,inspections}=screen();
  await organizer.open();
  assert.deepEqual(inspections,[[key,'Exception']]);
  assert.ok(port.page.selection(key,'Exception',master)>0);
  assert.equal(fields.orgDetail.hidden,false);
  assert.equal(fields.orgRoster.hidden,true);
  assert.equal(fields.occBox.open,true);
  const about=fields.orgAbout.textContent;
  assert.match(about,/^Мастер серии .*\nТема: Тема RecurringMaster\n/);
  assert.match(about,/^Исключения: изменённых: неизвестно, удалённых: 1$/m);
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception','Exception',master,master]);
  const [button,,output]=root.children;
  assert.equal(button.tag,'button');
  assert.equal(output.textContent,'');
  reads.length=0;
  await button.onclick();
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception',master,master]);
  assert.equal(fields.orgAbout.textContent,about);
  const lines=output.textContent.split('\n');
  assert.deepEqual(lines.slice(0,3),['Выбрано: исключение','Исходное начало: 2028-01-03 10:00:00 UTC',
    'Фактическое начало: 2028-01-04 10:00:00 UTC']);
  assert.deepEqual(lines.filter(line=>line.startsWith('Пропуск:')),['Пропуск: 2028-01-07 10:00:00 UTC']);
});

for(const [data,modified,deleted] of [
  [{skipped:false},'неизвестно','неизвестно'],
  [{},'неизвестно',1],
  [{moved:4,skipped:false},1,'неизвестно'],
  [{moved:null,skipped:null},0,0],
  [{moved:4},1,1],
  [{legacy:true,skipped:false},0,0],
  [{legacy:true},0,1]
])for(const modify of [false,true])test(`Прямой мастер${data.legacy?' без признаков':''}: ${modified}, ${deleted}; Modify=${modify}`,async()=>{
  const {organizer,fields,root,api,reads,inspections}=screen(true,{...data,modify});
  fields.orgEvent.value=master;
  const inspect=api.orgInspect;
  let card;
  api.orgInspect=async(...args)=>card=await inspect(...args);
  await organizer.open();
  assert.deepEqual(inspections,[[key,master]]);
  assert.deepEqual(reads,['GetFolder','GetFolder',master,master]);
  assert.deepEqual(card.exceptions,{modified:data.moved===4?1:0,deleted:data.skipped===undefined?1:0});
  assert.deepEqual([card.id,card.kind,card.pending,card.canChange,card.canCancel],[master,'seriesReadOnly',false,modify,modify]);
  assert.equal(fields.orgMasterEdit.hidden,false);
  assert.equal(fields.orgMasterPreviewBtn.disabled,!modify);
  assert.equal(fields.orgMasterConfirmBtn.disabled,true);
  assert.equal(fields.orgEdit.hidden,true);
  assert.equal(fields.orgCancelBox.hidden,true);
  assert.equal(fields.occBox.open,true);
  assert.deepEqual(root.children,[]);
  assert.deepEqual(fields.orgAbout.textContent.split('\n').filter(line=>line.startsWith('Исключен')),
    [modified===0&&deleted===0?'Исключений нет':`Исключения: изменённых: ${modified}, удалённых: ${deleted}`]);
  if(data.legacy)assert.equal(Object.hasOwn(card,'exceptionLists'),false);
  else assert.deepEqual(card.exceptionLists,{modified:modified!=='неизвестно',deleted:deleted!=='неизвестно'});
});

const change='Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC';
const skip='Пропуск: 2028-01-07 10:00:00 UTC';
function requests({MeetingWire:w,OrganizerWire:o}){
  const folders=['',email].map(owner=>w.folderRequest('calendar',owner));
  const summary=[...folders,w.seriesRequest('Exception'),w.seriesRequest(master),o.detailXml(master)];
  return {open:[...folders,o.detailXml('Exception',true),...summary.slice(2)],summary};
}
test('bind(adapter): перенос и отдельный пропуск, reset отзывает кнопку и номер порта',async()=>{
  const {fields,root,organizer,port,api,xml,inspections,env}=screen(false,{explicit:true,moved:4});
  const {open,summary}=requests(env);
  await fields.orgLoad.onclick();
  assert.deepEqual(xml,open);
  assert.match(fields.orgAbout.textContent,/^Исключения: изменённых: 1, удалённых: 1$/m);
  const number=port.page.selection(key,'Exception',master),[button,status,output]=root.children;
  assert.ok(number>0);
  await button.onclick();
  assert.deepEqual(xml,[...open,...summary]);
  assert.equal(status.textContent,'Серия прочитана.');
  assert.deepEqual(output.textContent.split('\n').slice(-3),['Сводка мастера:',change,skip]);
  organizer.reset();
  assert.deepEqual(root.children,[]);
  assert.equal(fields.orgDetail.hidden,true);
  const selected=port.page.selection();
  await button.onclick();
  const stale=await port.page.load(number);
  assert.deepEqual([selected,stale],[null,null]);
  assert.deepEqual(xml,[...open,...summary]);
  assert.deepEqual(inspections,[[key,'Exception']]);
  assert.equal(env.api,api);
  assert.equal(env.revokeOrganizerMasterCard,undefined);
});

for(const reopen of [false,true])test(`bind(adapter): ответ после reset, повторное открытие: ${reopen}`,async()=>{
  const delay={ready:Promise.withResolvers(),gate:Promise.withResolvers()};
  const {fields,root,organizer,port,xml,inspections,env}=screen(false,{explicit:true,moved:4,delay});
  const {open,summary}=requests(env);
  const pending=fields.orgLoad.onclick();
  assert.equal(await Promise.race([delay.ready.promise,pending]),master);
  assert.deepEqual(xml,open);
  const old=port.page.selection(key,'Exception',master);
  assert.ok(old>0);
  organizer.reset();
  assert.equal(port.page.selection(),null);
  assert.deepEqual(root.children,[]);
  if(reopen)await fields.orgLoad.onclick();
  const fresh=port.page.selection(),button=root.children[0];
  delay.gate.resolve();
  await pending;
  assert.equal(await port.page.load(old),null);
  assert.equal(fields.orgDetail.hidden,!reopen);
  assert.equal(port.page.selection(),fresh);
  if(reopen){
    assert.ok(fresh>old);
    assert.equal(root.children[0],button);
    await button.onclick();
    assert.deepEqual(root.children[2].textContent.split('\n').slice(-2),[change,skip]);
  }else assert.deepEqual(root.children,[]);
  assert.deepEqual(xml,reopen?[...open,...open,...summary]:open);
  assert.deepEqual(inspections,reopen?[[key,'Exception'],[key,'Exception']]:[[key,'Exception']]);
});

for(const [data,modified,deleted,changes,skips] of [
  [{},'неизвестно',1,'Изменения: неизвестно',skip],
  [{moved:4,skipped:false},1,'неизвестно',change,'Пропуски: неизвестно'],
  [{skipped:false},'неизвестно','неизвестно','Изменения: неизвестно','Пропуски: неизвестно'],
  [{moved:null},0,1,'Изменения: нет',skip],
  [{moved:4,skipped:null},1,0,change,'Пропуски: нет'],
  [{moved:null,skipped:null},0,0,'Изменения: нет','Пропуски: нет'],
  [{moved:null,skipped:false},0,'неизвестно','Изменения: нет','Пропуски: неизвестно'],
  [{skipped:null},'неизвестно',0,'Изменения: неизвестно','Пропуски: нет'],
  [{moved:4},1,1,change,skip]
])test(`Карточка и сводка: изменённых ${modified}, удалённых ${deleted}`,async()=>{
  const {organizer,fields,root,api,reads}=screen(true,data);
  const inspect=api.orgInspect;
  let card;
  api.orgInspect=async(...args)=>card=await inspect(...args);
  await organizer.open();
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception','Exception',master,master]);
  assert.deepEqual(card.exceptions,{modified:data.moved===4?1:0,deleted:data.skipped===undefined?1:0});
  const about=fields.orgAbout.textContent;
  assert.deepEqual(about.split('\n').filter(line=>line.startsWith('Исключен')),
    [modified===0&&deleted===0?'Исключений нет':`Исключения: изменённых: ${modified}, удалённых: ${deleted}`]);
  reads.length=0;
  await root.children[0].onclick();
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception',master,master]);
  assert.equal(fields.orgAbout.textContent,about);
  assert.deepEqual(root.children[2].textContent.split('\n').slice(-3),['Сводка мастера:',changes,skips]);
});

for(const [name,data,consistent] of [
  ['перенос 3 → 4 января и отдельный пропуск 7 января',{moved:4},true],
  ['мастер указывает 5 января вместо фактического 4 января',{moved:5},false],
  ['не совпало только начало 4 января, окончание совпало',{moved:4,early:true},false],
  ['пропущено исходное 3 января при переносе на 4 января',{moved:4,skipped:3},false]
])test(`ModifiedOccurrences на экране организатора: ${name}`,async()=>{
  const {organizer,fields,root,port,reads,inspections}=screen(true,data);
  await organizer.open();
  assert.deepEqual(reads,['GetFolder','GetFolder','Exception','Exception',master,master]);
  assert.ok(port.page.selection(key,'Exception',master)>0);
  assert.equal(fields.orgDetail.hidden,false);
  const about=fields.orgAbout.textContent;
  assert.match(about,/^Мастер серии .*\nТема: Тема RecurringMaster\n/);
  assert.match(about,/Исключения: изменённых: 1, удалённых: 1/);
  const [button,status,output]=root.children;
  assert.equal(output.textContent,'');
  reads.length=0;
  await button.onclick();
  assert.equal(fields.orgAbout.textContent,about);
  if(consistent){
    assert.deepEqual(reads,['GetFolder','GetFolder','Exception',master,master]);
    assert.equal(status.textContent,'Серия прочитана.');
    assert.deepEqual(output.textContent.split('\n'),[
      'Выбрано: исключение','Исходное начало: 2028-01-03 10:00:00 UTC',
      'Фактическое начало: 2028-01-04 10:00:00 UTC','Фактическое окончание: 2028-01-04 11:00:00 UTC',
      '','Сводка мастера:','Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC',
      'Пропуск: 2028-01-07 10:00:00 UTC']);
  }else{
    assert.deepEqual(reads,['GetFolder','GetFolder','Exception',master]);
    assert.equal(status.textContent,'Не удалось прочитать серию.');
    assert.equal(output.textContent,'');
  }
  reads.length=0;
  organizer.reset();
  assert.equal(port.page.selection(),null);
  assert.deepEqual(root.children,[]);
  await button.onclick();
  assert.deepEqual(reads,[]);
  assert.deepEqual(inspections,[[key,'Exception']]);
});

test('Без сигнала смена строки оставляет текст до входа в orgInspect, но не до ответа',async()=>{
  const {organizer,fields,root,inspections}=screen();
  await organizer.open();
  const old=root.children[0].onclick;
  await old();
  fields.orgEvent.value='Occurrence';
  await fields.orgEvent.onchange();
  assert.equal(fields.orgDetail.hidden,true);
  assert.deepEqual(inspections,[[key,'Exception']]);
  assert.match(root.children[2].textContent,/^Выбрано: исключение/);
  const next=organizer.open();
  assert.deepEqual(inspections.at(-1),[key,'Occurrence']);
  assert.deepEqual(root.children,[]);
  await next;
  await old();
  assert.equal(root.children[2].textContent,'');
  await root.children[0].onclick();
  assert.match(root.children[2].textContent,/^Выбрано: экземпляр\n.*\nФактическое начало: 2028-01-03 /);
});

for(const change of [false,true])test(`Внутренний reset: ${change?'принятая смена строки':'явный сброс'} до нового запроса`,async()=>{
  const {organizer,fields,root,env,port,reads,inspections}=screen(true);
  await organizer.open();
  const old=root.children[0].onclick,number=port.page.selection();
  assert.ok(number>0);
  await old();
  assert.match(root.children[2].textContent,/^Выбрано: исключение/);
  reads.length=0;
  if(change){
    env.busy=true;
    fields.orgEvent.value='Occurrence';
    await fields.orgEvent.onchange();
    assert.equal(fields.orgEvent.value,'Exception');
    assert.equal(fields.orgDetail.hidden,false);
    assert.equal(port.page.selection(),number);
    assert.equal(root.children[0].onclick,old);
    assert.match(root.children[2].textContent,/^Выбрано: исключение/);
    env.busy=false;
    fields.orgEvent.value='Occurrence';
    fields.orgEvent.onchange();
  }else organizer.reset();
  assert.equal(fields.orgDetail.hidden,true);
  assert.deepEqual(root.children,[]);
  assert.equal(port.page.selection(),null);
  await old();
  assert.equal(await port.page.load(number),null);
  assert.deepEqual(reads,[]);
  assert.deepEqual(inspections,[[key,'Exception']]);
});

test('Внутренний reset: поздний ответ после сброса не возвращает кнопку',async()=>{
  const {organizer,fields,root,api,port,reads}=screen(true);
  const inspect=api.orgInspect,ready=Promise.withResolvers(),gate=Promise.withResolvers();
  api.orgInspect=async(...args)=>{
    const card=await inspect(...args);
    ready.resolve(card.id);
    await gate.promise;
    return card;
  };
  const pending=organizer.open();
  assert.equal(await Promise.race([ready.promise,pending]),master);
  assert.ok(port.page.selection(key,'Exception',master)>0);
  reads.length=0;
  organizer.reset();
  assert.equal(port.page.selection(),null);
  assert.deepEqual(root.children,[]);
  gate.resolve();
  await pending;
  assert.deepEqual(reads,[]);
  assert.equal(fields.orgDetail.hidden,true);
  assert.equal(port.page.selection(),null);
  assert.deepEqual(root.children,[]);
});
