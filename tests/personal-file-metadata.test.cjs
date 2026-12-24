'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['personal-file-check','personal-file-metadata'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);
const {PersonalFileMetadata: project, PersonalFileCheck: check} = scope;
const source = {personal:true, complete:true, mailboxKey:'box', itemId:'event', changeKey:'ck'};
const el = (localName, children=[], attrs={}, textContent='') => ({localName, children, textContent,
  namespaceURI:'http://schemas.microsoft.com/exchange/services/2006/types', getAttribute:k => attrs[k] ?? null});
const field = (k,v) => el(k,[],{},v);
const file = (Id='A',inline='false',kind='FileAttachment') => el(kind,[el('AttachmentId',[],{Id}),
  field('Name','План.txt'),field('ContentType','text/plain'),field('Size','0'),field('IsInline',inline)]);
const item = (rows=[file()],ChangeKey='ck') => el('CalendarItem',[el('ItemId',[],{Id:'event',ChangeKey}),
  field('HasAttachments',String(!!rows.length)),el('Attachments',rows)]);
function deny(dom, proof=source) {
  const bad = project(dom,proof);
  assert.equal(bad,null);
  assert.equal(check(project(item(),source),bad,'A'),false);
}

test('C3: два ответа, выбор по ID, без встроенных файлов и элементов', () => {
  const rows = () => [file(),file('B','true'),file('C','false','ItemAttachment')];
  const a = project(item(rows()),source), b = project(item(rows().reverse()),source);
  assert.deepEqual(structuredClone(a.attachments[0]),{id:'A',kind:'file',inline:false,name:'План.txt',size:0,type:'text/plain'});
  assert.equal(a.attachments.length,3);
  assert.equal(a.attachments[2].kind,'item');
  assert.equal(check(a,b,'A'),true);
  for (const id of ['B','C','План.txt']) assert.equal(check(a,b,id),false);
  const next = project(item([file()],'new'),{...source,changeKey:'new'});
  assert.equal(next.changeKey,'new');
  assert.equal(check(a,next,'A'),false);
});

test('Нужны подтверждение источника, точная привязка и согласованный список', () => {
  for (const key of Object.keys(source)) {
    const proof = {...source}; delete proof[key]; deny(item(),proof);
  }
  for (const patch of [{personal:1},{complete:false},{mailboxKey:'a b'},{itemId:'other'},{changeKey:'new'}])
    deny(item(),{...source,...patch});
  deny(item([file()],'new')); deny(item([file(),file('A','true')]));
  const empty = item([]); empty.children.pop();
  assert.equal(project(empty,source).attachments.length,0);
  for (const [rows,value] of [[[],'true'],[[file()],'false'],[[file()],'yes']]) {
    const dom = item(rows); dom.children[1].textContent = value; deny(dom);
  }
});

test('Пропуски, дубли, чужие и вложенные узлы исключают весь снимок', () => {
  for (const make of [item,file]) for (const [i,node] of make().children.entries()) {
    const reject = x => deny(make===item ? x : item([x]));
    const missing = make(); missing.children.splice(i,1); reject(missing);
    const twice = make(); twice.children.push(node); reject(twice);
    const foreign = make(); foreign.children[i].namespaceURI = 'other'; reject(foreign);
    const nested = make(); nested.children[i].children.push(el('Extra')); reject(nested);
  }
  deny({...item(),namespaceURI:'other'}); deny(item([file('B','false','ReferenceAttachment')]));
  deny(item([{...file(),namespaceURI:'other'}])); deny(item([file('')]));
  let reads = 0;
  const row = file(); row.children.push({ ...el('Content'), get textContent() { reads++; throw Error(); }});
  deny(item([row])); assert.equal(reads,0);
});

test('Явный xsi:nil и примесь текста не подтверждают метаданные', () => {
  for (let i=0; i<10; i++) {
    const row=file(), dom=item([row]);
    const node=[dom,...dom.children,row,...row.children][i];
    node.getAttributeNS=(ns,k)=>ns==='http://www.w3.org/2001/XMLSchema-instance' && k==='nil' ? 'true' : null;
    deny(dom);
  }
  for (let i=0; i<5; i++) {
    const row=file(), dom=item([row]);
    const node=[dom,dom.children[0],dom.children[2],row,row.children[0]][i];
    node.childNodes=[{nodeType:4,textContent:'?'}];
    deny(dom);
  }
});

test('Границы C3 и строгие значения даже у соседней строки', () => {
  for (const [i,values] of [[1,[' a','a\u202eb','x'.repeat(256)]],[2,['bad','x/'+'a'.repeat(254)]],
    [3,['','-1','1e2','0.5',' 1','52428801']],[4,['','False','no']]]) for (const v of values) {
    const row = file('B'); row.children[i].textContent = v; deny(item([file(),row]));
  }
  deny(item([file('a b')])); deny(item([file('x'.repeat(4097))]));
  const id = 'x'.repeat(4096), rows = Array.from({length:19},(_,i) => file(String(i)));
  const row = file(id); rows.push(row);
  row.children[1].textContent = 'я'.repeat(255); row.children[2].textContent = 'x/'+'a'.repeat(253);
  row.children[3].textContent = '52428800';
  assert.equal(check(project(item(rows),source),project(item([...rows]),source),id),true);
  deny(item([...rows,file()]));
});
