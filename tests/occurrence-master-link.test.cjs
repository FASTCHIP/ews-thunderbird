/* Сверка мастера с исходной ссылкой экземпляра: только локальные заглушки. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');

// Берём обвязку до первого теста, не регистрируя тесты из исходного файла повторно.
const filename=join(__dirname,'occurrence-controller.test.cjs');
const source=readFileSync(filename,'utf8');
const firstTest=source.search(/^test\(/m);
a.ok(firstTest>0);
const {boot,codeOf}=runInNewContext(source.slice(0,firstTest)+'\n({boot,codeOf});',
  {require,__dirname,URL,console},{filename});

function fixture(cfg,masterFields={}){
  const h=boot(cfg),series=h.W.series;
  h.W.series=(parser,req)=>{
    const item=series(parser,req);
    if(req.id==='m1')return {...item,...masterFields};
    return Object.freeze(item);
  };
  return h;
}
function onlyReads(h,items){
  a.equal(h.writes(),0);
  a.equal(h.journals.size,0);
  a.ok(h.calls.every(({op})=>op==='GetFolder'||op==='GetItem'));
  a.deepEqual(Array.from(h.calls.filter(({op})=>op==='GetItem'),({body})=>({...body})),items);
}

for(const [method,kind] of [['occPreview','occurrence'],['occCancelPreview','occCancel']]){
  const preview=(h,id)=>{
    const input={date:'2026-12-14',audience:'SendToAllAndSaveCopy'};
    if(kind==='occurrence')input.change=h.CHANGE;
    return h.ctl[method](h.b.key,id,input);
  };
  const selectedReads=[{id:'o2'},{id:'m1'}];
  const slotRead={id:'m1',ck:'mk1',index:2};
  // Перед выдачей токена организатор повторно сверяет слот и состав участников.
  const rosterReads=[{id:'m1'},slotRead,{id:'o2'},{detail:'o2'},{detail:'m1'}];
  const success=async(h,id,reads)=>{
    const view=await preview(h,id);
    a.equal(view.kind,kind);
    a.equal(view.index,2);
    a.equal(view.token,'tok-1');
    a.equal(h.tokens(),1);
    const saved=h.ctl.previews.get(view.token);
    a.equal(saved.id,'m1');
    a.equal(saved.occId,'o2');
    onlyReads(h,[...reads,...rosterReads]);
  };
  const refusal=async(h,id,code,reads)=>{
    a.equal((await codeOf(preview(h,id))).code,code);
    a.equal(h.tokens(),0);
    a.equal(h.ctl.previews.size,0);
    onlyReads(h,reads);
  };

  test(`${method}: Id и UID мастера совпадают с исходной ссылкой`,async()=>{
    for(const exception of [false,true])
      await success(fixture({exception}),'o2',[...selectedReads,slotRead]);
  });
  test(`${method}: другой Id мастера при совпадающем UID`,async()=>{
    for(const exception of [false,true])
      await refusal(fixture({exception},{id:'other-id'}),'o2','InvalidResponse',selectedReads);
  });
  test(`${method}: другой UID мастера при совпадающем Id`,async()=>{
    for(const exception of [false,true]){
      await refusal(fixture({exception},{uid:'other-uid'}),'o2','InvalidResponse',selectedReads);
      // Несовпадение ссылки важнее остальных проверок мастера.
      for(const fields of [{folder:'other-cal'},{itemType:'Single'},{organizer:'other@dept.invalid'}])
        await refusal(fixture({exception},{uid:'other-uid',...fields}),'o2','InvalidResponse',selectedReads);
    }
  });
  test(`${method}: прямой вход по мастеру сохраняет прежнее поведение`,async()=>{
    await success(fixture(),'m1',[{id:'m1'},slotRead,{id:'o2'}]);
    await refusal(fixture({type:'Single'}),'m1','NotSeries',[{id:'m1'}]);
    await refusal(fixture({}, {organizer:'other@dept.invalid'}),'m1','NotOrganizer',[{id:'m1'}]);
  });
}
