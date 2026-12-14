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

function setup(response){
  const Api=runInNewContext(apiSource+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}},
    Services:{io:{offline:false},vc:{compare:()=>-1},appinfo:{version:'140.0'},wm:{getMostRecentWindow:()=>({DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},cal:{dtz:{defaultTimezone:{tzid:'UTC'}}}})},
  },{filename:'xpi/api.js'});
  const c={mItems:new Map(),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}};
  const b={key:'binding',gen:1,auth:'system',rows:[],last:0,ready:true,c};
  const api=Object.assign(new Api(),{bindings:new Map([[b.key,b]]),cfg:{endpoint:'',domains:[],auth:'system'},
    E:{snapshot:({call})=>call('FindItem','synthetic-request')},
    async call(binding,auth,op,body){assert.equal(binding,b);assert.equal(auth,null);
      assert.equal(op,'FindItem');assert.equal(body,'synthetic-request');return response;},
    async writeCache(){},async journalState(){return {};},
  });
  const boxes=element();
  const update=runInNewContext(optionsSource+'\n;update',{
    document:{getElementById:id=>id==='boxes'?boxes:null,createElement:element},
    browser:{ewsReader:{inspect:()=>api.inspectCalendars()}},setInterval(){},
  },{filename:'xpi/options.js'});
  return {api,b,async card(){await update();assert.equal(boxes.children.length,1);return boxes.children[0].children[1].textContent;},
    setSnapshot(next){response=next;}};
}

function checkReason(target,expected){
  assert.equal(Object.hasOwn(target,'reason'),expected);
  if(expected)assert.equal(target.reason,reason);
}

async function checkCard(h,status,expected){
  const [calendar]=(await h.api.inspectCalendars()).calendars;
  assert.equal(calendar.status,status);
  checkReason(calendar,expected);
  const text=await h.card(),parts=text.split(' · ');
  assert.equal(parts[0],status);
  if(expected)assert.equal(parts[1],phrase);
  else assert.doesNotMatch(text,/Причина:/);
  assert.doesNotMatch(text,/UnknownTimeZone|ServerSaidSo/);
  assert.equal(parts.includes('Нет событий'),status===synced);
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
  await checkCard(h,status,expected);
});

test('полная проверка с теми же строками убирает ранее показанную причину',async()=>{
  const h=setup(snapshot(true,{count:2,reason}));
  await h.api.syncFor(h.b.key);
  await checkCard(h,partial,true);
  h.setSnapshot(snapshot(true));
  assert.equal(await h.api.syncFor(h.b.key),undefined);
  await checkCard(h,synced,false);
});
