'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {personalTimeUpdate:update}=ctx.MeetingWire;
const id=`I&<>"'📌`,ck=`K&<>"'+/=`;
const at=time=>`2024-02-29T${time}:00.000Z`;
const a=at('10:00'),b=at('11:00'),c=at('12:00'),d=at('13:00');
const start=v=>'<t:SetItemField><t:FieldURI FieldURI="calendar:Start"/>'+
  `<t:CalendarItem><t:Start>${v}</t:Start></t:CalendarItem></t:SetItemField>`;
const end=v=>'<t:SetItemField><t:FieldURI FieldURI="calendar:End"/>'+
  `<t:CalendarItem><t:End>${v}</t:End></t:CalendarItem></t:SetItemField>`;

function check(from,to,fields){
  const xml=update(id,ck,a,b,from,to);
  assert.equal(xml,ctx.Ews.wrap(
    '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
    '<m:ItemChanges><t:ItemChange><t:ItemId Id="I&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="K&amp;&lt;&gt;&quot;&apos;+/="/>'+
    `<t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`));
  const state={Start:a,End:b};
  for(const [,field,value] of xml.matchAll(/<t:(Start|End)>([^<]+)<\/t:\1>/g)){
    state[field]=value;
    assert.ok(state.Start<state.End,`После ${field}: ${state.Start} — ${state.End}`);
  }
  assert.deepEqual(state,{Start:from,End:to});
}

test('Перенос на прежний конец и за него: сначала End',()=>{
  check(b,c,end(c)+start(b));
  check(c,d,end(d)+start(c));
});
test('При пересечении и переносе назад сначала Start',()=>{
  const before=at('08:00'),inside=at('10:59');
  check(inside,c,start(inside)+end(c));
  check(before,a,start(before)+end(a));
  check(before,at('09:00'),start(before)+end(at('09:00')));
});
test('Только изменённая граница, включая крайние годы',()=>{
  const first='1000-01-01T00:00:00.000Z',last='9999-12-31T23:59:00.000Z';
  check(first,b,start(first));
  check(a,last,end(last));
});
test('Ровно шесть аргументов, без режимов и дополнительных полей',()=>{
  const args=[id,ck,a,b,c,d];
  assert.throws(()=>update(...args.slice(0,5)),{code:'InvalidDraft'});
  for(const extra of [undefined,'SendToNone','SendToAllAndSaveCopy',{subject:'Тема'}]){
    assert.throws(()=>update(...args,extra),{code:'InvalidDraft'});
  }
});
const nonStrings=[undefined,null,0,false,[a],new String(a),Symbol(),{toString(){assert.fail();}}];
test('Id и ChangeKey: строгие строки до 4096 символов',()=>{
  for(const v of [...nonStrings,'','a b','a\u00a0','x\0','x\n','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff','x'.repeat(4097)]){
    assert.throws(()=>update(v,ck,a,b,c,d),{code:'InvalidId'});
    assert.throws(()=>update(id,v,a,b,c,d),{code:'InvalidId'});
  }
  const token='x'.repeat(4096);
  assert.ok(update(token,token,a,b,c,d).includes(`<t:ItemId Id="${token}" ChangeKey="${token}"/>`));
});
test('Обе пары строго возрастают, замена без изменений запрещена',()=>{
  for(const pair of [[a,a,c,d],[b,a,c,d],[a,b,c,c],[a,b,d,c],[a,b,a,b]]){
    assert.throws(()=>update(id,ck,...pair),e=>e instanceof ctx.Ews.Fault);
  }
});
test('Каждая граница — реальная дата UTC с точностью до целой минуты',()=>{
  for(const v of [...nonStrings,'','0999-01-01T00:00:00.000Z','10000-01-01T00:00:00.000Z',
    '2023-02-29T10:30:00.000Z','2024-02-30T10:30:00.000Z',at('24:00'),at('10:60'),
    a.replace('00.000Z','01.000Z'),a.replace('.000Z','.001Z'),a.replace('.000Z','Z'),
    a.replace('Z','+00:00'),a.toLowerCase(),' '+a,a+'\n',a+'<t:End/>']){
    for(let i=0;i<4;i++){
      const args=[a,b,c,d];
      args[i]=v;
      assert.throws(()=>update(id,ck,...args),{code:'InvalidDate'});
    }
  }
});
