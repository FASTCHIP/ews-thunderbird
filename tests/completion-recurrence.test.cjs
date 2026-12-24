const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const host=vm.createContext({URL});
for(const n of ['core','recurrence','meeting-wire'])vm.runInContext(fs.readFileSync(`xpi/${n}.js`,'utf8'),host);
const R=host.Recurrence,W=host.MeetingWire;
for (const [type,start,fields,expected,xml] of [
 ['RelativeMonthly','2026-01-30',{days:['Friday'],index:'Last'},['2026-01-30','2026-02-27','2026-03-27'],'<t:Interval>1</t:Interval><t:DaysOfWeek>Friday</t:DaysOfWeek><t:DayOfWeekIndex>Last</t:DayOfWeekIndex>'],
 ['AbsoluteYearly','2028-02-29',{month:'February',dayOfMonth:29},['2028-02-29','2032-02-29','2036-02-29'],'<t:DayOfMonth>29</t:DayOfMonth><t:Month>February</t:Month>'],
 ['RelativeYearly','2026-11-26',{month:'November',days:['Thursday'],index:'Last'},['2026-11-26','2027-11-25','2028-11-30'],'<t:DaysOfWeek>Thursday</t:DaysOfWeek><t:DayOfWeekIndex>Last</t:DayOfWeekIndex><t:Month>November</t:Month>']
]) test('Расширенное правило: прогноз, разбор и точный формат '+type,()=>{
 const pattern={type,...fields,interval:1,range:{start,kind:'count',count:3}};
 assert.deepEqual(Array.from(R.nextDates(pattern,3),v=>v.date),expected);
 const rule=R.build(pattern);assert.ok(rule.startsWith(`<t:Recurrence><t:${type}Recurrence>${xml}</t:${type}Recurrence>`),rule);
 const input={subject:'Встреча',body:'',location:'',start:start+'T10:00:00.000Z',end:start+'T11:00:00.000Z',recurrence:pattern};
 assert.deepEqual(structuredClone(W.personalDraft(input).recurrence),pattern);
 assert.throws(()=>W.personalDraft({...input,start:pattern.range.start+'T10:00:00.000Z',recurrence:{...pattern,...(type==='AbsoluteYearly'?{dayOfMonth:1}:{index:'First'})}}),e=>e.code==='InvalidRecurrence');
 assert.throws(()=>W.personalDraft({...input,recurrence:{...pattern,days:['bad']}}));
 if(type.endsWith('Yearly'))assert.throws(()=>R.build({...pattern,interval:2}));
});
vm.runInContext(fs.readFileSync('xpi/meeting-controller.js','utf8'),host);
const C=host.MeetingController.prototype;
for(const [type,attrs,changed] of [
 ['AbsoluteYearly',{dayOfMonth:29,month:'February'},[{dayOfMonth:28},{month:'March'}]],
 ['RelativeMonthly',{days:['Thursday'],index:'Last'},[{days:['Wednesday']},{index:'First'}]],
 ['RelativeYearly',{days:['Thursday'],month:'November',index:'Last'},[{days:['Saturday']},{index:'Fourth'},{month:'August'}]]
])test('Подтверждение проверяет все поля правила, а не только тип: '+type,async()=>{
 const recurrence={type,interval:1,range:{kind:'count',count:3,start:'2028-02-29'},...attrs};
 const v={allDay:false,start:'2028-02-29T10:00:00Z',end:'2028-02-29T11:00:00Z',location:'',subject:'План',recurrence,busy:'Busy',sensitivity:'Normal'};
 const d={...v,id:'event',folder:'cal',ck:'key',isMeeting:false,cancelled:false,itemType:'RecurringMaster',categories:[],reminderSet:false};
 assert.equal(C.comparePersonal(d,v).verified,true);
 for(const mod of changed)assert.equal(C.comparePersonal({...d,recurrence:{...recurrence,...mod}},v).verified,false,JSON.stringify(mod));
});
