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

async function open(hash = '') {
  const {$, document} = dom();
  const requests = [], calls = [], journals = [];
  const boxes = new Map(['A', 'B'].map(key => [key, {key, hash: key, email: mail(key), ready: true,
    c: {getProperty: () => false}, rows: [{id}]}]));
  const item = box => ({id, ck: `ck-${box.key}`, uid: `uid-${box.key}`, kind: 'calendar',
    folder: 'calendar', itemType: 'Single', isMeeting: true, org: mail('organizer'),
    guests: [box.email], mine: 'NoResponseReceived', actions: ['accept'], subject: `Встреча ${box.key}`, start, end});
  const source = {kind: 'request', internetId: '<invite@example.invalid>'};
  const api = {
    inspect: async () => ({calendars: [...boxes.values()].map(b => ({key: b.key, mail: b.email}))}),
    meetList: async key => { calls.push(['list', key]); return [{id, start}]; },
    meetContext: async () => ({kind: 'reply', key: 'A', id}),
    meetMail: async () => ({key: 'A', source, info: {subject: 'Письмо A', owner: mail('A'),
      organizer: mail('organizer'), actions: ['accept'], start, end}}),
    async meetInspect(key, s) { calls.push(['inspect', key]); return controller.inspectInvitation(key, s); },
    async meetReply(key, s, ...args) { calls.push(['preview', key]); return controller.previewReply(key, s, ...args); },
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
      if (op === 'GetItem') return item(box);
      assert.fail(`Неожиданный запрос: ${op}`);
    }});
  load('meetings');
  await settle();
  if (!hash) {
    $('owner').value = 'A';
    await $('owner').onchange();
    await $('tabReply').onclick();
    $('event').value = id;
    await $('loadEvent').onclick();
  }
  const accept = $('verbs').children.find(button => button.dataset.action === 'accept');
  assert.ok(accept, $('status').textContent);
  return {$, requests, calls, journals, click: accept.onclick};
}

function noWrites(h) {
  assert.deepEqual(h.requests.filter(([op]) => op === 'CreateItem' || op === 'RespondToMeetingInvitation'), []);
  assert.deepEqual(h.journals, []);
}

for (const [entry, hash] of [['список', ''], ['контекст календаря', '#ctx-test'], ['письмо', '#mail-test']]) {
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
