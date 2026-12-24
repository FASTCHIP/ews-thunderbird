const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

const EXPECTED_FUNCTIONS = new Set([
  'start', 'inspect', 'clearCache', 'localInventory', 'forgetLocal', 'forgetOrphan',
  'configure', 'refresh', 'signIn', 'meetList', 'meetInspect', 'meetAttachment',
  'meetAttachmentMail', 'meetMail', 'meetProposalMail', 'meetCreate', 'personalList', 'personalInspect', 'personalSubjectPreview',
  'personalSubjectStage', 'personalSubjectConfirm', 'personalSubjectDiscard', 'personalSubjectReconcile', 'personalLocationPreview', 'personalLocationStage', 'personalLocationConfirm', 'personalLocationDiscard', 'personalLocationReconcile', 'personalTimePreview', 'personalTimeStage', 'personalTimeConfirm', 'personalTimeDiscard', 'personalTimeReconcile', 'personalDeleteCheck', 'personalDeleteStage', 'personalDeleteConfirm', 'personalDeleteDiscard', 'personalDeletePending', 'personalDeleteReconcile', 'personalDaysCheck', 'personalDaysStage', 'personalDaysConfirm', 'personalDaysDiscard', 'personalDaysReconcile', 'personalEditPending', 'personalItemPending', 'personalBusyCheck', 'personalBusyStage', 'personalBusyConfirm', 'personalBusyDiscard', 'personalBusyReconcile', 'personalReminderCheck', 'personalReminderStage', 'personalReminderConfirm', 'personalReminderDiscard', 'personalReminderReconcile', 'personalSensitivityCheck', 'personalSensitivityStage', 'personalSensitivityConfirm', 'personalSensitivityDiscard', 'personalSensitivityReconcile', 'personalCategoriesCheck', 'personalCategoriesStage', 'personalCategoriesConfirm', 'personalCategoriesDiscard', 'personalCategoriesReconcile', 'personalDetailsCheck', 'personalDetailsStage', 'personalDetailsConfirm', 'personalDetailsDiscard', 'personalDetailsReconcile', 'personalDescriptionCheck', 'personalDescriptionStage', 'personalDescriptionDiscard', 'personalScheduleCheck', 'personalSchedulePairCheck', 'personalSchedulePairStage', 'personalSchedulePairConfirm', 'personalSchedulePairDiscard', 'personalSchedulePairReconcile', 'personalScheduleStage', 'personalScheduleConfirm', 'personalScheduleDiscard', 'personalScheduleReconcile', 'personalCreate',
  'meetReply', 'meetConfirm', 'meetContext', 'directorySearch', 'nativeDirectorySearch',
  'roomLists', 'roomSearch', 'availability', 'plannedCreate', 'orgList', 'orgInspect',
  'orgMasterPreview', 'orgMasterConfirm', 'orgProposalPreview', 'orgRecover', 'orgPreview', 'occPreview', 'occCancelPreview',
  'occRecover', 'occPending',
  'orgMasterRosterPreview',
  'contentInspect','contentRead','contentStage','contentReconcile','seriesStage','seriesReconcile','changeCommit','changeDiscard','sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose',
]);

const schema = JSON.parse(readFileSync('xpi/schema.json', 'utf8'));

function readerFunctions(data) {
  const namespace = data.find(entry => entry.namespace === 'ewsReader');
  assert.ok(Array.isArray(namespace?.functions), 'В схеме ewsReader нет массива functions');
  return namespace.functions;
}

function functionNames(data) {
  return readerFunctions(data).map(entry => entry?.name);
}

function assertFunctionSet(names) {
  const actual = new Set(names);
  const extra = [...actual].filter(name => !EXPECTED_FUNCTIONS.has(name));
  const missing = [...EXPECTED_FUNCTIONS].filter(name => !actual.has(name));
  const describe = list => list.map(name => JSON.stringify(name) ?? String(name)).join(', ') || 'нет';
  assert.ok(!extra.length && !missing.length,
    `Лишние имена: ${describe(extra)}; пропавшие имена: ${describe(missing)}`);
}

function schemaWithExtraFunction() {
  const copy = structuredClone(schema);
  readerFunctions(copy).push({name: 'unexpectedFunction', type: 'function', parameters: []});
  return copy;
}

test('Набор функций ewsReader точно совпадает с эталоном', () => {
  assertFunctionSet(functionNames(schema));
});

