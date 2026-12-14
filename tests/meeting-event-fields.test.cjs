// tests/meeting-event-fields.test.cjs — необязательные поля встречи организатора (P2/3):
// напоминание, занятость, приватность, категории. Провод — реальные xpi/core.js и xpi/meeting-wire.js
// в node:vm, поэтому XML строится настоящим сериализатором продукта.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');

const ctx={URL,Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const W=ctx.MeetingWire;
const OWNER='a@dept.invalid';
const SIG='a'.repeat(64);
const base=()=>({subject:'Тема',body:'Текст',location:'',start:'2030-01-15T09:00:00.000Z',end:'2030-01-15T10:00:00.000Z',required:['b@dept.invalid'],optional:['c@dept.invalid'],resources:[]});

function code(fn){try{fn();return null;}catch(e){return e&&e.code;}}
function draft(extra){return W.draft({...base(),...extra},OWNER);}

test('черновик без новых полей не приобретает новых свойств и не меняет форму прежних',()=>{
  const v=draft();
  assert.deepEqual(Object.keys(v).sort(),['body','end','location','optional','required','start','subject']);
  assert.equal(JSON.stringify(v),JSON.stringify({subject:'Тема',start:'2030-01-15T09:00:00.000Z',end:'2030-01-15T10:00:00.000Z',location:'',body:'Текст',required:['b@dept.invalid'],optional:['c@dept.invalid']}));
  for(const k of ['reminder','busy','sensitivity','categories'])assert.equal(Object.hasOwn(v,k),false,'лишнее свойство '+k);
});

test('пустые списки и явные значения по умолчанию фиксируются только когда переданы',()=>{
  const v=draft({categories:[]});
  assert.equal(Object.hasOwn(v,'categories'),false,'пустой массив категорий не должен добавлять свойство');
  const full=draft({reminder:0,busy:'Busy',sensitivity:'Normal',categories:['Проект']});
  assert.equal(full.reminder,0);assert.equal(full.busy,'Busy');assert.equal(full.sensitivity,'Normal');
  assert.deepEqual(full.categories,['Проект']);
});

test('напоминание: целое 0..20160, иначе InvalidReminder',()=>{
  assert.equal(draft({reminder:0}).reminder,0);
  assert.equal(draft({reminder:15}).reminder,15);
  assert.equal(draft({reminder:20160}).reminder,20160);
  for(const bad of [20161,-1,3.5,'15',null,NaN,Infinity,true])assert.equal(code(()=>draft({reminder:bad})),'InvalidReminder','значение '+String(bad));
});

test('занятость только из набора Exchange',()=>{
  for(const ok of ['Free','Tentative','Busy','OOF'])assert.equal(draft({busy:ok}).busy,ok);
  for(const bad of ['free','Unknown','',null,1,['Busy']])assert.equal(code(()=>draft({busy:bad})),'InvalidBusy','значение '+String(bad));
});

test('приватность только из набора Exchange',()=>{
  for(const ok of ['Normal','Personal','Private','Confidential'])assert.equal(draft({sensitivity:ok}).sensitivity,ok);
  for(const bad of ['Secret','normal','',0,null])assert.equal(code(()=>draft({sensitivity:bad})),'InvalidSensitivity','значение '+String(bad));
});

test('категории: границы, trim, дубли и служебные символы',()=>{
  assert.deepEqual(draft({categories:['  A  ','B']}).categories,['A','B']);
  assert.equal(draft({categories:Array.from({length:20},(_,i)=>'c'+i)}).categories.length,20);
  const cases=[
    [Array.from({length:21},(_,i)=>'c'+i),'21 категория'],
    [['  A  ','A'],'дубль после trim'],
    [['   '],'пустая строка'],
    [['ok','\uD800'],'одиночный суррогат'],
    [['a'.repeat(256)],'длиннее 255'],
    [['a\u0000b'],'управляющий U+0000'],
    [['a\uFFFEb'],'U+FFFE'],
    ['строка вместо массива','не массив'],
    [[1,2],'не строки'],
  ];
  for(const [input,label] of cases)assert.equal(code(()=>draft({categories:input})),'InvalidCategories',label);
  assert.deepEqual(draft({categories:['Проект','Отчётность']}).categories,['Проект','Отчётность']);
});

test('неизвестный ключ по-прежнему отвергается',()=>{
  // grid142 T3: allDay стал известным ключом черновика; с временными датами даёт InvalidAllDay.
  assert.equal(code(()=>draft({allDay:true})),'InvalidAllDay');
  assert.equal(code(()=>draft({nope:1})),'InvalidDraft');
  assert.equal(code(()=>draft({reminder:5,extra:1})),'InvalidDraft');
});

test('create без новых полей не содержит новых элементов и остаётся с занятостью Busy',()=>{
  const xml=W.create('folder-1',draft(),SIG);
  assert.doesNotMatch(xml,/t:Categories|ReminderIsSet|t:Sensitivity/);
  assert.match(xml,/<t:LegacyFreeBusyStatus>Busy<\/t:LegacyFreeBusyStatus>/);
  assert.match(xml,/SendMeetingInvitations="SendToAllAndSaveCopy"/);
});

test('create с полями: порядок Resources → Categories → Reminder → Sensitivity → StartTimeZone',()=>{
  const xml=W.create('folder-1',draft({resources:['room@dept.invalid'],categories:['Проект','<>&"\''],reminder:15,busy:'Tentative',sensitivity:'Private'}),SIG);
  const at=s=>{const i=xml.indexOf(s);assert.notEqual(i,-1,'нет фрагмента '+s);return i;};
  const res=at('</t:Resources>');
  const cats=at('<t:Categories>');
  const rem=at('<t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>15</t:ReminderMinutesBeforeStart>');
  const sens=at('<t:Sensitivity>Private</t:Sensitivity>');
  const tz=at('<t:StartTimeZone Id="UTC"/>');
  assert.ok(res<cats&&cats<rem&&rem<sens&&sens<tz,'порядок элементов нарушен: '+[res,cats,rem,sens,tz].join(','));
  assert.match(xml,/<t:LegacyFreeBusyStatus>Tentative<\/t:LegacyFreeBusyStatus>/);
  assert.match(xml,/<t:String>Проект<\/t:String><t:String>&lt;&gt;&amp;&quot;&apos;<\/t:String>/);
  assert.equal(xml.match(/<t:Categories>/g).length,1,'категории не должны дублироваться');
});

test('напоминание без категорий и приватности вставляется одно',()=>{
  const xml=W.create('folder-1',draft({reminder:0}),SIG);
  assert.match(xml,/<\/t:OptionalAttendees><t:ReminderIsSet>true<\/t:ReminderIsSet><t:ReminderMinutesBeforeStart>0<\/t:ReminderMinutesBeforeStart><t:StartTimeZone Id="UTC"\/>/);
  assert.doesNotMatch(xml,/t:Categories|t:Sensitivity/);
});

test('без ресурсов новые элементы идут сразу после необязательных участников',()=>{
  const v=W.draft({...base(),resources:undefined,categories:['X']},OWNER);
  const xml=W.create('folder-1',v,SIG);
  assert.match(xml,/<\/t:OptionalAttendees><t:Categories><t:String>X<\/t:String><\/t:Categories><t:StartTimeZone Id="UTC"\/>/);
  assert.doesNotMatch(xml,/t:Resources/);
});

test('подпись проверяется до построения XML',()=>{
  assert.equal(code(()=>W.create('folder-1',draft(),'abc')),'InvalidId');
  assert.equal(code(()=>W.create('folder-1',draft(),'A'.repeat(64))),'InvalidId');
});
test('create экранирует busy/sensitivity даже для «сырого» объекта (запись журнала до валидации)',()=>{
  /* Контроллер всегда передаёт объект, полученный из draft(), поэтому этот путь — только защита
     от повреждённой/старой записи. Значение не должно разорвать XML или внедрить элемент. */
  const raw={...draft(),busy:'Busy<Injected>',sensitivity:'Normal"x'};
  const xml=W.create('folder-1',raw,SIG);
  assert.match(xml,/<t:LegacyFreeBusyStatus>Busy&lt;Injected&gt;<\/t:LegacyFreeBusyStatus>/);
  assert.match(xml,/<t:Sensitivity>Normal&quot;x<\/t:Sensitivity>/);
  assert.doesNotMatch(xml,/Injected>/,'сырое значение не должно попадать в XML как разметка');
});
