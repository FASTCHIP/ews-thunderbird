'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual: same} = require('node:util');
const xpiDir = process.env.EWS_PREVIEW_XPI_DIR;
const scope = vm.createContext({});
loadPreview(scope);

function loadPreview(scope) {
  if (xpiDir===undefined) {
    for (const name of ['core','personal-file-check','personal-file-preview','personal-file-preview-ui','personal-description-risk'])
      vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);
    return;
  }
  assert.ok(xpiDir.trim(),'Не задан каталог EWS_PREVIEW_XPI_DIR');
  const read = name => fs.readFileSync(require('node:path').join(xpiDir,name),'utf8');
  const api = read('api.js');
  function unique(anchor) {
    const index = api.indexOf(anchor);
    assert.ok(index>=0 && index===api.lastIndexOf(anchor),`В api.js ожидается ровно один якорь: ${anchor}`);
    return index;
  }
  const start = unique('function makeEwsRuntime(URL){');
  const end = unique('return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};');
  assert.ok(start<end,'Неверный порядок якорей makeEwsRuntime');
  // Только в тестовой VM меняем возврат фабрики, не запуская код Thunderbird.
  const runtime = api.slice(start,end) + 'return {Ews,PersonalFileCheck,PersonalFilePreview,PersonalDescriptionRisk};\n}';
  Object.assign(scope,vm.runInContext(`(${runtime})()`,scope,{filename:'api.js'}));
  vm.runInContext(read('personal-file-preview-ui.js'),scope,{filename:'personal-file-preview-ui.js'});
}

const sha = data => createHash('sha256').update(data).digest('hex');
const file = () => ({kind:'file',inline:false,name:'Новый.txt',type:'text/plain',bytes:Uint8Array.of(7,8,9)});

const encode = text => new TextEncoder().encode(text);
function fixture(firstRead) {
  const binding = Object.freeze({mailboxKey:'box',itemId:'event',changeKey:'v1',generation:3,
    owner:'owner-A',folderId:'folder-A'});
  const bytes = {first:Uint8Array.of(11,12),second:Uint8Array.of(21,22),third:Uint8Array.of(31,32)};
  const attachments = Object.keys(bytes).map(id=>({id,kind:'file',inline:false,
    name:id==='third' ? 'Сосед.txt' : 'План.txt',type:'text/plain',size:2}));
  const snapshot = {mailboxKey:'box',itemId:'event',changeKey:'v1',personal:true,complete:true,attachments};
  const proof = {...binding,personal:true,complete:true,canRead:true,canModify:true,snapshot};
  const description = 'Описание\r\nБез изменений';
  const native = {format:'Text',bytes:encode(description),complete:true};
  const reply = () => ({mailboxKey:'box',itemId:'event',changeKey:'v1',bodies:[{
    namespaceURI:scope.Ews.t,localName:'Body',children:[],textContent:description,
    attrs:{BodyType:'Text',IsTruncated:'false'}
  }]});
  const event = {proof,bytes,description,best:description,native,Text:reply(),Best:reply()};
  const counts = {attempts:0,effects:0,reads:0};
  const local = {pending:null};
  function attempt(operation,loss) {
    assert.equal(JSON.parse(local.pending).kind,operation.kind);
    counts.attempts++;
    if (loss==='before') return 'unknown';
    if (operation.kind==='description') {
      replaceText(event,operation.text);
    } else if (operation.kind==='remove') {
      const index = attachments.findIndex(row=>row.id===operation.id);
      assert.notEqual(index,-1);
      attachments.splice(index,1);
      delete bytes[operation.id];
    } else {
      attachments.push({id:'assigned',...operation.row});
      bytes.assigned = Uint8Array.from(operation.data);
    }
    proof.changeKey = snapshot.changeKey = 'v2';
    event.Text.changeKey = event.Best.changeKey = proof.changeKey;
    proof.generation++;
    counts.effects++;
    return loss==='after' ? 'unknown' : 'ack';
  }
  function read() {
    counts.reads++;
    const snapshot = structuredClone(event);
    return counts.reads===1 && firstRead ? firstRead(snapshot) : snapshot;
  }
  function submit(operation,loss) {
    if (loss==='crash') return 'stopped';
    if (attempt(operation,loss)!=='ack') return 'unknown';
    const check = operation.kind==='description' ? recoverDescription : recover;
    if (check(local.pending,read)!=='applied') return 'unknown';
    local.pending = null;
    return 'applied';
  }
  function open() {
    // Первый вызов источника — при открытии. Отзыв доказательства закрывает
    // тот же сеанс при list, выборе или view, независимо от отмены на странице.
    let before,verifyBytes;
    const preview = scope.PersonalFilePreview(binding,()=>{
      if (local.pending!==null || !sameContext(binding,event.proof) || !safeWithExactBytes(event)) return null;
      const current = manifest(event);
      if (!before) {
        verifyBytes=scope.PersonalDescriptionRisk.captureBytes(event,sha);
        if (!verifyBytes) return null;
        before=current;
      } else if (verifyBytes(event)!=='same' || !same(before,current)) return null;
      return event.proof;
    });
    return {preview,stage:choice=>stage(local,submit,choice,binding,preview,before)};
  }
  return {event,counts,local,read,open,stage:choice=>open().stage(choice),
    describe:text=>stageDescription(event,local,submit,text,binding)};
}

// Методы синтетического узла создаём после клонирования данных ответа.
function bodyReasons(event,mode) {
  const bodies = event[mode]?.bodies;
  const body = bodies?.length===1 ? bodies[0] : null;
  const node = body && {...body,getAttribute:k=>body.attrs[k]??null,
    getAttributeNS:(_,k)=>body.attrs[k]??null};
  const description = mode==='Best' ? event.best : event.description;
  return Array.from(scope.PersonalDescriptionRisk.body(mode,node,{description}));
}

// В эмуляторе доказан только полный нативный Text в UTF-8 без ссылок CID.
function safe(event) {
  const {native,proof,bytes} = event;
  if (native?.complete!==true || native.format!=='Text' || !(native.bytes instanceof Uint8Array)) return false;
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(native.bytes); }
  catch { return false; }
  // Эти предупреждения допустимы только при независимом подтверждении исходника.
  for (const [mode,warning] of [['Text','text-projection'],['Best','source-format-unknown']]) {
    const reply = event[mode];
    if (!same(bodyReasons(event,mode),[warning]) ||
        ['mailboxKey','itemId','changeKey'].some(k=>reply[k]!==proof[k]) ||
        reply.bodies[0].textContent!==text) return false;
  }
  return !/cid:/i.test(text) && !scope.PersonalDescriptionRisk.attachments(proof,proof.snapshot).length &&
    proof.snapshot.attachments.every(row=>
      row.kind==='file' && row.inline===false && !('contentId' in row || 'cid' in row) &&
      bytes[row.id] instanceof Uint8Array && bytes[row.id].length===row.size);
}

function safeWithExactBytes(event) {
  const {bytes,proof} = event, rows = proof.snapshot.attachments;
  return bytes!==null && typeof bytes==='object' && Reflect.ownKeys(bytes).length===rows.length &&
    rows.every(row=>Object.hasOwn(bytes,row.id)) && safe(event);
}

