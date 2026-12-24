'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-query','personal-file-metadata','personal-file-response',
  'personal-file-check','personal-file-recheck','personal-file-read'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope,{filename:name});

const s = 'http://schemas.xmlsoap.org/soap/envelope/';
const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
  ({namespaceURI,localName,children,getAttribute:k=>attrs[k] ?? null,textContent});
const leaf = (name,text) => el(t,name,[],{},text);
function response(op,box) {
  const msg = el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),box],{ResponseClass:'Success'});
  const result = el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
  return {documentElement:el(s,'Envelope',[el(s,'Body',[result])])};
}
const bytes = {'A&1':Buffer.from([0,255,1,2]),B:Buffer.from([3,4,128,0])};
const hash = data => createHash('sha256').update(data).digest('hex');
function fixture(id='B') {
  const binding = {mailboxKey:'box',itemId:'E',changeKey:'v',personal:true,complete:true};
  const proof = {...binding,generation:7,canRead:true};
  const attachments = Object.keys(bytes).map(id=>({id,kind:'file',inline:false,name:'План',size:4,type:'application/octet-stream'}));
  const opened = {...binding,attachments};
  const key = {Id:'E',ChangeKey:'v'};
  const rows = attachments.map(r=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:r.id}),leaf('Name',r.name),
    leaf('Size','4'),leaf('ContentType',r.type),leaf('IsInline','false')]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],key),leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const ref = {Id:id,RootItemId:'E'}, size = leaf('Size','4'), content = leaf('Content',bytes[id].toString('base64'));
  const file = el(t,'FileAttachment',[el(t,'AttachmentId',[],ref),size,content]);
  const requests = [], f = {proof,opened,key,rows,ref,file,size,content,requests};
  const parser = {parseFromString(xml) {
    if (xml==='<item/>') {
      f.onItem?.();
      return response('GetItem',el(m,'Items',[item]));
    }
    if (xml==='<file/>') {
      f.onFile?.();
      return response('GetAttachment',el(m,'Attachments',[file]));
    }
    throw Error();
  }};
  const getItem = query => { requests.push(query); return '<item/>'; };
  const getAttachment = query => { requests.push(query); return f.wait ? f.wait() : '<file/>'; };
  f.run = () => scope.PersonalFileRead(opened,id,7,()=>proof,getItem,getAttachment,parser);
  return f;
}

test('Одинаковые имя и размер: точный запрос по ID и SHA-256 разных байтов', async () => {
  assert.notEqual(hash(bytes['A&1']),hash(bytes.B));
  for (const [id,escaped] of [['B','B'],['A&1','A&amp;1']]) {
    const f = fixture(id), result = await f.run();
    const query = scope.Ews.wrap(`<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${escaped}"/></m:AttachmentIds></m:GetAttachment>`);
    assert.deepEqual(f.requests,[scope.PersonalFileQuery('E'),query]);
    assert.deepEqual(Object.keys(result).sort(),['base64','name','size','type']);
    assert.equal(hash(Buffer.from(result.base64,'base64')),hash(bytes[id]));
  }
});

const changes = [{canRead:false},{generation:9},{personal:false},{complete:false},{mailboxKey:'x'},{itemId:'X'},{changeKey:'w'}];
test('Нет GetAttachment при отказе, устаревшем выборе или смене контекста', async () => {
  for (const change of changes) {
    const f = fixture();
    Object.assign(f.proof,change);
    assert.equal(await f.run(),null);
    assert.deepEqual(f.requests,[]);
    const g = fixture();
    g.onItem = () => Object.assign(g.proof,change);
    assert.equal(await g.run(),null);
    assert.deepEqual(g.requests,[scope.PersonalFileQuery('E')]);
  }
  for (const patch of [{inline:true},{kind:'item'},{size:52428801},{id:'A&1'}]) {
    const f = fixture();
    Object.assign(f.opened.attachments[1],patch);
    assert.equal(await f.run(),null);
    assert.deepEqual(f.requests,[]);
  }
  for (const change of [f=>f.key.ChangeKey='w',f=>f.rows.pop(),f=>f.opened.attachments[1].id='X']) {
    const f = fixture(), pending = f.run();
    change(f);
    assert.equal(await pending,null);
    assert.deepEqual(f.requests,[scope.PersonalFileQuery('E')]);
  }
});

test('Чужой ID, другое событие, превышение лимита и неверные байты не выдаются', async () => {
  for (const change of [f=>f.ref.Id='A&1',f=>f.ref.RootItemId='X',f=>f.size.textContent='52428801',
    f=>f.content.textContent='AAAA',f=>f.content.textContent='AAAAAB==',f=>f.wait=()=>Promise.reject(Error())]) {
    const f = fixture();
    change(f);
    assert.equal(await f.run(),null);
    assert.equal(f.requests.length,2);
  }
});

for (const root of [true,false]) {
  for (const [version,ok] of [['v',true],[undefined,true],['',false],['w',false]]) {
    test(`GetAttachment ${root?'с':'без'} RootItemId: RootItemChangeKey=${JSON.stringify(version)}`, async () => {
      const f = fixture();
      if (!root) delete f.ref.RootItemId;
      if (version !== undefined) f.ref.RootItemChangeKey = version;
      let parses = 0;
      f.onFile = () => parses++;
      const result = await f.run();
      assert.equal(f.requests.length,2);
      assert.equal(parses,1);
      if (ok) assert.equal(hash(Buffer.from(result.base64,'base64')),hash(bytes.B));
      else assert.equal(result,null);
    });
  }
}

test('GetAttachment: IsInline должен соответствовать обычному файлу', async () => {
  for (const value of ['false','true']) {
    const f = fixture();
    f.ref.RootItemChangeKey = 'v';
    f.file.children.push(leaf('IsInline',value));
    const result = await f.run();
    if (value === 'true') assert.equal(result,null);
    else assert.equal(hash(Buffer.from(result.base64,'base64')),hash(bytes.B));
  }
});

test('Отзыв при задержке и во время разбора GetAttachment', async () => {
  for (const change of changes) {
    const f = fixture(), sent = Promise.withResolvers(), reply = Promise.withResolvers();
    f.wait = () => { sent.resolve(); return reply.promise; };
    let parsed = false;
    f.onFile = () => { parsed = true; };
    const pending = f.run();
    await sent.promise;
    Object.assign(f.proof,change);
    reply.resolve('<file/>');
    assert.equal(await pending,null);
    assert.equal(parsed,false);
    const g = fixture();
    g.onFile = () => Object.assign(g.proof,change);
    assert.equal(await g.run(),null);
    assert.equal(g.requests.length,2);
  }
});
