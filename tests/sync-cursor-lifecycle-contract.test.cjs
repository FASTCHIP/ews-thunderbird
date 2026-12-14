'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const scripts = ['core.js', 'meeting-wire.js', 'api.js'].map(name => {
  const path = `xpi/${name}`;
  return new vm.Script(readFileSync(path, 'utf8'), { filename: path });
});
const day = 86_400_000;
const noon = Date.parse('2026-12-10T12:00:00Z');
const owner = '4'.repeat(64);
const key = 'fixture-binding';
const calendar = 'fixture-calendar';
const cachePath = `local/${owner}.json`;
const journalPath = `local/${owner}.sendlog`;
const journal = '{"version":1,"owner":"' + owner + '","entries":{}}';
const fullRead = ['GetFolder', 'FindItem', 'GetItem'];
const withBootstrap = [...fullRead, 'SyncFolderItems'];
const plain = value => JSON.parse(JSON.stringify(value));

function bounds(now = noon) {
  const midnight = Date.parse(new Date(now).toISOString().slice(0, 10));
  return { start: midnight - 30 * day, end: midnight + 366 * day };
}

function coverage(now) {
  const { start: from, end: to } = bounds(now);
  return { from, to, covered: [{ from, to }], complete: true };
}

function cursor(syncState, now, folder = calendar) {
  return { folder, ...bounds(now), syncState };
}

function row(id, ck, title) {
  return {
    id, ck, title, a: '2026-12-12T10:00:00.000Z', b: '2026-12-12T11:00:00.000Z',
    dateOnly: false, location: '', description: '', privacy: '', busy: '', cancelled: false,
    organizer: null, guests: [], itemType: 'Single', startTz: ''
  };
}
const alpha = row('alpha', 'rev-a', 'Первая встреча');
const beta = row('beta', 'rev-b', 'Вторая встреча');
const legacyRows = [{ ...alpha, ck: 'old-a' }, { ...beta, ck: 'old-b' }];
const updated = { ...alpha, ck: 'rev-delta', title: 'Новое название' };
const gamma = row('gamma', 'rev-c', 'Новая встреча');