function manifest({proof,bytes,description,native}) {
  return {description:sha(description),native:{format:native.format,hash:sha(native.bytes)},
    files:proof.snapshot.attachments.map(row=>({...row,hash:sha(bytes[row.id])}))};
}

// Равные подписи скрывают ошибку выбора, а эмулятор удаляет по choice независимо от просмотра.
function assertPreviewRows({before,after},choice) {
  assert.equal(new Set(before).size,before.length);
  const remove = typeof choice==='number';
  assert.equal(after.length,before.length+(remove ? -1 : 1));
  let next = 0;
  for (let i=0;i<before.length;i++) {
    if (remove && i===choice) continue;
    assert.strictEqual(after[next++],before[i],`Не сохранена ссылка на строку №${i+1}`);
  }
  if (remove) assert.ok(!after.includes(before[choice]));
  else assert.ok(!before.includes(after[next]));
}

// В эмуляторе оба поля обязательны, даже если их нет одновременно в журнале и ответе.
function sameContext(binding,proof) {
  return ['owner','folderId'].every(key=>{
    const id = Object.getOwnPropertyDescriptor(binding,key)?.value;
    return typeof id==='string' && id.length>0 && Object.getOwnPropertyDescriptor(proof,key)?.value===id;
  });
}

// Даже одинаковые проекции разных сеансов не взаимозаменяемы.
function stage(local,submit,choice,binding,preview,before) {
  if (!preview || !before || local.pending!==null) return null;
  let view, operation, target;
  if (typeof choice==='number') {
    view = preview.remove(choice);
    if (!view) return null;
    target = before.files[choice].id;
    operation = {kind:'remove',id:target};
  } else {
    const copy = structuredClone(choice);
    view = preview.add(copy);
    if (!view) return null;
    const {bytes,...fields} = copy;
    const row = Object.freeze({...fields,size:bytes.length});
    operation = {kind:'add',row,data:Object.freeze(Array.from(bytes))};
    target = {...row,hash:sha(bytes)};
  }
  Object.freeze(operation);
  function confirm(selected,loss) {
    if (preview.view()!==view || selected!==view || local.pending!==null) return 'blocked';
    assertPreviewRows(view,choice);
    preview.cancel();
    local.pending = JSON.stringify({binding,before,kind:operation.kind,target});
    return submit(operation,loss);
  }
  return {view,confirm,cancel:preview.cancel};
}

// Новый экземпляр получает только сериализованную запись и чтение, без команды записи.
function recover(serialized,read) {
  try { return compareFiles(JSON.parse(serialized),read()); }
  catch { return 'unknown'; }
}

function compareFiles({binding,before,kind,target},event) {
  const p = event.proof, s = p.snapshot;
  if (!sameContext(binding,p) || p.canRead!==true || p.personal!==true || p.complete!==true ||
      !scope.PersonalFileCheck.validSnapshot(s) ||
      ['mailboxKey','itemId'].some(k=>p[k]!==binding[k] || s[k]!==binding[k]) || p.changeKey!==s.changeKey ||
      !safeWithExactBytes(event)) return 'unknown';
  // Только модель эмулятора, не правило Exchange: v1 → v2 за одно поколение.
  if (binding.changeKey!=='v1' || !Number.isSafeInteger(binding.generation)) return 'unknown';
  const now = manifest(event);
  if (p.changeKey===binding.changeKey)
    return p.generation===binding.generation && same(now,before) ? 'unchanged' : 'unknown';
  if (p.changeKey!=='v2' || p.generation!==binding.generation+1) return 'unknown';
  if (!same(now.native,before.native) || now.description!==before.description) return 'unknown';
  if (kind==='remove' && before.files.some(row=>row.id===target))
    return same(now.files,before.files.filter(row=>row.id!==target)) ? 'applied' : 'unknown';
  if (kind==='add' && now.files.length===before.files.length+1) {
    const {id,...added} = now.files.at(-1);
    if (same(now.files.slice(0,-1),before.files) && same(added,target)) return 'applied';
  }
  return 'unknown';
}

test('Удаление №2 — контрпример: метаданные исчезли, но байты остались',()=>{
  const f = fixture(), before = structuredClone(f.event), session = f.stage(1);
  assert.equal(session.confirm(session.view,'after'),'unknown');
  const saved = f.local.pending, expected = manifest(f.event);
  f.event.bytes.second = before.bytes.second;
  assert.deepEqual(f.event.proof.snapshot.attachments.map(row=>row.id),['first','third']);
  assert.deepEqual(f.event.bytes,before.bytes);
  assert.equal(safe(f.event),true);
  assert.deepEqual(manifest(f.event),expected);
  assert.equal(compareFiles(JSON.parse(saved),f.event),'unknown');
  assert.equal(recover(saved,f.read),'unknown');
  assert.equal(session.confirm(session.view),'blocked');
  assert.equal(f.stage(1),null);
  assert.equal(f.local.pending,saved);
  assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
});

const replacement = 'Новый план\r\nСрок: пятница 📎';
test('Описание — контрпример: после потери ответа текст совпал, но изменён второй одноимённый файл',()=>{
  const f = descriptionFixture(), before = structuredClone(f.event);
  const [a,b] = before.proof.snapshot.attachments;
  assert.equal(a.name,b.name);
  assert.notEqual(a.id,b.id);
  const session = f.describe(replacement);
  assert.equal(session.confirm(session.view,'after'),'unknown');
  f.event.bytes.second[0]++;
  assert.equal(f.event.description,replacement);
  assert.deepEqual(f.event.native.bytes,encode(replacement));
  assert.deepEqual(f.event.proof.snapshot.attachments,before.proof.snapshot.attachments);
  assert.deepEqual(f.event.bytes.first,before.bytes.first);
  assert.notDeepEqual(f.event.bytes.second,before.bytes.second);
  assert.equal(safe(f.event),true);
  assert.equal(recoverDescription(f.local.pending,f.read),'unknown');
  assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
});

// В новую VM загружаем исходники тех же проверок, а не замыкания старого сеанса.
const recoveryCode = [bodyReasons,safe,safeWithExactBytes,manifest,sameContext,
  compareFiles,descriptionSnapshot,recover,recoverDescription].join('\n');

function restartRecovery(journal,server) {
  assert.equal(typeof journal,'string');
  assert.equal(typeof server,'string');
  const fresh = vm.createContext({sha,same,TextEncoder,TextDecoder});
  loadPreview(fresh);
  assert.notEqual(fresh.PersonalFilePreview,scope.PersonalFilePreview);
  const run = vm.runInContext(`(function(journal,server) {
    'use strict';
    const scope = globalThis;
    const encode = text => Uint8Array.from(new TextEncoder().encode(text));
    ${recoveryCode}
    let reads = 0;
    const source = Object.freeze({read() {
      reads++;
      const event = JSON.parse(server);
      event.native.bytes = Uint8Array.from(event.native.bytes);
      for (const id of Object.keys(event.bytes)) event.bytes[id] = Uint8Array.from(event.bytes[id]);
      return event;
    }});
    const check = JSON.parse(journal).kind==='description' ? recoverDescription : recover;
    const status = check(journal,source.read);
    return {status,reads,commands:Reflect.ownKeys(source),isolated:
      typeof session==='undefined' && typeof f==='undefined' && typeof fixture==='undefined' &&
      typeof attempt==='undefined' && typeof submit==='undefined' && typeof confirm==='undefined'};
  })`,fresh);
  return structuredClone(run(journal,server));
}

