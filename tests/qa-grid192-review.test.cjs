'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const read = name => readFileSync(`xpi/${name}`, 'utf8');
const html = read('meetings.html'), meetings = read('meetings.js');
const organizer = read('organizer-ui.js'), wire = read('planner-wire.js');
const owner = 'owner@example.invalid', guest = 'guest@example.invalid', room = 'room@example.invalid';
const start = '2030-07-01T13:00:00.000Z', end = '2030-07-01T14:00:00.000Z';
const token = 'synthetic-preview', reason = 'Изменились планы';
const plain = value => JSON.parse(JSON.stringify(value));
function replaceOnce(source, from, to) {
 assert.equal(source.split(from).length, 2, `Нет уникальной точки подмены: ${from}`);
 return source.replace(from, to);
}
function run(ctx, name, source = read(name)) {
 return vm.runInContext(source, ctx, {filename: `xpi/${name}`});
}

// Подмножество DOM для реальной разметки формы и её обработчиков.
function dom() {
 const missing = new Set(), statusWrites = [], summaryWrites = [], focusMoves = [];
 let body, active;
 const walk = function*(el) { yield el; for (const n of el.children) yield* walk(n); };
 class Element {
  constructor(tag, attrs = {}) {
   Object.assign(this, {tag, tagName:tag.toUpperCase(), attrs, id:attrs.id, value:attrs.value ?? '',
    dataset:{}, children:[], events:new Map(), text:'', classList:{toggle(){}}});
   for (const prop of ['hidden','checked','open','disabled']) this[prop] = Object.hasOwn(attrs, prop);
  }
  get disabled() { return this.locked; }
  set disabled(value) { this.locked = value; if (value && active === this) active = body; }
  get isConnected() { return this === body || !!this.parentElement?.isConnected; }
  get textContent() { return this.text + this.children.map(n => n.textContent).join(''); }
  set textContent(value) {
   this.replaceChildren(); this.text = String(value);
   if (this.id === 'status') statusWrites.push(this.text);
   if (this.id === 'reviewText') summaryWrites.push(this.text);
  }
  get selectedOptions() { return this.children.filter(n => n.tag === 'option' && n.value === this.value); }
  get elements() { return this.querySelectorAll('input,select,textarea,button'); }
  append(...nodes) { for (const n of nodes) { n.remove(); n.parentElement = this; this.children.push(n); } }
  remove() { if (this.parentElement) { const list = this.parentElement.children; list.splice(list.indexOf(this),1); this.parentElement = null; } }
  replaceChildren(...nodes) { for (const n of [...this.children]) n.remove(); this.text = ''; this.append(...nodes); }
  contains(n) { return [...walk(this)].includes(n); }
  matches(selector) {
   if (selector === ':disabled') return this.disabled;
   if (selector.startsWith('#')) return this.id === selector.slice(1);
   const [, tag, data] = /^([\w-]*)(?:\[data-([\w-]+)\])?$/.exec(selector);
   return (!tag || this.tag === tag) && (!data || Object.hasOwn(this.dataset, data));
  }
  querySelectorAll(terms) { return [...walk(this)].slice(1).filter(n => terms.split(',').some(s => n.matches(s))); }
  querySelector(term) { return this.querySelectorAll(term)[0] ?? null; }
  closest(term) { for (let n = this; n; n = n.parentElement) if (n.matches(term)) return n; return null; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k,v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  reportValidity() { return this.disabled || !Object.hasOwn(this.attrs,'required') || !!this.value; }
  focus() { active = this; focusMoves.push(this.id); }
  scrollIntoView() {}
  addEventListener(type, fn) { if (!this.events.has(type)) this.events.set(type, []); this.events.get(type).push(fn); }
  async fire(type) {
   const event = {type, target:this, preventDefault(){ this.defaultPrevented = true; }};
   for (const fn of capture.events.get(type) ?? []) fn(event);
   await Promise.all([...(this.events.get(type) ?? []).map(fn => fn(event)), this['on'+type]?.(event)]);
  }
 }
 const root = new Element('root'), capture = new Element('document'), stack = [root];
 for (const part of html.match(/<[^>]+>|[^<]+/g)) {
  if (part.startsWith('<!')) continue;
  if (part.startsWith('</')) { assert.equal(stack.pop().tag, part.slice(2,-1)); continue; }
  const tag = /^<([\w-]+)/.exec(part)?.[1];
  if (!tag) { stack.at(-1).text += part; continue; }
  const attrs = Object.fromEntries([...part.slice(tag.length+1,-1).matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
   .map(([,k,v]) => [k,v ?? '']));
  const n = new Element(tag, attrs);
  stack.at(-1).append(n);
  if (!/^(meta|link|input|br|hr|img)$/.test(tag)) stack.push(n);
 }
 assert.deepEqual(stack, [root]);
 body = [...walk(root)].find(n => n.tag === 'body'); active = body;
 for (const n of body.querySelectorAll('select')) n.value = (n.children.find(o => Object.hasOwn(o.attrs,'selected')) ?? n.children[0])?.value ?? '';
 const $ = id => missing.has(id) ? null : [...walk(body)].find(n => n.id === id) ?? null;
 const document = {body, get activeElement(){return active;}, getElementById:$, createElement:tag => new Element(tag),
  addEventListener:(...args) => capture.addEventListener(...args),
  querySelectorAll:terms => terms.startsWith('#controls ') ? $('controls')?.querySelectorAll(terms.replaceAll('#controls ','')) ?? [] : body.querySelectorAll(terms)};
 return {$, document, missing, statusWrites, summaryWrites, focusMoves};
}

async function page({meetingSource = meetings, organizerSource = organizer} = {}) {
 const h = dom(), {$} = h, calls = [];
 class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : ['2030-06-01T12:00:00Z'])); }
  static now() { return Date.parse('2030-06-01T12:00:00Z'); }
 }
 const detail = {id:'item', stamp:'ck', subject:'Синтетическая встреча', owner, start, end,
  location:'', att:[], complete:true, canCancel:true, canChange:true};
 const api = {
  inspect:async () => ({calendars:[{key:owner,mail:owner}]}),
  orgList:async () => ({items:[{id:detail.id, title:detail.subject, start}], pending:[]}),
  occPending:async () => [], orgInspect:async () => ({...detail}),
  meetCreate:async (key,v) => { calls.push(['meetCreate',key,plain(v)]); return {...v,owner:key,token,kind:'create'}; },
  meetConfirm:async (...args) => { calls.push(['meetConfirm',...args]); return {accepted:false}; }
 };
 const ctx = vm.createContext({document:h.document, browser:{ewsReader:api}, Date:Clock, location:{hash:''},
  FileReader:class { readAsDataURL() { this.result = 'data:text/plain;base64,YQ=='; this.onload(); } }});
 run(ctx,'roster-ui.js'); run(ctx,'planner-ui.js');
 // Только тестовый шов: reset() меняет и поколение, и active, поэтому изолируем факторы.
 run(ctx,'organizer-ui.js',replaceOnce(organizerSource,' return {bind,reset,list,open,review:reviewOrg,isAction,finish,unsavedEdit};',
  ' globalThis.bumpGeneration=()=>{openGeneration++;};\n globalThis.replaceActive=()=>{active={...active};};\n return {bind,reset,list,open,review:reviewOrg,isAction,finish,unsavedEdit};'));
 run(ctx,'meetings.js',meetingSource);
 await new Promise(resolve => setImmediate(resolve));
 assert.equal($('owner').value,owner);
 assert.equal($('newForm').hidden,false);
 assert.equal($('status').textContent,'');
 $('subject').value = 'Встреча для VM';
 const evalPage = source => vm.runInContext(source,ctx);
 const click = id => $(id).fire('click');
 return {...h, api, ctx, detail, calls, evalPage, click, submit:() => $('newForm').fire('submit')};
}

