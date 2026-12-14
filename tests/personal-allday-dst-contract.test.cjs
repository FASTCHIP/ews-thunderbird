'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const files=['xpi/zones.js','xpi/core.js','xpi/meeting-wire.js'];
const sources=new Map(files.map(file=>[file,readFileSync(file,'utf8')]));
const HOUR=3600000,DAY=24*HOUR;
const midnight=day=>`${day}T00:00:00.000Z`;

function load(mutateCore=source=>source){
  const ctx=vm.createContext({});
  for(const filename of files){
    const source=sources.get(filename);
    vm.runInContext(filename==='xpi/core.js'?mutateCore(source):source,ctx,{filename});
  }
  return ctx;
}

// Сутки до контрольной даты, сама дата и исключающая граница.
// Для Москвы и Калькутты 29 марта — контроль без перевода часов.
const fixtures=[
  ['Europe/Moscow',['2026-03-28','2026-03-29','2026-03-30'],'+03:00','+03:00',24],
  ['Europe/Berlin',['2026-03-28','2026-03-29','2026-03-30'],'+01:00','+02:00',23],
  ['Europe/Berlin',['2026-10-24','2026-10-25','2026-10-26'],'+02:00','+01:00',25],
  ['America/New_York',['2026-03-07','2026-03-08','2026-03-09'],'-05:00','-04:00',23],
  ['America/New_York',['2026-10-31','2026-11-01','2026-11-02'],'-04:00','-05:00',25],
  ['Asia/Kolkata',['2026-03-28','2026-03-29','2026-03-30'],'+05:30','+05:30',24]
];

function localHours(zone,days,before,after,scenario){
  const wall=new Intl.DateTimeFormat('en-GB',{
    timeZone:zone,calendar:'gregory',numberingSystem:'latn',
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  });
  const instants=days.map((day,i)=>{
    const iso=`${day}T00:00:00${i===days.length-1?after:before}`;
    const p=Object.fromEntries(wall.formatToParts(new Date(iso)).map(({type,value})=>[type,value]));
    assert.equal(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`,`${day}T00:00`,
      `${scenario}: Intl(${iso}) должен дать местную полночь`);
    return Date.parse(iso);
  });
  return (instants[instants.length-1]-instants[0])/HOUR;
}

function singleField(xml,pattern,scenario,field){
  const matches=[...xml.matchAll(pattern)].map(match=>match[1]);
  assert.equal(matches.length,1,`${scenario}: ${field}: найдено ${JSON.stringify(matches)}`);
  return matches[0];
}

function checkContract({Ews,MeetingWire},scenario,days){
  const expected=days.slice(0,-1),last=days[days.length-1];
  // Личный черновик кодирует выбранные даты полуночами UTC, а не моментами
  // местной полуночи. Часы на проводе — проверка кодировки, не длительность события.
  const draft=MeetingWire.personalDraft({subject:'Личное событие',allDay:true,
    start:midnight(days[0]),end:midnight(last)});
  const xml=MeetingWire.personal('test-calendar',draft,'a'.repeat(64));
  const item=singleField(xml,/<t:CalendarItem>([\s\S]*?)<\/t:CalendarItem>/g,scenario,'CalendarItem');
  const start=singleField(item,/<t:Start>([^<]*)<\/t:Start>/g,scenario,'Start');
  const end=singleField(item,/<t:End>([^<]*)<\/t:End>/g,scenario,'End');
  const startZone=singleField(item,/<t:StartTimeZone Id="([^"]*)"\/>/g,scenario,'StartTimeZone');
  const endZone=singleField(item,/<t:EndTimeZone Id="([^"]*)"\/>/g,scenario,'EndTimeZone');
  const allDay=singleField(item,/<t:IsAllDayEvent>([^<]*)<\/t:IsAllDayEvent>/g,scenario,'IsAllDayEvent');
  assert.equal(allDay,'true',`${scenario}: IsAllDayEvent`);
  assert.deepEqual([startZone,endZone],['UTC','UTC'],`${scenario}: зоны границ SOAP`);
  assert.equal((Date.parse(end)-Date.parse(start))/HOUR,24*expected.length,
    `${scenario}: часы между метками SOAP (${start} — ${end})`);
  assert.deepEqual([start,end],[midnight(days[0]),midnight(last)],`${scenario}: границы SOAP`);

  // Как на стороне чтения: восстановить гражданские даты в зонах самого
  // события и развернуть полуоткрытый интервал, не прибавляя местные 24 часа.
  const bounds=[Ews.civil(start,startZone),Ews.civil(end,endZone)];
  assert.deepEqual(bounds,[days[0],last],`${scenario}: календарные границы`);
  const included=[];
  for(let day=Date.parse(midnight(bounds[0]));day<Date.parse(midnight(bounds[1]));day+=DAY){
    included.push(new Date(day).toISOString().slice(0,10));
  }
  assert.deepEqual(included,expected,`${scenario}: включённые даты`);
}

const product=load();
const cases=fixtures.flatMap(([zone,dates,before,after,hours])=>[1,2].map(length=>({
  scenario:`personal allDay: ${zone}, ${dates[1]}, ${length===1?'один день':'два дня'}`,
  zone,days:dates.slice(2-length),before,after,hours:hours+24*(length-1)
})));
for(const {scenario,zone,days,before,after,hours} of cases){
  test(scenario,()=>{
    assert.equal(localHours(zone,days,before,after,scenario),hours,`${scenario}: реальные часы между местными полуночами`);
    checkContract(product,scenario,days);
  });
}

test('Негативный контроль: сдвиг вычисления календарной даты обнаруживается во всех сценариях',()=>{
  const broken=load(source=>{
    const target='.formatToParts(new Date(ms))';
    const count=source.split(target).length-1;
    assert.equal(count,1,'Якорь мутации Ews.civil в xpi/core.js должен встретиться ровно один раз');
    return source.replace(target,'.formatToParts(new Date(ms - 3600000))');
  });
  for(const {scenario,days} of cases){
    const expected=[days[0],days[days.length-1]];
    const shifted=expected.map(day=>new Date(Date.parse(midnight(day))-DAY).toISOString().slice(0,10));
    assert.throws(()=>checkContract(broken,scenario,days),error=>{
      assert.equal(error.code,'ERR_ASSERTION',`${scenario}: ожидается отказ проверки контракта`);
      assert.equal(error.message.split('\n')[0],`${scenario}: календарные границы`);
      assert.deepEqual(error.expected,expected,`${scenario}: ожидаемые границы в сообщении об ошибке`);
      assert.deepEqual(error.actual,shifted,`${scenario}: фактические границы сдвинуты на день назад`);
      return true;
    },`${scenario}: контроль должен обнаружить сдвиг обеих дат на день назад`);
  }
});
