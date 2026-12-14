// Состояния списка лишних файлов на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');

const empty='Лишних файлов в каталоге локальных данных нет.';
const unavailable='Список лишних файлов недоступен.';
const failed='Не удалось обновить список лишних файлов: отказано в доступе. Список может быть неполным.';
const orphan={file:'b'.repeat(64)+'.json',bytes:10,ageMs:60000};
const orphanText='bbbbbbbbbbbb….json10 Б · возраст: 1 минУдалить файл';
const calendar={key:'a',mail:'a@dept.invalid',auth:'system',status:'Синхронизировано'};

class Element{
  constructor(){this.children=[];this.parentNode=null;this.text='';}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  remove(){if(this.parentNode){const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}}
  get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
  set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
}

async function boot(inventory){
  const ids=new Map(['boxes','orphans','message'].map(id=>[id,new Element()]));
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:()=>new Element()};
  const state={cfg:{endpoint:'',domains:[],auth:'system'},calendars:[calendar]};
  const calls=[];
  const track=(name,fn)=>async(...args)=>{calls.push([name,...args]);return fn?.(...args);};
  const api={inspect:track('inspect',()=>state)};
  for(const name of ['refresh','signIn','clearCache','configure','forgetLocal','forgetOrphan'])api[name]=track(name);
  if(inventory)api.localInventory=track('localInventory',()=>{
    const value=inventory.shift();if(value instanceof Error)throw value;return value;
  });
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {orphans:ids.get('orphans'),boxes:ids.get('boxes'),message:ids.get('message'),calls,tick};
}

const pass=[['inspect'],['localInventory']];

test('ошибка инвентаризации показана в списке лишних файлов',async()=>{
  const h=await boot([new Error('отказано в доступе')]);
  assert.equal(h.orphans.textContent,failed);
  assert.equal(h.message.textContent,'');
  assert.deepEqual(h.calls,pass);
});

test('без localInventory список недоступен и вызывается только inspect',async()=>{
  const h=await boot();
  assert.equal(h.orphans.textContent,unavailable);
  assert.deepEqual(h.calls,[['inspect']]);
});

test('пустой массив orphans подтверждает отсутствие лишних файлов',async()=>{
  const h=await boot([{mailboxes:[],orphans:[]}]);
  assert.equal(h.orphans.textContent,empty);
  assert.deepEqual(h.calls,pass);
});

test('ответ без массива orphans не подтверждает отсутствие лишних файлов',async()=>{
  const h=await boot([{mailboxes:[]}]);
  assert.equal(h.orphans.textContent,unavailable);
  assert.deepEqual(h.calls,pass);
});

test('непустой массив orphans показывает файл без подсказки',async()=>{
  const h=await boot([{mailboxes:[],orphans:[orphan]}]);
  assert.equal(h.orphans.textContent,orphanText);
  assert.deepEqual(h.calls,pass);
});

test('периодическое обновление заменяет подсказку об ошибке и восстанавливает список',async()=>{
  const h=await boot([{orphans:[]},new Error('отказано в доступе'),{orphans:[orphan]}]);
  assert.equal(h.orphans.textContent,empty);
  await h.tick();
  assert.equal(h.orphans.textContent,failed);
  await h.tick();
  assert.equal(h.orphans.textContent,orphanText);
  assert.deepEqual(h.calls,[...pass,...pass,...pass]);
});

test('повреждённый журнал помечен в строке ящика, а не в списке лишних файлов',async()=>{
  const h=await boot([{mailboxes:[{key:calendar.key,journalError:true}],orphans:[]}]);
  const [row]=h.boxes.children;
  assert.equal(row.children[0].textContent,calendar.mail);
  assert.ok(row.children[1].textContent.endsWith(' · журнал отправки повреждён — отправка заблокирована'));
  assert.equal(h.orphans.textContent,empty);
  assert.deepEqual(h.calls,pass);
});