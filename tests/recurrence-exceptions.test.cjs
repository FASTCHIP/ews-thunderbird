'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const context={};
const product=process.env.EWS_SERIES_XPI_DIR;
if(product===undefined)vm.runInNewContext(fs.readFileSync('xpi/recurrence-exceptions.js','utf8'),context);
else {
 assert.ok(product.trim());
 const api=fs.readFileSync(require('node:path').join(product,'api.js'),'utf8');
 const a='function makeEwsRuntime(URL){',b='return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};';
 for(const x of [a,b])assert.ok(api.indexOf(x)>=0&&api.indexOf(x)===api.lastIndexOf(x));
 assert.ok(api.indexOf(a)<api.indexOf(b));
 const body=api.slice(api.indexOf(a),api.indexOf(b))+'return RecurrenceExceptions;}';
 context.RecurrenceExceptions=vm.runInNewContext(`(${body})()`,context,{filename:'api.js'});
}
const t=(localName,children=[],textContent='')=>({localName,children,textContent,
  namespaceURI:'http://schemas.microsoft.com/exchange/services/2006/types'});
const foreign=node=>({...node,namespaceURI:'urn:other'});
const field=(name,value)=>t(name,[],value);
const master=(...boxes)=>t('CalendarItem',[field('CalendarItemType','RecurringMaster'),...boxes]);
const read=node=>structuredClone(context.RecurrenceExceptions.read(node));
const project=(...boxes)=>read(master(...boxes));
const mod=(...rows)=>t('ModifiedOccurrences',rows),del=(...rows)=>t('DeletedOccurrences',rows);
const a='2028-02-29T23:55:00Z',b='2028-03-01T00:05:00.1234567+00:00';
const original=field('OriginalStart',a),actual=field('Start',b);
const row=(...fields)=>t('Occurrence',fields),removed=v=>t('DeletedOccurrence',[field('Start',v)]);

