'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs');
const scope = vm.createContext({structuredClone});
for (const name of ['core','meeting-wire','meeting-controller','personal-file-query','personal-file-metadata',
  'personal-file-response','personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice',
  'personal-file-panel','personal-file-session'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope,{filename:name});
const {soap,m,t,wrap} = scope.Ews;
const query = wrap('<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>' +
  '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="e&amp;1"/></m:ItemIds></m:GetItem>');
const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
  ({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k] ?? null});
const leaf = (name,text) => el(t,name,[],{},text);
function response(op,box) {
  const msg = el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),box],{ResponseClass:'Success'});
  const result = el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
  return {documentElement:el(soap,'Envelope',[el(soap,'Body',[result])])};
}
const requests = ['hidden','second&amp;2'].map(id=>wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
const bytes = [Buffer.from([0,255,1,2]),Buffer.from([3,4,128,0])];
const hash = data => createHash('sha256').update(data).digest('hex');
function fixture(other=false) {
  const row = {id:other?'e&2':'e&1',ck:'v',title:'План',a:'2030-07-15T09:00:00Z',b:'2030-07-15T10:00:00Z',
    itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
  const b = {key:other?'box2':'box',email:other?'two@example.invalid':'me@example.invalid',
    rows:[row],gen:3,ready:true,c:{getProperty:()=>false}};
  const itemQuery = other ? query.replace('e&amp;1','e&amp;2') : query;
  const proof = {mailboxKey:b.key,itemId:row.id,owner:b.email,changeKey:row.ck,generation:7,
    personal:true,complete:true,canRead:true};
  const id = el(t,'ItemId',[],{Id:row.id,ChangeKey:row.ck});
  const file = [el(t,'AttachmentId',[],{Id:other?'second&2':'hidden'}),leaf('Name','План'),leaf('Size','4'),
    leaf('IsInline','false'),leaf('ContentType','text/plain')];
  const attachments = el(t,'Attachments',[el(t,'FileAttachment',file)]);
  const card = [id,el(t,'ParentFolderId',[],{Id:'cal'}),leaf('CalendarItemType','Single'),
    leaf('IsMeeting','false'),leaf('IsCancelled','false'),leaf('IsAllDayEvent','false'),
    leaf('Start',row.a),leaf('End',row.b),leaf('HasAttachments','true'),attachments];
  const metadata = [id,leaf('HasAttachments','true'),attachments];
  const f = {b,row,proof,card,metadata,file,calls:[],current:b,folder:'cal'};
  const parser = {parseFromString(xml) {
    if (xml==='<folder/>') return response('GetFolder',el(m,'Folders',[el(t,'CalendarFolder',[
      el(t,'FolderId',[],{Id:'cal'})])]));
    if (xml==='<selected/>') return response('GetFolder',el(m,'Folders',[el(t,'CalendarFolder',[
      el(t,'FolderId',[],{Id:f.folder})])]));
    if (xml==='<card/>' || xml==='<metadata/>') return response('GetItem',el(m,'Items',[
      el(t,'CalendarItem',xml==='<card/>'?card:metadata)]));
    const i = ['<first/>','<second/>'].indexOf(xml);
    if (i>=0) return response('GetAttachment',el(m,'Attachments',[el(t,'FileAttachment',[
      el(t,'AttachmentId',[],{Id:i?'second&2':'hidden',RootItemId:row.id,RootItemChangeKey:f.version ?? 'v'}),
      leaf('Size',f.size ?? '4'),leaf('Content',bytes[i].toString('base64'))])]));
    throw Error('Неизвестный ответ');
  }};
  f.ctl = new scope.MeetingController({binding:k=>k===b.key?f.current:null,offline:()=>false,
    ownerStillMatches:()=>true,parser:()=>parser,credentials:async()=>{},
    call(binding,auth,op,body) {
      f.calls.push([binding,op,body]);
      if (op==='GetFolder') return body.includes(b.email)?'<selected/>':'<folder/>';
      if (op==='GetItem' && body===scope.MeetingWire.personalReadRequest(row.id,true,true))
        return f.inspect ? f.inspect() : '<card/>';
      if (op==='GetItem' && body===itemQuery) return f.fetch ? f.fetch() : '<metadata/>';
      if (op==='GetAttachment' && requests.includes(body))
        return f.download ? f.download() : ['<first/>','<second/>'][requests.indexOf(body)];
      throw Error('Неизвестный запрос');
    }});
  f.owner = receive => scope.PersonalFileOwner(f.ctl,()=>f.proof,receive);
  return f;
}

async function waitForStart(started,pending) {
  let timer;
  try {
    const timeout = new Promise((_,reject)=>{
      timer = setTimeout(()=>reject(Error('Запрос не начался')),1000);
    });
    assert.equal(await Promise.race([started.promise,pending.then(()=>false),timeout]),true);
  } finally { clearTimeout(timer); }
}

function mountPanel(receive) {
  const f = fixture(), messages = [], focus = [];
  f.metadata[2].children.push(el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:'second&2'}),...f.file.slice(1)]));
  const ui = vm.createContext({structuredClone(value) {
    messages.push(structuredClone(value));
    return structuredClone(value);
  }});
  vm.runInContext(fs.readFileSync('xpi/personal-file-panel.js','utf8'),ui);
  class Element {
    constructor(tag) { this.tag = tag; }
    get ownerDocument() { return doc; }
    setAttribute(k,v) { this[k] = v; }
    replaceChildren(...nodes) { this.nodes = nodes; }
    focus() { focus.push(this); }
    click() { return this.onclick(); }
  }
  const doc = {createElement:tag=>new Element(tag)}, root = new Element('div');
  const owner = f.owner(receive);
  ui.PersonalFilePanel(root,owner,true);
  const [open] = root.nodes;
  assert.equal(open.textContent,'Открыть файлы');
  assert.deepEqual(root.nodes,[open]);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(messages,[]);
  const W = scope.MeetingWire, item = [f.b,'GetItem',query];
  const opening = [[f.b,'GetFolder',W.folderRequest('calendar','')],
    [f.b,'GetFolder',W.folderRequest('calendar',f.b.email)],
    [f.b,'GetItem',W.personalReadRequest(f.row.id,true,true)],item];
  function screen(text) {
    const [section] = root.nodes, [close,list] = section.nodes;
    const labels = receive ? ['Сравнить метаданные','Прочитать файл'] : ['Сравнить метаданные'];
    const buttons = [1,2].flatMap(n=>labels.map(label=>({tag:'button',type:'button',
      textContent:`${label} №${n}: План (4 Б)`})));
    assert.deepEqual(list.nodes.map(({onclick,disabled,...node})=>node),
      [...buttons,{tag:'div',role:'status',...(text ? {textContent:text} : {})}]);
    return {section,close,list,second:list.nodes.at(-2),status:list.nodes.at(-1)};
  }
  return {f,owner,root,open,screen,focus,messages,opening,item};
}

