// Классификация адресатов и подтверждение ответа в настоящем интерфейсе встреч.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const tick = () => new Promise(resolve => setImmediate(resolve));
const owner = 'user@dept.invalid';
const organizer = 'boss@outside.invalid';
const meeting = {subject: 'Совещание', start: '2030-01-15T09:00:00.000Z', end: '2030-01-15T10:00:00.000Z'};
const external = 'Внешние адреса (вне доменов организации): ';

async function harness({domains = ['dept.invalid'], createView, duplicate = false} = {}) {
  const els = new Map();
  const hidden = new Set(['personalForm', 'replyPanel', 'orgPanel', 'review']);
  function el() {
    return {
      value: '', textContent: '', hidden: false, disabled: false, checked: false,
      dataset: {}, children: [],
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      addEventListener(name, fn) { this['on' + name] = fn; },
      querySelectorAll() { return []; },
      setAttribute() {},
    };
  }
  function $(id) {
    if (!els.has(id)) {
      const node = el();
      node.hidden = hidden.has(id);
      if (id === 'orgRoster') node.tBodies = [el()];
      els.set(id, node);
    }
    return els.get(id);
  }
  const document = {getElementById: $, createElement: el, querySelectorAll: () => []};
  const calls = [];
  const create = (key, v) => ({
    kind: 'create', owner: key, subject: v.subject, start: v.start, end: v.end,
    recipients: [...v.required, ...v.optional, ...v.resources], resources: v.resources,
    token: 'tok-create', ...createView,
  });
  const methods = {
    inspect: () => ({cfg: {domains}, calendars: [{key: owner, mail: owner}]}),
    meetList: () => [{id: 'inv-1', title: meeting.subject, start: meeting.start, organizer}],
    meetInspect: () => ({...meeting, owner, organizer, actions: ['accept'], proposable: true}),
    meetReply: (key, _source, action, proposal) => ({
      ...meeting, owner: key, kind: 'reply', action, recipients: [organizer], proposal, token: 'tok-reply',
    }),
    meetConfirm: () => ({accepted: true, verified: true, duplicate}),
    availability: (_key, spec) => ({
      rows: [], choices: [{index: 0, start: spec.start, end: spec.end, optionalConflicts: []}],
    }),
    plannedCreate: create,
    meetCreate: create,
  };
  const ewsReader = new Proxy(methods, {
    get(target, name) {
      return async (...args) => {
        calls.push([name, ...args]);
        assert.ok(Object.hasOwn(target, name), `Неожиданный вызов API: ${String(name)}`);
        return target[name](...args);
      };
    },
  });
  const ctx = vm.createContext({document, browser: {ewsReader}, location: {hash: ''}});
  for (const script of ['roster-ui.js', 'planner-ui.js', 'organizer-ui.js', 'meetings.js']) {
    vm.runInContext(fs.readFileSync('xpi/' + script, 'utf8'), ctx, {filename: script});
  }
  await tick();
  assert.equal($('status').textContent, '');

  function summary() {
    assert.equal($('review').hidden, false, $('status').textContent);
    assert.ok(!calls.some(([name]) => name === 'meetConfirm'), 'предпросмотр не отправляет');
    return $('reviewText').textContent.split('\n');
  }
  async function reply(propose = false) {
    await $('tabReply').onclick();
    $('event').value = 'inv-1';
    await $('loadEvent').onclick();
    $('proposeOn').checked = propose;
    await $('verbs').children[0].onclick();
    return summary();
  }
  async function newMeeting(fields, planned = false) {
    for (const [id, value] of Object.entries({
      subject: meeting.subject, start: '2030-01-15T09:00', end: '2030-01-15T10:00', ...fields,
    })) $(id).value = value;
    if (planned) {
      $('planDate').value = '2030-01-15';
      $('planFrom').value = '09:00';
      $('planUntil').value = '10:00';
      $('planDuration').value = '60';
      await $('planCheck').onclick();
      assert.ok($('planChoices').children[0], $('status').textContent);
      await $('planChoices').children[0].onclick();
    }
    $('newForm').onsubmit({preventDefault() {}});
    await tick();
    return summary();
  }
  return {$, calls, reply, newMeeting};
}

