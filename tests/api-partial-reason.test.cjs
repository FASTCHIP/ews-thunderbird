'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const apiSource=readFileSync('xpi/api.js','utf8');
const optionsSource=readFileSync('xpi/options.js','utf8');
const now=Date.parse('2026-12-12T12:00:00Z');
const from=now-86400000,to=now+86400000;
const synced='Синхронизировано';
const partial='Копия неполная: пропущено 2 событий';
const unknown='Копия неполная: число пропущенных событий неизвестно';
const reason='UnknownTimeZone';
const phrase='Причина: в событиях календаря неизвестный часовой пояс.';
const snapshot=(complete,skipped)=>({rows:[],coverage:{from,to,complete,covered:[{from,to:complete?to:now}]},
  ...(skipped?{skipped}:{})});

function element(){
  return {children:[],textContent:'',append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}};
}

function setup(response,cache){
  let time=now;
  class Clock extends Date{static now(){return time;}}
  const Api=runInNewContext(apiSource+'\n;this.ewsReader',{
    Date:Clock,
    IOUtils:{async stat(){return {size:256};},async readJSON(){return cache;}},
    Services:{io:{offline:false},vc:{compare:()=>-1},appinfo:{version:'140.0'},wm:{getMostRecentWindow:()=>({DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},cal:{dtz:{defaultTimezone:{tzid:'UTC'}}}})},
  },{filename:'xpi/api.js'});
  const c={mItems:new Map(),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}};
  const b={key:'binding',hash:'synthetic',gen:1,auth:'system',rows:[],last:0,ready:true,c};
  const api=Object.assign(new Api(),{bindings:new Map([[b.key,b]]),cfg:{endpoint:'',domains:[],auth:'system'},
    E:{snapshot:({call})=>call('FindItem','synthetic-request')},
    async call(binding,auth,op,body){assert.equal(binding,b);assert.equal(auth,null);
      assert.equal(op,'FindItem');assert.equal(body,'synthetic-request');return response;},
    cacheQueues:new Map(),cacheFile:()=> 'synthetic',
    async writeCache(binding,data){cache={schema:2,owner:binding.hash,...data};},async journalState(){return {};},
  });
  const boxes=element();
  const update=runInNewContext(optionsSource+'\n;update',{
    Date:Clock,
    document:{getElementById:id=>id==='boxes'?boxes:null,createElement:element},
    browser:{ewsReader:{inspect:()=>api.inspectCalendars()}},setInterval(){},
  },{filename:'xpi/options.js'});
  return {api,b,async card(){await update();assert.equal(boxes.children.length,1);return boxes.children[0].children[1].textContent;},
    cache:()=>cache,setSnapshot(next,at=now){response=next;time=at;}};
}

function checkReason(target,expected){
  assert.equal(Object.hasOwn(target,'reason'),expected);
  if(expected)assert.equal(target.reason,reason);
}

async function checkCard(h,status,expected,checked=now){
  const [calendar]=(await h.api.inspectCalendars()).calendars;
  assert.equal(calendar.status,status);
  assert.equal(calendar.count,0);
  assert.equal(calendar.last,now);
  assert.equal(calendar.lastCheckedAt,checked);
  checkReason(calendar,expected);
  const text=await h.card(),parts=text.split(' · ');
  assert.equal(parts[0],status);
  if(expected)assert.equal(parts[1],phrase);
  else assert.doesNotMatch(text,/Причина:/);
  assert.doesNotMatch(text,/UnknownTimeZone|ServerSaidSo/);
  return text;
}

function checkCompleteness(text,full){
  if(full){
    assert.match(text,/загружено полностью/);
    assert.ok(text.split(' · ').includes('Нет событий'));
  }else assert.doesNotMatch(text,/загружено полностью|Нет событий/);
}

for(const [name,input,status,expected] of [
  ['известная причина при полном покрытии окна',snapshot(true,{count:2,reason}),partial,true],
  ['известная причина при неизвестном числе пропусков',snapshot(false,{reason}),unknown,true],
  ['полный снимок даже с известной причиной',snapshot(true,{count:0,reason}),synced,false],
  ['чужая причина',snapshot(true,{count:2,reason:'ServerSaidSo'}),partial,false],
  ['пропуски без причины',snapshot(true,{count:2}),partial,false],
  ['неполный снимок без skipped',snapshot(false),unknown,false],
])test(name,async()=>{
  const h=setup(input);
  const publication=await h.api.syncFor(h.b.key);
  assert.deepEqual({...publication},{stamp:1,request:0,gen:1,at:now,status,...(expected?{reason}:{})});
  checkReason(publication,expected);
  checkCompleteness(await checkCard(h,status,expected),status===synced);
});

test('полная проверка с теми же строками убирает ранее показанную причину',async()=>{
  const h=setup(snapshot(true,{count:2,reason}));
  await h.api.syncFor(h.b.key);
  const skipped=await checkCard(h,partial,true);
  h.setSnapshot(snapshot(true));
  assert.equal(await h.api.syncFor(h.b.key),undefined);
  checkCompleteness(await checkCard(h,synced,false),true);
  checkCompleteness(skipped,false);
});

test('разрыв между интервалами при complete:true не подтверждает пустоту',async()=>{
  const input=snapshot(true);
  input.coverage.covered=[{from,to:now-60000},{from:now+60000,to}];
  const h=setup(input);
  await h.api.syncFor(h.b.key);
  assert.equal(h.b.last,now);
  const text=await checkCard(h,synced,false);
  assert.match(text,/полнота не подтверждена/);
  checkCompleteness(text,false);
});