// Негативный контроль: без запроса курсора упадут проверка withBootstrap в
// expectTrace и проверка сохранённых курсоров expectCursor. Если убрать сверку
// окна или фактической папки на пути к дельте, соответствующие сценарии
// получат SyncFolderItems с SyncState вместо FindItem/GetItem и bootstrap:
// покраснеют проверки порядка и отсутствия SyncState в expectTrace.
function fixture({ version = '140.15.0', cachedSync, refusal, folder = calendar, probeConflict = false, probeExtra,
  deltaFields, onFind } = {}) {
  let now = noon;
  let serverRows = [alpha, beta];
  let serial = 0;
  const snapshot = { schema: 2, owner, at: noon - day, rows: legacyRows,
    coverage: { ...coverage(), calls: 1 }, sync: cachedSync };
  const files = new Map([[cachePath, JSON.stringify(snapshot)], [journalPath, journal]]);
  const fileOps = [], attempts = [], wire = [], events = [], replies = new Map();
  const bindingStateAtBootstrap = [];
  const w = {
    TextEncoder, TextDecoder, AbortController,
    DOMParser: class {
      parseFromString(text, mime) {
        assert.equal(mime, 'application/xml');
        assert.ok(replies.has(text), 'ответ подготовлен заглушкой транспорта');
        return { documentElement: replies.get(text) };
      }
    }
  };
  const host = {
    ExtensionCommon: { ExtensionAPI: class {} }, ExtensionUtils: { ExtensionError: class extends Error {} },
    cal: { createDateTime: () => ({}), dtz: { defaultTimezone: { tzid: 'UTC' } } },
    CalEvent: class {
      setProperty() {}
      makeImmutable() {}
      get icalString() { return this.title; }
    },
    setTimeout, clearTimeout
  };
  const ctx = vm.createContext({
    URL, OrganizerController: class {}, OccurrenceController: class {},
    Date: class extends Date { static now() { return now; } },
    ChromeUtils: { importESModule: () => host },
    Services: { wm: { getMostRecentWindow: () => w }, io: { offline: false },
      appinfo: { version }, vc: { compare: (a, b) => a.localeCompare(b, 'en', { numeric: true }) } },
    PathUtils: { join: (...parts) => parts.join('/') },
    IOUtils: {
      async stat(path) { return { size: Buffer.byteLength(files.get(path)) }; },
      async readJSON(path) { return JSON.parse(files.get(path)); },
      async write(path, bytes) {
        fileOps.push(['write', path]);
        files.set(path, new TextDecoder().decode(bytes));
      },
      async remove(path) { fileOps.push(['remove', path]); files.delete(path); }
    }
  });
  for (const script of scripts) script.runInContext(ctx);
  const { Ews: E, cacheSync } = vm.runInContext('makeEwsRuntime(URL)', ctx);
  const { soap, m, t } = E;
  function element(namespaceURI, localName, content = [], attrs = {}) {
    return {
      namespaceURI, localName, children: typeof content === 'string' ? [] : content,
      textContent: typeof content === 'string' ? content : '',
      getAttribute: name => attrs[name] ?? null, getElementsByTagNameNS: () => []
    };
  }
  const message = (...args) => element(m, ...args);
  const type = (...args) => element(t, ...args);
  const id = r => type('ItemId', [], { Id: r.id, ChangeKey: r.ck });
  const item = r => type('CalendarItem', [id(r), type('Subject', r.title), type('Start', r.a),
    type('End', r.b), type('CalendarItemType', r.itemType), type('IsAllDayEvent', 'false'),
    type('IsCancelled', 'false')]);
  const readState = xml => /<m:SyncState>([^<]*)<\/m:SyncState>/.exec(xml)?.[1];

  const c = { mItems: {}, getProperty: () => null, startBatch() {}, endBatch() {},
    observers: { notify(name, args) { events.push([name, args?.[0]?.id]); } } };
  const b = { key, hash: owner, email: 'fixture@example.invalid', url: 'https://fixture.invalid/ews',
    auth: 'system', rows: [], last: 0, backoff: 0, ready: true, c };
  const api = Object.assign(new ctx.ewsReader(), {
    E, cacheSync, closed: false, cacheDir: 'local', bindings: new Map([[key, b]]),
    cacheQueues: new Map(), async ensure() {},
    async call(binding, auth, op, body) {
      attempts.push({ op, body });
      if (op === 'SyncFolderItems' && readState(body) === undefined) {
        bindingStateAtBootstrap.push({ folder: binding.folder, sync: binding.sync });
        if (refusal === 'Unavailable') throw new E.Fault(refusal);
      }
      return ctx.ewsReader.prototype.call.call(this, binding, auth, op, body);
    }
  });

  // Никакого реального fetch: SOAP-ответы представлены синтетическими DOM-узлами.
  w.fetch = async (url, { method, headers, body }) => {
    assert.equal(url, b.url);
    assert.equal(method, 'POST');
    const op = headers.SOAPAction.slice(m.length + 2, -1);
    wire.push({ op, body });
    let fields, code = 'NoError';
    switch (op) {
      case 'GetFolder':
        fields = [message('Folders', [type('CalendarFolder', [type('FolderId', [], { Id: folder })])])];
        break;
      case 'FindItem':
        onFind?.(b, JSON.parse(files.get(cachePath)));
        fields = [message('RootFolder', [type('Items', serverRows.map(r => type('CalendarItem', [id(r)])))],
          { TotalItemsInView: String(serverRows.length), IncludesLastItemInRange: 'true' })];
        break;
      case 'GetItem': {
        const ids = [...body.matchAll(/<t:ItemId Id="([^"]+)"/g)].map(match => match[1]);
        fields = [message('Items', serverRows.filter(r => ids.includes(r.id)).map(item))];
        break;
      }
      case 'SyncFolderItems': {
        if (refusal === 'ErrorInvalidOperation') {
          code = refusal;
          fields = [];
          break;
        }
        const state = message('SyncState', `cursor-${++serial}==`);
        if (readState(body) !== undefined && deltaFields) {
          fields = [state, ...deltaFields({ message, type, item })];
          break;
        }
        fields = [state, message('IncludesLastItemInRange', 'true'),
          message('Changes', readState(body) === undefined
            // Проба (SyncFolderItems без курсора): перечисляет уже прочитанные строки с теми же
            // версиями — согласованный снимок, из которого курсор можно выдавать. Вариант
            // probeConflict моделирует изменение, случившееся между чтением и пробой: тогда
            // курсор выдавать нельзя (проверяется отдельным сценарием).
            ? (probeConflict ? [type('Delete', [id(beta)]), type('Create', [item(gamma)])]
              : [...serverRows, ...(probeExtra ? [probeExtra] : [])].map(r => type('Create', [item(r)])))
            : [type('Update', [item(updated)]), type('Delete', [id(beta)]), type('Create', [item(gamma)])])];
        break;
      }
      default:
        assert.fail(`Неожиданный запрос: ${op}`);
    }
    const result = message(`${op}ResponseMessage`, [message('ResponseCode', code), ...fields],
      { ResponseClass: code === 'NoError' ? 'Success' : 'Error' });
    const marker = `fixture-reply-${wire.length}`;
    replies.set(marker, element(soap, 'Envelope', [element(soap, 'Body', [
      message(`${op}Response`, [message('ResponseMessages', [result])])
    ])]));
    return new Response(marker);
  };
  return { b, files, fileOps, attempts, wire, events, bindingStateAtBootstrap,
    restore: () => api.restore(b), refresh: () => api.refresh(key), clear: () => api.clearCache(key),
    disk: () => JSON.parse(files.get(cachePath)), tick: () => { now += day; },
    setRows: rows => { serverRows = rows; } };
}

