'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const env=vm.createContext({URL});
for(const name of ['core','meeting-wire'])vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env);
const {Ews,MeetingWire}=env;
const node=namespaceURI=>(localName,children=[],attrs={})=>({namespaceURI,localName,children,attrs,
  textContent:'',getAttribute:k=>attrs[k]??null});
const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
function reply(){
  const code=M('ResponseCode');code.textContent='ErrorItemNotFound';
  const text=M('MessageText');text.textContent='Синтетическая диагностика';
  const msg=M('GetItemResponseMessage',[text,code],{ResponseClass:'Error'});
  const list=M('ResponseMessages',[msg]),response=M('GetItemResponse',[list]);
  const body=S('Body',[response]),version=T('ServerVersionInfo'),header=S('Header',[version]);
  const root=S('Envelope',[header,body]);
  return {root,header,version,body,response,list,msg,text,code};
}
function missing({root},xml='GetItem',...extra){
  return MeetingWire.personalDeleteMissing({parseFromString:()=>({documentElement:root})},xml,...extra);
}
const invalid={code:'InvalidResponse'};
function reject(change,label){
  const r=reply();change(r);assert.throws(()=>missing(r),invalid,label);
}
test('GetItem: только наблюдение отсутствия, без текста и доказательства перемещения',()=>{
  const r=reply();
  r.msg.childNodes=[r.text,{nodeType:3,textContent:'\n '},r.code];
  r.msg.textContent=r.text.textContent+r.code.textContent;
  assert.equal(missing(r),true);
  const bare=reply();bare.msg.children=[bare.code];bare.header.children=[];
  assert.equal(missing(bare),true);
  bare.root.children=[bare.body];assert.equal(missing(bare),true);
});
test('Проверяется весь путь, включая MessageText, заголовок, дубли и примеси',()=>{
  for(const name of Object.keys(reply())){
    reject(r=>r[name].namespaceURI='urn:other',name);
    reject(r=>r[name].localName='Other',name);
    reject(r=>r[name].attrs['xsi:nil']='true',name);
    reject(r=>r[name].getAttributeNS=(ns,k)=>ns==='http://www.w3.org/2001/XMLSchema-instance'&&k==='nil'?'1':null,name);
    reject(r=>r[name].children.push(M('Items')),name);
    for(const child of reply()[name].children){
      reject(r=>r[name].children.push(child),name+' дубль');
      if(!['Header','ServerVersionInfo','MessageText'].includes(child.localName))
        reject(r=>r[name].children=r[name].children.filter(c=>c.localName!==child.localName),name+' пропуск');
    }
    if(name==='code'||name==='text')continue;
    reject(r=>r[name].textContent='лишнее',name);
    for(const nodeType of [3,4])reject(r=>r[name].childNodes=[{nodeType,textContent:'лишнее'}],name);
  }
  reject(r=>r.root.children.reverse());
  reject(r=>r.header.children=[r.response]);
  reject(r=>r.msg.children.reverse());
  reject(r=>r.msg.children=[M('Items'),r.code]);
  reject(r=>r.msg.children=[r.code,r.code]);
  reject(r=>r.text.children=[r.code]);
});
test('Fault, подмена операции, другой статус или неточный код',()=>{
  reject(r=>r.body.children=[S('Fault')]);
  reject(r=>r.body.children.push(S('Fault')));
  reject(r=>r.body.children.push(M('DeleteItemResponse')));
  reject(r=>r.list.children.push(M('GetFolderResponseMessage')));
  for(const value of [null,'Warning','Success','Error '])reject(r=>r.msg.attrs.ResponseClass=value);
  for(const value of ['','NoError','ErrorAccessDenied','erroritemnotfound',' ErrorItemNotFound','ErrorItemNotFound\n'])
    reject(r=>r.code.textContent=value);
});
test('Некорректный вход и лишние аргументы отклоняются',()=>{
  for(const xml of [null,42,'<!DOCTYPE x>','<!ENTITY x "y">'])assert.throws(()=>missing(reply(),xml),invalid);
  for(const extra of [undefined,true,'id'])assert.throws(()=>missing(reply(),'GetItem',extra),invalid);
});
