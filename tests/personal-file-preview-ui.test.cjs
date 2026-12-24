'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const scope = vm.createContext({});
for (const name of ['personal-file-check','personal-file-preview','personal-file-preview-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);

function fixture(onCancel,secondSize=2,{empty=false,canAdd=true,name='План.txt',beforeList}={}) {
  const host = [];
  const doc = {createElement:tag=>({tag,attrs:{},children:[],ownerDocument:doc,textContent:'',
    setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
    removeAttribute(k){delete this.attrs[k];},
    focus(){doc.activeElement=this; doc.onFocus?.(this);},click(){return this.onclick();},
    set innerHTML(v){assert.fail('Только текст');}})};
  const root = doc.createElement('div');
  const attachments = (empty?[]:[1,secondSize]).map((size,i)=>({id:`hidden-${i+1}`,name,size,
    kind:'file',inline:false,type:'text/plain'}));
  const snapshot = {personal:true,complete:true,mailboxKey:'hidden-box',itemId:'hidden-item',changeKey:'hidden-key',attachments};
  const proof = {...snapshot,generation:1,canRead:true,canModify:true,snapshot};
  const original = structuredClone(snapshot), calls = [];
  let preview, local = ()=>({name:'Новый.txt',kind:'file',inline:false,type:'text/plain',bytes:Uint8Array.of(71,72,73)});
  // Источник остаётся у хоста. Страница получает только подписи и операции без данных файла.
  function open() {
    host.push('open');
    preview = scope.PersonalFilePreview(proof,()=>proof);
    if (!preview) return null;
    const p = preview;
    beforeList?.(proof);
    const files = p.list();
    if (files===null) return null;
    const session = {files,
      remove(index){calls.push(index); return p.remove(index);},
      addLocal(...args){calls.push(args); return p.add(local());},
      view(){host.push('view'); return p.view();},
      cancel(){host.push('cancel'); onCancel?.(); p.cancel();}};
    if (!canAdd) delete session.addLocal;
    return session;
  }
  const ui = scope.PersonalFilePreviewUI(root,open);
  const [opener] = root.children;
  opener.click();
  return {root,doc,ui,opener,proof,original,calls,host,preview,panel:root.children[0],source(fn){local=fn;}};
}
function nodes(root) { return [root,...root.children.flatMap(nodes)]; }
function buttons(root) {
  return nodes(root).filter(n=>n.tag==='button').map(b=>{
    assert.equal(b.type,'button'); assert.ok(b.textContent.trim()); return b;
  });
}
function comparison(f,after) {
  const all = nodes(f.root);
  assert.deepEqual(all.filter(n=>n.tag==='section' && n!==f.panel).map(n=>[n.attrs['aria-label'],
    nodes(n).filter(row=>row.tag==='li').map(row=>row.textContent)]),[['До',before],['После',after]]);
  assert.doesNotMatch(JSON.stringify(all.map(n=>[n.textContent,n.attrs])),/hidden-|71,72,73|GHI/);
  assert.deepEqual(buttons(f.root).map(b=>b.textContent),['Отмена']);
  assert.deepEqual(f.proof.snapshot,f.original);
}
const before = ['№1: План.txt (1 Б)','№2: План.txt (2 Б)'];

for (const canAdd of [false,true])
test(`Пустая панель: отмена, Escape и отказ открытия, ${canAdd?'с добавлением':'без добавления'}`,()=>{
  const f = fixture(undefined,2,{empty:true,canAdd});
  const message = 'Нет файлов для удаления.'+(canAdd?'':' Добавление файлов недоступно.');
  const statuses = root=>nodes(root).filter(n=>n.attrs.role==='status').map(n=>n.textContent);
  for (const close of ['Отмена','Escape','отказ']) {
    const [panel] = f.root.children, actions = buttons(panel), denied = close==='отказ';
    assert.deepEqual(statuses(panel),[denied?'Предпросмотр недоступен.':message]);
    assert.equal(f.doc.activeElement,actions[0]);
    assert.equal(actions[0].attrs['aria-description'],denied?undefined:message);
    if (denied) assert.deepEqual(actions.map(n=>n.textContent),['Отмена']);
    if (close==='Escape') panel.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
    else actions.at(-1).click();
    assert.deepEqual(statuses(panel),[]);
    assert.equal(actions[0].attrs['aria-description'],undefined);
    assert.deepEqual(f.root.children,[f.opener]);
    assert.equal(f.doc.activeElement,f.opener);
    if (close==='Escape') f.proof.canModify=false;
    if (!denied) f.opener.click();
  }
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.host,['open','cancel','open','cancel','open']);
  assert.deepEqual(f.proof.snapshot,f.original);
});

for (const canAdd of [false,true]) for (const empty of [false,true])
test(`Панель: ${canAdd?'полный хост':'только удаление'}, ${empty?'без файлов':'с файлами'}`,()=>{
  const f = fixture(undefined,2,{empty,canAdd}), actions = buttons(f.root);
  const labels = empty?[]:before.map(s=>'Удалить '+s);
  if (canAdd) labels.push('Добавить тестовый файл');
  assert.deepEqual(actions.map(b=>b.textContent),[...labels,'Отмена']);
  if (!empty) assert.deepEqual(f.panel.children.map(n=>n.textContent),
    ['Только предпросмотр. Изменения не сохраняются.',...labels,'Отмена']);
  assert.equal(f.doc.activeElement,actions[0]);
  assert.deepEqual(f.host,['open']);
  if (labels.length) {
    actions[0].click();
    assert.ok(!nodes(f.panel).some(n=>n.attrs.role==='status'));
    assert.equal(f.doc.activeElement,actions.at(-1));
    assert.deepEqual(Array.from(f.preview.view().after,row=>row.name),[empty?'Новый.txt':'План.txt']);
  }
  const events = [];
  f.panel.onkeydown({key:'Escape',preventDefault(){events.push('default');},stopPropagation(){events.push('stop');}});
  assert.deepEqual(events,['default','stop']);
  assert.deepEqual(f.root.children,[f.opener]);
  assert.equal(f.doc.activeElement,f.opener);
  f.opener.click();
  const stale = buttons(f.root);
  f.ui.revoke();
  stale.forEach(b=>b.click()); f.opener.click();
  assert.deepEqual(f.root.children,[]);
  assert.deepEqual(f.calls,empty?(canAdd?[[]]:[]):[0]);
  assert.deepEqual(f.host,['open',...(labels.length?['view']:[]),'cancel','open','cancel']);
  assert.deepEqual(f.proof.snapshot,f.original);
});

function noNames(f) {
  for (const root of [f.root,f.panel])
    assert.doesNotMatch(JSON.stringify(nodes(root).map(n=>[n.textContent,n.attrs])),/План|Новый|hidden-error|aria-description|Выбрано:|Ничего не сохранено/);
}

test('Одинаковые имена и размеры: только пояснение различает удаление №1 и №2',()=>{
  const texts = [0,1].map(index=>{
    const f = fixture(undefined,1);
    const actions = buttons(f.root), heard = [];
    f.doc.onFocus = el=>heard.push([el===actions.at(-1),el.attrs['aria-description']]);
    actions[index].click();
    assert.deepEqual(heard,[[true,`Только предпросмотр. Выбрано: удаление файла №${index+1}: План.txt (1 Б). Файлов до: 2, после: 1. Изменения не сохраняются.`]]);
    assert.deepEqual(f.calls,[index]);
    assert.deepEqual(f.proof.snapshot,f.original);
    const text = nodes(f.panel).map(n=>n.textContent).filter(Boolean);
    f.ui.revoke();
    noNames(f);
    return text;
  });
  assert.notDeepEqual(texts[0],texts[1]);
  for (const [index,text] of texts.entries()) {
    assert.deepEqual(text,['До',before[0],'№2: План.txt (1 Б)','После',before[0],'Отмена',
      `Выбрано: удаление файла №${index+1}. Ничего не сохранено.`]);
  }
});

for (const index of [1,2]) for (const mode of ['Отмена','Escape','revoke','отзыв внутри cancel']) {
  test(`Ошибка cancel на До/После: ${index===1?'удаление':'добавление'}, ${mode}`,()=>{
    const f = fixture(()=>{
      if (mode==='отзыв внутри cancel') f.ui.revoke();
      throw Error('hidden-error');
    });
    const actions = buttons(f.root), cancel = actions.at(-1), focus = [], events = [];
    actions[index].click();
    comparison(f,index===1?[before[0]]:[...before,'№3: Новый.txt (3 Б)']);
    assert.ok(cancel.attrs['aria-description']);
    f.doc.onFocus = el=>focus.push(el);
    const escape = ()=>f.panel.onkeydown({key:'Escape',preventDefault(){events.push('default');},stopPropagation(){events.push('stop');}});
    if (mode==='Escape') escape();
    else if (mode==='revoke') f.ui.revoke();
    else cancel.click();
    const revoked = mode==='revoke' || mode==='отзыв внутри cancel';
    actions.forEach(b=>b.click()); escape();
    if (revoked) { f.ui.revoke(); f.opener.click(); }
    assert.deepEqual(events,mode==='Escape'?['default','stop']:[]);
    assert.deepEqual(f.root.children,revoked?[]:[f.opener]);
    assert.deepEqual(focus,revoked?[]:[f.opener]);
    assert.equal(cancel.attrs['aria-description'],undefined);
    noNames(f);
    assert.deepEqual(f.calls,index===1?[1]:[[]]);
    assert.deepEqual(f.host,['open','view','cancel']);
    assert.deepEqual(f.proof.snapshot,f.original);
  });
}

test('Ошибка cancel при отказе: только общий статус, отзыв окончателен',()=>{
  for (const revoke of [false,true]) {
    const f = fixture(()=>{ if (revoke) f.ui.revoke(); throw Error('hidden-error'); });
    const actions = buttons(f.root), cancel = actions.at(-1), focus = [];
    f.doc.onFocus = el=>focus.push(el);
    f.source(()=>null);
    actions[2].click();
    noNames(f);
    if (!revoke) {
      assert.deepEqual(nodes(f.root).filter(n=>n.attrs.role==='status').map(n=>n.textContent),['Предпросмотр недоступен.']);
      assert.deepEqual(buttons(f.root),[cancel]);
    }
    cancel.click(); f.ui.revoke();
    assert.deepEqual(focus,revoke?[]:[cancel,f.opener]);
    assert.deepEqual(f.root.children,[]);
    assert.deepEqual(f.host,['open','cancel']);
    assert.deepEqual(f.calls,[[]]);
    assert.deepEqual(f.proof.snapshot,f.original);
  }
});

test('Контрпример: уже при фокусе на Отмене слышны выбор и оба количества',()=>{
  for (const [index,choice,after] of [[1,'удаление файла №2',1],[0,'удаление файла №1',1],[2,'добавление файла',3]]) {
    const f = fixture(), actions = buttons(f.root), cancel = actions.at(-1), heard = [];
    assert.equal(cancel.attrs['aria-description'],undefined);
    f.doc.onFocus = el=>heard.push([el===cancel,el.attrs['aria-description']]);
    actions[index].click();
    const spoken = index===2 ? choice : `удаление файла ${before[index]}`;
    assert.deepEqual(heard,[[true,`Только предпросмотр. Выбрано: ${spoken}. Файлов до: 2, после: ${after}. Изменения не сохраняются.`]]);
    assert.equal(f.doc.activeElement,cancel);
    assert.equal(cancel.attrs['aria-description'],heard[0][1]);
    assert.ok(nodes(f.panel).some(n=>n.tag==='p' && n.textContent===`Выбрано: ${choice}. Ничего не сохранено.`));
  }
});

test('D25: потеря права перед list закрывает сеанс до нового открытия',()=>{
  let deny = true;
  const f = fixture(undefined,2,{beforeList(proof){if (deny) proof.canModify=false;}});
  assert.ok(f.preview);
  assert.equal(f.panel.children[0].attrs.role,'status');
  assert.deepEqual(f.panel.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
  const [cancel] = buttons(f.panel);
  assert.equal(f.doc.activeElement,cancel);
  noNames(f);
  deny = false;
  f.proof.canModify=true;
  assert.equal(f.preview.list(),null);
  assert.equal(f.preview.remove(1),null);
  f.opener.click();
  assert.deepEqual(buttons(f.root),[cancel]);
  cancel.click();
  f.opener.click();
  const second = buttons(f.root)[1];
  assert.equal(second.textContent,'Удалить '+before[1]);
  second.click();
  assert.deepEqual(f.calls,[1]);
  assert.deepEqual(f.host,['open','open','view']);
  assert.equal(f.preview.list(),null);
  assert.deepEqual(nodes(f.root).filter(n=>n.tag==='li').map(n=>n.textContent),[...before,before[0]]);
});

test('D25: одна подпись на кнопках, в До и при фокусе после выбора №2',()=>{
  const f = fixture(undefined,2,{name:'hidden-dir/Пл\u200bан.txt'}), actions = buttons(f.root), heard = [];
  for (const row of f.preview.list()) assert.deepEqual(Reflect.ownKeys(row).sort(),['name','size']);
  assert.deepEqual(actions.map(b=>b.textContent),[...before.map(s=>'Удалить '+s),'Добавить тестовый файл','Отмена']);
  assert.equal(f.doc.activeElement,actions[0]);
  f.doc.onFocus = el=>heard.push([el===actions.at(-1),el.attrs['aria-description']]);
  actions[1].click();
  assert.deepEqual(f.calls,[1]);
  comparison(f,[before[0]]);
  assert.deepEqual(heard,[[true,`Только предпросмотр. Выбрано: удаление файла ${before[1]}. Файлов до: 2, после: 1. Изменения не сохраняются.`]]);
});

test('Удаление №2: при фокусе только проверенная подпись без пути, при отказе нет имени',()=>{
  for (const denied of [false,true]) {
    const f = fixture(undefined,2,{name:'hidden-dir/План.txt'}), actions = buttons(f.root), heard = [];
    if (denied) f.proof.canModify=false;
    f.doc.onFocus = el=>heard.push([el===actions.at(-1),el.attrs['aria-description']]);
    actions[1].click();
    assert.deepEqual(heard,[[true,denied?undefined:'Только предпросмотр. Выбрано: удаление файла №2: План.txt (2 Б). Файлов до: 2, после: 1. Изменения не сохраняются.']]);
    if (denied) {
      noNames(f);
      assert.deepEqual(f.panel.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
    } else comparison(f,[before[0]]);
  }
});

test('Синхронная отмена или отзыв при фокусе не оставляют описания результата',()=>{
  for (const revoke of [false,true]) {
    const f = fixture(), actions = buttons(f.root), cancel = actions.at(-1);
    let description;
    f.doc.onFocus = el=>{
      if (el!==cancel) return;
      description = el.attrs['aria-description'];
      if (revoke) f.ui.revoke(); else cancel.click();
    };
    actions[1].click();
    assert.match(description,/№2: План\.txt \(2 Б\)/);
    noNames(f);
    assert.equal(cancel.attrs['aria-description'],undefined);
    assert.equal(f.preview.view(),null);
    assert.deepEqual(f.root.children,revoke?[]:[f.opener]);
    if (!revoke) {
      assert.equal(f.doc.activeElement,f.opener);
      f.opener.click();
      assert.equal(buttons(f.root).at(-1).attrs['aria-description'],undefined);
    }
  }
});

test('Контрпример: выбор №2 оставляет первый одноимённый файл, отмена возвращает фокус',()=>{
  const f = fixture(), actions = buttons(f.root);
  assert.deepEqual(actions.map(b=>b.textContent),[...before.map(s=>'Удалить '+s),'Добавить тестовый файл','Отмена']);
  assert.equal(f.doc.activeElement,actions[0]);
  actions[1].click();
  assert.deepEqual(f.calls,[1]);
  comparison(f,[before[0]]);
  const [cancel] = buttons(f.root);
  assert.equal(f.doc.activeElement,cancel);
  cancel.click();
  assert.equal(f.preview.view(),null);
  assert.deepEqual(buttons(f.root),[f.opener]);
  assert.equal(f.doc.activeElement,f.opener);
  f.opener.click(); actions[2].click(); cancel.click();
  assert.deepEqual(f.calls,[1]);
  assert.equal(buttons(f.root).length,4);
});

test('Локальное добавление без аргументов; Escape не закрывает родительскую карточку',()=>{
  const f = fixture();
  assert.deepEqual(f.calls,[]);
  buttons(f.root)[2].click();
  assert.deepEqual(f.calls,[[]]);
  comparison(f,[...before,'№3: Новый.txt (3 Б)']);
  const events = [];
  f.panel.onkeydown({key:'Enter'});
  assert.ok(f.preview.view());
  f.panel.onkeydown({key:'Escape',preventDefault(){events.push('default');},stopPropagation(){events.push('stop');}});
  assert.deepEqual(events,['default','stop']);
  assert.equal(buttons(f.panel)[0].attrs['aria-description'],undefined);
  assert.equal(f.preview.view(),null);
  assert.equal(f.doc.activeElement,f.opener);
  assert.deepEqual(f.root.children,[f.opener]);
});

test('Отзыв хоста до, во время и после выбора окончателен',()=>{
  for (const phase of ['до','во время','после']) {
    const f = fixture(), actions = buttons(f.root);
    if (phase==='во время') f.source(()=>{f.ui.revoke(); return null;});
    if (phase!=='до') actions[2].click();
    if (phase==='после') assert.ok(f.preview.view());
    f.ui.revoke(); f.ui.revoke();
    assert.equal(f.preview.remove(0),null);
    assert.equal(f.preview.view(),null);
    actions.forEach(b=>b.click()); f.opener.click();
    assert.deepEqual(f.calls,phase==='до'?[]:[[]]);
    assert.deepEqual(f.root.children,[]);
  }
});

test('При потере прав или ошибке источника нет сравнения и деталей отказа',()=>{
  for (const stale of [true,false]) {
    const f = fixture();
    if (stale) f.proof.canModify=false;
    else f.source(()=>{throw Error('hidden-error');});
    buttons(f.root)[2].click();
    assert.equal(f.preview.view(),null);
    assert.equal(f.preview.remove(0),null);
    assert.deepEqual(nodes(f.root).filter(n=>n.attrs.role==='status').map(n=>n.textContent),['Предпросмотр недоступен.']);
    noNames(f);
    assert.equal(buttons(f.root)[0].attrs['aria-description'],undefined);
    assert.deepEqual(buttons(f.root).map(b=>b.textContent),['Отмена']);
  }
});
