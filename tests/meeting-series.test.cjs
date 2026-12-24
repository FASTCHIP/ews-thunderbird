/* Серии и экземпляры (P2, строка 09): чтение отдельным запросом и строгий разбор.
   Продукт: xpi/meeting-wire.js (seriesRequest/series). Сети, диска и Thunderbird нет.
   Дерево ответа строится программно (тестовая DOM-модель, а не разбор XML-текста):
   проверяется логика разбора и инварианты, а не соответствие XML-парсеру Gecko. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const ctx={URL,Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const M=ctx.MeetingWire;

/* Пространства имён берутся из реального запроса продукта, чтобы фикстура не разошлась с кодом. */
const req=M.seriesRequest('probe');
const nsx=/xmlns:s="([^"]+)"/.exec(req), nsm=/xmlns:m="([^"]+)"/.exec(req), nst=/xmlns:t="([^"]+)"/.exec(req);
const S=nsx[1], MM=nsm[1], T=nst[1];

function node(local,attrs,children,text,ns){const n={namespaceURI:ns,localName:local,children:children||[],getAttribute:k=>Object.hasOwn(attrs||{},k)?String(attrs[k]):null};
  Object.defineProperty(n,'textContent',{get:()=>text!==undefined?text:n.children.map(c=>c.textContent).join('')});return n;}
const leaf=(tag,text)=>node(tag,{},[],String(text),T);
const box=email=>node('Mailbox',{},[leaf('EmailAddress',email)],undefined,T);
const attendee=email=>node('Attendee',{},[box(email)],undefined,T);
const block=(tag,list)=>node(tag,{},list.map(attendee),undefined,T);
const parserFor=item=>({parseFromString:()=>{const msg=node('GetItemResponseMessage',{ResponseClass:'Success'},[node('ResponseCode',{},[],'NoError',MM),node('Items',{},[item],undefined,MM)],undefined,MM);
  const resp=node('GetItemResponse',{},[node('ResponseMessages',{},[msg],undefined,MM)],undefined,MM);
  return {documentElement:node('Envelope',{},[node('Body',{},[resp],undefined,S)],undefined,S)};}});

function itemOf(type,extra=[]){
  const base=[['ItemId',{Id:'i1',ChangeKey:'c1'}],['ParentFolderId',{Id:'f1'}]];
  const chartext={'Subject':'Планёрка','CalendarItemType':type,'Start':'2026-12-01T09:00:00Z','End':'2026-12-01T09:30:00Z','IsAllDayEvent':'false','IsCancelled':'false','IsMeeting':'true','UID':'uid-1'};
  const replaced=new Set(extra.map(n=>n.localName));
  const kids=base.map(([tag,attrs])=>node(tag,attrs,[],undefined,T));
  for(const [tag,text] of Object.entries(chartext))if(!replaced.has(tag))kids.push(leaf(tag,text));
  if(!replaced.has('Organizer'))kids.push(node('Organizer',{},[box('org@example.invalid')],undefined,T));
  kids.push(...extra);
  return node('CalendarItem',{},kids,undefined,T);}
const parse=item=>M.series(parserFor(item),'');
const code=f=>{try{f();}catch(e){return e.code;}return 'NO_THROW';};

/* Готовые куски расписания. */
const weekly=(inner,range)=>node('Recurrence',{},[node('WeeklyRecurrence',{},[leaf('Interval',inner.interval),leaf('DaysOfWeek',inner.days),leaf('FirstDayOfWeek',inner.first)],undefined,T),
  node(range.kind,{},range.children,undefined,T)],undefined,T);
const endDate=(start,end)=>node('EndDateRecurrence',{},[leaf('StartDate',start),leaf('EndDate',end)],undefined,T);
const numbered=(start,count)=>node('NumberedRecurrence',{},[leaf('StartDate',start),leaf('NumberOfOccurrences',String(count))],undefined,T);
const noEnd=start=>node('NoEndRecurrence',{},[leaf('StartDate',start)],undefined,T);

