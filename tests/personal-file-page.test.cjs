'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs');
const owner = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice','personal-file-session'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),owner,{filename:name});
const source = fs.readFileSync('xpi/personal-file-panel.js','utf8');
const ui = new vm.Script(source);

test('Контрпример: статическая панель не подключает личного получателя и приватные модули',async()=>{
  const scope = vm.createContext({structuredClone});
  ui.runInContext(scope);
  assert.equal(typeof scope.PersonalFilePage,'function');
  assert.equal(typeof scope.PersonalFilePanel,'function');
  assert.equal(typeof scope.PersonalFileChoiceUI,'undefined');
  assert.doesNotMatch(source,/PersonalFile(?:Choice|Session|Owner|Read|Query|Metadata|Response|Check|Recheck)|\b(?:receive|bytes|base64|Buffer|Uint8Array|ArrayBuffer|atob|require|process|module|exports|import|browser|Ews)\b/i);
  const doc = {createElement:()=>({ownerDocument:doc,focus(){},setAttribute(){},
    replaceChildren(...nodes){this.children=nodes;}})};
  const root = doc.createElement(), calls = [];
  const port = {open:()=>({opening:7,files:[{name:'План',size:4}]}),watch:()=>true,
    compare(...args){calls.push(['compare',...args]);return true;},
    read(...args){calls.push(['read',...args]);return true;},revoke(){calls.push(['revoke']);}};
  const panel = scope.PersonalFilePanel(root,{inspect:()=>port},true);
  await root.children[0].onclick();
  const [compare,read,status] = root.children[0].children[1].children;
  await compare.onclick();
  await read.onclick();
  assert.equal(status.textContent,'№1: файл прочитан.');
  panel.revoke();
  await read.onclick();
  assert.deepEqual(calls,[['compare',7,0],['read',7,0],['revoke']]);
  assert.deepEqual(root.children,[]);
});
const {soap,m,t,wrap} = owner.Ews;
const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
  ({namespaceURI,localName,children,getAttribute:k=>attrs[k] ?? null,textContent});
const leaf = (name,text) => el(t,name,[],{},text);
function response(op,box) {
  const msg = el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),box],{ResponseClass:'Success'});
  const result = el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
  return {documentElement:el(soap,'Envelope',[el(soap,'Body',[result])])};
}
const bytes = [Buffer.from([0,255,1,2]),Buffer.from([3,4,128,0])];
const hash = data => createHash('sha256').update(data).digest('hex');
const itemQuery = owner.PersonalFileQuery('hidden-event');
const queries = ['hidden-A','hidden-B'].map(id=>wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
function fixture(confirmed=true,transport=true) {
  const f = {calls:[],hashes:[],focus:[],messages:[]};
  const proof = f.proof = {mailboxKey:'hidden-box',itemId:'hidden-event',changeKey:'hidden-v',generation:7,
    personal:true,complete:true,canRead:true};
  const ids = ['hidden-A','hidden-inline','hidden-B'];
  const rows = ids.map((Id,i)=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id}),leaf('Name','hidden-dir/План'),
    leaf('Size','4'),leaf('ContentType','application/octet-stream'),leaf('IsInline',String(i===1))]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:proof.itemId,ChangeKey:proof.changeKey}),
    leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const parser = {parseFromString(xml) {
    if (xml==='<item/>') return response('GetItem',el(m,'Items',[item]));
    const i = ['<first/>','<second/>'].indexOf(xml);
    const file = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:ids[2*i],RootItemId:proof.itemId,
      RootItemChangeKey:proof.changeKey}),leaf('Size','4'),leaf('Content',bytes[i].toString('base64'))]);
    return response('GetAttachment',el(m,'Attachments',[file]));
  }};
  const getItem = query => { f.calls.push(query); return f.item?.() ?? '<item/>'; };
  const getAttachment = query => {
    f.calls.push(query);
    return f.wait?.() ?? ['<first/>','<second/>'][queries.indexOf(query)];
  };
  const accept = result => { f.hashes.push(hash(Buffer.from(result.base64,'base64'))); };
  const port = f.port = owner.PersonalFileSessionPort(proof,()=>proof,getItem,parser,transport ? getAttachment : undefined,accept);
  const doc = {createElement:tag=>({tag,ownerDocument:doc,textContent:'',children:[],
    setAttribute(k,v){this[k]=v;},replaceChildren(...nodes){this.children=nodes;},focus(){f.focus.push(this);},
    click(){return this.onclick();},set innerHTML(v){assert.fail('Только текст');}})};
  f.root = doc.createElement('div');
  const scope = vm.createContext({structuredClone(value){
    f.messages.push(structuredClone(value));
    return structuredClone(value);
  }});
  ui.runInContext(scope);
  f.ui = scope;
  f.revokes = 0;
  f.page = scope.PersonalFilePage(f.root,{...port,revoke(){ f.revokes++; port.revoke(); },async open(){
    const data = await port.open();
    return f.delay ? f.delay(data) : data;
  }},confirmed);
  assert.deepEqual(f.calls,[]);
  return f;
}
function buttons(f,read=true) {
  const nodes = f.root.children.slice(0,-1);
  assert.equal(f.root.children.at(-1).role,'status');
  assert.equal(nodes.length,read ? 4 : 2);
  return (read ? ['Сравнить метаданные','Прочитать файл'] : ['Сравнить метаданные']).map(label=>[1,2].map(n=>{
    const b = nodes.find(node=>node.textContent===`${label} №${n}: План (4 Б)`);
    assert.equal(b.tag,'button');
    assert.equal(b.type,'button');
    return b;
  }));
}

