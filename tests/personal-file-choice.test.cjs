'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','personal-file-query','personal-file-metadata','personal-file-response','personal-file-check','personal-file-recheck','personal-file-choice'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);

function fixture() {
  const calls = [], binding = {mailboxKey:'box',itemId:'E&1',changeKey:'v',personal:true,complete:true};
  const file = {kind:'file',inline:false,name:'dir\\<План>',size:7,type:'text/plain'};
  const attachments = [{...file,id:'A'},{...file,id:'I',inline:true},{...file,id:'M',kind:'item'},{...file,id:'B'}];
  const proof = {...binding,generation:1,canRead:true,snapshot:{...binding,attachments}};
  const s = 'http://schemas.xmlsoap.org/soap/envelope/';
  const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
  const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
  const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
    ({namespaceURI,localName,children,getAttribute:k=>attrs[k],textContent});
  const leaf = (name,v) => el(t,name,[],{},v);
  const rows = attachments.map(a=>el(t,a.kind==='file'?'FileAttachment':'ItemAttachment',[
    el(t,'AttachmentId',[],{Id:a.id}),leaf('Name',a.name),leaf('ContentType',a.type),
    leaf('Size',a.id==='A'?'8':'7'),leaf('IsInline',String(a.inline))]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'E&1',ChangeKey:'v'}),leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const msg = el(m,'GetItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),el(m,'Items',[item])],{ResponseClass:'Success'});
  const response = el(m,'GetItemResponse',[el(m,'ResponseMessages',[msg])]);
  const documentElement = el(s,'Envelope',[el(s,'Body',[response])]);
  const parser = {parseFromString:()=>({documentElement})};
  const choice = scope.PersonalFileChoice(()=>proof,async (...args)=>{ calls.push(args); return '<fresh/>'; },parser);
  return {choice,proof,attachments,calls};
}

test('Только безопасные подписи; одинаковые строки сравниваются по разным ID',async () => {
  for (const index of [0,1]) {
    const f = fixture(), view = f.choice.open();
    assert.deepEqual(JSON.parse(JSON.stringify(view)),{files:[{name:'_План_',size:7},{name:'_План_',size:7}]});
    for (const bad of [-1,2,'1','B',0.5,null]) assert.equal(await view.compare(bad),false);
    assert.deepEqual(f.calls,[]);
    assert.equal(await view.compare(index),index===1);
    assert.deepEqual(f.calls,[[scope.PersonalFileQuery('E&1')]]);
  }
});

test('Неполный, недоступный или повреждённый снимок не открывается',() => {
  for (const change of [f=>f.proof.snapshot.complete=false,f=>f.proof.canRead=false,
    f=>f.attachments[2].id='A',f=>f.attachments[1].name='a\u202eb']) {
    const f = fixture(); change(f);
    assert.equal(f.choice.open(),null);
    assert.deepEqual(f.calls,[]);
  }
});

test('Полный снимок без кандидатов открывается без имён и ID',async()=>{
  for (const count of [0,1,2]) {
    const {choice,attachments,calls} = fixture(), old = choice.open();
    attachments.splice(0,attachments.length,...attachments.slice(1,1+count));
    const view = choice.open();
    assert.equal(JSON.stringify(view),'{"files":[]}');
    assert.equal(await view.compare(0),false);
    assert.equal(await old.compare(0),false);
    assert.deepEqual(calls,[]);
  }
});

test('Без кандидатов всё равно проверяются контекст и каждая строка',()=>{
  for (const change of [f=>f.proof.canRead=false,f=>f.proof.snapshot.complete=false,
    f=>f.proof.itemId='other',f=>f.proof.generation=-1,f=>f.attachments[1].id='I',
    f=>f.attachments[1].type='bad',f=>delete f.attachments[0]]) {
    const f = fixture();
    f.attachments.splice(0,4,...f.attachments.slice(1,3));
    change(f);
    assert.equal(f.choice.open(),null);
    assert.deepEqual(f.calls,[]);
  }
});

const stale = [f=>f.choice.revoke(),f=>f.proof.generation++,f=>f.proof.canRead=false,
  f=>f.proof.snapshot={...f.proof.snapshot},f=>f.attachments[2].size++];
test('Устаревший выбор не отправляет запрос, даже при повторном открытии',async () => {
  for (const change of stale) {
    const f = fixture(), view = f.choice.open(); change(f);
    assert.equal(await view.compare(1),false);
    assert.deepEqual(f.calls,[]);
  }
  const f = fixture(), old = f.choice.open(), current = f.choice.open();
  assert.equal(await old.compare(1),false);
  assert.deepEqual(f.calls,[]);
  assert.equal(await current.compare(1),true);
  assert.equal(f.calls.length,1);
});

test('Отзыв во время ожидания и после разбора отменяет совпадение',async () => {
  for (const change of [...stale,f=>f.choice.open(),f=>queueMicrotask(()=>f.choice.revoke())]) {
    const f = fixture(), pending = f.choice.open().compare(1);
    assert.equal(f.calls.length,1);
    change(f);
    assert.equal(await pending,false);
  }
});
