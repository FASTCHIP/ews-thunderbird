'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const optionsSource=readFileSync('xpi/options.js','utf8');
const now=Date.parse('2026-12-12T12:00:00Z');
const synced='Синхронизировано';
const unchanged='Нет изменений с прошлого обновления';
const noticeText='Календарь отключён или ещё не готов. Данные не прочитаны.';
class ExtensionError extends Error{}
const deferred=reason=>error=>error instanceof ExtensionError&&error.code==='RefreshDeferred'&&error.reason===reason;
const noPublication=error=>error instanceof ExtensionError&&error.code==='NoPublication'&&
  error.message==='Новый снимок календаря не опубликован.';
function setup(){
  const io={offline:false},reads=[],writes=[],loads=[],timers=[];
  const c={disabled:false,mItems:Object.create(null),getProperty(name){return this[name];},startBatch(){},endBatch(){},
    observers:{notify(name){if(name==='onLoad')loads.push(c.mItems);}}};
  const b={key:'a',hash:'a'.repeat(64),auth:'system',rows:[],last:0,backoff:0,ready:true,status:synced,c};
  const Api=runInNewContext(apiSource+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}},PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{write:async(...args)=>writes.push(args)},Services:{io,wm:{getMostRecentWindow:()=>({TextEncoder,DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},CalEvent:class{setProperty(){}makeImmutable(){}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}},
      setTimeout(...args){timers.push(['set',...args]);return 42;},clearTimeout(id){timers.push(['clear',id]);}})}
  });
  const api=Object.create(Api.prototype);
  Object.assign(api,{closed:false,bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache',ensure:async()=>{},
    E:{snapshot:args=>{reads.push(args);return {rows:[],coverage:null};}}});
  const entry=api.getAPI({}).ewsReader;
  return {api,b,io,reads,writes,loads,timers,refresh:(key=b.key,...args)=>entry.refresh(key,...args)};
}
function assertSkipped(s){
  assert.equal(s.reads.length,0);
  assert.equal(s.writes.length,0);
  assert.equal(s.loads.length,0);
  assert.equal(s.b.publication,undefined);
  assert.equal(s.api.publicationStamp,undefined);
}

for(const [name,pause] of [
  ['отключён',b=>{b.c.disabled=true;}],['не готов',b=>{b.ready=false;}],['очищается',b=>{b.clearing=1;}]
]){
  test('Снимок не читается, пока календарь '+name,async()=>{
    const s=setup();pause(s.b);
    await assert.rejects(s.refresh(),deferred('paused'));
    assert.deepEqual({...await s.refresh(s.b.key,'outcome')},{outcome:'deferred',at:now,reason:'paused'});
    assertSkipped(s);
    assert.equal(s.b.status,synced);
    assert.equal(s.b.lastCheckedAt,undefined);
  });
}

test('Активная задержка не запускает чтение и не трогает таймер',async()=>{
  const s=setup();s.b.backoff=now+1000;
  await assert.rejects(s.refresh(),deferred('backoff'));
  assert.deepEqual({...await s.refresh(s.b.key,'outcome')},{outcome:'deferred',at:now,reason:'backoff'});
  assert.equal(s.b.refreshTimer,undefined);
  s.b.pendingRefresh=true;s.b.refreshTimer=17;
  await assert.rejects(s.refresh(),deferred('backoff'));
  assert.equal(s.b.refreshTimer,17);
  assert.deepEqual(s.timers,[]);
  assertSkipped(s);
});

test('Потеря сети при ожидании учётных данных откладывает чтение',async()=>{
  const s=setup();s.b.auth='basic';
  s.api.saved=async()=>{s.io.offline=true;return {};};
  await assert.rejects(s.refresh(),deferred('offline'));
  assert.deepEqual({...await s.refresh(s.b.key,'outcome')},{outcome:'deferred',at:now,reason:'offline'});
  assertSkipped(s);
});

