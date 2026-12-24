'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice','personal-file-session'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope,{filename:name});

const {soap,m,t,wrap} = scope.Ews;
const itemQuery = wrap('<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>' +
  '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="event"/></m:ItemIds></m:GetItem>');
const queries = ['A&amp;1','B'].map(id=>wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
const bytes = [Buffer.from([0,255,1,2]),Buffer.from([3,4,128,0])];
const hash = data => createHash('sha256').update(data).digest('hex');
const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
  ({namespaceURI,localName,children,getAttribute:k=>attrs[k] ?? null,textContent});
const leaf = (name,text) => el(t,name,[],{},text);
function response(op,box) {
  const msg = el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),box],{ResponseClass:'Success'});
  const result = el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
  return {documentElement:el(soap,'Envelope',[el(soap,'Body',[result])])};
}
function fixture(receive=true,transport=true) {
  const binding = {mailboxKey:'box',itemId:'event',changeKey:'v',generation:7};
  const proof = {...binding,personal:true,complete:true,canRead:true};
  const calls = [], results = [], f = {proof,binding,calls,results};
  const ids = ['A&1','inline','B'];
  const rows = ids.map((Id,i)=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id}),leaf('Name','dir/<План>'),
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
  const getItem = (...args) => { calls.push(args); return f.item ? f.item() : '<item/>'; };
  const getAttachment = (...args) => {
    calls.push(args);
    return f.wait ? f.wait() : ['<first/>','<second/>'][queries.indexOf(args[0])];
  };
  const accept = (...args) => { results.push(structuredClone(args)); return f.accept?.(); };
  f.port = scope.PersonalFileSessionPort(binding,()=>proof,getItem,parser,
    transport ? getAttachment : undefined,receive ? accept : undefined);
  return f;
}

test('Без DOM: только номер и безопасный список, точные запросы и SHA-256 у получателя',async()=>{
  const {port,calls,results} = fixture();
  assert.equal(await port.read(1,0),false);
  assert.equal(await port.compare(1,0),false);
  assert.deepEqual(calls,[]);
  const data = structuredClone(await port.open()), {opening} = data;
  assert.ok(Number.isSafeInteger(opening));
  assert.deepEqual(data,{opening,files:[{name:'_План_',size:4},{name:'_План_',size:4}]});
  data.files.length = 0;
  for (const index of [-1,2,'0',null,0.5]) assert.equal(await port.read(opening,index),false);
  assert.equal(await port.compare(String(opening),0),false);
  assert.deepEqual(calls,[[itemQuery]]);
  assert.equal(await port.compare(opening,1),true);
  assert.deepEqual(results,[]);
  const expected = [[itemQuery],[itemQuery]];
  for (const i of [1,0]) {
    assert.equal(await port.read(opening,i),true);
    expected.push([itemQuery],[queries[i]]);
    assert.deepEqual(calls,expected);
    const [{base64}] = results.at(-1);
    assert.deepEqual(results.at(-1),[{name:'dir/<План>',type:'application/octet-stream',size:4,base64}]);
    assert.equal(hash(Buffer.from(base64,'base64')),hash(bytes[i]));
  }
  assert.equal(results.length,2);
  port.revoke();
  assert.equal(await port.read(opening,0),false);
  assert.equal(await port.compare(opening,0),false);
  assert.deepEqual(calls,expected);
});

test('Без явного получателя или транспорта только сравнение; отзыв необратим для номера',async()=>{
  for (const args of [[false,true],[true,false]]) {
    const {port,calls,proof} = fixture(...args);
    proof.canRead = false;
    assert.equal(await port.open(),null);
    assert.deepEqual(calls,[]);
    proof.canRead = true;
    const {opening} = await port.open();
    assert.equal(await port.read(opening,1),false);
    assert.equal(await port.compare(opening,1),true);
    proof.canRead = false;
    port.recheck();
    proof.canRead = true;
    assert.equal(await port.compare(opening,1),false);
    assert.deepEqual(calls,[[itemQuery],[itemQuery]]);
  }
});

test('Поздний GetItem не подменяет новое открытие',async()=>{
  const f = fixture(), late = Promise.withResolvers();
  f.item = () => late.promise;
  const old = f.port.open();
  f.item = null;
  const {opening} = await f.port.open();
  late.resolve('<item/>');
  assert.equal(await old,null);
  assert.equal(await f.port.compare(opening,0),true);
  assert.deepEqual(f.calls,[[itemQuery],[itemQuery],[itemQuery]]);
});

for (const stage of ['wait','accept']) {
  test(`${stage}: старое действие, поздний ответ или отказ, А→Б→А`,async()=>{
    for (const mode of ['aba','revoke','open','denied']) for (const fail of [false,true]) {
      const f = fixture(), {port,proof} = f, {opening} = await port.open();
      const started = Promise.withResolvers(), reply = Promise.withResolvers();
      f[stage] = () => { started.resolve('начато'); return reply.promise; };
      const pending = port.read(opening,1);
      assert.equal(await Promise.race([started.promise,pending]),'начато');
      const expected = [[itemQuery],[itemQuery],[queries[1]]];
      assert.deepEqual(f.calls,expected);
      let fresh;
      if (mode==='open') {
        fresh = await port.open();
        assert.notEqual(fresh.opening,opening);
        expected.push([itemQuery]);
      }
      if (mode==='revoke') port.revoke();
      if (mode==='denied') proof.canRead = false;
      if (mode==='aba') {
        Object.assign(proof,{itemId:'other',generation:8});
        Object.assign(proof,{itemId:'event',generation:9});
        f.binding.generation = 9;
      }
      if (fail) reply.reject(Error('offline'));
      else reply.resolve('<second/>');
      assert.equal(await pending,false);
      Object.assign(proof,{generation:7,canRead:true});
      assert.equal(await port.read(opening,0),false);
      assert.equal(await port.compare(opening,0),false);
      assert.equal(f.results.length,stage==='accept'?1:0);
      assert.deepEqual(f.calls,expected);
      if (fresh) assert.equal(await port.compare(fresh.opening,0),true);
    }
  });
}
