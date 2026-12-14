'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {setImmediate: settle} = require('node:timers/promises');
const vm = require('node:vm');

const html = readFileSync('xpi/meetings.html', 'utf8');
const refusal = 'Выбран другой почтовый ящик. Откройте приглашение заново.';
const id = 'shared-invite', start = '2030-07-01T09:00:00Z', end = '2030-07-01T10:00:00Z';
const mail = key => `${key}@example.invalid`;
const lookup = key => [['GetFolder', key], ['GetFolder', key], ['GetItem', key]];

function dom() {
  class Element {
    value = ''; textContent = ''; disabled = false; checked = false; hidden = false;
    dataset = {}; children = [];
    constructor(tag) { this.tag = tag; }
    append(node) { this.children.push(node); }
    replaceChildren() { this.children = []; this.value = ''; }
    querySelectorAll(tag) { return this.children.filter(node => node.tag === tag); }
    addEventListener(name, fn) { this[`on${name}`] = fn; }
    setAttribute() {}
  }
  const nodes = new Map();
  for (const [, tag, attrs, name] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const node = new Element(tag);
    node.hidden = /(?:^|\s)hidden(?:\s|$)/.test(attrs);
    node.value = /\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? '';
    nodes.set(name, node);
  }
  const $ = name => nodes.get(name) ?? null;
  return {$, document: {getElementById: $, createElement: tag => new Element(tag),
    querySelectorAll: tag => tag === 'button' ? [...nodes.values(), ...$('verbs').children].filter(n => n.tag === tag) : []}};
}

async function open(hash = '', cached, detail = {}) {
  const {$, document} = dom();
  const requests = [], calls = [], journals = [];
  const boxes = new Map(['A', 'B'].map(key => [key, {key, hash: key, email: mail(key), ready: true,
    c: {getProperty: () => false}, rows: cached?.[key] ?? [{id}]}]));
  const item = box => ({id, ck: `ck-${box.key}`, uid: `uid-${box.key}`, kind: 'calendar',
    folder: 'calendar', itemType: 'Single', isMeeting: true, org: mail('organizer'),
    guests: [box.email], mine: 'NoResponseReceived', actions: ['accept'], subject: `Встреча ${box.key}`, start, end});
  const source = {kind: 'request', internetId: '<invite@example.invalid>'};
  const api = {
    inspect: async () => ({calendars: [...boxes.values()].map(b => ({key: b.key, mail: b.email}))}),
    meetList: async key => { calls.push(['list', key]); return cached ? controller.list(key) : [{id, start}]; },
    meetContext: async () => ({kind: 'reply', key: 'A', id}),
    meetMail: async () => ({key: 'A', source, info: {subject: 'Письмо A', owner: mail('A'),
      organizer: mail('organizer'), actions: ['accept'], start, end}}),
    async meetInspect(key, s) {
      calls.push(cached ? ['inspect', key, s.kind, s.id] : ['inspect', key]);
      return controller.inspectInvitation(key, s);
    },
    async meetReply(key, s, ...args) {
      calls.push(['preview', key]);
      if (s === source) return {...(await api.meetMail()).info, token: 'mail-preview', kind: 'reply',
        action: args[0], note: args[2], recipients: [mail('organizer')]};
      return controller.previewReply(key, s, ...args);
    },
    async meetConfirm(token) { calls.push(['confirm']); return controller.confirm(token); }
  };
  const ctx = vm.createContext({document, location: {hash}, browser: {ewsReader: api,
    runtime: {sendMessage: async () => ({account: 'A', header: {}})}},
    RosterUI: {bind() {}}, PlannerUI: {bind() {}, clearResults() {}},
    OrganizerUI: {bind() {}, reset() {}, isAction: () => false},
    MeetingWire: {response: {accept: 'Accept'}, comment: v => v || '', folderRequest: folder => folder,
      parseFolder: (_parser, folder) => folder, detailsRequest: v => v, details: (_parser, value) => value}
  });
  const load = name => {
    const filename = `xpi/${name}.js`;
    vm.runInContext(readFileSync(filename, 'utf8'), ctx, {filename});
  };
  load('core');
  load('meeting-controller');
  let sequence = 0;
  const controller = new ctx.MeetingController({binding: key => boxes.get(key), offline: () => false,
    ownerStillMatches: () => true, credentials: async () => null, parser: () => null,
    hash: v => v, uuid: () => `token-${++sequence}`,
    readJournal: async () => ({}), saveJournal: async (...args) => { journals.push(args); },
    async call(box, _auth, op, body) {
      requests.push([op, box.key]);
      if (op === 'GetFolder') return body;
      if (op === 'GetItem' && cached) {
        const row = box.rows.find(r => r.id === body);
        const instant = value => row.dateOnly ? `${value}T00:00:00Z` : value;
        return {...item(box), id: body, subject: row.title, org: row.organizer.address,
          start: instant(row.a), end: instant(row.b), allDay: row.dateOnly,
          ...(row.dateOnly ? {allDayDates: {start: row.a, end: row.b}} : {}), ...detail};
      }
      if (op === 'GetItem') return item(box);
      assert.fail(`Неожиданный запрос: ${op}`);
    }});
  load('meetings');
  await settle();
  if (!hash) {
    $('owner').value = 'A';
    await $('owner').onchange();
    await $('tabReply').onclick();
    if (cached) return {$, requests, calls, journals};
    $('event').value = id;
    await $('loadEvent').onclick();
  }
  const accept = $('verbs').children.find(button => button.dataset.action === 'accept');
  assert.ok(accept, $('status').textContent);
  const heading = $('reviewHeading'), verbs = $('verbs'), focus = [];
  verbs.contains = node => verbs.children.includes(node);
  Object.defineProperty(accept, 'isConnected', {get: () => verbs.contains(accept)});
  document.activeElement = accept;
  for (const target of [heading, accept]) target.focus = () => {
    focus.push({target, review: !$('review').hidden, controls: !$('controls').hidden,
      unlocked: !target.disabled && !$('send').disabled && !$('cancel').disabled,
      text: $('reviewText').textContent, send: $('send').textContent, live: accept.isConnected});
    document.activeElement = target;
  };
  return {$, requests, calls, journals, click: accept.onclick, accept, focus, api, reset: ctx.resetReview};
}

