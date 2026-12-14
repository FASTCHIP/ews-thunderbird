// Неизвестные размеры локальных файлов на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');

class Element{
  constructor(){this.children=[];this.parentNode=null;this.text='';}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  remove(){if(this.parentNode){const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}}
  get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
  set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
}

const calendars=['a','b','c'].map(key=>({key,mail:key+'@dept.invalid',auth:'system',status:'Синхронизировано'}));
const status='Синхронизировано · Последняя проверка: ещё не проверялось · Последняя публикация: локальная копия не загружена · покрытие по датам: неизвестно (период не загружался)';
const known={key:'a',cacheBytes:2048,cacheAgeMs:300000,journalBytes:512};
const knownStatus=status+' · файл копии: 2 КБ (5 мин) · журнал отправки: 512 Б';
const noOrphans='Лишних файлов в каталоге локальных данных нет.';
const pass=[['inspect'],['localInventory']];

async function boot(...inventories){
  const ids=new Map(['boxes','orphans','message'].map(id=>[id,new Element()]));
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:()=>new Element()};
  const calls=[];
  const api={
    inspect:async(...args)=>{calls.push(['inspect',...args]);return {calendars};},
    localInventory:async(...args)=>{calls.push(['localInventory',...args]);assert.ok(inventories.length);return inventories.shift();}
  };
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {boxes:ids.get('boxes'),orphans:ids.get('orphans'),message:ids.get('message'),calls,tick};
}

const mailboxTexts=boxes=>boxes.children.map(row=>row.children.slice(0,2).map(el=>el.textContent));

for(const [field,over,expected] of [
  ['cacheBytes',{cacheBytes:null,cacheAgeMs:null},'файл копии: размер неизвестен · журнал отправки: 512 Б'],
  ['journalBytes',{journalBytes:null},'файл копии: 2 КБ (5 мин) · журнал отправки: размер неизвестен']
]){
  test(`Неизвестный ${field} не скрывает остальные размеры и строки ящиков`,async()=>{
    const h=await boot({mailboxes:[{...known,...over,inventoryError:'stat-failed'},
      {...known,key:'b'},{key:'c',cacheBytes:0,cacheAgeMs:null,journalBytes:0}],orphans:[]});
    assert.deepEqual(mailboxTexts(h.boxes),[
      ['a@dept.invalid',status+' · '+expected],['b@dept.invalid',knownStatus],['c@dept.invalid',status]
    ]);
    assert.equal(h.orphans.textContent,noOrphans);
    assert.equal(h.message.textContent,'');
    assert.deepEqual(h.calls,pass);
  });
}

test('Неизвестный размер лишнего файла сохраняет его имя, ошибку и соседние строки',async()=>{
  const h=await boot({mailboxes:[known],orphans:[
    {file:'b'.repeat(64)+'.sendlog',bytes:null,ageMs:null,error:true,inventoryError:'stat-failed'},
    {file:'c'.repeat(64)+'.json',bytes:10,ageMs:60000},
    {file:'d'.repeat(64)+'.json',bytes:0,ageMs:60000}
  ]});
  assert.deepEqual(h.orphans.children.map(row=>row.children.map(el=>el.textContent)),[
    ['bbbbbbbbbbbb….sendlog','размер неизвестен · возраст: возраст неизвестен · журнал повреждён','Удалить файл'],
    ['cccccccccccc….json','10 Б · возраст: 1 мин','Удалить файл'],
    ['dddddddddddd….json','0 КБ · возраст: 1 мин','Удалить файл']
  ]);
  assert.equal(h.message.textContent,'');
  assert.deepEqual(h.calls,pass);
});

test('После сбоя чтения каталога список недоступен, а не пуст',async()=>{
  const empty={mailboxes:[known],orphans:[]};
  const h=await boot(empty,{mailboxes:[known],orphans:null,inventoryError:'list-failed'},empty);
  assert.equal(h.orphans.textContent,noOrphans);
  await h.tick();
  assert.equal(h.orphans.textContent,'Не удалось прочитать список лишних файлов при этом обновлении.');
  assert.ok(!h.orphans.textContent.includes(noOrphans));
  assert.deepEqual(mailboxTexts(h.boxes),[
    ['a@dept.invalid',knownStatus],['b@dept.invalid',status],['c@dept.invalid',status]
  ]);
  assert.equal(h.message.textContent,'');
  await h.tick();
  assert.equal(h.orphans.textContent,noOrphans);
  assert.deepEqual(h.calls,[...pass,...pass,...pass]);
});