async function checkBack(absent, meetingSource) {
 const h = await page({meetingSource}), {$} = h, send = $('send'), back = $('cancel');
 assert.match(back.textContent,/Назад, не отправлять/);
 for (const [form,prefix] of [['newForm','out'],['personalForm','p']]) {
  const picker = $(prefix+'AttachPick'), hidden = $(form).hidden;
  $(form).hidden = false;
  picker.files = [{name:prefix+'.txt',size:1,type:'text/plain'}];
  await picker.fire('change');
  $(form).hidden = hidden;
 }
 h.ctx.review({kind:'occCancel', token, owner, old:h.detail, subject:h.detail.subject, date:'2030-07-01', index:1, notify:false});
 h.evalPage('occurrenceOpener=$("occCancelPreview"); meetingAttachments.suspend(); personalAttachments.suspend();');
 assert.equal(h.evalPage('pending.token'),token);
 assert.equal($('review').hidden,false);
 assert.equal($('controls').hidden,true);
 const order = [];
 for (const [name,prefix] of [['meetingAttachments','out'],['personalAttachments','p']]) {
  const attachments = h.evalPage(name), resume = attachments.resume;
  assert.equal($(prefix+'AttachList').children.length,0);
  assert.equal($(prefix+'AttachStatus').textContent,'');
  attachments.resume = function() {
   order.push([name,h.evalPage('pending'),h.evalPage('occurrenceOpener'),$('review')?.hidden,$('controls')?.hidden]);
   return resume.call(this);
  };
 }
 const setWriteButton = h.ctx.setWriteButton;
 h.ctx.setWriteButton = button => {
  order.push(['setWriteButton',button,...['out','p'].map(p => $(p+'AttachList').children.length)]);
  return setWriteButton(button);
 };
 for (const id of absent) { h.missing.add(id); assert.equal($(id),null); }
 assert.doesNotThrow(() => back.onclick(), 'Назад не бросает без панели');
 const panels = [absent.includes('review') ? undefined : true, absent.includes('controls') ? undefined : false];
 assert.deepEqual(order,[['meetingAttachments',null,null,...panels],['personalAttachments',null,null,...panels],['setWriteButton',send,1,1]]);
 assert.equal(h.evalPage('pending'),null);
 assert.equal(h.evalPage('occurrenceOpener'),null);
 assert.equal($('review')?.hidden,panels[0]);
 assert.equal($('controls')?.hidden,panels[1]);
 assert.equal(send.disabled,false);
 assert.equal(h.document.activeElement,$('occCancelPreview'));
 assert.equal($('occMessage').textContent,'Ничего не отправлено.');
 for (const prefix of ['out','p']) {
  assert.equal($(prefix+'AttachStatus').textContent,'Выбрано файлов: 1.');
  assert.equal($(prefix+'AttachList').children[0].children[0].textContent,prefix+'.txt');
 }
 await send.onclick();
 assert.deepEqual(h.calls,[]);
}
const absentPanels = [[],['review'],['controls'],['review','controls']];
for (const absent of absentPanels) test(`Назад: ${absent.length ? 'нет '+absent.join(', ') : 'штатная разметка'}, порядок сброса`, () => checkBack(absent));

