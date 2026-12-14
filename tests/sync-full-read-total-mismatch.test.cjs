'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const scope={};
for(const filename of ['xpi/core.js','xpi/meeting-wire.js'])
  runInNewContext(readFileSync(filename,'utf8'),scope,{filename});
const {Ews}=scope;
const namespaces={s:Ews.soap,m:Ews.m,t:Ews.t};

// DOM-адаптер разбирает только подмножество XML этих фикстур.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const tokens=/<\/?[\w:]+(?:\s+[\w:]+="[^"]*")*\s*\/?>|[^<]+/gy,stack=[];
  let root,pos=0,match;
  while((match=tokens.exec(xml))){
    const token=match[0];pos=tokens.lastIndex;
    if(token.startsWith('</'))assert.equal(stack.pop()?.tag,token.slice(2,-1));
    else if(token.startsWith('<')){
      const tag=/^<([\w:]+)/.exec(token)[1],[prefix,localName]=tag.split(':');
      const attrs=new Map(Array.from(token.matchAll(/\s+([\w:]+)="([^"]*)"/g),([,key,value])=>[key,value]));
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

const start='2026-12-15T00:00:00.000Z',mid='2026-12-16T00:00:00.000Z',end='2026-12-17T00:00:00.000Z';
const ids=['a','b','c'];
const previous=Object.freeze([...ids,'d','e'].map(id=>Object.freeze({id,ck:'saved'})));
const item=id=>`<t:CalendarItem><t:ItemId Id="${id}" ChangeKey="saved"/></t:CalendarItem>`;
const response=(op,body,code='NoError')=>`<s:Envelope xmlns:s="${Ews.soap}" xmlns:m="${Ews.m}" xmlns:t="${Ews.t}"><s:Body>`+
  `<m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="${code==='NoError'?'Success':'Error'}">`+
  `<m:ResponseCode>${code}</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
const page=(total,items)=>response('FindItem',`<m:RootFolder IncludesLastItemInRange="true"${total===null?'':` TotalItemsInView="${total}"`}>`+
  (items===undefined?'':`<t:Items>${items.map(id=>item(id)).join('')}</t:Items>`)+'</m:RootFolder>');

function server(pages,options={}){
  const ops=[],ranges=[];
  return {ops,ranges,read:()=>Ews.snapshot({parser,email:'owner@example.invalid',from:Date.parse(start),to:Date.parse(end),previous,...options,
    call:async(op,body)=>{
      ops.push(op);
      if(op==='GetFolder')return response(op,'<m:Folders><t:CalendarFolder><t:FolderId Id="cal"/></t:CalendarFolder></m:Folders>');
      assert.equal(op,'FindItem',`Неожиданный запрос: ${op}`);
      const index=ranges.length;
      ranges.push([/StartDate="([^"]+)"/.exec(body)[1],/EndDate="([^"]+)"/.exec(body)[1]]);
      assert.ok(index<pages.length,'Лишний FindItem');
      return pages[index];
    }})};
}

const rowIds=result=>Array.from(result.rows,row=>row.id);
const directOps=['GetFolder','FindItem'];
const splitOps=['GetFolder','FindItem','FindItem','FindItem'];
const splitRanges=[[start,end],[start,mid],[mid,end]];
const rangeTooBig=response('FindItem','','ErrorCalendarViewRangeTooBig');

async function assertIncomplete(s,ops){
  let published;
  await assert.rejects(async()=>{published=await s.read();},{code:'IncompleteResponse'});
  assert.equal(published,undefined,'Не возвращаются ни строки, ни курсор');
  assert.deepEqual(s.ops,ops);
}

test('Последняя страница с несовпадающим TotalItemsInView отклоняется без следующих запросов',async()=>{
  for(const total of [5,2]){
    const s=server([page(total,ids)],{cursor:true});
    await assertIncomplete(s,directOps);
    assert.deepEqual(s.ranges,[[start,end]]);
  }
});

for(const [name,total] of [['Совпадающий TotalItemsInView',3],['Отсутствующий TotalItemsInView',null]]){
  test(`${name}: полный снимок возвращает строки`,async()=>{
    const s=server([page(total,ids)]);
    const result=await s.read();
    assert.deepEqual(rowIds(result),ids);
    assert.equal(result.coverage.complete,true);
    assert.equal(result.coverage.calls,1);
    assert.deepEqual(s.ops,directOps);
  });
}

test('TotalItemsInView="0" без Items даёт полный пустой снимок',async()=>{
  const s=server([page('0')]);
  const result=await s.read();
  assert.deepEqual(rowIds(result),[]);
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.calls,1);
  assert.deepEqual(s.ops,directOps);
});

test('Расхождение во второй половине окна отклоняет весь снимок',async()=>{
  const s=server([rangeTooBig,page(1,['a']),page(2,['b'])],{cursor:true});
  await assertIncomplete(s,splitOps);
  assert.deepEqual(s.ranges,splitRanges);
});

test('ErrorCalendarViewRangeTooBig дробит окно; согласованные половины дают полный снимок',async()=>{
  const s=server([rangeTooBig,page(1,['a']),page(2,['b','c'])]);
  const result=await s.read();
  assert.deepEqual(rowIds(result),ids);
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.calls,3);
  assert.deepEqual(s.ops,splitOps);
  assert.deepEqual(s.ranges,splitRanges);
});
