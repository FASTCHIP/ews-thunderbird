'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','personal-file-query','personal-file-metadata','personal-file-response','personal-file-check','personal-file-recheck'])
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
  const trace = [], binding = {mailboxKey:'box',itemId:'E&1',changeKey:'v',personal:true,complete:true};
  const proof = {...binding,canRead:true,generation:1};
  const opened = {...binding,attachments:[{id:'A',kind:'file',inline:false,name:'План',type:'text/plain',size:7}]};
  const key = {Id:'E&1',ChangeKey:'v'}, file = {Id:'A'};
  const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
    ({namespaceURI,localName,children,getAttribute:k=>attrs[k],textContent});
  const leaf = (name,v) => el(t,name,[],{},v);
  const row = el(t,'FileAttachment',[el(t,'AttachmentId',[],file),leaf('Name','План'),
    leaf('ContentType','text/plain'),leaf('Size','7'),leaf('IsInline','false')]);
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],key),leaf('HasAttachments','true'),el(t,'Attachments',[row])]);
  const msg = el(m,'GetItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),el(m,'Items',[item])],{ResponseClass:'Success'});
  const response = el(m,'GetItemResponse',[el(m,'ResponseMessages',[msg])]);
  const documentElement = el(s,'Envelope',[el(s,'Body',[response])]);
  const parser = {parseFromString(...args) { trace.push(args); return {documentElement}; }};
  const source = (...args) => { trace.push(['source',...args]); return proof; };
  const get = (...args) => { trace.push(args); return Promise.resolve('<fresh/>'); };
  const run = (read=source,send=get) => scope.PersonalFileRecheck(opened,'A',read,send,parser);
  return {run,trace,proof,opened,key,file,size:row.children[3]};
}

test('Один точный запрос между независимыми проверками, разбор свежего ответа', async () => {
  const f = fixture(), result = f.run();
  f.opened.attachments[0].name = 'Другой';
  f.opened.itemId = 'другой';
  assert.equal(await result,true);
  assert.deepEqual(f.trace,[['source'],[request],['source'],['<fresh/>','application/xml']]);
});

const denied = [{canRead:false},{personal:false},{complete:false},{mailboxKey:'B'},
  {itemId:'B'},{changeKey:'v2'},{generation:undefined}];
test('Отказ до запроса', async () => {
  for (const patch of denied) {
    const f = fixture();
    Object.assign(f.proof,patch);
    assert.equal(await f.run(),false);
    assert.deepEqual(f.trace,[['source']]);
  }
  const f = fixture();
  assert.equal(await f.run(async () => f.proof),false);
  f.opened.attachments[0].inline = true;
  assert.equal(await f.run(),false);
  assert.deepEqual(f.trace,[]);
});

test('Отзыв и A→B→A даже при повторном использовании объекта источника', async () => {
  for (const patch of [...denied,{mailboxKey:'box',generation:3}]) {
    const f = fixture(), result = f.run();
    if (patch.generation === 3) Object.assign(f.proof,{mailboxKey:'B',generation:2});
    Object.assign(f.proof,patch);
    assert.equal(await result,false);
    assert.deepEqual(f.trace,[['source'],[request],['source']]);
  }
});

test('Новая версия или тот же файл с другим ID; подмена выбора не помогает', async () => {
  for (const version of [true,false]) {
    const f = fixture(), result = f.run();
    if (version) f.key.ChangeKey = 'v2';
    else f.file.Id = f.opened.attachments[0].id = 'B';
    assert.equal(await result,false);
    assert.equal(f.trace.length,4);
  }
  const f = fixture(), result = f.run();
  f.size.textContent = '8';
  f.opened.attachments[0].size = 8;
  assert.equal(await result,false);
  assert.equal(await fixture().run(undefined,async () => { throw Error(); }),false);
});
