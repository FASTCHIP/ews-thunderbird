'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const W=ctx.MeetingWire, {t}=ctx.Ews;

// Синтетические XML-узлы: тот же интерфейс DOM, без сети и Thunderbird.
const node=(localName,children=[],textContent='',attrs={})=>({localName,namespaceURI:t,children,textContent,
  getAttribute:k=>Object.hasOwn(attrs,k)?attrs[k]:null});
function collection(ids,names=[]){
  const rows=ids.map((id,i)=>node('FileAttachment',[
    node('AttachmentId',[],'',id===null?{}:{Id:id}),node('Name',[],names[i]??`файл-${i+1}.txt`),
    node('ContentType',[],'text/plain'),node('Size',[],'3')
  ]));
  return W.attachments(node('CalendarItem',[node('HasAttachments',[],'true'),node('Attachments',rows)]));
}
const unique=Array.from({length:21},(_,i)=>`A${i+1}`);
const item=attachments=>({id:'item-1',attachments});
const unavailable={code:'AttachmentUnavailable'};
// Строка остаётся в listed. Если в listed её ID встречается один раз, но в коллекции
// есть другая строка того же вида с такой же валидной ссылкой, ID обнуляется.
function shownIds(ids){
  const vals=ids.filter(id=>typeof id==='string'&&id!=='');
  const total=id=>vals.filter(other=>other===id).length;
  const shown=vals.slice(0,20);
  const inListed=id=>shown.filter(other=>other===id).length;
  return shown.map(id=>inListed(id)===1&&total(id)!==1?'':id);
}
const listed=n=>Array.from(n.listed,f=>f.id);

for(const [name,positions] of [['1 и 21',[0,20]],['1, 10 и 21',[0,9,20]],['1 и 10',[0,9]]]){
  test(`одинаковый AttachmentId в строках ${name}`,()=>{
    const ids=unique.slice();
    for(const i of positions)ids[i]=ids[0];
    const a=collection(ids);
    // Служебный счётчик не выдаётся наружу: объект должен переживать JSON без Map.
    assert.equal('counts' in a,false);
    assert.equal(a.listed.length,20);
    assert.equal(a.omitted,1);
    assert.deepEqual(listed(a),shownIds(ids));
    assert.throws(()=>W.attachmentRequest(item(a),ids[0]),unavailable);
    // Каждый однозначный показанный ID по-прежнему разрешён.
    const shown=listed(a).filter(Boolean);
    for(const id of shown.filter(x=>shown.filter(other=>other===x).length===1))
      assert.doesNotThrow(()=>W.attachmentRequest(item(a),id));
    // Ни один обнулённый или повторённый ID не должен проходить.
    assert.throws(()=>W.attachmentRequest(item(a),''),{code:'InvalidId'});
  });
}

test('21 уникальный ID: все однозначны, первые 20 перечислены в исходном порядке',()=>{
  const a=collection(unique);
  assert.deepEqual(listed(a),unique.slice(0,20));
  assert.deepEqual(listed(a),shownIds(unique));
  assert.equal(a.count,21);
  assert.equal(a.omitted,1);
  for(const id of unique.slice(0,20))assert.doesNotThrow(()=>W.attachmentRequest(item(a),id));
  assert.throws(()=>W.attachmentRequest(item(a),unique[20]),unavailable);
});

test('строки без атрибута Id и с пустым Id не занимают места в списке',()=>{
  const ids=[null,unique[0],'',...unique.slice(1,19)], a=collection(ids);
  assert.deepEqual(listed(a),unique.slice(0,19));
  assert.deepEqual(listed(a),shownIds(ids));
  assert.equal(a.invalid,2);
  assert.equal(a.omitted,0);
});

test('повтор с пустым Name обнуляет ID показанного файла до и после JSON',()=>{
  const original=item(collection(['A1','A1','A2'],['первый.txt','','соседний.txt']));
  for(const current of [original,JSON.parse(JSON.stringify(original))]){
    const a=current.attachments;
    assert.deepEqual(listed(a),['','A2']);
    assert.equal(a.listed[0].name,'первый.txt');
    assert.equal(a.count,3);
    assert.equal(a.invalid,1);
    assert.equal(a.omitted,0);
    assert.match(W.attachmentRequest(current,'A2'),/<t:AttachmentId Id="A2"\/>/);
    assert.throws(()=>W.attachmentRequest(current,'A1'),unavailable);
    assert.throws(()=>W.attachmentRequest(current,a.listed[0].id),{code:'InvalidId'});
  }
});