const staleCases = {
 'ящик':h => { h.$('owner').value = 'other@example.invalid'; },
 'поколение':h => h.ctx.bumpGeneration(),
 'active':h => h.ctx.replaceActive() // Те же поля, другая ссылка.
};
async function cancelPreview(change, organizerSource, atEntry = false) {
 const h = await page({organizerSource}), {$} = h;
 await h.click('tabOrg');
 $('orgEvent').value = h.detail.id;
 await h.click('orgLoad');
 $('orgReason').value = reason;
 let release;
 const answer = new Promise(resolve => { release = resolve; });
 const requests = [], reviewed = [], headingLocks = [];
 const heading = $('reviewHeading');
 if (heading) {
  const focus = heading.focus.bind(heading);
  heading.focus = () => { headingLocks.push([h.evalPage('busy'),$('send').disabled]); focus(); };
 }
 h.api.orgPreview = (...args) => {
  requests.push(plain(args));
  if (atEntry) change(h);
  return answer;
 };
 const review = h.ctx.review;
 h.ctx.review = (...args) => { reviewed.push(args[0].token); return review(...args); };
 const action = $('orgCancel').onclick();
 const statusMark = h.statusWrites.length, summaryMark = h.summaryWrites.length;
 const focusMark = h.focusMoves.length, before = h.document.activeElement, text = $('status').textContent;
 try {
  assert.deepEqual(requests,[[owner,'item','ck','cancel',{reason},{}]]);
  assert.equal(h.evalPage('pending'),null);
  assert.equal($('review').hidden,true);
  assert.deepEqual(reviewed,[]);
  if (!atEntry) change?.(h);
 } finally {
  release({kind:'cancel', owner, token, reason, old:h.detail, recipients:[guest], resources:[]});
  await action;
 }
 const state = {reviewed, token:h.evalPage('pending?.token ?? null'), hidden:$('review').hidden,
  controls:$('controls').hidden, summary:h.summaryWrites.slice(summaryMark),
  status:h.statusWrites.slice(statusMark), focus:h.focusMoves.slice(focusMark)};
 return {h,state,before,text,headingLocks};
}
async function checkStale(change, organizerSource, atEntry) {
 const {h,state,before,text} = await cancelPreview(change,organizerSource,atEntry);
 assert.deepEqual(state,{reviewed:[],token:null,hidden:true,controls:false,summary:[],status:[],focus:[]},
  'Устаревший ответ не публикуется');
 assert.equal(h.document.activeElement,before);
 assert.equal(h.$('status').textContent,text);
 await h.$('send').onclick();
 assert.deepEqual(h.calls,[]);
}
for (const [axis,change] of Object.entries(staleCases)) {
 test(`Предпросмотр: «${axis}» меняется отдельно во время ожидания`, () => checkStale(change));
 test(`Предпросмотр: «${axis}» меняется отдельно уже при входе в API`, () => checkStale(change,organizer,true));
}
test('Предпросмотр: отдельный сброс сводки во время ожидания отзывает отмену', () =>
 checkStale(h => h.ctx.resetReview()));
