const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

// Разбор статической разметки этой страницы: явные закрывающие теги,
// HTML void-элементы, комментарии и текстовые элементы без вложенных тегов.
function parse(html) {
  const nodes = [];
  const root = {children: []};
  const stack = [root];
  const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const rawTags = new Set(['script', 'style', 'textarea', 'title']);
  const token = /<!--[^]*?-->|<!doctype\s+html\s*>|<(\/?)([a-z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/iy;
  const attribute = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  let offset = 0;
  while (offset < html.length) {
    token.lastIndex = offset;
    const match = token.exec(html);
    assert.ok(match, `Не удалось разобрать HTML: ${html.slice(offset, offset + 60)}`);
    offset = token.lastIndex;
    const [source, close, tag, rawAttrs] = match;
    const parent = stack.at(-1);
    if (source.startsWith('<!')) continue;
    if (!tag) {
      parent.children.push(source);
      continue;
    }
    const name = tag.toLowerCase();
    if (close) {
      assert.equal(parent.name, name, `Лишний или неверно вложенный тег </${name}>`);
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
    if (voidTags.has(name)) continue;
    stack.push(node);
    if (rawTags.has(name)) {
      const end = new RegExp(`</${name}\\s*>`, 'ig');
      end.lastIndex = offset;
      const closing = end.exec(html);
      assert.ok(closing, `Нет закрывающего тега </${name}>`);
      node.children.push(html.slice(offset, closing.index));
      offset = closing.index;
    }
  }
  assert.equal(stack.length, 1, 'Незакрытые теги в форме');
  return nodes;
}

const html = readFileSync('xpi/meetings.html', 'utf8');
const nodes = parse(html);
const ids = new Map(nodes.filter(node => node.attrs.has('id')).map(node => [node.attrs.get('id'), node]));
const controls = nodes.filter(node => ['input', 'select', 'textarea'].includes(node.name));
const buttons = nodes.filter(node => node.name === 'button');
const labels = nodes.filter(node => node.name === 'label');
const describe = node => `${node.name}#${node.attrs.get('id') ?? '(без id)'}`;
const tokens = value => String(value ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
const clean = value => String(value ?? '').replace(/&(?:nbsp|ensp|emsp|thinsp|Tab|NewLine);|&#(x[0-9a-f]+|[0-9]+);/gi, (entity, number) => {
  if (!number) return ' ';
  const code = /^x/i.test(number) ? Number.parseInt(number.slice(1), 16) : Number(number);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
}).replace(/\s+/g, ' ').trim();

function within(node, ancestor) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true;
  }
  return false;
}

function text(node) {
  return clean(node.children.map(child => {
    if (typeof child === 'string') return child;
    if (controls.includes(child) || child.attrs.has('hidden') || child.attrs.get('aria-hidden') === 'true') return '';
    return child.name === 'img' ? child.attrs.get('alt') ?? '' : text(child);
  }).join(' '));
}

const labelable = node => node && (buttons.includes(node) || (controls.includes(node) && node.attrs.get('type')?.toLowerCase() !== 'hidden'));
const refs = node => tokens(node.attrs.get('aria-describedby'));

test('id непустые и уникальные', () => {
  const seen = new Set();
  for (const node of nodes.filter(node => node.attrs.has('id'))) {
    const id = node.attrs.get('id');
    assert.match(id, /^[^\t\n\f\r ]+$/, describe(node));
    assert.ok(!seen.has(id), `Повторный id: ${id}`);
    seen.add(id);
  }
});

test('каждая подпись явно связана с элементом управления и содержит текст', () => {
  assert.ok(labels.length, 'Подписи формы отсутствуют');
  for (const label of labels) {
    const target = ids.get(label.attrs.get('for'));
    assert.ok(labelable(target), `Нет элемента управления для подписи «${text(label)}»`);
    assert.ok(text(label), `Пустая подпись для ${describe(target)}`);
    for (const control of [...controls, ...buttons].filter(node => within(node, label))) {
      assert.equal(control, target, `В подпись вложен чужой элемент: ${describe(control)}`);
    }
  }
});

test('каждое поле имеет подпись или aria-label; placeholder не считается именем', () => {
  assert.ok(controls.length, 'Поля формы отсутствуют');
  for (const control of controls) {
    const id = control.attrs.get('id');
    assert.ok(clean(control.attrs.get('aria-label')) || (id && labels.some(label => label.attrs.get('for') === id && text(label))),
      `${describe(control)}: нет имени, независимого от placeholder`);
  }
});

test('aria-describedby ссылается только на существующие id, подсказки связаны с полями', () => {
  for (const node of nodes.filter(node => node.attrs.has('aria-describedby'))) {
    assert.ok(refs(node).length, `${describe(node)}: пустой aria-describedby`);
    for (const ref of refs(node)) assert.ok(ids.has(ref), `${describe(node)}: отсутствует #${ref}`);
  }
  for (const hint of nodes.filter(node => tokens(node.attrs.get('class')).includes('hint'))) {
    assert.ok(controls.some(control => refs(control).includes(hint.attrs.get('id'))), `Нет связи с подсказкой: ${describe(hint)}`);
  }
});

test('поля состава и ролей находятся в именованных группах, статус объявляется вежливо', () => {
  for (const group of [['required', 'optional', 'resources'], ['rosterEmail', 'rosterRole', 'rosterMembers']]) {
    const fieldset = nodes.find(node => node.name === 'fieldset' && group.every(id => ids.has(id) && within(ids.get(id), node)));
    assert.ok(fieldset, `Нет общей группы для ${group.join(', ')}`);
    const legend = fieldset.children.find(child => typeof child !== 'string');
    assert.ok(legend?.name === 'legend' && text(legend), 'Первым элементом fieldset должен быть непустой legend');
  }
  assert.equal(ids.get('status')?.attrs.get('aria-live'), 'polite');
});

test('у каждой статической кнопки непустое и различимое имя', () => {
  assert.ok(buttons.length, 'Кнопки формы отсутствуют');
  const names = new Set();
  for (const button of buttons) {
    const name = clean(button.attrs.get('aria-label')) || text(button);
    assert.ok(name, `${describe(button)}: нет имени кнопки`);
    assert.ok(!names.has(name), `${describe(button)}: повторяющееся имя «${name}»`);
    names.add(name);
  }
});
