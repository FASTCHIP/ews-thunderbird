'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const env=vm.createContext({URL});
for(const name of ['core','meeting-wire'])vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),env);
const {Ews,MeetingWire}=env;
const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,attrs,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
function reply(conflicts=true){
  const key=T('ItemId',[],{Id:'one',ChangeKey:'new+/='}),item=T('CalendarItem',[key]),items=M('Items',[item]);
  const count=T('Count','0'),results=M('ConflictResults',[count]),code=M('ResponseCode','NoError');
  const msg=M('UpdateItemResponseMessage',[code,items,...(conflicts?[results]:[])],{ResponseClass:'Success'});
  const list=M('ResponseMessages',[msg]),response=M('UpdateItemResponse',[list]);
  const body=S('Body',[response]),root=S('Envelope',[body]);
  return {root,body,response,list,msg,code,items,item,key,results,count};
}
function ack({root},id='one',old='old',xml='UpdateItem'){
  const parser={parseFromString:()=>({documentElement:root})};
  return MeetingWire.personalSubjectAck(parser,xml,id,old);
}
function reject(change,label){
  const r=reply();change(r);assert.throws(()=>ack(r),label);
}
test('Только новый ChangeKey, с ConflictResults и без него',()=>{
  assert.equal(ack(reply(false)),'new+/=');
  assert.equal(ack(reply()),'new+/=');
  const r=reply();r.root.children.unshift(S('Header',[T('ServerVersionInfo')]));
  r.msg.childNodes=[{nodeType:3,textContent:'\n '},...r.msg.children];r.msg.textContent='NoError0';
  assert.equal(ack(r),'new+/=');
});
test('На каждом уровне проверяются пространство имён, nil, лишние и вложенные элементы',()=>{
  for(const name of Object.keys(reply())){
    reject(r=>r[name].namespaceURI='urn:other',name);
    reject(r=>r[name].getAttributeNS=(ns,k)=>ns==='http://www.w3.org/2001/XMLSchema-instance'&&k==='nil'?'1':null,name);
    reject(r=>r[name].attrs['xsi:nil']='true',name);
    reject(r=>r[name].children.push(T('Attachments')),name);
    for(const i of reply()[name].children.keys()){
      reject(r=>r[name].children.push(r[name].children[i]),name+' дубль '+i);
      if(reply()[name].children[i].localName!=='ConflictResults')reject(r=>r[name].children.splice(i,1),name+' пропуск '+i);
    }
  }
});
test('Текст и CDATA в контейнерах не являются подтверждением',()=>{
  for(const name of Object.keys(reply()).filter(n=>n!=='code'&&n!=='count')){
    reject(r=>r[name].textContent='лишнее',name);
    for(const nodeType of [3,4])reject(r=>r[name].childNodes=[{nodeType,textContent:'лишнее'}],name);
  }
});
test('Fault, другой ответ, ошибка и конфликт',()=>{
  reject(r=>r.body.children.push(S('Fault')));
  reject(r=>r.body.children.push(M('GetItemResponse')));
  reject(r=>r.list.children.push(M('GetItemResponseMessage')));
  reject(r=>r.msg.attrs.ResponseClass='Warning');
  reject(r=>r.msg.attrs.ResponseClass='Error');
  reject(r=>r.code.textContent='ErrorConflictResolutionRequired');
  for(const value of ['1','-1','00','','0.0','NaN'])reject(r=>r.count.textContent=value);
  for(const xml of [null,'<!DOCTYPE x>'])assert.throws(()=>ack(reply(),'one','old',xml));
});
test('Id должен совпасть, ChangeKey — измениться, все три токена должны быть корректными',()=>{
  reject(r=>r.key.attrs.Id='other');
  reject(r=>r.key.attrs.ChangeKey='old');
  for(const value of [null,42,'','a b','a\n','a\x7f','\ud800','\uffff','x'.repeat(4097)]){
    const r=reply();r.key.attrs.Id=value;
    assert.throws(()=>ack(r,value));
    assert.throws(()=>ack(reply(),'one',value));
    reject(r=>r.key.attrs.ChangeKey=value);
  }
});