const shown = {opening:1,files:[{name:'План',size:4},{name:'План',size:4}]};
const choice = {opening:1,index:1};

function referencePair() {
  const f = fixture(), received = [];
  const attachments = ['hidden','second&2'].map(id=>({id,kind:'file',inline:false,name:'План',size:4,type:'text/plain'}));
  const reference = {mailboxKey:'box',itemId:'e&1',changeKey:'v',personal:true,complete:true,attachments};
  f.card.at(-1).children.push(el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:'second&2'}),...f.file.slice(1)]));
  f.metadata[2] = el(t,'Attachments',f.card.at(-1).children.slice());
  const owner = sample => scope.PersonalFileOwner(f.ctl,()=>f.proof,file=>received.push(file),sample);
  return {f,reference,received,owner};
}

test('B33: две равные подписи, обратный порядок ID уже в первом минимальном GetItem',async()=>{
  const {f,reference,received,owner} = referencePair();
  f.metadata[2].children.reverse();
  const port = await owner(reference).inspect();
  assert.equal(await port.open(),null);
  assert.equal(await port.read(1,1),false);
  assert.deepEqual(f.calls.slice(3),[[f.b,'GetItem',query]]);
  assert.deepEqual(received,[]);
});

for (const [label,change] of [
  ['порядок',rows=>rows.reverse()],
  ['ID соседа',rows=>rows[0].children[0]=el(t,'AttachmentId',[],{Id:'other'})],
  ['число строк',rows=>rows.shift()],
  ['вид соседа',rows=>rows[0].localName='ItemAttachment'],
  ['имя соседа',rows=>rows[0].children[1]=leaf('Name','план')],
  ['размер соседа',rows=>rows[0].children[2]=leaf('Size','5')],
  ['IsInline соседа',rows=>rows[0].children[3]=leaf('IsInline','true')],
  ['тип соседа',rows=>rows[0].children[4]=leaf('ContentType','text/html')]
]) test(`B34: после открытия изменён список (${label})`,async()=>{
  const {f,reference,received,owner} = referencePair();
  const port = await owner(reference).inspect();
  assert.deepEqual(structuredClone(await port.open()),shown);
  change(f.metadata[2].children);
  const compare = await port.compare(1,1), read = await port.read(1,1);
  assert.deepEqual([compare,read,received.length],[false,false,0]);
  const item = [f.b,'GetItem',query];
  assert.deepEqual(f.calls.slice(3),[item,item,item]);
});