function noWrites(h) {
  assert.equal(h.calls.some(([op]) => op === 'confirm'), false);
  assert.deepEqual(h.requests.filter(([op]) => op === 'CreateItem' || op === 'RespondToMeetingInvitation'), []);
  assert.deepEqual(h.journals, []);
}

test('Московская полночь: из списка в карточку и предпросмотр принятия без сдвига даты', async () => {
  const cached = {A: [{id, title: 'Семинар', a: '2030-07-31', b: '2030-08-01', dateOnly: true,
    organizer: {address: mail('organizer')}, guests: [{address: mail('A')}]}]};
  for (const [allDayDates, line] of [
    [{start: '2030-07-31', end: '2030-08-02'}, '2030-07-31 — 2030-08-01 (весь день)'],
    [null, '— (весь день)']
  ]) {
    const h = await open('', cached, {start: '2030-07-30T21:00:00Z', end: '2030-08-01T21:00:00Z', allDayDates});
    const {$} = h, [option] = $('event').querySelectorAll('option');
    assert.equal(option.textContent, `${new Date(2030, 6, 31, 12).toLocaleDateString()} (весь день) — Семинар (organizer@example.invalid)`);
    $('event').value = option.value;
    $('event').onchange();
    await $('loadEvent').onclick();
    const card = $('details').textContent;
    await $('verbs').children.find(b => b.dataset.action === 'accept').onclick();
    noWrites(h);
    assert.deepEqual(h.requests, [...lookup('A'), ...lookup('A')]);
    assert.deepEqual(h.calls, [['list', 'A'], ['inspect', 'A', 'calendar', id], ['preview', 'A']]);
    assert.equal($('review').hidden, false);
    assert.deepEqual([card, $('reviewText').textContent], [
      ['Семинар', 'Организатор: organizer@example.invalid', line, 'Отвечает: A@example.invalid'].join('\n'),
      ['Ящик отправителя: A@example.invalid', 'Ответ: Принять', 'Тема: Семинар', line,
        'Получатели: organizer@example.invalid', 'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n')
    ]);
  }
});

