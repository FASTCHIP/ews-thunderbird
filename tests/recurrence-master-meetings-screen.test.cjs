'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {join}=require('node:path');
const xpiDir=process.env.EWS_SERIES_XPI_DIR;
if(xpiDir!==undefined)assert.ok(xpiDir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const read=name=>readFileSync(join(xpiDir??'xpi',name),'utf8');
const html=read('meetings.html');
const key='box',email='org@example.invalid',guest='guest@example.invalid';
const exception='Exception',master='RecurringMaster';
const day=d=>`2028-01-0${d}T10:00:00Z`;

function parentRuntime(slot,reader){
  const env=vm.createContext({Intl,URL});
  const modules=['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller',
    'organizer-controller','recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port'];
  if(xpiDir!==undefined||reader){
    const api=read('api.js');
    function unique(anchor){
      const index=api.indexOf(anchor);
      assert.ok(index>=0&&index===api.lastIndexOf(anchor),`В api.js ожидается ровно один якорь: ${anchor}`);
      return index;
    }
    const start=unique('function makeEwsRuntime(URL){');
    const end=unique('return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};');
    assert.ok(start<end,'Неверный порядок якорей makeEwsRuntime');
    // В VM выполняем только фабрику, без инициализации Thunderbird.
    let runtime=api.slice(start,end)+'return {Ews,RecurrenceMasterPort,MeetingWire,OrganizerWire,OrganizerController,OccurrenceController:ReaderMeetingController};\n}';
    if(xpiDir===undefined){
      const marker='/* @ews:static-helpers */',index=unique(marker);
      assert.ok(start<index&&index<end);
      const helpers=[...modules,'occurrence-controller'].map(name=>read(name+'.js')).join('\n;\n');
      runtime=runtime.replace(marker,()=>helpers);
    }
    return vm.runInContext(runtime+'\nmakeEwsRuntime(URL)',env,{filename:'api.js'});
  }
  for(const name of modules)
    vm.runInContext(read(name+'.js'),env,{filename:name+'.js'});
  if(slot)vm.runInContext(read('occurrence-controller.js'),env,{filename:'occurrence-controller.js'});
  return env;
}

// Отдельный родитель в памяти: настоящий порт и контроллер, только синтетические чтения.
function parentPort(onRevoke,delay,lists={}){
  const {slot=null,reader=null}=lists;
  const env=parentRuntime(slot,reader),confirm=slot?.confirm;
  const {t,m,soap}=env.Ews,parser={parseFromString:x=>x};
  const node=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
    children:Array.isArray(value)?value:[],textContent:Array.isArray(value)?'':String(value)});
  const msg=(tag,children,attrs)=>node(tag,children,attrs,m);
  const mailbox=address=>node('Mailbox',[node('RoutingType','SMTP'),node('EmailAddress',address)]);
  const itemId=id=>node('ItemId',[],{Id:id,ChangeKey:'ck-'+id});
  const times=(d,start=day(d))=>[node('Start',start),node('End',day(d).replace('T10','T11'))];
  function item(id,rid=day(3),fourth=false){
    const {modified=true,deleted=true}=lists;
    assert.ok(fourth?id==='Occurrence':[exception,master].includes(id));
    const series=id===master?[
      node('Recurrence',[node('DailyRecurrence',[node('Interval',1)]),node('NoEndRecurrence',[node('StartDate','2028-01-01')])]),
      ...(modified?[node('ModifiedOccurrences',[node('Occurrence',[itemId(exception),...times(4,reader?.start),node('OriginalStart',day(3))])])]:[]),
      ...(deleted?[node('DeletedOccurrences',[node('DeletedOccurrence',[node('Start',day(reader?.skip??7))])])]:[])
    ]:[node('SeriesId',[],{Id:master}),node('RecurrenceId',rid)];
    return node('CalendarItem',[itemId(id),node('ParentFolderId',[],{Id:'calendar'}),node('CalendarItemType',id),
      node('UID','series'),node('Subject','Тема '+id),...times(id===master?1:4),node('Organizer',[mailbox(email)]),
      node('RequiredAttendees',[node('Attendee',[mailbox(confirm?.address??guest)])]),node('MyResponseType','Organizer'),
      node('IsMeeting',true),node('MeetingRequestWasSent',true),node('IsRecurring',true),node('IsCancelled',false),
      node('IsAllDayEvent',false),...series]);
  }
  const items=[exception,master].map(id=>({id,itemType:id,title:'Тема '+id,start:day(id===master?1:4),
    organizer:{address:email},guests:[guest]}));
  const binding={key,email,ready:true,gen:1,c:{getProperty:()=>false},rows:items};
  const reads=[],inspections=[],xml=[];
  const {MeetingWire:w,OrganizerWire:o}=env;
  const folders=['',email].map(owner=>w.folderRequest('calendar',owner));
  const summary=[...folders,w.seriesRequest(exception),w.seriesRequest(master),o.detailXml(master)];
  const opening=[...folders,o.detailXml(exception,true),...summary.slice(2)];
  const direct=[...folders,o.detailXml(master,true),w.seriesRequest(master)];
  const host={binding:()=>binding,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    parser:()=>parser,hash:v=>require('node:crypto').createHash('sha256').update(v).digest('hex'),
    async readJournal(){if(slot)requests.push('readJournal');return {};},
    uuid:()=>require('node:crypto').randomUUID(),
    async saveJournal(){requests.push('saveJournal');assert.fail('Запись журнала при предпросмотре');},
    async call(b,auth,op,body){
      reads.push(op);
      xml.push(body);
      if(delay&&xml.length===opening.length+delay.step){
        delay.ready.resolve(op);
        await delay.gate.promise;
      }
      assert.ok(op==='GetFolder'||op==='GetItem');
      const folder=op==='GetFolder';
      let value;
      if(folder)value=node('CalendarFolder',[node('FolderId',[],{Id:'calendar'})]);
      else if(typeof slot?.canDelete==='boolean'&&body===o.detailXml(exception)){
        // Права есть только в детальной карточке экземпляра, не в ответах по индексу.
        value=item(exception);
        value.children.push(node('EffectiveRights',[node('Delete',slot.canDelete),node('Modify',true)]));
      }else if(slot&&body.includes('<t:OccurrenceItemId ')){
        // У четвёртого слота своё вхождение, хотя начало совпадает с переносом.
        if(body===w.occurrenceReadRequest(master,'ck-'+master,4))value=item('Occurrence',day(4),true);
        else{
          assert.equal(body,w.occurrenceReadRequest(master,'ck-'+master,3));
          value=item(exception,slot.rid);
        }
      }else value=item(/<t:ItemId Id="([^"]+)"/.exec(body)[1]);
      if(confirm&&(body===o.detailXml(exception)||body===o.detailXml(master))){
        value.children.push(node('EffectiveRights',[node('Modify',true)]));
        const id=value.children.find(n=>n.localName==='ItemId');
        const mailbox=value.children.find(n=>n.localName==='RequiredAttendees').children[0].children[0];
        confirm.details.push([id.getAttribute('Id'),id.getAttribute('ChangeKey'),
          mailbox.children.find(n=>n.localName==='EmailAddress').textContent]);
      }
      if(slot?.ambiguity&&xml.length===opening.length+slot.prefix.length&&body===w.seriesRequest(master)){
        const recurrence=value.children.find(n=>n.localName==='Recurrence');
        if(slot.ambiguity==='DailyRecurrence')recurrence.children.splice(1,0,node('DailyRecurrence',[node('Interval',2)]));
        if(slot.ambiguity==='NoEndRecurrence')recurrence.children.push(node('NoEndRecurrence',[node('StartDate','2028-01-02')]));
        if(slot.ambiguity==='Interval')recurrence.children.find(n=>n.localName==='DailyRecurrence').children.push(node('Interval',2));
        if(slot.ambiguity==='StartDate')recurrence.children.find(n=>n.localName==='NoEndRecurrence').children.push(node('StartDate','2028-01-02'));
        if(slot.ambiguity==='ModifiedOccurrences'||slot.ambiguity==='DeletedOccurrences')value.children.push(node(slot.ambiguity));
        if(slot.ambiguity==='StartTimeZone')value.children.push(node('StartTimeZone',[],{Id:'UTC'}),
          node('StartTimeZone',[],{Id:'W. Europe Standard Time'}));
      }
      if(slot&&!folder)slot.items.push(Object.fromEntries(value.children.map(n=>[n.localName,n.getAttribute('Id')??n.textContent])));
      const result=msg(op+'ResponseMessage',[msg('ResponseCode','NoError'),msg(folder?'Folders':'Items',[value])],{ResponseClass:'Success'});
      return {documentElement:node('Envelope',[node('Body',[msg(op+'Response',[msg('ResponseMessages',[result])])],{},soap)],{},soap)};
    }};
  const controller=slot||reader?new env.OccurrenceController(host):new env.OrganizerController(host);
  if(reader)assert.equal(controller.constructor.name,'ReaderMeetingController');
  const port=env.RecurrenceMasterPort.organizer(parser,{controller,onRevoke});
  host.recurrenceMasterHost=port.recurrenceMasterHost;
  async function orgInspect(k,id){
    inspections.push([k,id]);
    const card=structuredClone(await port.orgInspect(k,id));
    if(reader)reader.card=structuredClone(card);
    return card;
  }
  const requests=[];
  const preview=method=>async(...args)=>{
    requests.push([method,...structuredClone(args)]);
    try{
      const view=await controller[method](...args);
      slot.view=structuredClone(view);
      return structuredClone(view);
    }
    catch(e){slot.error=e.code;throw e;}
  };
  const api=Object.freeze({
    async inspect(){requests.push('inspect');return {calendars:[{key,mail:email}]};},
    async orgList(k){requests.push(['orgList',k]);return {items:structuredClone(items),pending:[]};},
    ...(slot?{
      async refresh(k){requests.push(['refresh',k]);},
      async meetConfirm(token){
        if(!confirm){requests.push('meetConfirm');assert.fail('Подтверждение при предпросмотре');}
        requests.push(['meetConfirm',token]);
        try{return structuredClone(await controller.confirm(token));}
        catch(e){confirm.error=e.code;throw e;}
      },
      occPreview:preview('occPreview'),
      occCancelPreview:preview('occCancelPreview')
    }:{}),orgInspect});
  if(slot){
    slot.previews=controller.previews;
    slot.third=w.occurrenceReadRequest(master,'ck-'+master,3);
    slot.fourth=w.occurrenceReadRequest(master,'ck-'+master,4);
    slot.prefix=[...folders,w.seriesRequest(exception),w.seriesRequest(master)];
    slot.recheck=[...folders,w.seriesRequest(master)];
    slot.details=[w.seriesRequest(exception),o.detailXml(exception)];
    slot.masterDetail=o.detailXml(master);
  }
  return {api,orgInspect,inspections,reads,requests,port,xml,opening,summary,direct};
}

