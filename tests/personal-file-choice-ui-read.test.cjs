'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice','personal-file-panel','personal-file-choice-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope,{filename:name});

const {soap,m,t} = scope.Ews;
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
const itemQuery = scope.PersonalFileQuery('hidden-item');
const queries = ['hidden-A&amp;1','hidden-B'].map(id=>scope.Ews.wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
function fixture(read=true,receive=true) {
  const calls = [], hashes = [], focus = [], f = {calls,hashes,focus};
  const doc = {createElement:tag=>({tag,ownerDocument:doc,attrs:{},textContent:'',children:[],
    setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
    focus(){assert.ok(!this.disabled);focus.push(this);},set innerHTML(v){assert.fail('Только текст');}})};
  const root = f.root = doc.createElement('div');
  const binding = {mailboxKey:'box',itemId:'hidden-item',changeKey:'hidden-v',personal:true,complete:true};
  const attachments = ['hidden-A&1','hidden-inline','hidden-B'].map((id,i)=>
    ({id,kind:'file',inline:i===1,name:'План',size:4,type:'application/octet-stream'}));
  const proof = f.proof = {...binding,generation:7,canRead:true,snapshot:{...binding,attachments}};
  const rows = attachments.map(r=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:r.id}),leaf('Name',r.name),
    leaf('Size','4'),leaf('ContentType',r.type),leaf('IsInline',String(r.inline))]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:binding.itemId,ChangeKey:binding.changeKey}),
    leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const parser = {parseFromString(xml) {
    if (xml==='<item/>') return response('GetItem',el(m,'Items',[item]));
    const i = ['<first/>','<second/>'].indexOf(xml);
    const file = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:attachments[2*i].id,
      RootItemId:binding.itemId,RootItemChangeKey:binding.changeKey}),leaf('Size','4'),leaf('Content',bytes[i].toString('base64'))]);
    return response('GetAttachment',el(m,'Attachments',[file]));
  }};
  const getItem = (...args) => { calls.push(args); return '<item/>'; };
  const getAttachment = (...args) => {
    calls.push(args);
    return f.wait ? f.wait() : ['<first/>','<second/>'][queries.indexOf(args[0])];
  };
  const choice = scope.PersonalFileChoice(()=>proof,getItem,parser,read ? getAttachment : undefined);
  const accept = result => {
    hashes.push(hash(Buffer.from(result.base64,'base64')));
    return f.accept?.();
  };
  f.ui = scope.PersonalFileChoiceUI(root,choice,receive ? accept : undefined);
  f.ui.open();
  assert.deepEqual(calls,[]);
  assert.deepEqual(hashes,[]);
  return f;
}
function buttons(root,read=true) {
  const actions = read ? ['Сравнить метаданные','Прочитать файл'] : ['Сравнить метаданные'];
  const nodes = root.children.slice(0,-1);
  assert.equal(nodes.length,actions.length*2);
  return actions.map(action=>[1,2].map(n=>{
    const button = nodes.find(b=>b.textContent===`${action} №${n}: План (4 Б)`);
    assert.equal(button?.tag,'button');
    assert.equal(button.type,'button');
    return button;
  }));
}
function safe(root) {
  const text = JSON.stringify(root);
  for (const token of ['hidden-','raw-error',...bytes.map(b=>b.toString('base64'))]) assert.ok(!text.includes(token));
}

test('Без чтения или без получателя остаётся только сравнение',async()=>{
  for (const args of [[false,true],[true,false]]) {
    const {root,calls,hashes} = fixture(...args);
    const [compare] = buttons(root,false);
    await compare[1].onclick();
    assert.deepEqual(calls,[[itemQuery]]);
    assert.deepEqual(hashes,[]);
    assert.equal(root.children.at(-1).textContent,'№2: метаданные совпадают.');
  }
});

test('Два одноимённых файла без inline: точные запросы и SHA-256 у получателя',async()=>{
  for (const i of [1,0]) {
    const {root,calls,hashes,focus} = fixture();
    const [compare,read] = buttons(root);
    const pending = read[i].onclick();
    assert.ok([...compare,...read].every(b=>b.disabled));
    safe(root);
    await Promise.all([read[i].onclick(),read[1-i].onclick(),compare[i].onclick(),pending]);
    assert.deepEqual(calls,[[itemQuery],[queries[i]]]);
    assert.deepEqual(hashes,[hash(bytes[i])]);
    assert.ok([...compare,...read].every(b=>!b.disabled));
    assert.deepEqual(focus,[read[i]]);
    safe(root);
    const checking = compare[i].onclick();
    await read[i].onclick();
    await checking;
    assert.deepEqual(calls,[[itemQuery],[queries[i]],[itemQuery]]);
    assert.deepEqual(hashes,[hash(bytes[i])]);
  }
});

for (const action of ['revoke','open']) {
  test(`${action}: поздний ответ не доставляется и не возвращает фокус`,async()=>{
    const f = fixture(), started = Promise.withResolvers(), reply = Promise.withResolvers();
    f.wait = () => { started.resolve(true); return reply.promise; };
    const old = buttons(f.root)[1][1], status = f.root.children.at(-1);
    const pending = old.onclick();
    assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);
    const before = status.textContent;
    f.ui[action]();
    if (action==='revoke') assert.deepEqual(f.root.children,[]);
    reply.resolve('<second/>');
    await pending;
    await old.onclick();
    assert.equal(status.textContent,before);
    assert.deepEqual(f.calls,[[itemQuery],[queries[1]]]);
    assert.deepEqual(f.hashes,[]);
    assert.deepEqual(f.focus,[]);
    if (action==='open') assert.equal(f.root.children.at(-1).textContent,'');
  });
}

test('Отказ в чтении и ошибка получателя: безопасный статус и возврат фокуса',async()=>{
  for (const denied of [true,false]) {
    const f = fixture(), button = buttons(f.root)[1][0];
    f.proof.canRead = !denied;
    f.accept = async()=>{ throw Error('raw-error'); };
    await button.onclick();
    assert.deepEqual(f.hashes,denied ? [] : [hash(bytes[0])]);
    assert.deepEqual(f.focus,[button]);
    assert.equal(f.root.children.at(-1).textContent,'№1: не удалось прочитать файл.');
    safe(f.root);
  }
});
