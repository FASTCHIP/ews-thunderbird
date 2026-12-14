// Исключение localInventory() при обновлении страницы настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const empty='Лишних файлов в каталоге локальных данных нет.';
const failed='Не удалось обновить список лишних файлов: отказано в доступе. Список может быть неполным.';
const retained=failed+' Показаны строки из последнего успешного чтения. Данные могут быть устаревшими.';
const denied=()=>Object.assign(new Error('отказано в доступе'),{name:'NotAllowedError'});
const file=name=>({file:name.repeat(64)+'.json',bytes:10,ageMs:60000});
const pass=['inspect','localInventory'];

async function boot(...inventories){
  const document={activeElement:null,getElementById:id=>id==='orphans'?orphans:null,createElement:()=>new Element()};
  class Element{
    constructor(){this.children=[];this.parentNode=null;this.text='';}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    remove(){if(this.parentNode){if(this.contains(document.activeElement))document.activeElement=null;
      const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}}
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    focus(){document.activeElement=this;}
    get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
    set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
  }
  const orphans=new Element(),calls=[];
  const api={inspect:async()=>{calls.push('inspect');return {calendars:[]};},
    localInventory:async()=>{calls.push('localInventory');const result=inventories.shift();
      if(result instanceof Error)throw result;return result;}};
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {orphans,calls,tick,document};
}

test('повторное исключение сохраняет строки и фокус, пустой ответ очищает список',async()=>{
  const h=await boot({orphans:[file('a'),file('b')]},denied(),denied(),{orphans:[]});
  assert.equal(h.orphans.children.length,2);
  const [a,b]=h.orphans.children;
  const button=b.children[2].children[0];button.focus();
  let notice;
  for(let i=0;i<2;i++){
    await h.tick();
    assert.equal(h.orphans.children.length,3);
    assert.equal(h.orphans.children[0],a);
    assert.equal(h.orphans.children[1],b);
    notice??=h.orphans.children[2];
    assert.equal(h.orphans.children[2],notice);
    assert.equal(notice.textContent,retained);
    assert.equal(h.document.activeElement,button);
    assert.ok(!h.orphans.textContent.includes(empty));
  }
  await h.tick();
  assert.equal(a.parentNode,null);
  assert.equal(b.parentNode,null);
  assert.equal(h.orphans.children.length,1);
  assert.equal(h.orphans.textContent,empty);
  assert.deepEqual(h.calls,[...pass,...pass,...pass,...pass]);
});

test('исключение без прежних строк показывает только прежнее сообщение об ошибке',async()=>{
  const h=await boot(denied());
  assert.equal(h.orphans.children.length,1);
  assert.equal(h.orphans.textContent,failed);
  assert.deepEqual(h.calls,pass);
});

test('list-failed сохраняет прежний текст с сохранёнными строками и без них',async()=>{
  const listFailed={orphans:null,inventoryError:'list-failed'};
  const h=await boot(listFailed,{orphans:[file('a')]},denied(),listFailed,null);
  assert.equal(h.orphans.textContent,'Не удалось прочитать список лишних файлов при этом обновлении.');
  await h.tick();
  await h.tick();
  assert.equal(h.orphans.children[1].textContent,retained);
  await h.tick();
  assert.equal(h.orphans.children.length,2);
  assert.equal(h.orphans.children[1].textContent,'Не удалось прочитать список лишних файлов при этом обновлении. Показаны строки из последнего успешного чтения.');
  await h.tick();
  assert.equal(h.orphans.textContent,'Список лишних файлов недоступен.');
});

test('непустой ответ после исключения удаляет исчезнувшую строку и восстанавливает порядок и фокус',async()=>{
  const a=file('a'),b=file('b'),c=file('c');
  const h=await boot({orphans:[a,b]},denied(),{orphans:[c,b]});
  const [rowA,rowB]=h.orphans.children;
  const button=rowB.children[2].children[0];button.focus();
  await h.tick();
  const notice=h.orphans.children[2];
  assert.equal(notice.textContent,retained);
  await h.tick();
  assert.equal(h.orphans.children.length,2);
  assert.equal(h.orphans.children[0].children[0].textContent,'cccccccccccc….json');
  assert.equal(h.orphans.children[1],rowB);
  assert.equal(rowA.parentNode,null);
  assert.equal(notice.parentNode,null);
  assert.equal(h.document.activeElement,button);
  assert.deepEqual(h.calls,[...pass,...pass,...pass]);
});