// Дерево из разметки страницы, включая узлы без id и добавленные после bind кнопки.
function pageDocument(){
  const ids=new Map();
  const document={getElementById:id=>ids.get(id)??null,createElement:element};
  function element(tag,attrs=new Map()){
    const el={tag,id:attrs.get('id'),ownerDocument:document,children:[],dataset:{},textContent:'',
      value:attrs.get('value')??'',hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),checked:attrs.has('checked'),
      get selectedOptions(){return this.children.filter(o=>o.value===this.value);},
      appendChild(child){this.append(child);return child;},
      contains(node){return node===this||this.children.some(child=>child.contains(node));},
      addEventListener(type,fn){(this.listeners??={})[type]??=[];this.listeners[type].push(fn);},
      append(...nodes){for(const child of nodes){
        if(child.parentElement){const list=child.parentElement.children;list.splice(list.indexOf(child),1);}
        child.parentElement=this;this.children.push(child);
      }},
      replaceChildren(...nodes){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...nodes);},
      querySelectorAll(selector){return this.children.flatMap(child=>[
        ...(child.tag===selector?[child]:[]),...child.querySelectorAll(selector)]);},
      getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,String(v)),removeAttribute:k=>attrs.delete(k)};
    if(el.id)ids.set(el.id,el);
    return el;
  }
  const root=element('document'),stack=[root];
  for(const [,close,tag,raw] of html.replace(/<!--[\s\S]*?-->/g,'').matchAll(/<(\/?)([\w-]+)\b([^<>]*)>/g)){
    if(close){while(stack.length>1&&stack.pop().tag!==tag){}continue;}
    const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
    const el=element(tag,attrs);
    stack.at(-1).append(el);
    if(!['input','meta','link','br','hr','img','wbr'].includes(tag)&&!raw.endsWith('/'))stack.push(el);
  }
  document.querySelectorAll=selector=>selector==='#controls input,#controls select,#controls textarea'?
    ['input','select','textarea'].flatMap(tag=>ids.get('controls').querySelectorAll(tag)):root.querySelectorAll(selector);
  return document;
}
const scripts=pageDocument().querySelectorAll('script').map(tag=>tag.getAttribute('src'));
test('meetings.html: один скрипт карточки перед organizer-ui.js',()=>{
  const card='recurrence-master-card-ui.js';
  assert.equal(scripts.filter(src=>src===card).length,1,card);
  assert.ok(scripts.indexOf(card)<scripts.indexOf('organizer-ui.js'));
  assert.ok(scripts.indexOf('organizer-ui.js')<scripts.indexOf('meetings.js'));
});
const buttons=root=>root.querySelectorAll('button').filter(b=>b.textContent==='Показать сводку серии');
async function meetings(mount,delay,lists,adapt=api=>api){
  const document=pageDocument(),$=document.getElementById,detail=$('orgDetail');
  let adapter;
  const parent=parentPort(()=>adapter?.revoke(),delay,lists);
  const {port,orgInspect}=parent,api=adapt(parent.api);
  const window=new EventTarget();
  document.defaultView=window;
  const env=vm.createContext({window,document,browser:{ewsReader:api},location:{hash:''},Intl,URL});
  assert.ok(scripts.includes('organizer-ui.js')&&scripts.includes('meetings.js'));
  for(const filename of scripts){
    assert.match(filename,/^[\w.-]+\.js$/);
    let source=read(filename);
    if(mount&&filename==='meetings.js'){
      // Только в этой VM передаём адаптер в штатный bind.
      env.mountTestCard=()=>{
        const root=document.createElement('div');
        detail.append(root);
        adapter=env.RecurrenceMasterCardUI.organizer(root,{...port.page,revoke:port.revoke},api);
        return adapter;
      };
      assert.equal(source.split('OrganizerUI.bind();').length,2);
      source=source.replace('OrganizerUI.bind();','OrganizerUI.bind(mountTestCard());');
    }
    vm.runInContext(source,env,{filename});
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('status').textContent,'');
  assert.equal($('owner').value,key);
  await $('tabOrg').onclick();
  const select=$('orgEvent');
  assert.deepEqual(select.children.map(o=>o.value),[exception,master],$('status').textContent);
  async function openRow(id){
    select.value=id;
    await select.onchange();
    assert.equal(select.selectedOptions[0].dataset.type,id);
    assert.equal(detail.hidden,true);
    assert.equal($('orgLoad').disabled,false);
    await $('orgLoad').onclick();
    assert.equal($('orgPanel').hidden,false);
    assert.ok($('orgPanel').contains(detail));
    assert.equal(detail.hidden,false,$('status').textContent);
    assert.match($('orgAbout').textContent,/^Мастер серии .*\nТема: Тема RecurringMaster\n/);
    assert.equal(vm.runInContext('api.orgInspect',env),orgInspect);
  }
  return {...parent,api,window,document,detail,select,openRow};
}
async function openException(mount,delay,adapt){
  const page=await meetings(mount,delay,undefined,adapt);
  await page.openRow(exception);
  const {document:{getElementById:$},inspections,reads}=page;
  assert.match($('orgAbout').textContent,/^Исключения: изменённых: 1, удалённых: 1$/m);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.deepEqual(reads,['GetFolder','GetFolder','GetItem','GetItem','GetItem','GetItem']);
  assert.deepEqual(page.xml,page.opening);
  return page;
}

