'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const W=ctx.MeetingWire, {t}=ctx.Ews;

// Синтетические DOM-узлы; attachmentRequest только строит XML.
const node=(localName,children=[],textContent='',attrs={})=>({localName,namespaceURI:t,children,textContent,
  getAttribute:k=>Object.hasOwn(attrs,k)?attrs[k]:null});
function collection(rows){
  const nodes=rows.map(([kind,id,size='3'],i)=>{
    const isFile=kind==='file';
    return node(isFile?'FileAttachment':'ItemAttachment',[
      node(isFile?'AttachmentId':'ItemId',[],'',id===null?{}:{Id:id}),
      node('Name',[],`Вложение ${i+1}`),node('ContentType',[],'text/plain'),node('Size',[],size)
    ]);
  });
  return W.attachments(node('CalendarItem',[node('HasAttachments',[],'true'),node('Attachments',nodes)]));
}
const file=['file','A1'], item=['item','A1'];
const filler=Array.from({length:18},(_,i)=>['file',`A${i+2}`]);

for(const {name,rows,listed,download,omitted=0,invalid=0} of [
  {name:'AttachmentId и ItemId A1 остаются в списке; файл доступен',
    rows:[item,file],listed:[item,file],download:true},
  {name:'два файловых A1 в listed блокируют выгрузку',
    rows:[file,item,file],listed:[file,item,file],download:false},
  {name:'файловый A1 за пределом listed обнуляет только показанный файловый A1',
    rows:[file,item,...filler,file],listed:[['file',''],item,...filler],download:false,omitted:1},
  {name:'два ItemId A1 в listed не блокируют файл A1',
    rows:[item,file,item],listed:[item,file,item],download:true},
  {name:'ItemId A1 за пределом listed обнуляет только показанный ItemId A1',
    rows:[item,file,...filler,item],listed:[['item',''],file,...filler],download:true,omitted:1},
  {name:'строки без Id и с невалидным размером не входят в listed',
    rows:[['file',null],['item','A1','-1'],file],listed:[file],download:true,invalid:2},
]){
  test(`${name} (до и после JSON)`,()=>{
    const original={id:'item-1',attachments:collection(rows)};
    const requests=[];
    for(const value of [original,JSON.parse(JSON.stringify(original))]){
      const a=value.attachments;
      assert.deepEqual(Reflect.ownKeys(a).sort(),['bytes','count','invalid','listed','omitted','unparsed']);
      assert.equal(a.count,rows.length);
      assert.equal(a.omitted,omitted);
      assert.equal(a.invalid,invalid);
      assert.deepEqual(Array.from(a.listed,({kind,id})=>[kind,id]),listed);
      if(download){
        const request=W.attachmentRequest(value,'A1');
        assert.match(request,/<t:AttachmentId Id="A1"\/>/);
        requests.push(request);
      }else{
        assert.throws(()=>W.attachmentRequest(value,'A1'),{code:'AttachmentUnavailable'});
      }
    }
    if(download) assert.equal(requests[0],requests[1]);
  });
}
