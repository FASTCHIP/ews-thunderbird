'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

// Берём только VM и синтетический транспорт аудита, не регистрируя его тесты.
const auditPath='tests/tb163-gate-parity-audit.test.cjs';
const audit=readFileSync(auditPath,'utf8');
const harnessEnd=audit.indexOf('\nconst ops=');
assert.ok(harnessEnd>0,'Не найдена граница обвязки аудита');
const {boot,source,gate,ExtensionError,key,master,slot,draft,fields,occurrence,change}=runInNewContext(
  audit.slice(0,harnessEnd)+'\n({boot,source,gate,ExtensionError,key,master,slot,draft,fields,occurrence,change});',
  {require,AbortController,TextDecoder,TextEncoder,setTimeout,clearTimeout,structuredClone},{filename:auditPath});

const timeZone='FLE Standard Time';
const zonedCreates=[['meetCreate','create',{...draft,timeZone}],
  ['personalCreate','personal',{...fields,timeZone}]];
const refusalMessage='Ожидается публичный отказ режима только чтения';
function expectReadOnly(invoke){
  return assert.rejects(async()=>invoke(),error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.code,'BETA_READONLY');
    assert.match(error.message,/Thunderbird 163.*запись в Exchange отключена.*стабильный Thunderbird/s);
    return true;
  },refusalMessage);
}

function expectTraffic(h,expected){
  // Точный список виден и до транспортного фильтра, и в локальной заглушке fetch.
  for(const [boundary,trace] of [['call',h.requests],['fetch',h.posts]])
    assert.deepEqual(Array.from(trace,request=>request.op),expected,boundary);
  assert.equal(h.fixtureErrors.length,0);
  assert.equal(h.journalWrites(),0);
}

function instrumentTokens(h){
  let issued=0;
  const uuid=h.ctl.h.uuid;
  h.ctl.h.uuid=()=>{issued++;return uuid();};
  return ()=>issued;
}

function expectNoToken(h,issued){
  assert.equal(issued(),0,'UUID токена не должен даже запрашиваться');
  assert.equal(h.ctl.previews.size,0);
}

function* nodes(root){
  yield root;
  for(const child of root.children)yield* nodes(child);
}

function substituteMasterUid(h){
  let substitutions=0;
  const parser=h.ctl.h.parser;
  h.ctl.h.parser=()=>{
    const original=parser();
    return {parseFromString(...args){
      const doc=original.parseFromString(...args);
      for(const node of nodes(doc.documentElement)){
        if(node.localName!=='CalendarItem'||!node.children.some(child=>
          child.localName==='ItemId'&&child.getAttribute('Id')===master))continue;
        const uid=node.children.find(child=>child.localName==='UID');
        assert.equal(uid.textContent,'audit-series-uid');
        uid.textContent='other-series-uid';
        substitutions++;
      }
      return doc;
    }};
  };
  return ()=>substitutions;
}

for(const version of ['163.0','164.0']){
  for(const [method,,input] of zonedCreates){
    test(`TB${version}: ${method} с timeZone отклонён до чтения и записи`,async()=>{
      const h=boot(version),issued=instrumentTokens(h);
      await expectReadOnly(()=>h.reader[method](key,input));
      expectTraffic(h,[]);
      expectNoToken(h,issued);
    });
  }

  for(const [method,kind,input] of [
    ['occPreview','occurrence',{...occurrence,change}],['occCancelPreview','occCancel',occurrence],
  ]){
    test(`TB${version}: ${method} закрыт в API, а контроллер отвергает подмену UID`,async()=>{
      const h=boot(version),issued=instrumentTokens(h),substitutions=substituteMasterUid(h);
      const invoke=target=>target[method](key,slot,input);
      await expectReadOnly(()=>invoke(h.reader));
      expectTraffic(h,[]);
      expectNoToken(h,issued);
      assert.equal(substitutions(),0);

      // Публичный барьер срабатывает раньше EWS. Проверяем второй рубеж напрямую,
      // оставляя версию TB и транспортный барьер неизменными.
      await assert.rejects(invoke(h.ctl),{code:'InvalidResponse'});
      expectTraffic(h,['GetFolder','GetFolder','GetItem','GetItem']);
      for(const trace of [h.requests,h.posts])assert.deepEqual(
        Array.from(trace).slice(2).map(({body})=>/<m:ItemIds><t:ItemId Id="([^"]+)"/.exec(body)?.[1]),
        [slot,master]);
      assert.equal(substitutions(),1);
      expectNoToken(h,issued);

      const linked=boot(version),linkedTokens=instrumentTokens(linked);
      const view=await invoke(linked.ctl);
      assert.equal(view.kind,kind);
      assert.equal(linkedTokens(),1);
      assert.ok(linked.ctl.previews.has(view.token));
      const reads=Array.from(linked.requests,request=>request.op);
      assert.ok(reads.length>4&&reads.every(op=>op==='GetFolder'||op==='GetItem'));
      expectTraffic(linked,reads);
    });
  }
}

test('timeZone не добавляет публичный метод ewsReader',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(ns=>ns.namespace==='ewsReader');
  const names=schema.functions.map(fn=>fn.name).sort();
  assert.equal(names.length,119);
  for(const version of ['163.0','164.0']){
    const {reader}=boot(version);
    const actual=Object.keys(reader).filter(name=>typeof reader[name]==='function').sort();
    assert.deepEqual(actual,names);
  }
  assert.ok(!names.includes('timeZone'));
});

test('Негативный контроль TB163: без флага падает именно проверка отказа',async()=>{
  assert.equal(source.split(gate).length-1,1,'Якорь мутации xpi/api.js должен быть единственным');
  const mutant=source.replace(gate,'return false;');
  for(const [method,kind,input] of zonedCreates){
    const h=boot('163.0',mutant),issued=instrumentTokens(h);
    let view;
    await assert.rejects(expectReadOnly(async()=>{
      view=await h.reader[method](key,input);
      return view;
    }),{code:'ERR_ASSERTION',message:`Missing expected rejection: ${refusalMessage}`},method);
    expectTraffic(h,['GetFolder','GetFolder']);
    assert.equal(view.kind,kind);
    assert.equal(issued(),1);
    assert.equal(h.ctl.previews.get(view.token)?.draft.timeZone,timeZone);
  }
});
