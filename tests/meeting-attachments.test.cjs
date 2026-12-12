/* P2/5: вложения в сведениях о встрече — только метаданные, с лимитами, без содержимого.
   Сеть, диск и Thunderbird не используются: DOM-модель ответа собирается здесь,
   разбирает её реальный xpi/meeting-wire.js поверх реального xpi/core.js. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const ctx1=vm.createContext({Intl,URL,console,EwsZones:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/core.js'),'utf8'),ctx1,{filename:'core.js'});
const ctx2=vm.createContext({Ews:ctx1.Ews,Intl,URL,console});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-wire.js'),'utf8'),ctx2,{filename:'meeting-wire.js'});
const W=ctx2.MeetingWire;
const {soap,m,t}=ctx1.Ews;
/* Значения из другого realm: сравниваем структуру, а не прототипы. */
const host=v=>JSON.parse(JSON.stringify(v));

const node=(ns,local,attrs={},children=[],text='')=>({namespaceURI:ns,localName:local,children,textContent:text,
  getAttribute:k=>Object.prototype.hasOwnProperty.call(attrs,k)?attrs[k]:null});
const el=(tag,text)=>node(t,tag,{},[],text);

/* Файловое или элементное вложение; size — строка, чтобы можно было подать мусор. */
function att(local,{name='file.txt',size='10',type='text/plain',id='A1',cid='',inline='false'}={}){
  const kids=[el('Name',name),el('Size',size),el('ContentType',type),node(t,local==='FileAttachment'?'AttachmentId':'ItemId',{Id:id})];
  if(cid)kids.push(el('ContentId',cid));
  kids.push(el('IsInline',inline));
  return node(t,local,{},kids);
}
function item({atts=null,has='true',subject='Встреча',start='2026-12-15T09:00:00Z',end='2026-12-15T10:00:00Z'}={}){
  const kids=[node(t,'ItemId',{Id:'item-1',ChangeKey:'ck-1'}),node(t,'ParentFolderId',{Id:'cal-1'}),
    el('Subject',subject),el('Start',start),el('End',end),el('UID','uid-1'),
    node(t,'Organizer',{},[node(t,'Mailbox',{},[el('EmailAddress','boss@example.org')])]),
    node(t,'RequiredAttendees',{},[node(t,'Attendee',{},[node(t,'Mailbox',{},[el('EmailAddress','me@example.org')])])]),
    el('IsMeeting','true'),el('CalendarItemType','Single'),el('MyResponseType','Organizer')];
  if(has!==null)kids.push(el('HasAttachments',has));
  if(atts!==null)kids.push(node(t,'Attachments',{},atts));
  return node(t,'CalendarItem',{},kids);
}
function env(it,op='GetItem'){
  return node(soap,'Envelope',{},[node(soap,'Body',{},[node(m,op+'Response',{},[node(m,'ResponseMessages',{},
    [node(m,op+'ResponseMessage',{ResponseClass:'Success'},[node(m,'ResponseCode',{},[],'NoError'),node(m,'Items',{},[it])])])])])]);
}
const parserFor=root=>({parseFromString:()=>({documentElement:root})});
function details(it,kind='calendar'){const root=env(it);return W.details(parserFor(root),'<xml/>',kind);}

test('1) запрос сведений просит метаданные вложений и не просит содержимое',()=>{
  for(const kind of ['calendar','request']){
    const xml=W.detailsRequest('item-1',kind);
    assert.match(xml,/FieldURI="item:HasAttachments"/,kind);
    assert.match(xml,/FieldURI="item:Attachments"/,kind);
    assert.ok(!/IncludeMimeContent|MimeContent/i.test(xml),'содержимое файлов не запрашивается');
    assert.equal(xml.match(/<t:ItemId /g).length,1,kind);
  }
});

test('2) без вложений: нули, а не отсутствие поля; остальные поля встречи на месте',()=>{
  const d=details(item({has:null}));
  assert.deepEqual(host(d.attachments),{count:0,listed:[],omitted:0,invalid:0,unparsed:false,bytes:0});
  assert.equal(d.subject,'Встреча');
  assert.equal(d.start,'2026-12-15T09:00:00Z');
  assert.equal(d.org,'boss@example.org');
});

test('3) файловое и элементное вложение: kind, имя, тип, размер, inline, id, сумма байт',()=>{
  const d=details(item({atts:[
    att('FileAttachment',{name:'отчёт.pdf',size:'1024',type:'application/pdf',id:'A1'}),
    att('ItemAttachment',{name:'приглашение.ics',size:'512',type:'text/calendar',id:'nested-42',inline:'true'})]}));
  assert.equal(d.attachments.count,2);
  assert.equal(d.attachments.invalid,0);
  assert.equal(d.attachments.omitted,0);
  assert.equal(d.attachments.unparsed,false);
  assert.equal(d.attachments.bytes,1536);
  assert.deepEqual(host(d.attachments.listed.map(x=>[x.kind,x.name,x.type,x.size,x.inline,x.id,x.tooBig])),[
    ['file','отчёт.pdf','application/pdf',1024,false,'A1',false],
    ['item','приглашение.ics','text/calendar',512,true,'nested-42',false]]);
});