test('Штатная meetings.html открывает исключение, но не подключает кнопку сводки',async()=>{
  const {document,window,port,xml,opening,summary}=await openException(false);
  const number=port.page.selection(key,exception,master);
  assert.ok(number>0);
  assert.deepEqual(buttons(document),[]);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(port.page.selection(),number);
  assert.match(await port.page.load(number),/^Выбрано: исключение\n/);
  assert.deepEqual(xml,[...opening,...summary]);
  assert.deepEqual(buttons(document),[]);
});

for(const [reason,conflict,control] of [
  ['разные Start при одном OriginalStart',{start:'2028-01-04T10:30:00Z'},{start:day(4)}],
  ['пропуск на исходной дате или на дате назначения',{skip:3},{skip:4}]
])test(`Штатная meetings.html → ReaderMeetingController: ${reason}`,async()=>{
  const pair='Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC';
  async function inspect(reader){
    const {openRow,select,document,xml,opening,inspections}=await meetings(false,null,{reader});
    await openRow(exception);
    assert.equal(select.selectedOptions[0].dataset.start,day(4));
    assert.deepEqual(buttons(document),[]);
    assert.deepEqual(inspections,[[key,exception]]);
    assert.deepEqual(xml,opening);
    const {kind,id,exceptionSummaryUtc}=reader.card;
    assert.deepEqual([kind,id],['seriesReadOnly',master]);
    return [exceptionSummaryUtc??'',document.getElementById('orgAbout').textContent];
  }
  const rejected=await inspect(conflict),accepted=await inspect(control);
  for(const text of rejected)assert.doesNotMatch(text,/→/);
  // Отсутствие сводки во всех ответах не доказывает отказ при конфликте.
  for(const [i,text] of accepted.entries())assert.deepEqual(text.split('\n').filter(line=>line.includes('→')),
    [pair],i===0?'Положительный контроль: exceptionSummaryUtc':'Положительный контроль: orgAbout');
});

