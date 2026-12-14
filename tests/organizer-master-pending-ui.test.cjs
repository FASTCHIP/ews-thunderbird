const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const key = 'synthetic-organizer';
const id = 'synthetic-item';
const master = {id, kind: 'masterChange'};
const warning = 'Изменение всей серии не подтверждено: Exchange мог применить его. Повторно не отправляется; проверьте серию в календаре и «Отправленных»';
const buttonText = 'Проверить без повторной отправки';

function element() {
  return {
    textContent: '', dataset: {}, children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

async function render(pending, recover) {
  const nodes = {owner: {value: key}, orgEvent: element(), orgPending: element(), status: element()};
  const calls = [];
  const tell = text => { nodes.status.textContent = text; };
  const ctx = vm.createContext({
    $: name => nodes[name] ?? null, document: {createElement: element}, tell,
    async work(fn) {
      tell('');
      try { await fn(); } catch (e) { tell(e.message || 'Ошибка EWS'); }
    },
    api: new Proxy({
      async orgList() { return {items: [], pending}; },
      async occPending() { return []; },
      async orgRecover(...args) { calls.push(args); return recover(); },
    }, {
      get(api, name) {
        if (Object.hasOwn(api, name)) return api[name];
        return (...args) => { calls.push([name, ...args]); assert.fail(`Неожиданный вызов API: ${name}`); };
      },
    }),
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  await ctx.OrganizerUI.list();
  return {rows: nodes.orgPending.children, status: nodes.status, calls};
}

const roster = {id: 'synthetic-master+/=', kind: 'masterRosterChange', title: 'Планёрка', start: '2026-12-14T10:00:00Z'};
const rosterWarning = `Изменение состава участников всей серии не подтверждено: Exchange мог применить его. Повторно не отправляется; проверьте серию в календаре и «Отправленных». Серия «Планёрка» (${new Date(roster.start).toLocaleString()}). `;

test('состав серии: точная строка и отсоединённая кнопка', async () => {
  const {rows: [row], calls} = await render([roster], () => ({verified: true}));
  assert.equal(row.textContent, rosterWarning);
  const [button] = row.children;
  row.replaceChildren();
  await button.onclick();
  assert.deepEqual(calls, []);
});

for (const [recover, text] of [
  [() => ({verified: true}), 'Изменение состава участников всей серии подтверждено чтением Exchange. Повторной отправки не было.'],
  [() => ({applied: false, retry: true}), 'Изменение состава участников всей серии не применилось. Можно проверить заново без повторной отправки.'],
  [() => ({verified: false}), 'Результат изменения состава участников всей серии не подтверждён. Проверьте серию в календаре и «Отправленных».'],
  [() => ({verified: false, missingChangeKey: true}), 'Exchange не вернул ChangeKey серии — результат не подтверждён. Повторной отправки не было.'],
  [() => { throw new Error('Проверка состава недоступна.'); }, 'Проверка состава недоступна.'],
]) {
  test(`состав серии: ${text}`, async () => {
    const {rows: [row], status, calls} = await render([roster], recover);
    assert.equal(row.children.length, 1);
    const [button] = row.children;
    assert.equal(button.type, 'button');
    assert.equal(button.textContent, buttonText);
    assert.equal(button.dataset.item, roster.id);
    await Promise.all([button.onclick(), button.onclick()]);
    assert.deepEqual(calls, [[key, roster.id]]);
    assert.equal(status.textContent, text);
    assert.equal(row.textContent, rosterWarning);
  });
}

for (const [result, text] of [
  [{verified: true}, 'Изменение всей серии подтверждено чтением Exchange. Повторной отправки не было.'],
  [{applied: false, retry: true}, 'Изменение всей серии не применилось. Можно проверить заново без повторной отправки.'],
  [{verified: false, missingChangeKey: true}, 'Exchange не вернул ChangeKey серии — результат не подтверждён. Повторной отправки не было.'],
]) {
  test(text, async () => {
    const {rows: [row], status, calls} = await render([master], () => result);
    assert.equal(row.textContent.trim(), warning);
    const [button] = row.children;
    assert.equal(button.textContent, buttonText);
    await button.onclick();
    assert.deepEqual(calls, [[key, id]]);
    assert.equal(status.textContent, text);
  });
}

test('ошибка контроллера показана без добавлений', async () => {
  const message = 'Проверка серии недоступна.';
  const {rows: [row], status, calls} = await render([master], () => { throw new Error(message); });
  await row.children[0].onclick();
  assert.deepEqual(calls, [[key, id]]);
  assert.equal(status.textContent, message);
});

test('повторное нажатие во время чтения не запускает второй запрос', async () => {
  let resolve;
  const reading = new Promise(done => { resolve = done; });
  const {rows: [row], calls} = await render([master], () => reading);
  const [button] = row.children;
  const first = button.onclick();
  const second = button.onclick();
  assert.deepEqual(calls, [[key, id]]);
  resolve({verified: true});
  await Promise.all([first, second]);
  assert.deepEqual(calls, [[key, id]]);
});

test('одиночные записи сохраняют прежние строки, кнопку и результаты', async () => {
  const start = '2026-12-14T10:00:00Z';
  for (const [kind, label, statusLabel] of [
    ['change', 'Изменение', 'Изменение проверено'], ['cancel', 'Отмена', 'Отмена проверена'],
  ]) {
    const {rows: [row], status, calls} = await render([{id, kind, title: 'Встреча', start}], () => ({verified: true, kind}));
    assert.equal(row.textContent, `${label} «Встреча» (встреча ${new Date(start).toLocaleString()}) — результат ещё не подтверждён. `);
    const [button] = row.children;
    assert.equal(button.textContent, buttonText);
    await button.onclick();
    assert.deepEqual(calls, [[key, id]]);
    assert.equal(status.textContent, `${statusLabel} чтением Exchange. Повторного уведомления не было.`);
  }
});

test('пропущенные поля безопасны, а заданное название серии видно', async () => {
  const {rows} = await render([null, {id}, {...master, title: 'Еженедельная встреча'}]);
  assert.equal(rows[0].textContent, 'Изменение — результат ещё не подтверждён. ');
  assert.ok(rows[1].textContent.startsWith(warning));
  assert.match(rows[1].textContent, /«Еженедельная встреча»/u);
});
