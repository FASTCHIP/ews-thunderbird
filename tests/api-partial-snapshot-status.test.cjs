'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const now=Date.parse('2026-12-12T12:00:00Z');
const from=now-86400000,to=now+86400000;
const synced='Синхронизировано';
const skippedStatus='Копия неполная: пропущено 2 событий';
const unknownStatus='Копия неполная: число пропущенных событий неизвестно';
const coverage=complete=>({from,to,covered:[{from,to:complete?to:now}],complete,calls:1});
const rows=Object.freeze([Object.freeze({id:'one',title:'Событие',a:'2026-12-12T12:00:00Z',b:'2026-12-12T13:00:00Z'})]);

function setup(response){
  let time=now;
  const operations=[],writes=[],loads=[];
  const calendar={mItems:Object.create(null),getProperty:()=>null,startBatch(){},endBatch(){},
    observers:{notify(name){if(name==='onLoad')loads.push(Object.keys(calendar.mItems));}}};
  const binding={key:'binding',auth:'system',rows:[],last:0,backoff:0,ready:true,c:calendar};
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return time;}},
    Services:{io:{offline:false},vc:{compare:()=>-1},appinfo:{version:'140.0'},wm:{getMostRecentWindow:()=>({DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({CalEvent:class{setProperty(){}makeImmutable(){}},
      ExtensionCommon:{ExtensionAPI:class{}},cal:{createDateTime:()=>({}),dtz:{defaultTimezone:{tzid:'UTC'}}}})}
  });
  const api=Object.create(Api.prototype);
  Object.assign(api,{bindings:new Map([[binding.key,binding]]),ensure:async()=>{},cfg:{endpoint:'',domains:[],auth:'system'},
    E:{snapshot:({call})=>call('FindItem','')},
    call:async(b,auth,op)=>{operations.push(op);assert.equal(op,'FindItem');return response;},
    writeCache:async(b,data)=>{writes.push(data);}});
  return {api,binding,operations,writes,loads,advance:()=>{time+=1000;}};
}

for(const [name,complete,skipped,expected] of [
  ['полный снимок',true,undefined,synced],
  ['два пропущенных события',true,{count:2},skippedStatus],
  ['неполное покрытие без числа пропусков',false,undefined,unknownStatus]
])test(name,async()=>{
  const response={rows,coverage:coverage(complete),...(skipped?{skipped}:{})};
  const {api,binding,operations,writes,loads,advance}=setup(response);
  assert.equal(api.describe().calendars[0].lastCheckedAt,0);
  const result=await api.refresh(binding.key,'outcome');
  const described=api.describe().calendars[0];
  assert.deepEqual({...result},{outcome:'published',at:now});
  assert.equal(described.status,expected);
  assert.equal(binding.publication.status,expected);
  assert.equal(described.lastCheckedAt,now);
  assert.equal(described.count,response.rows.length);
  assert.equal(binding.rows,response.rows);
  assert.deepEqual(described.coverage,response.coverage);
  assert.deepEqual(loads,[['ews:one']]);
  assert.deepEqual(operations,['FindItem']); // Ни CreateItem, ни UpdateItem, ни RespondToMeetingInvitation.
  assert.equal(writes.length,1);
  assert.equal(writes[0].rows,response.rows);
  assert.equal(writes[0].coverage,response.coverage);

  advance();
  assert.deepEqual({...await api.refresh(binding.key,'outcome')},{outcome:'unchanged',at:now+1000});
  const unchanged=api.describe().calendars[0];
  assert.equal(unchanged.status,expected);
  assert.equal(unchanged.last,now);
  assert.equal(unchanged.lastCheckedAt,now+1000);
  assert.deepEqual(loads,[['ews:one']]);
  assert.deepEqual(operations,['FindItem','FindItem']);
  assert.equal(writes.length,2);
});

test('Настройки показывают причину неполноты и без новой публикации',()=>{
  const {refreshNotice,renderStatus}=runInNewContext(readFileSync('xpi/options.js','utf8')+'\n;({refreshNotice,renderStatus})',{
    document:{getElementById:()=>null},browser:{ewsReader:{inspect:async()=>({calendars:[]})}},setInterval(){}
  });
  for(const status of [skippedStatus,unknownStatus]){
    const calendar={status,count:0,coverage:coverage(true)};
    assert.ok(refreshNotice('no-publication',calendar).includes(status));
    const el={},p={parentNode:el};
    renderStatus({el,p,calendar,outcome:{kind:'unchanged',snapshot:{}}});
    assert.equal(p.textContent.split(' · ')[0],status);
    assert.doesNotMatch(p.textContent,/Нет событий/);
  }
});
