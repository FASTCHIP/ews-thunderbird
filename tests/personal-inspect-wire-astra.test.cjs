'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const vm=require('node:vm'),ctx=vm.createContext({});
for(const name of ['zones','core','meeting-wire'])vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {MeetingWire:W,Ews:{soap,m,t,Fault}}=ctx;
const node=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
const start='2028-02-29T09:00:00Z',end='2028-02-29T10:00:00+00:00';
const base=[node('ItemId',[],{Id:'i',ChangeKey:'c'}),node('ParentFolderId',[],{Id:'f'}),
  node('CalendarItemType','Single'),node('IsMeeting','false'),node('IsCancelled','0'),node('IsAllDayEvent','false'),node('Start',start),node('End',end)];
const replace=(tag,value)=>base.map(n=>n.localName===tag?node(tag,value):n);
function parser(fields,extra=[],count=1){
  const msg=node('GetItemResponseMessage',[node('ResponseCode','NoError',{},m),node('Items',[node('CalendarItem',fields),...extra],{},m)],{ResponseClass:'Success'},m);
  const response=node('GetItemResponse',[node('ResponseMessages',Array(count).fill(msg),{},m)],{},m);
  return {parseFromString:()=>({documentElement:node('Envelope',[node('Body',[response],{},soap)],{},soap)})};
}
const read=(...args)=>W.personalRead(parser(...args),'<synthetic/>');
const reject=(...args)=>a.throws(()=>read(...args),e=>e instanceof Fault&&e.message===e.code&&['InvalidResponse','InvalidAddress','InvalidDate'].includes(e.code));

test('Ложное подтверждение в personalCheck не разрешает чтение',()=>{
  const fields=replace('IsMeeting','bogus');
  a.throws(()=>W.personalCheck(parser(fields),'<synthetic/>'),{code:'InvalidResponse'});
  reject(fields);
});

test('GetItem: только свойства записи',()=>{
  const xml=W.personalReadRequest('a&b');
  a.match(xml,/<m:GetItem>.*<t:BaseShape>IdOnly<\/t:BaseShape>.*<t:ItemId Id="a&amp;b"\/>/s);
  a.doesNotMatch(xml,/item:Body|BodyType|Attachment|CreateItem|UpdateItem|DeleteItem/);
  for(const name of ['Categories','ReminderIsSet','ReminderMinutesBeforeStart']){
    a.equal(xml.split(`FieldURI="item:${name}"`).length,2);
    a.ok(!xml.includes(`calendar:${name}"`));
  }
  for(const field of ['Organizer','Recurrence','RequiredAttendees','OptionalAttendees','Resources','StartTimeZone','EndTimeZone'])a.ok(xml.includes(`calendar:${field}"`));
  a.throws(()=>W.personalReadRequest(' '),{code:'InvalidId'});
});
test('Сверка и синхронизация запрашивают напоминание как свойство элемента',()=>{
  for(const xml of [W.personalCheckRequest('i'),W.syncRequest('f')]){
    for(const tag of ['ReminderIsSet','ReminderMinutesBeforeStart']){
      a.equal(xml.split(`FieldURI="item:${tag}"`).length,2);
      a.ok(!xml.includes(`calendar:${tag}`));
    }
  }
});
test('Только явное согласие добавляет текстовое описание в запрос',()=>{
  const plain=W.personalReadRequest('i');
  const type='<t:BodyType>Text</t:BodyType>',field='<t:FieldURI FieldURI="item:Body"/>';
  for(const v of [false,null,1,'true',{}])a.equal(W.personalReadRequest('i',v),plain);
  a.equal(W.personalReadRequest('i',true),plain.replace('<t:AdditionalProperties>',type+'<t:AdditionalProperties>').replace('</t:AdditionalProperties>',field+'</t:AdditionalProperties>'));
  a.equal(W.personalReadRequest('i'),plain);
});
const organizer=(route='SMTP')=>node('Organizer',[node('Mailbox',[node('RoutingType',route),node('EmailAddress',' A@Example.invalid ')])]);
test('Одиночная запись: только заявленные поля',()=>{
  const expected={id:'i',ck:'c',folder:'f',subject:'',start,end,location:'',busy:'',sensitivity:'',organizer:''};
  a.deepEqual({...read(base)},expected);
  a.deepEqual({...read([...base,zone('Asia/Tokyo'),zone('UTC','End')])},expected);
  a.deepEqual({...read([...base,node('Resources'),organizer(),node('Subject','План'),node('Location','Зал'),node('LegacyFreeBusyStatus','Busy'),node('Sensitivity','Private')])},
    {...expected,subject:'План',location:'Зал',busy:'Busy',sensitivity:'Private',organizer:'a@example.invalid'});
});
const zone=(Id,side='Start')=>node(side+'TimeZone',[],{Id});
const nil=n=>({...n,getAttributeNS:(ns,key)=>key==='nil'?'1':null});
const day=(from='2028-02-29T00:00:00Z',to='2028-03-01T00:00:00+00:00',flag='true')=>
  [...replace('IsAllDayEvent',flag).filter(n=>!['Start','End'].includes(n.localName)),node('Start',from),node('End',to)];