const externalLines = lines => lines.filter(line => line.startsWith('Внешн'));

test('ответ на приглашение: внешний организатор указан как адресат', async () => {
  const h = await harness();
  const lines = await h.reply();
  assert.ok(lines.includes('Получатели: ' + organizer));
  assert.deepEqual(externalLines(lines), [external + organizer]);
});

test('запланированная встреча: внешний необязательный участник учтён без полей ролей в ответе API', async () => {
  const outside = 'guest@outside.invalid';
  const h = await harness({domains: ['DEPT.INVALID']});
  const lines = await h.newMeeting({required: 'colleague@dept.invalid', optional: outside}, true);
  const call = h.calls.find(([name]) => name === 'plannedCreate');
  assert.ok(call?.[3]?.spec, 'передана проверка выбранного слота');
  assert.deepEqual([...call[2].optional], [outside]);
  assert.ok(!h.calls.some(([name]) => name === 'meetCreate'));
  assert.deepEqual(externalLines(lines), [external + outside]);
});

test('ресурс и получатели без ролей объединяются без повторов независимо от регистра', async () => {
  const room = 'room@rooms.invalid';
  const guest = 'guest@outside.invalid';
  const h = await harness({createView: {
    recipients: [guest, 'GUEST@OUTSIDE.INVALID', room.toUpperCase()], resources: [room, 'other@rooms.invalid'],
  }});
  const addresses = externalLines(await h.newMeeting({required: guest, resources: room}));
  assert.equal(addresses.length, 1);
  assert.ok(addresses[0].startsWith(external));
  assert.deepEqual(addresses[0].slice(external.length).toLowerCase().split(', ').sort(),
    [guest, 'other@rooms.invalid', room].sort());
});

test('получатели и поля ролей учитываются вместе', async () => {
  const guest = 'guest@outside.invalid';
  const optional = 'observer@outside.invalid';
  const h = await harness({createView: {
    recipients: [guest], required: ['colleague@dept.invalid'], optional: [optional],
  }});
  const addresses = externalLines(await h.newMeeting({required: 'colleague@dept.invalid', optional}));
  assert.equal(addresses.length, 1);
  assert.ok(addresses[0].startsWith(external));
  assert.deepEqual(addresses[0].slice(external.length).split(', ').sort(), [guest, optional].sort());
});

test('без списка доменов внешний статус ответа неизвестен', async () => {
  for (const domains of [null, []]) {
    const h = await harness({domains});
    assert.deepEqual(externalLines(await h.reply()), [
      'Внешние адреса: статус неизвестен (список доменов организации не задан).',
    ]);
  }
});

test('подтверждённый повтор предложения времени не объявляется новой отправкой или одобрением', async () => {
  const h = await harness({duplicate: true});
  assert.ok((await h.reply(true)).some(line => line.startsWith('Предложу другое время:')));
  h.$('send').onclick();
  await tick();
  assert.deepEqual(h.calls.filter(([name]) => name === 'meetConfirm'), [['meetConfirm', 'tok-reply']]);
  assert.equal(h.$('review').hidden, true);
  assert.equal(h.$('status').textContent, 'Повторная отправка не выполнялась. Прежнее предложение другого времени было запросом; решение остаётся за организатором. Первоначальный результат проверен чтением. Запрошенное уведомление: boss@outside.invalid.');
});

test('проверка календаря после нового ответа не означает принятия предложения организатором', async () => {
  const h = await harness();
  await h.reply(true);
  h.$('send').onclick();
  await tick();
  assert.match(h.$('status').textContent, /принял запрос на другое время.*организатор/i);
  assert.match(h.$('status').textContent, /Изменение в календаре проверено/);
});