/* ── запрос ─────────────────────────────────────────────────────────────── */

test('SeriesRequest: GetItem с полями серии, экземпляра и шаблона; Id экранируется',()=>{
  const x=M.seriesRequest('a<&');
  a.match(x,/^<\?xml /);a.match(x,/<m:GetItem>/);a.match(x,/Id="a&lt;&amp;"/);
  for(const f of ['calendar:Recurrence','calendar:SeriesId','calendar:RecurrenceId','calendar:CalendarItemType','calendar:ModifiedOccurrences','calendar:DeletedOccurrences'])
    a.ok(x.includes(`FieldURI="${f}"`),'нет поля '+f);
  a.doesNotMatch(x,/CreateItem|UpdateItem|DeleteItem/);
});

/* ── одиночная запись, серия, экземпляр, исключение ─────────────────────── */

test('Single: без шаблона и без SeriesId, серия не подразумевается',()=>{
  const d=parse(itemOf('Single',[block('RequiredAttendees',['b@example.invalid'])]));
  a.equal(d.itemType,'Single');a.equal(d.recurrence,null);a.equal(d.seriesId,'');a.equal(d.recurrenceId,'');
  a.equal(d.folder,'f1');a.equal(d.ck,'c1');a.equal(d.subject,'Планёрка');a.equal(d.uid,'uid-1');
  a.equal(d.organizer,'org@example.invalid');a.deepEqual(JSON.parse(JSON.stringify(d.guests)),['b@example.invalid']);
  a.deepEqual(JSON.parse(JSON.stringify(d.exceptions)),{modified:0,deleted:0});
});

test('RecurringMaster: недельная серия с диапазоном по дату',()=>{
  const d=parse(itemOf('RecurringMaster',[weekly({interval:'2',days:'Monday Wednesday',first:'Sunday'}, {kind:'EndDateRecurrence',children:[leaf('StartDate','2026-12-01'),leaf('EndDate','2027-01-31')]})]));
  a.equal(d.itemType,'RecurringMaster');a.deepEqual(JSON.parse(JSON.stringify(d.recurrence)),{type:'Weekly',interval:2,days:['Monday','Wednesday'],firstDay:'Sunday',range:{kind:'date',start:'2026-12-01',end:'2027-01-31'}});
  a.equal(d.allDay,false);a.equal(d.cancelled,false);
});

test('RecurringMaster: абсолютная месячная серия с числом повторов и границами UTC',()=>{
  const d=parse(itemOf('RecurringMaster',[node('Recurrence',{},[node('AbsoluteMonthlyRecurrence',{},[leaf('Interval','1'),leaf('DayOfMonth','15')],undefined,T),numbered('2026-12-15',12)],undefined,T),
    node('StartTimeZone',{Id:'UTC'},[],undefined,T),node('EndTimeZone',{Id:'UTC'},[],undefined,T)]));
  a.deepEqual(JSON.parse(JSON.stringify(d.recurrence)),{type:'AbsoluteMonthly',interval:1,dayOfMonth:15,range:{kind:'count',start:'2026-12-15',count:12}});
  a.equal(d.startTz,'UTC');a.equal(d.endTz,'UTC');
});

test('Occurrence: ссылка на серию и момент экземпляра разбираются отдельно',()=>{
  const d=parse(itemOf('Occurrence',[node('SeriesId',{Id:'series-9'},[],undefined,T),leaf('RecurrenceId','2026-12-08T09:00:00Z')]));
  a.equal(d.itemType,'Occurrence');a.equal(d.seriesId,'series-9');a.equal(d.recurrenceId,'2026-12-08T09:00:00Z');a.equal(d.recurrence,null);
});

