'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createContext, runInContext} = require('node:vm');

const ctx = createContext({URL, Intl});
for (const name of ['zones.js', 'core.js', 'meeting-wire.js', 'meeting-controller.js']) {
  const filename = 'xpi/' + name;
  runInContext(readFileSync(filename, 'utf8'), ctx, {filename});
}
const W = ctx.MeetingWire;
const owner = 'b@example.invalid';
const personal = {subject: 'План & этапы', body: '<план>', location: 'A',
  start: '2026-12-15T10:00:00.000Z', end: '2026-12-15T10:30:00.000Z'};
const meeting = {...personal, required: ['a@example.invalid'], optional: []};
const parsers = {
  draft: extra => W.draft({...meeting, ...extra}, owner),
  personalDraft: extra => W.personalDraft({...personal, ...extra})
};
const file = (name = 'файл.txt', base64 = 'aGk=') => ({name, base64});
const files = () => [{...file('  отчёт.txt  '), contentType: 'text/plain'}, file('  буква.bin ', 'QQ==')];
const canonical = [
  {name: 'отчёт.txt', contentType: 'text/plain', base64: 'aGk='},
  {name: 'буква.bin', contentType: 'application/octet-stream', base64: 'QQ=='}
];
const mib = 1024 * 1024;
const zeros = bytes => {
  const padding = (3 - bytes % 3) % 3;
  return 'A'.repeat(4 * Math.ceil(bytes / 3) - padding) + '='.repeat(padding);
};
const invalid = [
  ['21 файл', () => Array.from({length: 21}, (_, i) => file(String(i)))],
  ['файл 50 МиБ + 1 байт', () => [file('большой', zeros(50 * mib + 1))]],
  ['сумма 100 МиБ + 1 байт', () => {
    const max = zeros(50 * mib);
    return [file('первый', max), file('второй', max), file('третий', 'AA==')];
  }],
  ['пустое имя', () => [file('   ')]],
  ['имя из 256 символов', () => [file('a'.repeat(256))]],
  ['управляющий символ в имени', () => [file('файл\u007f.txt')]],
  ['одиночный суррогат в имени', () => [file('файл\ud800.txt')]],
  ['неверный contentType', () => [{...file(), contentType: 'text/plain\n'}]],
  ['битый base64', () => [file('битый', 'AA?=')]],
  ['длина base64 не кратна четырём', () => [file('битый', 'AAA')]],
  ['знак заполнения в середине base64', () => [file('битый', 'A=AA')]],
  ['повтор имени после trim', () => [file(), file(' файл.txt ')]],
  ['лишний ключ в элементе', () => [{...file(), size: 2}]],
  ['attachments не массив', () => file()]
];

for (const [label, parse] of Object.entries(parsers)) {
  test(`${label}: два вложения нормализуются без изменения остальных полей`, () => {
    const attachments = files();
    const before = structuredClone(attachments);
    assert.deepEqual(structuredClone(parse({attachments})), {...structuredClone(parse()), attachments: canonical});
    assert.deepEqual(attachments, before);
  });

  for (const [reason, makeAttachments] of invalid) {
    test(`${label}: InvalidDraft — ${reason}`, () => {
      assert.throws(() => parse({attachments: makeAttachments()}), {code: 'InvalidDraft'});
    });
  }

  test(`${label}: отсутствующий или пустой список не создаёт свойства`, () => {
    const omitted = parse(), empty = parse({attachments: []});
    assert.equal(Object.hasOwn(omitted, 'attachments'), false);
    assert.equal(Object.hasOwn(empty, 'attachments'), false);
    assert.deepEqual(empty, omitted);
  });
}

// Эталон create() без вложений из meeting-wire-outgoing-attachments.test.cjs.
const golden = '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body><m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy">' +
  '<m:SavedItemFolderId><t:FolderId Id="f&lt;&amp;"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;план&gt;</t:Body>' +
  '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/><t:Value>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</t:Value></t:ExtendedProperty><t:Start>2026-12-15T10:00:00.000Z</t:Start><t:End>2026-12-15T10:30:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>A</t:Location>' +
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>a@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>' +
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';

test('create: XML черновика без вложений побайтно совпадает с эталоном', () => {
  for (const extra of [{}, {attachments: []}]) {
    const xml = W.create('f<&', parsers.draft(extra), 'a'.repeat(64));
    assert.deepEqual(Buffer.from(xml), Buffer.from(golden));
  }
});

function bridge() {
  const key = 'mailbox';
  const box = {email: owner, ready: true, gen: 0, c: {getProperty: () => false}};
  const ctl = new ctx.MeetingController({
    binding: k => k === key ? box : null,
    offline: () => false, ownerStillMatches: () => true,
    credentials: async () => null, parser: () => null, uuid: () => 'preview-token',
    async call(binding, _auth, op) {
      assert.equal(binding, box);
      assert.equal(op, 'GetFolder');
      return 'calendar-id';
    }
  });
  ctl.W = {...W, parseFolder: (_parser, reply) => reply};
  return {ctl, key};
}

test('previewCreate: сводка содержит число файлов, имена по порядку и декодированный размер', async () => {
  const {ctl, key} = bridge();
  const view = await ctl.previewCreate(key, {...meeting, attachments: files()});
  assert.deepEqual(structuredClone(view.attachments), {count: 2, names: ['отчёт.txt', 'буква.bin'], bytes: 3});
});

test('previewPersonal: пустой список вложений даёт null', async () => {
  const {ctl, key} = bridge();
  const view = await ctl.previewPersonal(key, {...personal, attachments: []});
  assert.equal(view.attachments, null);
});
