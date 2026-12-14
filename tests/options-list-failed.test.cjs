// Сбой чтения каталога на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const empty='Лишних файлов в каталоге локальных данных нет.';
const unavailable='Список лишних файлов недоступен.';
const listFailed={orphans:null,inventoryError:'list-failed'};
const file=(name,details={})=>({file:name.repeat(64)+'.json',bytes:10,ageMs:60000,...details});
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
  const api={inspect:async()=>{calls.push('inspect');return {calendars:[]};}};
  if(inventories.length)api.localInventory=async()=>{calls.push('localInventory');return inventories.shift();};
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {orphans,calls,tick,document};
}

test('сбой чтения сохраняет строки и фокус, а пустой ответ удаляет строки',async()=>{
  const h=await boot({orphans:[file('a'),file('b')]},listFailed,{orphans:[]});
  const [a,b]=h.orphans.children;
  const button=b.children[2].children[0];button.focus();
  await h.tick();
  assert.equal(h.orphans.children.length,3);
  assert.equal(h.orphans.children[0],a);
  assert.equal(h.orphans.children[1],b);
  assert.equal(h.document.activeElement,button);
  const note=h.orphans.children[2].textContent;
  assert.match(note,/не удалось прочитать/i);
  assert.match(note,/последнего успешного чтения/);
  assert.ok(!h.orphans.textContent.includes(empty));
  await h.tick();
  assert.equal(a.parentNode,null);
  assert.equal(b.parentNode,null);
  assert.equal(h.orphans.children.length,1);
  assert.equal(h.orphans.textContent,empty);
  assert.deepEqual(h.calls,[...pass,...pass,...pass]);
});

test('отсутствующий localInventory не выдаётся за сбой чтения',async()=>{
  const absent=await boot();
  const failed=await boot(listFailed);
  assert.equal(absent.orphans.textContent,unavailable);
  assert.deepEqual(absent.calls,['inspect']);
  assert.match(failed.orphans.textContent,/не удалось прочитать/i);
  assert.notEqual(failed.orphans.textContent,absent.orphans.textContent);
  assert.deepEqual(failed.calls,pass);
});

test('повторный сбой после частичного списка не дублирует строки, новый список сверяется по ключам',async()=>{
  const a=file('a'),b=file('b',{bytes:null,ageMs:null,inventoryError:'stat-failed'}),c=file('c');
  const h=await boot({orphans:[a,b,c]},listFailed,listFailed,{orphans:[c,b]});
  assert.equal(h.orphans.children.length,3);
  const [rowA,rowB,rowC]=h.orphans.children;
  assert.match(rowB.textContent,/размер неизвестен/);
  const button=rowB.children[2].children[0];button.focus();
  await h.tick();
  assert.equal(h.orphans.children.length,4);
  const note=h.orphans.children[3];
  await h.tick();
  assert.equal(h.orphans.children.length,4);
  [rowA,rowB,rowC,note].forEach((el,i)=>assert.equal(h.orphans.children[i],el));
  await h.tick();
  assert.equal(h.orphans.children.length,2);
  assert.equal(h.orphans.children[0],rowC);
  assert.equal(h.orphans.children[1],rowB);
  assert.equal(rowA.parentNode,null);
  assert.equal(note.parentNode,null);
  assert.equal(h.document.activeElement,button);
  assert.deepEqual(h.calls,[...pass,...pass,...pass,...pass]);
});