test('Exception: тот же экземпляр серии, но со своим временем',()=>{
  const d=parse(itemOf('Exception',[node('SeriesId',{Id:'series-9'},[],undefined,T),leaf('RecurrenceId','2026-12-15T09:00:00.000Z'),leaf('Start','2026-12-15T11:00:00Z'),leaf('End','2026-12-15T11:30:00Z')]));
  a.equal(d.itemType,'Exception');a.equal(d.seriesId,'series-9');a.equal(d.start,'2026-12-15T11:00:00Z');
});

test('Исключения серии считаются по ModifiedOccurrences и DeletedOccurrences',()=>{
  const d=parse(itemOf('RecurringMaster',[weekly({interval:'1',days:'Monday',first:'Monday'},{kind:'NoEndRecurrence',children:[leaf('StartDate','2026-12-01')]}),
    node('ModifiedOccurrences',{},[node('Occurrence',{},[node('ItemId',{Id:'o1',ChangeKey:'k1'},[],undefined,T)],undefined,T)],undefined,T),
    node('DeletedOccurrences',{},[node('DeletedOccurrence',{},[],undefined,T),node('DeletedOccurrence',{},[],undefined,T)],undefined,T)]));
  a.deepEqual(JSON.parse(JSON.stringify(d.exceptions)),{modified:1,deleted:2});
  a.deepEqual(JSON.parse(JSON.stringify(d.recurrence.range)),{kind:'none',start:'2026-12-01'});
});

/* ── противоречия идентичности: серия и экземпляр не смешиваются ─────────── */

test('Экземпляр без SeriesId отвергается',()=>{
  a.equal(code(()=>parse(itemOf('Occurrence',[leaf('RecurrenceId','2026-12-08T09:00:00Z')]))),'InvalidResponse');
});
test('Исключение без SeriesId отвергается',()=>{
  a.equal(code(()=>parse(itemOf('Exception',[leaf('RecurrenceId','2026-12-08T09:00:00Z')]))),'InvalidResponse');
});
test('Одиночная запись с SeriesId отвергается',()=>{
  a.equal(code(()=>parse(itemOf('Single',[node('SeriesId',{Id:'series-9'},[],undefined,T)]))),'InvalidResponse');
});
test('Серия без шаблона повторения отвергается',()=>{
  a.equal(code(()=>parse(itemOf('RecurringMaster',[]))),'InvalidResponse');
});
test('Шаблон повторения у не-серии отвергается',()=>{
  const rec=weekly({interval:'1',days:'Monday',first:'Monday'},{kind:'NoEndRecurrence',children:[leaf('StartDate','2026-12-01')]});
  a.equal(code(()=>parse(itemOf('Occurrence',[node('SeriesId',{Id:'s'},[],undefined,T),leaf('RecurrenceId','2026-12-08T09:00:00Z'),rec]))),'InvalidResponse');
});
test('Неизвестный тип элемента отвергается',()=>{
  a.equal(code(()=>parse(itemOf('Series'))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf(''))),'InvalidResponse');
});
test('Некорректный RecurrenceId отвергается',()=>{
  a.equal(code(()=>parse(itemOf('Occurrence',[node('SeriesId',{Id:'s'},[],undefined,T),leaf('RecurrenceId','2026-12-08')]))),'InvalidResponse');
});

/* ── строгость шаблона и диапазона ──────────────────────────────────────── */

test('Два шаблона или два диапазона в одном Recurrence отвергаются',()=>{
  const twoPatterns=node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),node('WeeklyRecurrence',{},[leaf('Interval','1'),leaf('DaysOfWeek','Monday'),leaf('FirstDayOfWeek','Monday')],undefined,T),noEnd('2026-12-01')],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[twoPatterns]))),'InvalidResponse');
  const twoRanges=node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),noEnd('2026-12-01'),numbered('2026-12-01',3)],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[twoRanges]))),'InvalidResponse');
  const noRange=node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T)],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[noRange]))),'InvalidResponse');
});