test('список приглашений: выбор по подписи при повторении 01:30 в America/Los_Angeles', async () => {
  const resolved = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const previous = process.env.TZ, originalZone = resolved();
  const zone = 'America/Los_Angeles';
  try {
    process.env.TZ = zone;
    assert.equal(resolved(), zone);
    const row = (id, a, b) => ({id, title: 'Созвон', a, b, dateOnly: false,
      organizer: {address: mail('organizer')}, guests: [{address: mail('A')}]});
    const first = row('pdt', '2026-11-01T08:30:00Z', '2026-11-01T08:45:00Z');
    const second = row('pst', '2026-11-01T09:30:00Z', '2026-11-01T09:45:00Z');
    const later = row('morning', '2026-11-01T17:00:00Z', '2026-11-01T17:15:00Z');
    const ordered = [first, second, later], starts = ordered.map(r => new Date(r.a));
    assert.deepEqual(starts.map(d => [d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getTimezoneOffset()]),
      [[10, 1, 1, 30, 420], [10, 1, 1, 30, 480], [10, 1, 9, 0, 480]]);
    assert.equal(starts[0].toLocaleString(), starts[1].toLocaleString());
    const offsets = ['UTC-07:00', 'UTC-08:00', 'UTC-08:00'];
    const times = starts.map((d, i) => `${d.toLocaleString()} ${offsets[i]}`);
    const expected = ordered.map((r, i) => [r.id, `${times[i]} — Созвон (organizer@example.invalid)`]);
    const h = await open('', {A: [second, later, first]});
    const {$} = h, options = $('event').querySelectorAll('option');
    assert.deepEqual(options.map(o => [o.value, o.textContent]), expected);
    const calls = [['list', 'A']], reads = [];
    for (const [i, [id, label]] of expected.entries()) {
      const selected = options.find(o => o.textContent === label);
      assert.ok(selected, label);
      $('event').value = selected.value;
      $('event').onchange();
      await $('loadEvent').onclick();
      assert.equal($('owner').value, 'A');
      assert.equal($('event').value, id);
      calls.push(['inspect', 'A', 'calendar', id]);
      reads.push(...lookup('A'));
      assert.deepEqual(h.calls, calls);
      assert.deepEqual(h.requests, reads);
      noWrites(h);
      assert.equal($('review').hidden, true);
      const finish = `${new Date(ordered[i].b).toLocaleString()} ${offsets[i]}`;
      assert.deepEqual($('details').textContent.split('\n'), [
        'Созвон', 'Организатор: organizer@example.invalid',
        `${times[i]} — ${finish} (часовой пояс компьютера: ${zone})`, 'Отвечает: A@example.invalid'
      ]);
    }
  } finally {
    process.env.TZ = previous ?? originalZone;
    if (previous === undefined) delete process.env.TZ;
    assert.equal(process.env.TZ, previous);
    assert.equal(resolved(), originalZone);
  }
});

for (const [zone, start, end, offset, local] of [
  ['America/Los_Angeles', '2026-12-20T03:00:00Z', '2026-12-20T04:00:00Z', 480, [19, 19, 0]],
  ['Asia/Kathmandu', '2026-12-19T20:00:00Z', '2026-12-19T21:00:00Z', -345, [20, 1, 45]]
]) {
  test(`список приглашений: порядок относительно местной полуночи 20 декабря (${zone})`, async () => {
    const resolved = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    const previous = process.env.TZ, originalZone = resolved();
    try {
      process.env.TZ = zone;
      assert.equal(resolved(), Intl.DateTimeFormat(undefined, {timeZone: zone}).resolvedOptions().timeZone);
      const instant = new Date(start), midnight = new Date(2026, 11, 20);
      assert.equal(instant.getTimezoneOffset(), offset);
      assert.equal(midnight.getTimezoneOffset(), offset);
      assert.deepEqual([instant.getDate(), instant.getHours(), instant.getMinutes()], local);
      const invite = {organizer: {address: mail('organizer')}, guests: [{address: mail('A')}]};
      const h = await open('', {A: [
        {...invite, id: 'day', title: 'Семинар', a: '2026-12-20', b: '2026-12-21', dateOnly: true},
        {...invite, id: 'timed', title: 'Созвон', a: start, b: end, dateOnly: false}
      ]});
      const {$} = h, options = $('event').querySelectorAll('option');
      const rendered = options.map(o => [o.value, o.textContent]);
      const calls = [['list', 'A']], reads = [];
      for (const [id, title] of [['timed', 'Созвон'], ['day', 'Семинар']]) {
        const selected = options.find(o => o.value === id);
        assert.ok(selected);
        $('event').value = selected.value;
        $('event').onchange();
        await $('loadEvent').onclick();
        calls.push(['inspect', 'A', 'calendar', id]);
        reads.push(...lookup('A'));
        assert.deepEqual(h.calls, calls);
        assert.deepEqual(h.requests, reads);
        noWrites(h);
        const details = $('details').textContent.split('\n');
        assert.equal(details[0], title);
        assert.equal(details[1], 'Организатор: organizer@example.invalid');
        assert.equal(details[3], 'Отвечает: A@example.invalid');
        if (id === 'day') assert.equal(details[2], '2026-12-20 — 2026-12-20 (весь день)');
        else assert.ok(details[2].startsWith(instant.toLocaleString()));
      }
      const day = ['day', `${midnight.toLocaleDateString()} (весь день) — Семинар (organizer@example.invalid)`];
      const suffix = zone === 'America/Los_Angeles' ? 'UTC-08:00' : 'UTC+05:45';
      const timed = ['timed', `${instant.toLocaleString()} ${suffix} — Созвон (organizer@example.invalid)`];
      assert.deepEqual(rendered, zone === 'America/Los_Angeles' ? [timed, day] : [day, timed]);
    } finally {
      process.env.TZ = previous ?? originalZone;
      if (previous === undefined) delete process.env.TZ;
      assert.equal(process.env.TZ, previous);
      assert.equal(resolved(), originalZone);
    }
  });
}

