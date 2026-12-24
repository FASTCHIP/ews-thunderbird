'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const scope = vm.createContext({});
for (const name of ['personal-file-check','personal-file-preview'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope);

function emulator() {
  const binding = {mailboxKey:'box',itemId:'event',changeKey:'version',generation:3};
  const bytes = {first:Uint8Array.of(17),second:Uint8Array.of(23,42)};
  const attachments = Object.entries(bytes).map(([id,data])=>({id,kind:'file',inline:false,
    name:'План.txt',type:'text/plain',size:data.length}));
  const snapshot = {personal:true,complete:true,mailboxKey:'box',itemId:'event',changeKey:'version',attachments};
  const proof = {...binding,personal:true,complete:true,canRead:true,canModify:true,snapshot};
  return {binding,proof,bytes,attachments,open:()=>scope.PersonalFilePreview(binding,()=>proof)};
}
const candidate = () => ({kind:'file',inline:false,name:'Новый.txt',type:'text/plain',bytes:Uint8Array.of(7,8,9)});
const before = [{name:'План.txt',size:1},{name:'План.txt',size:2}];

for (const [problem,names,expected] of [
  ['сортировка меняет индексы',['Я.txt','А.txt'],['Я.txt','А.txt']],
  ['разбор пути до нормализации оставляет путь и управляющие символы',
    ['папка／Пл\u0085ан.txt','архив\\От\u200bчёт.txt'],['План.txt','Отчёт.txt']]
]) {
  test(`Контрпример для отдельных подписей кнопок: ${problem}`,()=>{
    const f = emulator();
    f.attachments.forEach((row,i)=>{ row.name = names[i]; });
    const buttons = names.map(name=>name.split(/[\\/]/).pop()).sort();
    assert.notDeepEqual(buttons,expected);
    const p = f.open(), list = p.list();
    assert.deepEqual(structuredClone(list),expected.map((name,i)=>({name,size:i+1})));
    assert.ok(Object.isFrozen(list) && list.every(Object.isFrozen));
    for (const row of list) assert.deepEqual(Reflect.ownKeys(row).sort(),['name','size']);
    assert.equal(p.list(),list);
    assert.equal(p.view(),null);
    const view = p.remove(0);
    assert.equal(p.view(),view);
    assert.equal(view.before,list);
    assert.deepEqual(structuredClone(view.after),[{name:expected[1],size:2}]);
  });
}

test('Пустой список допускает добавление; отмена до выбора окончательна',()=>{
  const f = emulator();
  f.attachments.length = 0;
  const p = f.open(), list = p.list();
  assert.deepEqual(structuredClone(list),[]);
  assert.ok(Object.isFrozen(list));
  assert.equal(p.view(),null);
  assert.equal(p.add(candidate()).before,list);
  const other = emulator().open();
  assert.ok(other.list());
  for (const session of [p,other]) {
    session.cancel();
    assert.equal(session.list(),null);
    assert.equal(session.view(),null);
    assert.equal(session.add(candidate()),null);
    assert.equal(session.remove(0),null);
  }
});

for (const [reason,existing,name] of [
  ['невидимый символ','План.txt','Пл\u200bан.txt'],
  ['NFKC','План.txt','План.ｔｘｔ'],
  ['путь','архив\\План.txt','План.txt']
]) {
  test(`Отказ без просмотра при совпадении видимого имени: ${reason}`,()=>{
    const f = emulator();
    f.attachments[0].name = 'Другой.txt';
    f.attachments[1].name = existing;
    const p = f.open(), list = p.list();
    const expected = [{name:'Другой.txt',size:1},before[1]];
    assert.deepEqual(structuredClone(list),expected);
    assert.equal(p.add({...candidate(),name}),null);
    assert.equal(p.view(),null);
    assert.equal(p.list(),list);
    const view = p.add({...candidate(),name:'план.txt'});
    assert.equal(view.before,list);
    assert.deepEqual(structuredClone(view.after),[...expected,{name:'план.txt',size:3}]);
    assert.equal(p.view(),view);
    p.cancel();
    assert.equal(p.view(),null);
    assert.equal(p.list(),null);
  });
}

test('Отзыв права при разборе дубликата закрывает сеанс до возврата отказа',()=>{
  const f = emulator(), p = f.open();
  const duplicate = new Proxy({...candidate(),name:'План.txt'},{
    ownKeys(target) { f.proof.canModify = false; return Reflect.ownKeys(target); }
  });
  assert.equal(p.add(duplicate),null);
  assert.equal(f.proof.canModify,false);
  f.proof.canModify = true;
  assert.equal(p.list(),null);
  assert.equal(p.add(candidate()),null);
});

for (const key of ['mailboxKey','itemId','changeKey','generation']) {
  const other = key==='generation' ? 4 : 'other';
  test(`${key}: смена привязки внутри source при прежнем proof исключает открытие`,()=>{
    const {binding,proof} = emulator();
    assert.equal(scope.PersonalFilePreview(binding,()=>{
      binding[key] = other;
      return proof;
    }),null);
  });

  test(`${key}: смена или исчезновение только в binding закрывает сеанс`,()=>{
    for (const missing of [false,true]) for (const staged of [false,true]) {
      const f = emulator(), p = f.open();
      if (staged) assert.ok(p.remove(0));
      if (missing) delete f.binding[key];
      else f.binding[key] = other;
      assert.equal(staged ? p.view() : p.add(candidate()),null);
      f.binding[key] = f.proof[key];
      assert.equal(p.list(),null);
      assert.equal(p.view(),null);
    }
  });

  test(`${key}: геттер вместо значения не вызывается и не подтверждает привязку`,()=>{
    for (const side of ['binding','proof']) {
      const f = emulator(), p = f.open(), original = f.binding[key];
      let calls = 0;
      Object.defineProperty(f[side],key,{get(){ calls++; return original; }});
      assert.equal(f.open(),null);
      assert.equal(p.list(),null);
      assert.equal(calls,0);
    }
  });
}

test('Перестановка до открытия: одинаковые подписи скрывают смену ID',()=>{
  const f = emulator();
  f.attachments[1].size = f.attachments[0].size;
  f.binding.referenceSnapshot = structuredClone(f.proof.snapshot);
  f.attachments.reverse();
  assert.equal(f.open(),null);
});

test('Независимый снимок карточки допускает совпадающие данные, в том числе пустой список',()=>{
  for (const length of [0,2]) {
    const f = emulator();
    f.attachments.length = length;
    f.binding.referenceSnapshot = structuredClone(f.proof.snapshot);
    const p = f.open();
    assert.deepEqual(structuredClone(p.list()),before.slice(0,length));
    assert.ok(length ? p.remove(1) : p.add(candidate()));
    f.binding.referenceSnapshot.complete = false;
    assert.equal(p.view(),null);
    f.binding.referenceSnapshot.complete = true;
    assert.equal(p.list(),null);
  }
});

test('До первого list проверяются ключи, полнота, состав и все поля соседнего файла',()=>{
  for (const change of [s=>s.mailboxKey='new',s=>s.itemId='new',s=>s.changeKey='new',
    s=>s.complete=false,s=>delete s.personal,s=>s.attachments.pop(),s=>delete s.attachments[1].size,
    ...Object.entries({id:'new',kind:'item',inline:true,name:'план.txt',size:3,type:'text/html'})
      .map(([k,v])=>s=>s.attachments[1][k]=v)]) {
    for (const side of ['reference','proof']) {
      const f = emulator(), reference = structuredClone(f.proof.snapshot);
      f.binding.referenceSnapshot = reference;
      change(side==='reference' ? reference : f.proof.snapshot);
      assert.equal(f.open(),null);
    }
  }
});

test('Образец не может разделять со снимком изменяемый объект, массив или строку',()=>{
  const f = emulator(), s = f.proof.snapshot;
  for (const ref of [s,{...s},{...s,attachments:[{...f.attachments[0]},f.attachments[1]]},undefined]) {
    f.binding.referenceSnapshot = ref;
    assert.equal(f.open(),null);
  }
  delete f.binding.referenceSnapshot;
  Object.setPrototypeOf(f.binding,{referenceSnapshot:structuredClone(s)});
  assert.equal(f.open(),null);
  let calls = 0;
  Object.defineProperty(f.binding,'referenceSnapshot',{get(){ calls++; return structuredClone(s); }});
  assert.equal(f.open(),null);
  assert.equal(calls,0);
});

test('Одновременная перестановка в source не меняет зафиксированный образец',()=>{
  const {binding,proof} = emulator();
  binding.referenceSnapshot = structuredClone(proof.snapshot);
  assert.equal(scope.PersonalFilePreview(binding,()=>{
    binding.referenceSnapshot.attachments.reverse();
    proof.snapshot.attachments.reverse();
    return proof;
  }),null);
});

const context = {owner:'a@example.invalid',folderId:'cal'};
for (const [reason,attempt] of [
  ['дубликат',p=>p.add({...candidate(),name:'Пл\u200bан.txt'})],
  ['неверный индекс',p=>p.remove(-1)]
]) {
  for (const [side,key,other] of [['proof','canModify',false],['binding','folderId','other']]) {
    test(`Ранний отказ (${reason}): восстановление ${key} до list не открывает сеанс заново`,()=>{
      for (const staged of [false,true]) {
        const f = emulator();
        f.binding.folderId = f.proof.folderId = context.folderId;
        const p = f.open(), original = f[side][key];
        assert.ok(p.list());
        if (staged) assert.ok(p.remove(0));
        f[side][key] = other;
        assert.equal(attempt(p),null);
        f[side][key] = original;
        assert.equal(p.list(),null);
        assert.equal(p.view(),null);
        assert.equal(p.add(candidate()),null);
        assert.equal(p.remove(0),null);
        assert.ok(f.open().add(candidate()));
      }
    });
  }
}

test('Отзыв права при разборе файла обнаруживается перед созданием просмотра',()=>{
  const f = emulator(), p = f.open();
  const file = new Proxy(candidate(),{
    ownKeys(target) { f.proof.canModify = false; return Reflect.ownKeys(target); }
  });
  assert.equal(p.add(file),null);
  f.proof.canModify = true;
  assert.equal(p.list(),null);
  assert.equal(p.view(),null);
});

for (const [key,other] of [['owner','b@example.invalid'],['folderId','other']]) {
  test(`Контрпример: смена только ${key} при прежнем снимке отзывает показ`,()=>{
    const {proof} = emulator();
    Object.assign(proof,context);
    const original = {...proof}, p = scope.PersonalFilePreview(proof,()=>proof);
    const shown = p.remove(1);
    assert.ok(shown);
    assert.equal(p.view(),shown);
    proof[key] = other;
    assert.deepEqual(proof,{...original,[key]:other});
    assert.equal(proof.snapshot,original.snapshot);
    assert.equal(p.view(),null);
    proof[key] = original[key];
    assert.equal(p.view(),null);
  });

  test(`${key}: нужны совпадающие собственные значения без вызова геттеров`,()=>{
    for (const bad of [undefined,null,1,{},'','a b','a\0','a\u202e','\ud800','a'.repeat(4097)]) {
      const f = emulator();
      f.binding[key] = f.proof[key] = bad;
      assert.equal(f.open(),null);
    }
    for (const side of ['binding','proof']) {
      const f = emulator(), obj = f[side];
      obj[key] = context[key];
      assert.equal(f.open(),null);
      f.binding[key] = f.proof[key] = context[key];
      obj[key] = other;
      assert.equal(f.open(),null);
      obj[key] = context[key];
      const p = f.open();
      assert.ok(p.add(candidate()));
      let calls = 0;
      Object.defineProperty(obj,key,{get(){ calls++; return context[key]; }});
      assert.equal(f.open(),null);
      assert.equal(p.view(),null);
      assert.equal(calls,0);
      delete obj[key];
      Object.setPrototypeOf(obj,{[key]:context[key]});
      assert.equal(f.open(),null);
    }
  });

  test(`${key}: подмена, исчезновение или появление окончательно закрывает сеанс`,()=>{
    for (const action of [p=>p.remove(1),p=>p.add(candidate()),p=>p.view(),p=>p.list()]) {
      for (const side of ['binding','proof']) for (const change of ['смена','исчезновение','появление']) {
        const f = emulator(), obj = f[side];
        if (change!=='появление') f.binding[key] = f.proof[key] = context[key];
        const p = f.open();
        if (change==='исчезновение') delete obj[key];
        else obj[key] = other;
        assert.equal(action(p),null);
        if (change==='появление') delete obj[key];
        else obj[key] = context[key];
        assert.equal(p.list(),null);
        assert.equal(p.remove(1),null);
        assert.equal(p.add(candidate()),null);
        assert.ok(f.open().remove(1));
      }
    }
  });
}

test('Контрпример: совпадение имён не означает удаление первого файла или обоих',()=>{
  const f = emulator(), original = structuredClone([f.proof,f.bytes]), p = f.open();
  for (const bad of ['План.txt','second','1',-1,2,0.5]) assert.equal(p.remove(bad),null);
  const view = p.remove(1);
  assert.deepEqual(structuredClone(view),{before,after:[before[0]]});
  assert.deepEqual([f.proof,f.bytes],original);
  assert.equal(p.add(candidate()),null);
  p.cancel();
  assert.equal(p.view(),null);
  assert.equal(p.remove(0),null);
  assert.deepEqual([f.proof,f.bytes],original);
});

test('Добавление и отмена локальны; проекция неизменяема и не содержит ID или данных',()=>{
  const f = emulator(), file = candidate(), original = structuredClone([f.proof,f.bytes,file]);
  const p = f.open(), view = p.add(file);
  assert.deepEqual(structuredClone(view),{before,after:[...before,{name:'Новый.txt',size:3}]});
  assert.throws(()=>view.after.pop(),/./);
  assert.throws(()=>{view.before[0].name='x';},TypeError);
  assert.equal(p.remove(1),null);
  assert.equal(p.view(),view);
  p.cancel();
  assert.equal(p.view(),null);
  assert.deepEqual([f.proof,f.bytes,file],original);
});

test('Право чтения недостаточно; привязка, поколение и весь снимок проверяются повторно',()=>{
  for (const change of [f=>delete f.proof.canModify,f=>f.proof.canModify=1,f=>f.proof.canRead=false,
    f=>f.proof.personal=false,f=>f.proof.complete=false,f=>f.proof.snapshot.complete=false,
    f=>f.proof.generation++,f=>f.proof.mailboxKey='other',f=>f.proof.itemId='other',f=>f.proof.changeKey='new',
    f=>f.proof.snapshot.itemId='other',f=>f.proof.snapshot=structuredClone(f.proof.snapshot),
    f=>f.attachments.reverse(),f=>f.attachments[0].id='other',f=>f.attachments[0].size++,
    f=>f.attachments[0].type='text/html',f=>f.attachments.pop()]) {
    for (const staged of [false,true]) {
      const f = emulator(), p = f.open();
      if (staged) assert.ok(p.remove(1));
      change(f);
      assert.equal(staged ? p.view() : p.remove(1),null);
      assert.equal(p.add(candidate()),null);
    }
  }
  const f = emulator(); delete f.proof.canModify;
  assert.equal(f.open(),null);
});

test('Неполные, неоднозначные и специальные строки не допускаются даже по соседству',()=>{
  for (const patch of [{kind:'item'},{kind:'unknown'},{inline:true},{inline:undefined},{cid:'logo'},
    {contentId:'logo'},{type:'?'},{type:'*/*'},{name:'x'.repeat(256)},{type:'a/'+ 'x'.repeat(254)}]) {
    const f = emulator(); Object.assign(f.attachments[0],patch);
    assert.equal(f.open(),null);
    assert.equal(emulator().open().add({...candidate(),...patch}),null);
  }
  for (const patch of [{id:'second'},{size:52428801},{size:-1}]) {
    const f = emulator(); Object.assign(f.attachments[0],patch);
    assert.equal(f.open(),null);
  }
  for (const patch of [{bytes:[1]},{bytes:new Uint8Array(52428801)},{name:'План.txt'},{type:'text/plain; charset=utf-8'}])
    assert.equal(emulator().open().add({...candidate(),...patch}),null);
});

test('Пределы количества и суммарного размера включительны',()=>{
  const f = emulator();
  f.attachments[0].size = 52428800; f.attachments[1].size = 52428797;
  assert.ok(f.open().add(candidate()));
  f.attachments[1].size++;
  assert.equal(f.open().add(candidate()),null);
  while (f.attachments.length<20) f.attachments.push({...f.attachments[0],id:String(f.attachments.length),size:0});
  assert.equal(f.open().add({...candidate(),bytes:new Uint8Array()}),null);
  assert.ok(f.open().remove(1));
  f.attachments.push({...f.attachments[0],id:'extra',size:0});
  assert.equal(f.open(),null);
});
