'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), ctx = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-check','personal-file-metadata','personal-description-risk'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {Ews:{soap,m,t},MeetingWire:wire,PersonalDescriptionRisk:risk} = ctx;
const current = {mailboxKey:'box',itemId:'event',changeKey:'ck',personal:true,complete:true,canRead:true};
const n = (localName,value=[],attrs={},namespaceURI=t) => ({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',
  getAttribute:k=>attrs[k]??null,getAttributeNS:()=>null,getElementsByTagNameNS:()=>[]});
const id = (Id='event',ChangeKey='ck') => n('ItemId',[],{Id,ChangeKey});
const body = (BodyType='Text',IsTruncated='false',text='Личное описание') => n('Body',text,{BodyType,IsTruncated});
function response(nodes=[body()],ref=id(),mode='Best',rights,override,nil={}) {
  const fields = [ref,n('ParentFolderId',[],{Id:'folder'}),n('Subject','Тема'),n('CalendarItemType','Single'),
    n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),n('IsRecurring','false'),
    n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),
    n('Organizer',[n('Mailbox',[n('EmailAddress','a@example.invalid'),n('RoutingType','SMTP')])]),...nodes];
  if (override) {
    const replacements = [override].flat();
    fields.splice(fields.findIndex(el=>el.localName===replacements[0].localName),1,...replacements);
  }
  if (rights || mode==='Best') fields.push(n('EffectiveRights',rights ?? [n('Read','true'),n('Modify','true')]));
  const container = node => nil[node.localName] === undefined ? node : withNil(node,nil[node.localName]);
  const items = container(n('Items',[container(n('CalendarItem',fields))],{},m));
  const msg = n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
  const reply = n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m);
  const doc = {documentElement:n('Envelope',[n('Body',[reply],{},soap)],{},soap)};
  return {mailboxKey:'box',mode,xml:'<fixture/>',parser:{parseFromString:()=>doc}};
}
const row = n('FileAttachment',[n('AttachmentId',[],{Id:'private'}),n('Name','Секрет.png'),
  n('Size','7'),n('ContentType','image/png'),n('IsInline','true')]);
const snapshot = ctx.PersonalFileMetadata(n('CalendarItem',[id(),n('HasAttachments','true'),n('Attachments',[row])]),current);
const unbound = 'Не подтверждена связь описания с текущей карточкой.';
const inline = 'Есть встроенные вложения.';
const unknown = 'Исходный формат описания неизвестен.';
const check = (source,reply,files,...expected) =>
  assert.deepEqual(Array.from(ctx.PersonalDescriptionSummary(source,reply,files)),expected);

test('Контрпример: равный текст и верный снимок не привязывают тело предыдущей версии',()=>{
  const old = body(), stale = response([old],id('event','old')), fresh = response();
  const read = r=>wire.personalDescriptionRead(r.parser,r.xml);
  assert.equal(read(stale).description,read(fresh).description);
  assert.deepEqual(Array.from(risk.body('Best',old,read(fresh))),['source-format-unknown']);
  assert.deepEqual(Array.from(risk.attachments(current,snapshot)),['inline-attachment']);
  check(current,stale,snapshot,unbound);
  check(current,fresh,snapshot,unknown,inline);
});
vm.runInContext(fs.readFileSync('xpi/personal-description-summary.js','utf8'),ctx);

test('Только прямое тело единственного ответа своей карточки и версии',()=>{
  const html = body('HTML','true','<img src="CID:private">');
  for (const reply of [response([html],id('event','old')),response([body()],id('other')),
    {...response(),mailboxKey:'other'},response([body(),html]),response([n('Body','',{},m)])])
    check(current,reply,snapshot,unbound);
  const fresh = response(), stale = response([html],id('event','old'));
  let calls = 0;
  check(current,{...fresh,parser:{parseFromString:()=> (calls++ ? stale : fresh).parser.parseFromString()}},snapshot,unknown,inline);
  assert.equal(calls,1);
  check(current,response([body()],id(),'Text'),snapshot,'Получено только текстовое представление описания.',inline);
});

test('Пропуск, усечение и разметка со встроенной ссылкой без раскрытия данных',()=>{
  const failed = 'Не удалось проверить описание.';
  check(current,response([]),snapshot,'Описание отсутствует в ответе.',inline);
  check(current,response([body('Text','1')]),snapshot,unknown,'Описание усечено.',failed,inline);
  check(current,response([body('HTML','true','<img src="CID:private">')]),snapshot,
    'Описание содержит разметку.','Описание усечено.',failed,'В описании есть ссылка на встроенное содержимое.',inline);
});

const withNil = (node,value) => ({...node,getAttributeNS:(ns,key)=>
  ns==='http://www.w3.org/2001/XMLSchema-instance' && key==='nil' ? value : null});
