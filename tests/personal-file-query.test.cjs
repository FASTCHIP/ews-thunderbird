'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','personal-file-query','personal-file-metadata','personal-file-response'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);
const {PersonalFileQuery:query, PersonalFileResponse:{parse}} = scope;
const s = 'http://schemas.xmlsoap.org/soap/envelope/';
const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
const t = 'http://schemas.microsoft.com/exchange/services/2006/types';

test('Один GetItem: только IdOnly и два поля метаданных, ID экранирован один раз', () => {
  const xml = query(`A&<>"'&amp;`);
  assert.equal(xml,`<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="${s}" xmlns:m="${m}" xmlns:t="${t}">` +
    '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>' +
    '<s:Body><m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
    '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>' +
    '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="A&amp;&lt;&gt;&quot;&apos;&amp;amp;"/>' +
    '</m:ItemIds></m:GetItem></s:Body></s:Envelope>');
  assert.doesNotMatch(xml,/item:Body|t:Body|GetAttachment|AttachmentId|Content|ChangeKey|Subject|ParentFolderId/);
});

test('Предел ID до экранирования; без приведения, обрезки и подстановок', () => {
  const id = 'a'.repeat(4095)+'&';
  assert.ok(query(id).includes(`Id="${'a'.repeat(4095)}&amp;"`));
  for (const bad of [undefined,null,1,['a'],{toString(){throw Error();}},'',id+'b',' a','a b','a\n',
    'a\u00a0b','a\0','a\x7f','a\u202e','a\ud800','a\ufffe','a\uffff']) assert.equal(query(bad),null);
});

test('C3c сверяет ID и версию ответа с отдельно проверенным контекстом', () => {
  const source = {personal:true,complete:true,mailboxKey:'box',itemId:'event',changeKey:'ck'};
  const request = query(source.itemId);
  assert.ok(request.includes('<t:ItemId Id="event"/>'));
  const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
    ({namespaceURI,localName,children,getAttribute:k=>attrs[k],textContent});
  const key = {Id:'event',ChangeKey:'ck'};
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],key),el(t,'HasAttachments',[],{},'false')]);
  const msg = el(m,'GetItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),el(m,'Items',[item])],{ResponseClass:'Success'});
  const response = el(m,'GetItemResponse',[el(m,'ResponseMessages',[msg])]);
  const documentElement = el(s,'Envelope',[el(s,'Body',[response])]);
  const read = proof => parse({parseFromString:()=>({documentElement})},'<fixture/>',proof);
  assert.deepEqual({...read(source),attachments:Array.from(read(source).attachments)},{...source,attachments:[]});
  for (const proof of [request,undefined,{...source,personal:false},{...source,complete:false},{...source,mailboxKey:''}])
    assert.equal(read(proof),null);
  key.ChangeKey='old';
  assert.equal(read(source),null);
  key.ChangeKey='ck'; key.Id='other';
  assert.equal(read(source),null);
});