for(const [name,stop] of [
  ['закрыто',s=>{s.api.closed=true;}],['отсоединено',s=>{s.b.dead=true;}],['отсутствует',s=>{s.api.bindings.delete(s.b.key);}]
]){
  test('Обновление отложено, когда подключение '+name,async()=>{
    const s=setup();stop(s);
    await assert.rejects(s.refresh(),deferred('closed'));
    assert.deepEqual({...await s.refresh(s.b.key,'outcome')},{outcome:'deferred',at:now,reason:'closed'});
    assertSkipped(s);
  });
}

test('Неизменившийся снимок прочитан, но не опубликован: прежний NoPublication',async()=>{
  const s=setup();s.b.last=now-1000;
  await assert.rejects(s.refresh(),noPublication);
  assert.equal(s.reads.length,1);
  assert.equal(s.writes.length,1);
  assert.equal(s.loads.length,0);
  assert.equal(s.b.publication,undefined);
  assert.equal(s.b.last,now-1000);
});

test('Опубликованный снимок возвращает свой номер',async()=>{
  const s=setup();s.api.publicationStamp=8;
  assert.equal(await s.refresh(),9);
  assert.equal(s.b.publication.stamp,9);
  assert.equal(s.reads.length,1);
  assert.equal(s.writes.length,1);
  assert.equal(s.loads.length,1);
});

async function bootOptions(s){
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:tag=>new Element(tag)};
  class Element{
    constructor(tag){this.tag=tag;this.children=[];this.parentNode=null;this.text='';this.attrs=new Map();}
    setAttribute(name,value){this.attrs.set(name,value);}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    remove(){if(!this.parentNode)return;if(this.contains(document.activeElement))document.activeElement=null;
      const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}
    get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
    set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
    focus(){document.activeElement=this;}
  }
  const ids=new Map(['boxes','message'].map(id=>[id,new Element('div')]));
  let tick;
  const reader={refresh:s.refresh,inspect:async()=>({cfg:{},calendars:[
    {key:s.b.key,mail:'a@example.invalid',status:s.b.status,last:s.b.last},
    {key:'b',mail:'b@example.invalid',status:synced}
  ]})};
  runInNewContext(optionsSource,{document,browser:{ewsReader:reader},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  const boxes=ids.get('boxes'),[row,other]=boxes.children;
  const [,status,actions,notice]=row.children;
  const button=actions.children.find(el=>el.tag==='button'&&el.textContent==='Обновить');
  assert.ok(status&&button&&notice?.attrs.get('role')==='status');
  return {ids,document,boxes,row,other,status,notice,button,tick};
}

test('Строка заменяет сообщение о совпадении на нейтральное и очищает его после публикации',async()=>{
  const s=setup();s.b.last=now-1000;
  const h=await bootOptions(s),otherText=h.other.textContent;
  h.button.focus();
  await h.button.onclick();
  assert.ok(h.status.textContent.startsWith(unchanged));
  s.b.c.disabled=true;
  await h.button.onclick();
  await h.tick();
  assert.equal(h.notice.textContent,noticeText);
  assert.ok(h.status.textContent.startsWith(synced));
  assert.ok(!h.row.textContent.includes(unchanged));
  assert.equal(h.ids.get('message').textContent,'');
  assert.equal(s.loads.length,0);
  s.b.c.disabled=false;
  const snapshot=s.api.E.snapshot;
  s.api.E.snapshot=args=>({...snapshot(args),rows:[{id:'new',title:'new',a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'}]});
  await h.button.onclick();
  assert.equal(s.loads.length,1);
  assert.equal(h.notice.textContent,'');
  assert.ok(h.status.textContent.startsWith(synced));
  assert.equal(s.b.last,now);
  assert.equal(h.boxes.children[0],h.row);
  assert.equal(h.boxes.children[1],h.other);
  assert.equal(h.other.textContent,otherText);
  assert.equal(h.document.activeElement,h.button);
});

test('Отложенное обновление безопасно без узлов статуса и сообщения',async()=>{
  const s=setup(),h=await bootOptions(s);
  h.status.remove();h.notice.remove();s.b.c.disabled=true;
  await h.button.onclick();
  assert.equal(h.ids.get('message').textContent,'');
  assert.equal(h.status.parentNode,null);
  assert.equal(h.notice.parentNode,null);
  assertSkipped(s);
});