function expectTrace(f, offset, operations, { state, folder = calendar } = {}) {
  const slice = f.attempts.slice(offset);
  assert.deepEqual(slice.map(r => r.op), operations, 'порядок и число операций за refresh');
  for (const { body } of slice.filter(r => r.op === 'SyncFolderItems')) {
    assert.ok(body.includes(`<m:SyncFolderId><t:FolderId Id="${folder}"/></m:SyncFolderId>`));
    if (state === undefined) assert.doesNotMatch(body, /<\/?(?:[\w.-]+:)?SyncState\b/);
    else assert.ok(body.includes(`<m:SyncState>${state}</m:SyncState>`), 'передан прежний курсор');
  }
}

function expectRows(f, expected) {
  const sorted = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sorted(plain(f.b.rows)), sorted(expected), 'строки привязки без дублей');
  assert.deepEqual(sorted(f.disk().rows), sorted(expected), 'строки файла без дублей');
  assert.deepEqual(Object.entries(f.b.c.mItems).map(([id, event]) => [id, event.title]).sort(),
    expected.map(r => [`ews:${r.id}`, r.title]).sort(), 'опубликованные события');
}

function expectCoverage(f, now) {
  // calls — счётчик запросов, а не покрытие дат.
  const interval = ({ calls, ...rest }) => rest;
  assert.deepEqual(interval(plain(f.b.coverage)), coverage(now));
  assert.deepEqual(interval(f.disk().coverage), coverage(now));
}

function expectCursor(f, expected) {
  assert.deepEqual(plain(f.b.sync), expected, 'единственный текущий курсор привязки');
  assert.deepEqual(f.disk().sync, expected, 'единственный текущий курсор на диске');
}

function expectNoCursor(f) {
  assert.equal(Object.hasOwn(f.b, 'sync'), false);
  assert.equal(Object.hasOwn(f.disk(), 'sync'), false);
}

test('140.15.0: старый кэш → полный снимок с bootstrap → дельта с сохранённым курсором', async () => {
  const f = fixture();
  await f.restore();
  expectRows(f, legacyRows);
  expectCoverage(f);
  expectNoCursor(f);
  const before = f.events.length;

  const first = await f.refresh();
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCoverage(f);
  expectCursor(f, cursor('cursor-1=='));

  const second = await f.refresh();
  assert.ok(second > first, 'дельта опубликовала новый снимок');
  expectTrace(f, withBootstrap.length, ['GetFolder', 'SyncFolderItems'], { state: 'cursor-1==' });
  expectRows(f, [updated, gamma]);
  expectCoverage(f);
  expectCursor(f, cursor('cursor-2=='));
  assert.deepEqual(f.events.slice(before).filter(([name]) => name !== 'onLoad').sort(), [
    ['onAddItem', 'ews:gamma'], ['onDeleteItem', 'ews:beta'], ['onModifyItem', 'ews:alpha']
  ]);
});

for (const [label, invalid] of [
  ['другое окно', cursor('saved==', noon - day)],
  ['пустой', cursor('')],
  ['с пробелами', cursor(' saved == ')]
]) {
  test(`Курсор из кэша (${label}) не отправляется как дельта`, async () => {
    const f = fixture({ cachedSync: invalid });
    await f.restore();
    expectRows(f, legacyRows);
    await f.refresh();
    expectTrace(f, 0, withBootstrap);
    expectRows(f, [alpha, beta]);
    expectCursor(f, cursor('cursor-1=='));
  });
}

test('Курсор другой папки отвергается после GetFolder', async () => {
  const f = fixture({ cachedSync: cursor('other-folder==', noon, 'retired-calendar') });
  await f.restore();
  assert.equal(f.b.sync?.folder, 'retired-calendar', 'курсор загружен до проверки серверной папки');
  await f.refresh();
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  assert.equal(f.b.folder, calendar);
});