test('Штатная meetings.html → ReaderMeetingController: от Exception к мастеру без списков исключений',async()=>{
  const reader={},lists={reader};
  const {document,detail,select,openRow,inspections,xml,opening,direct}=await meetings(false,null,lists);
  const $=document.getElementById,about=$('orgAbout');
  function checkSummary(known,lines){
    assert.equal(detail.hidden,false,$('status').textContent);
    assert.ok(detail.contains(about));
    for(let n=about;n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
    assert.deepEqual(buttons(document),[]);
    const {kind,id,exceptionLists,exceptionSummaryUtc}=reader.card;
    assert.deepEqual([kind,id],['seriesReadOnly',master]);
    assert.deepEqual(exceptionLists,{modified:known,deleted:known});
    assert.equal(exceptionSummaryUtc,lines.join('\n'));
    const count=known?'1':'неизвестно';
    assert.deepEqual(about.textContent.split('\n').filter(s=>/^(Исключен|Время исключений|Изменени|Пропуск)/.test(s)),[
      `Исключения: изменённых: ${count}, удалённых: ${count}`,'Время исключений (UTC):',...lines]);
  }
  await openRow(exception);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.deepEqual(xml,opening);
  checkSummary(true,['Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC','Пропуск: 2028-01-07 10:00:00 UTC']);

  lists.modified=false;
  lists.deleted=false;
  select.value=master;
  await select.onchange();
  assert.equal(detail.hidden,true);
  assert.equal(about.textContent,'');
  assert.equal($('orgLoad').disabled,false);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.deepEqual(xml,opening);

  await $('orgLoad').onclick();
  assert.deepEqual(inspections,[[key,exception],[key,master]]);
  assert.deepEqual(xml,[...opening,...direct]);
  assert.match(about.textContent,/^Мастер серии .*\nТема: Тема RecurringMaster\n/);
  checkSummary(false,['Изменения: неизвестно','Пропуски: неизвестно']);
  assert.deepEqual(reader.card.exceptionLines,[]);
  assert.doesNotMatch(about.textContent,/→|2028-01-0[347]|Изменённые экземпляры:|Отменённые экземпляры:/);
});

test('Только тестовый bind(adapter): сводка из orgDetail и отзыв при смене строки',async()=>{
  const {detail,select,port,reads,requests,inspections,api,orgInspect}=await openException(true);
  const number=port.page.selection(key,exception,master);
  assert.ok(Number.isSafeInteger(number)&&number>0);
  assert.equal(port.page.selection(key,master,exception),null);
  const found=buttons(detail);
  assert.equal(found.length,1);
  const [button]=found;
  assert.equal(button.disabled,false);
  const root=button.parentElement;
  assert.equal(root.querySelectorAll('pre')[0].textContent,'');
  await button.onclick();
  assert.equal(root.children[1].textContent,'Серия прочитана.');
  const lines=root.querySelectorAll('pre')[0].textContent.split('\n');
  assert.equal(lines[0],'Выбрано: исключение');
  assert.deepEqual(lines.slice(-3),['Сводка мастера:',
    'Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC','Пропуск: 2028-01-07 10:00:00 UTC']);
  assert.deepEqual(reads.slice(6),['GetFolder','GetFolder','GetItem','GetItem','GetItem']);
  assert.equal(port.page.selection(),number);
  const before=reads.slice(),beforeRequests=requests.slice();
  select.value=master;
  await select.onchange();
  assert.equal(detail.hidden,true);
  assert.deepEqual(buttons(detail),[]);
  assert.equal(root.children.length,0);
  assert.equal(port.page.selection(),null);
  assert.equal(await port.page.load(number),null);
  await button.onclick();
  assert.deepEqual(reads,before);
  assert.deepEqual(requests,beforeRequests);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.equal(api.orgInspect,orgInspect);
});

for(const step of [0,1,3])test(`bind(adapter): pagehide ${step?'во время запроса №'+step:'после показа сводки'}`,async()=>{
  const delay=step?{step,ready:Promise.withResolvers(),gate:Promise.withResolvers()}:null;
  const {window,document,detail,port,xml,opening,summary,requests,inspections,api,orgInspect}=await openException(true,delay);
  const number=port.page.selection(key,exception,master),before=requests.slice();
  assert.ok(Number.isSafeInteger(number)&&number>0);
  const [button]=buttons(detail),root=button.parentElement,[,status,output]=root.children;
  const pending=button.onclick();
  if(delay){
    assert.equal(await Promise.race([delay.ready.promise,pending]),step===1?'GetFolder':'GetItem');
    assert.equal(status.textContent,'Чтение серии…');
    assert.equal(output.textContent,'');
  }else{
    await pending;
    assert.equal(status.textContent,'Серия прочитана.');
    assert.match(output.textContent,/^Выбрано: исключение\n/);
  }
  const prefix=[...opening,...summary.slice(0,step||summary.length)];
  assert.deepEqual(xml,prefix);
  assert.equal(port.page.selection(),number);
  window.dispatchEvent(new Event('pagehide'));
  const selected=port.page.selection(),remaining=root.children.length;
  delay?.gate.resolve();
  await pending;
  const stale=await port.page.load(number);
  await button.onclick();
  assert.deepEqual([selected,stale],[null,null]);
  assert.equal(remaining,0);
  assert.equal(port.page.selection(key,exception,master),null);
  assert.deepEqual(buttons(document),[]);
  assert.equal(root.children.length,0);
  if(delay){
    assert.equal(output.textContent,'');
    assert.equal(status.textContent,'Чтение серии…');
  }
  assert.deepEqual(xml,prefix);
  assert.deepEqual(requests,before);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.equal(api.orgInspect,orgInspect);
});

const masterReads=['GetFolder','GetFolder','GetItem','GetItem'];
test('Одна серия: через Exception шесть чтений и номер, напрямую четыре без кнопки и номера',async()=>{
  const {document,port,openRow,xml,opening,direct,reads,inspections,requests}=await openException(true);
  const number=port.page.selection(key,exception,master),[button]=buttons(document);
  assert.ok(number>0&&button&&!button.disabled);
  const before=reads.slice(),calls=requests.slice();
  await openRow(master);
  assert.deepEqual(buttons(document),[]);
  assert.equal(port.page.selection(),null);
  assert.equal(await port.page.load(number),null);
  await button.onclick();
  assert.deepEqual(buttons(document),[]);
  assert.deepEqual(inspections,[[key,exception],[key,master]]);
  assert.deepEqual(reads,[...before,...masterReads]);
  assert.deepEqual(xml,[...opening,...direct]);
  assert.deepEqual(requests,calls);
});

for(const id of [exception,master])test(`Штатная форма: видимые действия и отдельные аудитории — ${id}`,async()=>{
  const {document,openRow,port,inspections,reads,xml,opening,direct}=await meetings(false);
  await openRow(id);
  const $=document.getElementById,panel=$('orgPanel');
  function visible(el){
    assert.ok(panel.contains(el));
    for(let n=el;n;n=n.parentElement)if(n.hidden||n.tag==='details'&&!n.open)return false;
    return true;
  }
  assert.deepEqual(panel.querySelectorAll('button').filter(visible).map(b=>[b.id,b.disabled]),[
    ['orgLoad',false],['orgRefresh',false],['orgMasterRosterPreviewBtn',true],
    ['orgMasterClearLocationBtn',true],['orgMasterPreviewBtn',true],['occPreview',false],['occCancelPreview',false]
  ]);
  for(const name of ['orgRoster','orgEdit','orgCancelBox','orgMasterConfirmBtn'])assert.equal($(name).hidden,true,name);
  assert.equal($('occBox').open,true);
  assert.match($('orgAbout').textContent,/^Мастер серии — только чтение\n/);
  assert.ok($('orgAbout').textContent.includes('Известные адреса: '+guest));
  assert.match($('orgWarning').textContent,/Это не список рассылки/);
  for(const [section,name] of [['orgMasterEdit','orgMasterAudience'],['occBox','occAudience']]){
    const audience=$(name);
    assert.ok($(section).contains(audience)&&visible(audience));
    assert.equal(audience.value,'');
    assert.deepEqual(audience.children.map(o=>o.value),['','SendToNone','SendToAllAndSaveCopy']);
  }
  const notify=panel.querySelectorAll('input').find(n=>n.id==='orgMasterRosterNotifyAll');
  assert.ok(visible(notify)&&!notify.checked);
  $('occAudience').value='SendToNone';
  assert.equal($('orgMasterAudience').value,'');
  $('orgMasterAudience').value='SendToAllAndSaveCopy';
  assert.equal($('occAudience').value,'SendToNone');
  assert.equal(notify.checked,false);
  assert.deepEqual(buttons(document),[]);
  assert.equal(port.page.selection()!==null,id===exception);
  assert.deepEqual(inspections,[[key,id]]);
  assert.deepEqual(reads,id===master?masterReads:[...masterReads,'GetItem','GetItem']);
  assert.deepEqual(xml,id===master?direct:opening);
});

for(const scenario of ['до границы API','изменилось начало','сменилась строка'])
test(`Штатная форма: отмена перенесённого Exception — ${scenario}`,async()=>{
  const calls=[];
  let checking=false;
  const {document:{getElementById:$},select,xml,opening,inspections}=await openException(false,null,api=>Object.freeze({
    ...api,
    async refresh(...args){calls.push(['refresh',...args]);},
    async orgList(...args){
      if(checking)calls.push(['orgList',...args]);
      const list=await api.orgList(...args);
      if(checking&&scenario==='изменилось начало')list.items.find(x=>x.id===exception).start=day(3);
      if(checking&&scenario==='сменилась строка')select.value=master;
      return list;
    },
    async occCancelPreview(...args){
      // Фиксируем только запрос формы, без разрешения слота и выдачи токена.
      calls.push(['occCancelPreview',...structuredClone(args)]);
      throw Error('Остановка на границе API.');
    }
  }));
  checking=true;
  const button=$('occCancelPreview'),message=$('occMessage');
  assert.equal(select.value,exception);
  assert.equal(select.selectedOptions[0].dataset.start,day(4));
  $('occDate').value='2028-01-03';
  $('orgMasterAudience').value='SendToAllAndSaveCopy';
  assert.equal($('occAudience').value,'');
  assert.equal(button.disabled,false);
  await button.onclick();
  assert.equal(message.textContent,'Явно выберите, кому сообщать об изменении экземпляра.');
  assert.deepEqual(calls,[]);
  assert.equal($('review').hidden,true);

  $('occAudience').value='SendToNone';
  assert.equal($('orgMasterAudience').value,'SendToAllAndSaveCopy');
  assert.equal(button.disabled,false);
  await button.onclick();
  const expected=[['refresh',key],['orgList',key]];
  if(scenario==='до границы API'){
    expected.push(['occCancelPreview',key,exception,{scope:'occurrence',date:'2028-01-03',audience:'SendToNone'}]);
    assert.equal(message.textContent,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. Остановка на границе API.');
  }else{
    assert.equal(message.textContent,'Не удалось сопоставить экземпляр со строкой списка. Проверьте выбранную встречу и исходную дату экземпляра. Ничего не отправлено.');
  }
  assert.deepEqual(calls,expected);
  assert.equal($('review').hidden,true);
  assert.deepEqual(inspections,[[key,exception]]);
  assert.deepEqual(xml,opening);
});

for(const [index,rid,error] of [[3,day(4),'SlotChanged'],[3,day(3),'OrganizerRights'],[4,day(4),'SlotChanged']])
test(`Клик отмены → OccurrenceController: индекс ${index}, RecurrenceId ${rid} — ${error}`,async()=>{
  const slot={rid,items:[]};
  const {document:{getElementById:$},select,openRow,requests,xml,opening,reads}=await meetings(false,null,{slot});
  await openRow(exception);
  assert.deepEqual(xml,opening);
  assert.equal(select.selectedOptions[0].dataset.start,day(4));
  slot.items.length=0;
  const before=requests.length,date=day(index).slice(0,10);
  $('occDate').value=date;
  $('orgMasterAudience').value='SendToAllAndSaveCopy';
  $('occAudience').value='SendToNone';
  assert.equal($('occCancelPreview').disabled,false);
  await $('occCancelPreview').onclick();
  assert.deepEqual(requests.slice(before),[['refresh',key],['orgList',key],
    ['occCancelPreview',key,exception,{scope:'occurrence',date,audience:'SendToNone'}]]);
  const message=$('occMessage').textContent;
  assert.equal(slot.error,error,message);
  const indexed=xml[opening.length+slot.prefix.length];
  assert.ok(indexed.includes(`<m:ItemIds><t:OccurrenceItemId RecurringMasterId="RecurringMaster" ChangeKey="ck-RecurringMaster" InstanceIndex="${index}"/></m:ItemIds>`));
  assert.ok(indexed.includes('FieldURI="calendar:RecurrenceId"'));
  const rights=error==='OrganizerRights';
  assert.deepEqual(xml,[...opening,...slot.prefix,indexed,...(rights?[...slot.recheck,indexed,...slot.details]:[])]);
  assert.deepEqual(reads.slice(opening.length),[...masterReads,'GetItem',...(rights?[...masterReads,'GetItem','GetItem']:[])]);
  const selected=[exception,master,day(3),day(4)],series=[master,undefined,undefined,day(1)];
  assert.deepEqual(slot.items.map(n=>[n.ItemId,n.SeriesId,n.RecurrenceId,n.Start]),[
    selected,series,[index===3?exception:'Occurrence',master,rid,day(4)],...(rights?[series,selected,selected,selected]:[])]);
  if(rights)assert.equal(Object.hasOwn(slot.items.at(-1),'EffectiveRights'),false);
  assert.equal(slot.previews.size,0);
  assert.equal($('review').hidden,true);
  assert.equal($('reviewText').textContent,'');
  assert.equal($('occBox').open,true);
  for(let n=$('occMessage');n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
  assert.equal(message,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+error);
});

for(const canDelete of [false,true])
test(`Отмена перенесённого Exception: Modify=true, Delete=${canDelete} — ${canDelete?'сводка без подтверждения':'OrganizerRights'}`,async()=>{
  const slot={rid:day(3),items:[],canDelete};
  const {document:{getElementById:$},select,openRow,requests,xml,opening,reads}=await meetings(false,null,{slot});
  await openRow(exception);
  assert.deepEqual(xml,opening);
  assert.equal(select.selectedOptions[0].dataset.start,day(4));
  assert.equal($('review').hidden,true);
  const before=requests.length;
  $('occDate').value='2028-01-03';
  $('orgMasterAudience').value='SendToAllAndSaveCopy';
  $('occAudience').value='SendToNone';
  assert.equal($('occCancelPreview').disabled,false);
  await $('occCancelPreview').onclick();
  assert.equal($('orgMasterAudience').value,'SendToAllAndSaveCopy');
  assert.deepEqual(requests.slice(before),[['refresh',key],['orgList',key],
    ['occCancelPreview',key,exception,{scope:'occurrence',date:'2028-01-03',audience:'SendToNone'}]]);
  assert.match(slot.third,/<t:OccurrenceItemId RecurringMasterId="RecurringMaster" ChangeKey="ck-RecurringMaster" InstanceIndex="3"\/>/);
  assert.deepEqual(xml,[...opening,...slot.prefix,slot.third,...slot.recheck,slot.third,...slot.details]);
  assert.deepEqual(reads.slice(opening.length),[...masterReads,'GetItem',...masterReads,'GetItem','GetItem']);
  assert.deepEqual(slot.items.filter(n=>Object.hasOwn(n,'EffectiveRights')),[slot.items.at(-1)]);
  const detail=slot.items.at(-1);
  assert.deepEqual([detail.ItemId,detail.RecurrenceId,detail.Start],[exception,day(3),day(4)]);
  const text=$('reviewText'),message=$('occMessage').textContent;
  if(!canDelete){
    assert.equal(slot.error,'OrganizerRights',message);
    assert.match(message,/OrganizerRights$/);
    assert.equal(slot.previews.size,0);
    assert.equal($('review').hidden,true);
    assert.equal(text.textContent,'');
    return;
  }
  assert.ok(slot.view,message);
  const {token,kind,index,date,old,audience,notify,recipients}=slot.view;
  assert.deepEqual([kind,index,date,old.start,audience,notify,recipients],
    ['occCancel',3,'2028-01-03',new Date(day(4)).toISOString(),'SendToNone',false,[]]);
  assert.equal(slot.previews.size,1);
  const intent=slot.previews.get(token);
  assert.deepEqual([intent.id,intent.occId,intent.index,intent.recurrenceId,intent.audience],
    [master,exception,3,day(3),'SendToNone']);
  assert.equal($('controls').hidden,true);
  assert.ok($('review').contains(text));
  for(let n=text;n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
  assert.match(text.textContent,/^Отмена только этого экземпляра серии\n/);
  assert.match(text.textContent,/^Экземпляр: 2028-01-03 \(номер 3 в серии\)$/m);
  assert.ok(text.textContent.includes('Время: '+new Date(day(4)).toLocaleString()));
  assert.match(text.textContent,/^Письма: не отправляются \(явно выбрано «никому»\)\.$/m);
  assert.equal($('send').textContent,'Отменить этот экземпляр');
});

test('Отмена перенесённого Exception: выход через cancel, возврат фокуса и новая сводка для всех',async()=>{
  const slot={rid:day(3),items:[],canDelete:true};
  const {document,select,openRow,requests,xml,opening,reads,inspections}=await meetings(false,null,{slot});
  const $=document.getElementById,button=$('occCancelPreview'),cancel=$('cancel'),review=$('review');
  for(const el of [button,cancel])el.focus=()=>{document.activeElement=el;};
  function visible(root,el){
    assert.ok(root.contains(el));
    for(let n=el;n;n=n.parentElement){
      assert.equal(n.hidden,false,n.id);
      if(n.tag==='details')assert.equal(n.open,true,n.id);
    }
  }
  await openRow(exception);
  assert.deepEqual(xml,opening);
  assert.match(slot.third,/<t:OccurrenceItemId RecurringMasterId="RecurringMaster" ChangeKey="ck-RecurringMaster" InstanceIndex="3"\/>/);
  const date='2028-01-03',none='SendToNone',all='SendToAllAndSaveCopy';
  const expectedRequests=requests.slice(),expectedXml=[...opening],expectedReads=[...masterReads,'GetItem','GetItem'];
  // При открытии строки журнал читается один раз, с начала предпросмотра — ни разу.
  const start=requests.length;
  assert.deepEqual(requests.filter(r=>typeof r==='string'&&r!=='inspect'),['readJournal']);
  function checkCalls(){
    assert.deepEqual(requests.slice(start).filter(r=>['meetConfirm','readJournal','saveJournal'].includes(r)),[]);
    assert.deepEqual(inspections,[[key,exception]]);
    assert.deepEqual(requests,expectedRequests);
    assert.deepEqual(reads,expectedReads);
    assert.deepEqual(xml,expectedXml);
  }
  async function preview(audience,masterAudience,recipients){
    assert.equal(select.value,exception);
    assert.equal(select.selectedOptions[0].dataset.start,day(4));
    assert.equal($('occDate').value,date);
    $('orgMasterAudience').value=masterAudience;
    $('occAudience').value=audience;
    assert.equal($('orgMasterAudience').value,masterAudience);
    visible($('controls'),button);
    assert.equal(button.disabled,false);
    const before=slot.items.length;
    await button.onclick();
    expectedRequests.push(['refresh',key],['orgList',key],['occCancelPreview',key,exception,{scope:'occurrence',date,audience}]);
    expectedXml.push(...slot.prefix,slot.third,...slot.recheck,slot.third,...slot.details);
    expectedReads.push(...masterReads,'GetItem',...masterReads,'GetItem','GetItem');
    if(audience===all){
      expectedXml.push(slot.masterDetail);
      expectedReads.push('GetItem');
    }
    checkCalls();
    const moved=[exception,day(3),day(4)],series=[master,undefined,day(1)];
    assert.deepEqual(slot.items.slice(before).map(n=>[n.ItemId,n.RecurrenceId,n.Start]),
      [moved,series,moved,series,moved,moved,moved,...(audience===all?[series]:[])]);
    assert.equal($('orgMasterAudience').value,masterAudience);
    assert.ok(slot.view,$('occMessage').textContent);
    const v=slot.view,intent=slot.previews.get(v.token);
    assert.ok(v.token&&intent);
    assert.deepEqual([intent.id,intent.occId,intent.index,intent.recurrenceId,intent.audience],
      [master,exception,3,day(3),audience]);
    assert.deepEqual([v.kind,v.index,v.date,v.old.start,v.audience,v.notify,v.recipients],
      ['occCancel',3,date,new Date(day(4)).toISOString(),audience,audience===all,recipients]);
    assert.equal($('controls').hidden,true);
    visible(review,$('reviewText'));
    const text=$('reviewText').textContent;
    assert.match(text,/^Отмена только этого экземпляра серии\n/);
    assert.match(text,/^Экземпляр: 2028-01-03 \(номер 3 в серии\)$/m);
    assert.ok(text.includes('Время: '+new Date(day(4)).toLocaleString()));
    assert.deepEqual(text.split('\n').filter(line=>line.startsWith('Письма:')),
      [audience===all?'Письма: '+guest:'Письма: не отправляются (явно выбрано «никому»).']);
    if(audience===all){
      assert.deepEqual(v.masterRoster.addresses,[guest]);
      assert.ok(text.includes('Состав мастера серии (справочно, не список рассылки): '+guest+'\nСправочно: это не список рассылки.'));
    }else assert.equal(text.includes(guest),false);
    return v.token;
  }
  $('occDate').value=date;
  const first=await preview(none,all,[]);
  visible(review,cancel);
  assert.equal(cancel.disabled,false);
  cancel.focus();
  await cancel.onclick();
  assert.equal(review.hidden,true);
  visible($('controls'),button);
  assert.equal(button.disabled,false);
  assert.equal(document.activeElement?.id,button.id);
  assert.equal(document.activeElement,button);
  visible($('occBox'),$('occMessage'));
  assert.equal($('occMessage').textContent,'Ничего не отправлено.');
  assert.equal($('occAudience').value,none);
  assert.equal($('orgMasterAudience').value,all);
  checkCalls();
  // Только закрытая сводка: обработчик не должен отправить прежнее намерение.
  await $('send').onclick();
  checkCalls();
  assert.equal(review.hidden,true);
  const second=await preview(all,none,[guest]);
  assert.notEqual(second,first);
});

for(const [index,ambiguity,audience='SendToNone'] of [[3],[3,null,'SendToAllAndSaveCopy'],[4],[3,'DailyRecurrence'],[3,'NoEndRecurrence'],[3,'StartTimeZone'],
  [3,'Interval'],[3,'StartDate'],[3,'ModifiedOccurrences'],[3,'DeletedOccurrences']])
test(`Изменение перенесённого Exception: occPreview по ${ambiguity?`исходной дате, два ${ambiguity} → InvalidResponse`:index===3?`исходной дате → сводка и Назад (${audience})`:'фактической дате → SlotChanged'}`,async()=>{
  const slot={rid:day(3),items:[],canDelete:false};
  const {document,select,openRow,requests,xml,opening,reads,inspections}=await meetings(false,null,{slot});
  const $=document.getElementById,button=$('occPreview'),cancel=$('cancel'),review=$('review');
  for(const el of [button,cancel])el.focus=()=>{document.activeElement=el;};
  await openRow(exception);
  assert.equal(select.value,exception);
  assert.equal(select.selectedOptions[0].dataset.start,day(4));
  const date=day(index).slice(0,10),correct=index===3,notify=audience==='SendToAllAndSaveCopy';
  const masterAudience=notify?'SendToNone':'SendToAllAndSaveCopy';
  $('occDate').value=date;
  // datetime-local хранит настенное время, а граница API принимает UTC.
  function local(id,value){
    assert.equal($(id).getAttribute('type'),'datetime-local');
    $(id).value=value;
    return new Date(value).toISOString();
  }
  const change={start:local('occStart','2028-01-05T13:15'),end:local('occEnd','2028-01-05T14:45')};
  $('orgMasterAudience').value=masterAudience;
  assert.equal($('occAudience').value,'');
  const calls=requests.slice(),expectedXml=[...opening],expectedReads=[...masterReads,'GetItem','GetItem'];
  function checkCalls(){
    assert.deepEqual(requests,calls);
    assert.deepEqual(inspections,[[key,exception]]);
    assert.deepEqual(xml,expectedXml);
    assert.deepEqual(reads,expectedReads);
    assert.deepEqual(buttons(document),[]);
  }
  assert.equal(button.disabled,false);
  await button.onclick();
  assert.equal($('occMessage').textContent,'Явно выберите, кому сообщать об изменении экземпляра.');
  assert.equal(review.hidden,true);
  assert.equal(slot.previews.size,0);
  checkCalls();

  $('occAudience').value=audience;
  const before=slot.items.length,indexed=correct?slot.third:slot.fourth;
  slot.ambiguity=ambiguity;
  assert.equal(button.disabled,false);
  await button.onclick();
  calls.push(['refresh',key],['orgList',key],['occPreview',key,exception,{scope:'occurrence',date,audience,change}]);
  if(ambiguity){
    const message=$('occMessage');
    assert.equal(slot.error,'InvalidResponse',slot.view?.token?`Приняты два ${ambiguity}, выдан токен`:message.textContent);
    expectedXml.push(...slot.prefix);
    expectedReads.push(...masterReads);
    checkCalls();
    assert.ok(!xml.some(body=>body.includes('<t:OccurrenceItemId ')));
    assert.deepEqual(slot.items.slice(before).map(n=>[n.ItemId,n.SeriesId,n.RecurrenceId,n.Start]),
      [[exception,master,day(3),day(4)],[master,undefined,undefined,day(1)]]);
    assert.equal(slot.view,undefined);
    assert.equal(slot.previews.size,0);
    assert.equal(review.hidden,true);
    assert.equal($('reviewText').textContent,'');
    assert.ok($('occBox').contains(message));
    assert.equal($('occBox').open,true);
    for(let n=message;n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
    assert.equal(message.textContent,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. InvalidResponse');
    return;
  }
  assert.ok(indexed.includes(`<t:OccurrenceItemId RecurringMasterId="RecurringMaster" ChangeKey="ck-RecurringMaster" InstanceIndex="${index}"/>`));
  expectedXml.push(...slot.prefix,indexed,...(correct?[...slot.recheck,indexed,...slot.details]:[]));
  expectedReads.push(...masterReads,'GetItem',...(correct?[...masterReads,'GetItem','GetItem']:[]));
  if(notify){
    expectedXml.push(slot.masterDetail);
    expectedReads.push('GetItem');
  }
  checkCalls();
  const moved=[exception,master,day(3),day(4)],series=[master,undefined,undefined,day(1)];
  assert.deepEqual(slot.items.slice(before).map(n=>[n.ItemId,n.SeriesId,n.RecurrenceId,n.Start]),
    [moved,series,...(correct?[moved,series,moved,moved,moved]:[['Occurrence',master,day(4),day(4)]]),...(notify?[series]:[])]);
  assert.equal($('orgMasterAudience').value,masterAudience);
  const text=$('reviewText'),message=$('occMessage').textContent;
  if(!correct){
    assert.equal(slot.error,'SlotChanged',message);
    assert.equal(message,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. SlotChanged');
    assert.equal(slot.view,undefined);
    assert.equal(slot.previews.size,0);
    assert.equal(review.hidden,true);
    assert.equal(text.textContent,'');
    assert.equal($('occBox').open,true);
    for(let n=$('occMessage');n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
    return;
  }
  const v=slot.view,old={start:new Date(day(4)).toISOString(),end:'2028-01-04T11:00:00.000Z'};
  assert.ok(v?.token,message);
  assert.equal(slot.previews.size,1);
  const p=slot.previews.get(v.token);
  assert.deepEqual([p.kind,p.id,p.occId,p.index,p.recurrenceId,p.audience,structuredClone(p.change)],
    ['occurrence',master,exception,3,day(3),audience,change]);
  assert.deepEqual([v.kind,v.index,v.date,v.old,v.start,v.end,v.audience,v.notify,v.recipients],
    ['occurrence',3,date,old,change.start,change.end,audience,notify,notify?[guest]:[]]);
  assert.equal($('controls').hidden,true);
  assert.ok(review.contains(text)&&review.contains(cancel));
  for(let n=text;n;n=n.parentElement)assert.equal(n.hidden,false,n.id);
  assert.match(text.textContent,/^Изменение только этого экземпляра серии\n/);
  assert.match(text.textContent,/^Экземпляр: 2028-01-03 \(номер 3 в серии\)$/m);
  const instant=iso=>{
    const d=new Date(iso),offset=d.toTimeString().match(/GMT([+-]\d\d)(\d\d)/);
    return `${d.toLocaleString()} UTC${offset[1]}:${offset[2]}`;
  };
  assert.deepEqual(text.textContent.split('\n').filter(line=>/^(Было|Будет|Письма):/.test(line)),[
    `Было: ${instant(old.start)} — ${instant(old.end)}`,
    `Будет: ${instant(change.start)} — ${instant(change.end)}`,
    notify?'Письма: '+guest:'Письма: не отправляются (явно выбрано «никому»).']);
  if(notify){
    assert.deepEqual(v.masterRoster.addresses,[guest]);
    assert.ok(text.textContent.includes('\nСостав мастера серии (справочно, не список рассылки): '+guest+'\nСправочно: это не список рассылки.'));
  }
  assert.equal($('send').textContent,'Изменить этот экземпляр');
  assert.equal(cancel.disabled,false);
  cancel.focus();
  await cancel.onclick();
  assert.equal(review.hidden,true);
  assert.equal($('controls').hidden,false);
  assert.equal(document.activeElement,button);
  assert.equal($('occMessage').textContent,'Ничего не отправлено.');
  assert.equal($('occAudience').value,audience);
  assert.equal($('orgMasterAudience').value,masterAudience);
  checkCalls();
  await $('send').onclick();
  checkCalls();
  assert.equal(review.hidden,true);
  assert.equal($('occMessage').textContent,'Ничего не отправлено.');
});

test('Изменение перенесённого Exception с рассылкой: send → RosterInvalid без записи и повтора',async()=>{
  const confirm={address:guest,details:[]},slot={rid:day(3),items:[],confirm};
  const {document,select,openRow,requests,xml,opening,reads,inspections}=await meetings(false,null,{slot});
  const $=document.getElementById,button=$('occPreview'),send=$('send'),message=$('occMessage');
  function visible(root,el){
    assert.ok(root.contains(el));
    for(let n=el;n;n=n.parentElement){
      assert.equal(n.hidden,false,n.id);
      if(n.tag==='details')assert.equal(n.open,true,n.id);
    }
  }
  await openRow(exception);
  assert.equal(select.selectedOptions[0].dataset.start,day(4));
  assert.deepEqual(requests.filter(r=>r==='readJournal'||r==='saveJournal'),['readJournal']);
  const start=requests.length,date='2028-01-03',audience='SendToAllAndSaveCopy';
  $('occDate').value=date;
  $('occStart').value='2028-01-05T13:15';
  $('occEnd').value='2028-01-05T14:45';
  const change={start:new Date($('occStart').value).toISOString(),end:new Date($('occEnd').value).toISOString()};
  $('orgMasterAudience').value='SendToNone';
  $('occAudience').value=audience;
  visible($('controls'),button);
  assert.equal(button.disabled,false);
  await button.onclick();
  const calls=[['refresh',key],['orgList',key],['occPreview',key,exception,{scope:'occurrence',date,audience,change}]];
  const recheck=[...slot.recheck,slot.third,...slot.details,slot.masterDetail];
  const expectedXml=[...opening,...slot.prefix,slot.third,...recheck];
  const detail=(id,address)=>[id,'ck-'+id,address];
  const details=[detail(master,guest),detail(exception,guest),detail(master,guest)];
  function checkCalls(){
    assert.deepEqual(inspections,[[key,exception]]);
    assert.deepEqual(requests.slice(start),calls);
    assert.deepEqual(xml,expectedXml);
    assert.deepEqual(reads,expectedXml.map(body=>body.includes('<m:GetFolder')?'GetFolder':'GetItem'));
    assert.deepEqual(confirm.details,details);
  }
  checkCalls();
  const v=slot.view;
  assert.ok(v?.token,message.textContent);
  const p=slot.previews.get(v.token);
  assert.deepEqual([p.kind,p.id,p.ck,p.occId,p.occCk,p.index,p.recurrenceId,p.audience],
    ['occurrence',master,'ck-'+master,exception,'ck-'+exception,3,day(3),audience]);
  assert.deepEqual([v.old.start,v.start,v.end,v.notify,v.recipients,v.masterRoster.addresses],
    [new Date(day(4)).toISOString(),change.start,change.end,true,[guest],[guest]]);
  assert.equal($('controls').hidden,true);
  visible($('review'),$('reviewText'));
  assert.match($('reviewText').textContent,/^Изменение только этого экземпляра серии\n/);
  assert.ok($('reviewText').textContent.split('\n').includes('Письма: '+guest));
  visible($('review'),send);
  assert.equal(send.disabled,false);
  // Оба новых состава совпадают между собой, но не с сохранённым предпросмотром.
  confirm.address='other@example.invalid';
  await send.onclick();
  assert.equal(confirm.error,'RosterInvalid',message.textContent);
  assert.equal(slot.previews.size,0);
  calls.push(['meetConfirm',v.token],'readJournal','readJournal',['orgList',key]);
  expectedXml.push(...recheck);
  details.push(detail(exception,confirm.address),detail(master,confirm.address));
  checkCalls();
  assert.equal($('review').hidden,true);
  visible($('controls'),button);
  assert.equal(button.disabled,false);
  visible($('occBox'),message);
  assert.equal(message.textContent,'RosterInvalid');
  await send.onclick();
  checkCalls();
  assert.equal($('review').hidden,true);
  assert.equal(message.textContent,'RosterInvalid');
});

for(const [modified,deleted] of [[true,true],[false,true],[true,false],[false,false]])
test(`Прямой мастер с адаптером: изменения известны=${modified}, пропуски известны=${deleted}`,async()=>{
  const {document,openRow,port,inspections,reads,xml,direct}=await meetings(true,null,{modified,deleted});
  await openRow(master);
  const lines=document.getElementById('orgAbout').textContent.split('\n');
  assert.deepEqual(lines.filter(s=>s.startsWith('Исключен')),
    [`Исключения: изменённых: ${modified?1:'неизвестно'}, удалённых: ${deleted?1:'неизвестно'}`]);
  const date=new Date(day(7)).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'});
  assert.deepEqual(lines.filter(s=>s.startsWith('Отменённые экземпляры:')),deleted?['Отменённые экземпляры: '+date]:[]);
  assert.deepEqual(buttons(document),[]);
  assert.equal(port.page.selection(),null);
  assert.deepEqual(inspections,[[key,master]]);
  assert.deepEqual(reads,masterReads);
  assert.deepEqual(xml,direct);
});
