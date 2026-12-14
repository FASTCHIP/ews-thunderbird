'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/zones.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
const {snapshot,soap,m,t,MAX}=ctx.Ews;
const from=Date.parse('2026-12-12T00:00:00Z'),to=Date.parse('2026-12-20T00:00:00Z');
const a='2026-12-15T10:00:00.000Z',b='2026-12-15T11:00:00.000Z';
const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
  namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]
});
const msg=(tag,children)=>node(m,tag,children);
const field=(tag,value)=>node(t,tag,[],value);
const itemId=(id,ck)=>node(t,'ItemId',[],'',{Id:id,ChangeKey:ck});
const calendar=(id,type='Single',start=a,end=b)=>node(t,'CalendarItem',[
  itemId(id,'key'),field('Subject','Встреча '+id),field('CalendarItemType',type),field('Start',start),field('End',end)
]);
const create=(...args)=>node(t,'Create',[calendar(...args)]);
const page=(changes,last='true',state='final==')=>[
  node(m,'SyncState',[],state),node(m,'IncludesLastItemInRange',[],last),msg('Changes',changes)
];
const old=Object.freeze({id:'old',ck:'key',a,b,title:'Сохранённая встреча'});
const previous=Object.freeze([old]);
const saved=Object.freeze({folder:'cal',start:from,end:to,syncState:'saved==',rows:previous});

function server(pages=[]){
  const ops=[],bodies=[],responses=new Map();let calls=0;
  const answer=(op,children)=>{
    const response=node(m,op+'ResponseMessage',[node(m,'ResponseCode',[],'NoError'),...children], '',{ResponseClass:'Success'});
    responses.set(op,node(soap,'Envelope',[node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[response])])])]));
    return op;
  };
  const call=async(op,body)=>{
    ops.push(op);bodies.push(body);
    if(op==='GetFolder')return answer(op,[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:'cal'})])])]);
    if(op==='FindItem')return answer(op,[node(m,'RootFolder',[node(t,'Items',[calendar(old.id)])], '',{IncludesLastItemInRange:'true'})]);
    if(op==='SyncFolderItems'){
      const next=pages[calls++];
      if(next instanceof Error)throw next;
      if(next)return answer(op,next);
    }
    assert.fail('Неожиданный запрос: '+op);
  };
  const parser={parseFromString:(token,mime)=>{
    assert.equal(mime,'application/xml');
    return {documentElement:responses.get(token)};
  }};
  return {ops,bodies,refresh:options=>snapshot({call,parser,email:'owner@example.invalid',from,to,previous,...options})};
}
const rowIds=result=>Array.from(result.rows,r=>r.id);
function assertFallback(s,result,n){
  assert.deepEqual(s.ops,['GetFolder',...Array(n).fill('SyncFolderItems'),'FindItem']);
  assert.deepEqual(rowIds(result),['old']);
  assert.equal(result.rows[0],old);
  assert.equal(Object.hasOwn(result,'syncState'),false);
  assert.equal(result.coverage.calls,1);
}

test('начальное чтение без курсора возвращает только собственные строки окна и новый курсор',async()=>{
  const s=server([page([create('new'),create('outside','Single','2026-12-21T10:00:00Z','2026-12-21T11:00:00Z')])]);
  const result=await s.refresh({initialSync:true});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.doesNotMatch(s.bodies[1],/<m:SyncState\b/);
  assert.deepEqual(rowIds(result),['new']);
  assert.equal(result.rows[0].title,'Встреча new');
  assert.equal(result.rows[0].a,a);
  assert.equal(result.syncState,'final==');
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.calls,1);
});

test('следующая страница продолжает чтение и заменяет промежуточный курсор',async()=>{
  const s=server([page([create('first'),create('deleted')],'false','next<&='),
    page([node(t,'Delete',[itemId('deleted')]),create('second')])]);
  const result=await s.refresh({initialSync:true,maxCalls:2});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','SyncFolderItems']);
  assert.doesNotMatch(s.bodies[1],/<m:SyncState\b/);
  assert.match(s.bodies[2],/<m:SyncState>next&lt;&amp;=<\/m:SyncState>/);
  assert.deepEqual(rowIds(result),['first','second']);
  assert.equal(result.syncState,'final==');
  assert.equal(result.coverage.calls,2);
});

test('повтор курсора на непоследней странице сразу переключает на обычный поиск',async()=>{
  const s=server([page([create('first')],'false','next=='),page([create('partial')],'false','next=='),page([create('last')])]);
  const result=await s.refresh({initialSync:true,maxCalls:3});
  assertFallback(s,result,2);
  assert.match(s.bodies[2],/<m:SyncState>next==<\/m:SyncState>/);
});

test('два разных промежуточных курсора приводят к последней странице',async()=>{
  const s=server([page([create('first')],'false','first=='),page([create('second')],'false','second=='),page([create('last')])]);
  const result=await s.refresh({initialSync:true,maxCalls:3});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','SyncFolderItems','SyncFolderItems']);
  assert.match(s.bodies[2],/<m:SyncState>first==<\/m:SyncState>/);
  assert.match(s.bodies[3],/<m:SyncState>second==<\/m:SyncState>/);
  assert.deepEqual(rowIds(result),['first','second','last']);
  assert.equal(result.syncState,'final==');
  assert.equal(result.coverage.calls,3);
});

