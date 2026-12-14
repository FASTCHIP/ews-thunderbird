// Причина блокировки отправки в строке ящика, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const status='Синхронизировано · Последняя проверка: ещё не проверялось · Последняя публикация: локальная копия не загружена · покрытие по датам: неизвестно (период не загружался)';
const legacy='журнал отправки повреждён — отправка заблокирована';
const read='не удалось прочитать журнал отправки — отправка заблокирована';

const calendar=key=>({key,mail:`${key}@dept.invalid`,auth:'system',status:'Синхронизировано'});
const journalError=kind=>({journalError:true,...(kind===undefined?{}:{journalErrorKind:kind})});

async function openOptions(api){
  const document={activeElement:null,getElementById:id=>id==='boxes'?boxes:null,createElement:()=>new Element()};
  class Element{
    constructor(){this.children=[];this.parentNode=null;this.text='';}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    remove(){if(this.parentNode){if(this.contains(document.activeElement))document.activeElement=null;
      const siblings=this.parentNode.children;siblings.splice(siblings.indexOf(this),1);this.parentNode=null;}}
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    focus(){assert.ok(boxes.contains(this));document.activeElement=this;}
    get textContent(){return this.text;}
    set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
  }
  const boxes=new Element();
  let tick;
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {boxes,document,tick};
}

for(const [kind,expected] of [
  [undefined,legacy],
  ['content',legacy],
  ['read',read]
]){
  test(`Причина блокировки журнала: ${kind??'поле отсутствует'}`,async()=>{
    const [a,b]=['a','b'].map(calendar);
    const error=journalError(kind);
    let failed=false;
    const {boxes,document,tick}=await openOptions({
      inspect:async()=>({calendars:[failed?{...a,...error}:a,b]}),
      localInventory:async()=>({mailboxes:[{key:b.key,...(failed?error:{})}],orphans:[]})
    });
    const rows=[...boxes.children];
    assert.deepEqual(rows.map(row=>row.children[0].textContent),[a.mail,b.mail]);
    for(const row of rows)assert.equal(row.children[1].textContent,status);
    const button=rows[1].children[2].children[0];
    button.focus();
    failed=true;
    await tick();
    assert.equal(boxes.children.length,rows.length);
    rows.forEach((row,i)=>{
      assert.equal(boxes.children[i],row);
      assert.equal(row.children[1].textContent,`${status} · ${expected}`);
    });
    assert.equal(rows[1].children[2].children[0],button);
    assert.equal(document.activeElement,button);
  });
}

const healthy={journalError:false};
for(const [name,inspectState,inventoryState,expected] of [
  ['причина только в inspect',journalError('read'),journalError(),read],
  ['причина только в inventory',journalError(),journalError('read'),read],
  ['inspect: content, inventory: read',journalError('content'),journalError('read'),legacy],
  ['inspect: read, inventory: content',journalError('read'),journalError('content'),read],
  ['ошибка только в inspect',journalError('read'),healthy,read],
  ['ошибка только в inventory',healthy,journalError('read'),read]
]){
  test(`Один ящик, два источника: ${name}`,async()=>{
    const a=calendar('a');
    let failed=false;
    const {boxes,document,tick}=await openOptions({
      inspect:async()=>({calendars:[{...a,...(failed?inspectState:healthy)}]}),
      localInventory:async()=>({mailboxes:[{key:a.key,...(failed?inventoryState:healthy)}],orphans:[]})
    });
    const [row]=boxes.children;
    assert.equal(row.children[0].textContent,a.mail);
    assert.equal(row.children[1].textContent,status);
    const button=row.children[2].children[0];
    button.focus();
    failed=true;
    for(let i=0;i<2;i++){
      await tick();
      assert.equal(boxes.children.length,1);
      assert.equal(boxes.children[0],row);
      assert.equal(row.children[1].textContent,`${status} · ${expected}`);
      assert.equal(row.children[2].children[0],button);
      assert.equal(document.activeElement,button);
    }
  });
}