test('Контрпример: подтверждение без метода read не даёт кнопку чтения',async()=>{
  const f = fixture();
  const {read,...port} = f.port;
  await f.ui.PersonalFilePage(f.root,port,true).open();
  const [compare] = buttons(f,false);
  await compare[0].click();
  assert.deepEqual(f.calls,[itemQuery,itemQuery]);
});

test('Контрпример: recheck владельца после показа убирает имена без обратного отзыва',async()=>{
  for (const change of [{canRead:false},{mailboxKey:'other'},{changeKey:'v2'},{generation:8}]) {
    const f = fixture();
    await f.page.open();
    const old = buttons(f)[1][0];
    let clears = 0;
    f.root.replaceChildren = function(...nodes){ clears++; this.children = nodes; };
    Object.assign(f.proof,change);
    f.port.recheck();
    f.port.recheck();
    assert.equal(f.root.children.length,0);
    assert.equal(clears,1);
    assert.equal(f.revokes,0);
    await old.click();
    assert.deepEqual(f.calls,[itemQuery]);
    assert.deepEqual(f.focus,[]);
    assert.deepEqual(f.hashes,[]);
  }
});

test('Отложенное чтение: отказ, отзыв владельцем и поздний ответ после нового открытия',async()=>{
  for (const mode of ['denied','reject','revoke','reopen']) for (const fail of [true,false]) {
    if (mode==='reject' && !fail) continue;
    const f = fixture(), started = Promise.withResolvers(), reply = Promise.withResolvers();
    f.wait = () => { started.resolve(true); return reply.promise; };
    await f.page.open();
    const old = buttons(f)[1][0], status = f.root.children.at(-1);
    const pending = old.click();
    assert.equal(await Promise.race([started.promise,pending]),true);
    const before = status.textContent;
    if (mode==='denied') f.proof.canRead = false;
    if (mode==='revoke') f.port.revoke();
    if (mode==='reopen') await f.page.open();
    const fresh = mode==='reopen' && buttons(f)[0][0];
    if (fail) reply.reject(Error('отказ'));
    else reply.resolve('<first/>');
    await pending;
    assert.equal(status.textContent,before);
    assert.deepEqual(f.focus,[]);
    assert.deepEqual(f.hashes,[]);
    if (fresh) {
      assert.equal(buttons(f)[0][0],fresh);
      await fresh.click();
      assert.deepEqual(f.focus,[fresh]);
    } else assert.equal(f.root.children.length,0);
  }
});

test('Без транспорта recheck сохраняет сравнение до смены поколения',async()=>{
  const f = fixture(false,false);
  await f.page.open();
  f.port.recheck();
  const button = buttons(f,false)[0][0];
  await button.click();
  assert.equal(f.root.children.at(-1).textContent,'№1: метаданные совпадают.');
  f.proof.generation++;
  f.port.recheck();
  assert.equal(f.root.children.length,0);
  assert.deepEqual(f.calls,[itemQuery,itemQuery]);
  assert.deepEqual(f.hashes,[]);
});

test('Контрпример: наличие port.read без транспорта не даёт кнопку чтения',async()=>{
  for (const transport of [false,true]) {
    const f = fixture(false,transport);
    await f.page.open();
    const [compare] = buttons(f,false);
    await compare[1].click();
    assert.deepEqual(f.calls,[itemQuery,itemQuery]);
    assert.equal(f.root.children.at(-1).textContent,'№2: метаданные совпадают.');
    assert.deepEqual(f.hashes,[]);
  }
});