test('После 106 прежних функций: восемь проверяемых действий и пять методов общих календарей', () => {
  const shared = [
    ['sharedSelect', ['key', 'mode']], ['sharedList', []],
    ['sharedLoad', ['opening', 'action', 'left', 'right', 'start', 'end']],
    ['sharedCancel', ['opening', 'action']], ['sharedClose', []],
  ].map(([name, fields]) => ({name, type: 'function', async: true,
    parameters: fields.map(name => ({name, type: ['opening', 'action'].includes(name) ? 'integer' : 'string'})),
  }));
  assert.deepEqual(readerFunctions(schema).slice(106,114), [{'name': 'contentInspect', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}]}, {'name': 'contentRead', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'index', 'type': 'integer'}]}, {'name': 'contentStage', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'contentReconcile', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'seriesStage', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'seriesReconcile', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'changeCommit', 'type': 'function', 'async': true, 'parameters': [{'name': 'token', 'type': 'string'}]}, {'name': 'changeDiscard', 'type': 'function', 'async': true, 'parameters': [{'name': 'token', 'type': 'string'}]}]);
  assert.deepEqual(readerFunctions(schema).slice(114), shared);
  assert.deepEqual(schema.map(s => s.namespace), ['ewsReader']);
  assert.deepEqual(schema[0].events, [{name: 'onBindingsChanged', type: 'function', parameters: []}]);
});

test('В схеме 119 функций, в том числе оба метода чтения вложений', () => {
  const names = functionNames(schema);
  assert.equal(names.length, 119, 'Количество функций ewsReader');
  assert.ok(names.includes('meetAttachment'), 'В схеме нет meetAttachment');
  assert.ok(names.includes('meetAttachmentMail'), 'В схеме нет meetAttachmentMail');
});

test('Имена функций ewsReader непустые и не повторяются', () => {
  const seen = new Set();
  for (const [index, name] of functionNames(schema).entries()) {
    assert.ok(typeof name === 'string' && name.trim(), `Некорректное имя в functions[${index}]`);
    assert.ok(!seen.has(name), `Повторяющееся имя функции: ${name}`);
    seen.add(name);
  }
});

test('Сравнение обнаруживает лишнюю запись и замену имени без изменения количества', () => {
  const copy = schemaWithExtraFunction();
  assert.throws(() => assertFunctionSet(functionNames(copy)), {
    code: 'ERR_ASSERTION',
    message: 'Лишние имена: "unexpectedFunction"; пропавшие имена: нет',
  });

  const functions = readerFunctions(copy);
  functions.splice(functions.findIndex(entry => entry.name === 'start'), 1);
  assert.throws(() => assertFunctionSet(functionNames(copy)), {
    code: 'ERR_ASSERTION',
    message: 'Лишние имена: "unexpectedFunction"; пропавшие имена: "start"',
  });
});

test('Списки операций в проверках writeRestricted не изменились', () => {
  const source = readFileSync('xpi/api.js', 'utf8');
  const meetingGate = source.match(/if\s*\(\s*writeRestricted\(\)\s*&&\s*(\[[^\]]*\])\.includes\(method\)\s*\)\s*\{([^]{0,400}?)\}/);
  const ewsGate = source.match(/if\s*\(\s*writeRestricted\(\)\s*&&\s*!\s*(\[[^\]]*\])\.includes\(op\)\s*\)\s*throw new this\.E\.Fault\('Unavailable'\)/);
  assert.ok(meetingGate, 'Не найден список методов, запрещённых в meetCall');
  assert.ok(ewsGate, 'Не найден список операций, разрешённых в call');
  // Тот же гейт, но тело: машинный код добавлен к прежней ошибке, а не вместо неё.
  assert.match(meetingGate[2], /new ExtensionUtils\.ExtensionError\(BETA_READONLY\)/);
  assert.match(meetingGate[2], /setEwsErrorCode\(error,'BETA_READONLY'\)/);
  assert.match(meetingGate[2], /throw\s+error\s*;/);
  const parseList = match => JSON.parse(match[1].replaceAll("'", '"')).sort();
  assert.deepEqual(parseList(meetingGate), [
    'confirm', 'occCancelPreview', 'occPreview', 'orgMasterPreview', 'orgPreview',
    'orgProposalPreview', 'previewCreate', 'previewPersonal', 'previewPlanned', 'previewReply',
    'proposalMail',
  ], 'Изменился список ограниченных методов meetCall');
  assert.deepEqual(parseList(ewsGate), [
    'FindItem', 'GetAttachment', 'GetFolder', 'GetItem', 'GetRoomLists', 'GetRooms',
    'GetUserAvailability', 'ResolveNames',
  ], 'Изменился список разрешённых операций EWS');
});