function serializeServer(event) {
  return JSON.stringify(event,(_,value)=>value instanceof Uint8Array ? Array.from(value) : value);
}

for (const [title,create,start,check] of [
  ['Замена Text',descriptionFixture,f=>f.describe(replacement),recoverDescription],
  ['Добавление',fixture,f=>f.stage(file()),recover],
  ['Удаление №2',fixture,f=>f.stage(1),recover]
]) {
  for (const loss of ['before','after']) {
    test(`${title}: потеря ответа ${loss} — новая VM эмулятора, только чтение без повтора`,()=>{
      const f = create(), session = start(f);
      assert.equal(session.confirm(session.view,loss),'unknown');
      const counts = {attempts:1,effects:Number(loss==='after'),reads:0};
      assert.deepEqual(f.counts,counts);
      const journal = f.local.pending, server = serializeServer(f.event);
      const other = structuredClone(f.event);
      other.bytes.first[0]++;
      assert.equal(safeWithExactBytes(other),true);
      const conflict = serializeServer(other);
      assert.notEqual(conflict,server);
      const status = loss==='before' ? 'unchanged' : 'applied';
      for (const [data,expected] of [[server,status],[conflict,'unknown'],[server,status]]) {
        assert.deepEqual(restartRecovery(journal,data),{
          status:expected,reads:1,commands:['read'],isolated:true
        });
      }
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(start(f),null);
      assert.equal(f.local.pending,journal);
      assert.equal(serializeServer(f.event),server);
      assert.deepEqual(f.counts,counts);
    });
  }
  for (const key of ['owner','folderId']) {
    const faults = [p=>p[key]='other',p=>delete p[key]];
    test(`${title}: подмена или отсутствие ${key} до просмотра и при подтверждении`,()=>{
      for (const change of faults) {
        const f = create(), session = start(f);
        change(f.event.proof);
        const current = structuredClone(f.event);
        assert.equal(start(f),null);
        assert.equal(session.confirm(session.view),'blocked');
        assert.equal(f.local.pending,null);
        assert.deepEqual(f.event,current);
        assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
      }
    });
    for (const loss of ['after','before']) {
      test(`${title}: потеря ответа ${loss} — другой или отсутствующий ${key} при тех же ключах и байтах`,()=>{
        const f = create(), session = start(f), competing = start(f);
        assert.equal(session.confirm(session.view,loss),'unknown');
        const saved = f.local.pending, current = structuredClone(f.event);
        assert.equal(JSON.parse(saved).binding[key],current.proof[key]);
        for (const change of faults) {
          const other = f.read(), record = JSON.parse(saved);
          change(other.proof);
          assert.equal(check(saved,()=>other),'unknown');
          change(record.binding);
          assert.equal(check(JSON.stringify(record),f.read),'unknown');
          if (!Object.hasOwn(record.binding,key)) assert.equal(check(JSON.stringify(record),()=>other),'unknown');
        }
        assert.equal(session.confirm(session.view),'blocked');
        assert.equal(competing.confirm(competing.view),'blocked');
        assert.equal(start(f),null);
        assert.equal(check(saved,f.read),loss==='after' ? 'applied' : 'unchanged');
        assert.equal(f.local.pending,saved);
        assert.deepEqual(f.event,current);
        assert.deepEqual(f.counts,{attempts:1,effects:Number(loss==='after'),reads:5});
      });
    }
  }
  for (const fault of ['отказ чтения','подмена соседнего файла']) {
    test(`${title} — контрпример: ACK получен, но ${fault}`,()=>{
      let saved, observed;
      const f = create(snapshot=>{
        saved = f.local.pending;
        if (fault==='отказ чтения') throw new Error('Нет ответа');
        snapshot.bytes.first[0]++;
        observed = snapshot;
        return snapshot;
      });
      const before = manifest(f.event), session = start(f), competing = start(f);
      assert.equal(session.confirm(session.view,'none'),'unknown');
      assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
      assert.equal(typeof saved,'string');
      assert.deepEqual(JSON.parse(saved).before,before);
      assert.equal(f.local.pending,saved);
      const current = structuredClone(f.event);
      if (fault==='подмена соседнего файла') {
        const expected = structuredClone(current);
        expected.bytes.first[0]++;
        assert.deepEqual(observed,expected);
        assert.equal(safe(observed),true);
      }
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(competing.confirm(competing.view),'blocked');
      assert.equal(start(f),null);
      assert.equal(f.stage(0),null);
      assert.equal(f.describe('Ещё замена'),null);
      assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
      assert.equal(check(saved,f.read),'applied');
      assert.deepEqual(f.counts,{attempts:1,effects:1,reads:2});
      assert.equal(f.local.pending,saved);
      assert.deepEqual(f.event,current);
    });
  }
}

function descriptionFixture(firstRead,count=2) {
  const f = fixture(firstRead);
  for (const {id} of f.event.proof.snapshot.attachments.splice(count)) delete f.event.bytes[id];
  return f;
}

function descriptionSnapshot(event,binding) {
  const p = event?.proof;
  if (!p || !sameContext(binding,p) || !scope.PersonalFilePreview(binding,()=>p) || !safeWithExactBytes(event) ||
      !same(event.native.bytes,encode(event.description))) return null;
  return manifest(event);
}

function stageDescription(event,local,submit,text,binding) {
  if (local.pending!==null || typeof text!=='string' || text===event.description ||
      /cid:/i.test(text) || new TextDecoder().decode(encode(text))!==text) return null;
  const before = descriptionSnapshot(event,binding);
  if (!before) return null;
  const view = Object.freeze({before:event.description,after:text});
  let closed = false;
  function confirm(selected,loss) {
    if (closed || selected!==view || local.pending!==null) return 'blocked';
    closed = true;
    if (!same(descriptionSnapshot(event,binding),before)) return 'blocked';
    const kind = 'description', target = sha(encode(text));
    local.pending = JSON.stringify({kind,binding,before,target});
    return submit({kind,text},loss);
  }
  return {view,confirm,cancel:()=>{ closed = true; }};
}

// Только в этом эмуляторе известен единственный переход v1 → v2.
function recoverDescription(serialized,read) {
  try {
    const {kind,binding,before,target} = JSON.parse(serialized);
    if (kind!=='description' || binding.changeKey!=='v1' || target===before.description) return 'unknown';
    const event = read(), original = event.proof.changeKey===binding.changeKey;
    const expected = original ? binding : {...binding,changeKey:'v2',generation:binding.generation+1};
    const now = descriptionSnapshot(event,expected);
    if (original) return same(now,before) ? 'unchanged' : 'unknown';
    return same(now,{description:target,native:{format:'Text',hash:target},files:before.files})
      ? 'applied' : 'unknown';
  } catch { return 'unknown'; }
}