test('Образец: ключи, число и каждое поле второй строки проверяются до показа',async()=>{
  for (const change of [s=>s.mailboxKey='other',s=>s.itemId='other',s=>s.changeKey='other',
    s=>s.attachments.pop(),...[{id:'other'},{kind:'item'},{inline:true},{name:'план'},{size:5},{type:'text/html'},
      {type:'text/*'}].map(patch=>s=>Object.assign(s.attachments[1],patch))]) {
    const {f,reference,received,owner} = referencePair();
    change(reference);
    const port = await owner(reference).inspect();
    assert.equal(await port.open(),null);
    assert.equal(await port.read(1,0),false);
    assert.deepEqual(f.calls.slice(3),[[f.b,'GetItem',query]]);
    assert.deepEqual(received,[]);
  }
});

test('Явный undefined, неполный образец и геттеры отклоняются без чтения',async()=>{
  let calls = 0;
  const getter = {get(){calls++;return 'hidden';}};
  for (const change of [()=>undefined,s=>({...s,complete:false}),s=>Object.defineProperty(s,'attachments',getter),
    s=>{Object.defineProperty(s.attachments,1,getter);return s;},
    s=>{Object.defineProperty(s.attachments[0],'id',getter);return s;}]) {
    const {f,reference,owner} = referencePair();
    assert.equal(await owner(change(reference)).inspect(),null);
    assert.deepEqual(f.calls,[]);
  }
  assert.equal(calls,0);
});

test('Образец фиксируется до source; подмена под ответ и изменение при выдаче не проходят',async()=>{
  const {f,reference} = referencePair();
  f.metadata[2].children.reverse();
  const reversed = reference.attachments.slice().reverse();
  const host = scope.PersonalFileOwner(f.ctl,()=>{
    reference.attachments = reversed;
    return f.proof;
  },undefined,reference);
  assert.equal(await host.inspect(),null);
  assert.deepEqual(f.calls,[]);
  const pair = referencePair(), port = await pair.owner(pair.reference).inspect();
  assert.deepEqual(structuredClone(await port.open()),shown);
  assert.equal(await port.read(1,1),true);
  assert.deepEqual(Buffer.from(pair.received[0].base64,'base64'),bytes[1]);
  let cleared = 0;
  assert.equal(port.watch(1,()=>cleared++),true);
  pair.f.download = () => { pair.reference.attachments[0].type = 'text/html'; return '<second/>'; };
  assert.equal(await port.read(1,1),false);
  assert.equal(cleared,1);
  assert.equal(pair.received.length,1);
  pair.reference.attachments[0].type = 'text/plain';
  assert.equal(await port.open(),null);
});

test('Оба GetFolder и карточка указывают cal, но proof другой папки запрещает уже запрос карточки',async()=>{
  const received = [], {f,owner,opening} = mountPanel(file=>received.push(file));
  f.proof.folderId = 'other';
  const port = await owner.inspect();
  assert.deepEqual(f.calls,opening.slice(0,2));
  assert.equal(port,null);
  assert.deepEqual(received,[]);
});