test('Предпросмотр: поздняя отмена не подменяет новую сводку во время ожидания', async () => {
 let newer, summary, status, active;
 const {h,state} = await cancelPreview(page => {
  newer = {kind:'cancel',owner,token:'newer-preview',reason:'Новая причина',old:page.detail,recipients:[guest],resources:[]};
  page.ctx.review(newer);
  assert.equal(page.evalPage('pending'),newer);
  summary = page.$('reviewText').textContent;
  assert.match(summary,/Причина: Новая причина/);
  status = page.$('status').textContent;
  assert.ok(status.includes(summary));
  active = page.document.activeElement;
 });
 assert.deepEqual(state,{reviewed:['newer-preview'],token:'newer-preview',hidden:false,controls:true,
  summary:[summary],status:[status],focus:[]});
 assert.equal(h.evalPage('pending'),newer);
 assert.equal(h.$('reviewText').textContent,summary);
 assert.equal(h.$('status').textContent,status);
 assert.equal(h.document.activeElement,active);
 await h.click('cancel');
 assert.equal(h.evalPage('pending'),null);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();
 assert.deepEqual(h.calls,[]);
});
test('Предпросмотр: актуальная отмена фокусирует заголовок ровно один раз после разблокировки', async () => {
 const {h,state,headingLocks} = await cancelPreview();
 const summary = h.$('reviewText').textContent;
 assert.match(summary,/^Отмена встречи для всех участников\n/);
 assert.match(summary,/Причина: Изменились планы/);
 assert.deepEqual(state,{reviewed:[token],token,hidden:false,controls:true,summary:[summary],
  status:['Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.\n'+summary],focus:['reviewHeading']});
 assert.deepEqual(headingLocks,[[false,false]]);
 assert.equal(h.document.activeElement,h.$('reviewHeading'));
 assert.deepEqual(h.calls,[]);
});

