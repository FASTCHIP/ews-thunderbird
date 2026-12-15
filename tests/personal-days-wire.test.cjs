'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
const source=name=>readFileSync(`xpi/${name}.js`,'utf8');
vm.runInContext(source('zones').replace('var EwsZones','const EwsZones'),ctx);
for(const name of ['recurrence','core','meeting-wire'])vm.runInContext(source(name),ctx);
const {personalDaysUpdate:update}=ctx.MeetingWire;
const id='I&',ck='K"',zone='Eastern Standard Time',iana='America/New_York';
const spring=['2025-03-09','2025-03-10'],fall=['2025-11-02','2025-11-03'];
const short=['2025-03-09T05:00:00.000Z','2025-03-10T04:00:00.000Z'];
const long=['2025-11-02T04:00:00.000Z','2025-11-03T05:00:00.000Z'];
const args=[id,ck,zone,...spring,...fall];
function check(z,before,after,oldUtc,newUtc,order){
  const xml=update(id,ck,z,...before,...after);
  const state={Start:oldUtc[0],End:oldUtc[1]},target={Start:newUtc[0],End:newUtc[1]};
  const fields=order.map(tag=>`<t:SetItemField><t:FieldURI FieldURI="calendar:${tag}"/>`+
    `<t:CalendarItem><t:${tag}>${target[tag]}</t:${tag}></t:CalendarItem></t:SetItemField>`).join('');
  assert.equal(xml,ctx.Ews.wrap(
    '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
    '<m:ItemChanges><t:ItemChange><t:ItemId Id="I&amp;" ChangeKey="K&quot;"/>'+
    `<t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`));
  for(const [,tag,value] of xml.matchAll(/<t:(Start|End)>([^<]+)<\/t:\1>/g)){
    state[tag]=value;
    assert.ok(state.Start<state.End,`После ${tag}: ${state.Start} — ${state.End}`);
  }
  assert.deepEqual(state,target);
}
test('Windows и IANA: перенос с 23 часов на 25 и обратно, оба конца исключающие',()=>{
  assert.equal(ctx.EwsZones,undefined);
  for(const z of [zone,iana]){
    check(z,spring,fall,short,long,['End','Start']);
    check(z,fall,spring,long,short,['Start','End']);
  }
});
test('Начало на прежнем конце и изменение только одной границы',()=>{
  const next='2025-03-11',utc='2025-03-11T04:00:00.000Z';
  check(zone,spring,[spring[1],next],short,[short[1],utc],['End','Start']);
  check(iana,spring,[spring[0],next],short,[short[0],utc],['End']);
  check(zone,[spring[0],next],[spring[1],next],[short[0],utc],[short[1],utc],['Start']);
});
const refuses=values=>assert.throws(()=>update(...values),e=>e instanceof ctx.Ews.Fault);
test('Ровно семь строк, корректные Id и ChangeKey, явная известная зона',()=>{
  refuses(args.slice(0,6));
  refuses([...args,undefined]);
  for(let i=0;i<7;i++)for(const v of [null,undefined,0,[args[i]],new String(args[i])])refuses(args.with(i,v));
  for(const i of [0,1])for(const v of ['','a b','a\0','\ud800','a'.repeat(4097)]){
    assert.throws(()=>update(...args.with(i,v)),{code:'InvalidId'});
  }
  for(const z of ['',' UTC','UTC\0','+03:00','Not/AZone','constructor','__proto__'])refuses(args.with(2,z));
});
test('Неверные даты, пустые, обратные и неизменённые диапазоны',()=>{
  for(const i of [3,4,5,6])for(const v of ['0000-01-01','2025-02-29','2025-3-09','2025-03-10\n',short[0]])refuses(args.with(i,v));
  for(const pair of [[spring[0],spring[0]],spring.slice().reverse()]){
    refuses([id,ck,zone,...pair,...fall]);
    refuses([id,ck,zone,...fall,...pair]);
  }
  refuses([id,ck,zone,...spring,...spring]);
});
test('Гавана: отсутствующая и двойная полночь недопустимы на каждой границе',()=>{
  for(const day of ['2025-03-09','2025-11-02']){
    for(const pair of [[day,'2025-12-01'],['2025-01-01',day]]){
      refuses([id,ck,'America/Havana',...pair,'2026-01-01','2026-01-02']);
      refuses([id,ck,'America/Havana','2026-01-01','2026-01-02',...pair]);
    }
  }
});