test('Две одинаковые подписи: на странице только список, номер, индекс и исход; SHA-256 у получателя',async()=>{
  const f = fixture();
  assert.equal(await f.page.open(),undefined);
  const [compare,read] = buttons(f);
  const files = [{name:'План',size:4},{name:'План',size:4}];
  const expected = [{opening:1,files}], calls = [itemQuery];
  assert.deepEqual(f.messages,expected);
  for (const i of [1,0]) {
    const pending = read[i].click();
    assert.ok([...compare,...read].every(b=>b.disabled));
    await compare[i].click();
    assert.equal(await pending,undefined);
    calls.push(itemQuery,queries[i]);
    expected.push({opening:1,index:i},true);
    assert.deepEqual(f.messages,expected);
    assert.deepEqual(f.calls,calls);
    assert.equal(f.focus.at(-1),read[i]);
    assert.equal(f.root.children.at(-1).textContent,`№${i+1}: файл прочитан.`);
    const text = JSON.stringify([f.root,f.page]);
    for (const token of ['hidden-','<','base64',...bytes.map(b=>b.toString('base64'))]) assert.ok(!text.includes(token));
  }
  assert.deepEqual(f.hashes,[hash(bytes[1]),hash(bytes[0])]);
});

test('Отзыв во время GetAttachment исключает доставку, изменение статуса и возврат фокуса',async()=>{
  const f = fixture(), started = Promise.withResolvers(), reply = Promise.withResolvers();
  f.wait = () => { started.resolve(true); return reply.promise; };
  await f.page.open();
  const old = buttons(f)[1][1], status = f.root.children.at(-1);
  const pending = old.click();
  assert.equal(await Promise.race([started.promise,pending]),true);
  const before = status.textContent;
  f.page.revoke();
  assert.deepEqual(f.root.children,[]);
  reply.resolve('<second/>');
  await pending;
  await old.click();
  assert.equal(status.textContent,before);
  assert.deepEqual(f.calls,[itemQuery,itemQuery,queries[1]]);
  assert.deepEqual(f.hashes,[]);
  assert.deepEqual(f.focus,[]);
});

test('Отзыв после показа и позднее открытие: старая кнопка не действует даже на новом списке',async()=>{
  const f = fixture(), late = Promise.withResolvers();
  await f.page.open();
  const old = buttons(f)[1][0];
  f.page.revoke();
  assert.deepEqual(f.root.children,[]);
  assert.equal(await f.port.compare(1,0),false);
  await old.click();
  f.item = () => late.promise;
  const pending = f.page.open();
  f.item = null;
  await f.page.open();
  const fresh = buttons(f)[0][0];
  late.resolve('<item/>');
  await pending;
  await old.click();
  assert.equal(buttons(f)[0][0],fresh);
  assert.deepEqual(f.calls,[itemQuery,itemQuery,itemQuery]);
  assert.deepEqual(f.focus,[]);
  assert.deepEqual(f.hashes,[]);
  await fresh.click();
  assert.deepEqual(f.focus,[fresh]);
  assert.equal(f.root.children.at(-1).textContent,'№1: метаданные совпадают.');
});

test('Отзыв владельцем до доставки списка исключает показ имён',async()=>{
  const f = fixture(), ready = Promise.withResolvers(), release = Promise.withResolvers();
  f.delay = async data => { ready.resolve(data.opening); await release.promise; return data; };
  const pending = f.page.open();
  assert.equal(await Promise.race([ready.promise,pending]),1);
  f.proof.canRead = false;
  f.port.recheck();
  f.proof.canRead = true;
  release.resolve();
  await pending;
  assert.deepEqual(f.root.children,[]);
  assert.deepEqual(f.messages,[]);
});

test('Уже готовый список задержан до отзыва или нового показа',async()=>{
  for (const reopen of [false,true]) {
    const f = fixture(), ready = Promise.withResolvers(), release = Promise.withResolvers();
    f.delay = async data => { ready.resolve(data.opening); await release.promise; return data; };
    const pending = f.page.open();
    assert.equal(await Promise.race([ready.promise,pending]),1);
    f.delay = null;
    if (reopen) await f.page.open();
    else f.page.revoke();
    const shown = f.root.children;
    release.resolve();
    await pending;
    assert.equal(f.root.children,shown);
    if (reopen) {
      await buttons(f)[1][1].click();
      assert.deepEqual(f.hashes,[hash(bytes[1])]);
    } else assert.deepEqual(shown,[]);
  }
});