function loadWire(source = wire) {
 const ctx = vm.createContext({});
 for (const name of ['core.js','meeting-wire.js','meeting-controller.js']) run(ctx,name);
 run(ctx,'planner-wire.js',source);
 return ctx;
}
const golden = JSON.parse(readFileSync('tests/golden/wire-golden.json','utf8')).cases.find(c => c.id === 'planner.availabilityRequest');
function checkOptIn(P) {
 assert.equal(golden.xml.split('<t:RequestedView>MergedOnly</t:RequestedView>').length,2);
 const expected = golden.xml.replace('<t:RequestedView>MergedOnly</t:RequestedView>', '<t:RequestedView>FreeBusyMerged</t:RequestedView>');
 assert.equal(P.availabilityRequest(golden.args[0],true),expected,'Opt-in меняет только RequestedView');
}
test('Запрос: default и false побайтно совпадают с прежним SOAP', () => {
 const P = loadWire().PlannerWire;
 for (const args of [[golden.args[0]],[golden.args[0],false]]) {
  assert.deepEqual(Buffer.from(P.availabilityRequest(...args)),Buffer.from(golden.xml));
 }
});
test('Запрос: true меняет только RequestedView, без новых элементов', () => checkOptIn(loadWire().PlannerWire));

// Синтетический результат DOMParser с EWS namespace; это не тест XML-движка.
function responseFixture({Ews}) {
 const node = namespaceURI => (localName, content = [], attrs = {}) => ({namespaceURI,localName,
  children:Array.isArray(content) ? content : [], textContent:typeof content === 'string' ? content : '',
  getAttribute:key => attrs[key] ?? null});
 const S = node(Ews.soap), M = node(Ews.m), T = node(Ews.t);
 const period = (days,from,to) => T('WorkingPeriod',[T('DayOfWeek',days),T('StartTimeInMinutes',from),T('EndTimeInMinutes',to)]);
 const hours = (...periods) => T('WorkingHours',[T('TimeZone',[],{Id:'Tokyo Standard Time'}),T('WorkingPeriodArray',periods)]);
 const row = (slots, working, viewType = 'FreeBusyMerged') => M('FreeBusyResponse',[
  M('ResponseMessage',[M('ResponseCode','NoError')],{ResponseClass:'Success'}),
  M('FreeBusyView',[T('FreeBusyViewType',viewType),T('MergedFreeBusy',slots),...(working ? [working] : [])])]);
 const parse = (...rows) => ({parseFromString(xml, mime) {
  assert.equal(xml,'synthetic-availability'); assert.equal(mime,'application/xml');
  return {documentElement:S('Envelope',[S('Body',[M('GetUserAvailabilityResponse',[M('FreeBusyResponseArray',rows)])])])};
 }});
 return {period,hours,row,parse};
}
const fixtureId = 'synthetic-availability';
test('Ответ: один и два периода, отсутствие часов и битые часы не меняют позицию строки', () => {
 const ctx = loadWire(), P = ctx.PlannerWire, f = responseFixture(ctx);
 const p = {people:[owner,guest,room,'four@example.invalid','five@example.invalid'].map((email,i) => ({email,role:i ? 'Required' : 'Organizer'})),
  start, count:2, offset:1, wireCount:4, duration:15};
 const rows = P.availability(f.parse(f.row('0000',f.hours(f.period('Monday Friday','545','1057'))),
  f.row('0000',f.hours(f.period('Sunday','0','1440'),f.period('Tuesday','600','630'))),
  f.row('0120'), f.row('0210',f.hours(f.period('Wednesday','600','bad'))), f.row('0420')),fixtureId,p,true);
 const timeZone = 'Tokyo Standard Time';
 assert.deepEqual(plain(rows),p.people.map((person,i) => ({...person,slots:['00','00','12','21','42'][i],reason:'',working:[
  {days:[1,5],start:'09:05',end:'17:37',timeZone},
  [{days:[0],start:'00:00',end:'24:00',timeZone},{days:[2],start:'10:00',end:'10:30',timeZone}],
  null,null,null][i]})));
});
test('Ответ: битая строка остаётся на своей позиции; неполная матрица fail-closed в обоих режимах', () => {
 const ctx = loadWire(), P = ctx.PlannerWire, f = responseFixture(ctx);
 const p = {...golden.args[0]};
 assert.equal(p.people.length,3);
 const free = f.row('0'.repeat(p.wireCount));
 const broken = f.row('0'.repeat(p.wireCount-1)+'x');
 const rows = P.availability(f.parse(free,broken,free),fixtureId,p,true);
 assert.deepEqual(plain(rows).map(r => r?.email ?? null),[p.people[0].email,null,p.people[2].email]);
 assert.equal(P.suggestions(p,rows,0).length,0);
 const legacy = P.availability(f.parse(free,broken,free),fixtureId,p);
 assert.deepEqual(plain(legacy).map(r => r.email),p.people.map(r => r.email));
 assert.equal(legacy[1].slots,'4'.repeat(p.count));
 for (const parser of [f.parse(free,free),f.parse(free,free,free,free)]) {
  const closed = P.availability(parser,fixtureId,p,true);
  assert.deepEqual(plain(closed),[null,null,null]);
  assert.equal(P.suggestions(p,closed,0).length,0);
  assert.throws(() => P.availability(parser,fixtureId,p),{code:'AvailabilityIncomplete'});
 }
});

