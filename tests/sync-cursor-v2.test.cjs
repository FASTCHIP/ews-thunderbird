'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const ctx=createContext();
for(const filename of ['xpi/core.js','xpi/meeting-wire.js'])
  runInContext(readFileSync(filename,'utf8'),ctx,{filename});
const {Ews:E,MeetingWire:W}=ctx;
const from=Date.parse('2030-10-25T00:00:00Z'),to=Date.parse('2030-10-26T00:00:00Z');
const start='2030-10-25T09:00:00Z',end='2030-10-25T10:00:00Z';
const folder='calendar',foreign='other-calendar';
const namespaces={s:E.soap,m:E.m,t:E.t};

// DOM-адаптер для ограниченного XML фикстур; SOAP и семантику страниц проверяет продукт.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const tokens=/<\/?[\w:]+(?:\s+[\w:]+="[^"]*")*\s*\/?>|[^<]+/gy,stack=[];
  let root,pos=0,match;
  while((match=tokens.exec(xml))){
    const token=match[0];pos=tokens.lastIndex;
    if(token.startsWith('</'))assert.equal(stack.pop()?.tag,token.slice(2,-1));
    else if(token.startsWith('<')){
      const tag=/^<([\w:]+)/.exec(token)[1], [prefix,localName]=tag.split(':');
      const attrs=new Map(Array.from(token.matchAll(/\s+([\w:]+)="([^"]*)"/g),([,key,val])=>[key,val]));
      const node={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:key=>attrs.get(key)??null,
        getElementsByTagNameNS:(ns,name)=>node.children.flatMap(child=>[
          ...(child.namespaceURI===ns&&child.localName===name?[child]:[]),...child.getElementsByTagNameNS(ns,name)])};
      if(stack.length)stack.at(-1).children.push(node);else{assert.equal(root,undefined);root=node;}
      if(!token.endsWith('/>'))stack.push(node);
    }else if(stack.length)stack.at(-1).textContent+=token;
    else assert.equal(token.trim(),'');
  }
  assert.equal(pos,xml.length);
  assert.equal(stack.length,0);
  return {documentElement:root};
}};
const response=(op,body,code='NoError')=>`<s:Envelope xmlns:s="${E.soap}" xmlns:m="${E.m}" xmlns:t="${E.t}"><s:Body>`+
  `<m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="${code==='NoError'?'Success':'Error'}">`+
  `<m:ResponseCode>${code}</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
const field=(name,value)=>`<t:${name}>${value}</t:${name}>`;
const itemId=(id,ck)=>`<t:ItemId Id="${id}"${ck===undefined?'':` ChangeKey="${ck}"`}/>`;
const item=([id,ck,title,parent=folder],details=true)=>`<t:CalendarItem>${itemId(id,ck)}${details?
  `<t:ParentFolderId Id="${parent}"/>`+field('Subject',title)+field('Start',start)+field('End',end)+
  field('CalendarItemType','Single')+field('IsAllDayEvent','false')+field('IsCancelled','false'):''}</t:CalendarItem>`;
const change=(kind,row)=>`<t:${kind}>${kind==='Delete'?itemId(row):item(row)}</t:${kind}>`;
const creates=rows=>rows.map(row=>change('Create',row)).join('');
const sync='SyncFolderItems';
const page=(changes,{state='next==',last='true'}={})=>response(sync,
  `<m:SyncState>${state}</m:SyncState>${last===null?'':`<m:IncludesLastItemInRange>${last}</m:IncludesLastItemInRange>`}`+
  `<m:Changes>${changes}</m:Changes>`);
const before=[['gone','g1','Удаляемая'],['edited','e1','До изменения'],['keep','k1','Без изменений']];
const after=[['edited','e2','После изменения'],before[2]];
const delta=change('Delete','gone')+change('Update',after[0]);
const fullOps=['GetFolder','FindItem','GetItem'];
const deltaOps=['GetFolder',sync];
const clone=value=>JSON.parse(JSON.stringify(value));
const rowIds=result=>Array.from(result.rows,row=>row.id).sort();
const visible=result=>clone(result.rows).sort((a,b)=>a.id.localeCompare(b.id));

function server({rows=after,syncReply,requestState,xmlParser=parser}={}){
  const ops=[];
  const call=async(op,body)=>{
    ops.push(op);
    switch(op){
      case 'GetFolder':return response(op,`<m:Folders><t:CalendarFolder><t:FolderId Id="${folder}"/></t:CalendarFolder></m:Folders>`);
      case 'FindItem':return response(op,`<m:RootFolder IncludesLastItemInRange="true"><t:Items>${rows.map(row=>item(row,false)).join('')}</t:Items></m:RootFolder>`);
      case 'GetItem':{
        const ids=Array.from(body.matchAll(/<t:ItemId Id="([^"]+)"\/>/g),([,id])=>id);
        assert.ok(ids.length);
        const items=ids.map(id=>{
          const row=rows.find(row=>row[0]===id);assert.ok(row,id);return item(row);
        });
        return response(op,`<m:Items>${items.join('')}</m:Items>`);
      }
      case sync:
        assert.match(body,/<m:SyncFolderId><t:FolderId Id="calendar"\/><\/m:SyncFolderId>/);
        assert.equal(body.match(/<m:SyncState>([^<]*)<\/m:SyncState>/)?.[1],requestState);
        if(syncReply instanceof Error||syncReply instanceof E.Fault)throw syncReply;
        assert.equal(typeof syncReply,'string');
        return syncReply;
      default:assert.fail(`Неожиданный запрос: ${op}`);
    }
  };
  return {ops,read:options=>E.snapshot({call,parser:xmlParser,email:'owner@example.invalid',from,to,...options})};
}

async function baseline(){
  const s=server({rows:before,syncReply:page(creates(before),{state:'saved=='})});
  const result=await s.read({cursor:true});
  assert.deepEqual(s.ops,[...fullOps,sync]);
  assert.deepEqual(rowIds(result),['edited','gone','keep']);
  assert.equal(result.syncState,'saved==');
  return clone(result);
}

test('Удаление и правка переживают повтор исходного курсора и продвижение курсора',async()=>{
  const saved=await baseline(),savedCopy=clone(saved);
  const full=server(),expected=await full.read();
  assert.deepEqual(full.ops,fullOps);
  assert.deepEqual(rowIds(expected),['edited','keep']);
  const replay=async(previousSync,syncReply)=>{
    const s=server({syncReply,requestState:previousSync.syncState});
    // В кэше API метаданные курсора хранятся отдельно от строк.
    const {rows,folder,start,end,syncState}=previousSync;
    const result=await s.read({previousSync:{folder,start,end,syncState},previous:rows});
    assert.deepEqual(s.ops,deltaOps);
    assert.deepEqual(rowIds(result),['edited','keep']);
    assert.equal(result.syncState,'next==');
    assert.deepEqual(visible(result),visible(expected));
    assert.deepEqual(Array.from(visible(result),({id,ck,title})=>[id,ck,title]),after);
    return result;
  };
  const advanced=await replay(saved,page(delta));
  await replay(saved,page(delta));
  await replay(advanced,page(''));
  assert.deepEqual(saved,savedCopy);
});

for(const [label,reply,wireCode] of [
  ['нет IncludesLastItemInRange',page(creates(after),{last:null}),'InvalidResponse'],
  ['IncludesLastItemInRange=false',page(creates(after),{last:'false'})],
  ['пустой SyncState',page(creates(after),{state:''}),'InvalidResponse'],
  ['сервер отклонил курсор папки',response(sync,'','ErrorInvalidSyncStateData'),'ErrorInvalidSyncStateData'],
  ['строка из другой папки',page(creates([[...after[0],foreign],after[1]]),{state:'foreign=='})],
  ['другой набор Id при том же количестве строк',page(creates([after[0],['extra','x1','Лишняя']]))],
  ['тот же набор Id с другим ChangeKey',page(creates([before[1],after[1]]))],
  ['некорректная дата при сверке',page(creates(after)).replace(start,'не дата')]
])test(`Проба: ${label} — только строки полного чтения, без курсора`,async()=>{
  if(wireCode)assert.throws(()=>W.parseSync(parser,reply),{code:wireCode});
  const s=server({syncReply:reply}),full=await server().read();
  const result=await s.read({cursor:true});
  assert.deepEqual(s.ops,[...fullOps,sync]);
  assert.deepEqual(rowIds(result),['edited','keep']);
  assert.deepEqual(visible(result),visible(full));
  assert.equal(Object.hasOwn(result,'syncState'),false);
});

for(const [label,reply] of [
  ['нет признака последней страницы',page(delta,{last:null})],
  ['пустой курсор',page(delta,{state:''})],
  ['сервер отклонил сохранённый курсор',response(sync,'','ErrorInvalidSyncStateData')],
  ['изменение из другой папки',page(change('Delete','gone')+change('Update',[...after[0],foreign]))]
])test(`Дельта: ${label} — полный проход без частичных изменений`,async()=>{
  const saved=await baseline(),original=clone(saved);
  const s=server({syncReply:reply,requestState:saved.syncState});
  const result=await s.read({previousSync:saved});
  assert.deepEqual(s.ops,['GetFolder',sync,'FindItem','GetItem']);
  assert.deepEqual(rowIds(result),['edited','keep']);
  assert.deepEqual(visible(result),visible(await server().read()));
  assert.equal(Object.hasOwn(result,'syncState'),false);
  assert.deepEqual(saved,original);
});

test('Сохранённый курсор другой папки не отправляется',async()=>{
  const saved={...await baseline(),folder:foreign},s=server();
  const result=await s.read({previousSync:saved});
  assert.deepEqual(s.ops,fullOps);
  assert.deepEqual(rowIds(result),['edited','keep']);
  assert.equal(Object.hasOwn(result,'syncState'),false);
});

test('previousCoverage не заполняет разрыв; бюджет и restricted отключают пробу',async()=>{
  const previousCoverage={covered:[{from:from-172800000,to:from-86400000}],complete:true};
  const original=clone(previousCoverage),previousSync=await baseline();
  for(const options of [{maxCalls:1},{restricted:true,initialSync:true,previousSync}]){
    const s=server();
    const result=await s.read({cursor:true,previousCoverage,...options});
    assert.deepEqual(s.ops,fullOps);
    assert.deepEqual(rowIds(result),['edited','keep']);
    assert.equal(Object.hasOwn(result,'syncState'),false);
    assert.deepEqual(clone(result.coverage),{from,to,covered:[...original.covered,{from,to}],complete:true,calls:1});
    assert.equal(E.coveredRange(result.coverage,original.covered[0].to,from),false);
    assert.deepEqual(previousCoverage,original);
  }
});

function failDuringCoherence(reply,error){
  let parses=0;
  return {parseFromString(xml,mime){
    if(xml===reply&&++parses===2)throw error;
    return parser.parseFromString(xml,mime);
  }};
}

for(const code of ['Cancelled','Authentication'])test(`${code}: проба и чтение с курсором отклоняются без подмены`,async()=>{
  const saved=await baseline(),error=new E.Fault(code);
  for(const [options,requestState,ops] of [
    [{cursor:true},undefined,[...fullOps,sync]],
    [{previousSync:saved},saved.syncState,deltaOps],
    [{initialSync:true},undefined,deltaOps]
  ]){
    const s=server({syncReply:error,requestState});
    await assert.rejects(s.read(options),err=>err===error&&err.code===code);
    assert.deepEqual(s.ops,ops);
  }
  const reply=page(creates(after)),s=server({syncReply:reply,xmlParser:failDuringCoherence(reply,error)});
  await assert.rejects(s.read({cursor:true}),err=>err===error&&err.code===code);
  assert.deepEqual(s.ops,[...fullOps,sync]);
});

test('Код у не-Fault не превращает сбой пробы или сверки в отсутствие курсора',async()=>{
  const error=Object.assign(new TypeError('Синтетический сбой'),{code:'InvalidResponse'});
  const reply=page(creates(after));
  const xmlParser=failDuringCoherence(reply,error);
  for(const s of [server({syncReply:error}),server({syncReply:reply,xmlParser})]){
    await assert.rejects(s.read({cursor:true}),err=>err===error&&err.code==='InvalidResponse');
    assert.deepEqual(s.ops,[...fullOps,sync]);
  }
});