test('Полночь в поясе записи: переход на летнее время и положительное смещение',()=>{
  const eastern='Eastern Standard Time';
  a.deepEqual({...read([...day('2024-03-10T05:00:00.0000000Z','2024-03-11T04:00:00+00:00'),zone(eastern),zone(eastern,'End')])},
    {...read(base),start:'2024-03-10',end:'2024-03-11',allDay:true});
  a.deepEqual({...read([...day('2028-02-28T15:00:00Z','2028-02-29T15:00:00Z','1'),zone('Asia/Tokyo')])},
    {...read(base),start:'2028-02-29',end:'2028-03-01',allDay:true});
  a.equal(read([...day(),zone('UTC')]).start,'2028-02-29');
});
test('Весь день: обязательный пояс, точные границы и отсутствие гостей',()=>{
  const z=zone('UTC'),e=zone('UTC','End');
  for(const extra of [[],[e],[zone('')],[zone('constructor')],[zone('Bad/Zone')],[zone('+00:00')],[nil(z)],[z,nil(e)],
    [z,z],[z,e,e],[z,zone('Asia/Tokyo','End')],[z,node('Resources',[node('Attendee')])],[z,node('Recurrence')]])reject([...day(),...extra]);
  for(const v of ['2028-02-29T00:00:00.0000001Z','2028-02-29T00:00:01Z','2028-02-29T00:00:00','2028-02-29T01:00:00+01:00',
    '2027-02-29T00:00:00Z','2028-03-01T00:00:00Z','2028-03-02T00:00:00Z'])reject([...day(v),z]);
  reject([...day(undefined,'2028-03-01T00:01:00Z'),z]);
});
const zoned=fields=>W.personalRead(parser(fields),'<synthetic/>',false,false,true);
test('Пояса: только явное согласие независимо от описания и вложений',()=>{
  const startTz='Eastern Standard Time',endTz='Asia/Tokyo';
  const fields=[...base,zone(startTz),zone(endTz,'End')];
  for(const desc of [false,true])for(const files of [false,true]){
    const inspect=v=>W.personalRead(parser(fields),'<synthetic/>',desc,files,v);
    for(const v of [undefined,false,1,'true',{}])a.deepEqual(inspect(v),read(base));
    a.deepEqual({...inspect(true)},{...read(base),startTz,endTz});
  }
});
test('Пояса: независимые границы, неизвестные и небезопасные значения',()=>{
  const startTz='Unknown/Invalid',endTz='A. _+()/-1'.padEnd(128,'x');
  const s=zone(startTz),e={...zone(endTz,'End'),textContent:' \n'};
  const verify=(extra,props)=>a.deepEqual({...zoned([...base,...extra])},{...read(base),...props});
  verify([],{});verify([s],{startTz});verify([e],{endTz});
  for(const id of [undefined,['UTC'],'',' UTC','UTC ','1UTC','UTC:0','UTC\n','Я',endTz+'x']){
    verify([zone(id),e],{endTz});verify([s,zone(id,'End')],{startTz});
  }
  verify([{...s,textContent:'x'},e],{endTz});
});
test('Пояса: явный запрос возвращает обе зоны целого дня, структура проверяется',()=>{
  const z=zone('UTC'),fields=[...day(),z,zone('UTC','End')];
  a.deepEqual({...zoned(fields)},{...read(fields),startTz:'UTC',endTz:'UTC'});
  for(const extra of [[z,z],[nil(z)],[{...z,namespaceURI:m}],[{...z,children:[node('Value')]}]])
    a.throws(()=>zoned([...base,...extra]),{code:'InvalidResponse'});
  for(const extra of [[],[zone('Unknown/Invalid')],[z,zone('Asia/Tokyo','End')]])
    a.throws(()=>zoned([...day(),...extra]),{code:'InvalidResponse'});
});
const cats=(...values)=>node('Categories',values.map(v=>node('String',v)));
const flag=v=>node('ReminderIsSet',v),minutes=v=>node('ReminderMinutesBeforeStart',v);
test('Категории и напоминание: отсутствие, пустой список, неизвестная задержка и ноль',()=>{
  for(const fields of [base,[...day(),zone('UTC')]]){
    const expected={...read(fields)};
    for(const key of ['categories','reminderSet','reminderMinutes'])a.ok(!Object.hasOwn(expected,key));
    const verify=(extra,props)=>{
      const result={...read([...fields,...extra])};
      if(Object.hasOwn(result,'categories'))result.categories=Array.from(result.categories);
      a.deepEqual(result,{...expected,...props});
    };
    verify([cats(),flag('true')],{categories:[],reminderSet:true});
    verify([cats('План','Дом'),flag('1'),minutes('0')],{categories:['План','Дом'],reminderSet:true,reminderMinutes:0});
    verify([flag('true'),minutes('9007199254740991')],{reminderSet:true,reminderMinutes:Number.MAX_SAFE_INTEGER});
    for(const v of ['false','0'])verify([flag(v),minutes('30')],{reminderSet:false});
    verify([minutes('30')],{});
  }
});
test('Категории: только прямые строки, без постороннего текста',()=>{
  const values=Array.from({length:20},(_,i)=>String(i).padStart(255,'я'));
  const box=cats(...values),mixed=(textContent,nodeType=3)=>({...box,childNodes:[{nodeType,textContent},...box.children]});
  a.deepEqual(Array.from(read([...base,mixed('\n ')]).categories),values);
  for(const el of [mixed('!'),mixed('!',4),node('Categories','?'),cats(...values,'ещё'),cats('я'.repeat(256)),
    cats(''),cats('  '),cats('а','а'),cats('а',' а '),cats('a\x01'),cats('\ud800'),cats('\uffff'),
    ...[node('Value','а'),node('String','а',{},m),nil(node('String','а')),node('String',[node('String','а')])].map(n=>node('Categories',[n]))])reject([...base,el]);
});
test('Некорректные поля и задержка даже при выключенном напоминании',()=>{
  for(const el of [cats(),flag('1'),minutes('0')]){
    reject([...base,el,el]);reject([...base,nil(el)]);reject([...base,{...el,namespaceURI:m}]);
  }
  for(const v of ['','TRUE','2',[node('Value','true')]])reject([...base,flag(v)]);
  for(const v of ['',' ','-1','+1','1.5','2e1','0x10','9007199254740992',[node('Value','0')]])
    for(const extra of [[],[flag('0')],[flag('1')]])reject([...base,...extra,minutes(v)]);
});
test('Описание: точный текст, отсутствие и отказ от неполного или неоднозначного ответа',()=>{
  const body=(v,attrs={})=>node('Body',v,{BodyType:'Text',...attrs});
  const inspect=(...extra)=>W.personalRead(parser([...base,...extra]),'<synthetic/>',true);
  a.ok(!Object.hasOwn(inspect(),'description'));
  for(const v of ['','  План\n\t😀 ','я'.repeat(16000)])a.equal(inspect(body(v)).description,v);
  const b=body('текст');
  reject([...base,b]);
  for(const v of [false,1,'true',{}])a.throws(()=>W.personalRead(parser([...base,b]),'<synthetic/>',v),{code:'InvalidResponse'});
  for(const extra of [[b,b],[nil(b)],[{...b,namespaceURI:m}],[node('Body','x')],[body('x',{BodyType:'HTML'})],
    [body('x',{IsTruncated:'true'})],[body('x',{IsTruncated:'1'})],[body([node('String','x')])],
    [body('я'.repeat(16001))],[body('\x01')],[body('\ud800')],[body('\uffff')]])
    a.throws(()=>inspect(...extra),{code:'InvalidResponse'});
});
const has=v=>node('HasAttachments',v),box=(...entries)=>node('Attachments',entries);
const file=(name=' a ',size='0')=>node('FileAttachment',[node('Name',name),node('Size',size)]);
const inspectFiles=(...extra)=>W.personalRead(parser([...base,...extra]),'<synthetic/>',false,true);
const info=(...extra)=>structuredClone(inspectFiles(...extra).attachmentInfo);
test('Вложения: независимое согласие, строгая проверка полей ответа',()=>{
  const end='</t:AdditionalProperties>',add='<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>';
  for(const desc of [false,true]){
    const plain=W.personalReadRequest('i',desc);
    a.equal(W.personalReadRequest('i',desc,true),plain.replace(end,add+end));
    for(const v of [undefined,false,1,'true',null,{}]){
      a.equal(W.personalReadRequest('i',desc,v),plain);
      for(const el of [has('0'),box()])a.throws(()=>W.personalRead(parser([...base,el]),'<synthetic/>',desc,v),{code:'InvalidResponse'});
    }
  }
  const body=node('Body','текст',{BodyType:'Text'});
  a.throws(()=>inspectFiles(body),{code:'InvalidResponse'});
  for(const el of [has('1'),box()])for(const extra of [[el,el],[nil(el)],[{...el,namespaceURI:m}]])
    a.throws(()=>inspectFiles(...extra),{code:'InvalidResponse'});
  for(const v of ['','TRUE','2',[node('Value','1')]])a.throws(()=>inspectFiles(has(v)),{code:'InvalidResponse'});
  const name='я'.repeat(253)+'😀',item=node('ItemAttachment',[node('Name',name),node('Size','52428800'),node('ItemId',[],{Id:'id'}),node('Content','данные')]);
  const result=W.personalRead(parser([...base,body,has('true'),box(file(),item)]),'<synthetic/>',true,true);
  a.deepEqual(structuredClone(result),{...read(base),description:'текст',attachmentInfo:{partial:false,files:[{name:'a',size:0},{name,size:52428800}]}});
});
test('Вложения: отсутствие, пустой список и противоречивый признак',()=>{
  a.ok(!Object.hasOwn(inspectFiles(),'attachmentInfo'));
  for(const v of ['false','0','true','1'])for(const extra of [[],[box()]])
    a.deepEqual(info(has(v),...extra),{partial:v==='true'||v==='1',files:[]});
  a.deepEqual(info(box()),{partial:true,files:[]});
  for(const extra of [[],[has('false')],[has('0')]])a.deepEqual(info(...extra,box(file())),{partial:true,files:[{name:'a',size:0}]});
});
test('Вложения: пропуск повреждённых записей без потери соседних',()=>{
  const good=file(),bad=[nil(good),{...good,namespaceURI:m},{...good,localName:'Other'}];
  for(const el of good.children){
    const other=good.children.filter(n=>n!==el);
    for(const fields of [other,[...good.children,el],[...other,nil(el)],[...other,{...el,namespaceURI:m}],
      [...other,node(el.localName,[el])],[...other,node('Wrapper',[el])]])bad.push(node('FileAttachment',fields));
  }
  for(const name of ['',' ','я'.repeat(254)+'😀','\ta','a\x00','a\x7f','a\u061c','a\u200f','a\u202e','a\u2066','a\ud800','\udfff'])bad.push(file(name));
  for(const size of ['',' 1','1 ','-1','+1','1.0','1e2','0x10','52428801'])bad.push(file('x',size));
  for(const el of bad)a.deepEqual(info(has('1'),box(good,el,file('b','2'))),{partial:true,files:[{name:'a',size:0},{name:'b',size:2}]});
});
test('Вложения: предел по первым 20 элементам, включая неизвестные',()=>{
  const entries=Array(20).fill(file());
  a.deepEqual(info(has('1'),box(...entries)),{partial:false,files:Array(20).fill({name:'a',size:0})});
  a.deepEqual(info(has('1'),box(...entries,file())),{partial:true,files:Array(20).fill({name:'a',size:0})});
  entries[0]=node('Other');
  const overflow=box(...entries,file('лишнее'));
  Object.defineProperty(overflow.children,20,{get:()=>a.fail('чтение за пределом')});
  a.deepEqual(info(has('1'),overflow),{partial:true,files:Array(19).fill({name:'a',size:0})});
});
const checkSingle=(...extra)=>W.personalCheck(parser([...base,...extra]),'<synthetic/>');
test('Сверка Single: минуты без приведения произвольных строк к числу',()=>{
  a.equal(checkSingle().reminderMinutes,undefined);
  for(const n of [0,30,Number.MAX_SAFE_INTEGER])a.equal(checkSingle(minutes(String(n))).reminderMinutes,n);
  for(const v of ['',' ',' 0','-1','+1','1.5','2e1','0x10','9007199254740992',[node('Value','0')]])
    a.throws(()=>checkSingle(flag('0'),minutes(v)),{code:'InvalidResponse'});
});
test('Сверка Single: категории без обрезки, только однозначные поля',()=>{
  const box=cats(' Дом ','План');
  a.deepEqual(Array.from(checkSingle(box).categories),[' Дом ','План']);
  for(const el of [box,minutes('0')])for(const extra of [[el,el],[nil(el)],[{...el,namespaceURI:m}]])
    a.throws(()=>checkSingle(...extra),{code:'InvalidResponse'});
  for(const el of [cats('я'.repeat(256)),cats(...Array.from({length:21},(_,i)=>String(i))),cats(' '),cats('а',' а '),cats('\x01'),
    node('Categories','?'),{...box,childNodes:[{nodeType:4,textContent:'!'},...box.children]},
    ...[nil(node('String','а')),node('String','а',{},m),node('String',[node('Value')])].map(n=>node('Categories',[n]))])
    a.throws(()=>checkSingle(el),{code:'InvalidResponse'});
});
test('Сверка RecurringMaster: без обрезки категории и без подмены неверных минут пропуском',()=>{
  const check=(...extra)=>W.personalCheck(parser([...replace('CalendarItemType','RecurringMaster'),...extra]),'<synthetic/>');
  const valid=cats('я'.repeat(255)),long=cats('я'.repeat(256)),invalid=minutes('2e1');
  for(const fields of [[long,invalid],[long,minutes('20')],[valid,invalid]])
    a.throws(()=>check(...fields),{code:'InvalidResponse'});
  const result=check(valid,minutes('20'));
  a.equal(result.reminderMinutes,20);
  a.equal(result.categories[0],'я'.repeat(255));
});
test('Сверка Location: точный текст без обрезки и только один простой элемент',()=>{
  const location=v=>node('Location',v),check=(...extra)=>W.personalCheck(parser([...base,...extra]),'<synthetic/>').location;
  a.equal(check(),undefined);
  for(const value of ['','  Зал\t ','а'.repeat(2050)])a.equal(check(location(value)),value);
  const room=location('Зал'),foreign=node('Location','Зал',{},m);
  for(const extra of [[room,room],[foreign],[room,foreign],[nil(room)],[location([node('String','Зал')])]])
    a.throws(()=>check(...extra),{code:'InvalidResponse'});
});
test('Сверка: неоднозначный признак встречи и повреждённые группы',()=>{
  const check=fields=>W.personalCheck(parser(fields),'<synthetic/>');
  a.equal(check(base).isMeeting,false);
  a.equal(Object.hasOwn(check(base),'hasAttendees'),false);
  a.equal(check(replace('IsMeeting','1')).isMeeting,true);
  for(const fields of [[...base,node('IsMeeting','false')],replace('IsMeeting',[node('Value','false')]),base.map(n=>n.localName==='IsMeeting'?nil(n):n),
    [...base,node('Resources','?')],[...base,node('Resources'),node('Resources')],[...base,nil(node('OptionalAttendees'))],
    [...base,node('RequiredAttendees',[node('Mailbox')])]])a.throws(()=>check(fields),{code:'InvalidResponse'});
  for(const tag of ['RequiredAttendees','OptionalAttendees','Resources']){
    const fields=[...base,node(tag,[node('Attendee',organizer('EX').children)])];
    a.equal(check(fields).hasAttendees,true);
    reject(fields);
  }
});
test('Неоднозначный ответ и неверные поля',()=>{
  reject(base,[],2);reject(base,[node('CalendarItem',base)]);reject(base,[node('Message')]);
  for(const n of base){reject(base.filter(x=>x!==n));reject([...base,n]);}
  for(const tag of ['IsMeeting','IsCancelled','IsAllDayEvent'])for(const v of ['1','true','FALSE','no',''])reject(replace(tag,v));
  reject(replace('CalendarItemType','Occurrence'));
  reject([...base,node('Subject','x'.repeat(256))]);
  reject([...base,node('Resources'),node('Resources')]);
  reject([...base,organizer(),organizer()]);
  reject(replace('IsMeeting',[node('Value','false')]));
  reject(replace('End','2028-02-29T09:00:00.0000000+00:00'));
  a.equal(read(replace('End','2028-02-29T09:00:00.0000001Z')).start,start);
  reject([node('ItemId',[],{Id:'i',ChangeKey:' '}),...base.slice(1)]);
  for(const v of ['2027-02-29T09:00:00Z','2028-02-28T24:00:00Z',start.slice(0,-1),start.replace('Z','+01:00'),end])reject(replace('Start',v));
});
test('Серии, участники и повреждённый организатор запрещены',()=>{
  for(const n of [node('Recurrence'),node('IsRecurring','true'),node('Resources',[node('Attendee')]),node('OptionalAttendees','?'),
    node('RequiredAttendees',[node('Attendee',organizer('EX').children)]),node('Organizer'),organizer('EX'),node('Organizer',[node('Mailbox',[node('EmailAddress','bad')])])])reject([...base,n]);
});