test('перенос через полночь: исходный и фактический моменты отдельно, без ID',()=>{
  const id={...t('ItemId'),getAttribute:()=> 'synthetic'};
  assert.deepEqual(project(mod(row(id,actual,field('End','2028-03-01T01:00:00Z'),original)),del(removed('2028-03-02T10:00:00+00:00'))),{
    modified:[{originalStart:a,start:'2028-03-01T00:05:00.1234567Z'}],deleted:[{start:'2028-03-02T10:00:00Z'}]});
});
test('нет списка или обязательного поля — не пустой список и не подстановка Start',()=>{
  assert.deepEqual(project(),{modified:null,deleted:null});
  assert.deepEqual(project(mod(),del()),{modified:[],deleted:[]});
  assert.deepEqual(project(mod()),{modified:[],deleted:null});
  for(const bad of [row(actual),row(original),row(original,actual,actual),row(original,original,actual),
    row(original,{...actual,children:[t('Value')]}),row(foreign(original),actual),foreign(row(original,actual)),t('Other')])
    assert.deepEqual(project(mod(row(original,actual),bad),del(removed(a))),{modified:null,deleted:[{start:a}]});
  for(const bad of [t('DeletedOccurrence'),t('DeletedOccurrence',[actual,actual]),foreign(removed(a)),row(actual)])
    assert.deepEqual(project(mod(),del(bad)),{modified:[],deleted:null});
});
test('только мастер и прямые однозначные контейнеры, без nil и примеси текста',()=>{
  for(const node of [foreign(master(mod())),t('CalendarItem',[field('CalendarItemType','Single'),mod()]),
    t('CalendarItem',[mod()]),master(t('Other',[mod()]))])assert.equal(read(node).modified,null);
  for(const boxes of [[del(),del()],[foreign(del()),del()],[{...del(),getAttributeNS:()=> 'true'}],[field('DeletedOccurrences','?')]])
    assert.deepEqual(project(mod(),...boxes),{modified:[],deleted:null});
});
test('только пробельные символы XML допустимы между элементами',()=>{
  const mixed={...del(removed(a)),childNodes:[{nodeType:4,textContent:'\u00a0'},removed(a)]};
  assert.deepEqual(project(field('ModifiedOccurrences','\n  '),mixed),{modified:[],deleted:null});
});
test('дубли по исходному моменту с учётом эквивалентных записей UTC',()=>{
  const same='2028-02-29T23:55:00.000+00:00';
  assert.equal(project(mod(row(original,actual),row(field('OriginalStart',same),field('Start',a)))).modified,null);
  assert.equal(project(del(removed(a),removed(same))).deleted,null);
  assert.equal(project(del(removed(a),removed('2028-02-29T23:55:00.0000001Z'))).deleted.length,2);
});
test('изменение и пропуск одного исходного момента противоречат друг другу',()=>{
  for(const [from,skip] of [[a,a],[a,'2028-02-29T23:55:00.000+00:00'],
    ['2028-02-29T23:55:00.12+00:00','2028-02-29T23:55:00.1200000Z']])
    assert.deepEqual(project(mod(row(field('OriginalStart',from),actual)),del(removed(b),removed(skip))),
      {modified:null,deleted:null});
});
test('фактическое начало, седьмой знак и неполный список не создают противоречия',()=>{
  const m=mod(row(original,actual)),near='2028-02-29T23:55:00.0000001Z';
  const modified=[{originalStart:a,start:'2028-03-01T00:05:00.1234567Z'}];
  assert.deepEqual(project(m,del(removed(b),removed(near))),{modified,deleted:[{start:modified[0].start},{start:near}]});
  assert.deepEqual(project(m,del(removed(a),t('Other'))),{modified,deleted:null});
});
test('строгие календарные даты UTC во всех трёх полях',()=>{
  for(const v of ['',a+'\n','2027-02-29T00:00:00Z','0000-01-01T00:00:00Z','2028-03-01T24:00:00Z',
    ...['','+03:00','-00:00','.12345678Z'].map(s=>a.slice(0,-1)+s)]){
    assert.equal(project(mod(row(field('OriginalStart',v),actual))).modified,null);
    assert.deepEqual(project(mod(row(original,field('Start',v))),del(removed(v))),{modified:null,deleted:null});
  }
});
test('лимит 50 отдельно, без выдачи усечённого списка за полный',()=>{
  const dates=Array.from({length:51},(_,i)=>new Date(Date.UTC(2028,0,i+1)).toISOString());
  const m=dates.map(v=>row(field('OriginalStart',v),field('Start',v))),d=dates.map(removed);
  const x=project(mod(...m),del(...d.slice(1))),y=project(mod(...m.slice(1)),del(...d));
  assert.equal(x.modified,null);assert.equal(x.deleted.length,50);
  assert.equal(y.deleted,null);assert.equal(y.modified.length,50);
});