const dailyPattern=interval=>node('DailyRecurrence',{},[leaf('Interval',interval)],undefined,T);
const master=(parts,...zones)=>itemOf('RecurringMaster',[node('Recurrence',{},parts,undefined,T),...zones]);
const zone=(tag,Id)=>node(tag,{Id},[],undefined,T);

for(const [i,tag,value] of [[0,'Interval','2'],[1,'StartDate','2028-01-02']])
  test(`Два разных ${tag} в одном блоке отвергаются`,()=>{
    const parts=[dailyPattern('1'),noEnd('2028-01-01')];
    parts[i].children.push(leaf(tag,value));
    a.equal(code(()=>parse(master(parts))),'InvalidResponse');
  });

for(const [tag,entry,key] of [['ModifiedOccurrences','Occurrence','modified'],['DeletedOccurrences','DeletedOccurrence','deleted']])
  test(`${tag}: допустимы несколько записей, но не несколько списков`,()=>{
    const read=(...lists)=>parse(master([dailyPattern('1'),noEnd('2028-01-01')],...lists));
    const list=(count,ns=T)=>node(tag,{},Array.from({length:count},()=>node(entry,{},[],undefined,T)),undefined,ns);
    a.equal(read().exceptionLists[key],false);
    a.equal(read(list(1,MM)).exceptionLists[key],false);
    a.equal(read(list(0)).exceptionLists[key],true);
    a.equal(read(list(1,MM),list(2)).exceptions[key],2);
    for(const n of [1,0])a.equal(code(()=>read(list(0),list(n))),'InvalidResponse');
  });

test('Обязательные поля всех шаблонов и диапазонов: ровно один прямой скаляр t',()=>{
  const start='2028-01-01';
  const pattern=(type,fields)=>node(type+'Recurrence',{},[leaf('Interval','1'),
    ...Object.entries(fields).map(([tag,value])=>leaf(tag,value))],undefined,T);
  const relative={DaysOfWeek:'Monday',DayOfWeekIndex:'Last'};
  for(const p of [dailyPattern('1'),pattern('Weekly',{DaysOfWeek:'Monday Friday',FirstDayOfWeek:'Sunday'}),
    pattern('AbsoluteMonthly',{DayOfMonth:15}),pattern('RelativeMonthly',relative),
    pattern('AbsoluteYearly',{DayOfMonth:15,Month:'May'}),pattern('RelativeYearly',{...relative,Month:'May'})]){
    for(const range of [noEnd(start),numbered(start,3),endDate(start,'2028-02-01')]){
      const read=()=>parse(master([p,range])).recurrence;
      const expected=read();
      a.equal(expected.type,p.localName.replace('Recurrence',''));
      for(const parent of [p,range])for(const field of [...parent.children]){
        const tag=field.localName,value=field.textContent,original=parent.children;
        const foreign=node(tag,{},[],value,MM);
        const replace=(...nodes)=>{parent.children=original.flatMap(n=>n===field?nodes:[n]);};
        replace(foreign,field);
        a.deepEqual(read(),expected);
        for(const nodes of [[],[foreign],[field,leaf(tag,value)],[node(tag,{},[leaf('Value',value)],undefined,T)]]){
          replace(...nodes);
          // У годовых шаблонов EWS нет Interval. Разрешён только пропуск либо ровно 1.
          if(parent.localName.endsWith('YearlyRecurrence')&&tag==='Interval'&&nodes.length===0)a.deepEqual(read(),expected);
          else a.equal(code(read),'InvalidResponse',parent.localName+': '+tag);
        }
        parent.children=original;
      }
    }
  }
});

test('DaysOfWeek проверяется целиком, включая текст после 64-го символа',()=>{
  const read=days=>parse(itemOf('RecurringMaster',[weekly({interval:1,days,first:'Monday'},
    {kind:'NoEndRecurrence',children:[leaf('StartDate','2028-01-01')]})]));
  const prefix='Monday'.padEnd(64);
  a.equal(code(()=>read(prefix+'Freeday')),'InvalidResponse');
  a.deepEqual([...read(prefix+'Friday').recurrence.days],['Monday','Friday']);
});