test('повтор курсора на последней странице не мешает завершению',async()=>{
  const s=server([page([create('first')],'false','next=='),page([create('last')],'true','next==')]);
  const result=await s.refresh({initialSync:true,maxCalls:2});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','SyncFolderItems']);
  assert.match(s.bodies[2],/<m:SyncState>next==<\/m:SyncState>/);
  assert.deepEqual(rowIds(result),['first','last']);
  assert.equal(result.syncState,'next==');
  assert.equal(result.coverage.calls,2);
});

test('по умолчанию без курсора выполняется только обычный поиск',async()=>{
  const s=server();
  assertFallback(s,await s.refresh(),0);
});

test('с подходящим курсором включённый режим не меняет чтение неполной страницы',async()=>{
  const s=server([page([create('partial')],'false')]);
  assertFallback(s,await s.refresh({initialSync:true,previousSync:saved}),1);
  assert.match(s.bodies[1],/<m:SyncState>saved==<\/m:SyncState>/);
});

test('неподходящий или некорректный сохранённый курсор не используется',async()=>{
  for(const previousSync of [{...saved,folder:'other'},{...saved,syncState:'not a token'}]){
    const s=server([page([create('new')])]);
    const result=await s.refresh({initialSync:true,previousSync});
    assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
    assert.doesNotMatch(s.bodies[1],/<m:SyncState\b/);
    assert.deepEqual(rowIds(result),['new']);
    assert.equal(result.syncState,'final==');
  }
});

for(const [name,bad] of [
  ['мастер серии',page([create('series','RecurringMaster')])],
  ['испорченная страница',page([],'yes')],
  ['ошибка транспорта',new Error('Network')]
])test(name+': отбрасываются и строки первой страницы, и курсор',async()=>{
  const s=server([page([create('partial')],'false','next=='),bad]);
  assertFallback(s,await s.refresh({initialSync:true}),2);
});

for(const [name,fields] of [
  ['исключение серии',[field('CalendarItemType','Exception')]],
  ['экземпляр серии',[field('CalendarItemType','Occurrence')]],
  ['неизвестный тип',[field('CalendarItemType','Unknown')]],
  ['отсутствующий тип',[]],
  ['повторяющийся тип',[field('CalendarItemType','Single'),field('CalendarItemType','Single')]],
  ['некорректный признак целого дня',[field('CalendarItemType','Single'),field('IsAllDayEvent','yes')]],
  ['некорректный признак отмены',[field('CalendarItemType','Single'),field('IsCancelled','\u00a01')]]
])test(name+': поиск не возвращает строки или курсор страницы синхронизации',async()=>{
  const bad=create('bad','Single','2026-12-15T00:00:00Z','2026-12-16T00:00:00Z');
  const item=bad.children[0];
  item.children=item.children.filter(child=>child.localName!=='CalendarItemType').concat(fields);
  const s=server([page([create('valid'),bad])]);
  assertFallback(s,await s.refresh({initialSync:true}),1);
});

for(const [tag,dateOnly,cancelled] of [
  ['IsAllDayEvent',true,false],['IsCancelled',false,true]
])test(tag+': числовой признак сохраняется без перехода к поиску',async()=>{
  const entry=create('numeric','Single','2026-12-15T00:00:00Z','2026-12-16T00:00:00Z');
  const other=dateOnly?'IsCancelled':'IsAllDayEvent';
  entry.children[0].children.push(field(tag,'1'),field(other,' \t0\r\n'));
  const s=server([page([entry])]);
  const result=await s.refresh({initialSync:true});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.dateOnly,r.cancelled]),[['numeric',dateOnly,cancelled]]);
  assert.equal(result.syncState,'final==');
});

test('одиночные события с true и false сохраняют признаки и курсор',async()=>{
  const timed=create('timed');
  timed.children[0].children.push(field('IsAllDayEvent','false'),field('IsCancelled','true'));
  const daily=create('daily','Single','2026-12-15T00:00:00Z','2026-12-16T00:00:00Z');
  daily.children[0].children.push(field('IsAllDayEvent','true'),field('IsCancelled','false'));
  const s=server([page([timed,daily])]);
  const result=await s.refresh({initialSync:true});
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.a,r.b,r.dateOnly,r.cancelled]),[
    ['timed',a,b,false,true],['daily','2026-12-15','2026-12-16',true,false]
  ]);
  assert.equal(result.syncState,'final==');
});

test('лимит страниц оставляет обычному поиску его бюджет',async()=>{
  const s=server([page([create('partial')],'false','next==')]);
  assertFallback(s,await s.refresh({initialSync:true,maxCalls:1}),1);
});

test('превышение лимита строк на последней странице отбрасывает весь снимок',async()=>{
  const pages=[];
  for(let i=0;i<MAX;i+=100)pages.push(page(Array.from({length:100},(_,j)=>create('row-'+(i+j))),'false','next-'+i));
  pages.push(page([create('overflow')]));
  const s=server(pages);
  assertFallback(s,await s.refresh({initialSync:true}),pages.length);
});
