// Причины пропуска ручного обновления на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('xpi/options.js','utf8');
const synced='Синхронизировано';
const unchanged='Нет изменений с прошлого обновления';
const unknownNotice='Новый снимок календаря не опубликован. Результат проверки неизвестен.';
const fallback='Обновление не выполнено. Показано текущее состояние календаря.';

async function boot(...refusals){
  const ids=new Map();
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:tag=>new Element(tag)};
  class Element{
    constructor(tag){this.tag=tag;this.children=[];this.parentNode=null;this.text='';this.attrs=new Map();}
    setAttribute(name,value){this.attrs.set(name,value);}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    remove(){
      if(!this.parentNode)return;
      if(this.contains(document.activeElement))document.activeElement=null;
      const siblings=this.parentNode.children;siblings.splice(siblings.indexOf(this),1);this.parentNode=null;
    }
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
    set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
    focus(){document.activeElement=this;}
  }
  for(const id of ['boxes','message'])ids.set(id,new Element('div'));
  const calendars=['a','b'].map(key=>({key,mail:key+'@dept.invalid',status:synced}));
  const calls=[];
  let tick;
  const api={inspect:async()=>({cfg:{},calendars}),refresh:async key=>{
    calls.push(key);
    throw refusals.shift();
  }};
  runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  const boxes=ids.get('boxes'),[row,other]=boxes.children;
  const [,status,actions,notice]=row.children;
  const button=actions.children.find(el=>el.tag==='button'&&el.textContent==='Обновить');
  assert.ok(status&&button&&notice?.attrs.get('role')==='status');
  return {document,boxes,row,other,status,notice,button,tick,calls,message:ids.get('message')};
}
const refusal=(code,reason)=>Object.assign(new Error('Новый снимок календаря не опубликован.'),{code,reason});
const label=h=>h.status.textContent.split(' · ')[0];

for(const [reason,expected] of [
  ['paused','Календарь отключён или ещё не готов. Данные не прочитаны.'],
  ['backoff','Exchange ограничил частоту запросов. Повторите попытку позже.'],
  ['offline','Нет сети. Показана последняя локальная копия календаря.'],
  ['auth','Сначала войдите в EWS.'],
  ['closed','Подключение к календарю закрыто или заменено. Откройте страницу заново.'],
  ['not-started','Из-за ошибки чтение календаря не началось. Повторите попытку.'],
  ['future-reason',fallback],
  ['constructor',fallback],
  [undefined,fallback]
]){
  test(`RefreshDeferred: ${reason} — сообщение без статуса «Нет изменений»`,async()=>{
    const deferred=refusal('RefreshDeferred',reason);
    const h=await boot(deferred,refusal('NoPublication'),deferred);
    const otherText=h.other.textContent;
    h.button.focus();
    const checkDeferred=()=>{
      assert.equal(h.notice.textContent,expected);
      assert.equal(label(h),synced);
      assert.ok(!h.boxes.textContent.includes(unchanged));
      assert.equal(h.message.textContent,'');
    };
    await h.button.onclick();
    checkDeferred();
    await h.button.onclick();
    // Контракт grid145/Z1: исключение NoPublication больше не подтверждает совпадение снимков —
    // статус «Синхронизировано» сам по себе не доказывает успех именно этого ручного запроса.
    assert.equal(h.notice.textContent,unknownNotice);
    assert.equal(label(h),synced);
    await h.button.onclick();
    checkDeferred();
    await h.tick();
    checkDeferred();
    assert.deepEqual(h.calls,['a','a','a']);
    assert.equal(h.boxes.children[0],h.row);
    assert.equal(h.boxes.children[1],h.other);
    assert.equal(h.other.textContent,otherText);
    assert.equal(h.document.activeElement,h.button);
  });
}