function connectPlanner(h, withConflicts = false) {
 const ctx = loadWire(), f = responseFixture(ctx), P = ctx.PlannerWire, requests = [], soap = [], results = [];
 const ctl = new ctx.MeetingController({uuid:() => token});
 let offline = false;
 // Подменяем I/O и проверку папки, но выполняем availability() и checkPlanned() без подмен.
 ctl.owned = async () => {};
 function makeIO(p) {
  const good = '0'.repeat(p.wireCount), clipped = code => good.slice(0,p.offset)+code+good.slice(p.offset+code.length);
  const oneHour = f.hours(f.period('Monday','540','600'));
  const nodes = [f.row(good,oneHour,'MergedOnly')];
  if (withConflicts) nodes.push(f.row(clipped('44'),oneHour,'MergedOnly'),f.row(clipped('02'),oneHour,'MergedOnly'));
  return {b:{email:owner,gen:1}, bindingGen:1, parser:f.parse(...nodes), async read(op, body) {
   assert.equal(op,'GetUserAvailability'); soap.push(body);
   if (offline) throw Error('VM: нет ответа о занятости');
   return fixtureId;
  }};
 }
 h.api.availability = async (...args) => {
  assert.equal(args.length,2,'Форма не передаёт флаг рабочих часов');
  const [key,input] = args;
  assert.equal(key,owner);
  assert.deepEqual(Object.keys(input).sort(),['duration','end','includeOptional','optional','required','resources','rooms','start']);
  requests.push(plain(input));
  ctl.io = async () => makeIO(P.spec(owner,input));
  const result = await ctl.availability(key,input);
  results.push(result); return result;
 };
  h.api.plannedCreate = async (key,v,guard) => {
  h.calls.push(['plannedCreate',key,plain(v),plain(guard)]);
  ctl.previewIO = async () => makeIO(P.spec(owner,guard.spec));
  return ctl.previewPlanned(key,v,guard);
 };
 h.$('planDate').value = '2030-07-01';
 h.$('planFrom').value = '09:00'; h.$('planUntil').value = '09:30'; h.$('planDuration').value = '15';
 return {requests,soap,results, offline(){offline = true;}};
}
async function choose(h) {
 const button = h.$('planChoices').children[0];
 assert.ok(button,h.$('status').textContent);
 await button.fire('click');
 assert.ok(h.ctx.PlannerUI.guard());
}
const staleWarning = 'Выбранное время больше не проверено: условия проверки изменились. Проверьте занятость заново или нажмите «Оставить время без проверки занятости».';
const manualWarning = 'Время выбрано вручную без проверки занятости.';

