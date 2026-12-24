'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','personal-file-query','personal-file-metadata','personal-file-response','personal-file-check','personal-file-recheck','personal-file-choice','personal-file-panel','personal-file-choice-ui','personal-file-session'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);
const s = 'http://schemas.xmlsoap.org/soap/envelope/';
const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
const request = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="${s}" xmlns:m="${m}" xmlns:t="${t}">` +
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>' +
  '<s:Body><m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>' +
  '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="E&amp;1"/></m:ItemIds></m:GetItem></s:Body></s:Envelope>';

function fixture() {
  const doc = {createElement:tag=>({tag,ownerDocument:doc,children:[],textContent:'',
    setAttribute(k,v){this[k]=v;},replaceChildren(...nodes){this.children=nodes;}})};
  const root = doc.createElement('div'), calls = [], pending = [], parsed = [];
  const binding = {mailboxKey:'box',itemId:'E&1',changeKey:'v',generation:1};
  const proof = {...binding,personal:true,complete:true,canRead:true};
  const key = {Id:'E&1',ChangeKey:'v'};
  const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
    ({namespaceURI,localName,children,getAttribute:k=>attrs[k],textContent});
  const leaf = (name,v) => el(t,name,[],{},v);
  const row = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:'hidden'}),leaf('Name','dir/<План>'),
    leaf('ContentType','text/plain'),leaf('Size','7'),leaf('IsInline','false')]);
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],key),leaf('HasAttachments','true'),el(t,'Attachments',[row])]);
  const msg = el(m,'GetItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),el(m,'Items',[item])],{ResponseClass:'Success'});
  const response = el(m,'GetItemResponse',[el(m,'ResponseMessages',[msg])]);
  const documentElement = el(s,'Envelope',[el(s,'Body',[response])]);
  const parser = {parseFromString(...args){parsed.push(args);return {documentElement};}};
  const get = (...args)=>new Promise((resolve,reject)=>{calls.push(args);pending.push({resolve,reject});});
  const session = scope.PersonalFileSession(root,binding,()=>proof,get,parser);
  return {session,root,calls,pending,parsed,proof,binding,key,item};
}

test('Только явный показ и затем отдельный запрос по клику',async()=>{
  const {session,root,calls,pending,parsed,key} = fixture();
  assert.deepEqual(calls,[]);
  const opening = session.open();
  assert.deepEqual(calls,[[request]]);
  pending[0].resolve('<first/>'); await opening;
  assert.deepEqual(parsed,[['<first/>','application/xml']]);
  assert.deepEqual(calls,[[request]]);
  const [button,status] = root.children;
  assert.equal(button.textContent,'Сравнить метаданные №1: _План_ (7 Б)');
  for (const version of ['v','v2']) {
    const click = button.onclick();
    key.ChangeKey = version;
    pending.at(-1).resolve('<fresh/>'); await click;
    assert.equal(status.textContent,version==='v'?'№1: метаданные совпадают.':'№1: совпадение не подтверждено.');
  }
  assert.deepEqual(calls,[[request],[request],[request]]);
  session.revoke(); await button.onclick();
  assert.deepEqual(root.children,[]);
  assert.equal(calls.length,3);
});

test('После совпадения местная сверка убирает имя и статус при потере прав или смене поколения',async()=>{
  for (const patch of [{canRead:false},{generation:2}]) {
    const {session,root,proof,calls,pending,parsed} = fixture();
    const opening = session.open();
    pending[0].resolve('<first/>'); await opening;
    const [button,status] = root.children, old = button.onclick;
    const click = old();
    pending[1].resolve('<fresh/>'); await click;
    assert.equal(status.textContent,'№1: метаданные совпадают.');
    session.recheck();
    assert.equal(root.children[0],button);
    assert.equal(button.disabled,false);
    assert.match(button.textContent,/_План_/);
    assert.equal(root.children[1].textContent,'№1: метаданные совпадают.');
    Object.assign(proof,patch);
    session.recheck();
    assert.deepEqual(root.children,[]);
    Object.assign(proof,{canRead:true,generation:1});
    const retry = old();
    assert.deepEqual(calls,[[request],[request]]);
    await retry;
    assert.deepEqual(root.children,[]);
    assert.deepEqual(parsed,[['<first/>','application/xml'],['<fresh/>','application/xml']]);
  }
});

test('Проверенное отсутствие отличается от неизвестности и смены версии',async()=>{
  for (const mode of ['empty','missing','version','error']) {
    const {session,root,pending,item,key} = fixture(), opening = session.open();
    if (mode==='empty') { item.children.pop(); item.children[1].textContent='false'; }
    if (mode==='missing') item.children.pop();
    if (mode==='version') key.ChangeKey='v2';
    if (mode==='error') pending[0].reject(Error('private'));
    else pending[0].resolve('<first/>');
    await opening;
    assert.equal(root.children.length,1);
    assert.equal(root.children[0].role,'status');
    assert.equal(root.children[0].textContent,mode==='empty'?'Нет подходящих файлов для сравнения.':'Не удалось подтвердить метаданные.');
  }
});

test('Независимая привязка и права до и после ожидания, включая A→B→A',async()=>{
  for (const patch of [{mailboxKey:'B'},{itemId:'B'},{changeKey:'v2'},{generation:3},{generation:-1},
    {personal:false},{complete:false},{canRead:false}]) for (const before of [true,false]) {
    const {session,root,proof,binding,calls,pending,parsed} = fixture();
    const opening = before ? null : session.open();
    if (patch.generation===3) Object.assign(proof,{generation:2,mailboxKey:'B'});
    Object.assign(proof,{mailboxKey:'box'},patch);
    Object.assign(binding,patch);
    if (before) await session.open();
    else { pending[0].resolve('<late/>'); await opening; }
    assert.equal(calls.length,before?0:1);
    assert.deepEqual(parsed,[]);
    assert.deepEqual(root.children,[]);
  }
});

test('При сравнении потеря прав или возврат A→B→A убирает имена',async()=>{
  for (const before of [true,false]) {
    const {session,root,proof,calls,pending,parsed} = fixture();
    const opening = session.open();
    pending[0].resolve('<first/>'); await opening;
    const [button] = root.children;
    if (before) proof.canRead = false;
    const click = button.onclick();
    if (!before) {
      Object.assign(proof,{itemId:'B',generation:2});
      Object.assign(proof,{itemId:'E&1',generation:3});
      pending[1].resolve('<late/>');
    }
    await click;
    assert.deepEqual(root.children,[]);
    await button.onclick();
    assert.equal(calls.length,before?1:2);
    assert.equal(parsed.length,1);
  }
});

test('Ошибка повторного GetItem: потеря прав убирает имя, старый отказ не закрывает новое открытие',async()=>{
  for (const mode of ['denied','aba','offline','reopen']) {
    const {session,root,proof,calls,pending,parsed} = fixture();
    const opening = session.open();
    pending[0].resolve('<first/>'); await opening;
    const [button,status] = root.children, old = button.onclick;
    assert.match(button.textContent,/_План_/);
    const click = old();
    assert.deepEqual(calls,[[request],[request]]);
    if (mode==='denied') proof.canRead = false;
    if (mode==='aba') {
      Object.assign(proof,{itemId:'B',generation:2});
      Object.assign(proof,{itemId:'E&1',generation:3});
    }
    if (mode==='reopen') {
      const next = session.open();
      pending[2].resolve('<new/>'); await next;
      assert.notEqual(root.children[0],button);
    }
    const fresh = root.children[0];
    pending[1].reject(Error('offline')); await click;
    if (mode==='offline') {
      assert.equal(root.children[0],button);
      assert.equal(button.disabled,false);
      assert.equal(status.textContent,'№1: совпадение не подтверждено.');
    } else {
      if (mode!=='reopen') assert.deepEqual(root.children,[]);
      Object.assign(proof,{canRead:true,generation:1});
      const retry = old();
      assert.equal(calls.length,mode==='reopen'?3:2);
      await retry;
      if (mode==='reopen') {
        assert.equal(root.children[0],fresh);
        assert.match(fresh.textContent,/_План_/);
        assert.equal(root.children[1].textContent,'');
      } else assert.deepEqual(root.children,[]);
    }
    assert.deepEqual(calls,Array(mode==='reopen'?3:2).fill([request]));
    const xml = mode==='reopen'?['<first/>','<new/>']:['<first/>'];
    assert.deepEqual(parsed,xml.map(v=>[v,'application/xml']));
  }
});

test('Явная recheck при отзыве во время первого или второго GetItem сохраняет новое совпадение',async()=>{
  for (const second of [false,true]) for (const error of [false,true]) {
    const {session,root,proof,calls,pending,parsed} = fixture();
    let waiting = session.open(), old;
    if (second) {
      pending[0].resolve('<first/>'); await waiting;
      old = root.children[0].onclick;
      waiting = old();
      assert.equal(root.children[1].textContent,'№1: сравнение…');
    }
    const late = pending.at(-1), before = root.children;
    proof.canRead = false;
    session.recheck();
    assert.notEqual(root.children,before); // До первого ответа контейнер уже пуст.
    assert.deepEqual(root.children,[]);
    assert.deepEqual(calls,Array(second?2:1).fill([request]));
    proof.canRead = true;
    const next = session.open();
    pending.at(-1).resolve('<new/>'); await next;
    const [button,status] = root.children;
    const click = button.onclick();
    pending.at(-1).resolve('<fresh/>'); await click;
    assert.equal(status.textContent,'№1: метаданные совпадают.');
    if (error) late.reject(Error('offline'));
    else late.resolve('<late/>');
    await waiting;
    if (old) await old();
    assert.equal(root.children.length,2);
    assert.equal(root.children[0],button);
    assert.equal(root.children[1],status);
    assert.match(button.textContent,/_План_/);
    assert.equal(button.disabled,false);
    assert.equal(status.textContent,'№1: метаданные совпадают.');
    assert.deepEqual(calls,Array(second?4:3).fill([request]));
    const xml = second?['<first/>','<new/>','<fresh/>']:['<new/>','<fresh/>'];
    assert.deepEqual(parsed,xml.map(v=>[v,'application/xml']));
  }
});

test('Отзыв и повторное открытие отменяют поздний ответ',async()=>{
  const {session,root,pending} = fixture();
  const old = session.open(), next = session.open();
  pending[1].resolve('<new/>'); await next;
  const button = root.children[0];
  assert.equal(button.tag,'button');
  pending[0].resolve(null); await old;
  assert.equal(root.children[0],button);
  const last = session.open();
  assert.deepEqual(root.children,[]);
  session.revoke(); pending[2].resolve('<late/>'); await last;
  assert.deepEqual(root.children,[]);
});
