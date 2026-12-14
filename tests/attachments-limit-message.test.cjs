'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

class ExtensionError extends Error {}
const ctx = vm.createContext({ChromeUtils: {importESModule: () => ({ExtensionUtils: {ExtensionError},
  ExtensionCommon: {ExtensionAPI: class {}, EventManager: class {api() { return {}; }}}})},
  Services: {appinfo: {version: '158.0'}, vc: {compare: () => -1}}});
for (const name of ['api.js', 'core.js', 'meeting-wire.js', 'meeting-controller.js']) {
  const filename = `xpi/${name}`;
  vm.runInContext(readFileSync(filename, 'utf8'), ctx, {filename});
}

const key = 'synthetic-mailbox', owner = 'owner@example.invalid';
const personal = {subject: 'Встреча', body: 'Текст', location: '',
  start: '2026-12-15T10:00:00.000Z', end: '2026-12-15T10:30:00.000Z'};
const meeting = {...personal, required: ['guest@example.invalid'], optional: []};
const mib = 1024 * 1024;
const file = (name, base64 = 'AA==') => ({name, base64});
function zeros(bytes) {
  const padding = (3 - bytes % 3) % 3;
  return 'A'.repeat(4 * Math.ceil(bytes / 3) - padding) + '='.repeat(padding);
}
function setup() {
  const instance = new ctx.ewsReader(), requests = [];
  const binding = {email: owner, ready: true, gen: 0, c: {getProperty: () => false}};
  instance.ensure = async () => {};
  const controller = instance.meet = new ctx.MeetingController({
    binding: k => k === key ? binding : null,
    offline: () => false, ownerStillMatches: () => true,
    credentials: async () => null, parser: () => null,
    call: (_binding, _auth, op) => { requests.push(op); assert.fail(`Неожиданный SOAP-запрос: ${op}`); }
  });
  return {api: instance.getAPI({}).ewsReader, controller, requests};
}

const cases = [
  ['21 файл', 'AttachmentCountLimit', 'Можно приложить не более 20 файлов.',
    () => ({attachments: Array.from({length: 21}, (_, i) => file(`${i}.bin`))})],
  ['50 МиБ + 1 байт', 'AttachmentFileSizeLimit', 'Размер одного вложения не должен превышать 50 МиБ.',
    () => ({attachments: [file('big.bin', zeros(50 * mib + 1))]})],
  ['50 МиБ + 2 байта', 'AttachmentFileSizeLimit', 'Размер одного вложения не должен превышать 50 МиБ.',
    () => ({attachments: [file('big.bin', zeros(50 * mib + 2))]})],
  ['100 МиБ + 1 байт всего', 'AttachmentTotalSizeLimit', 'Общий размер вложений не должен превышать 100 МиБ.',
    () => {
      const max = zeros(50 * mib);
      return {attachments: [file('first.bin', max), file('second.bin', max), file('extra.bin')]};
    }],
  ['пустое имя', 'AttachmentNameRequired', 'У каждого вложения должно быть имя.',
    () => ({attachments: [file('   ')]})],
  ['пустая тема', 'InvalidDraft', 'Проверьте тему и текст встречи.', () => ({subject: '   '})],
  ['недопустимый текст', 'InvalidDraft', 'Проверьте тему и текст встречи.', () => ({body: '\u0000'})],
  ['неверная дата', 'InvalidDate', 'Проверьте начало и окончание встречи.', () => ({end: personal.start}), 'InvalidDate']
];

for (const [method, preview, baseline] of [
  ['meetCreate', 'previewCreate', meeting],
  ['plannedCreate', 'previewPlanned', meeting],
  ['personalCreate', 'previewPersonal', personal]
]) {
  for (const [label, code, message, invalid, fault = 'InvalidDraft'] of cases) {
    test(`${method}: ${label}`, async () => {
      const {api, controller, requests} = setup();
      const input = {...baseline, ...invalid()};
      await assert.rejects(controller[preview](key, input), {code: fault, message: fault});
      await assert.rejects(api[method](key, input), error => {
        assert.ok(error instanceof ExtensionError);
        assert.equal(error.message, message);
        assert.equal(error.code, code);
        return true;
      });
      assert.deepEqual(requests, []);
      assert.equal(controller.previews.size, 0);
    });
  }
}
