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
const W=new OccurrenceController({}).W;
const keys=['I&','K"'];
const at=time=>`2024-02-29T${time}:00.000Z`;
const a=at('10:00'),b=at('11:00'),c=at('12:00'),early=at('09:00');
const set=(uri,tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${value}</t:${tag}></t:CalendarItem></t:SetItemField>`;
const start=v=>set('calendar:Start','Start',v),end=v=>set('calendar:End','End',v);
const subject=set('item:Subject','Subject','План &lt;📌&gt;');
const location=set('calendar:Location','Location','Зал А &amp; Б');
const clear='<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';
const xml=fields=>Ews.wrap('<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="I&amp;" ChangeKey="K&quot;"/><t:Updates>'+
  fields+'</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>');

test('Прежний personalScheduleUpdate при переносе всегда записывает и тему, и место',()=>{
  assert.equal(W.personalScheduleUpdate(...keys,'План <📌>','Зал А & Б',a,b,b,c),xml(subject+location+end(c)+start(b)));
  assert.equal(W.personalScheduleUpdate(...keys,'План <📌>','',a,b,a,c),xml(subject+clear+end(c)));
});

const pair=W.personalSchedulePairUpdate;
const args=[...keys,'План','Зал','План <📌>','Зал',a,b,b,c];
test('Меняется только один текст, затем границы в безопасном порядке',()=>{
  assert.equal(pair(...args),xml(subject+end(c)+start(b)));
  assert.equal(pair(...keys,'План','','План','Зал А & Б',a,b,early,a),xml(location+start(early)+end(a)));
  assert.equal(pair(...keys,'План','Зал','План','',a,b,a,c),xml(clear+end(c)));
  assert.equal(pair(...keys,'План','','План <📌>','',a,b,early,b),xml(subject+start(early)));
  const mid=at('10:30');
  assert.equal(pair(...keys,'План','Зал','План','',a,b,mid,c),xml(clear+start(mid)+end(c)));
});

const reject=(values,code='InvalidDraft')=>assert.throws(()=>pair(...values),{code});
test('Ровно десять аргументов, одно изменение текста и хотя бы одна новая граница',()=>{
  assert.equal(pair.length,10);
  for(const i of args.keys())reject(args.slice(0,i));
  reject([...args,undefined]);
  reject([...args,'SendToAll']);
  reject(args.with(4,'План'));
  reject(args.with(5,''));
  reject([...args.slice(0,8),a,b]);
});

test('Оба текста проверяются до и после, включая неизменённое поле',()=>{
  const other=[...keys,'План','Зал','План','Дом',a,b,b,c];
  const limit='😀'.repeat(127)+'я';
  assert.doesNotThrow(()=>pair(...args.with(4,limit)));
  for(const value of [null,undefined,0,{},' ',' х','х ','х\nу','х\x85у','х\u202eу','х\u2028у','\ud800','\uffff',limit+'я']){
    for(const i of [2,4])reject(args.with(i,value));
    for(const i of [3,5])reject(other.with(i,value));
    reject(args.with(3,value).with(5,value));
    reject(other.with(2,value).with(4,value));
  }
  for(const i of [2,4])reject(args.with(i,''));
});

test('Строгие ключи, возрастающие интервалы и целые минуты UTC',()=>{
  for(const i of [0,1])for(const v of [null,'','а б','\udfff','а'.repeat(4097)])reject(args.with(i,v),'InvalidId');
  for(const dates of [[a,a,b,c],[b,a,b,c],[a,b,c,c],[a,b,c,b]])reject([...args.slice(0,6),...dates],'InvalidDate');
  for(const i of [6,7,8,9]){
    const v=args[i];
    for(const bad of [null,v.replace('2024','2023'),v.replace('Z','+00:00'),v.replace(':00.000',':01.000'),v.replace('.000','.001')]){
      reject(args.with(i,bad),'InvalidDate');
    }
  }
});
