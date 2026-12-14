'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiPath='xpi/api.js',optionsPath='xpi/options.js';
const source=readFileSync(apiPath,'utf8'),options=readFileSync(optionsPath,'utf8');
const synced='Синхронизировано';
const known='Копия неполная: пропущено 2 событий';
const unknown='Копия неполная: число пропущенных событий неизвестно';
const now=Date.parse('2030-07-01T10:00:00Z');
const start='2030-07-01T11:00:00Z',end='2030-07-01T12:00:00Z';
const from=Date.parse(start),to=Date.parse(end);
const rows=Object.freeze([Object.freeze({id:'audit-event',title:'Проверочное событие',a:start,b:end,location:'Зал'})]);
const coverage=complete=>Object.freeze({from,to,complete,calls:1,
  covered:Object.freeze([Object.freeze({from,to:complete?to:from+60000})])});
const cases=[
  {name:'два пропуска при полном покрытии окна',expected:known,coverage:coverage(true),skipped:Object.freeze({count:2})},
  {name:'неполное покрытие без skipped',expected:unknown,coverage:coverage(false)},
  {name:'полный снимок',expected:synced,coverage:coverage(true)},
];
const input=(scenario,events=rows)=>Object.freeze({rows:events,coverage:scenario.coverage,
  ...(scenario.skipped?{skipped:scenario.skipped}:{})});

function boot(snapshot,apiSource=source){
  const requests=[],posts=[],cache=[],notifications=[],journal=[];
  let time=now;
  const endpoint='https://exchange.example.invalid/EWS/Exchange.asmx';
  const ns='http://schemas.microsoft.com/exchange/services/2006/messages';
  const result='synthetic-snapshot';
  const window={AbortController,TextDecoder,DOMParser:class{},async fetch(url,request){
    posts.push({url,action:request.headers.SOAPAction,method:request.method});
    let sent=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({async read(){
      if(sent)return {done:true};
      sent=true;return {done:false,value:new TextEncoder().encode(result)};
    }})}};
  }};
  const Api=runInNewContext(apiSource+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return time;}},
    Services:{appinfo:{version:'140.0'},vc:{compare:()=>-1},io:{offline:false},wm:{getMostRecentWindow:()=>window}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionCommon:{ExtensionAPI:class{}},
      CalEvent:class{setProperty(){}makeImmutable(){}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})},
  },{filename:apiPath});
  const c={mItems:new Map(),getProperty:()=>false,startBatch(){},endBatch(){},
    observers:{notify:(name,args)=>notifications.push({name,args})}};
  const b={key:'audit',email:'audit@example.invalid',url:endpoint,auth:'system',gen:1,ready:true,
    rows:[],last:0,lastCheckedAt:now-60000,c};
  // Подставляем форму результата Ews.snapshot, но оставляем syncFor, call, fetch-обвязку и publish из API.
  const api=Object.assign(new Api(),{bindings:new Map([[b.key,b]]),cfg:{endpoint,domains:[],auth:'system'},
    E:{m:ns,Fault:class extends Error{constructor(code){super(code);this.code=code;}},async snapshot({call}){
      assert.equal(await call('FindItem','synthetic-request'),result);
      return snapshot;
    }},
    async writeCache(binding,data,current){assert.equal(binding,b);assert.equal(current(),true);cache.push(data);},
    async saveJournal(...args){journal.push(args);},
  });
  const call=api.call.bind(api);
  api.call=(binding,auth,op,body)=>{requests.push(op);return call(binding,auth,op,body);};
  return {api,b,requests,posts,cache,notifications,journal,advance(){time+=1000;},
    post:{url:endpoint,action:`"${ns}/FindItem"`,method:'POST'}};
}

function checkStatus(target,expected,label){
  assert.equal(target.status,expected,label);
  if(expected!==synced)assert.notEqual(target.status,synced,label);
}

for(const scenario of cases)test(`Статус: ${scenario.name}`,async()=>{
  const {api,b}=boot(input(scenario));
  const publication=await api.syncFor(b.key);
  assert.ok(publication,'Снимок должен быть опубликован');
  assert.equal(publication,b.publication);
  checkStatus(b,scenario.expected,'Статус привязки');
  checkStatus(publication,scenario.expected,'Статус публикации');
  checkStatus(api.describe().calendars[0],scenario.expected,'Статус для настроек');
});

