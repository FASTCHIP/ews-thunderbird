'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
const {snapshot,soap,m,t}=ctx.Ews;
const from=Date.parse('2026-12-12T00:00:00Z'),to=Date.parse('2026-12-20T00:00:00Z');
const a='2026-12-15T10:00:00.000Z',b='2026-12-15T11:00:00.000Z';
const node=(namespaceURI,localName,children=[],textContent='',attrs={})=>({
  namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]
});
const msg=(tag,children)=>node(m,tag,children);
const field=(tag,value)=>node(t,tag,[],value);
const itemId=(id,ck)=>node(t,'ItemId',[],'',{Id:id,ChangeKey:ck});
const calendar=(id,ck,title,start=a,extra=[])=>node(t,'CalendarItem',[
  itemId(id,ck),field('Subject',title),field('Start',start),field('End',b),...extra
]);
const change=(kind,item)=>node(t,kind,[item]);
const del=id=>change('Delete',itemId(id));
const page=(changes,last='true',state='next==')=>[
  node(m,'SyncState',[],state),node(m,'IncludesLastItemInRange',[],last),msg('Changes',changes)
];
const plain=x=>JSON.parse(JSON.stringify(x));
const saved=()=>({folder:'cal',start:from,end:to,syncState:'saved<&=',rows:Object.freeze([
  Object.freeze({id:'old',ck:'old-key',a,b,title:'До изменения'}),
  Object.freeze({id:'keep',ck:'keep-key',a,b,title:'Без изменений'})
])});

// Транспорт выдаёт идентификаторы заранее заданных DOM-ответов; SOAP проверяет настоящий код.
function server({sync=page([]),code,transportError,findError}={}){
  const ops=[],bodies=[],responses=new Map();
  const answer=(op,children,responseCode='NoError')=>{
    const result=node(m,op+'ResponseMessage',[node(m,'ResponseCode',[],responseCode),...children], '',
      {ResponseClass:responseCode==='NoError'?'Success':'Error'});
    responses.set(op,node(soap,'Envelope',[node(soap,'Body',[msg(op+'Response',[msg('ResponseMessages',[result])])])]));
    return op;
  };
  const call=async(op,body)=>{
    ops.push(op);bodies.push(body);
    if(op==='GetFolder')return answer(op,[msg('Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],'',{Id:'cal'})])])]);
    if(op==='SyncFolderItems'){
      if(transportError)throw transportError;
      return answer(op,sync,code);
    }
    if(op==='FindItem'){
      if(findError)throw findError;
      return answer(op,[node(m,'RootFolder',[node(t,'Items',saved().rows.map(r=>calendar(r.id,r.ck,r.title)))], '',
        {IncludesLastItemInRange:'true'})]);
    }
    assert.fail('Неожиданный запрос: '+op);
  };
  const parser={parseFromString:(token,mime)=>{
    assert.equal(mime,'application/xml');
    return {documentElement:responses.get(token)};
  }};
  return {ops,bodies,refresh:(previousSync)=>snapshot({call,parser,email:'owner@example.invalid',from,to,previousSync,
    ...(previousSync?.rows?{}:{previous:saved().rows})})};
}

test('первая полная страница добавляет и обновляет строки по ItemId, курсор используется снова',async()=>{
  const guest=node(t,'OptionalAttendees',[node(t,'Attendee',[
    node(t,'Mailbox',[field('Name','Участник'),field('EmailAddress','guest@example.invalid')]),field('ResponseType','Accept')
  ])]);
  const previous=saved();
  const s=server({sync:page([
    change('Create',calendar('new','new-key','Новая встреча')),
    change('Update',calendar('old','changed-key','Обновлено',a,[guest]))
  ])});
  const result=await s.refresh(previous);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.match(s.bodies[1],/<m:SyncFolderId><t:FolderId Id="cal"\/><\/m:SyncFolderId>/);
  assert.match(s.bodies[1],/<m:SyncState>saved&lt;&amp;=<\/m:SyncState>/);
  assert.equal(result.syncState,'next==');
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(plain(result.rows.map(r=>[r.id,r.ck,r.title])),[
    ['old','changed-key','Обновлено'],['keep','keep-key','Без изменений'],['new','new-key','Новая встреча']
  ]);
  assert.deepEqual(plain(result.rows[0].guests),[
    {address:'guest@example.invalid',name:'Участник',role:'OPT-PARTICIPANT',resource:false,part:'ACCEPTED'}
  ]);
  assert.equal(previous.rows[0].ck,'old-key');
  const next=server({sync:page([],'true','final==')});
  assert.equal((await next.refresh(result)).syncState,'final==');
  assert.match(next.bodies[1],/<m:SyncState>next==<\/m:SyncState>/);
});

test('удаление убирает только строку с указанным ItemId',async()=>{
  const previous=saved(),s=server({sync:page([del('old')])});
  const result=await s.refresh(previous);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.deepEqual(plain(result.rows),[previous.rows[1]]);
  assert.equal(result.syncState,'next==');
  assert.equal(previous.rows.length,2);
});

// grid142 T2: Delete в дельте содержит только Id; удаление неизвестного Id (возможный мастер)
// требует полного чтения окна без публикации курсора — строки прежнего снимка не доказательства.
test('неизвестный Id в Delete требует полного чтения без курсора',async()=>{
  const previous=saved(),s=server({sync:page([del('old'),del('unknown')])});
  const result=await s.refresh(previous);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem']);
  assert.deepEqual(plain(result.rows),[previous.rows[0],previous.rows[1]]);
  assert.equal(Object.hasOwn(result,'syncState'),false);
  assert.equal(previous.rows.length,2);
});

for(const [name,config] of [
  ['ErrorInvalidSyncStateData', {code:'ErrorInvalidSyncStateData'}],
  ['ошибка транспорта', {transportError:new Error('Network')}],
  ['неполная страница', {sync:page([del('old'),change('Create',calendar('new','key','Частичный ответ'))],'false')}],
  ['некорректный ответ', {sync:page([del('old'),change('Delete',itemId(''))])}],
  ['некорректная дата после удаления', {sync:page([del('old'),change('Update',calendar('keep','key','Ошибка',''))])}]
]){
  test(name+': обычное окно без слияния и нового курсора',async()=>{
    const previous=saved(),s=server(config);
    const result=await s.refresh(previous);
    assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem']);
    assert.deepEqual(plain(result.rows),previous.rows);
    assert.equal(Object.hasOwn(result,'syncState'),false);
    assert.equal(previous.syncState,'saved<&=');
  });
}

test('без курсора, для другой папки или другого окна — только обычный поиск',async()=>{
  for(const previous of [undefined,{...saved(),folder:'other'},{...saved(),start:from+1}]){
    const s=server();
    const result=await s.refresh(previous);
    assert.deepEqual(s.ops,['GetFolder','FindItem']);
    assert.equal(Object.hasOwn(result,'syncState'),false);
  }
});

test('ошибка обычного окна после битой страницы не меняет сохранённый снимок',async()=>{
  const previous=saved(),findError=new Error('FindItem failed');
  const s=server({sync:page([del('old'),change('Delete',itemId(''))]),findError});
  await assert.rejects(s.refresh(previous),err=>err===findError);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem']);
  assert.deepEqual(previous,saved());
});