test('Отзыв при потере фокуса до чтения не вызывает порт',async()=>{
  const f=fixture();await f.page.open();
  const button=buttons(f)[0][0];
  Object.defineProperty(button,'disabled',{set(value){if(value)f.page.revoke();}});
  await button.click();
  assert.deepEqual(f.root.children,[]);assert.deepEqual(f.calls,[itemQuery]);
  assert.equal(f.messages.length,1);assert.deepEqual(f.focus,[]);
});

function mount(f,confirmed,inspect=()=>f.port) {
  const panel = f.ui.PersonalFilePanel(f.root,{inspect,revoke:f.port.revoke},confirmed);
  const [open] = f.root.children;
  assert.equal(open.tag,'button');
  assert.equal(open.type,'button');
  assert.equal(open.textContent,'Открыть файлы');
  return {panel,open};
}

test('Панель в VM: явное открытие, фокус, Escape и старые кнопки',async()=>{
  const f = fixture();
  let inspections = 0;
  const {open} = mount(f,true,()=>{ inspections++; return f.port; });
  assert.equal(inspections,0);
  await open.click();
  const [section] = f.root.children, [close,list] = section.children;
  assert.equal(close.tag,'button');
  assert.equal(close.type,'button');
  assert.equal(close.textContent,'Закрыть файлы');
  assert.deepEqual(f.focus,[close]);
  const old = buttons({root:list})[1][1];
  await old.click();
  assert.deepEqual(f.hashes,[hash(bytes[1])]);
  assert.equal(f.focus.at(-1),old);
  let prevented = false, stopped = false;
  section.onkeydown({key:'Escape',preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
  assert.ok(prevented && stopped);
  assert.deepEqual(list.children,[]);
  assert.equal(f.focus.at(-1),open);
  await open.click();
  const fresh = f.root.children[0];
  close.click();
  await old.click();
  assert.equal(f.root.children[0],fresh);
  assert.deepEqual(f.calls,[itemQuery,itemQuery,queries[1],itemQuery]);
  const count = f.focus.length;
  f.port.revoke();
  assert.deepEqual(f.root.children,[]);
  await open.click();
  assert.equal(inspections,2);
  assert.equal(f.focus.length,count);
});

for (const read of [false,true]) {
  const action = read ? 'чтение' : 'сравнение';
  for (const mode of ['кнопка','disabled','Закрыть','поле','blur','Escape','отзыв']) {
    test(`Панель: отложенное ${action}, фокус — ${mode}`,async()=>{
      for (const ok of [true,false]) {
        const f = fixture(), doc = f.root.ownerDocument;
        doc.body = doc.createElement('body');
        const create = doc.createElement;
        doc.createElement = tag => ({...create(tag),focus(){doc.activeElement=this; f.focus.push(this);}});
        const field = doc.createElement('input');
        const {open} = mount(f,true);
        await open.click();
        const [section] = f.root.children, [close,list] = section.children;
        const groups = buttons({root:list}), button = groups[Number(read)][1];
        const status = list.children.at(-1), progress = `№2: ${action}…`;
        let disabled = false;
        Object.defineProperty(button,'disabled',{
          get(){return disabled;},set(value){
            disabled = value;
            if (value && mode!=='кнопка' && mode!=='blur' && doc.activeElement===button)
              doc.activeElement = doc.body;
          }
        });
        const started = Promise.withResolvers(), reply = Promise.withResolvers();
        f[read ? 'wait' : 'item'] = ()=>{ started.resolve(true); return reply.promise; };
        button.focus();
        const pending = button.click();
        assert.equal(await Promise.race([started.promise,pending]),true);
        assert.equal(status.textContent,progress);
        assert.ok(groups.flat().every(b=>b.disabled));
        await groups[Number(!read)][0].click();
        const expected = [close,button];
        if (mode==='Закрыть' || mode==='Escape') { close.focus(); expected.push(close); }
        if (mode==='поле' || mode==='отзыв') { field.focus(); expected.push(field); }
        if (mode==='blur') doc.activeElement = doc.body;
        if (mode==='Escape') {
          section.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
          expected.push(open);
        }
        if (mode==='отзыв') f.port.revoke();
        const stale = mode==='Escape' || mode==='отзыв';
        const restore = mode==='кнопка' || mode==='disabled';
        const target = restore ? button : doc.activeElement;
        if (restore) expected.push(button);
        reply.resolve(ok ? (read ? '<second/>' : '<item/>') : '<отказ/>');
        await pending;
        assert.deepEqual(f.calls,read ? [itemQuery,itemQuery,queries[1]] : [itemQuery,itemQuery]);
        assert.deepEqual(f.hashes,read && ok && !stale ? [hash(bytes[1])] : []);
        const result = read ? (ok ? 'файл прочитан.' : 'не удалось прочитать файл.') :
          (ok ? 'метаданные совпадают.' : 'совпадение не подтверждено.');
        assert.equal(status.textContent,stale ? progress : `№2: ${result}`);
        if (stale) assert.deepEqual(f.root.children,mode==='Escape' ? [open] : []);
        else assert.ok(groups.flat().every(b=>!b.disabled));
        assert.equal(f.focus.length,expected.length);
        expected.forEach((node,i)=>assert.equal(f.focus[i],node));
        assert.equal(doc.activeElement,target);
      }
    });
  }
}

test('Панель: ошибка отзыва при проверке или после показа не мешает закрытию',async()=>{
  for (const waiting of [false,true]) {
    const f = fixture(), late = Promise.withResolvers(), calls = [];
    function fail(name) { calls.push(name); throw Error('Ошибка хоста'); }
    const port = {...f.port,revoke:()=>fail('порт')};
    const panel = f.ui.PersonalFilePanel(f.root,{
      inspect:()=>waiting ? late.promise : port,revoke:()=>fail('владелец')
    },true);
    const [open] = f.root.children, pending = open.click();
    if (!waiting) await pending;
    const [close,list] = f.root.children[0].children;
    const old = !waiting && buttons({root:list})[1][0];
    close.click();close.click();late.resolve(port);await pending;
    if (old) await old.click();
    assert.deepEqual(list.children,[]);
    assert.deepEqual(f.root.children,[open]);
    assert.deepEqual(f.focus,[close,open]);
    panel.revoke();
    assert.deepEqual(calls,[waiting ? 'владелец' : 'порт']);
    assert.deepEqual(f.calls,waiting ? [] : [itemQuery]);
  }
});

test('Панель: только явное подтверждение и доступный метод вместе разрешают чтение',async()=>{
  for (const confirmed of [undefined,false,1,true]) {
    const f = fixture();
    const {open} = mount(f,confirmed,()=>confirmed===true ? {...f.port,read:null} : f.port);
    await open.click();
    buttons({root:f.root.children[0].children[1]},false);
  }
});

test('Панель: отказ не равен подтверждённому пустому списку',async()=>{
  for (const mode of ['inspect','null','reject','watch','empty']) {
    const f = fixture();
    const {open} = mount(f,false,()=>mode==='inspect' ? null : {...f.port,
      async open(){
        if (mode==='reject') throw Error('hidden-error');
        if (mode==='null') return null;
        if (mode==='watch') return {opening:99,files:[]};
        return {...await f.port.open(),files:[]};
      }
    });
    await open.click();
    const [close,list] = f.root.children[0].children;
    assert.equal(list.children.length,1);
    assert.equal(list.children[0].role,'status');
    assert.equal(list.children[0].textContent,mode==='empty' ?
      'Нет подходящих файлов для сравнения.' : 'Не удалось открыть список файлов.');
    close.click();
    assert.equal(f.focus.at(-1),open);
  }
});

test('Панель: смена карточки при задержке проверки, списка или чтения',async()=>{
  for (const stage of ['inspect','open','read']) {
    const f = fixture(), ready = Promise.withResolvers(), release = Promise.withResolvers();
    async function delay(data){ ready.resolve(true); await release.promise; return data; }
    const {panel,open} = mount(f,true,()=>stage==='inspect' ? delay(f.port) : {
      ...f.port,async open(){ const data = await f.port.open(); return stage==='open' ? delay(data) : data; }
    });
    let pending = open.click();
    const [close,list] = f.root.children[0].children;
    let old;
    if (stage==='read') {
      await pending;
      f.wait = ()=>delay('<first/>');
      old = buttons({root:list})[1][0];
      pending = old.click();
    }
    assert.equal(await Promise.race([ready.promise,pending]),true);
    panel.revoke();
    assert.deepEqual(f.root.children,[]);
    const fresh = fixture();
    fresh.root = f.root;
    await mount(fresh,true).open.click();
    const shown = f.root.children, count = f.focus.length, calls = f.calls.slice();
    release.resolve();
    await pending;
    await old?.click();
    close.click();
    await open.click();
    panel.revoke();
    assert.equal(f.root.children,shown);
    assert.deepEqual(list.children,[]);
    assert.equal(f.focus.length,count);
    assert.deepEqual(f.hashes,[]);
    assert.deepEqual(f.calls,calls);
    await buttons({root:shown[0].children[1]})[1][1].click();
    assert.deepEqual(fresh.hashes,[hash(bytes[1])]);
  }
});