for (const [zone, midnight, late] of [
  ['America/Los_Angeles', [6, 30], [6, 31]],
  ['Europe/Moscow', [6, 31], [7, 1]]
]) {
  test(`список приглашений: календарная дата, местное время и смена ящика A → B → A (${zone})`, async () => {
    const resolved = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    const previous = process.env.TZ, originalZone = resolved();
    try {
      process.env.TZ = zone;
      assert.equal(resolved(), zone);
      const day = (month, date) => new Date(2030, month, date, 12).toLocaleDateString();
      const row = (key, id, title, a, b, dateOnly = false) => ({id, title, a, b, dateOnly,
        organizer: {address: mail(`org-${key}`)}, guests: [{address: mail(key)}]});
      const h = await open('', {
        A: [row('A', id, 'Семинар', '2030-07-31', '2030-08-01', true),
          row('A', 'midnight', 'Дежурство', '2030-07-31T00:00:00Z', '2030-07-31T01:00:00Z')],
        B: [row('B', id, 'Созвон', '2030-07-31T23:00:00Z', '2030-08-01T00:00:00Z')]
      });
      const {$} = h, rendered = [], calls = [], reads = [];
      for (const key of ['A', 'B', 'A']) {
        if (rendered.length) {
          $('owner').value = key;
          await $('owner').onchange();
        }
        assert.equal($('owner').value, key);
        assert.equal($('details').textContent, '');
        const options = $('event').querySelectorAll('option');
        rendered.push(options.map(o => [o.value, o.textContent]));
        const selected = options.find(o => o.value === id);
        assert.ok(selected);
        $('event').value = selected.value;
        $('event').onchange();
        await $('loadEvent').onclick();
        calls.push(['list', key], ['inspect', key, 'calendar', id]);
        reads.push(...lookup(key));
        assert.deepEqual(h.calls, calls);
        assert.deepEqual(h.requests, reads);
        noWrites(h);
        const details = $('details').textContent.split('\n');
        assert.equal(details[0], key === 'A' ? 'Семинар' : 'Созвон');
        assert.equal(details[1], `Организатор: ${mail(`org-${key}`)}`);
        assert.equal(details.includes(`Отвечает: ${mail(key)}`), true);
        assert.equal(details[2].includes('(весь день)'), key === 'A');
        if (key === 'A') assert.equal(details[2], '2030-07-31 — 2030-07-31 (весь день)');
      }
      const la = zone === 'America/Los_Angeles';
      const dutyStart = new Date('2030-07-31T00:00:00Z');
      assert.equal(dutyStart.getTimezoneOffset(), la ? 420 : -180);
      assert.equal(dutyStart < new Date(2030, 6, 31), la);
      const seminar = [id, `${day(6, 31)} (весь день) — Семинар (org-A@example.invalid)`];
      const callStart = new Date('2030-07-31T23:00:00Z');
      assert.equal(dutyStart.toLocaleDateString(), day(...midnight));
      assert.equal(callStart.toLocaleDateString(), day(...late));
      const suffix = la ? 'UTC-07:00' : 'UTC+03:00';
      const duty = ['midnight', `${dutyStart.toLocaleString()} ${suffix} — Дежурство (org-A@example.invalid)`];
      const a = la ? [duty, seminar] : [seminar, duty];
      const b = [[id, `${callStart.toLocaleString()} ${suffix} — Созвон (org-B@example.invalid)`]];
      assert.deepEqual(rendered, [a, b, a]);
    } finally {
      process.env.TZ = previous ?? originalZone;
      if (previous === undefined) delete process.env.TZ;
      assert.equal(process.env.TZ, previous);
      assert.equal(resolved(), originalZone);
    }
  });
}

