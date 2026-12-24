const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

// Разбор статической разметки страницы: явные закрывающие теги, без DOM.
function parse(html) {
  const nodes = [];
  const stack = [{children: []}];
  const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const rawTags = new Set(['script', 'style', 'title', 'textarea']);
  const token = /<!--[^]*?-->|<!doctype\s+html\s*>|<(\/?)([a-z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/iy;
  const attribute = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  while (token.lastIndex < html.length) {
    const offset = token.lastIndex;
    const match = token.exec(html);
    assert.ok(match, `Не удалось разобрать HTML у позиции ${offset}`);
    const [source, close, tag, rawAttrs] = match;
    const parent = stack.at(-1);
    if (source.startsWith('<!')) continue;
    if (!tag) {
      parent.children.push(source);
      continue;
    }
    const name = tag.toLowerCase();
    if (close) {
      assert.equal(parent.name, name, `Неверно вложенный тег </${name}>`);
      stack.pop();
      continue;
    }
    const attrs = new Map();
    for (let i = 0; rawAttrs.slice(i).trim(); i = attribute.lastIndex) {
      attribute.lastIndex = i;
      const part = attribute.exec(rawAttrs);
      assert.ok(part, `Не удалось разобрать атрибуты: ${source}`);
      const key = part[1].toLowerCase();
      assert.ok(!attrs.has(key), `Повтор атрибута ${key}: ${source}`);
      attrs.set(key, part[2] ?? part[3] ?? part[4] ?? '');
    }
    const node = {name, attrs, parent, children: []};
    parent.children.push(node);
    nodes.push(node);
    if (!voidTags.has(name)) stack.push(node);
    if (rawTags.has(name)) {
      const end = new RegExp(`</${name}\\s*>`, 'ig');
      end.lastIndex = token.lastIndex;
      const closing = end.exec(html);
      assert.ok(closing, `Нет закрывающего тега </${name}>`);
      node.children.push(html.slice(token.lastIndex, closing.index));
      token.lastIndex = closing.index;
    }
  }
  assert.equal(stack.length, 1, 'Незакрытые теги в документе');
  return nodes;
}

const nodes = parse(readFileSync('xpi/meetings.html', 'utf8'));
const identified = nodes.filter(node => node.attrs.has('id'));
const ids = new Map(identified.map(node => [node.attrs.get('id'), node]));
const controlTags = new Set(['input', 'select', 'textarea', 'button', 'summary']);
const labels = nodes.filter(node => node.name === 'label');
const tokens = value => (value ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
const clean = value => (value ?? '').replace(/&(?:nbsp|ensp|emsp|thinsp|Tab|NewLine);|&#(x[0-9a-f]+|[0-9]+);/gi, (entity, number) => {
  if (!number) return ' ';
  const code = /^x/i.test(number) ? Number.parseInt(number.slice(1), 16) : Number(number);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
}).trim();
const hidden = node => node.attrs.has('hidden') || node.attrs.get('aria-hidden') === 'true';
const describe = node => `${node.name}#${node.attrs.get('id') ?? '(без id)'}`;

function within(node, ancestor) {
  for (let parent = node?.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true;
  }
  return false;
}

function text(node) {
  return clean(node.children.map(child => {
    if (typeof child === 'string') return child;
    if (hidden(child) || controlTags.has(child.name)) return '';
    return child.name === 'img' ? child.attrs.get('alt') ?? '' : text(child);
  }).join(' '));
}

function ariaName(node) {
  if (!node.attrs.has('aria-labelledby')) return clean(node.attrs.get('aria-label'));
  const refs = tokens(node.attrs.get('aria-labelledby'));
  assert.ok(refs.length, `Пустой aria-labelledby: ${describe(node)}`);
  return refs.map(id => {
    assert.ok(ids.has(id), `Не найдена подпись #${id} для ${describe(node)}`);
    return text(ids.get(id));
  }).filter(Boolean).join(' ');
}

function hasLabel(node) {
  return labels.some(label => !hidden(label) && text(label) && (label.attrs.has('for')
    ? label.attrs.get('for') === node.attrs.get('id')
    : within(node, label) && nodes.find(child => controlTags.has(child.name) && within(child, label)) === node));
}

// Точные id из meetings.js, включая селекторы и все варианты динамических вызовов.
const meetingHooks = `allDay body busy cancel categories commentNote controls details end event fromMail
  loadEvent location meetingEndDate meetingStartDate newForm occAudience occBox occCancelPreview occDate occEnd occMessage occPreview occStart
  optional orgCancelBox orgDetail orgEvent orgPanel orgReason outAttachments outAttachList outAttachPick outAttachStatus owner pAllDay pAllDayHint pBody pBrowse pBrowseStatus pBusy pCandidate pCategories pDetail pList pOpen pEnd
  pCount pCoverage pEndLabel pLocation pLocationDraft pNewLocation pClearLocation pCheckLocation pLocationDiff pLocationActions pLocationReconcileActions pLocationReconcileStatus pCheckDetails pDetailsHint pDetailsDiff pBusyDraft pNewBusy pCheckBusy pBusyDiff pReminderDraft pReminderMode pReminderMinutes pCheckReminder pReminderDiff pSensitivityDraft pEditSensitivity pCheckSensitivity pSensitivityDiff pCategoriesDraft pEditCategories pCheckCategories pCategoriesDiff pTimeDraft pTimeHint pTimeDiff pCheckTime pNewStart pNewEnd pTimeActions pTimeReconcileActions pTimeReconcileStatus pCheckDelete pDeleteStatus pRecovery pPendingList pPendingChoice pPendingCheck pPendingClear pPendingStatus pEditRecovery pEditPendingList pEditPendingChoice pEditPendingCheck pEditPendingClear pEditPendingStatus pMessage pPreview pReconcile pReconcileStatus pReminder pSearch pSensitivity pStart pStartLabel pSubject pNewSubject pSubjectActions pSubjectDiff pSubjectDraft personalForm picker planDuration plannerPanel previewCreate
  proposeBox proposeAllDayNote proposeComment proposeEnd proposeOn proposeStart
  recCount recCountRow recDayOfMonth recDayOfMonthRow recDays recEndDate recEndDateRow recEndKind recInterval
  recMessage recOptions recPattern recSummary recurrenceBlock
  recMonday recTuesday recWednesday recThursday recFriday recSaturday recSunday
  pRecCount pRecCountRow pRecDayOfMonth pRecDayOfMonthRow pRecDays pRecEndDate pRecEndDateRow pRecEndKind pRecInterval
  pRecMessage pRecOptions pRecPattern pRecSummary pRecurrenceBlock
  pRecMonday pRecTuesday pRecWednesday pRecThursday pRecFriday pRecSaturday pRecSunday
  refresh reminder replyAttachments replyAttachmentsStatus replyComment replyCommentRow
  replyPanel required resources review reviewBody reviewBodyText reviewHeading reviewText send sensitivity start status subject switchConfirm
  sharedToggle sharedRegion sharedRoot switchNotice switchStay switchText tabNew tabOrg tabPersonal tabReply verbs writeWarning zone`.split(/\s+/);

function readMeetingHooks(js) {
  const captures = (source, pattern) => [...source.matchAll(pattern)].map(match => match[1]);
  const strings = source => captures(source, /'([^']+)'/g);
  const keys = name => {
    const declaration = js.match(new RegExp(`\\bconst ${name}\\s*=\\s*\\{([^}]*)\\}`));
    assert.ok(declaration, `Нет объявления ${name} в meetings.js`);
    return captures(declaration[1], /(?:^|,)\s*(\w+)\s*:/g);
  };
  const constant = name => {
    const declaration = js.match(new RegExp(`\\b${name}\\s*=\\s*'([^']+)'`));
    assert.ok(declaration, `Нет объявления ${name} в meetings.js`);
    return declaration[1];
  };
  const direct = captures(js, /\$\(\s*'([^']+)'\s*\)/g);
  const fieldLists = captures(js, /\b(?:fieldNames|pText)\s*=\s*\[([^\]]+)\]/g).flatMap(strings);
  const loopLists = variable => captures(js, new RegExp(`for\\(const ${variable} of \\[('\\w+'(?:,\\s*'\\w+')*)\\]\\)`, 'g'))
    .flatMap(strings);
  const pairKeys = (variable, value) => captures(js, new RegExp(`for\\(const \\[${variable},${value}\\] of \\[(.+?)\\]\\)`, 'g'))
    .flatMap(pairs => captures(pairs, /\[\s*'([^']+)'\s*,/g));
  const selectors = captures(js, /\b(?:querySelector(?:All)?|closest)(?:\?\.)?\(\s*'([^']*)'\s*\)/g)
    .flatMap(selector => captures(selector, /#([\w-]+)/g));

  // Поля повтора: ключи объектов, строки видимости и конечное множество дней.
  const personalPrefix = constant('pRecPrefix');
  const recurrencePrefix = captures(js, /function recurrenceInput\([^\n]*?\{prefix='([^']+)'/g);
  assert.equal(recurrencePrefix.length, 1, 'Нет префикса recurrenceInput в meetings.js');
  const days = keys('recDays');
  const recurrenceSuffixes = [...days, ...captures(js, /\brecNumber\(prefix\s*\+\s*'([^']+)'/g)];
  const recurring = [
    ...captures(js, /\$\('([^']+)'\s*\+\s*day\)/g).flatMap(prefix => days.map(day => prefix + day)),
    ...recurrenceSuffixes.map(suffix => recurrencePrefix[0] + suffix),
  ];
  const personal = [...keys('pRecDefaults'), ...loopLists('name'), ...pairKeys('name', 'visible'),
    ...captures(js, /\bpRec\('([^']+)'\)/g), ...recurrenceSuffixes].map(suffix => personalPrefix + suffix);

  return new Set([...direct, ...fieldLists, ...loopLists('(?:id|k)'), ...pairKeys('id', 'kind'), ...selectors,
    ...keys('recDefaults'), ...pairKeys('id', 'visible'), ...recurring, ...personal, constant('pRecBlock')]);
}

test('id уникальны во всём документе, точки привязки meetings.js сохранены', () => {
  assert.equal(ids.size, identified.length, 'Повторяющиеся id в документе');
  for (const id of ids.keys()) assert.match(id, /^[^\t\n\f\r ]+$/);
  const js = readFileSync('xpi/meetings.js', 'utf8');
  assert.deepEqual([...readMeetingHooks(js)].sort(), [...meetingHooks].sort());
  for (const id of meetingHooks) assert.ok(ids.has(id), `Нет точки привязки #${id}`);
});

test('заголовок подтверждения перед текстом и кнопками доступен для программного фокуса без автофокуса', () => {
  assert.equal(identified.filter(node => node.attrs.get('id') === 'reviewHeading').length, 1);
  const review = ids.get('review');
  const [heading, description, body, actions] = review.children.filter(child => child.name);
  assert.ok(heading === ids.get('reviewHeading') && !hidden(heading));
  assert.equal(heading.name, 'h2');
  assert.equal(text(heading), 'Проверьте перед отправкой');
  assert.equal(heading.attrs.get('tabindex'), '-1');
  assert.ok(!heading.attrs.has('autofocus'));
  assert.ok(description === ids.get('reviewText') && body === ids.get('reviewBody'));
  const send = ids.get('send');
  assert.ok(send.parent === actions && ids.get('cancel').parent === actions);
  assert.ok(!send.attrs.has('autofocus'));
});

test('полное описание изначально скрыто и свёрнуто между текстом подтверждения и кнопками', () => {
  const review = ids.get('review');
  const body = ids.get('reviewBody');
  const content = ids.get('reviewBodyText');
  assert.ok(review && body && content, 'Нет секции подтверждения или полного описания');
  assert.equal(body.name, 'details');
  assert.ok(body.attrs.has('hidden') && !body.attrs.has('open'));
  const children = body.children.filter(child => typeof child !== 'string' || child.trim());
  assert.equal(children.length, 2);
  const [summary, region] = children;
  assert.equal(summary.name, 'summary');
  assert.ok(!hidden(summary));
  assert.equal(text(summary), 'Описание целиком');
  assert.ok(region === content && !hidden(content));
  assert.equal(content.name, 'div');
  assert.equal(content.children.length, 0);
  assert.equal(content.attrs.get('tabindex'), '0');
  assert.equal(content.attrs.get('role'), 'region');
  assert.equal(content.attrs.get('aria-label'), 'Полное описание');

  const elements = review.children.filter(child => child.name);
  const index = elements.indexOf(body);
  assert.ok(index > 0 && elements[index - 1].attrs.get('id') === 'reviewText');
  const row = elements[index + 1];
  assert.ok(row?.name === 'div' && tokens(row.attrs.get('class')).includes('row'));
  for (const id of ['send', 'cancel']) {
    const button = ids.get(id);
    assert.ok(button?.name === 'button' && button.parent === row, `Нет кнопки #${id} после описания`);
  }
});

test('у каждого элемента управления в обеих секциях есть имя без placeholder', () => {
  for (const id of ['replyPanel', 'personalForm']) {
    const section = ids.get(id);
    assert.ok(section, `Нет секции #${id}`);
    const controls = nodes.filter(node => within(node, section) && controlTags.has(node.name));
    assert.ok(controls.length, `Нет элементов управления в #${id}`);
    for (const node of controls) {
      const nameFromContent = ['button', 'summary'].includes(node.name) && text(node);
      assert.ok(ariaName(node) || hasLabel(node) || nameFromContent, `Нет имени без placeholder: ${describe(node)}`);
    }
  }
});

test('все ссылки aria-describedby разрешаются, поля связаны со своими пояснениями', () => {
  for (const node of nodes.filter(node => node.attrs.has('aria-describedby'))) {
    const refs = tokens(node.attrs.get('aria-describedby'));
    assert.ok(refs.length, `Пустой aria-describedby: ${describe(node)}`);
    for (const id of refs) assert.ok(ids.has(id), `Нет описания #${id} для ${describe(node)}`);
  }
  for (const [section, descriptions] of [
    ['replyPanel', {replyComment: 'commentNote', proposeOn: 'proposeNote', proposeStart: 'proposeNote', proposeEnd: 'proposeNote', proposeComment: 'proposeNote'}],
    ['personalForm', {pReminder: 'pReminderHint', pBody: 'pBodyHint'}],
  ]) {
    for (const [id, hintId] of Object.entries(descriptions)) {
      const field = ids.get(id);
      const hint = ids.get(hintId);
      assert.ok(within(field, ids.get(section)) && hasLabel(field), `Нет связанной подписи для #${id}`);
      assert.ok(within(hint, ids.get(section)) && text(hint), `Нет текста подсказки #${hintId}`);
      assert.ok(tokens(field.attrs.get('aria-describedby')).includes(hintId), `#${id} не ссылается на #${hintId}`);
    }
  }
});

test('все ссылки aria-labelledby разрешаются', () => {
  for (const node of nodes.filter(node => node.attrs.has('aria-labelledby'))) {
    const refs = tokens(node.attrs.get('aria-labelledby'));
    assert.ok(refs.length, `Пустой aria-labelledby: ${describe(node)}`);
    for (const id of refs) assert.ok(ids.has(id), `Нет подписи #${id} для ${describe(node)}`);
  }
});

test('группа вложений находится между действиями приглашения и комментарием', () => {
  const reply = ids.get('replyPanel');
  const group = ids.get('replyAttachments');
  assert.ok(reply && group, 'Нет панели ответа или группы вложений');
  assert.equal(group.parent, reply, '#replyAttachments не является дочерним элементом #replyPanel');
  const verbsIndex = reply.children.indexOf(ids.get('verbs'));
  const groupIndex = reply.children.indexOf(group);
  const commentIndex = reply.children.indexOf(ids.get('replyCommentRow'));
  assert.ok(verbsIndex >= 0 && verbsIndex < groupIndex && groupIndex < commentIndex,
    '#replyAttachments должен находиться после #verbs и перед #replyCommentRow');
});

test('форма новой встречи содержит именованную группу выбора файлов с живым статусом', () => {
  const group = ids.get('outAttachments');
  assert.ok(within(group, ids.get('newForm')));
  assert.equal(group.name, 'fieldset');
  assert.equal(text(group.children.find(node => node.name === 'legend')), 'Вложения встречи');
  const hint = ids.get('outAttachHint');
  assert.ok(within(hint, group) && text(hint));
  assert.ok(tokens(group.attrs.get('aria-describedby')).includes('outAttachHint'));
  const input = ids.get('outAttachPick');
  assert.ok(within(input, group) && hidden(input) && input.attrs.has('multiple'));
  assert.equal(input.name, 'input');
  assert.equal(input.attrs.get('type'), 'file');
  assert.ok(nodes.some(node => within(node, group) && node.name === 'button'
    && node.attrs.get('type') === 'button' && !hidden(node) && text(node)));
  const status = ids.get('outAttachStatus');
  assert.ok(within(status, group) && !hidden(status));
  assert.equal(status.attrs.get('role'), 'status');
  assert.equal(status.attrs.get('aria-live'), 'polite');
  assert.equal(status.attrs.get('aria-atomic'), 'true');
  const list = ids.get('outAttachList');
  assert.ok(within(list, group));
  assert.equal(list.name, 'ul');
});

test('у группы вложений есть свой заголовок, подсказка и вежливый атомарный статус', () => {
  const reply = ids.get('replyPanel');
  const group = ids.get('replyAttachments');
  const title = ids.get('replyAttachmentsTitle');
  const hint = ids.get('replyAttachmentsHint');
  const status = ids.get('replyAttachmentsStatus');
  assert.ok(reply && group, 'Нет панели ответа или группы вложений');
  assert.equal(group.attrs.get('role'), 'group');
  assert.ok(title && /^h[1-6]$/.test(title.name) && text(title), 'Нет заголовка #replyAttachmentsTitle');
  assert.ok(group.attrs.has('aria-labelledby')
    ? tokens(group.attrs.get('aria-labelledby')).includes('replyAttachmentsTitle')
    : within(title, group) && !hidden(title), 'Группа не связана со своим заголовком');
  assert.ok(within(hint, group) && text(hint), 'Нет текста подсказки #replyAttachmentsHint');
  assert.ok(tokens(reply.attrs.get('aria-describedby')).includes('replyAttachmentsHint'),
    '#replyPanel не ссылается на #replyAttachmentsHint');
  assert.ok(within(status, group) && !hidden(status), 'Нет видимой области статуса #replyAttachmentsStatus');
  assert.equal(status.attrs.get('role'), 'status');
  assert.equal(status.attrs.get('aria-live') ?? 'polite', 'polite');
  assert.equal(status.attrs.get('aria-atomic') ?? 'true', 'true');
});

test('в статической разметке группы вложений нет полей, а в #verbs нет кнопок', () => {
  const group = ids.get('replyAttachments');
  const verbs = ids.get('verbs');
  assert.ok(group && verbs, 'Нет группы вложений или действий приглашения');
  const formControls = new Set([...controlTags, 'fieldset', 'object', 'output']);
  for (const node of nodes) {
    if (within(node, group)) {
      assert.ok(!formControls.has(node.name), `Элемент управления в группе вложений: ${describe(node)}`);
    }
    if (within(node, verbs)) {
      // Кнопки действий добавляются скриптом, в статической разметке их нет.
      const button = node.name === 'button' || tokens(node.attrs.get('role')).includes('button')
        || (node.name === 'input' && /^(button|image|reset|submit)$/i.test(node.attrs.get('type') ?? ''));
      assert.ok(!button, `Статическая кнопка в #verbs: ${describe(node)}`);
    }
  }
});

test('действия приглашения и время личного события имеют именованные группы', () => {
  const reply = ids.get('replyPanel');
  const picker = ids.get('picker');
  const verbs = ids.get('verbs');
  for (const node of [picker, verbs]) {
    assert.ok(within(node, reply));
    assert.equal(node.attrs.get('role'), 'group');
    assert.ok(ariaName(node), `Нет имени группы: ${describe(node)}`);
  }
  for (const id of ['event', 'loadEvent', 'refresh']) assert.ok(within(ids.get(id), picker));
  assert.match(ariaName(verbs), /ответ(?:ить|ы?) на приглашение/iu);
  const personal = ids.get('personalForm');
  const fields = ['pStart', 'pEnd', 'pAllDay'].map(id => ids.get(id));
  const time = nodes.find(node => within(node, personal) && node.attrs.get('role') === 'group' && fields.every(field => within(field, node)));
  assert.ok(time && ariaName(time), 'Нет именованной группы даты и времени личного события');
});

test('поиск по теме в загруженном кэше и отдельный счётчик вне форм', () => {
  const panel = ids.get('pBrowse'), search = ids.get('pSearch'), count = ids.get('pCount');
  for (const node of [search, count]) {
    assert.ok(within(node, panel) && !hidden(node));
    assert.ok(!nodes.some(form => form.name === 'form' && within(node, form)));
  }
  assert.equal(search.name, 'input');
  assert.equal(search.attrs.get('type'), 'search');
  assert.equal(search.attrs.get('autocomplete'), 'off');
  assert.equal(search.attrs.get('aria-controls'), 'pCandidate');
  assert.ok(search.attrs.has('disabled') && !search.attrs.has('autofocus') && !search.attrs.has('form'));
  assert.ok(labels.some(label => within(label, panel) && !hidden(label) && label.attrs.get('for') === 'pSearch' && /тем/iu.test(text(label))));
  const hint = ids.get(search.attrs.get('aria-describedby'));
  assert.ok(within(hint, panel) && !hidden(hint));
  assert.match(text(hint), /только.*загруж.*кэш.*Esc.*очист/iu);
  assert.equal(count.attrs.get('role'), 'status');
  assert.equal(text(count), '');
  assert.deepEqual(nodes.filter(n => within(n, panel) && n.name === 'button').map(n => n.attrs.get('id')), ['pList', 'pOpen', 'pCheckDelete', 'pReconcile', 'pCheckLocation', 'pCheckDetails', 'pCheckBusy', 'pCheckReminder', 'pCheckSensitivity', 'pCheckCategories', 'pCheckTime']);
});

test('период копии — отдельный видимый статус рядом со счётчиком вне форм', () => {
  const coverage = ids.get('pCoverage'), count = ids.get('pCount');
  assert.ok(within(coverage, ids.get('pBrowse')) && !hidden(coverage));
  assert.ok(!nodes.some(form => form.name === 'form' && within(coverage, form)));
  const siblings = count.parent.children.filter(node => node.name);
  assert.ok(siblings[siblings.indexOf(count) + 1] === coverage);
  assert.equal(coverage.attrs.get('role'), 'status');
  assert.equal(text(coverage), '');
});

test('сведения о приглашении и сообщение личного события — вежливые статусы', () => {
  for (const [id, section] of [['details', 'replyPanel'], ['pMessage', 'personalForm']]) {
    const status = ids.get(id);
    assert.ok(within(status, ids.get(section)) && !hidden(status), `Нет видимой области статуса #${id}`);
    assert.equal(status.attrs.get('role'), 'status');
    assert.equal(status.attrs.get('aria-live') ?? 'polite', 'polite');
  }
});
