'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice','personal-file-panel','personal-file-choice-ui','personal-file-session'])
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
const itemQuery = scope.PersonalFileQuery('event');
const queries = ['A&amp;1','B'].map(id=>scope.Ews.wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
async function fixture(read=true,receive=true) {
  const calls = [], hashes = [], focus = [], f = {calls,hashes,focus};
  const doc = {createElement:tag=>({tag,ownerDocument:doc,textContent:'',children:[],
    setAttribute(k,v){this[k]=v;},replaceChildren(...nodes){this.children=nodes;},focus(){focus.push(this);}})};
  const root = f.root = doc.createElement('div');
  const binding = {mailboxKey:'box',itemId:'event',changeKey:'v',generation:7};
  const proof = f.proof = {...binding,personal:true,complete:true,canRead:true};
  const ids = ['A&1','inline','B'];
  const rows = ids.map((Id,i)=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id}),leaf('Name','План'),
    leaf('Size','4'),leaf('ContentType','application/octet-stream'),leaf('IsInline',String(i===1))]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'event',ChangeKey:'v'}),
    leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const parser = {parseFromString(xml) {
    if (xml==='<item/>') return response('GetItem',el(m,'Items',[item]));
    const i = ['<first/>','<second/>'].indexOf(xml);
    const file = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:ids[2*i],RootItemId:'event',RootItemChangeKey:'v'}),
      leaf('Size','4'),leaf('Content',bytes[i].toString('base64'))]);
    return response('GetAttachment',el(m,'Attachments',[file]));
  }};
  const getItem = (...args) => { calls.push(args); return '<item/>'; };
  const getAttachment = (...args) => {
    calls.push(args);
    return f.wait ? f.wait() : ['<first/>','<second/>'][queries.indexOf(args[0])];
  };
  const accept = result => {
    hashes.push(hash(Buffer.from(result.base64,'base64')));
    return f.accept?.();
  };
  f.session = scope.PersonalFileSession(root,binding,()=>proof,getItem,parser,
    read ? getAttachment : undefined,receive ? accept : undefined);
  assert.deepEqual(calls,[]);
  await f.session.open();
  assert.deepEqual(calls,[[itemQuery]]);
  assert.deepEqual(hashes,[]);
  f.buttons = root.children.filter(b=>b.textContent.startsWith('Прочитать файл'));
  return f;
}

test('Сеанс: два одноимённых файла, точные запросы и SHA-256 у получателя',async()=>{
  const f = await fixture();
  assert.deepEqual(f.buttons.map(b=>b.textContent),[1,2].map(n=>`Прочитать файл №${n}: План (4 Б)`));
  const expected = [[itemQuery]];
  for (const i of [1,0]) {
    await f.buttons[i].onclick();
    expected.push([itemQuery],[queries[i]]);
    assert.deepEqual(f.calls,expected);
    assert.equal(f.hashes.at(-1),hash(bytes[i]));
    assert.equal(f.focus.at(-1),f.buttons[i]);
  }
  assert.equal(f.hashes.length,2);
});

test('Без транспорта или получателя доступна только сверка',async()=>{
  for (const args of [[false,true],[true,false],[false,false]]) {
    const f = await fixture(...args);
    assert.deepEqual(f.buttons,[]);
    await f.root.children[0].onclick();
    assert.deepEqual(f.calls,[[itemQuery],[itemQuery]]);
    assert.equal(f.root.children.at(-1).textContent,'№1: метаданные совпадают.');
    assert.deepEqual(f.hashes,[]);
  }
});

for (const stage of ['wait','accept']) {
  test(`${stage}: отзыв, смена версии, А→Б→А и новое открытие при позднем ответе или отказе`,async()=>{
    for (const mode of ['denied','version','aba','open']) for (const fail of [false,true]) {
      const f = await fixture(), started = Promise.withResolvers(), reply = Promise.withResolvers();
      f[stage] = () => { started.resolve(true); return reply.promise; };
      const old = f.buttons[1], pending = old.onclick();
      assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);
      assert.deepEqual(f.calls,[[itemQuery],[itemQuery],[queries[1]]]);
      if (mode==='denied') f.proof.canRead = false;
      if (mode==='version') f.proof.changeKey = 'v2';
      if (mode==='aba') {
        Object.assign(f.proof,{itemId:'other',generation:8});
        Object.assign(f.proof,{itemId:'event',generation:9});
      }
      if (mode==='open') await f.session.open();
      const fresh = f.root.children;
      if (fail) reply.reject(Error('offline'));
      else reply.resolve('<second/>');
      await pending;
      Object.assign(f.proof,{canRead:true,changeKey:'v',generation:7});
      await old.onclick();
      assert.deepEqual(f.hashes,stage==='accept'?[hash(bytes[1])]:[]);
      assert.deepEqual(f.focus,[]);
      assert.equal(f.calls.length,mode==='open'?4:3);
      if (mode==='open') {
        assert.equal(f.root.children,fresh);
        assert.match(fresh[1].textContent,/План/);
        assert.equal(fresh.at(-1).textContent,'');
      } else assert.deepEqual(f.root.children,[]);
    }
  });
}
