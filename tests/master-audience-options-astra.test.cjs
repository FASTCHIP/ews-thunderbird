'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

test('Тема и место всей серии: явный выбор, никто или все участники', () => {
  const html = readFileSync('xpi/meetings.html', 'utf8');
  const selects = [...html.matchAll(/<select\b[^>]*\sid="orgMasterAudience"[^>]*>([\s\S]*?)<\/select>/gi)];
  assert.equal(selects.length, 1);
  const options = [...selects[0][1].matchAll(/<option\b([^>]*)>/gi)];
  assert.deepEqual(options.map(([, attrs]) => ({
    value: attrs.match(/\svalue="([^"]*)"/i)?.[1],
    selected: /\sselected\b/i.test(attrs)
  })), [
    {value: '', selected: true},
    {value: 'SendToNone', selected: false},
    {value: 'SendToAllAndSaveCopy', selected: false}
  ]);
});