const htmlBest = e=>{
  const body = e.Best.bodies[0];
  body.attrs.BodyType = 'HTML';
  body.textContent = '<img src="CiD:second">';
};
test('Контрпример: безопасный снимок и нативный Text, но Best сообщает HTML с CID',()=>{
  const f = fixture(), before = structuredClone(f.event);
  assert.deepEqual(bodyReasons(f.event,'Text'),['text-projection']);
  assert.deepEqual(bodyReasons(f.event,'Best'),['source-format-unknown']);
  htmlBest(f.event);
  assert.deepEqual(f.event.native,before.native);
  assert.deepEqual(f.event.proof,before.proof);
  assert.deepEqual(bodyReasons(f.event,'Best'),['html','body-unverified']);
  assert.equal(f.stage(1),null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
});

const substitutions = [
  e=>e.native.format='HTML',
  e=>e.native.bytes = encode(e.description.replace('\r\n','\n')),
];

test('Контрпример: те же Text и Best скрывают смену формата или исходных байтов',()=>{
  for (const change of substitutions) {
    const f = fixture(), session = f.stage(1);
    const before = structuredClone(f.event);
    change(f.event);
    assert.equal(f.event.description,before.description);
    assert.equal(f.event.best,before.best);
    assert.notDeepEqual(f.event.native,before.native);
    assert.notDeepEqual(manifest(f.event),manifest(before));
    assert.equal(session.confirm(session.view),'blocked');
    assert.equal(f.local.pending,null);
    assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
  }
});

test('Контрпример: одинаковая проекция не подтверждает ни другой номер, ни другие байты',()=>{
  const f = fixture();
  const original = structuredClone(f.event);
  for (const [a,b] of [[1,0],[file(),{...file(),bytes:Uint8Array.of(9,8,7)}]]) {
    const chosen = f.stage(a), other = f.stage(b);
    assert.deepEqual(chosen.view,other.view);
    assertPreviewRows(chosen.view,a);
    assertPreviewRows(other.view,b);
    for (const wrong of [undefined,true,other.view,structuredClone(chosen.view)])
      assert.equal(chosen.confirm(wrong),'blocked');
    chosen.cancel();
    assert.equal(chosen.confirm(chosen.view),'blocked');
  }
  assert.deepEqual(f.event,original);
  assert.equal(f.local.pending,null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
});

// Страница получает только подписи и просмотр. Подтверждение остаётся у тестового хоста.
function previewClick(kind,index,changeBeforeClick) {
  const f = fixture(), original = structuredClone(f.event);
  const {preview,stage} = f.open(), files = preview.list();
  const labels = original.proof.snapshot.attachments.map(({name,size})=>({name,size}));
  assert.deepEqual(structuredClone(files),labels);
  const doc = {createElement:tag=>({tag,ownerDocument:doc,children:[],attrs:{},textContent:'',
    replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){this.attrs[k]=v;},
    removeAttribute(k){delete this.attrs[k];},focus(){doc.activeElement=this;},click(){this.onclick();}})};
  const root = doc.createElement('div'), calls = [];
  let session, staged, shown, choice;
  function choose(input) {
    choice = structuredClone(input);
    session = stage(input);
    staged = session?.view ?? null;
    return staged;
  }
  scope.PersonalFilePreviewUI(root,()=>({
    files,
    remove(index){calls.push(index); return choose(index);},
    addLocal(...args){calls.push(args); return choose(file());},
    view(){shown=preview.view(); return shown;},
    cancel:preview.cancel
  }));
  function nodes(el) { return [el,...el.children.flatMap(nodes)]; }
  function buttons() {
    const all = nodes(root);
    assert.doesNotMatch(JSON.stringify(all.map(n=>[n.textContent,n.attrs])),
      /first|second|third|assigned|box|event|owner-A|folder-A|v1|bytes|hash|[a-f0-9]{64}|11,12|21,22|31,32|7,8,9|BwgJ/);
    return all.filter(n=>n.tag==='button');
  }
  const [opener] = buttons();
  opener.click();
  const [panel] = root.children, actions = buttons();
  const before = ['№1: План.txt (2 Б)','№2: План.txt (2 Б)','№3: Сосед.txt (2 Б)'];
  const remove = kind==='remove';
  const after = remove ? [before[0],'№2: Сосед.txt (2 Б)'] : [...before,'№4: Новый.txt (3 Б)'];
  assert.deepEqual(actions.map(b=>b.textContent),[...before.map(s=>'Удалить '+s),'Добавить тестовый файл','Отмена']);
  assert.equal(session,undefined);
  const restore = changeBeforeClick?.(f.event.proof,f.event.bytes);
  const changed = restore && structuredClone(f.event);
  actions[remove ? index : 3].click();
  assert.deepEqual(calls,remove ? [index] : [[]]);
  if (restore) {
    assert.equal(session,null);
    assert.equal(staged,null);
    assert.equal(shown,undefined);
    assert.deepEqual(f.event,changed);
    assert.equal(f.local.pending,null);
    assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    const [status,cancel] = panel.children;
    assert.deepEqual(panel.children,[status,cancel]);
    assert.equal(status.attrs.role,'status');
    assert.equal(status.textContent,'Предпросмотр недоступен.');
    assert.deepEqual(buttons(),[cancel]);
    assert.equal(cancel.textContent,'Отмена');
    restore();
    actions[index].click();
    assert.deepEqual(calls,[index]);
    assert.equal(preview.list(),null);
    assert.equal(preview.remove(index),null);
    assert.equal(preview.view(),null);
    assert.equal(stage(index),null);
    assert.deepEqual(panel.children,[status,cancel]);
    unchanged();
    return;
  }
  assert.ok(shown);
  assert.equal(staged,shown);
  assert.equal(shown,session.view);
  assert.strictEqual(shown.before,files);
  assert.deepEqual(shown.before[0],shown.before[1]);
  assertPreviewRows(shown,index);
  assert.deepEqual(structuredClone(shown),{before:labels,
    after:remove ? labels.filter((_,i)=>i!==index) : [...labels,{name:'Новый.txt',size:3}]});
  assert.deepEqual(panel.children.filter(n=>n.tag==='section').map(section=>[
    section.children[0].textContent,nodes(section).filter(n=>n.tag==='li').map(n=>n.textContent)
  ]),[['До',before],['После',after]]);
  const remaining = buttons();
  assert.deepEqual(remaining.map(b=>b.textContent),['Отмена']);
  function unchanged() {
    assert.equal(f.local.pending,null);
    assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    assert.deepEqual(f.event,original);
  }
  unchanged();
  return {f,original,session,shown,choice,unchanged,root,opener,panel,cancel:remaining[0],preview,stage};
}

for (const id of ['second','first','third']) {
  test(`Удаление №2 через UI: после list изменён байт ${id} без изменения размера`,()=>{
    previewClick('remove',1,(proof,bytes)=>{
      const row = proof.snapshot.attachments.find(row=>row.id===id);
      const original = bytes[id].slice();
      bytes[id][0]++;
      assert.equal(bytes[id].length,row.size);
      assert.notDeepEqual(bytes[id],original);
      return ()=>bytes[id].set(original);
    });
  });

  test(`Изменение ${id} закрывает открытие без помощи отмены UI`,()=>{
    for (const choice of [1,file()]) {
      const f = fixture(), original = structuredClone(f.event), {preview,stage} = f.open();
      assert.ok(preview.list());
      f.event.bytes[id][0]++;
      assert.equal(safeWithExactBytes(f.event),true);
      assert.deepEqual(f.event.proof,original.proof);
      assert.equal(stage(choice),null);
      f.event.bytes[id][0]--;
      assert.equal(preview.list(),null);
      assert.equal(preview.view(),null);
      assert.equal(stage(choice),null);
      assert.deepEqual(f.event,original);
      assert.equal(f.local.pending,null);
      assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    }
  });

  test(`Удаление №2: возврат байта ${id} после отказа не разрешает подтверждение`,()=>{
    const {f,session,shown,unchanged,preview,stage} = previewClick('remove',1);
    f.event.bytes[id][0]++;
    assert.equal(session.confirm(shown),'blocked');
    f.event.bytes[id][0]--;
    assert.equal(preview.view(),null);
    assert.equal(preview.list(),null);
    assert.equal(session.confirm(shown),'blocked');
    assert.equal(stage(1),null);
    unchanged();
  });
}

test('Удаление №2 через UI: перестановка одноимённых файлов после показа закрывает сеанс',()=>{
  previewClick('remove',1,proof=>{
    const rows = proof.snapshot.attachments;
    assert.deepEqual(rows.map(row=>row.id),['first','second','third']);
    const swap = ()=>{ [rows[0],rows[1]] = [rows[1],rows[0]]; };
    swap();
    assert.deepEqual(rows.map(row=>row.id),['second','first','third']);
    return swap;
  });
});

test('Удаление №2 через UI: замена снимка равной копией после показа закрывает сеанс',()=>{
  previewClick('remove',1,proof=>{
    const snapshot = proof.snapshot;
    // Меняется только ссылка на снимок, даже массив строк остаётся прежним.
    proof.snapshot = {...snapshot};
    return ()=>{ proof.snapshot = snapshot; };
  });
});

for (const [title,kind,index,target] of [
  ['Удаление №1','remove',0,'first'],
  ['Удаление №2','remove',1,'second'],
  ['Добавление','add']
]) {
  for (const mode of ['Отмена','Escape']) {
    test(`${title} через UI: ${mode} закрывает стадию без попытки`,()=>{
      const {session,shown,unchanged,root,opener,panel,cancel} = previewClick(kind,index);
      if (mode==='Отмена') cancel.click();
      else panel.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
      assert.deepEqual(root.children,[opener]);
      assert.equal(session.confirm(shown),'blocked');
      unchanged();
    });
  }

  test(`${title} через UI: только хост подтверждает точный просмотр, потеря ответа после эффекта`,()=>{
    const {f,original,session,shown,unchanged} = previewClick(kind,index);
    assert.equal(session.confirm(structuredClone(shown)),'blocked');
    unchanged();
    assert.equal(session.confirm(shown,'after'),'unknown');
    assert.deepEqual(f.counts,{attempts:1,effects:1,reads:0});
    const saved = f.local.pending, current = structuredClone(f.event);
    const {bytes,...fields} = file(), added = {...fields,size:bytes.length};
    assert.deepEqual(JSON.parse(saved),{kind,before:manifest(original),
      binding:{mailboxKey:'box',itemId:'event',changeKey:'v1',generation:3,owner:'owner-A',folderId:'folder-A'},
      target:kind==='remove' ? target : {...added,hash:sha(bytes)}});
    const rows = original.proof.snapshot.attachments, expectedBytes = {...original.bytes};
    if (kind==='remove') {
      assert.notDeepEqual(original.bytes.first,original.bytes.second);
      delete expectedBytes[target];
    }
    else expectedBytes.assigned = bytes;
    assert.deepEqual(current.proof.snapshot.attachments,kind==='remove' ?
      rows.filter((_,i)=>i!==index) : [...rows,{id:'assigned',...added}]);
    assert.deepEqual(current.bytes,expectedBytes);
    assert.equal(current.description,original.description);
    assert.deepEqual(current.native,original.native);
    assert.equal(session.confirm(shown),'blocked');
    for (let restart=0;restart<2;restart++) assert.equal(recover(saved,f.read),'applied');
    assert.deepEqual(f.counts,{attempts:1,effects:1,reads:2});
    assert.equal(f.local.pending,saved);
    assert.deepEqual(f.event,current);
  });
}

for (const [title,kind,index] of [['Удаление №2','remove',1],['Добавление','add']]) {
  for (const loss of ['before','after']) {
    test(`${title} через UI: потеря ответа ${loss} — восстановление в новой VM без повтора`,()=>{
      const {f,original,session,shown,choice,unchanged} = previewClick(kind,index);
      const remove = kind==='remove', applied = loss==='after';
      assert.deepEqual(choice,remove ? 1 : file());
      const {bytes,...fields} = remove ? {} : choice;
      const added = remove ? null : {...fields,size:bytes.length};
      assert.notDeepEqual(original.bytes.first,original.bytes.second);
      assertPreviewRows(shown,choice);
      assert.equal(session.confirm(structuredClone(shown)),'blocked');
      unchanged();
      assert.equal(session.confirm(shown,loss),'unknown');
      const counts = {attempts:1,effects:Number(applied),reads:0};
      assert.deepEqual(f.counts,counts);
      const journal = f.local.pending, server = serializeServer(f.event);
      assert.deepEqual(JSON.parse(journal),{kind,before:manifest(original),
        binding:{mailboxKey:'box',itemId:'event',changeKey:'v1',generation:3,owner:'owner-A',folderId:'folder-A'},
        target:remove ? 'second' : {...added,hash:sha(bytes)}});

      const expected = structuredClone(original);
      if (applied) {
        expected.proof.changeKey = expected.proof.snapshot.changeKey =
          expected.Text.changeKey = expected.Best.changeKey = 'v2';
        expected.proof.generation++;
        if (remove) {
          expected.proof.snapshot.attachments.splice(1,1);
          delete expected.bytes.second;
        } else {
          expected.proof.snapshot.attachments.push({id:'assigned',...added});
          expected.bytes.assigned = bytes;
        }
      }
      assert.deepEqual(f.event,expected);
      const other = structuredClone(f.event);
      other.bytes.first[0]++;
      assert.equal(safeWithExactBytes(other),true);
      const conflict = serializeServer(other), status = applied ? 'applied' : 'unchanged';
      assert.notEqual(conflict,server);
      for (const [data,result] of [[server,status],[conflict,'unknown'],[server,status]]) {
        assert.deepEqual(restartRecovery(journal,data),{
          status:result,reads:1,commands:['read'],isolated:true
        });
      }
      assert.equal(session.confirm(shown),'blocked');
      assert.equal(f.stage(1),null);
      assert.equal(f.stage(file()),null);
      assert.equal(f.local.pending,journal);
      assert.equal(serializeServer(f.event),server);
      assert.deepEqual(f.counts,counts);
    });
  }
}

function replaceText(e,text) {
  e.native.bytes = encode(text);
  e.description = e.best = e.Text.bodies[0].textContent = e.Best.bodies[0].textContent = text;
}
const conflicts = [
  ['CID во всех представлениях',e=>replaceText(e,'См. CiD:second')],
  ['HTML с CID в Best',htmlBest],
  ['Два Body в Best',e=>e.Best.bodies.push(structuredClone(e.Best.bodies[0]))],
  ['Нет Body в Best',e=>e.Best.bodies=[]],
  ['Неизвестный формат Best',e=>delete e.Best.bodies[0].attrs.BodyType],
  ['Усечённый Best',e=>e.Best.bodies[0].attrs.IsTruncated='true'],
  ['Неизвестная полнота Text',e=>delete e.Text.bodies[0].attrs.IsTruncated],
  ['Чужой Best',e=>e.Best.itemId='other'],
  ['Устаревший Text',e=>e.Text.changeKey='old'],
  ['Подмена проекции Best',e=>e.best+='!'],
  ['Расхождение Text и Best',e=>e.best=e.Best.bodies[0].textContent='Другой текст'],
  ['Обе проекции расходятся с исходником',e=>e.description=e.best=
    e.Text.bodies[0].textContent=e.Best.bodies[0].textContent='Другой текст'],
];

test('Описание: только свой просмотр конкретной замены; отмена окончательна',()=>{
  const f = descriptionFixture(), original = structuredClone(f.event);
  const session = f.describe(replacement);
  assert.deepEqual(session.view,{before:original.description,after:replacement});
  assert.ok(Object.isFrozen(session.view));
  for (const text of [original.description,'См. CiD:first','\ud800',null])
    assert.equal(f.describe(text),null);
  for (const wrong of [true,undefined,structuredClone(session.view),f.describe(replacement).view,
    f.describe(replacement+'!').view]) assert.equal(session.confirm(wrong),'blocked');
  session.cancel();
  assert.equal(session.confirm(session.view),'blocked');
  assert.deepEqual(f.event,original);
  assert.equal(f.local.pending,null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
});

const descriptionRisks = [
  ...conflicts.map(([,change])=>change),
  e=>e.native.format='HTML',e=>e.native.format='RTF',e=>e.native.complete=false,
  e=>delete e.native,e=>e.native.bytes=Uint8Array.of(255),
  e=>e.native.bytes=encode('\ufeff'+e.description),
  e=>e.proof.snapshot.attachments[0].cid='first',e=>e.proof.snapshot.attachments[1].inline=true,
  e=>e.bytes.extra=Uint8Array.of(1),
  e=>Object.defineProperty(e.bytes,'extra',{value:Uint8Array.of(1)}),
  e=>delete e.bytes.first,e=>e.proof.complete=false,e=>e.proof.personal=false,
  e=>e.proof.canRead=false,e=>e.proof.canModify=false
];
const descriptionChanges = [
  ...descriptionRisks,e=>e.bytes.first[0]++,e=>e.bytes.second[1]++,
  e=>e.proof.snapshot.attachments.reverse(),e=>e.proof.generation++,
  e=>e.proof.changeKey=e.proof.snapshot.changeKey=e.Text.changeKey=e.Best.changeKey='other',
  e=>e.proof.itemId=e.proof.snapshot.itemId=e.Text.itemId=e.Best.itemId='other',
  e=>replaceText(e,'Чужое описание')
];

test('Описание: проверяем источник до просмотра и повторно при подтверждении',()=>{
  for (const change of descriptionChanges) {
    const f = descriptionFixture(), session = f.describe(replacement);
    change(f.event);
    const original = structuredClone(f.event);
    if (descriptionRisks.includes(change)) assert.equal(f.describe(replacement),null);
    assert.equal(session.confirm(session.view),'blocked');
    assert.deepEqual(f.event,original);
    assert.equal(f.local.pending,null);
    assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
  }
});

test('Описание: унаследованные байты не заменяют собственный ключ при равном числе файлов',()=>{
  const f = descriptionFixture(), session = f.describe(replacement);
  const {first,second} = f.event.bytes;
  f.event.bytes = Object.assign(Object.create({first}),{second,extra:first});
  assert.equal(safe(f.event),true);
  assert.equal(f.describe(replacement),null);
  assert.equal(session.confirm(session.view),'blocked');
  assert.equal(f.local.pending,null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
});

test('Описание: пустой набор требует подтверждения полноты',()=>{
  const f = descriptionFixture(null,0);
  f.event.proof.snapshot.complete = false;
  assert.equal(f.describe(replacement),null);
  assert.equal(f.local.pending,null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
});

for (const count of [0,1,2,3]) for (const loss of ['none','crash','before','after']) {
  test(`Описание: файлов ${count}, ${loss} — меняется только текст, резерв исключает повтор`,()=>{
    const f = descriptionFixture(null,count), original = structuredClone(f.event);
    assert.equal(original.proof.snapshot.attachments.length,count);
    assert.equal(safe(original),true);
    const session = f.describe(replacement), competing = f.describe('Другой план');
    assert.ok(session);
    assert.deepEqual(f.event,original);
    assert.equal(f.local.pending,null);
    assert.equal(session.confirm(session.view,loss),loss==='none' ? 'applied' : loss==='crash' ? 'stopped' : 'unknown');
    assert.equal(session.confirm(session.view),'blocked');
    assert.equal(competing.confirm(competing.view),'blocked');
    const applied = loss==='none' || loss==='after', text = applied ? replacement : original.description;
    assert.equal(f.event.proof.changeKey,applied ? 'v2' : 'v1');
    assert.equal(safe(f.event),true);
    assert.equal(f.event.description,text);
    assert.deepEqual(f.event.native.bytes,encode(text));
    assert.deepEqual(f.event.bytes,original.bytes);
    assert.deepEqual(manifest(f.event).files,manifest(original).files);
    if (loss==='none') assert.equal(f.local.pending,null);
    else {
      const saved = f.local.pending, current = structuredClone(f.event);
      assert.deepEqual(JSON.parse(saved),{kind:'description',before:manifest(original),target:sha(encode(replacement)),
        binding:{mailboxKey:'box',itemId:'event',changeKey:'v1',generation:3,owner:'owner-A',folderId:'folder-A'}});
      assert.equal(f.describe('Ещё замена'),null);
      assert.equal(f.stage(0),null);
      for (let restart=0;restart<2;restart++)
        assert.equal(recoverDescription(saved,f.read),applied ? 'applied' : 'unchanged');
      assert.deepEqual(f.event,current);
      assert.equal(f.local.pending,saved);
    }
    assert.deepEqual(f.counts,{attempts:loss==='crash' ? 0 : 1,effects:Number(applied),reads:loss==='none' ? 1 : 2});
  });
}

test('Описание: подмена третьего файла блокирует подтверждение и проверку после потери ответа',()=>{
  const f = fixture(), session = f.describe(replacement);
  f.event.bytes.third[0]++;
  assert.equal(session.confirm(session.view),'blocked');
  assert.equal(f.local.pending,null);
  assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});

  const next = f.describe(replacement);
  assert.equal(next.confirm(next.view,'after'),'unknown');
  const saved = f.local.pending;
  f.event.bytes.third[0]++;
  assert.equal(f.event.description,replacement);
  assert.equal(safe(f.event),true);
  assert.equal(recoverDescription(saved,f.read),'unknown');
  assert.equal(next.confirm(next.view),'blocked');
  assert.equal(f.describe('Ещё замена'),null);
  assert.equal(f.local.pending,saved);
  assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
});

for (const loss of ['before','after']) {
  test(`Описание: потеря ответа ${loss} — конфликт или недостаточное чтение не доказывают исход`,()=>{
    const f = descriptionFixture(), session = f.describe(replacement);
    assert.equal(session.confirm(session.view,loss),'unknown');
    const saved = f.local.pending, current = structuredClone(f.event);
    for (const change of descriptionChanges) {
      assert.equal(recoverDescription(saved,()=>{
        const event = f.read();
        change(event);
        return event;
      }),'unknown');
    }
    assert.equal(recoverDescription(saved,()=>{ throw new Error('Нет ответа'); }),'unknown');
    assert.equal(session.confirm(session.view),'blocked');
    assert.equal(f.local.pending,saved);
    assert.deepEqual(f.event,current);
    assert.deepEqual(f.counts,{attempts:1,effects:Number(loss==='after'),reads:descriptionChanges.length});
  });
}

for (const [title,choice] of [['Удаление №2',()=>1],['Добавление',file]]) {
  for (const [risk,change] of [
    ['Лишние байты',bytes=>bytes.extra=Uint8Array.of(1)],
    ['Скрытый ключ',bytes=>Object.defineProperty(bytes,'extra',{value:Uint8Array.of(1)})],
    ['Унаследованные байты при равном числе ключей',bytes=>{
      const {first} = bytes;
      delete bytes.first;
      Object.setPrototypeOf(bytes,{first});
      bytes.extra = first;
    }]
  ]) {
    test(`${title}: ${risk} — отказ до просмотра и при подтверждении`,()=>{
      const f = fixture(), session = f.stage(choice()), before = manifest(f.event);
      change(f.event.bytes);
      assert.equal(safe(f.event),true);
      assert.deepEqual(manifest(f.event),before);
      assert.equal(f.stage(choice()),null);
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(f.local.pending,null);
      assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    });

    test(`${title}: ${risk} — ни ACK, ни потеря ответа не доказывают исход`,()=>{
      for (const loss of ['none','before','after']) {
        let observed;
        const f = fixture(snapshot=>{
          change(snapshot.bytes);
          observed = snapshot;
          return snapshot;
        });
        const session = f.stage(choice());
        assert.equal(session.confirm(session.view,loss),'unknown');
        const saved = f.local.pending;
        if (loss!=='none') assert.equal(recover(saved,f.read),'unknown');
        assert.equal(safe(observed),true);
        assert.deepEqual(manifest(observed),manifest(f.event));
        assert.equal(session.confirm(session.view),'blocked');
        assert.equal(f.stage(choice()),null);
        assert.equal(recover(saved,f.read),loss==='before' ? 'unchanged' : 'applied');
        assert.equal(f.local.pending,saved);
        assert.deepEqual(f.counts,{attempts:1,effects:Number(loss!=='before'),reads:2});
      }
    });
  }

  for (const [changeKey,generation] of [['v3',4],['v2',3],['v2',5],['v1',4]]) {
    const original = changeKey==='v1';
    for (const loss of original ? ['before'] : ['none','after']) {
      const ack = loss==='none', effects = Number(!original);
      test(`${title}: ${ack ? 'ACK' : 'восстановление'} — совпадение содержимого при ${changeKey}/${generation}`,()=>{
        let saved, observed;
        const f = fixture(snapshot=>{
          saved = f.local.pending;
          snapshot.proof.changeKey = snapshot.proof.snapshot.changeKey =
            snapshot.Text.changeKey = snapshot.Best.changeKey = changeKey;
          snapshot.proof.generation = generation;
          observed = snapshot;
          return snapshot;
        });
        const before = structuredClone(f.event), input = choice();
        const session = f.stage(input), competing = f.stage(input);
        assert.equal(session.confirm(session.view,loss),'unknown');
        assert.deepEqual(f.counts,{attempts:1,effects,reads:Number(ack)});
        if (!ack) assert.equal(recover(f.local.pending,f.read),'unknown');
        assert.deepEqual(f.counts,{attempts:1,effects,reads:1});
        assert.equal(typeof saved,'string');
        assert.deepEqual(JSON.parse(saved).before,manifest(before));
        assert.equal(f.local.pending,saved);
        assert.equal(safe(observed),true);
        assert.deepEqual(manifest(observed),manifest(f.event));
        const expected = structuredClone(before);
        if (!original) {
          expected.proof.changeKey = expected.proof.snapshot.changeKey =
            expected.Text.changeKey = expected.Best.changeKey = 'v2';
          expected.proof.generation++;
          if (input===1) {
            expected.proof.snapshot.attachments.splice(1,1);
            delete expected.bytes.second;
          } else {
            const {bytes,...row} = file();
            expected.proof.snapshot.attachments.push({id:'assigned',...row,size:bytes.length});
            expected.bytes.assigned = bytes;
          }
        }
        assert.deepEqual(f.event,expected);
        assert.equal(session.confirm(session.view),'blocked');
        assert.equal(competing.confirm(competing.view),'blocked');
        assert.equal(f.stage(file()),null);
        assert.equal(f.stage(1),null);
        assert.equal(f.describe(replacement),null);
        assert.deepEqual(f.counts,{attempts:1,effects,reads:1});
        assert.equal(recover(saved,f.read),original ? 'unchanged' : 'applied');
        assert.deepEqual(f.counts,{attempts:1,effects,reads:2});
        assert.equal(f.local.pending,saved);
        assert.deepEqual(f.event,expected);
      });
    }
  }

  const risks = [
    ...conflicts,
    ['HTML',e=>e.native={format:'HTML',complete:true,bytes:encode('<p>Описание<br>Без изменений</p>')}],
    ['RTF',e=>e.native={format:'RTF',complete:true,bytes:encode(String.raw`{\rtf1\ansi Test}`)}],
    ['HTML с CID',e=>e.native={format:'HTML',complete:true,bytes:encode('<img src="cid:second">')}],
    ['CID в Text',e=>e.native.bytes=encode('См. CiD:second')],
    ['ContentId у соседа',e=>e.proof.snapshot.attachments[0].contentId='first'],
    ['Встроенный сосед',e=>e.proof.snapshot.attachments[0].inline=true],
    ['Нет байтов соседа',e=>delete e.bytes.third],
    ['Только проекции',e=>delete e.native],
    ['Best',e=>e.native.format='Best'],
    ['Неполное описание',e=>e.native.complete=false],
    ['Нет исходных байтов',e=>delete e.native.bytes],
    ['Неверный UTF-8',e=>e.native.bytes=Uint8Array.of(255)],
  ];
  for (const [risk,change] of risks) {
    test(`${title}: ${risk} — отказ до попытки`,()=>{
      const f = fixture(), session = f.stage(choice());
      change(f.event);
      const original = structuredClone(f.event);
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(f.stage(choice()),null);
      assert.equal(f.local.pending,null);
      assert.deepEqual(f.event,original);
      assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    });
  }

  const replace = e=>replaceText(e,'Новое описание');
  test(`${title}: согласованная замена описания не подтверждена прежним просмотром`,()=>{
    const f = fixture(), session = f.stage(choice());
    replace(f.event);
    assert.equal(safe(f.event),true);
    assert.equal(session.confirm(session.view),'blocked');
    assert.equal(f.local.pending,null);
    assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
  });

  for (const loss of ['before','after']) {
    test(`${title}: потеря ответа ${loss} — подмена или неполнота не доказывают результат`,()=>{
      for (const change of [replace,...substitutions,...risks.map(([,change])=>change)]) {
        const f = fixture(), session = f.stage(choice());
        assert.equal(session.confirm(session.view,loss),'unknown');
        const saved = f.local.pending, original = structuredClone(f.event);
        assert.equal(recover(saved,()=>{
          const snapshot = f.read();
          change(snapshot);
          return snapshot;
        }),'unknown');
        assert.equal(f.stage(choice()),null);
        assert.equal(recover(saved,f.read),loss==='after' ? 'applied' : 'unchanged');
        assert.deepEqual(f.event,original);
        assert.equal(f.local.pending,saved);
        assert.deepEqual(f.counts,{attempts:1,effects:Number(loss==='after'),reads:2});
      }
    });
  }

  test(`${title}: перед подтверждением заново проверяются права, версия и выбор`,()=>{
    for (const change of [p=>p.canRead=false,p=>p.canModify=false,p=>p.generation++,
      p=>p.changeKey=p.snapshot.changeKey='other',p=>p.snapshot.attachments.reverse()]) {
      const f = fixture(), session = f.stage(choice());
      change(f.event.proof);
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(f.local.pending,null);
      assert.deepEqual(f.counts,{attempts:0,effects:0,reads:0});
    }
  });

  for (const loss of ['none','crash','before','after']) {
    test(`${title}: ${loss} — одна резервация, без повтора`,()=>{
      const f = fixture(), input = choice(), before = manifest(f.event);
      const native = structuredClone(f.event.native), bytes = structuredClone(f.event.bytes);
      const session = f.stage(input), competing = f.stage(input);
      const applied = loss==='none' || loss==='after';
      if (input!==1) { input.bytes.fill(0); input.name = 'Подмена.txt'; }
      assert.equal(f.local.pending,null);
      assert.deepEqual(manifest(f.event),before);
      assert.equal(session.confirm(session.view,loss),loss==='none' ? 'applied' : loss==='crash' ? 'stopped' : 'unknown');
      assert.equal(session.confirm(session.view),'blocked');
      assert.equal(competing.confirm(competing.view),'blocked');
      const expected = structuredClone(before);
      if (applied && input===1) expected.files.splice(1,1);
      if (applied && input!==1) expected.files.push({id:'assigned',kind:'file',inline:false,name:'Новый.txt',
        type:'text/plain',size:3,hash:sha(file().bytes)});
      assert.deepEqual(manifest(f.event),expected);
      assert.deepEqual(f.event.native,native);
      if (applied && input===1) delete bytes.second;
      if (applied && input!==1) bytes.assigned = file().bytes;
      assert.deepEqual(f.event.bytes,bytes);
      assert.deepEqual(Object.keys(f.event.bytes),expected.files.map(row=>row.id));
      assert.equal(f.event.proof.changeKey,applied ? 'v2' : 'v1');
      if (loss==='none') assert.equal(f.local.pending,null);
      else {
        assert.equal(f.stage(choice()),null);
        const saved = f.local.pending, original = structuredClone(f.event);
        assert.equal(typeof saved,'string');
        for (let restart=0;restart<2;restart++)
          assert.equal(recover(saved,f.read),applied ? 'applied' : 'unchanged');
        assert.deepEqual(f.event,original);
        assert.equal(f.local.pending,saved);
      }
      assert.deepEqual(f.counts,{attempts:loss==='crash' ? 0 : 1,effects:Number(applied),reads:loss==='none' ? 1 : 2});
    });
  }
}

test('Чтение не доказывает успех при подмене байтов, описания, события или неполном снимке',()=>{
  for (const change of [e=>e.bytes.first[0]++,e=>e.bytes.assigned[0]++,e=>e.description+='!',
    e=>e.proof.itemId=e.proof.snapshot.itemId='other',e=>e.proof.complete=false,e=>e.proof.canRead=false]) {
    const f = fixture(), session = f.stage(file());
    assert.equal(session.confirm(session.view,'after'),'unknown');
    change(f.event);
    assert.equal(recover(f.local.pending,f.read),'unknown');
    assert.deepEqual(f.counts,{attempts:1,effects:1,reads:1});
  }
});

function packageNative(format){
 const {event}=fixture();
 event.native={complete:true,format,bytes:encode(format==='RTF'?'{\\rtf1\\ansi body}':format==='HTML'?'<p><img src="cid:a@local"></p>':event.description)};
 if(format==='HTML'){
  event.native.contentIds={second:'a@local'};
  Object.assign(event.proof.snapshot.attachments[1],{inline:true,type:'image/png'});
 }
 return event;
}
for(const type of ['Text','HTML','RTF'])test(`Сохранность ${type}: проверка точных исходных байтов независимо от текстового представления`,()=>{
 const event=packageNative(type),verify=scope.PersonalDescriptionRisk.captureBytes(event,sha);
 assert.equal(typeof verify,'function');assert.equal(verify(structuredClone(event)),'same');
 const next=structuredClone(event);next.proof.changeKey=next.proof.snapshot.changeKey='v4';
 assert.equal(verify(next),'same');
 next.bytes.second[0]^=1;assert.equal(verify(next),'changed');
 next.bytes.second[0]^=1;next.native.bytes[0]^=1;assert.equal(verify(next),'changed');
 event.native.bytes[0]^=1;assert.equal(verify(event),'changed');
 for(const field of ['folderId','mailboxKey','owner','itemId','generation','canRead']){
  const other=packageNative(type);other.proof[field]=false;assert.equal(verify(other),'unknown');
 }
 const noBody=packageNative(type);noBody.native.complete=false;assert.equal(verify(noBody),'unknown');
 const missing=packageNative(type);delete missing.bytes.first;assert.equal(verify(missing),'unknown');
 assert.equal(scope.PersonalDescriptionRisk.captureBytes(missing,sha),null);
 const more=packageNative(type);more.bytes.spare=Uint8Array.of(0);assert.equal(verify(more),'unknown');
});
test('CID и порядок файлов: переставленные одинаковые подписи не доказывают сохранность',()=>{
 const event=packageNative('HTML'),verify=scope.PersonalDescriptionRisk.captureBytes(event,sha);
 const other=structuredClone(event);other.native.contentIds.second='b@local';assert.equal(verify(other),'changed');
 delete other.native.contentIds.second;assert.equal(verify(other),'unknown');
 const swapped=structuredClone(event);swapped.proof.snapshot.attachments.reverse();assert.equal(verify(swapped),'changed');
 const bare=packageNative('Text');bare.proof.canRead=false;assert.equal(scope.PersonalDescriptionRisk.captureBytes(bare,sha),null);
 assert.equal(scope.PersonalDescriptionRisk.captureBytes(event,()=>''),null);
 assert.equal(scope.PersonalDescriptionRisk.captureBytes(event,null),null);
});

test('Исходные байты: неполный CID, лишняя часть, смена формата и подмена версии не проходят как сохранность',()=>{
 const raw=packageNative('HTML'),check=scope.PersonalDescriptionRisk.captureBytes(raw,sha);
 const other=structuredClone(raw);other.native.format='RTF';assert.equal(check(other),'changed');
 for(const change of [
  e=>e.proof.snapshot.changeKey='mismatch',e=>e.proof.generation++,e=>e.proof.owner='new-owner',
  e=>e.native.bytes=new Uint16Array(2),e=>e.bytes.second=Uint8Array.of(1),
  e=>e.native.contentIds.first='another',e=>{e.proof.snapshot.attachments[0].inline=true;e.native.contentIds.first='a@local';},
  e=>e.proof.snapshot.attachments[0].kind='item',e=>e.proof.snapshot.attachments[0].id='second',
  e=>Object.defineProperty(e.native,'contentIds',{get(){throw Error('не читать');}})
 ]){
  const event=structuredClone(raw);change(event);assert.equal(check(event),'unknown');
 }
 assert.equal(check(raw),'same');
});
