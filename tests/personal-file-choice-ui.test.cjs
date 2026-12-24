'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), scope = vm.createContext({});
for (const name of ['core','personal-file-query','personal-file-metadata','personal-file-response','personal-file-check','personal-file-recheck','personal-file-choice','personal-file-panel','personal-file-choice-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);

function fixture() {
  const doc = {createElement:tag=>({tag,children:[],textContent:'',attrs:{},ownerDocument:doc,
    setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
    set innerHTML(v){assert.fail('Только текст');}})};
  const root = doc.createElement('div'), calls = [];
  const binding = {mailboxKey:'box',itemId:'E&1',changeKey:'v',personal:true,complete:true};
  const attachments = ['hidden-A','hidden-B'].map(id=>({id,kind:'file',inline:false,name:'dir/<План>',size:7,type:'text/plain'}));
  const proof = {...binding,generation:1,canRead:true,snapshot:{...binding,attachments}};
  const s = 'http://schemas.xmlsoap.org/soap/envelope/';
  const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
  const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
  const el = (namespaceURI,localName,children=[],attrs={},textContent='') =>
    ({namespaceURI,localName,children,getAttribute:k=>attrs[k],textContent});
  const leaf = (name,v) => el(t,name,[],{},v);
  const rows = attachments.map((a,i)=>el(t,'FileAttachment',[
    el(t,'AttachmentId',[],{Id:a.id}),leaf('Name',a.name),leaf('ContentType',a.type),
    leaf('Size',i?'7':'8'),leaf('IsInline','false')]));
  const item = el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'E&1',ChangeKey:'v'}),leaf('HasAttachments','true'),el(t,'Attachments',rows)]);
  const msg = el(m,'GetItemResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),el(m,'Items',[item])],{ResponseClass:'Success'});
  const response = el(m,'GetItemResponse',[el(m,'ResponseMessages',[msg])]);
  const documentElement = el(s,'Envelope',[el(s,'Body',[response])]);
  let finish;
  const getItem = (...args)=>new Promise(resolve=>{calls.push(args);finish=resolve;});
  const choice = scope.PersonalFileChoice(()=>proof,getItem,{parseFromString:()=>({documentElement})});
  return {root,proof,calls,reply:()=>finish('<fresh/>'),ui:scope.PersonalFileChoiceUI(root,choice)};
}

test('Без автоматического чтения; одинаковые подписи различимы, сверка по выбранной строке',async()=>{
  for (const i of [0,1]) {
    const {ui,root,calls,reply} = fixture();
    ui.open();
    assert.deepEqual(calls,[]);
    assert.equal(root.children.length,3);
    const [a,b,status] = root.children;
    for (const [j,button] of [a,b].entries()) {
      assert.equal(button.tag,'button');
      assert.equal(button.type,'button');
      assert.equal(button.textContent,`Сравнить метаданные №${j+1}: _План_ (7 Б)`);
      assert.deepEqual(button.attrs,{});
    }
    assert.equal(status.attrs.role,'status');
    const pending = root.children[i].onclick();
    assert.ok(a.disabled && b.disabled);
    await root.children[1-i].onclick();
    assert.deepEqual(calls,[[scope.PersonalFileQuery('E&1')]]);
    reply(); await pending;
    assert.equal(status.textContent,i?'№2: метаданные совпадают.':'№1: совпадение не подтверждено.');
    assert.ok(!a.disabled && !b.disabled);
  }
});

test('Отзыв и повторное открытие исключают старую кнопку и поздний ответ',async()=>{
  for (const action of ['revoke','open']) {
    const {ui,root,calls,reply} = fixture();
    ui.open();
    const [,old,status] = root.children, pending = old.onclick(), before = status.textContent;
    ui[action]();
    if (action==='revoke') { assert.deepEqual(root.children,[]); ui.open(); }
    const current = root.children[1];
    reply(); await pending;
    assert.equal(status.textContent,before);
    assert.equal(root.children[2].textContent,'');
    await old.onclick();
    assert.equal(calls.length,1);
    const fresh = current.onclick();
    assert.equal(calls.length,2);
    reply(); await fresh;
    assert.equal(root.children[2].textContent,'№2: метаданные совпадают.');
  }
});

test('Сообщение об отсутствии только для проверенного списка, до отзыва или нового открытия',async()=>{
  const {ui,root,proof,calls} = fixture(), rows = proof.snapshot.attachments;
  ui.open();
  const old = root.children[0];
  for (const inline of [true,false]) {
    if (inline) rows.forEach(r=>r.inline=true);
    else rows.length=0;
    ui.open();
    await old.onclick();
    assert.equal(root.children.length,1);
    const [status] = root.children;
    assert.equal(status.tag,'div');
    assert.deepEqual(status.attrs,{role:'status'});
    assert.equal(status.textContent,'Нет подходящих файлов для сравнения.');
    proof.canRead=false;
    ui.open();
    assert.deepEqual(root.children,[]);
    proof.canRead=true;
    ui.open();
    ui.revoke();
    assert.deepEqual(root.children,[]);
  }
  assert.deepEqual(calls,[]);
});

test('Без права чтения нет запроса, при новом открытии нет строк',async()=>{
  const {ui,root,calls,proof} = fixture();
  ui.open(); proof.canRead=false;
  await root.children[0].onclick();
  ui.open();
  assert.deepEqual(root.children,[]);
  assert.deepEqual(calls,[]);
});