test('последняя копия с покрытием всего окна не подтверждает пустоту',async()=>{
  const source=setup(snapshot(true));
  await source.api.syncFor(source.b.key);
  const h=setup(undefined,source.cache());
  await h.api.restore(h.b);
  const cv=h.b.coverage;
  assert.equal(cv.complete,true);
  assert.deepEqual(Array.from(cv.covered,x=>({...x})),[{from,to}]);
  checkCompleteness(await checkCard(h,'Последняя копия',false,0),false);
});

test('нулевые строки: полная → пропуски → полная без повторной публикации',async()=>{
  const h=setup(snapshot(true));
  const publication=await h.api.syncFor(h.b.key);
  assert.deepEqual({...publication},{stamp:1,request:0,gen:1,at:now,status:synced});
  checkCompleteness(await checkCard(h,synced,false),true);
  async function unchanged(input,minutes,status,expected){
    const at=now+minutes*60000,report={};
    h.setSnapshot(input,at);
    assert.equal(await h.api.syncFor(h.b.key,false,report),undefined);
    assert.equal(report.attempt.result.outcome,'unchanged');
    assert.equal(report.attempt.result.at,at);
    const text=await checkCard(h,status,expected,at);
    assert.ok(text.includes('Последняя проверка: только что'));
    assert.ok(text.includes('Последняя публикация: '+minutes+' мин назад'));
    return text;
  }
  const skipped=await unchanged(snapshot(true,{count:2,reason}),5,partial,true);
  const restored=await unchanged(snapshot(true),10,synced,false);
  checkCompleteness(restored,true);
  checkCompleteness(skipped,false);
});

async function inZone(zone,run){
  const previous=process.env.TZ,resolved=new Intl.DateTimeFormat().resolvedOptions().timeZone;
  try{
    process.env.TZ=zone;
    assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone);
    await run();
  }finally{
    process.env.TZ=previous??resolved;
    if(previous===undefined)delete process.env.TZ;
    assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,resolved);
  }
}

function emptyWindow(from,to,covered=[{from,to}]){
  return {rows:[],coverage:{from,to,complete:true,covered}};
}

function coverageParts(text){
  return text.split(' · ').filter(part=>/^(покрытие по датам|загруженные интервалы):/.test(part));
}

test('America/New_York: повтор часа и разные окончания окна',()=>inZone('America/New_York',async()=>{
  const start=Date.parse('2026-11-01T05:30Z'),fold=Date.parse('2026-11-01T06:30Z'),end=Date.parse('2026-11-01T07:30Z');
  assert.deepEqual([start,fold,end].map(ms=>new Date(ms).getTimezoneOffset()),[240,300,300]);
  const h=setup(emptyWindow(start,fold));
  assert.deepEqual({...await h.api.syncFor(h.b.key)},{stamp:1,request:0,gen:1,at:now,status:synced});
  const first=await checkCard(h,synced,false);
  checkCompleteness(first,true);
  async function refresh(input,minutes,full){
    const at=now+minutes*60000,report={};
    h.setSnapshot(input,at);
    assert.equal(await h.api.syncFor(h.b.key,false,report),undefined);
    assert.equal(report.attempt.result.outcome,'unchanged');
    assert.equal(report.attempt.result.at,at);
    const text=await checkCard(h,synced,false,at);
    assert.ok(text.includes('Последняя проверка: только что'));
    assert.ok(text.includes('Последняя публикация: '+minutes+' мин назад'));
    checkCompleteness(text,full);
    return coverageParts(text);
  }
  const longer=await refresh(emptyWindow(start,end),5,true);
  const gap=await refresh(emptyWindow(start,end,[{from:start,to:fold},{from:fold+1,to:end}]),10,false);
  const repaired=await refresh(emptyWindow(start,end),15,true);
  const full='покрытие по датам: с 01.11.2026 01:30:00 UTC-04:00 до 01.11.2026 02:30:00 UTC-05:00 (не включая), загружено полностью';
  assert.deepEqual([coverageParts(first),longer,gap,repaired],[
    ['покрытие по датам: с 01.11.2026 01:30:00 UTC-04:00 до 01.11.2026 01:30:00 UTC-05:00 (не включая), загружено полностью'],
    [full],
    ['покрытие по датам: с 01.11.2026 01:30:00 UTC-04:00 до 01.11.2026 02:30:00 UTC-05:00 (не включая), полнота не подтверждена',
      'загруженные интервалы: с 01.11.2026 01:30:00 UTC-04:00 до 01.11.2026 01:30:00 UTC-05:00 (не включая); с 01.11.2026 01:30:00.001 UTC-05:00 до 01.11.2026 02:30:00 UTC-05:00 (не включая)'],
    [full],
  ]);
}));

test('Asia/Kathmandu: местная полночь и миллисекунды только у конца окна',()=>inZone('Asia/Kathmandu',async()=>{
  const start=Date.parse('2026-10-31T18:15:00Z'),end=Date.parse('2026-11-01T07:30:16.007Z');
  assert.deepEqual([start,end].map(ms=>new Date(ms).getTimezoneOffset()),[-345,-345]);
  const h=setup(emptyWindow(start,end));
  await h.api.syncFor(h.b.key);
  const text=await checkCard(h,synced,false);
  checkCompleteness(text,true);
  assert.deepEqual(coverageParts(text),[
    'покрытие по датам: с 01.11.2026 00:00:00 UTC+05:45 до 01.11.2026 13:15:16.007 UTC+05:45 (не включая), загружено полностью',
  ]);
}));
