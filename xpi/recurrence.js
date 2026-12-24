/* Повторяющиеся серии: календарное развёртывание и местное время → UTC.
   Чистые вычисления без сети, DOM, профиля и состояния. Календарная арифметика
   ведётся в UTC-полночь, чтобы результат не зависел от зоны машины; местное
   настенное время переводится в момент только явной функцией localToUtc,
   которая сообщает о повторяющемся или несуществующем часе, а не выбирает молча. */
var Recurrence = (() => {
  'use strict';
  const fail = code => { const e = new Error(code); e.code = code; throw e; };
  const DAY = 86400000;
  const weekdays = Object.freeze(['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']);
  const indexes = Object.freeze(['First','Second','Third','Fourth','Last']);
  const months = Object.freeze(['January','February','March','April','May','June','July','August','September','October','November','December']);
  const types = Object.freeze(['Daily','Weekly','AbsoluteMonthly','RelativeMonthly','AbsoluteYearly','RelativeYearly']);
  const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const civil = v => { if(!isDate(v)) fail('InvalidRange'); const [y,m,d] = v.split('-').map(Number);
    const t = Date.UTC(y, m - 1, d); if(new Date(t).toISOString().slice(0,10) !== v) fail('InvalidRange'); return t; };
  const iso = t => new Date(t).toISOString().slice(0,10);
  const weekDay = t => new Date(t).getUTCDay();
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }  // m: 1..12
  function nth(y, m, day, index) {  // index-й день недели месяца; null, если такого нет
    const first = weekDay(Date.UTC(y, m - 1, 1));
    const offset = (day - first + 7) % 7;
    const nthOf = n => 1 + offset + 7 * (n - 1);
    const lastOf = daysInMonth(y, m) - ((weekDay(Date.UTC(y, m - 1, daysInMonth(y, m))) - day + 7) % 7);
    const dayOf = index === 'Last' ? lastOf : nthOf(indexes.indexOf(index) + 1);
    return dayOf >= 1 && dayOf <= daysInMonth(y, m) ? dayOf : null;
  }
  function check(pattern) {
    if(!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) fail('InvalidPattern');
    if(!types.includes(pattern.type)) fail('InvalidPattern');
    const n = pattern.interval;
    if(!Number.isInteger(n) || n < 1 || n > 999) fail('InvalidPattern');
    const r = pattern.range;
    if(!r || typeof r !== 'object' || !['none','date','count'].includes(r.kind)) fail('InvalidPattern');
    civil(r.start);
    if(r.kind === 'date' && (civil(r.end) < civil(r.start))) fail('InvalidPattern');
    if(r.kind === 'count' && (!Number.isInteger(r.count) || r.count < 1 || r.count > 999)) fail('InvalidPattern');
    if(pattern.type === 'Weekly') {
      if(!Array.isArray(pattern.days) || !pattern.days.length || pattern.days.length > 7 || new Set(pattern.days).size !== pattern.days.length || pattern.days.some(d => !weekdays.includes(d)) || !weekdays.includes(pattern.firstDay)) fail('InvalidPattern');
    } else if(pattern.type === 'RelativeMonthly' || pattern.type === 'RelativeYearly') {
      if(!Array.isArray(pattern.days) || pattern.days.length !== 1 || !weekdays.includes(pattern.days[0]) || !indexes.includes(pattern.index)) fail('InvalidPattern');
    }
    if(pattern.type === 'AbsoluteMonthly' || pattern.type === 'AbsoluteYearly') {
      if(!Number.isInteger(pattern.dayOfMonth) || pattern.dayOfMonth < 1 || pattern.dayOfMonth > 31) fail('InvalidPattern');
    }
    if(pattern.type === 'AbsoluteYearly' || pattern.type === 'RelativeYearly') {
      if(!months.includes(pattern.month)) fail('InvalidPattern');
      /* 30/31 февраля не существует ни в одном году: такой шаблон не даст ни одного экземпляра,
         поэтому он отвергается, а не превращается в бесконечный перебор. */
      if(pattern.type === 'AbsoluteYearly' && pattern.dayOfMonth > daysInMonth(2000, months.indexOf(pattern.month) + 1)) fail('InvalidPattern');
    }
    return r;
  }
  function build(pattern) {
    const r = check(pattern), {type,interval} = pattern;
    if(type.endsWith('Yearly')&&interval!==1) fail('InvalidPattern');
    const tag = (name, value) => `<t:${name}>${value}</t:${name}>`;
    let rule = tag('Interval', interval);
    if(type === 'Weekly') {
      if(pattern.days.includes(undefined)) fail('InvalidPattern');
      // Имя элемента EWS совпадает с тем, которое читает MeetingWire.
      rule += tag('DaysOfWeek', pattern.days.join(' ')) + tag('FirstDayOfWeek', pattern.firstDay);
    } else if(type === 'AbsoluteMonthly') rule += tag('DayOfMonth', pattern.dayOfMonth);
    else if(type==='AbsoluteYearly')rule=tag('DayOfMonth',pattern.dayOfMonth)+tag('Month',pattern.month);
    else if(type==='RelativeMonthly'||type==='RelativeYearly'){
      rule=(type==='RelativeMonthly'?rule:'')+tag('DaysOfWeek',pattern.days[0])+tag('DayOfWeekIndex',pattern.index);
      if(type==='RelativeYearly')rule+=tag('Month',pattern.month);
    }
    const start = tag('StartDate', r.start);
    const bounds = r.kind === 'none' ? tag('NoEndRecurrence', start) : r.kind === 'count'
      ? tag('NumberedRecurrence', start + tag('NumberOfOccurrences', r.count))
      : tag('EndDateRecurrence', start + tag('EndDate', r.end));
    return tag('Recurrence', tag(type + 'Recurrence', rule) + bounds);
  }
  /* Развёртывание серии по календарным датам. index — номер экземпляра во всей серии,
     начиная с 1; пропущенный календарём месяц/год (31-е, 29 февраля) номер не занимает. */
  function expand(pattern, from, to) {
    const r = check(pattern), start = civil(r.start), end = r.kind === 'date' ? civil(r.end) : Infinity;
    if(!isDate(from) || !isDate(to)) fail('InvalidRange');
    const lo = civil(from), hi = civil(to); if(lo > hi) fail('InvalidRange');
    const limit = r.kind === 'count' ? r.count : Infinity;
    const out = []; let produced = 0, guard = 0;
    const emit = date => {
      if(guard++ > 200000) fail('TooMany');
      if(date < start) return true;
      if(date > end) return false;
      produced++;
      if(limit !== Infinity && produced > limit) return false;
      if(date >= lo && date <= hi) { if(out.length >= 10000) fail('TooMany'); out.push({date: iso(date), index: produced}); }
      if(limit !== Infinity && produced === limit) return false;
      return date <= hi;
    };
    const d = new Date(start), y0 = d.getUTCFullYear(), m0 = d.getUTCMonth() + 1;
    if(pattern.type === 'Daily') {
      for(let k = 0; ; k++) { if(!emit(start + k * pattern.interval * DAY)) break; }
    } else if(pattern.type === 'Weekly') {
      const first = weekdays.indexOf(pattern.firstDay);
      const anchor = start - ((weekDay(start) - first + 7) % 7) * DAY;  // начало недели start
      const order = pattern.days.map(n => (weekdays.indexOf(n) - first + 7) % 7).sort((a,b) => a - b);
      let done = false;
      for(let w = 0; !done; w++) {
        for(const off of order) { if(!emit(anchor + (w * pattern.interval * 7 + off) * DAY)) { done = true; break; } }
      }
    } else if(pattern.type === 'AbsoluteMonthly' || pattern.type === 'RelativeMonthly') {
      for(let k = 0; ; k++) {
        const t = Date.UTC(y0, m0 - 1 + k * pattern.interval, 1), y = new Date(t).getUTCFullYear(), m = new Date(t).getUTCMonth() + 1;
        /* Месяц целиком за окном или за концом серии дальше не даст ни одной даты — конец перебора,
           иначе шаблон без существующих дат (31-е при шаге 12 месяцев) перебирался бы бесконечно. */
        if(t > hi || t > end) break;
        if(k > 200000) fail('TooMany');
        let day = pattern.dayOfMonth;
        if(pattern.type === 'RelativeMonthly') day = nth(y, m, weekdays.indexOf(pattern.days[0]), pattern.index);
        if(day === null || day > daysInMonth(y, m)) continue;  // месяц без такой даты пропускается
        if(!emit(Date.UTC(y, m - 1, day))) break;
      }
    } else {
      const mo = months.indexOf(pattern.month) + 1;
      for(let k = 0; ; k++) {
        const y = y0 + k * pattern.interval, t = Date.UTC(y, mo - 1, 1);
        if(t > hi || t > end) break;
        if(k > 200000) fail('TooMany');
        let day = pattern.dayOfMonth;
        if(pattern.type === 'RelativeYearly') day = nth(y, mo, weekdays.indexOf(pattern.days[0]), pattern.index);
        if(day === null || day > daysInMonth(y, mo)) continue;  // 29 февраля в невисокосный год пропускается
        if(!emit(Date.UTC(y, mo - 1, day))) break;
      }
    }
    return out;
  }
  /* Первые даты по шаблону без серверных исключений. Ограничиваем число
     экземпляров внутри expand, а включительную дату конца задаём окном. */
  function nextDates(pattern, limit = 3) {
    if(!Number.isInteger(limit) || limit < 1 || limit > 10) fail('InvalidLimit');
    const r = check(pattern);
    if(pattern.type.endsWith('Yearly')&&pattern.interval!==1) fail('InvalidPattern');
    if(pattern.type === 'Weekly' && pattern.days.includes(undefined)) fail('InvalidPattern');
    const count = r.kind === 'count' ? Math.min(limit, r.count) : limit;
    const range = {kind:'count', start:r.start, count};
    return expand({...pattern, range}, r.start, r.kind === 'date' ? r.end : '9999-12-31');
  }
  /* Местное настенное время в зоне zoneId → момент UTC. zones — словарь Windows-имя → IANA
     (по умолчанию EwsZones из zones.js). Повторяющийся час даёт два кандидата: возвращается
     более ранний с ambiguous=true; несуществующий час — ошибка InvalidLocalTime. */
  function localToUtc(date, time, zoneId, zones) {
    if(!isDate(date) || typeof time !== 'string' || !/^\d{2}:\d{2}:\d{2}$/.test(time)) fail('InvalidLocalTime');
    const [y, m, d] = date.split('-').map(Number), [h, mi, s] = time.split(':').map(Number);
    if(h > 23 || mi > 59 || s > 59) fail('InvalidLocalTime');
    try { civil(date); } catch { fail('InvalidLocalTime'); }
    const zone = zoneId === 'UTC' ? 'UTC' : (zones || (typeof EwsZones !== 'undefined' ? EwsZones : null))?.[zoneId];
    if(typeof zone !== 'string' || !zone) fail('UnsupportedZone');
    let fmt; try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch { fail('UnsupportedZone'); }
    const wall = t => { const o = {}; for(const p of fmt.formatToParts(new Date(t))) if(p.type !== 'literal') o[p.type] = p.value; return o; };
    const same = (o, t) => { const p = wall(t); return +p.year === y && +p.month === m && +p.day === d && +p.hour === h && +p.minute === mi && +p.second === s; };
    const offsetAt = t => { const p = wall(t); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t; };
    const target = Date.UTC(y, m - 1, d, h, mi, s), offsets = [...new Set([offsetAt(target - DAY), offsetAt(target + DAY)])];
    const hits = offsets.map(o => target - o).filter(t => same(null, t) && offsetAt(t) === target - t).sort((a, b) => a - b);
    if(!hits.length) fail('InvalidLocalTime');
    return { iso: new Date(hits[0]).toISOString(), ambiguous: hits.length > 1 };
  }
  /* Обратный перевод: момент UTC → местные дата и время в зоне (для показа и для сверки
     времени серии, которое Exchange хранит в UTC, а шаблон задаёт в зоне StartTimeZone). */
  function utcToWall(instant, zoneId, zones) {
    if(typeof instant !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(instant) || !Number.isFinite(Date.parse(instant))) fail('InvalidInstant');
    const zone = zoneId === 'UTC' ? 'UTC' : (zones || (typeof EwsZones !== 'undefined' ? EwsZones : null))?.[zoneId];
    if(typeof zone !== 'string' || !zone) fail('UnsupportedZone');
    let fmt; try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch { fail('UnsupportedZone'); }
    const p = {}; for(const x of fmt.formatToParts(new Date(Date.parse(instant)))) if(x.type !== 'literal') p[x.type] = x.value;
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
  }
  /* Моменты экземпляров серии: даты из expand + местное время начала мастера в его зоне.
     Для события «весь день» начало — UTC-полночь календарной даты, как в остальном продукте.
     Повторяющийся местный час помечается ambiguous, выбор остаётся за вызывающим кодом. */
  function seriesSlots(pattern, master, from, to, zones) {
    if(!master || typeof master !== 'object' || typeof master.start !== 'string' || typeof master.end !== 'string') fail('InvalidInstant');
    const ms = Date.parse(master.start), me = Date.parse(master.end);
    if(!Number.isFinite(ms) || !Number.isFinite(me) || me <= ms) fail('InvalidInstant');
    const zoneId = master.startTz || 'UTC', wall = utcToWall(master.start, zoneId, zones);
    /* Событие «весь день» сервер и продукт хранят как UTC-полночь календарной даты, поэтому
       обратный перевод даёт ту же полночь; отдельная ветка не нужна и не проверялась бы иначе. */
    return expand(pattern, from, to).map(o => {
      const t = localToUtc(o.date, wall.time, zoneId, zones);
      return { date:o.date, index:o.index, start:t.iso, end:new Date(Date.parse(t.iso) + (me - ms)).toISOString(), ambiguous:t.ambiguous };
    });
  }
  return { check, build, expand, nextDates, localToUtc, utcToWall, seriesSlots };
})();