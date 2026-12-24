'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['personal-file-check','personal-file-metadata','personal-file-response'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);
const {PersonalFileResponse:{parse}, PersonalFileCheck:check} = scope;
const source = {personal:true, complete:true, mailboxKey:'box', itemId:'event', changeKey:'ck'};
const s = 'http://schemas.xmlsoap.org/soap/envelope/';
const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
const xsi = 'http://www.w3.org/2001/XMLSchema-instance';
const xml = '<fixture/>';

// Синтетический DOM после разрешения пространств имён, не токенизатор XML.
function el(namespaceURI,localName,children=[],attrs={},text='') {
  const attributes = Object.entries(attrs).map(([localName,value]) => ({localName,value,namespaceURI:null}));
  const attr = (ns,k) => attributes.find(a => a.namespaceURI===ns && a.localName===k)?.value ?? null;
  return {namespaceURI,localName,children,attributes,getAttributeNS:attr,getAttribute:k=>attr(null,k),
    childNodes:text ? [{nodeType:3,textContent:text}] : [...children],
    get textContent() { return this.childNodes.map(n=>n.textContent).join(''); }};
}
function fixture() {
  const leaf = (name,v) => el(t,name,[],{},v);
  const size = leaf('Size','7'), file = el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id:'A'}),
    leaf('Name','План.txt'),leaf('ContentType','text/plain'),size,leaf('IsInline','false')]);
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'event',ChangeKey:'ck'}),
    leaf('HasAttachments','true'),el(t,'Attachments',[file])]);
  const items = el(m,'Items',[item]), code = el(m,'ResponseCode',[],{},'NoError');
  const msg = el(m,'GetItemResponseMessage',[code,items],{ResponseClass:'Success'});
  const list = el(m,'ResponseMessages',[msg]), response = el(m,'GetItemResponse',[list]);
  const body = el(s,'Body',[response]), root = el(s,'Envelope',[body]), doc = {documentElement:root};
  const parser = {parseFromString(input,type) { assert.equal(input,xml); assert.equal(type,'application/xml'); return doc; }};
  return {root,body,response,list,msg,code,items,item,file,size,doc,parser};
}
const snapshot = (f=fixture(),proof=source) => parse(f.parser,xml,proof);

test('Два ответа через C3b и C3: совпадение, изменение файла и привязки', () => {
  const a = snapshot(), f = fixture();
  f.root.children.unshift(el(s,'Header',[el(t,'ServerVersionInfo',[],{Version:'v'})]));
  f.body.childNodes.push({nodeType:3,textContent:'\n '});
  assert.equal(check(a,snapshot(f),'A'),true);
  assert.equal(check(a,snapshot(f,{...source,mailboxKey:'other'}),'A'),false);
  f.size.childNodes[0].textContent='8';
  assert.equal(check(a,snapshot(f),'A'),false);
  for (const patch of [{personal:false},{complete:false},{changeKey:'new'},{itemId:'other'}])
    assert.equal(snapshot(f,{...source,...patch}),null);
});

test('Только прямые уникальные узлы без nil, чужих пространств и примеси текста', () => {
  for (const key of ['root','body','response','list','msg','code','items','item']) {
    for (const change of ['foreign','nil','text','missing','duplicate','wrapper']) {
      const f=fixture(), n=f[key];
      if (change==='foreign') n.namespaceURI='urn:other';
      else if (change==='nil') n.attributes.push({namespaceURI:xsi,localName:'nil',value:'1'});
      else if (change==='text') n.childNodes.push({nodeType:4,textContent:'?'});
      else if (key==='root') f.doc.documentElement=el(s,'Wrapper',[n]);
      else {
        const siblings=Object.values(f).find(p=>p.children?.includes(n)).children;
        if (change==='duplicate') siblings.push(n);
        else siblings.splice(siblings.indexOf(n),1,...(change==='missing'?[]:[el(m,'Wrapper',[n])]));
      }
      assert.equal(snapshot(f),null,`${key}: ${change}`);
    }
  }
});

test('Смешанный результат, Fault, неоднозначный статус и Content исключают снимок', () => {
  let reads=0;
  const a=snapshot();
  for (const mutate of [f=>f.body.children.push(el(s,'Fault')), f=>f.items.children.push(el(t,'Message')),
    f=>f.list.children.push(el(m,'GetItemResponseMessage',[],{ResponseClass:'Error'})),
    f=>f.msg.attributes[0].value='Warning', f=>f.msg.attributes.pop(),
    f=>f.msg.attributes.push({...f.msg.attributes[0],namespaceURI:'urn:x'}),
    f=>f.code.childNodes[0].textContent='ErrorAccessDenied', f=>f.code.children.push(el(m,'Extra')),
    f=>f.root.children.unshift(el(s,'Header',[f.msg])), f=>f.doc.doctype={},
    f=>f.file.children.push({namespaceURI:t,localName:'Content',get textContent(){reads++;throw Error();}})]) {
    const f=fixture(); mutate(f);
    const b=snapshot(f); assert.equal(b,null); assert.equal(check(a,b,'A'),false);
  }
  assert.equal(reads,0);
});

test('До парсера: тип, пустота, размер и DTD; ошибки парсера закрыты', () => {
  let calls=0;
  const parser={parseFromString(){calls++; throw Error();}};
  for (const bad of [null,{},'  ','<!DOCTYPE a>'+xml,'<!ENTITY a "x">'+xml,xml+' '.repeat(256*1024)])
    assert.equal(parse(parser,bad,source),null);
  assert.equal(calls,0);
  assert.equal(parse(parser,xml,source),null); assert.equal(calls,1);
  assert.equal(parse({parseFromString:()=>({documentElement:el('urn:error','parsererror')})},xml,source),null);
});
