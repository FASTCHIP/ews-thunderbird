'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice'])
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
const itemQuery = scope.PersonalFileQuery('E');
const queries = ['A&amp;1','B'].map(id=>scope.Ews.wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
function fixture(enabled=true) {
  const binding = {mailboxKey:'box',itemId:'E',changeKey:'v',personal:true,complete:true};
  const attachments = ['A&1','I','B'].map(id=>({id,kind:'file',inline:id==='I',name:'План',size:4,type:'application/octet-stream'}));
  const proof = {...binding,generation:7,canRead:true,snapshot:{...binding,attachments}};
  const rows = attachments.map(r=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:r.id}),leaf('Name',r.name),
    leaf('Size','4'),leaf('ContentType',r.type),leaf('IsInline',String(r.inline))]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'E',ChangeKey:'v'}),leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const calls = [], f = {proof,calls};
  const parser = {parseFromString(xml) {
    if (xml==='<item/>') {
      f.onItem?.();
      return response('GetItem',el(m,'Items',[item]));
    }
    const i = ['<first/>','<second/>'].indexOf(xml);
    const file = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:['A&1','B'][i],RootItemId:'E',RootItemChangeKey:'v'}),
      leaf('Size','4'),leaf('Content',bytes[i].toString('base64'))]);
    f.onFile?.();
    return response('GetAttachment',el(m,'Attachments',[file]));
  }};
  const getItem = query => { calls.push(query); return '<item/>'; };
  const getAttachment = query => {
    calls.push(query);
    return f.wait ? f.wait() : ['<first/>','<second/>'][queries.indexOf(query)];
  };
  f.choice = scope.PersonalFileChoice(()=>proof,getItem,parser,...(enabled?[getAttachment]:[]));
  return f;
}

test('Без GetAttachment остаются только список и сравнение',async () => {
  const f = fixture(false), view = f.choice.open();
  assert.deepEqual(Reflect.ownKeys(view),['files','compare']);
  assert.equal(await view.compare(1),true);
  assert.deepEqual(f.calls,[itemQuery]);
});

test('Индексы без inline: одинаковые подписи, разные запросы и SHA-256',async () => {
  const f = fixture(), view = f.choice.open();
  assert.equal(typeof view.read,'function');
  assert.deepEqual(JSON.parse(JSON.stringify(view)),{files:[{name:'План',size:4},{name:'План',size:4}]});
  for (const row of view.files) assert.deepEqual(Reflect.ownKeys(row),['name','size']);
  for (const index of [-1,2,'1','B',0.5,null]) assert.equal(await view.read(index),null);
  assert.deepEqual(f.calls,[]);
  assert.notEqual(hash(bytes[0]),hash(bytes[1]));
  for (const index of [1,0]) {
    const result = await view.read(index);
    assert.deepEqual(f.calls.splice(0),[itemQuery,queries[index]]);
    assert.equal(hash(Buffer.from(result.base64,'base64')),hash(bytes[index]));
  }
});

for (const [reason,change] of [['отзыв',f=>f.choice.revoke()],['переоткрытие',f=>f.choice.open()],
  ['смена версии',f=>f.proof.changeKey='w'],['смена поколения',f=>f.proof.generation++]]) {
  test(`${reason}: до запроса и между GetItem и GetAttachment`,async () => {
    const f = fixture(), old = f.choice.open();
    change(f);
    assert.equal(await old.read(1),null);
    assert.deepEqual(f.calls,[]);
    const g = fixture();
    g.onItem = () => change(g);
    assert.equal(await g.choice.open().read(1),null);
    assert.deepEqual(g.calls,[itemQuery]);
  });
  test(`${reason}: ответ начатого GetAttachment не выдаётся`,async () => {
    const f = fixture(), started = Promise.withResolvers(), reply = Promise.withResolvers();
    let parsed = false;
    f.onFile = () => { parsed = true; };
    f.wait = () => { started.resolve(true); return reply.promise; };
    const pending = f.choice.open().read(1);
    assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);
    change(f);
    reply.resolve('<second/>');
    assert.equal(await pending,null);
    assert.equal(parsed,false);
    assert.deepEqual(f.calls,[itemQuery,queries[1]]);
  });
}