test('Повтор DailyRecurrence отвергается независимо от интервала',()=>{
  for(const iv of ['2','1'])
    a.equal(code(()=>parse(master([dailyPattern('1'),dailyPattern(iv),noEnd('2028-01-01')]))),'InvalidResponse');
});
test('Повтор NoEndRecurrence отвергается независимо от даты',()=>{
  for(const start of ['2028-01-02','2028-01-01'])
    a.equal(code(()=>parse(master([dailyPattern('1'),noEnd('2028-01-01'),noEnd(start)]))),'InvalidResponse');
});
for(const tag of ['StartTimeZone','EndTimeZone'])test(`Повтор ${tag} отвергается независимо от Id`,()=>{
  for(const id of ['W. Europe Standard Time','UTC'])
    a.equal(code(()=>parse(master([dailyPattern('1'),noEnd('2028-01-01')],zone(tag,'UTC'),zone(tag,id)))),'InvalidResponse');
});
test('Одноимённые узлы чужого пространства имён не учитываются',()=>{
  const foreign=tag=>node(tag,{},[],undefined,MM);
  const d=parse(master([foreign('DailyRecurrence'),dailyPattern('1'),foreign('NoEndRecurrence'),noEnd('2028-01-01')],
    foreign('StartTimeZone'),zone('StartTimeZone','UTC'),foreign('EndTimeZone')));
  a.equal(d.recurrence.interval,1);a.equal(d.recurrence.range.start,'2028-01-01');
  a.equal(d.startTz,'UTC');a.equal(d.endTz,'');
});

test('Интервал и день месяца проверяются по границам',()=>{
  const daily=iv=>node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval',iv)],undefined,T),noEnd('2026-12-01')],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[daily('0')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[daily('1000')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[daily('1.5')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[daily('')]))),'InvalidResponse');
  a.equal(parse(itemOf('RecurringMaster',[daily('999')])).recurrence.interval,999);
  const monthly=dm=>node('Recurrence',{},[node('AbsoluteMonthlyRecurrence',{},[leaf('Interval','1'),leaf('DayOfMonth',dm)],undefined,T),noEnd('2026-12-01')],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[monthly('0')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[monthly('32')]))),'InvalidResponse');
  a.equal(parse(itemOf('RecurringMaster',[monthly('31')])).recurrence.dayOfMonth,31);
});

test('Недельный шаблон требует известных дней без повторов и первый день недели',()=>{
  const w=(days,first)=>node('Recurrence',{},[node('WeeklyRecurrence',{},[leaf('Interval','1'),leaf('DaysOfWeek',days),leaf('FirstDayOfWeek',first)],undefined,T),noEnd('2026-12-01')],undefined,T);
  const noFirst=node('Recurrence',{},[node('WeeklyRecurrence',{},[leaf('Interval','1'),leaf('DaysOfWeek','Monday')],undefined,T),noEnd('2026-12-01')],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[noFirst]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[w('Monday Monday','Monday')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[w('','Monday')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[w('Monday','Freeday')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[w('Monday','')]))),'InvalidResponse');
  a.deepEqual(JSON.parse(JSON.stringify(parse(itemOf('RecurringMaster',[w('Monday Friday','Monday')])).recurrence.days)),['Monday','Friday']);
});

