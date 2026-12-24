'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const scope=Object.create(null);
runInNewContext(readFileSync('xpi/shared-folder-response.js','utf8'),scope);
assert.deepEqual(Reflect.ownKeys(scope),['SharedFolderResponse']);
assert.deepEqual(Reflect.ownKeys(scope.SharedFolderResponse),['parse']);
const {parse}=scope.SharedFolderResponse;
const soap='http://schemas.xmlsoap.org/soap/envelope/';
const m='http://schemas.microsoft.com/exchange/services/2006/messages';
const t='http://schemas.microsoft.com/exchange/services/2006/types';
const id='Cal+/=&',xml='<fixture/>';

// Synthetic DOM after namespace resolution. No XML tokenizer, client or server here.
function element(namespaceURI,localName,children=[],attrs={}){
 const attributes=Object.entries(attrs).map(([localName,value])=>({namespaceURI:null,localName,value}));
 return {nodeType:1,namespaceURI,localName,attributes,children,childNodes:children,
  getAttribute(name){return attributes.find(a=>!a.namespaceURI&&a.localName===name)?.value??null;},
  get textContent(){return this.childNodes.map(n=>n.textContent).join('');}};
}
function leaf(ns,name,text){
 const node=element(ns,name);
 node.childNodes=[{nodeType:3,textContent:text}];
 return node;
}
function fixture(value='true',key=id){
 const read=leaf(t,'Read',value),rights=element(t,'EffectiveRights',[read]);
 const ref=element(t,'FolderId',[],{Id:key,ChangeKey:'ck'}),cls=leaf(t,'FolderClass','IPF.Appointment');
 const folder=element(t,'CalendarFolder',[ref,cls,rights]),folders=element(m,'Folders',[folder]);
 const code=leaf(m,'ResponseCode','NoError');
 const msg=element(m,'GetFolderResponseMessage',[code,folders],{ResponseClass:'Success'});
 const list=element(m,'ResponseMessages',[msg]),response=element(m,'GetFolderResponse',[list]);
 const body=element(soap,'Body',[response]),root=element(soap,'Envelope',[body]);
 const doc={documentElement:root};
 const parser={parseFromString(source,type){assert.equal(source,xml);assert.equal(type,'application/xml');return doc;}};
 return {root,body,response,list,msg,code,folders,folder,ref,cls,rights,read,doc,parser};
}

test('only the exact ID and explicit Read survive, including denial',()=>{
 for(const [text,read] of [['1',true],['true',true],['0',false],['false',false]]){
  const f=fixture(text);
  f.root.children.unshift(element(soap,'Header',[element(t,'ServerVersionInfo',[],{Version:'v'})]));
  for(const name of ['CreateAssociated','CreateContents','CreateHierarchy','Modify','Delete','ViewPrivateItems'])
   f.rights.children.unshift(leaf(t,name,read?'false':'true'));
  assert.deepEqual({...parse(f.parser,xml,id)},{id,read});
 }
 const key='~'.repeat(1024);
 assert.deepEqual({...parse(fixture('1',key).parser,xml,key)},{id:key,read:true});
});

test('every required element is direct, unique and in its own namespace',()=>{
 for(const name of ['root','body','response','list','msg','code','folders','folder','ref','cls','rights','read']){
  for(const change of ['namespace','missing','duplicate','wrapped','shadow']){
   const f=fixture(),node=f[name];
   if(change==='namespace')node.namespaceURI='urn:other';
   else if(name==='root'){
    if(change==='missing')f.doc.documentElement=null;
    else f.doc.documentElement=element(soap,'Wrapper',[node]);
   }else{
    const siblings=Object.values(f).find(p=>p.children?.includes(node)).children;
    const i=siblings.indexOf(node);
    if(change==='missing')siblings.splice(i,1);
    if(change==='duplicate')siblings.push({...node});
    if(change==='wrapped')siblings[i]=element(node.namespaceURI,'Wrapper',[node]);
    if(change==='shadow')siblings.push({...node,namespaceURI:'urn:other'});
   }
   assert.equal(parse(f.parser,xml,id),null,`${name}: ${change}`);
  }
 }
});

test('rejects faults, conflicting attributes, invalid values and mixed content',()=>{
 for(const mutate of [
  f=>f.body.children.push(element(soap,'Fault')),f=>f.folders.children.push(element(t,'Folder')),
  f=>f.folder.localName='Folder',f=>f.msg.attributes[0].value='Warning',f=>f.msg.attributes.pop(),
  f=>f.code.childNodes[0].textContent='ErrorAccessDenied',f=>f.cls.childNodes[0].textContent='IPF.Note',
  f=>f.ref.attributes.shift(),f=>f.ref.attributes[0].value=id+' ',
  f=>f.ref.attributes.push({...f.ref.attributes[0]}),
  f=>f.ref.attributes.push({namespaceURI:'urn:x',localName:'Id',value:'other'}),
  f=>f.read.attributes.push({namespaceURI:'http://www.w3.org/2001/XMLSchema-instance',localName:'nil',value:'true'}),
  f=>f.rights.children.push(leaf(t,'Modify','1'),leaf(t,'Modify','0')),
  f=>f.rights.children.push(leaf(t,'Delete','yes')),
  f=>f.read.children.push(element(t,'Other')),
  f=>f.folder.childNodes=[...f.folder.children,{nodeType:3,textContent:'unexpected'}],
  f=>f.doc.doctype={},f=>f.doc.documentElement=element('urn:error','parsererror')
 ]){
  const f=fixture();mutate(f);assert.equal(parse(f.parser,xml,id),null,String(mutate));
 }
 for(const value of ['','TRUE',' true ','01','yes','false true'])assert.equal(parse(fixture(value).parser,xml,id),null);
 assert.equal(parse(fixture().parser,xml,id.toLowerCase()),null);
});

test('invalid arguments and DTD rejected before parsing; parser failures return null',()=>{
 let calls=0;
 const parser={parseFromString(){calls++;return fixture().doc;}};
 for(const key of [null,undefined,1,Symbol(),new String(id),[id],'','a b','a\n','Я','a'.repeat(1025)])
  assert.equal(parse(parser,xml,key),null);
 for(const source of [null,new String(xml),'','  ','<!DOCTYPE a>'+xml,'<!ENTITY a "x">'+xml])
  assert.equal(parse(parser,source,id),null);
 assert.equal(parse(parser,xml,id,'extra'),null);
 assert.equal(calls,0);
 for(const bad of [null,{}, {parseFromString(){throw Error();}}, {parseFromString(){return null;}}])
  assert.equal(parse(bad,xml,id),null);
});
