'use strict';

// The B1 response binds Read to a folder ID, not to an owner or mailbox.
var SharedFolderResponse=(()=>{
 const soap='http://schemas.xmlsoap.org/soap/envelope/';
 const m='http://schemas.microsoft.com/exchange/services/2006/messages';
 const t='http://schemas.microsoft.com/exchange/services/2006/types';
 const otherRights=['CreateAssociated','CreateContents','CreateHierarchy','Delete','Modify','ViewPrivateItems'];
 function invalid(){throw new Error('InvalidResponse');}

 function check(node,ns,name){
  if(node.namespaceURI!==ns||node.localName!==name)invalid();
  const nil=node.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil')??node.getAttribute?.('xsi:nil');
  if(nil&&!['false','0'].includes(nil))invalid();
  const seen=new Set();
  for(const a of Array.from(node.attributes||[])){
   if(a.namespaceURI==='http://www.w3.org/2000/xmlns/')continue;
   if(a.localName==='nil'&&!['false','0'].includes(a.value))invalid();
   if(['Id','ResponseClass'].includes(a.localName)){
    if(a.namespaceURI||seen.has(a.localName))invalid();
    seen.add(a.localName);
   }
  }
 }

 // Count all direct children, including foreign siblings and duplicate names.
 function fields(node,ns,required,optional=[]){
  const result=Object.create(null);
  for(const child of Array.from(node.children)){
   const name=child.localName;
   if(result[name]||(!required.includes(name)&&!optional.includes(name)))invalid();
   check(child,ns,name);
   result[name]=child;
  }
  for(const name of required)if(!result[name])invalid();
  for(const child of Array.from(node.childNodes||[])){
   if((child.nodeType===3||child.nodeType===4)&&child.textContent.trim())invalid();
  }
  if(!node.children.length&&node.textContent?.trim())invalid();
  return result;
 }
 function single(node,ns,name){return fields(node,ns,[name])[name];}
 function text(node){
  if(node.children.length||typeof node.textContent!=='string')invalid();
  return node.textContent;
 }
 function parse(parser,xml,id){
  if(arguments.length!==3||typeof id!=='string'||!/^[\x21-\x7e]{1,1024}$/.test(id))return null;
  if(typeof xml!=='string'||xml.length>8*1024*1024||!xml.trim()||/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))return null;
  try{
   const doc=parser.parseFromString(xml,'application/xml');
   if(doc.doctype)return null;
   const root=doc.documentElement;
   check(root,soap,'Envelope');
   const {Header,Body}=fields(root,soap,['Body'],['Header']);
   if(Header){
    if(root.children[0]!==Header)return null;
    const {ServerVersionInfo}=fields(Header,t,[],['ServerVersionInfo']);
    if(ServerVersionInfo)fields(ServerVersionInfo,t,[]);
   }
   const response=single(Body,m,'GetFolderResponse');
   const messages=single(response,m,'ResponseMessages');
   const message=single(messages,m,'GetFolderResponseMessage');
   const {ResponseCode,Folders}=fields(message,m,['ResponseCode','Folders']);
   if(message.getAttribute('ResponseClass')!=='Success'||text(ResponseCode)!=='NoError')return null;
   const folder=single(Folders,t,'CalendarFolder');
   const {FolderId,FolderClass,EffectiveRights}=fields(folder,t,['FolderId','FolderClass','EffectiveRights']);
   fields(FolderId,t,[]);
   if(FolderId.getAttribute('Id')!==id||text(FolderClass)!=='IPF.Appointment')return null;
   const flags=fields(EffectiveRights,t,['Read'],otherRights);
   for(const flag of Object.values(flags))if(!['true','false','1','0'].includes(text(flag)))return null;
   const value=text(flags.Read);
   return {id,read:value==='true'||value==='1'};
  }catch{return null;}
 }
 return Object.freeze({parse});
})();