for (const mode of ['Best','Text']) {
  const html = () => body('HTML','false','<img src="cid:private">');
  const failed = 'Не удалось проверить описание.';
  for (const name of ['Items','CalendarItem']) {
    for (const flag of ['true','1','unknown','false','0',undefined])
      test(`${mode}: ${name}, xsi:nil ${flag ?? 'отсутствует'}`,()=>{
        const reply = response([html()],id(),mode,undefined,undefined,{[name]:flag});
        if (['true','1','unknown'].includes(flag)) check(current,reply,snapshot,unbound);
        else check(current,reply,snapshot,
          'Описание содержит разметку.',failed,'В описании есть ссылка на встроенное содержимое.',inline);
      });
  }
  for (const field of [id(),n('CalendarItemType','Single'),n('IsMeeting','false')]) {
    const foreign = {...field,namespaceURI:m};
    for (const [order,fields] of [['до',[foreign,field]],['после',[field,foreign]],['вместо',[foreign]]])
      test(`${mode}: чужое поле ${order} t:${field.localName} скрывает HTML, CID и вложения`,()=>{
        const reply = response([html()],id(),mode,undefined,fields);
        check(current,reply,snapshot,unbound);
      });
  }
  test(`${mode}: вложенный ItemId не заменяет прямой и не дублирует его`,()=>{
    const nested = n('Reference',[id()]);
    check(current,response([html()],nested,mode),snapshot,unbound);
    check(current,response([html(),nested],id(),mode),snapshot,
      'Описание содержит разметку.',failed,'В описании есть ссылка на встроенное содержимое.',inline);
  });
  test(`${mode}: недостоверный ItemId скрывает и тело, и вложения`,()=>{
    for (const ref of [withNil(id(),'true'),withNil(id(),'1'),withNil(id(),'unknown'),
      {...id(),children:[n('Other')]},{...id(),textContent:'лишнее'},
      ...[3,4].map(nodeType=>({...id(),childNodes:[{nodeType,textContent:'лишнее'}]}))])
      check(current,response([html()],ref,mode),snapshot,unbound);
  });
  test(`${mode}: непроверенное тело не даёт CID и не отменяет снимок`,()=>{
    for (const node of [withNil(html(),'true'),withNil(html(),'1'),withNil(html(),'unknown'),
      {...html(),children:[n('Other','cid:private')]}])
      check(current,response([node],id(),mode),snapshot,failed,inline);
  });
  test(`${mode}: явное отрицание nil сохраняет HTML и CID без чтения Content`,()=>{
    let reads = 0;
    const content = n('Content');
    Object.defineProperty(content,'textContent',{get(){reads++;throw Error();}});
    const files = n('Attachments',[n('FileAttachment',[...row.children,content])]);
    for (const flag of ['0','false'])
      check(current,response([withNil(html(),flag),files],withNil(id(),flag),mode),snapshot,
        'Описание содержит разметку.',failed,'В описании есть ссылка на встроенное содержимое.',inline);
    assert.equal(reads,0);
  });
}

const denied = 'Право на чтение не подтверждено.';
for (const [key,next] of [['canRead',false],['changeKey','new'],['mailboxKey','other']])
  test(`Изменение ${key} при разборе скрывает причины тела и вложений`,()=>{
    for (const mode of ['Text','Best']) {
      const source = {...current}, reply = response([body('HTML','false','cid:private')],id(),mode);
      const parse = reply.parser.parseFromString;
      let calls = 0;
      reply.parser.parseFromString = ()=>{
        calls++;
        source[key] = next;
        return parse();
      };
      check(source,reply,snapshot,key==='canRead'?denied:unbound);
      assert.equal(calls,1);
    }
  });

test('Отзыв права при проверке тела до возврата причин',()=>{
  const source = {...current}, html = body('HTML','false','cid:private');
  Object.defineProperty(html,'textContent',{get(){source.canRead=false;return 'cid:private';}});
  check(source,response([html]),snapshot,denied);
});

for (const [name,text] of [['IsMeeting','false'],['CalendarItemType','Single']]) {
  for (const kind of ['nil','вложенный узел'])
    test(`HTML: ${name} с признаком «${kind}» не подтверждает личную запись`,()=>{
      const field = n(name,text);
      if (kind==='nil') field.getAttributeNS = (ns,key)=>
        ns==='http://www.w3.org/2001/XMLSchema-instance' && key==='nil' ? 'true' : null;
      else field.children.push(n('Other',text));
      check(current,response([body('HTML','false','cid:private')],id(),'Best',undefined,field),snapshot,unbound);
    });
}

test('явный отказ Read важнее canRead и сведений о вложениях в обоих режимах',()=>{
  for(const mode of ['Text','Best'])for(const fields of [[n('Read','false')],[n('Read','1'),n('Read','0')],
    [{...n('Read','true'),getAttributeNS:()=> 'true'}],[{...n('Read','true'),children:[n('Other')]}]]){
    const reply=response([body('HTML','false','cid:private')],id(),mode,fields);
    check(current,reply,snapshot,denied);
  }
});

test('Независимые подтверждения обязательны до разбора ответа',()=>{
  let reads = 0;
  const reply = {...response(),get parser(){reads++;throw Error();}};
  for (const key of ['canRead','personal','complete','mailboxKey','itemId','changeKey']) {
    const {[key]:valid,...rest} = current;
    for (const source of [rest,{...rest,[key]:false},Object.assign(Object.create({[key]:valid}),rest),
      Object.defineProperty({...rest},key,{get(){reads++;return valid;}})])
      check(source,reply,snapshot,key==='canRead'?'Право на чтение не подтверждено.':unbound);
  }
  assert.equal(reads,0);
});

test('Непривязанные вложения не дают конкретных причин; содержимое не читается',()=>{
  const missing = 'Сведения о вложениях не подтверждены.';
  for (const key of ['mailboxKey','itemId','changeKey'])
    check(current,response(),{...snapshot,[key]:'other'},unknown,missing);
  let reads = 0;
  const extra = structuredClone(snapshot);
  Object.defineProperty(extra.attachments[0],'Content',{get(){reads++;throw Error();}});
  check(current,response(),extra,unknown,missing);
  check(current,response(),null,unknown,missing);
  assert.equal(reads,0);
});