test('Строки и покрытие не меняются; отметка проверки обновляется без записи в Exchange',async()=>{
  for(const scenario of cases){
    const snapshot=input(scenario),h=boot(snapshot),{api,b}=h;
    assert.equal(b.lastCheckedAt,now-60000);
    const publication=await api.syncFor(b.key);
    assert.equal(publication.at,now);
    assert.equal(b.rows,snapshot.rows);
    assert.equal(b.coverage,snapshot.coverage);
    assert.equal(h.cache.length,1);
    assert.equal(h.cache[0].rows,snapshot.rows);
    assert.equal(h.cache[0].coverage,snapshot.coverage);
    const [add,load]=h.notifications;
    assert.deepEqual(h.notifications.map(x=>x.name),['onAddItem','onLoad']);
    assert.equal(add.args[0],b.c.mItems.get('ews:audit-event'));
    assert.equal(add.args[0].title,snapshot.rows[0].title);
    assert.equal(load.name,'onLoad');
    const described=api.describe().calendars[0];
    assert.equal(described.lastCheckedAt,now);
    assert.equal(described.coverage,snapshot.coverage);
    assert.equal(described.count,snapshot.rows.length);
    h.advance();
    const report={};
    assert.equal(await api.syncFor(b.key,false,report),undefined);
    assert.equal(report.attempt.result.outcome,'unchanged');
    assert.equal(api.describe().calendars[0].lastCheckedAt,now+1000);
    assert.equal(b.last,now);
    assert.equal(b.publication,publication);
    assert.equal(h.notifications.length,2);
    assert.deepEqual(h.requests,['FindItem','FindItem']);
    assert.deepEqual(h.posts,[h.post,h.post]);
    assert.deepEqual(h.journal,[]);
  }
});

function element(){
  return {children:[],textContent:'',append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}};
}

test('Настройки: «Нет событий» только для полного снимка с нулём строк',async()=>{
  for(const scenario of cases){
    const {api,b}=boot(input(scenario,Object.freeze([])));
    assert.ok(await api.syncFor(b.key));
    const boxes=element();
    const ready=runInNewContext(options+'\n;update()',{
      Date:class extends Date{static now(){return now;}},
      document:{getElementById:id=>id==='boxes'?boxes:null,createElement:element},
      browser:{ewsReader:{inspect:async()=>api.describe()}},setInterval(){},
    },{filename:optionsPath});
    await ready;
    assert.equal(boxes.children.length,1);
    const parts=boxes.children[0].children[1].textContent.split(' · ');
    assert.equal(parts[0],scenario.expected);
    assert.equal(parts.includes('Нет событий'),scenario.expected===synced,scenario.name);
    assert.equal(parts.some(s=>s.endsWith(', загружено полностью')),scenario.expected===synced,scenario.name);
  }
});

test('Отрицательный контроль: безусловный успех ломает обе проверки неполного статуса',async t=>{
  const anchor="const status=skipped>0?'Копия неполная: пропущено '+skipped+' событий':\n"+
    "        snapshot.coverage?.complete===false?'Копия неполная: число пропущенных событий неизвестно':'Синхронизировано';";
  assert.equal(source.split(anchor).length-1,1,'Якорь замены статуса в xpi/api.js должен встретиться ровно один раз');
  const mutant=source.replace(anchor,"const status='Синхронизировано';");
  for(const scenario of cases.filter(x=>x.expected!==synced)){
    const {api,b}=boot(input(scenario),mutant);
    const publication=await api.syncFor(b.key);
    assert.ok(publication,'Мутация не должна ломать публикацию');
    assert.equal(publication,b.publication);
    for(const [target,label] of [[b,'Статус привязки'],[publication,'Статус публикации']]){
      assert.throws(()=>checkStatus(target,scenario.expected,label),{
        code:'ERR_ASSERTION',actual:synced,expected:scenario.expected,message:new RegExp(`^${label}(?:\\n|$)`),
      });
      t.diagnostic(`${scenario.name}, ${label}: проверка отвергла «${synced}»`);
    }
  }
});
