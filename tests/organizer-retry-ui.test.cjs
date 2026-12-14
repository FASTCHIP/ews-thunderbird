const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('xpi/organizer-ui.js', 'utf8');
const owner = 'organizer@dept.invalid';
const id = 'meeting-1';
const retryText = 'Встреча в Exchange не изменилась. Ничего не отправлялось повторно. Повторная отправка возможна только вручную.';
const verifiedText = 'Изменение проверено чтением Exchange. Повторного уведомления не было.';
const uncertainText = 'Результат операции пока не подтверждён. Повторной рассылки не будет. Используйте «Проверить без повторной отправки» и сверьтесь с календарём и отправленными сообщениями в Exchange.';
const listCalls = [['orgList', owner], ['occPending', owner]];
const recoverCall = ['orgRecover', owner, id];

function element() {
  return {
    textContent: '', dataset: {}, children: [],
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  };
}

async function recover(result, {withStatus = true} = {}) {
  const nodes = {owner: {value: owner}, orgEvent: element(), orgPending: element()};
  if (withStatus) nodes.status = element();
  const document = {getElementById: name => nodes[name] ?? null, createElement: element};
  const $ = name => document.getElementById(name);
  const calls = [];
  let recovered = false;
  const methods = {
    orgList: () => ({items: [], pending: recovered ? [] : [{id, kind: 'change'}]}),
    occPending: () => [],
    orgRecover() {
      if (result instanceof Error) throw result;
      recovered = true;
      return result;
    },
  };
  const api = new Proxy(methods, {
    get(target, name) {
      return async (...args) => {
        calls.push([name, ...args]);
        return target[name](...args);
      };
    },
  });
  // Match the shared meetings page: work clears status and displays rejection messages.
  const tell = text => { $('status').textContent = text; };
  async function work(fn) {
    tell('');
    try { await fn(); } catch (e) { tell(e.message || 'Ошибка EWS'); }
  }
  const ctx = vm.createContext({document, $, api, tell, work,
    RosterUI: {clear() {}}, PlannerUI: {setEdit() {}},
  });
  vm.runInContext(source, ctx, {filename: 'organizer-ui.js'});
  await ctx.OrganizerUI.list();
  const button = $('orgPending').children[0].children[0];
  assert.equal(button.textContent, 'Проверить без повторной отправки');
  await button.onclick();
  return {text: $('status')?.textContent, calls};
}

test('неизменённая встреча: повторная отправка возможна только вручную', async () => {
  const {text, calls} = await recover({applied: false, retry: true});
  assert.equal(text, retryText);
  assert.deepEqual(calls, [...listCalls, recoverCall, ...listCalls]);
});

test('подтверждённое изменение: прежнее сообщение без повторной отправки', async () => {
  const {text, calls} = await recover({verified: true, kind: 'change'});
  assert.equal(text, verifiedText);
  assert.deepEqual(calls, [...listCalls, recoverCall, ...listCalls]);
});

test('OrganizerUncertain: прежнее сообщение, ручной повтор не предлагается', async () => {
  const error = Object.assign(new Error(uncertainText), {code: 'OrganizerUncertain'});
  const {text, calls} = await recover(error);
  assert.equal(text, uncertainText);
  assert.doesNotMatch(text, /вручную/u);
  assert.deepEqual(calls, [...listCalls, recoverCall]);
});

test('без элемента статуса нажатие не приводит к исключению', async () => {
  const {text, calls} = await recover({applied: false, retry: true}, {withStatus: false});
  assert.equal(text, undefined);
  assert.deepEqual(calls, listCalls);
});
