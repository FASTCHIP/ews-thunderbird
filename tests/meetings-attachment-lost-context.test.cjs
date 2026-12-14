'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {A, openPage, form, small, oversize, wire, blocked, confirm} = require('./qa-grid176-review.test.cjs');

const rejection = name => `«${name}»: размер файла больше 50 МиБ.\nЧтобы продолжить, выберите файлы заново или уберите ненужное вложение.`;

function request(kind, subject, files) {
  const draft = {subject, body: '', location: '', busy: 'Busy', sensitivity: 'Normal', categories: [],
    start: new Date('2032-01-14T12:00').toISOString(), end: new Date('2032-01-14T13:00').toISOString(),
    attachments: files.map(wire)};
  if (kind === 'personal') draft.allDay = false;
  else Object.assign(draft, {required: ['guest@example.invalid'], optional: [], resources: []});
  return {kind, owner: A, draft};
}

// На стенде API подтверждения — единственная граница записи (POST); предпросмотр только записывает аргументы.
async function confirmOnly(h, options, token) {
  assert.deepEqual(h.confirmations, []);
  await confirm(h, options);
  await h.click('send');
  assert.deepEqual(h.confirmations, [token]);
}

test('встреча → личное → встреча: предупреждение перечисляет файлы, отказ остаётся у встречи', async () => {
  const h = await openPage(), f = form(h), p = form(h, 'personal');
  const subject = 'Встреча со сметой';
  const estimate = small('смета.txt', 'смета'), plan = small('план.txt', 'план');
  f.fill(subject);
  await f.pick(estimate, plan);
  assert.equal(f.status.textContent, 'Выбрано файлов: 2.');
  await f.pick(oversize('архив.bin'));
  await h.click('tabPersonal');
  assert.equal(p.panel.hidden, true);
  assert.equal(h.$('switchNotice').hidden, false);
  assert.equal(h.$('switchText').textContent, 'Сменить вкладку? Остальной черновик останется в памяти этой страницы. Вложения не сохранятся: «смета.txt», «план.txt». Отказ выбора вложений останется в этом черновике.');
  await h.click('switchStay');
  assert.deepEqual(f.names(), ['смета.txt', 'план.txt']);
  assert.equal(f.status.textContent, rejection('архив.bin'));
  await blocked(h, f);

  await h.click('tabPersonal');
  await h.click('switchConfirm');
  assert.equal(p.panel.hidden, false);
  assert.deepEqual(p.names(), []);
  assert.equal(p.status.textContent, '');
  assert.deepEqual(f.names(), []);
  await h.click('tabNew');
  assert.equal(f.subject.value, subject);
  assert.deepEqual(f.names(), []);
  assert.equal(f.status.textContent, rejection('архив.bin'));
  await blocked(h, f);
  await f.pick(estimate);
  assert.deepEqual(f.names(), ['смета.txt']);
  assert.equal(f.status.textContent, 'Выбрано файлов: 1.');
  await f.preview();
  assert.deepEqual(h.requests, [request('create', subject, [estimate])]);
  await confirmOnly(h, {subject, files: [estimate]}, 'qa-1');
});

test('удаление лишнего файла после отказа не даёт подтвердить старый договор', async () => {
  const h = await openPage(), f = form(h), subject = 'Замена договора';
  const old = small('договор.txt', 'версия 1'), fresh = small('договор.txt', 'версия 2');
  f.fill(subject);
  await f.pick(old, small('лишнее.txt'));
  await f.pick(oversize(old.name), small('приложение.txt'));
  assert.deepEqual(f.names(), ['договор.txt', 'лишнее.txt']);
  assert.equal(f.status.textContent, rejection('договор.txt'));
  f.remove('лишнее.txt');
  assert.deepEqual(f.names(), ['договор.txt']);
  assert.equal(f.status.textContent, rejection('договор.txt'));
  await blocked(h, f);
  assert.equal(f.status.textContent, rejection('договор.txt'));
  await f.pick(fresh);
  assert.deepEqual(f.names(), ['договор.txt']);
  assert.equal(f.status.textContent, '«договор.txt»: прежнее вложение заменено.\nВыбрано файлов: 1.');
  await f.preview();
  assert.deepEqual(h.requests, [request('create', subject, [fresh])]);
  await confirmOnly(h, {subject, files: [fresh]}, 'qa-1');
});

for (const kind of ['create', 'personal']) {
  test(`${kind}: «Назад» возвращает имя и статус, повторный предпросмотр содержит те же байты`, async () => {
    const h = await openPage(), f = form(h, kind), subject = 'Повтор после возврата';
    if (kind === 'personal') await h.click('tabPersonal');
    const keep = small('оставить.txt', 'содержимое');
    f.fill(subject);
    await f.pick(keep, small('убрать.txt'));
    f.remove('убрать.txt');
    assert.deepEqual(f.names(), ['оставить.txt']);
    assert.equal(f.status.textContent, 'Убрано: убрать.txt.');
    const expected = request(kind, subject, [keep]);
    await f.preview();
    assert.deepEqual(h.requests, [expected]);
    assert.deepEqual(h.confirmations, []);
    await h.click('cancel');
    assert.equal(h.$('review').hidden, true);
    assert.equal(h.$('status').textContent, 'Ничего не отправлено.');
    assert.deepEqual(f.names(), ['оставить.txt']);
    assert.equal(f.status.textContent, 'Убрано: убрать.txt.');
    await h.click('send');
    assert.deepEqual(h.confirmations, []);
    await f.preview();
    assert.deepEqual(h.requests, [expected, expected]);
    await confirmOnly(h, {kind, subject, files: [keep]}, 'qa-2');
    assert.deepEqual(f.names(), []);
    assert.equal(f.status.textContent, '');
  });
}