test('4) лимит списка 20: считаются все, показываются первые 20 по порядку ответа',()=>{
  const many=[];for(let i=0;i<23;i++)many.push(att('FileAttachment',{name:'f'+String(i).padStart(2,'0')+'.txt',size:'1',id:'A'+i}));
  const d=details(item({atts:many}));
  assert.equal(d.attachments.count,23);
  assert.equal(d.attachments.listed.length,20);
  assert.equal(d.attachments.omitted,3);
  assert.equal(d.attachments.invalid,0);
  assert.equal(d.attachments.listed[0].name,'f00.txt');
  assert.equal(d.attachments.listed[19].name,'f19.txt');
  assert.equal(d.attachments.bytes,20);
});

test('5) предел размера 50 МиБ: ровно предел учитывается, больше — помечается и не входит в байты',()=>{
  const d=details(item({atts:[
    att('FileAttachment',{name:'big.bin',size:'52428801',id:'A1'}),
    att('FileAttachment',{name:'edge.bin',size:'52428800',id:'A2'})]}));
  assert.equal(d.attachments.count,2);
  assert.equal(d.attachments.listed[0].tooBig,true);
  assert.equal(d.attachments.listed[1].tooBig,false);
  assert.equal(d.attachments.bytes,52428800);
});

test('6) некорректные размеры отвергаются по отдельности и не уносят соседние вложения',()=>{
  const d=details(item({atts:[
    att('FileAttachment',{name:'neg.bin',size:'-1',id:'A1'}),
    att('FileAttachment',{name:'text.bin',size:'12abc',id:'A2'}),
    att('FileAttachment',{name:'none.bin',size:'',id:'A3'}),
    att('FileAttachment',{name:'ok.bin',size:'7',id:'A4'})]}));
  assert.equal(d.attachments.count,4);
  assert.equal(d.attachments.invalid,3);
  assert.equal(d.attachments.listed.length,1);
  assert.equal(d.attachments.listed[0].name,'ok.bin');
  assert.equal(d.attachments.bytes,7);
});

test('7) имя очищается от управляющих символов, длинное или пустое — отказ',()=>{
  const d=details(item({atts:[
    att('FileAttachment',{name:'  план\n\t на\u0000 год .txt ',size:'1',id:'A1'}),
    att('FileAttachment',{name:'x'.repeat(256),size:'1',id:'A2'}),
    att('FileAttachment',{name:'   ',size:'1',id:'A3'})]}));
  assert.equal(d.attachments.invalid,2);
  assert.equal(d.attachments.listed.length,1);
  assert.equal(d.attachments.listed[0].name,'план на год .txt');
});

test('8) HasAttachments=true без разобранных элементов: «есть, но не показаны», а не «нет вложений»',()=>{
  const noBox=details(item({has:'true'}));
  assert.equal(noBox.attachments.unparsed,true);
  assert.equal(noBox.attachments.count,0);
  const flagFalse=details(item({has:'false',atts:[]}));
  assert.equal(flagFalse.attachments.unparsed,false);
  assert.equal(flagFalse.attachments.count,0);
});

test('9) неизвестный вид вложения считается некорректным, но встреча читается',()=>{
  const d=details(item({atts:[att('FileAttachment',{name:'ok.txt',size:'3',id:'A1'}),node(t,'FooAttachment',{},[el('Name','x')])]}));
  assert.equal(d.attachments.count,1);
  assert.equal(d.attachments.invalid,1);
  assert.equal(d.attachments.listed.length,1);
  assert.equal(d.subject,'Встреча');
});

test('10) запросы записи не трогают вложения (положительный контроль на тексте запроса)',()=>{
  const draft=W.draft({subject:'Тема',body:'',location:'',start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T10:00:00.000Z',required:['a@example.org'],optional:[],resources:[]},'me@example.org');
  const p=W.personalDraft({subject:'Личное',start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T10:00:00.000Z'});
  const sig='a'.repeat(64);
  const bodies=[W.create('cal-1',draft,sig),W.personal('cal-1',p,sig),
    W.occurrenceChange('master-1','ck-1',2,{start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T10:00:00.000Z'},'SendToNone'),
    W.cancelOccurrence('master-1','ck-1',2,'SendToNone')];
  for(const b of bodies)assert.equal(W.attachmentWrites(b),0,'запись не должна упоминать вложения');
  assert.ok(W.attachmentWrites('<t:Attachments><t:FileAttachment/></t:Attachments>')>0,'контроль чувствительности');
  assert.ok(W.attachmentWrites('<m:DeleteAttachment/>')>0);
});

test('11) вложения не меняют ни одно другое поле сведений',()=>{
  const plain=details(item({has:'false'}));
  const withAtt=details(item({atts:[att('FileAttachment',{name:'a.txt',size:'1',id:'A1'})]}));
  for(const k of ['id','ck','folder','kind','subject','start','end','location','org','uid','cancelled','isMeeting','itemType','mine'])
    assert.deepEqual(host(withAtt[k]),host(plain[k]),k);
  assert.deepEqual(host(withAtt.guests),host(plain.guests));
  assert.deepEqual(host(withAtt.actions),host(plain.actions));
  assert.equal(withAtt.attachments.count,1);
});

test('12) одиночный суррогат в имени — отказ, а не искажение текста',()=>{
  const d=details(item({atts:[att('FileAttachment',{name:'файл\uD800.txt',size:'1',id:'A1'}),att('FileAttachment',{name:'ok.txt',size:'2',id:'A2'})]}));
  assert.equal(d.attachments.invalid,1);
  assert.equal(d.attachments.listed.length,1);
  assert.equal(d.attachments.listed[0].name,'ok.txt');
});