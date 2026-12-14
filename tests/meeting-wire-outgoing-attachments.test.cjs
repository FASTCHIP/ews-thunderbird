'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = {URL, Intl};
vm.createContext(ctx);
for (const n of ['zones.js', 'core.js', 'meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../xpi', n), 'utf8'), ctx, {filename: n});
const M = ctx.MeetingWire;
const input = {subject: 'План & этапы', body: '<план>', location: 'A',
  start: '2026-12-15T10:00:00.000Z', end: '2026-12-15T10:30:00.000Z'};
const writers = {
  create: M.draft({...input, required: ['a@example.invalid'], optional: []}, 'b@example.invalid'),
  personal: M.personalDraft(input)
};
const serialize = (method, draft) => M[method]('f<&', draft, 'a'.repeat(64));

// Строки сняты с create() и personal() до изменения сериализатора.
const prefix = '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body><m:CreateItem SendMeetingInvitations="';
const body = '"><m:SavedItemFolderId><t:FolderId Id="f&lt;&amp;"/></m:SavedItemFolderId><m:Items><t:CalendarItem><t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;план&gt;</t:Body>';
const fields = '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/><t:Value>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</t:Value></t:ExtendedProperty><t:Start>2026-12-15T10:00:00.000Z</t:Start><t:End>2026-12-15T10:30:00.000Z</t:End><t:IsAllDayEvent>false</t:IsAllDayEvent><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>A</t:Location>';
const suffix = '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const baseline = {
  create: prefix + 'SendToAllAndSaveCopy' + body + fields + '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>a@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>' + suffix,
  personal: prefix + 'SendToNone' + body + fields + '<t:ReminderIsSet>false</t:ReminderIsSet><t:Sensitivity>Normal</t:Sensitivity>' + suffix
};

const file = (name = 'файл.txt', base64 = 'aGk=') => ({name, contentType: 'text/plain', base64});
const mib = 1024 * 1024;
const zeros = bytes => {
  const padding = (3 - bytes % 3) % 3;
  return 'A'.repeat(4 * Math.ceil(bytes / 3) - padding) + '='.repeat(padding);
};
const invalid = [
  ['пустое имя', () => [file('   ')]],
  ['имя из 256 символов', () => [file('a'.repeat(256))]],
  ['неверный contentType', () => [{...file(), contentType: 'text/plain\n'}]],
  ['битый base64', () => [file('bad', 'AA?=')]],
  ['файл на один байт больше 50 МиБ', () => [file('big', zeros(50 * mib + 1))]],
  ['21 файл', () => Array.from({length: 21}, (_, i) => file(String(i)))],
  ['повтор имени после trim', () => [file('файл.txt'), file(' файл.txt ')]],
  ['управляющий символ в имени', () => [file('файл\t')]],
  ['лишнее поле', () => [{...file(), size: 2}]],
  ['нестроковое поле', () => [{...file(), contentType: undefined}]],
  ['не массив', () => file()],
  ['пустой слот', () => Array(1)],
  ['длина base64 не кратна четырём', () => [file('bad', 'AAA')]],
  ['неверное заполнение base64', () => [file('bad', 'A=AA')]],
  ['суммарно больше 100 МиБ', () => {
    const max = zeros(50 * mib);
    return [file('one', max), file('two', max), file('three', 'AA==')];
  }]
];

for (const [method, draft] of Object.entries(writers)) {
  test(`${method}: без вложений XML совпадает с исходной строкой`, () => {
    a.equal(serialize(method, draft), baseline[method]);
    a.equal(serialize(method, {...draft, attachments: []}), baseline[method]);
  });

  test(`${method}: точный XML вложений после Body и перед ExtendedProperty`, () => {
    const attachments = [file('  отчёт <&".txt  '), {name: 'пустой.bin', base64: ''}];
    const block = '<t:Attachments>' +
      '<t:FileAttachment><t:Name>отчёт &lt;&amp;&quot;.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Content>aGk=</t:Content></t:FileAttachment>' +
      '<t:FileAttachment><t:Name>пустой.bin</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Content></t:Content></t:FileAttachment>' +
      '</t:Attachments>';
    a.equal(serialize(method, {...draft, attachments}), baseline[method].replace(
      '</t:Body><t:ExtendedProperty>', '</t:Body>' + block + '<t:ExtendedProperty>'));
  });

  for (const [label, makeAttachments] of invalid) {
    test(`${method}: InvalidDraft — ${label}`, () => {
      const attachments = makeAttachments();
      a.throws(() => serialize(method, {...draft, attachments, get subject() {
        a.fail('Сериализация началась до проверки вложений');
      }}), {code: 'InvalidDraft'});
    });
  }
}
