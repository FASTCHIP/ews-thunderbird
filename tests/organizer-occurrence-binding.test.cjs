const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const organizerSource = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const meetingsSource = fs.readFileSync('xpi/meetings.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'occurrence-1';
const date = '2030-02-01';
const audience = 'SendToNone';
const old = {subject: 'Планёрка', location: '', start: `${date}T09:00:00Z`, end: `${date}T10:00:00Z`};

function harness() {
  const elements = new Map();
  const bindings = [];
  const calls = [];
  const reads = [];
  function element(id) {
    let onclick;
    const listeners = new Set();
    return {
      value: '', textContent: '', hidden: false, disabled: false, dataset: {}, children: [],
      get selectedOptions() { return this.children.filter(n => n.value === this.value).slice(0, 1); },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      get onclick() { return onclick; },
      set onclick(fn) { bindings.push([id, 'onclick']); onclick = fn; },
      addEventListener(type, fn) {
        if (type === 'click') { bindings.push([id, type]); listeners.add(fn); }
      },
      async click() {
        assert.equal(this.disabled, false);
        const event = {type: 'click', target: this, currentTarget: this};
        await Promise.all([onclick, ...listeners].filter(Boolean).map(fn => fn.call(this, event)));
      },
    };
  }
  function $(id) {
    if (!elements.has(id)) elements.set(id, element(id));
    return elements.get(id);
  }
  $('orgPanel').hidden = $('replyPanel').hidden = $('personalForm').hidden = $('review').hidden = true;
  $('orgRoster').tBodies = [element()];
  const document = {getElementById: $, createElement: () => element(), querySelectorAll: () => []};
  const preview = (method, kind) => async (key, item, input) => {
    calls.push([method, key, item]);
    return {kind, owner: key, subject: old.subject, old, date: input.date, audience: input.audience,
      index: 2, notify: false, token: kind, ...input.change};
  };
  const api = {
    inspect: async () => ({calendars: [{key: owner, mail: owner}]}),
    refresh: async key => { reads.push(['refresh', key]); },
    orgList: async key => {
      reads.push(['orgList', key]);
      return {items: [{id, start: old.start, title: old.subject}], pending: []};
    },
    occPending: async () => [],
    occPreview: preview('occPreview', 'occurrence'),
    occCancelPreview: preview('occCancelPreview', 'occCancel'),
  };
  const ctx = vm.createContext({document, browser: {ewsReader: api}, location: {hash: ''}, $,
    RosterUI: {bind() {}, clear() {}, changed: () => false},
    PlannerUI: {bind() {}, setEdit() {}, clearResults() {}, wallState: () => 'valid'},
  });
  vm.runInContext(organizerSource, ctx, {filename: 'organizer-ui.js'});
  const loadMeetings = async () => {
    vm.runInContext(meetingsSource, ctx, {filename: 'meetings.js'});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal($('status').textContent, '');
  };
  return {$, ctx, bindings, calls, reads, loadMeetings};
}

test('кнопки экземпляра привязывает только meetings.js, один клик — один предпросмотр', async () => {
  const {$, ctx, bindings, calls, reads, loadMeetings} = harness();
  const occurrenceBindings = () => bindings.filter(([id]) => id === 'occPreview' || id === 'occCancelPreview');
  ctx.OrganizerUI.bind();
  assert.deepEqual(occurrenceBindings(), []);
  await loadMeetings();
  assert.deepEqual(occurrenceBindings(), [['occPreview', 'onclick'], ['occCancelPreview', 'onclick']]);
  await $('tabOrg').click();
  $('orgEvent').value = id;
  assert.equal($('orgEvent').selectedOptions[0].dataset.start, old.start);
  $('occDate').value = date;
  $('occAudience').value = audience;
  $('occStart').value = `${date}T13:00`;
  $('occEnd').value = `${date}T14:00`;

  await $('occPreview').click();
  assert.deepEqual(calls, [['occPreview', owner, id]]);
  assert.deepEqual(reads, [['orgList', owner], ['refresh', owner], ['orgList', owner]]);
  assert.match($('reviewText').textContent, /^Изменение только этого экземпляра серии\n/);
  assert.ok($('reviewText').textContent.includes(`Экземпляр: ${date} (номер 2 в серии)`));
  assert.match($('reviewText').textContent, /^Будет: .+/m);
  assert.equal($('review').hidden, false);

  await $('cancel').click(); // Закрываем первый предпросмотр, не отправляя его.
  await $('occCancelPreview').click();
  assert.deepEqual(calls, [['occPreview', owner, id], ['occCancelPreview', owner, id]]);
  assert.deepEqual(reads.slice(3), [['refresh', owner], ['orgList', owner]]);
  assert.match($('reviewText').textContent, /^Отмена только этого экземпляра серии\n/);
  assert.equal($('review').hidden, false);
});

test('удалённые функции не объявлены, подтверждения обновления и отмены встречи сохранены', async () => {
  const {$, ctx, loadMeetings} = harness();
  for (const name of ['occDraft', 'prepareOcc', 'reviewOcc']) {
    assert.equal(vm.runInContext(`typeof ${name}`, ctx), 'undefined');
    assert.equal(Object.hasOwn(ctx, name), false);
    // Глобальная проверка не видит локальные объявления внутри OrganizerUI.
    assert.doesNotMatch(organizerSource, new RegExp(`\\b${name}\\b`));
  }
  assert.deepEqual(Object.keys(ctx.OrganizerUI), ['bind', 'reset', 'list', 'open', 'review', 'isAction', 'finish', 'unsavedEdit']);
  await loadMeetings();
  const view = {owner, old, recipients: ['guest@dept.invalid'], resources: []};

  ctx.OrganizerUI.review({...view, ...old, kind: 'change', subject: 'Новая тема'});
  assert.match($('reviewText').textContent, /^Обновление существующей встречи\n/);
  assert.match($('reviewText').textContent, /^Тема: Новая тема$/m);
  assert.equal($('send').textContent, 'Отправить обновление всем');
  assert.equal($('review').hidden, false);

  await $('cancel').click();
  ctx.OrganizerUI.review({...view, kind: 'cancel', reason: 'Перенос'});
  assert.match($('reviewText').textContent, /^Отмена встречи для всех участников\n/);
  assert.match($('reviewText').textContent, /^Причина: Перенос$/m);
  assert.equal($('send').textContent, 'Отменить встречу и уведомить всех');
  assert.equal($('review').hidden, false);
});

test('Изменение одиночной встречи: внешние адреса показаны отдельной строкой один раз', async () => {
  const {$, ctx, loadMeetings} = harness();
  ctx.browser.ewsReader.inspect = async () => ({calendars: [{key: owner, mail: owner}], cfg: {domains: ['dept.invalid']}});
  await loadMeetings();
  const external = 'guest@outside.invalid';
  ctx.review({...old, old, owner, kind: 'change', subject: 'Новая тема', recipients: [guest, external], resources: []});
  const text = $('reviewText').textContent;
  assert.match(text, /^Обновление существующей встречи\n/);
  assert.deepEqual(text.split('\n').filter(line => /^Внешн/.test(line)),
    [`Внешние адреса (вне доменов организации): ${external}`]);
  assert.doesNotMatch(text, /\n\n/);
});

const guest = 'guest@dept.invalid', room = 'room@dept.invalid';
const roster = [{email: guest, role: 'Required'}, {email: room, role: 'Resource'}];
const all = 'SendToAllAndSaveCopy';

function controllerHarness(overrides = {}) {
  const master = {id: 'series', ck: 'master-key', folder: 'calendar', uid: 'series-uid',
    itemType: 'RecurringMaster', organizer: owner, subject: old.subject, guests: [guest, room],
    start: old.start, end: old.end, recurrence: {type: 'Daily', interval: 1}};
  const occ = {id, ck: 'instance-key', folder: master.folder, uid: master.uid, itemType: 'Exception',
    seriesId: master.id, organizer: owner, recurrenceId: old.start, start: old.start, end: old.end};
  const detail = {id, ck: occ.ck, folder: occ.folder, uid: occ.uid, type: occ.itemType, org: owner,
    mine: 'Organizer', allDay: false, meeting: true, sent: true, cancelled: false,
    modify: true, remove: true, complete: true, att: roster, ...overrides};
  const seriesDetail = {...detail, id: master.id, ck: master.ck, type: master.itemType,
    complete: true, att: roster, modify: true, remove: true};
  const reads = [];
  let tokens = 0;
  const W = {seriesRequest: item => item, series: (_, item) => item === id ? occ : master,
    occurrenceReadRequest: (item, ck, index) => ({item, ck, index}), occurrenceRead: () => occ};
  const O = {detailXml: item => ({detail: item}), detail: (_, response) => response};
  const ctx = vm.createContext({MeetingWire: W, OrganizerWire: O, Ews: {Fault: class extends Error {
    constructor(code) { super(code); this.code = code; }
  }}});
  for (const file of ['meeting-controller.js', 'organizer-controller.js', 'occurrence-controller.js']) {
    vm.runInContext(fs.readFileSync(`xpi/${file}`, 'utf8'), ctx, {filename: file});
  }
  const ctl = new ctx.OccurrenceController({uuid: () => `token-${++tokens}`});
  ctl.owned = async () => master.folder;
  ctl.slot = () => ({index: 2, start: old.start});
  ctl.io = async key => {
    assert.equal(key, owner);
    return {b: {email: owner}, read: async (op, req) => {
      assert.equal(op, 'GetItem');
      if (req.detail) {
        reads.push(req.detail);
        assert.ok([id, master.id].includes(req.detail));
        return req.detail === id ? detail : seriesDetail;
      }
      return req;
    }};
  };
  const preview = (cancel = false) => cancel ? ctl.occCancelPreview(owner, id, {date, audience: all}) :
    ctl.occPreview(owner, id, {date, audience: all,
      change: {start: `${date}T11:00:00.000Z`, end: `${date}T12:00:00.000Z`}});
  return {ctl, reads, preview, tokens: () => tokens};
}

async function refusesOccurrence(overrides, code, cancel = false, reads = [id]) {
  const h = controllerHarness(overrides);
  await assert.rejects(h.preview(cancel), {code});
  assert.equal(h.tokens(), 0);
  assert.equal(h.ctl.previews.size, 0);
  assert.deepEqual(h.reads, reads);
}

test('неполный состав экземпляра блокирует рассылку при изменении и отмене', async () => {
  for (const cancel of [false, true]) await refusesOccurrence({complete: false}, 'RosterInvalid', cancel);
});

test('состав экземпляра отличается от мастера по адресу или роли — рассылка запрещена', async () => {
  const different = [[{email: 'other@dept.invalid', role: 'Required'}, roster[1]],
    [roster[0], {email: room, role: 'Optional'}]];
  for (const att of different) for (const cancel of [false, true])
    await refusesOccurrence({att}, 'RosterInvalid', cancel, [id, 'series']);
});

test('без подтверждённого Modify экземпляр нельзя изменить с рассылкой', async () => {
  await refusesOccurrence({modify: undefined}, 'OrganizerRights');
});

test('без подтверждённого Delete экземпляр нельзя отменить с рассылкой', async () => {
  await refusesOccurrence({remove: false}, 'OrganizerRights', true);
});

test('одного состава мастера недостаточно для рассылки', async () => {
  await refusesOccurrence({att: []}, 'RosterInvalid');
});

test('подтверждённые получатели экземпляра включают ресурс; состав мастера справочный', async () => {
  const h = controllerHarness({att: [...roster].reverse()});
  for (const cancel of [false, true]) {
    const v = await h.preview(cancel);
    assert.ok(v.token);
    assert.equal(v.notify, true);
    assert.equal(v.audience, all);
    assert.deepEqual(Array.from(v.recipients), [room, guest]);
    assert.deepEqual(Array.from(v.resources), [room]);
    assert.deepEqual(Array.from(v.masterRoster.addresses), [guest, room]);
    assert.match(v.masterRoster.label, /справочно, не список рассылки/);
  }
  assert.equal(h.tokens(), 2);
  assert.deepEqual(h.reads, [id, 'series', id, 'series']);
});
