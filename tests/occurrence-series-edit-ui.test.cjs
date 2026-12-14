'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');

const source = name => fs.readFileSync(`xpi/${name}`, 'utf8');
const owner = 'organizer@dept.invalid', key = 'work-calendar', folder = 'primary-calendar';
const date = '2030-02-02', firstDate = '2030-02-01', audience = 'SendToAllAndSaveCopy';
const at = (day, time) => `${day}T${time}:00.000Z`;
const old = {start: at(date, '09:00'), end: at(date, '09:30')};
const change = {start: at(date, '11:15'), end: at(date, '12:00')};
const stale = 'Организатор или Exchange изменил встречу. Откройте её заново.';
const roster = {
  RequiredAttendees: 'required@dept.invalid', OptionalAttendees: 'optional@dept.invalid', Resources: 'room@dept.invalid',
};

// Нужны только DOM-операции страницы; отсутствующие в разметке ID не создаются по запросу.
function mockDocument() {
  const nodes = new Map(), buttons = [];
  const element = (attrs = {}) => ({
    value: attrs.value ?? '', textContent: '', hidden: Object.hasOwn(attrs, 'hidden'),
    disabled: Object.hasOwn(attrs, 'disabled'), open: Object.hasOwn(attrs, 'open'),
    dataset: {}, children: [],
    get selectedOptions() { return this.children.filter(n => n.value === this.value).slice(0, 1); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    getAttribute(name) { return attrs[name] ?? null; },
    addEventListener() {},
  });
  for (const [, tag, raw] of source('meetings.html').matchAll(/<([a-z][\w-]*)\b([^<>]*)>/gi)) {
    const attrs = Object.fromEntries([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k, v ?? '']));
    const node = element(attrs);
    if (attrs.id) nodes.set(attrs.id, node);
    if (tag === 'button') buttons.push(node);
  }
  return {getElementById: id => nodes.get(id) ?? null, createElement: () => element(),
    querySelectorAll: selector => selector === 'button' ? buttons : []};
}