test('Некорректный folderId не равен отсутствующему; getter не вызывается',async()=>{
  let calls = 0;
  for (const descriptor of [{get(){calls++;return 'cal';}},...[undefined,null,1,'',' cal','a\0b','a'.repeat(4097)].map(value=>({value}))]) {
    const f = fixture();
    Object.defineProperty(f.proof,'folderId',descriptor);
    assert.equal(await f.owner().inspect(),null);
    assert.deepEqual(f.calls,[]);
  }
  assert.equal(calls,0);
});

test('Смена или потеря folderId при задержанном ответе отзывает чтение №2 без выдачи',async()=>{
  for (const stage of ['fetch','download']) {
    const received = [], {f,owner,opening,item} = mountPanel(file=>received.push(file));
    f.proof.folderId = 'cal';
    const port = await owner.inspect();
    assert.deepEqual(structuredClone(await port.open()),shown);
    const started = Promise.withResolvers(), late = Promise.withResolvers();
    f[stage] = () => { started.resolve(true); return late.promise; };
    const pending = port.read(1,1);
    await waitForStart(started,pending);
    const prefix = [...opening,item];
    if (stage==='download') prefix.push([f.b,'GetAttachment',requests[1]]);
    assert.deepEqual(f.calls,prefix);
    if (stage==='download') f.proof.folderId = 'other';
    else delete f.proof.folderId;
    late.resolve(stage==='download'?'<second/>':'<metadata/>');
    assert.equal(await pending,false);
    f.proof.folderId = 'cal';
    assert.equal(await port.open(),null);
    assert.deepEqual(f.calls,prefix);
    assert.deepEqual(received,[]);
  }
});

test('Совпавший folderId: получатель видит только файл №2',async()=>{
  const received = [], {f,open,screen,opening,item,messages} = mountPanel(file=>{
    received.push(hash(Buffer.from(file.base64,'base64')));
  });
  f.proof.folderId = 'cal';
  await open.click();
  await screen().second.click();
  assert.deepEqual(f.calls,[...opening,item,[f.b,'GetAttachment',requests[1]]]);
  assert.deepEqual(received,[hash(bytes[1])]);
  assert.deepEqual(messages,[shown,choice,true]);
});

test('D11: Escape во время GetAttachment №2, повторное открытие у того же владельца и SHA-256',async()=>{
  const received = [];
  const {f,root,open,screen,focus,messages,opening,item} = mountPanel(file=>{
    received.push(hash(Buffer.from(file.base64,'base64')));
  });
  await open.click();
  const old = screen(), started = Promise.withResolvers(), late = Promise.withResolvers();
  assert.deepEqual(f.calls,opening);
  assert.deepEqual(messages,[shown]);
  f.download = () => { started.resolve(true); return late.promise; };
  const pending = old.second.click();
  await waitForStart(started,pending);
  screen('№2: чтение…');
  const cycle = [...opening,item,[f.b,'GetAttachment',requests[1]]];
  assert.deepEqual(f.calls,cycle);
  assert.deepEqual(messages,[shown,choice]);
  let prevented = false, stopped = false;
  old.section.onkeydown({key:'Escape',preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
  assert.ok(prevented && stopped);
  assert.deepEqual(old.list.nodes,[]);
  assert.deepEqual(root.nodes,[open]);
  assert.equal(focus.at(-1),open);
  assert.deepEqual(received,[]);

  f.download = null;
  await open.click();
  const fresh = screen();
  assert.notEqual(fresh.section,old.section);
  assert.deepEqual(f.calls,[...cycle,...opening]);
  late.resolve('<second/>');
  await pending;
  old.second.disabled = false;
  await old.second.click();
  assert.equal(screen().section,fresh.section);
  assert.equal(old.status.textContent,'№2: чтение…');
  assert.deepEqual(focus,[old.close,open,fresh.close]);
  assert.deepEqual(received,[]);
  assert.deepEqual(messages,[shown,choice,shown,false]);
  assert.deepEqual(f.calls,[...cycle,...opening]);
  await fresh.second.click();
  screen('№2: файл прочитан.');
  assert.deepEqual(f.calls,[...cycle,...cycle]);
  assert.deepEqual(received,[hash(bytes[1])]);
  assert.deepEqual(messages,[shown,choice,shown,false,choice,true]);
  assert.equal(focus.at(-1),fresh.second);
});

test('D11: без получателя даже при подтверждении доступно только сравнение',async()=>{
  const {f,open,screen,messages,opening,item} = mountPanel();
  await open.click();
  assert.deepEqual(f.calls,opening);
  await screen().second.click();
  screen('№2: метаданные совпадают.');
  assert.deepEqual(f.calls,[...opening,item]);
  assert.deepEqual(messages,[shown,choice,true]);
});

test('Контрпример: успешная карточка даже с полным обзором не доказывает право чтения',async()=>{
  const f = fixture();
  const view = await f.ctl.personalInspect('box','e&1');
  assert.deepEqual(structuredClone(view.attachmentInfo),{partial:false,files:[{name:'План',size:4}]});
  for (const k of ['canRead','changeKey','generation','itemId']) assert.equal(Object.hasOwn(view,k),false);
  f.proof.canRead = false;
  assert.equal(await f.owner().inspect({...f.proof,canRead:true}),null);
  assert.equal(f.calls.length,3);
});

test('Контрпример: одинаковые имя и размер не определяют байты; получателя задаёт только хост',async()=>{
  const f = fixture(), received = [];
  f.metadata[2].children.push(el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:'second&2'}),...f.file.slice(1)]));
  const port = await f.owner(file=>received.push(structuredClone(file))).inspect();
  const data = structuredClone(await port.open());
  assert.deepEqual(data,{opening:1,files:[{name:'План',size:4},{name:'План',size:4}]});
  assert.equal(typeof port.read,'function');
  const expected = [[f.b,'GetItem',query]];
  assert.equal(await port.read(data.opening,'hidden'),false);
  assert.deepEqual(received,[]);
  for (const i of [1,0]) {
    assert.equal(await port.read(data.opening,i,()=>assert.fail('Получатель страницы')),true);
    expected.push([f.b,'GetItem',query],[f.b,'GetAttachment',requests[i]]);
    assert.deepEqual(f.calls.slice(3),expected);
    const actual = Buffer.from(received.at(-1).base64,'base64');
    assert.deepEqual(actual,bytes[i]);
    assert.equal(hash(actual),hash(bytes[i]));
  }
  assert.equal(received.length,2);
});

