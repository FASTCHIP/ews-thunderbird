'use strict';

// The caller supplies the authorized folder and the requested window, even for zero rows.
var SharedCalendarResponse=(()=>{
 const soap='http://schemas.xmlsoap.org/soap/envelope/';
 const m='http://schemas.microsoft.com/exchange/services/2006/messages';
 const t='http://schemas.microsoft.com/exchange/services/2006/types';
 const xsi='http://www.w3.org/2001/XMLSchema-instance';
 const keys=['Id','ResponseClass','TotalItemsInView','IncludesLastItemInRange'];
 const validId=value=>typeof value==='string'&&/^[!-~]{1,1024}$/.test(value);
 function invalid(){throw Error('InvalidResponse');}
 function check(node,ns,name){
  if(node.namespaceURI!==ns||node.localName!==name)invalid();
  const nil=node.getAttributeNS?.(xsi,'nil')??node.getAttribute?.('xsi:nil');
  if(nil!=null&&nil!=='false'&&nil!=='0')invalid();
  const seen=new Set();
  for(const a of Array.from(node.attributes||[])){
   if(a.namespaceURI==='http://www.w3.org/2000/xmlns/')continue;
   if(a.localName==='nil'&&!['false','0'].includes(a.value))invalid();
   if(keys.includes(a.localName)){
    if(a.namespaceURI||seen.has(a.localName))invalid();
    seen.add(a.localName);
   }
  }
 }
 function children(node){
  for(const child of Array.from(node.childNodes||[]))
   if((child.nodeType===3||child.nodeType===4)&&/[^ \t\r\n]/.test(child.textContent))invalid();
  if(!node.children.length&&node.textContent?.trim())invalid();
  return Array.from(node.children);
 }
 function fields(node,ns,required,optional=[]){
  const result=Object.create(null);
  for(const child of children(node)){
   const name=child.localName;
   if(result[name]||(!required.includes(name)&&!optional.includes(name)))invalid();
   check(child,ns,name);
   result[name]=child;
  }
  for(const name of required)if(!result[name])invalid();
  return result;
 }
 function single(node,ns,name){return fields(node,ns,[name])[name];}
 function text(node){
  if(node.children.length||typeof node.textContent!=='string')invalid();
  return node.textContent;
 }
 function utc(node){
  // Extra Exchange fractional digits must be zero; never round an endpoint.
  const match=/^((?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3})0{0,4})?Z$/.exec(text(node));
  if(!match)invalid();
  const stamp=match[1]+'.'+(match[2]||'').padEnd(3,'0')+'Z';
  if(new Date(stamp).toISOString()!==stamp)invalid();
  return stamp;
 }
 function interval(row,id,from,to,seen){
  check(row,t,'CalendarItem');
  const {ItemId,ParentFolderId,Start,End,IsCancelled,LegacyFreeBusyStatus}=fields(row,t,
   ['ItemId','ParentFolderId','Start','End','IsCancelled','LegacyFreeBusyStatus']);
  fields(ItemId,t,[]);fields(ParentFolderId,t,[]);
  const key=ItemId.getAttribute('Id');
  if(!validId(key)||seen.has(key)||ParentFolderId.getAttribute('Id')!==id||
     !['false','0'].includes(text(IsCancelled))||!['Busy','Tentative','OOF'].includes(text(LegacyFreeBusyStatus)))invalid();
  seen.add(key);
  const start=utc(Start),end=utc(End);
  if(start>=end||end<=from||start>=to)invalid();
  return {start,end};
 }
 function parse(parser,xml,id,first,last){
  if(arguments.length!==5||!validId(id)||typeof xml!=='string'||xml.length>8*1024*1024||
     !xml.trim()||/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))return null;
  try{
   const bounds=SharedRange.periodBounds(first,last);
   if(!bounds)return null;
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
   const response=single(Body,m,'FindItemResponse');
   const messages=single(response,m,'ResponseMessages');
   const message=single(messages,m,'FindItemResponseMessage');
   const {ResponseCode,RootFolder}=fields(message,m,['ResponseCode','RootFolder']);
   if(message.getAttribute('ResponseClass')!=='Success'||text(ResponseCode)!=='NoError')return null;
   const count=RootFolder.getAttribute('TotalItemsInView');
   if(!['true','1'].includes(RootFolder.getAttribute('IncludesLastItemInRange'))||
      typeof count!=='string'||!/^(0|[1-9]\d{0,2}|1000)$/.test(count))return null;
   const rows=children(single(RootFolder,t,'Items'));
   if(rows.length!==Number(count))return null;
   const seen=new Set();
   return rows.map(row=>interval(row,id,bounds[0],bounds[1],seen));
  }catch{return null;}
 }
 return Object.freeze({parse});
})();