test('Форма: проверка и перепроверка слота используют MergedOnly; предупреждения и сводка прежние', async () => {
 const h = await page(), {$} = h, io = connectPlanner(h,true);
 $('optional').value = guest; $('resources').value = room; $('includeOptional').checked = false;
 assert.equal($('planHint').textContent,'Время местное. Настройте интересующий день и часы. Exchange не передаёт рабочие часы участников при этой проверке, поэтому они не учитываются.');
 await h.click('planCheck');
 assert.deepEqual(io.results.map(r => plain(r.rows).map(row => [row.email,row.slots,Object.hasOwn(row,'working')])),
  [[[owner,'00',false],[guest,'44',false],[room,'02',false]]]);
 assert.equal($('planMessage').textContent,`Проверено адресов: 3 из 30. Доступных вариантов: 1. Нет подтверждённого общего свободного времени. Есть интервалы без данных: ${guest}. Есть интервалы с конфликтами у переговорных или ресурсов: ${room}. Это проверка, а не бронирование.`);
 await choose(h);
 assert.equal($('status').textContent,`Время подставлено в черновик. Необязательные участники с конфликтом или без данных: ${guest}. Приглашение не отправлено.`);
 await h.submit();
 assert.deepEqual(h.calls.map(([op]) => op),['plannedCreate']);
 assert.equal($('review').hidden,false);
 assert.ok($('reviewText').textContent.includes('Необязательным участникам время может не подойти: '+guest));
 assert.ok(!$('reviewText').textContent.includes(manualWarning));
 assert.equal(io.requests.length,1);
 assert.equal(io.soap.length,2);
 assert.equal(io.soap[0],io.soap[1]);
 for (const request of io.soap) {
  assert.match(request,/<t:RequestedView>MergedOnly<\/t:RequestedView>/);
  assert.doesNotMatch(request,/WorkingHours|FreeBusyMerged/);
 }
 await h.click('cancel');
 await $('start').fire('input');
 assert.equal($('planMessage').textContent,staleWarning);
 assert.equal($('planTimeGate').hidden,false);
 await h.submit();
 assert.equal($('status').textContent,staleWarning);
 assert.equal($('review').hidden,true);
 assert.deepEqual(h.calls.map(([op]) => op),['plannedCreate']);
});