const summary=(...boxes)=>context.RecurrenceExceptions.summary(master(...boxes));
test('текст мастера: UTC, пропуск, пустые и неизвестные списки',()=>{
  const m=mod(row(original,actual));
  assert.equal(summary(m,del(removed(b))),
    'Изменение: 2028-02-29 23:55:00 UTC → 2028-03-01 00:05:00.1234567 UTC\nПропуск: 2028-03-01 00:05:00.1234567 UTC');
  assert.equal(summary(m,del(removed(a))),'Изменения: неизвестно\nПропуски: неизвестно');
  assert.equal(summary(mod()),'Изменения: нет\nПропуски: неизвестно');
  assert.equal(summary(del()),'Изменения: неизвестно\nПропуски: нет');
});
test('текст мастера: по три строки на список, остатки отдельно',()=>{
  const dates=['01','02','03','04','05'].map(d=>`2028-01-${d}T12:00:00Z`);
  const m=mod(...dates.map(v=>row(field('OriginalStart',v),field('Start',a))));
  const skips=dates.map(v=>removed(v.replace('12:','13:')));
  const lines=['Изменение: 2028-01-01 12:00:00 UTC → 2028-02-29 23:55:00 UTC',
    'Изменение: 2028-01-02 12:00:00 UTC → 2028-02-29 23:55:00 UTC',
    'Изменение: 2028-01-03 12:00:00 UTC → 2028-02-29 23:55:00 UTC (ещё: 2)',
    'Пропуск: 2028-01-01 13:00:00 UTC','Пропуск: 2028-01-02 13:00:00 UTC','Пропуск: 2028-01-03 13:00:00 UTC'].join('\n');
  assert.equal(summary(m,del(...skips.slice(0,3))),lines);
  assert.equal(summary(m,del(...skips.slice(0,4))),lines+' (ещё: 1)');
});
test('выбор по OriginalStart за первой тройкой, а не по совпавшему Start другого слота',()=>{
  const preferred='2028-03-01T00:05:00.1234560+00:00';
  const dates=['01','02','03'].map(d=>`2028-01-${d}T12:00:00Z`);
  const rows=[...dates,b,'2028-03-01T00:05:00.123456Z'].map((v,i)=>
    row(field('OriginalStart',v),field('Start',i===0?preferred:a)));
  const m=mod(...rows),d=del(removed(a)),item=master(m,d);
  const show=value=>context.RecurrenceExceptions.summary(item,value);
  assert.equal(show(preferred),[
    'Изменение: 2028-03-01 00:05:00.123456 UTC → 2028-02-29 23:55:00 UTC',
    'Изменение: 2028-01-01 12:00:00 UTC → 2028-03-01 00:05:00.1234560 UTC',
    'Изменение: 2028-01-02 12:00:00 UTC → 2028-02-29 23:55:00 UTC (ещё: 2)',
    'Пропуск: 2028-02-29 23:55:00 UTC'].join('\n'));
  for(const value of [...dates,a,'2028-03-01T00:05:00.1234561Z','2028-02-30T00:05:00.123456Z',
    preferred.replace('+00:00','0Z'),{toString:()=>preferred}])assert.equal(show(value),summary(m,d));
  assert.equal(context.RecurrenceExceptions.summary(master(m,del(removed(preferred))),preferred),
    'Изменения: неизвестно\nПропуски: неизвестно');
  assert.equal(context.RecurrenceExceptions.summary(master(mod(...rows,row(actual)),d),preferred),
    'Изменения: неизвестно\nПропуск: 2028-02-29 23:55:00 UTC');
});

test('Развёртка: полные списки, не подменять неизвестность пустым списком',()=>{
 const dates=Array.from({length:6},(_,i)=>`2028-01-0${i+1}T12:00:00Z`);
 const skips=del(...dates.map(removed));
 let full='';const render=(...boxes)=>context.RecurrenceExceptions.summary(master(...boxes),undefined,text=>{full=text;});
 assert.match(render(skips),/ещё: 3/);
 assert.match(full,/Изменения: неизвестно/);assert.equal(full.match(/Пропуск:/g)?.length,6);
 full='';render(mod(),del());assert.equal(full,'');
 render(mod(row(field('OriginalStart',dates[0]),actual)),skips);assert.equal(full,'');
 render(del(...Array.from({length:51},()=>removed(a))));assert.equal(full,'');
});

test('Сводка серии: ошибочное окончание не подтверждает перенос, граница — 50 строк без усечения',()=>{
 const utc=i=>new Date(Date.UTC(2028,0,1+i,10)).toISOString();
 const move=(i,end)=>row(field('OriginalStart',utc(i)),field('Start',utc(i+1)),field('End',end));
 const all=Array.from({length:50},(_,i)=>move(i,utc(i+2)));
 let result=null;const show=rows=>context.RecurrenceExceptions.summary(master(mod(...rows),del()),utc(49),v=>{result=v;});
 assert.match(show(all),/ещё: 47/);assert.equal(result.match(/Изменение:/g)?.length,50);
 assert.match(result,/Пропуски: нет/);
 for(const end of ['2028-02-31T12:00:00Z',utc(50),utc(43),'']){
  result=null;const bad=all.slice(0,49).concat(move(49,end));
  assert.match(show(bad),/Изменения: неизвестно/);assert.equal(result,null);
 }
 assert.match(show(all.concat(move(50,utc(52)))),/Изменения: неизвестно/);
 assert.equal(result,null);
});
