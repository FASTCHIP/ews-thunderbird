const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

// Разбор статической страницы без DOM и выполнения скриптов.
const html = readFileSync('xpi/meetings.html', 'utf8');
const token = /<!--[\s\S]*?-->|<!doctype\s+html\s*>|<(\/?)([a-z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/iy;
const attribute = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const nodes = [];
const stack = [];
while (token.lastIndex < html.length) {
  const offset = token.lastIndex;
  const match = token.exec(html);
  assert.ok(match, `Не удалось разобрать HTML у позиции ${offset}`);
  const [source, close, tag, rawAttrs] = match;
  if (source.startsWith('<!')) continue;
  if (!tag) {
    const hint = stack.find(node => node.attrs.get('id') === 'orgListHint');
    if (hint) hint.text += source;
    continue;
  }
  const name = tag.toLowerCase();
  if (close) {
    assert.equal(stack.pop()?.name, name, `Неверно вложенный тег </${name}>`);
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
  const node = {name, attrs, text: ''};
  nodes.push(node);
  if (!voidTags.has(name)) stack.push(node);
  if (['script', 'style', 'title', 'textarea'].includes(name)) {
    const end = new RegExp(`</${name}\\s*>`, 'ig');
    end.lastIndex = token.lastIndex;
    const closing = end.exec(html);
    assert.ok(closing, `Нет закрывающего тега </${name}>`);
    token.lastIndex = closing.index;
  }
}
assert.equal(stack.length, 0, 'Незакрытые теги в документе');

const refs = node => (node.attrs.get('aria-describedby') ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
const identified = nodes.filter(node => node.attrs.has('id'));
const ids = new Map(identified.map(node => [node.attrs.get('id'), node]));

test('в статической разметке id уникальны и все aria-describedby разрешаются', () => {
  assert.equal(ids.size, identified.length, 'Повторяющиеся id в документе');
  for (const id of ids.keys()) assert.match(id, /^[^\t\n\f\r ]+$/);
  for (const node of nodes.filter(node => node.attrs.has('aria-describedby'))) {
    assert.ok(refs(node).length, `Пустой aria-describedby у ${node.name}`);
    for (const ref of refs(node)) assert.ok(ids.has(ref), `Отсутствует #${ref}`);
  }
});

test('кнопка просмотра описана предупреждением о режиме организатора', () => {
  const open = ids.get('orgLoad');
  assert.equal(open?.name, 'button');
  assert.ok(refs(open).includes('orgWarning'));
  assert.equal(ids.get('orgWarning')?.attrs.get('role'), 'status');
});

test('подсказка списка организатора описывает серии, просмотр и действия с экземпляром', () => {
  const hint = ids.get('orgListHint');
  const event = ids.get('orgEvent');
  assert.ok(hint, 'Нет #orgListHint');
  assert.equal(event?.name, 'select', 'Нет списка #orgEvent');
  assert.ok(refs(event).includes('orgListHint'), 'Список не связан с подсказкой');

  const text = hint.text.replace(/\s+/gu, ' ').trim();
  assert.ok([...text].length <= 400, 'Подсказка длиннее 400 символов');
  assert.match(text, /отправленн\p{L}* встречи и сери\p{L}*/iu);
  assert.doesNotMatch(text, /(?:только|лишь|исключительно)\s+(?:отправленн\p{L}*\s+)?разов\p{L}*\s+встреч/iu);
  assert.match(text, /серия открывается для просмотра, а её тему и место можно изменить в блоке ниже,? только если клиент разрешает изменения/iu);
  assert.match(text, /изменить или отменить[^.!?]*один экземпляр[^.!?]*в блоке ниже/iu);
  assert.match(text, /изменить или отменить[^.!?]*в блоке ниже,? только если клиент разрешает изменения/iu);
  assert.match(text, /в режиме (?:«только чтение»|только чтения) доступен (?:только|лишь) просмотр/iu);

  const dispatch = text.split(/[.!?]+/u).map(sentence => sentence.trim())
    .filter(sentence => /рассыл|отправ(?:ля|ит)|уведомлен/iu.test(sentence));
  assert.ok(dispatch.length, 'Не сказано, что просмотр ничего не рассылает');
  for (const sentence of dispatch) {
    assert.match(sentence, /^просмотр ничего не (?:рассылает|отправляет)$/iu);
  }
});
