'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const ctx=vm.createContext({});vm.runInContext(source,ctx);
const {Ews,OccurrenceController}=ctx.makeEwsRuntime(URL);
const {personalScheduleUpdate:update}=new OccurrenceController({}).W;
const at=time=>`2024-02-29T${time}:00.000Z`;
const a=at('10:00'),b=at('11:00'),c=at('12:00'),d=at('13:00');
const args=['I&','K"',`Тема  <📌>`,"Зал 'А' & Б",a,b,c,d];
const set=(uri,tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${value}</t:${tag}></t:CalendarItem></t:SetItemField>`;
function check(from,to,order,clear=false){
  const xml=update(...args.slice(0,3),clear?'':args[3],a,b,from,to);
  const fields=set('item:Subject','Subject','Тема  &lt;📌&gt;')+
    (clear?'<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>':
      set('calendar:Location','Location','Зал &apos;А&apos; &amp; Б'))+
    order.map(tag=>set('calendar:'+tag,tag,tag==='Start'?from:to)).join('');
  assert.equal(xml,Ews.wrap('<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
    '<m:ItemChanges><t:ItemChange><t:ItemId Id="I&amp;" ChangeKey="K&quot;"/><t:Updates>'+
    fields+'</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>'));
  const state={Start:a,End:b};
  for(const [,tag,value] of xml.matchAll(/<t:(Start|End)>([^<]+)<\/t:\1>/g)){
    state[tag]=value;
    assert.ok(state.Start<state.End,`После ${tag}: ${state.Start} — ${state.End}`);
  }
  assert.deepEqual(state,{Start:from,End:to});
}
test('Один запрос без лишних полей: перенос вперёд, назад и с пересечением',()=>{
  assert.equal(update.length,8);
  check(c,d,['End','Start']);
  check(b,c,['End','Start'],true);
  check(at('10:59'),c,['Start','End']);
  check(at('08:00'),a,['Start','End']);
  check(at('08:00'),at('09:00'),['Start','End'],true);
});
test('Одна граница; только пустая строка удаляет место',()=>{
  check(at('10:30'),b,['Start'],true);
  check(a,c,['End']);
});
test('Ровно восемь аргументов, строгие ключи и тексты без приведения типов',()=>{
  for(let i=0;i<8;i++)assert.throws(()=>update(...args.slice(0,i)),{code:'InvalidDraft'});
  for(const extra of [undefined,'SendToAll',{body:'Текст',allDay:true}])assert.throws(()=>update(...args,extra),{code:'InvalidDraft'});
  const key='x'.repeat(4096),text='😀'.repeat(127)+'я';
  assert.doesNotThrow(()=>update(key,key,text,text,a,b,c,d));
  for(const i of args.keys()){
    const bad=[undefined,null,0,false,[],new String(args[i]),{toString(){assert.fail();}}];
    if(i!==3)bad.push('');
    if(i<2)bad.push('x y',key+'x');
    if(i===2||i===3)bad.push(' ',' x','x\u00a0',text+'я','x\u202ey','x\u2066y');
    for(const ch of '\0\n\t\x7f\x85\u2028\u2029\ufffe\uffff\udfff\ud800')bad.push('x'+ch+'y');
    for(const v of bad)assert.throws(()=>update(...args.with(i,v)),{code:i<2?'InvalidId':i<4?'InvalidDraft':'InvalidDate'});
  }
});
test('Обе пары возрастают, время меняется, каждая граница — целая минута UTC',()=>{
  const change=(...dates)=>update(...args.slice(0,4),...dates);
  assert.throws(()=>change(a,b,a,b),{code:'InvalidDraft'});
  for(const dates of [[a,a,c,d],[b,a,c,d],[a,b,c,c],[a,b,d,c]])assert.throws(()=>change(...dates),{code:'InvalidDate'});
  for(const i of [4,5,6,7]){
    const v=args[i];
    for(const invalid of [v.slice(0,10),v.replace('Z','+00:00'),v.replace('.000',''),v.replace('.000','.001'),
      v.replace(':00.000',':01.000'),v.replace('2024','2023'),v.replace('2024','0996')]){
      assert.throws(()=>update(...args.with(i,invalid)),{code:'InvalidDate'});
    }
  }
});
