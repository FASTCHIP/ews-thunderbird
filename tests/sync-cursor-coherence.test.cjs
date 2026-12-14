'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const sources=['xpi/core.js','xpi/meeting-wire.js'].map(file=>[file,readFileSync(file,'utf8')]);
const fullRead=['GetFolder','FindItem','GetItem'];

async function snapshot(change,maxCalls=2,empty=false){
  const ctx=createContext();
  for(const [filename,source] of sources)runInContext(source,ctx,{filename});
  const {Ews:E}=ctx,{soap,m,t}=E;
  const node=namespaceURI=>(localName,children=[],textContent='',attrs={})=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),field=(tag,value)=>T(tag,[],value);
  const id=(Id,ChangeKey)=>T('ItemId',[],'',{Id,ChangeKey});
  const item=(key,title)=>T('CalendarItem',[key,field('Subject',title),field('Start',start),field('End',end),
    field('CalendarItemType','Single'),field('IsAllDayEvent','false'),field('IsCancelled','false')]);
  const current=id('event','before');
  const changes={
    Create:T('Create',[item(id('new','added'),'Создано')]),
    Update:T('Update',[item(id('event','after'),'Обновлено')]),
    Delete:T('Delete',[id('event')])
  };
  const payloads={
    GetFolder:[M('Folders',[T('CalendarFolder',[T('FolderId',[],'',{Id:'calendar'})])])],
    FindItem:[M('RootFolder',[T('Items',empty?[]:[T('CalendarItem',[current])])],'',{IncludesLastItemInRange:'true'})],
    GetItem:[M('Items',[item(current,'Полное чтение')])],
    SyncFolderItems:[M('SyncState',[],'next=='),M('IncludesLastItemInRange',[],'true'),
      M('Changes',change?[changes[change]]:[])]
  };
  const ops=[];
  const call=async(op,body)=>{
    ops.push(op);
    if(op==='SyncFolderItems'){
      assert.match(body,/<m:SyncFolderId><t:FolderId Id="calendar"\/><\/m:SyncFolderId>/);
      assert.doesNotMatch(body,/<m:SyncState\b/);
    }
    return op;
  };
  const parser={parseFromString(op){
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],'NoError'),...payloads[op]],'',{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const result=await E.snapshot({call,parser,email:'owner@example.invalid',cursor:true,from,to,maxCalls});
  return {ops,result};
}

function assertFull(result,calls){
  assert.deepEqual(Array.from(result.rows,({id,ck,title})=>[id,ck,title]),[['event','before','Полное чтение']]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.coverage)),{from,to,covered:[{from,to}],complete:true,calls});
}

test('Пустая последняя страница пробы не даёт курсор к непустому снимку',async()=>{
  const {ops,result}=await snapshot();
  assert.deepEqual(ops,[...fullRead,'SyncFolderItems']);
  assertFull(result,2);
  assert.equal(Object.hasOwn(result,'syncState'),false);
});

test('Пустая последняя страница пробы даёт курсор к пустому снимку',async()=>{
  const {ops,result}=await snapshot(undefined,2,true);
  assert.deepEqual(ops,['GetFolder','FindItem','SyncFolderItems']);
  assert.deepEqual(Array.from(result.rows),[]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.coverage)),{from,to,covered:[{from,to}],complete:true,calls:2});
  assert.equal(result.syncState,'next==');
});

for(const change of ['Create','Update','Delete']){
  test(`${change}: строки и покрытие полного чтения сохраняются, курсор не выдаётся`,async()=>{
    const {ops,result}=await snapshot(change);
    assert.deepEqual(ops,[...fullRead,'SyncFolderItems']);
    assertFull(result,2);
    assert.equal(Object.hasOwn(result,'syncState'),false);
  });
}

test('При исчерпанном maxCalls полное чтение заканчивается без пробы',async()=>{
  const {ops,result}=await snapshot('Create',1);
  assert.deepEqual(ops,fullRead);
  assertFull(result,1);
  assert.equal(Object.hasOwn(result,'syncState'),false);
});