test('163.0: два чтения сохраняют строки и статус, попыток SyncFolderItems нет', async () => {
  const f = fixture({ version: '163.0' });
  await f.restore();
  expectRows(f, legacyRows);
  assert.equal(f.b.status, 'Последняя копия');
  await f.refresh();
  expectTrace(f, 0, fullRead);
  expectRows(f, [alpha, beta]);
  expectCoverage(f);
  expectNoCursor(f);
  const status = f.b.status;
  assert.equal(status, 'Синхронизировано');

  await assert.rejects(f.refresh(), { code: 'NoPublication' });
  expectTrace(f, fullRead.length, ['GetFolder', 'FindItem']);
  assert.equal(f.wire.some(r => r.op === 'SyncFolderItems'), false);
  expectRows(f, [alpha, beta]);
  expectCoverage(f);
  expectNoCursor(f);
  assert.equal(f.b.status, status);
});

test('clearCache удаляет снимок, следующий refresh получает новый курсор полным чтением', async () => {
  const f = fixture();
  await f.restore();
  await f.refresh();
  expectTrace(f, 0, withBootstrap);
  expectCursor(f, cursor('cursor-1=='));
  await f.clear();
  assert.equal(f.files.has(cachePath), false);
  assert.ok(f.fileOps.some(([op, path]) => op === 'remove' && path === cachePath));
  assert.equal(f.b.rows.length, 0);
  assert.equal(f.b.coverage, null);
  assert.equal(Object.hasOwn(f.b, 'sync'), false);
  assert.deepEqual(Object.keys(f.b.c.mItems), []);
  await f.refresh();
  expectTrace(f, withBootstrap.length, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCursor(f, cursor('cursor-2=='));
  assert.equal(f.files.get(journalPath), journal);
});

for (const refusal of ['Unavailable', 'ErrorInvalidOperation']) {
  test(`Отказ bootstrap (${refusal}) не меняет привязку курсора и не мешает публикации`, async () => {
    const f = fixture({ refusal });
    await f.restore();
    // FolderId уже известен, но курсора нет: проверяем, что отказ не трогает эти поля.
    f.b.folder = calendar;
    const before = { folder: f.b.folder, sync: f.b.sync };
    let stamp = 0;
    for (const [i, rows] of [[alpha, beta], [updated, beta]].entries()) {
      f.setRows(rows);
      const next = await f.refresh();
      assert.ok(next > stamp, 'полное чтение опубликовано несмотря на отказ');
      stamp = next;
      expectTrace(f, i * withBootstrap.length, withBootstrap);
      expectRows(f, rows);
      expectNoCursor(f);
      assert.equal(f.b.folder, before.folder);
      assert.equal(f.b.status, 'Синхронизировано');
    }
    assert.deepEqual(f.bindingStateAtBootstrap, [before, before]);
    assert.deepEqual(f.wire.map(r => r.op), refusal === 'Unavailable'
      ? [...fullRead, ...fullRead] : [...withBootstrap, ...withBootstrap]);
    assert.deepEqual(f.fileOps, [['write', cachePath], ['write', cachePath]]);
    assert.equal(f.files.get(journalPath), journal);
  });
}

test('Два последовательных полных refresh при смене окна: один bootstrap на чтение, без накопления', async () => {
  const f = fixture();
  await f.restore();
  await f.refresh();
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCursor(f, cursor('cursor-1=='));

  f.tick();
  f.setRows([updated, beta]);
  await f.refresh();
  expectTrace(f, withBootstrap.length, withBootstrap);
  expectRows(f, [updated, beta]);
  expectCoverage(f, noon + day);
  expectCursor(f, cursor('cursor-2==', noon + day));
  const ops = f.wire.map(r => r.op);
  assert.equal(ops.filter(op => op === 'FindItem').length, 2);
  assert.equal(ops.filter(op => op === 'SyncFolderItems').length, 2);
  assert.deepEqual([...f.files.keys()].sort(), [cachePath, journalPath].sort());
});

test('Конфликт пробы со строками: снимок публикуется, курсор не выдаётся', async () => {
  // Проба сообщает Delete(beta) и Create(gamma) — изменения, которых нет в только что прочитанных
  // строках. Курсор описывал бы состояние уже после них, поэтому дельта пропустила бы оба изменения.
  const f = fixture({ probeConflict: true });
  await f.restore();
  assert.ok(await f.refresh());
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCoverage(f);
  expectNoCursor(f);
  assert.equal(f.b.status, 'Синхронизировано');
  // Повторное чтение без курсора: версии строк уже совпадают, поэтому GetItem не нужен.
  await assert.rejects(f.refresh(), { code: 'NoPublication' });
  expectTrace(f, withBootstrap.length, ['GetFolder', 'FindItem', 'SyncFolderItems']);
  expectRows(f, [alpha, beta]);
  expectNoCursor(f);
});

test('Проба без Delete с лишней строкой внутри окна не выдаёт курсор', async () => {
  const f = fixture({ probeExtra: gamma });
  await f.restore();
  const before = f.events.length;
  assert.ok(await f.refresh(), 'опубликован снимок полного чтения');
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCoverage(f);
  expectNoCursor(f);
  assert.deepEqual(f.events.slice(before), [['onLoad', undefined]]);

  const published = f.events.length;
  const cached = f.files.get(cachePath);
  await assert.rejects(f.refresh(), { code: 'NoPublication' });
  expectTrace(f, withBootstrap.length, ['GetFolder', 'FindItem', 'SyncFolderItems']);
  expectRows(f, [alpha, beta]);
  expectNoCursor(f);
  assert.equal(f.files.get(cachePath), cached);
  assert.deepEqual(f.events.slice(published), []);
});

test('Проба без Delete с лишней строкой вне окна выдаёт курсор для дельты', async () => {
  const f = fixture({ probeExtra: {
    ...gamma, a: '2025-12-12T10:00:00.000Z', b: '2025-12-12T11:00:00.000Z'
  } });
  await f.restore();
  const first = await f.refresh();
  expectTrace(f, 0, withBootstrap);
  expectRows(f, [alpha, beta]);
  expectCursor(f, cursor('cursor-1=='));

  assert.ok(await f.refresh() > first);
  expectTrace(f, withBootstrap.length, ['GetFolder', 'SyncFolderItems'], { state: 'cursor-1==' });
  expectRows(f, [updated, gamma]);
  expectCursor(f, cursor('cursor-2=='));
});

for (const [label, deltaFields, permitsProbe] of [
  ['нет IncludesLastItemInRange', ({ message, type, item }) => [
    message('Changes', [type('Create', [item(gamma)])])
  ], true],
  ['Delete неизвестного Id', ({ message, type, item }) => [
    message('IncludesLastItemInRange', 'true'), message('Changes', [
      type('Create', [item(gamma)]), type('Delete', [type('ItemId', [], { Id: 'unknown-series' })])
    ])
  ], false]
]) {
  test(`Дельта (${label}) после согласованной пробы: публикуется только полный снимок`, async () => {
    const atFind = [];
    const f = fixture({ deltaFields, onFind: (b, disk) => atFind.push({
      needsFullSync: b.needsFullSync, rows: plain(b.rows), diskRows: disk.rows,
      diskNeedsFullSync: disk.needsFullSync, sync: b.sync, diskSync: disk.sync
    }) });
    await f.restore();
    const first = await f.refresh();
    expectTrace(f, 0, withBootstrap);
    expectRows(f, [alpha, beta]);
    expectCursor(f, cursor('cursor-1=='));

    const before = f.events.length;
    f.setRows([updated, beta]);
    assert.ok(await f.refresh() > first);
    const offset = withBootstrap.length;
    assert.deepEqual(f.attempts.slice(offset).map(({ op }) => op),
      ['GetFolder', 'SyncFolderItems', 'FindItem', 'GetItem', ...(permitsProbe ? ['SyncFolderItems'] : [])],
      'полный проход после дельты; неизвестный Delete запрещает даже новую пробу');
    assert.match(f.attempts[offset + 1].body, /<m:SyncState>cursor-1==<\/m:SyncState>/);
    assert.deepEqual(atFind.slice(1), [{ needsFullSync: true, diskNeedsFullSync: true,
      rows: [alpha, beta], diskRows: [alpha, beta], sync: undefined, diskSync: undefined }],
      'перед полным чтением сохраняются только прежние строки и признак needsFullSync');
    expectRows(f, [updated, beta]);
    expectCoverage(f);
    assert.deepEqual(f.events.slice(before).filter(([name]) => name !== 'onLoad'), [['onModifyItem', 'ews:alpha']]);
    assert.equal(Object.hasOwn(f.b, 'needsFullSync'), false);
    assert.equal(Object.hasOwn(f.disk(), 'needsFullSync'), false);
    if (permitsProbe) {
      expectTrace(f, offset + 4, ['SyncFolderItems']);
      expectCursor(f, cursor('cursor-3=='));
    } else expectNoCursor(f);
  });
}
