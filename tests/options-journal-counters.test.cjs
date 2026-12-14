// Счётчики журнала отправки на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');

class Element{
  constructor(tag){this.tag=tag;this.children=[];this.parentNode=null;this.text='';}
  append(...nodes){for(const node of nodes)this.insertBefore(node,null);}
  insertBefore(node,ref){node.remove();const i=ref===null?this.children.length:this.children.indexOf(ref);assert.notEqual(i,-1);this.children.splice(i,0,node);node.parentNode=this;}
  remove(){if(this.parentNode){const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}}
  get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
  set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
}

const calendar={key:'a',mail:'a@dept.invalid',auth:'system',status:'Синхронизировано'};
const status='Синхронизировано · Последняя проверка: ещё не проверялось · Последняя публикация: локальная копия не загружена · покрытие по датам: неизвестно (период не загружался)';
const hint='Без повторной отправки можно проверить чтением только ожидающие операции, показанные в списке встреч.';
const pass=[['inspect'],['localInventory']];
const state=(...calendars)=>({cfg:{endpoint:'',domains:[],auth:'system'},calendars});
const inventory=(mailboxes=[],orphans=[])=>({mailboxes,orphans});

async function boot(inspections,inventories){
  const ids=new Map(['boxes','orphans','message'].map(id=>[id,new Element('div')]));
  const page=new Element('main');page.append(...ids.values());
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:tag=>new Element(tag)};
  const calls=[];
  const script=(name,values)=>async(...args)=>{calls.push([name,...args]);assert.ok(values.length,`Лишний вызов ${name}`);return values.shift();};
  const api={inspect:script('inspect',[...inspections]),localInventory:script('localInventory',[...inventories])};
  for(const name of ['refresh','signIn','clearCache','configure','forgetLocal','forgetOrphan'])api[name]=script(name,[]);
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:(fn,ms)=>{assert.equal(ms,4000);tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {page,boxes:ids.get('boxes'),orphans:ids.get('orphans'),message:ids.get('message'),calls,tick};
}

for(const [name,inspected,local,expected] of [
  ['только ожидающие операции',{pending:2,unverified:0},{pending:2,unverified:0},'ожидают подтверждения: 2'],
  ['только квитанции без подтверждения чтением',{pending:0,unverified:3},{pending:0,unverified:3},'квитанций без подтверждения чтением: 3'],
  ['оба счётчика без суммирования или вычитания',{pending:2,unverified:5},{pending:2,unverified:5},'ожидают подтверждения: 2 · квитанций без подтверждения чтением: 5'],
  ['повреждённый журнал',{pending:0,unverified:0},{pending:0,unverified:0,journalError:true},'журнал отправки повреждён — отправка заблокирована']
]){
  test(`Строка ящика: ${name}`,async()=>{
    const h=await boot([state({...calendar,...inspected})],[inventory([{key:calendar.key,...local}])]);
    const [row]=h.boxes.children;
    assert.equal(row.children[0].textContent,'a@dept.invalid');
    assert.equal(row.children[1].textContent,`${status} · ${expected}`);
    assert.equal(h.message.textContent,'');
    assert.deepEqual(h.calls,pass);
  });
}

test('Лишние файлы: оба счётчика и отдельная пометка повреждённого журнала',async()=>{
  const h=await boot([state(calendar)],[inventory([], [
    {file:'b'.repeat(64)+'.sendlog',bytes:128,ageMs:60000,pending:4,unverified:6,error:false},
    {file:'c'.repeat(64)+'.sendlog',bytes:64,ageMs:60000,pending:0,unverified:0,error:true}
  ])]);
  assert.deepEqual(h.orphans.children.map(row=>row.children.map(el=>el.textContent)),[
    ['bbbbbbbbbbbb….sendlog','128 Б · возраст: 1 мин · ожидают подтверждения: 4 · квитанций без подтверждения чтением: 6','Удалить файл'],
    ['cccccccccccc….sendlog','64 Б · возраст: 1 мин · журнал повреждён','Удалить файл']
  ]);
  assert.equal(h.message.textContent,'');
  assert.deepEqual(h.calls,pass);
});

test('Подсказка о проверке чтением показана один раз и сохраняется при обновлении',async()=>{
  const h=await boot([state(calendar),state(calendar,{...calendar,key:'b',mail:'b@dept.invalid'})],[
    inventory([{key:calendar.key,unverified:1}]),inventory([{key:calendar.key,unverified:2}])
  ]);
  const hints=el=>el.children.length?el.children.flatMap(hints):el.textContent===hint?[el]:[];
  const before=hints(h.page);
  assert.equal(before.length,1);
  assert.equal(h.boxes.children[0].children[1].textContent,`${status} · квитанций без подтверждения чтением: 1`);
  assert.deepEqual(h.calls,pass);
  await h.tick();
  const after=hints(h.page);
  assert.equal(after.length,1);
  assert.equal(after[0],before[0]);
  assert.equal(h.boxes.children.length,2);
  assert.equal(h.boxes.children[0].children[1].textContent,`${status} · квитанций без подтверждения чтением: 2`);
  assert.equal(h.message.textContent,'');
  assert.deepEqual(h.calls,[...pass,...pass]);
});
