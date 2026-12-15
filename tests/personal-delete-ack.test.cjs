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
  const code=M('ResponseCode');code.textContent='NoError';
  const msg=M('DeleteItemResponseMessage',[code],{ResponseClass:'Success'});
  const list=M('ResponseMessages',[msg]),response=M('DeleteItemResponse',[list]);
  const body=S('Body',[response]),version=T('ServerVersionInfo'),header=S('Header',[version]);
  const root=S('Envelope',[header,body]);
  return {root,header,version,body,response,list,msg,code};
}
function ack({root},xml='DeleteItem',...extra){
  const parser={parseFromString:()=>({documentElement:root})};
  return MeetingWire.personalDeleteAck(parser,xml,...extra);
}
const invalid={code:'InvalidResponse'};
function reject(change,label){
  const r=reply();change(r);assert.throws(()=>ack(r),invalid,label);
}
test('DeleteItem: только ACK, без доказательства перемещения',()=>{
  const r=reply();
  r.msg.childNodes=[{nodeType:3,textContent:'\n '},r.code];r.msg.textContent='NoError';
  assert.equal(ack(r),true);
  r.header.children=[];assert.equal(ack(r),true);
  r.root.children=[r.body];assert.equal(ack(r),true);
});
test('Проверяется весь путь, включая заголовок, пространства имён, nil и примеси',()=>{
  for(const name of Object.keys(reply())){
    reject(r=>r[name].namespaceURI='urn:other',name);
    reject(r=>r[name].localName='Other',name);
    reject(r=>r[name].attrs['xsi:nil']='true',name);
    reject(r=>r[name].getAttributeNS=(ns,k)=>ns==='http://www.w3.org/2001/XMLSchema-instance'&&k==='nil'?'1':null,name);
    reject(r=>r[name].children.push(M('Items')),name);
    for(const i of reply()[name].children.keys()){
      reject(r=>r[name].children.push(r[name].children[i]),name+' дубль');
      if(name!=='header'&&!(name==='root'&&i===0))reject(r=>r[name].children.splice(i,1),name+' пропуск');
    }
    if(name==='code')continue;
    reject(r=>r[name].textContent='лишнее',name);
    for(const nodeType of [3,4])reject(r=>r[name].childNodes=[{nodeType,textContent:'лишнее'}],name);
  }
  reject(r=>r.root.children.reverse());
  reject(r=>r.header.children=[r.response]);
});
test('Fault, чужая операция, неоднозначный статус или неточный код',()=>{
  reject(r=>r.body.children=[S('Fault')]);
  reject(r=>r.body.children.push(S('Fault')));
  reject(r=>r.body.children.push(M('UpdateItemResponse')));
  reject(r=>r.list.children.push(M('UpdateItemResponseMessage')));
  reject(r=>r.msg.children.push(T('ResponseCode')));
  for(const value of [null,'Warning','Error','Success '])reject(r=>r.msg.attrs.ResponseClass=value);
  for(const value of ['','ErrorItemNotFound','noerror',' NoError','NoError\n'])reject(r=>r.code.textContent=value);
});
test('Некорректный вход и лишние аргументы не дают ACK',()=>{
  for(const xml of [null,42,'<!DOCTYPE x>','<!ENTITY x "y">'])assert.throws(()=>ack(reply(),xml),invalid);
  for(const extra of [undefined,true,'id'])assert.throws(()=>ack(reply(),'DeleteItem',extra),invalid);
});