for (const [entry, hash] of [['список', ''], ['контекст календаря', '#ctx-test'], ['письмо', '#mail-test']]) {
  test(`${entry}: фокус на готовом ответе и возврат на исходную кнопку`, async () => {
    const h = await open(hash), {$, focus, accept} = h;
    $('replyComment').value = 'Буду';
    await h.click();
    const text = $('reviewText').textContent;
    assert.match(text, /^Ящик отправителя: A@example\.invalid\nОтвет: Принять\nТема: .+ A\n/);
    assert.match(text, /Получатели: organizer@example\.invalid\n[\s\S]*Комментарий к ответу: Буду$/);
    assert.equal(focus.length, 1);
    assert.equal(focus[0].target, $('reviewHeading'));
    assert.deepEqual(focus[0], {target: $('reviewHeading'), review: true, controls: false,
      unlocked: true, text, send: 'Отправить ответ', live: true});
    await $('cancel').onclick();
    assert.equal(focus.length, 2);
    assert.equal(focus[1].target, accept);
    assert.ok(focus[1].live && focus[1].unlocked && focus[1].controls && !focus[1].review);
    noWrites(h);
  });

  test(`${entry}: смена owner.value без onchange не открывает ответ в другом ящике`, async () => {
    const h = await open(hash), {$} = h;
    const initial = hash.startsWith('#mail-') ? [] : lookup('A');
    assert.deepEqual(h.requests, initial);
    assert.match($('details').textContent, / A\n/);
    const calls = h.calls.slice();
    $('owner').value = 'B';
    await h.click();
    noWrites(h);
    assert.deepEqual(h.requests, initial);
    assert.deepEqual(h.calls, calls);
    assert.equal($('status').textContent, refusal);
    assert.equal($('review').hidden, true);
    await $('send').onclick();
    noWrites(h);
    assert.deepEqual(h.requests, initial);
    assert.deepEqual(h.calls, calls);
  });
}

for (const [reason, change] of [
  ['event.onchange', ({$}) => { $('event').value = ''; $('event').onchange(); }],
  ['owner.value без onchange', ({$}) => { $('owner').value = 'B'; }],
  ['resetReview', h => h.reset()]
]) {
  test(`${reason} во время meetReply: поздний ответ нельзя показать или отправить`, async () => {
    const h = await open(), {$, api, focus} = h;
    const reply = api.meetReply, calls = [...h.calls, ['preview', 'A']];
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    api.meetReply = async (...args) => { const result = await reply(...args); await wait; return result; };
    const done = h.click();
    await settle();
    assert.deepEqual(h.calls, calls);
    assert.equal($('send').disabled, true);
    change(h);
    release();
    await done;
    const hidden = $('review').hidden, controls = !$('controls').hidden, text = $('reviewText').textContent;
    await $('send').onclick();
    assert.deepEqual(h.calls, calls);
    noWrites(h);
    assert.ok(hidden && controls);
    assert.equal(text, '');
    assert.equal(focus.some(f => f.target === $('reviewHeading')), false);
  });
}

test('смена приглашения после открытия сводки отзывает подтверждение', async () => {
  const h = await open(), {$} = h;
  await h.click();
  assert.equal($('review').hidden, false);
  const calls = h.calls.slice();
  $('event').value = '';
  $('event').onchange();
  await $('send').onclick();
  noWrites(h);
  assert.deepEqual(h.calls, calls);
  assert.equal($('review').hidden, true);
  assert.equal($('controls').hidden, false);
});

test('Назад не вызывает focus у удалённой кнопки ответа', async () => {
  const h = await open(), {$, accept, focus} = h;
  await h.click();
  assert.equal($('review').hidden, false);
  $('verbs').replaceChildren();
  assert.equal(accept.isConnected, false);
  await $('cancel').onclick();
  assert.equal($('review').hidden, true);
  assert.equal(focus.some(f => f.target === accept), false);
  noWrites(h);
});

test('onchange ящика очищает карточку и отменяет открытый предпросмотр', async () => {
  const h = await open(), {$} = h;
  await h.click();
  assert.equal($('review').hidden, false, $('status').textContent);
  assert.match($('reviewText').textContent, /^Ящик отправителя: A@example\.invalid\n/);
  const calls = h.calls.slice();
  $('owner').value = 'B';
  await $('owner').onchange();
  assert.equal($('owner').value, 'B');
  assert.equal($('details').textContent, '');
  assert.deepEqual($('verbs').children, []);
  assert.equal($('replyCommentRow').hidden, true);
  assert.equal($('review').hidden, true);
  await h.click();
  await $('send').onclick();
  noWrites(h);
  assert.deepEqual(h.calls, [...calls, ['list', 'B']]);
  assert.deepEqual(h.requests, [...lookup('A'), ...lookup('A')]);
});