test('Контрпример: клик №1 при открытии 1 в двух ящиках; возврат не возобновляет чтение',async()=>{
  for (const stage of ['fetch','download']) {
    const a = fixture(), b = fixture(true), received = [];
    let selected = a;
    for (const f of [a,b]) {
      f.host = scope.PersonalFileOwner(f.ctl,()=>selected.proof,file=>{
        received.push([f.b.key,hash(Buffer.from(file.base64,'base64'))]);
      });
    }
    class Element {
      constructor(tag) { this.tag = tag; }
      setAttribute(k,v) { this[k] = v; }
    }
    const root = {ownerDocument:{createElement:tag=>new Element(tag)},
      replaceChildren(...nodes){this.nodes=nodes;}};
    const screen = status => {
      const expected = ['Сравнить метаданные','Прочитать файл'].map(label=>({
        tag:'button',type:'button',textContent:`${label} №1: План (4 Б)`}));
      assert.deepEqual(root.nodes.map(({onclick,disabled,...node})=>node),
        [...expected,{tag:'div',role:'status',...status}]);
    };
    async function open(f) {
      const previous = selected;
      selected = f;
      previous.host.recheck();
      if (previous!==f) assert.deepEqual(root.nodes,[]);
      const port = await f.host.inspect(), actions = [];
      let data;
      const page = scope.PersonalFilePage(root,{...port,
        async open() { data = await port.open(); return data; },
        async read(...args) {
          const result = await port.read(...args);
          actions.push([args,result]);
          return result;
        }
      },true);
      await page.open();
      assert.deepEqual(structuredClone(data),{opening:1,files:[{name:'План',size:4}]});
      screen();
      const [compare,read] = root.nodes;
      return {port,actions,compare,read};
    }
    const old = await open(a), started = Promise.withResolvers(), late = Promise.withResolvers();
    a[stage] = () => { started.resolve(true); return late.promise; };
    const pending = old.read.onclick();
    await waitForStart(started,pending);
    screen({textContent:'№1: чтение…'});
    const item = [a.b,'GetItem',query], attachment = [a.b,'GetAttachment',requests[0]];
    const before = [item,item];
    if (stage==='download') before.push(attachment);
    assert.deepEqual(a.calls.slice(3),before);

    const other = await open(b), second = [b.b,'GetItem',query.replace('e&amp;1','e&amp;2')];
    assert.deepEqual(received,[]);
    assert.deepEqual(b.calls.slice(3),[second]);
    await other.read.onclick();
    assert.deepEqual(other.actions,[[[1,0],true]]);
    assert.deepEqual(b.calls.slice(3),[second,second,[b.b,'GetAttachment',requests[1]]]);
    const expected = [[b.b.key,hash(bytes[1])]];
    assert.deepEqual(received,expected);
    screen({textContent:'№1: файл прочитан.'});

    a[stage] = null;
    a.proof.generation++;
    assert.deepEqual(a.calls.slice(3),before);
    const reopened = a.calls.length+3; // Два GetFolder и карточка при новом inspect.
    const fresh = await open(a), nodes = root.nodes;
    late.resolve(stage==='fetch'?'<metadata/>':'<first/>');
    await pending;
    assert.deepEqual(old.actions,[[[1,0],false]]);
    for (const stale of [old,other]) {
      for (const button of [stale.compare,stale.read]) {
        button.disabled = false;
        await button.onclick();
      }
      assert.equal(await stale.port.read(1,0),false);
      assert.equal(await stale.port.open(),null);
      stale.port.revoke();
    }
    assert.equal(root.nodes,nodes);
    screen();
    assert.deepEqual(received,expected);
    assert.equal(b.calls.length,6);
    assert.deepEqual(a.calls.slice(reopened),[item]);
    await fresh.read.onclick();
    assert.deepEqual(fresh.actions,[[[1,0],true]]);
    assert.deepEqual(a.calls.slice(reopened),[item,item,attachment]);
    assert.deepEqual(received,[...expected,[a.b.key,hash(bytes[0])]]);
    screen({textContent:'№1: файл прочитан.'});
  }
});

