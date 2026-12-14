'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx = vm.createContext({URL, Intl});
for (const name of ['zones.js', 'core.js', 'meeting-wire.js'])
  vm.runInContext(fs.readFileSync(`xpi/${name}`, 'utf8'), ctx, {filename: name});
const M = ctx.MeetingWire;
const input = {subject: 'План', body: '', location: '',
  start: '2026-12-15T10:00:00.000Z', end: '2026-12-15T10:30:00.000Z'};
const writers = {
  create: v => M.draft({...v, required: ['a@example.invalid'], optional: []}, 'b@example.invalid'),
  personal: v => M.personalDraft(v)
};
const file = (base64, name = 'файл.txt') => ({name, contentType: 'text/plain', base64});
const cases = [
  ['AA==', 'AB==', 'AC==', 'AP==', 'AE==', 'AI==', 'AM=='],
  ['AAA=', 'AAB=', 'AAC=', 'AAD='],
  ['AAAA'],
  ['AQID'],
  ['YQ==', 'YR=='],
  ['aGk=', 'aGl='],
  ['AQID//8=', 'AQID///='],
  ['']
];

for (const [method, normalize] of Object.entries(writers)) {
  const draft = normalize(input);
  const serialize = v => M[method]('folder', v, 'a'.repeat(64));
  const invalid = {code: 'InvalidDraft'};
  const checkRejected = attachments => {
    a.throws(() => normalize({...input, attachments}), invalid);
    a.throws(() => serialize({...draft, attachments, get subject() {
      a.fail('Сериализация началась до проверки вложений');
    }}), invalid);
  };

  for (const [canonical, ...aliases] of cases) {
    test(`${method}: канонический base64 ${JSON.stringify(canonical)} записывается без изменений`, () => {
      const attachments = [file(canonical)];
      const normalized = normalize({...input, attachments});
      a.equal(normalized.attachments[0].base64, canonical);
      a.ok(serialize(normalized).includes('<t:FileAttachment><t:Name>файл.txt</t:Name>' +
        '<t:ContentType>text/plain</t:ContentType>' + `<t:Content>${canonical}</t:Content></t:FileAttachment>`));
    });
    for (const alias of aliases) {
      test(`${method}: ${alias} вместо ${canonical} отклоняется до сборки XML`, () => {
        checkRejected([file(alias)]);
      });
    }
  }

  test(`${method}: отказ не зависит от порядка вложений`, () => {
    const good = file('AQID', 'другой.txt');
    for (const [canonical, alias] of [['AA==', 'AB=='], ['AAA=', 'AAB=']]) {
      for (const attachments of [[good, file(alias)], [file(alias), good]]) {
        const control = attachments.map(entry => entry === good ? good : {...entry, base64: canonical});
        a.ok(serialize(normalize({...input, attachments: control})).includes(`<t:Content>${canonical}</t:Content>`));
        checkRejected(attachments);
      }
    }
  });
}