// SOAP-деревья вместо платформенного DOMParser, как в occurrence-wire.test.cjs.
const ns = {
  s: 'http://schemas.xmlsoap.org/soap/envelope/',
  m: 'http://schemas.microsoft.com/exchange/services/2006/messages',
  t: 'http://schemas.microsoft.com/exchange/services/2006/types',
};
const escapeXml = value => String(value).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
function node(name, attrs = {}, contents = []) {
  const [prefix, localName] = name.includes(':') ? name.split(':') : ['t', name];
  const children = Array.isArray(contents) ? contents : [];
  return {localName, namespaceURI: ns[prefix], children, getAttribute: k => attrs[k] ?? null,
    toXML() {
      const attributes = Object.entries(attrs).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join('');
      const inner = Array.isArray(contents) ? children.map(child => child.toXML()).join('') : escapeXml(contents);
      return `<${prefix}:${localName}${attributes}>${inner}</${prefix}:${localName}>`;
    },
    getElementsByTagNameNS(uri, name) {
      return children.flatMap(child => [
        ...(child.namespaceURI === uri && child.localName === name ? [child] : []),
        ...child.getElementsByTagNameNS(uri, name),
      ]);
    },
    get textContent() { return Array.isArray(contents) ? children.map(n => n.textContent).join('') : contents; }};
}
const text = (tag, value) => node(tag, {}, String(value));
const mailbox = email => node('Mailbox', {}, [text('EmailAddress', email)]);
function response(op, children = [], code = 'NoError') {
  const msg = node(`m:${op}ResponseMessage`, {ResponseClass: code === 'NoError' ? 'Success' : 'Error'},
    [text('m:ResponseCode', code), ...children]);
  return {documentElement: node('s:Envelope', Object.fromEntries(Object.entries(ns).map(([p, uri]) => [`xmlns:${p}`, uri])), [node('s:Body', {}, [
    node(`m:${op}Response`, {}, [node('m:ResponseMessages', {}, [msg])]),
  ])])};
}
function calendarItem(item) {
  const {id, ck, type, start, end, subject, location, original, seriesId, attendees} = item;
  const identity = original ? [node('SeriesId', {Id: seriesId}), text('RecurrenceId', original)] : [];
  const recurrence = type === 'RecurringMaster' ? [node('Recurrence', {}, [
    node('DailyRecurrence', {}, [text('Interval', 1)]), node('NoEndRecurrence', {}, [text('StartDate', firstDate)]),
  ])] : [];
  return node('CalendarItem', {}, [node('ItemId', {Id: id, ChangeKey: ck}), node('ParentFolderId', {Id: folder}),
    text('UID', 'meeting-series-uid'), text('CalendarItemType', type), text('Subject', subject), text('Location', location),
    text('Start', start), text('End', end), node('StartTimeZone', {Id: 'UTC'}),
    text('IsMeeting', true), text('IsCancelled', false), text('IsRecurring', true), text('IsAllDayEvent', false),
    text('MeetingRequestWasSent', true), text('MyResponseType', 'Organizer'), node('Organizer', {}, [mailbox(owner)]),
    node('EffectiveRights', {}, [text('Modify', true)]), ...identity, ...recurrence,
    ...Object.entries(attendees).map(([field, email]) => node(field, {}, [node('Attendee', {}, [mailbox(email)])])),
  ]);
}
function attributes(raw) {
  return Object.fromEntries([...raw.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
}
function updateFields(xml) {
  return [...xml.matchAll(/<t:SetItemField><t:FieldURI FieldURI="([^"]+)"\/><t:CalendarItem><t:(\w+)>([^<]*)<\/t:\2><\/t:CalendarItem><\/t:SetItemField>/g)]
    .map(([markup, uri, tag, value]) => ({markup, uri, tag, value}));
}

async function openPreview({conflict = false, mutateWire = source => source, attendees = roster, domains} = {}) {
  const transport = [], calls = [], failures = [], applied = [];
  const master = {id: 'series-parent', ck: 'parent-version-17', type: 'RecurringMaster',
    subject: 'Совещание серии', location: 'Зал серии', attendees: {...attendees},
    start: at(firstDate, '09:00'), end: at(firstDate, '09:30')};
  const sibling = {...structuredClone(master), id: 'first-instance', ck: 'first-version', type: 'Occurrence',
    seriesId: master.id, original: master.start};
  const occurrence = {...structuredClone(sibling), ...old, id: 'second-instance', ck: 'selected-version-4', original: old.start};
  const snapshot = structuredClone({master, sibling, occurrence});
  const items = new Map([master, sibling, occurrence].map(item => [item.id, item]));
  const slots = [sibling, occurrence];
  function read(op, xml) {
    transport.push({op, xml});
    if (op === 'GetFolder') return response(op, [node('m:Folders', {}, [
      node('CalendarFolder', {}, [node('FolderId', {Id: folder})]),
    ])]);
    const id = attributes(/<t:ItemId\b([^>]+)\/>/.exec(xml)?.[1] ?? '');
    const ref = attributes(/<t:OccurrenceItemId\b([^>]+)\/>/.exec(xml)?.[1] ?? '');
    if (conflict && op === 'UpdateItem') master.ck = 'parent-version-concurrent';
    const item = ref.RecurringMasterId === master.id && ref.ChangeKey === master.ck
      ? slots[Number(ref.InstanceIndex) - 1] : items.get(id.Id);
    if (op === 'UpdateItem' && conflict && ref.ChangeKey !== master.ck && xml.includes('ConflictResolution="NeverOverwrite"')) {
      failures.push('ErrorIrresolvableConflict');
      return response(op, [], 'ErrorIrresolvableConflict');
    }
    if (!item) return response(op, [], 'ErrorItemNotFound');
    if (op === 'UpdateItem') {
      // Модель применяет присланные поля к адресату запроса, а не значения из формы.
      for (const {tag, value} of updateFields(xml)) item[tag[0].toLowerCase() + tag.slice(1)] = value;
      item.ck = 'updated-version';
      applied.push(item.id);
    } else assert.equal(op, 'GetItem');
    return response(op, [node('m:Items', {}, [calendarItem(item)])]);
  }
  let journal = {}, tokens = 0;
  const documents = new Map();
  const binding = {key, email: owner, hash: 'synthetic-mailbox', ready: true, gen: 1, c: {getProperty: () => false},
    rows: slots.map(item => ({id: item.id, a: item.start, title: item.subject, itemType: item.type, startTz: 'UTC',
      organizer: {address: owner}, guests: [{address: 'cached-only@dept.invalid'}]}))};
  const host = {binding: k => k === key ? binding : null, offline: () => false, ownerStillMatches: () => true,
    credentials: async () => ({}), parser: () => ({parseFromString(xml, mime) {
      assert.equal(mime, 'application/xml');
      assert.ok(documents.has(xml), 'SOAP-ответ отсутствует');
      return documents.get(xml);
    }}),
    hash: value => createHash('sha256').update(value).digest('hex'), uuid: () => `preview-${++tokens}`,
    readJournal: async () => structuredClone(journal), saveJournal: async (_, entries) => {journal = structuredClone(entries);},
    refresh() {}, async call(b, _, op, body) {
      assert.equal(b, binding);
      const doc = read(op, body), xml = doc.documentElement.toXML();
      documents.set(xml, doc);
      return xml;
    }};
  const document = mockDocument(), get = id => document.getElementById(id);
  const el = id => {const node = get(id); assert.ok(node, `Нет DOM-элемента #${id}`); return node;};
  const click = async id => {
    const button = el(id);
    assert.equal(button.disabled, false);
    assert.equal(typeof button.onclick, 'function', `Нет обработчика #${id}`);
    await button.onclick();
  };
  let controller, view;
  // Фасад api.js: meetCall диспетчеризует методы; meetConfirm передаёт только токен.
  const api = {
    async inspect() {
      calls.push(['inspect']);
      return {calendars: [{key, mail: owner}], writeWarning: '', ...(domains && {cfg: {domains}})};
    },
    async refresh(k) {calls.push(['refresh', k]);},
    async meetCall(method, ...args) {
      calls.push([method, ...structuredClone(args)]);
      try {
        const result = await controller[method](...args);
        if (method === 'occPreview') view = result;
        return result;
      } catch (error) {
        if (error.code === 'Stale') throw Error(stale); // ExtensionError передаёт текст без code.
        throw error;
      }
    },
    meetConfirm: token => api.meetCall('confirm', token),
  };
  for (const method of ['orgList', 'orgInspect', 'orgPreview', 'occPending', 'occPreview']) {
    api[method] = (...args) => api.meetCall(method, ...args);
  }
  const ctx = vm.createContext({document, browser: {ewsReader: api}, location: {hash: ''}, URL,
    RosterUI: {bind() {}, clear() {}},
    PlannerUI: {bind() {}, setEdit() {}, clearResults() {}, invalidate() {}, wallState: () => 'valid'},
  });
  for (const file of ['zones.js', 'core.js', 'recurrence.js', 'meeting-wire.js', 'organizer-wire.js',
    'meeting-controller.js', 'organizer-controller.js', 'occurrence-controller.js', 'organizer-ui.js', 'meetings.js']) {
    const code = source(file);
    vm.runInContext(file === 'meeting-wire.js' ? mutateWire(code) : code, ctx, {filename: file});
    if (file === 'occurrence-controller.js') controller = new ctx.OccurrenceController(host);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('status')?.textContent, '');
  await click('tabOrg');
  el('orgEvent').value = occurrence.id;
  await el('orgEvent').onchange();
  assert.equal(get('occBox')?.open, true);
  assert.equal(get('occDate')?.value, date);
  el('occAudience').value = audience;
  const formatLocal = vm.runInContext('formatLocal', ctx);
  el('occStart').value = formatLocal(new Date(change.start));
  el('occEnd').value = formatLocal(new Date(change.end));
  await click('occPreview');
  assert.equal(get('review')?.hidden, false, get('occMessage')?.textContent || get('status')?.textContent);
  assert.equal(get('controls')?.hidden, true);
  assert.deepEqual(calls.filter(([op]) => op === 'occPreview'), [
    ['occPreview', key, occurrence.id, {scope: 'occurrence', date, audience, change}],
  ]);
  const writes = () => transport.filter(({op}) => !['GetItem', 'GetFolder'].includes(op));
  assert.deepEqual(writes(), []);
  return {get, click, view, intent: controller.previews.get(view?.token), snapshot, master, sibling, occurrence,
    writes, calls, transport, failures, applied, pending: () => controller.occPending(key)};
}

function checkPreview(h) {
  const review = h.get('reviewText')?.textContent ?? '';
  const {master, occurrence} = h.snapshot;
  const recipients = Object.values(occurrence.attendees);
  assert.match(review, /^Изменение только этого экземпляра серии\n/);
  assert.ok(review.includes(`Экземпляр: ${date} (номер 2 в серии)`));
  assert.ok(review.split('\n').includes(`Тема: ${master.subject}`));
  assert.ok(review.split('\n').includes(`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`));
  const zoneFormat = new Intl.DateTimeFormat('en-US', {timeZoneName: 'longOffset'});
  function bound(value) {
    const instant = new Date(value);
    const zone = zoneFormat.formatToParts(instant).find(part => part.type === 'timeZoneName').value;
    return `${instant.toLocaleString()} UTC${zone.slice(3) || '+00:00'}`;
  }
  for (const [label, times] of [['Было', occurrence], ['Будет', change]]) {
    assert.ok(review.split('\n').includes(`${label}: ${bound(times.start)} — ${bound(times.end)}`));
  }
  assert.ok(review.split('\n').includes(`Письма: ${recipients.join(', ')}`));
  assert.ok(review.includes(`Состав мастера серии (справочно, не список рассылки): ${Object.values(master.attendees).join(', ')}`));
  assert.doesNotMatch(review, /cached-only/);
  // ChangeKey не выводится в DOM: он хранится в серверном намерении предпросмотра.
  assert.equal(h.intent?.kind, 'occurrence');
  assert.equal(h.intent?.id, master.id);
  assert.equal(h.intent?.ck, master.ck);
  assert.equal(h.intent?.occId, occurrence.id);
  assert.equal(h.intent?.occCk, occurrence.ck);
  assert.ok(h.transport.some(({op, xml}) => op === 'GetItem' &&
    xml.includes(`<t:OccurrenceItemId RecurringMasterId="${master.id}" ChangeKey="${master.ck}" InstanceIndex="2"/>`)));
}

async function confirmOnce(h) {
  await h.click('send');
  await h.click('send'); // Повторный клик без нового предпросмотра не вызывает даже API.
  assert.deepEqual(h.calls.filter(([op]) => op === 'confirm'), [['confirm', h.view.token]]);
  assert.equal(h.get('review')?.hidden, true);
  assert.equal(h.get('controls')?.hidden, false);
  assert.equal(h.get('orgPanel')?.hidden, false);
  assert.equal(h.get('occBox')?.open, true);
  assert.equal(h.get('occMessage')?.hidden, false);
}

function checkAddress(h) {
  assert.deepEqual(h.writes().map(({op}) => op), ['UpdateItem']);
  const [{xml}] = h.writes();
  assert.equal([...xml.matchAll(/<m:UpdateItem\b/g)].length, 1);
  assert.equal([...xml.matchAll(/<t:ItemChange>/g)].length, 1);
  const update = attributes(/<m:UpdateItem\b([^>]+)>/.exec(xml)?.[1] ?? '');
  assert.equal(update.ConflictResolution, 'NeverOverwrite');
  assert.equal(update.SendMeetingInvitationsOrCancellations, audience);
  const refs = [...xml.matchAll(/<t:(OccurrenceItemId|ItemId)\b([^>]*)\/>/g)];
  assert.deepEqual(refs.map(([, tag, attrs]) => [tag, attributes(attrs)]), [['OccurrenceItemId', {
    RecurringMasterId: h.snapshot.master.id, ChangeKey: h.snapshot.master.ck, InstanceIndex: '2',
  }]]);
}

function checkOnlyTime(h) {
  const xml = h.writes()[0]?.xml ?? '';
  const fields = updateFields(xml);
  assert.deepEqual(fields.map(({uri, tag, value}) => [uri, tag, value]), [
    ['calendar:Start', 'Start', change.start], ['calendar:End', 'End', change.end],
  ], 'Только Start/End');
  assert.deepEqual([...xml.matchAll(/<t:Updates>([\s\S]*?)<\/t:Updates>/g)].map(match => match[1]),
    [fields.map(({markup}) => markup).join('')], 'В Updates нет иных операций');
  assert.deepEqual(h.occurrence, {...h.snapshot.occurrence, ...change, ck: 'updated-version'});
}

function checkApplied(h) {
  assert.deepEqual(h.applied, [h.snapshot.occurrence.id]);
  assert.deepEqual(h.master, h.snapshot.master);
  assert.deepEqual(h.sibling, h.snapshot.sibling);
  assert.match(h.get('occMessage')?.textContent ?? '', /Изменён только выбранный экземпляр.*проверено повторным чтением/);
  const post = h.transport.findIndex(({op}) => op === 'UpdateItem');
  assert.ok(h.transport.slice(post + 1).some(({op, xml}) =>
    op === 'GetItem' && xml.includes(`<t:ItemId Id="${h.occurrence.id}"/>`)));
}

test('Организатор: один UpdateItem выбранного экземпляра, только Start/End', async () => {
  const h = await openPreview();
  checkPreview(h);
  await confirmOnce(h);
  checkAddress(h);
  checkOnlyTime(h);
  checkApplied(h);
});

test('Перенос экземпляра: только внешние адресаты рассылки; «Назад» без отправки', async () => {
  const h = await openPreview({
    domains: ['dept.invalid'],
    attendees: {...roster, OptionalAttendees: 'guest@outside.invalid', Resources: 'room@outside.invalid'},
  });
  checkPreview(h);
  const lines = h.get('reviewText').textContent.split('\n');
  assert.ok(lines.includes('Состав мастера серии (справочно, не список рассылки): required@dept.invalid, guest@outside.invalid, room@outside.invalid'));
  await h.click('cancel');
  assert.equal(h.get('review').hidden, true);
  assert.equal(h.get('controls').hidden, false);
  assert.deepEqual(h.calls.filter(([op]) => op === 'confirm'), []);
  assert.deepEqual(h.writes(), []);
  assert.deepEqual(lines.filter(line => /^Внешн/.test(line)), [
    'Внешние адреса (вне доменов организации): guest@outside.invalid, room@outside.invalid',
  ]);
});

test('Организатор: ErrorIrresolvableConflict виден, повторной записи нет', async () => {
  const h = await openPreview({conflict: true});
  checkPreview(h);
  await confirmOnce(h);
  checkAddress(h);
  assert.deepEqual(h.failures, ['ErrorIrresolvableConflict']);
  assert.equal(h.get('occMessage')?.textContent, stale);
  assert.deepEqual(h.applied, []);
  assert.deepEqual(h.occurrence, h.snapshot.occurrence);
  assert.deepEqual(h.master, {...h.snapshot.master, ck: 'parent-version-concurrent'});
  assert.deepEqual(h.sibling, h.snapshot.sibling);
  assert.equal((await h.pending()).length, 0);
});

test('Негативный контроль: лишний Subject нарушает только проверку (2)', async () => {
  // Изолированная копия исходника в новом VM; ни рабочие файлы, ни TMPDIR не меняются.
  const h = await openPreview({mutateWire(code) {
    const marker = '</t:End></t:CalendarItem></t:SetItemField></t:Updates>';
    assert.equal(code.split(marker).length, 2, 'Мутация должна изменить только occurrenceChange');
    const extra = '<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>Лишняя правка</t:Subject></t:CalendarItem></t:SetItemField>';
    return code.replace(marker, marker.replace('</t:Updates>', `${extra}</t:Updates>`));
  }});
  checkPreview(h);
  await confirmOnce(h);
  checkAddress(h);
  checkApplied(h);
  assert.equal(h.occurrence.subject, 'Лишняя правка');
  assert.throws(() => checkOnlyTime(h), {code: 'ERR_ASSERTION', message: /Только Start\/End/});
});