test('Только явное открытие и сравнение: точный GetItem выбранной записи без данных страницы',async()=>{
  const f = fixture(), owner = f.owner();
  assert.deepEqual(f.calls,[]);
  const fake = {mailboxKey:'other',itemId:'wrong',changeKey:'bad',generation:9};
  const port = await owner.inspect(fake);
  assert.deepEqual(Object.keys(port).sort(),['compare','open','revoke','watch']);
  assert.deepEqual(f.calls.map(c=>c[1]),['GetFolder','GetFolder','GetItem']);
  assert.equal(await port.compare(1,0),false);
  const data = structuredClone(await port.open(fake));
  assert.deepEqual(data,{opening:1,files:[{name:'План',size:4}]});
  assert.deepEqual(f.calls.slice(3),[[f.b,'GetItem',query]]);
  assert.equal(await port.compare(data.opening,0,fake),true);
  assert.deepEqual(f.calls.slice(3),[[f.b,'GetItem',query],[f.b,'GetItem',query]]);
});

test('Независимые доказательства обязательны; отказ контроллера не заменяется обзором',async()=>{
  for (const patch of [{owner:'other@example.invalid'},{changeKey:'bad'},{generation:-1},{complete:false},
    {personal:false},{canRead:1},{mailboxKey:'other'},{itemId:'missing'}]) {
    const f = fixture();
    Object.assign(f.proof,patch);
    assert.equal(await f.owner().inspect(),null);
    assert.deepEqual(f.calls,[]);
  }
  for (const change of [f=>f.folder='other',f=>f.card[3]=leaf('IsMeeting','true'),
    f=>f.card[0]=el(t,'ItemId',[],{Id:'e&1',ChangeKey:'new'}),f=>f.row.guests.push('guest')]) {
    const f = fixture();
    change(f);
    assert.equal(await f.owner().inspect(),null);
    assert.ok(!f.calls.some(c=>c[2]===query));
  }
});

