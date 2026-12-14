const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

// Разбор статической разметки с явными закрывающими тегами, без DOM.
const html = readFileSync('xpi/meetings.html', 'utf8');
const nodes = [];
const stack = [{children: []}];
const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const controlTags = new Set(['input', 'select', 'textarea', 'button', 'summary']);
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
  if (['script', 'style', 'title', 'textarea'].includes(name)) {
    const end = new RegExp(`</${name}\\s*>`, 'ig');
    end.lastIndex = token.lastIndex;
    const closing = end.exec(html);
    assert.ok(closing, `Нет закрывающего тега </${name}>`);
    node.children.push(html.slice(token.lastIndex, closing.index));
    token.lastIndex = closing.index;
  }
}
assert.equal(stack.length, 1, 'Незакрытые теги в документе');

const identified = nodes.filter(node => node.attrs.has('id'));
const ids = new Map(identified.map(node => [node.attrs.get('id'), node]));
const box = ids.get('occBox');
const refs = node => (node.attrs.get('aria-describedby') ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
const clean = value => String(value ?? '').replace(/&(?:nbsp|ensp|emsp|thinsp|Tab|NewLine);|&#(x[0-9a-f]+|[0-9]+);/gi, (entity, number) => {
  if (!number) return ' ';
  const code = /^x/i.test(number) ? Number.parseInt(number.slice(1), 16) : Number(number);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
}).replace(/\s+/g, ' ').trim();
const hidden = node => node.attrs.has('hidden') || node.attrs.get('aria-hidden') === 'true';
const text = node => hidden(node) ? '' : clean(node.children.map(child => {
  if (typeof child === 'string') return child;
  return controlTags.has(child.name) ? '' : text(child);
}).join(' '));
function within(node, ancestor) {
  for (let parent = node?.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true;
  }
  return false;
}
function controlName(node) {
  const id = node.attrs.get('id');
  const label = id && nodes.find(candidate => candidate.name === 'label' && candidate.attrs.get('for') === id && text(candidate));
  const nameFromContent = ['button', 'summary'].includes(node.name) ? text(node) : '';
  return clean(node.attrs.get('aria-label')) || (label ? text(label) : nameFromContent);
}

test('id уникальны во всём документе, точки привязки JS сохранены', () => {
  assert.equal(ids.size, identified.length, 'Повторяющиеся id в документе');
  for (const id of ids.keys()) assert.match(id, /^[^\t\n\f\r ]+$/);
  assert.equal(ids.get('orgEvent')?.name, 'select');
  assert.equal(box?.name, 'details');
  for (const [id, tag] of Object.entries({occDate: 'input', occStart: 'input', occEnd: 'input', occAudience: 'select', occPreview: 'button', occCancelPreview: 'button', occMessage: 'p'})) {
    assert.equal(ids.get(id)?.name, tag, `Неверный элемент #${id}`);
    assert.ok(within(ids.get(id), box), `#${id} вне #occBox`);
  }
});

test('у каждого элемента управления экземпляром есть имя без placeholder', () => {
  assert.ok(box);
  for (const node of nodes.filter(node => within(node, box) && controlTags.has(node.name))) {
    assert.ok(controlName(node), `Нет имени: ${node.name}#${node.attrs.get('id') ?? '(без id)'}`);
  }
});

test('дата и время сгруппированы, пояснение связано с группой и видно при открытии', () => {
  const fields = ['occDate', 'occStart', 'occEnd'].map(id => ids.get(id));
  const group = nodes.find(node => node.name === 'fieldset' && within(node, box) && fields.every(field => within(field, node)));
  assert.ok(group, 'Нет общей группы даты и времени');
  const legend = group.children.find(child => typeof child !== 'string');
  assert.ok(legend?.name === 'legend' && text(legend), 'Первым элементом группы должен быть непустой legend');
  const hint = ids.get('occHint');
  assert.ok(hint?.name === 'p' && hint.parent === box && !hidden(hint));
  assert.ok(refs(group).includes('occHint'));
  assert.match(text(hint), /серия целиком не изменяется/iu);
  for (const node of nodes.filter(node => node.attrs.has('aria-describedby'))) {
    assert.ok(refs(node).length, 'Пустой aria-describedby');
    for (const id of refs(node)) assert.ok(ids.has(id), `Не найдено описание #${id}`);
  }
});

test('кнопки различают изменение и отмену одного экземпляра; статус вежливый', () => {
  const change = controlName(ids.get('occPreview'));
  const cancel = controlName(ids.get('occCancelPreview'));
  assert.notEqual(change.toLowerCase(), cancel.toLowerCase());
  assert.match(change, /изменение одного экземпляра серии/iu);
  assert.match(cancel, /отмену одного экземпляра серии/iu);
  const status = ids.get('occMessage');
  assert.equal(status.attrs.get('role'), 'status');
  assert.equal(status.attrs.get('aria-live') ?? 'polite', 'polite');
  assert.ok(!hidden(status));
});