test('Относительные шаблоны: ровно один день, индекс из набора, месяц из набора',()=>{
  const rel=(tag,days,idx,month)=>node('Recurrence',{},[node(tag,{},[leaf('Interval','1'),leaf('DaysOfWeek',days),leaf('DayOfWeekIndex',idx),...(month?[leaf('Month',month)]:[])],undefined,T),noEnd('2026-12-01')],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[rel('RelativeMonthlyRecurrence','Monday Tuesday','First')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[rel('RelativeMonthlyRecurrence','Monday','Fifth')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[rel('RelativeYearlyRecurrence','Monday','Last','Smarch')]))),'InvalidResponse');
  const d=parse(itemOf('RecurringMaster',[rel('RelativeYearlyRecurrence','Thursday','Last','November')]));
  a.deepEqual(JSON.parse(JSON.stringify(d.recurrence)),{type:'RelativeYearly',interval:1,days:['Thursday'],index:'Last',month:'November',range:{kind:'none',start:'2026-12-01'}});
});

test('Диапазон: дата не раньше начала, число повторов в границах, дата обязана существовать',()=>{
  const endDateRange=(s,e)=>node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),endDate(s,e)],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[endDateRange('2026-12-01','2026-11-30')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[endDateRange('2026-12-01','2026-02-30')]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[endDateRange('2026-12-01','01.02.2027')]))),'InvalidResponse');
  a.equal(parse(itemOf('RecurringMaster',[endDateRange('2026-12-01','2026-12-01')])).recurrence.range.end,'2026-12-01');
  const cnt=n=>node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),numbered('2026-12-01',n)],undefined,T);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[cnt(0)]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('RecurringMaster',[cnt(1000)]))),'InvalidResponse');
  a.equal(parse(itemOf('RecurringMaster',[cnt(2)])).recurrence.range.count,2);
});

test('Адресаты и комнаты разделены, повторы не удваиваются',()=>{
  const d=parse(itemOf('Single',[block('RequiredAttendees',['b@example.invalid','B@example.invalid']),block('OptionalAttendees',['c@example.invalid']),block('Resources',['room@example.invalid'])]));
  a.deepEqual(JSON.parse(JSON.stringify(d.guests)),['b@example.invalid','c@example.invalid','room@example.invalid']);
  a.deepEqual(JSON.parse(JSON.stringify(d.resources)),['room@example.invalid']);
});

/* ── доработка по ревью s29 ─────────────────────────────────────────────── */

test('Экземпляр без RecurrenceId и одиночная запись с RecurrenceId отвергаются',()=>{
  a.equal(code(()=>parse(itemOf('Occurrence',[node('SeriesId',{Id:'s'},[],undefined,T)]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('Exception',[node('SeriesId',{Id:'s'},[],undefined,T)]))),'InvalidResponse');
  a.equal(code(()=>parse(itemOf('Single',[leaf('RecurrenceId','2026-12-08T09:00:00Z')]))),'InvalidResponse');
  const rec=weekly({interval:'1',days:'Monday',first:'Monday'},{kind:'NoEndRecurrence',children:[leaf('StartDate','2026-12-01')]});
  a.equal(code(()=>parse(itemOf('RecurringMaster',[rec,leaf('RecurrenceId','2026-12-01T09:00:00Z')]))),'InvalidResponse');
});

test('Верхняя граница числа повторов 999 допустима, 1000 — нет',()=>{
  const cnt=n=>node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),numbered('2026-12-01',n)],undefined,T);
  a.equal(parse(itemOf('RecurringMaster',[cnt(999)])).recurrence.range.count,999);
  a.equal(code(()=>parse(itemOf('RecurringMaster',[cnt(1000)]))),'InvalidResponse');
});

test('allDay и cancelled читаются как true, чужой RoutingType организатора не даёт адреса',()=>{
  const d=parse(itemOf('Single',[leaf('IsAllDayEvent','true'),leaf('IsCancelled','true'),
    node('Organizer',{},[node('Mailbox',{},[leaf('RoutingType','EX'),leaf('EmailAddress','org@example.invalid')],undefined,T)],undefined,T)]));
  a.equal(d.allDay,true);a.equal(d.cancelled,true);a.equal(d.organizer,'');
  const ok=parse(itemOf('Single',[]));
  a.equal(ok.organizer,'org@example.invalid');
});