test('Минимальный ответ: чужое событие, версия, неполные данные, ответ карточки и отказ транспорта',async()=>{
  for (const change of [f=>f.metadata[0]=el(t,'ItemId',[],{Id:'other',ChangeKey:'v'}),
    f=>f.metadata[0]=el(t,'ItemId',[],{Id:'e&1',ChangeKey:'new'}),f=>f.file.pop(),
    f=>f.fetch=()=>'<card/>',f=>f.fetch=()=>{throw Error('offline');}]) {
    const f = fixture(), port = await f.owner().inspect();
    change(f);
    assert.equal(await port.open(),null);
    assert.deepEqual(f.calls.slice(3),[[f.b,'GetItem',query]]);
  }
});

test('Повторная проверка очищает страницу до ответа, старая кнопка и порт не оживают',async()=>{
  const f = fixture(), owner = f.owner(), port = await owner.inspect();
  const root = {ownerDocument:{createElement:()=>({setAttribute(){}})},replaceChildren(...nodes){this.nodes=nodes;}};
  const page = scope.PersonalFilePage(root,port,false);
  await page.open();
  assert.equal(root.nodes.length,2);
  const [button] = root.nodes;
  const late = Promise.withResolvers(), started = Promise.withResolvers();
  f.inspect = () => { started.resolve(true); return late.promise; };
  const pending = owner.inspect();
  assert.deepEqual(root.nodes,[]);
  await waitForStart(started,pending);
  f.inspect = null;
  owner.revoke();
  f.proof.generation++;
  const fresh = await owner.inspect();
  const {opening} = await fresh.open();
  late.resolve('<card/>');
  assert.equal(await pending,null);
  const count = f.calls.length;
  await button.onclick();
  assert.equal(await port.open(),null);
  assert.equal(await port.compare(opening,0),false);
  page.revoke();
  assert.equal(f.calls.length,count);
  assert.equal(await fresh.compare(opening,0),true);
});

test('Смена прав, выбора, поколения или привязки во время GetItem необратима',async()=>{
  for (const change of [f=>f.proof.canRead=false,f=>f.proof.itemId='other',f=>f.proof.generation++,
    f=>f.proof.owner='other@example.invalid',f=>f.b.gen++,f=>f.row.ck='next',f=>f.current={...f.b}]) {
    const f = fixture(), owner = f.owner(), port = await owner.inspect();
    const {opening} = await port.open();
    let cleared = 0;
    assert.equal(port.watch(opening,()=>cleared++),true);
    const late = Promise.withResolvers(), started = Promise.withResolvers();
    f.fetch = () => { started.resolve(true); return late.promise; };
    const pending = port.compare(opening,0);
    await waitForStart(started,pending);
    const saved = {...f.proof};
    change(f);
    owner.recheck();
    assert.equal(cleared,1);
    Object.assign(f.proof,saved);
    f.current = f.b;
    f.b.gen = 3;
    f.row.ck = 'v';
    late.resolve('<metadata/>');
    assert.equal(await pending,false);
    assert.equal(await port.open(),null);
    assert.equal(f.calls.length,5);
  }
});

test('Без подтверждения версии, прав или размера файл не выдаётся',async()=>{
  for (const change of [f=>f.metadata[0]=el(t,'ItemId',[],{Id:'e&1'}),
    f=>f.file[2]=leaf('Size','52428801'),f=>f.version='next',f=>f.size='52428801']) {
    const f = fixture(), received = [], port = await f.owner(file=>received.push(file)).inspect();
    const {opening} = await port.open();
    change(f);
    assert.equal(await port.read(opening,0),false);
    const expected = [[f.b,'GetItem',query]];
    if (f.version || f.size) expected.push([f.b,'GetAttachment',requests[0]]);
    assert.deepEqual(f.calls.slice(4),expected);
    assert.deepEqual(received,[]);
  }
});

test('Потеря прав или версии во время GetAttachment исключает даже запоздалую выдачу',async()=>{
  for (const change of [f=>f.proof.canRead=false,f=>f.row.ck='next']) {
    const f = fixture(), received = [], port = await f.owner(file=>received.push(file)).inspect();
    const {opening} = await port.open();
    const started = Promise.withResolvers(), late = Promise.withResolvers();
    f.download = () => { started.resolve(true); return late.promise; };
    const pending = port.read(opening,0);
    await waitForStart(started,pending);
    change(f);
    late.resolve('<first/>');
    assert.equal(await pending,false);
    assert.deepEqual(received,[]);
    assert.equal(await port.open(),null);
  }
});