test('Закрыто в grid193: проверенный выбор гасит прежнее согласие, отзыв слота требует нового явного решения', async () => {
 const h = await page(), {$} = h, io = connectPlanner(h), ui = h.ctx.PlannerUI;
 await h.click('planCheck'); await choose(h);
 await h.click('planNextDay');
 assert.equal(ui.stale(),true);
 assert.equal($('planTimeGate').hidden,false);
 await h.click('planManualTime');
 assert.equal($('planMessage').textContent,'Время будет использовано без проверки занятости. Приглашение не отправлено.');
 const accepted = $('start').value;
 await h.click('planNextDay'); await choose(h);
 const newer = $('start').value;
 assert.equal(accepted,'2030-07-01T09:00');
 assert.equal(newer,'2030-07-03T09:00');
 assert.equal(ui.manual(),false,'Проверенный выбор обязан погасить согласие на прежнее время');
 io.offline(); await h.click('planNextDay');
 assert.equal(io.requests.length,4);
 assert.equal($('status').textContent,'VM: нет ответа о занятости');
 assert.deepEqual([ui.guard(),ui.stale(),ui.manual(),$('planTimeGate').hidden],[null,true,false,false]);
 assert.equal($('start').value,newer);
 await h.submit();
 assert.match($('status').textContent,/больше не проверено/);
 assert.equal($('review').hidden,true);
 assert.deepEqual(h.calls,[]);
 await h.click('planManualTime');
 assert.deepEqual([ui.guard(),ui.stale(),ui.manual(),$('planTimeGate').hidden],[null,false,true,true]);
 await h.submit();
 assert.deepEqual(h.calls.map(([op]) => op),['meetCreate']);
 assert.equal(h.calls[0][2].start,new Date(newer).toISOString());
 assert.equal($('review').hidden,false);
 assert.ok($('reviewText').textContent.includes(manualWarning));
});

test('Мутация VM: прямой доступ к панелям краснит 3 из 4 проверок «Назад»', async t => {
 const mutant = replaceOnce(meetings,"const review=$('review');if(review)review.hidden=true;const controls=$('controls');if(controls)controls.hidden=false;",
  "$('review').hidden=true;$('controls').hidden=false;");
 await checkBack([],mutant);
 for (const absent of absentPanels.slice(1)) {
  await assert.rejects(checkBack(absent,mutant),e => {
   assert.equal(e.code,'ERR_ASSERTION'); assert.match(e.message,/Назад не бросает без панели/);
   assert.equal(e.actual?.name,'TypeError'); return true;
  });
  t.diagnostic('Отклонено: нет '+absent.join(', '));
 }
});
test('Мутация VM: сводка до проверки краснит 6 из 6 сценариев устаревания', async t => {
 const mutant = replaceOnce(organizer,'  if(!current())return;\n  review(view);','  review(view);\n  if(!current())return;');
 for (const [axis,change] of Object.entries(staleCases)) for (const atEntry of [false,true]) {
  await assert.rejects(checkStale(change,mutant,atEntry),e => {
   assert.equal(e.code,'ERR_ASSERTION'); assert.match(e.message,/^Устаревший ответ не публикуется/);
   assert.deepEqual([e.actual.reviewed.length,e.actual.token,e.actual.summary.length,e.actual.status.length],[1,token,1,1]);
   assert.deepEqual(e.actual.reviewed,[token]);
   assert.match(e.actual.summary[0],/Причина: Изменились планы/);
   assert.deepEqual(e.actual.status,['Ничего не отправлено. Отмена будет отправлена только после отдельного подтверждения.\n'+e.actual.summary[0]]);
   assert.deepEqual(e.actual.focus,[]);
   return true;
  });
  t.diagnostic(`Отклонено: ${axis}, ${atEntry ? 'вход в API' : 'ожидание'}`);
 }
});
test('Мутация VM: жёсткий MergedOnly краснит true; default и false остаются прежними', async t => {
 const mutant = replaceOnce(wire,"${includeWorkingHours===true?'FreeBusyMerged':'MergedOnly'}",'MergedOnly');
 const P = loadWire(mutant).PlannerWire;
 assert.equal(P.availabilityRequest(golden.args[0]),golden.xml);
 assert.equal(P.availabilityRequest(golden.args[0],false),golden.xml);
 assert.throws(() => checkOptIn(P),e => {
  assert.equal(e.code,'ERR_ASSERTION'); assert.match(e.message,/^Opt-in меняет только RequestedView/);
  assert.equal(e.actual,golden.xml); return true;
 });
 t.diagnostic('Отклонено: true (1 из 3 вариантов флага)');
});
