'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope=Object.create(null);
for(const name of ['range','calendar-response'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
assert.deepEqual(Reflect.ownKeys(scope),['SharedRange','SharedCalendarResponse']);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarResponse),['parse']);
const {parse}=scope.SharedCalendarResponse;
const s='http://schemas.xmlsoap.org/soap/envelope/';
const m='http://schemas.microsoft.com/exchange/services/2006/messages';
const t='http://schemas.microsoft.com/exchange/services/2006/types';
const xml='<fixture/>',id='Cal+/=',day='2024-02-29';
const from=day+'T00:00:00Z',to='2024-03-01T00:00:00Z';
function el(namespaceURI,localName,children=[],attrs={}){
 const attributes=Object.entries(attrs).map(([localName,value])=>({namespaceURI:null,localName,value}));
 return {nodeType:1,namespaceURI,localName,children,childNodes:children,attributes,
  getAttribute(key){return attributes.find(a=>!a.namespaceURI&&a.localName===key)?.value??null;},
  get textContent(){return this.childNodes.map(n=>n.textContent).join('');}};
}
function leaf(name,textContent,ns=t){
 return Object.assign(el(ns,name),{childNodes:[{nodeType:3,textContent}]});
}
function row(i){
 return el(t,'CalendarItem',[el(t,'ItemId',[],{Id:'key'+i,ChangeKey:'ck'}),el(t,'ParentFolderId',[],{Id:id}),
  leaf('Start',from),leaf('End',to),leaf('IsCancelled','false'),leaf('LegacyFreeBusyStatus','Busy')]);
}
function fixture(n=1){
 const items=el(t,'Items',Array.from({length:n},(_,i)=>row(i)));
 const folder=el(m,'RootFolder',[items],{IncludesLastItemInRange:'true',TotalItemsInView:String(n)});
 const code=leaf('ResponseCode','NoError',m),msg=el(m,'FindItemResponseMessage',[code,folder],{ResponseClass:'Success'});
 const list=el(m,'ResponseMessages',[msg]),response=el(m,'FindItemResponse',[list]);
 const body=el(s,'Body',[response]),root=el(s,'Envelope',[body]),doc={documentElement:root};
 const parser={parseFromString(source,type){assert.equal(source,xml);assert.equal(type,'application/xml');return doc;}};
 const item=items.children[0],[key,parent,start,end,cancel,status]=item?.children||[];
 return {doc,parser,root,body,response,list,msg,code,folder,items,item,key,parent,start,end,cancel,status};
}
const run=f=>parse(f.parser,xml,id,day,day);
const set=(node,value)=>node.childNodes[0].textContent=value;

test('only canonical endpoints; preserve overlaps and unclipped bounds',()=>{
 const f=fixture(3);
 f.root.children.unshift(el(s,'Header',[el(t,'ServerVersionInfo',[],{Version:'v'})]));
 f.folder.attributes[0].value='1';
 set(f.cancel,'0');set(f.status,'OOF');set(f.items.children[1].children[5],'Tentative');
 set(f.start,'2024-02-28T23:59:59.9990000Z');set(f.end,'2024-03-01T00:00:00.1Z');
 const full={start:day+'T00:00:00.000Z',end:'2024-03-01T00:00:00.000Z'};
 const result=run(f);
 for(const pair of result)assert.deepEqual(Reflect.ownKeys(pair).sort(),['end','start']);
 assert.deepEqual(structuredClone(result),[{start:'2024-02-28T23:59:59.999Z',end:'2024-03-01T00:00:00.100Z'},full,full]);
});
test('explicit complete zero and exact count up to 1000',()=>{
 assert.deepEqual(structuredClone(run(fixture(0))),[]);
 assert.equal(run(fixture(1000)).length,1000);
 assert.equal(run(fixture(1001)),null);
 for(const n of [0,1])for(const value of ['',null,'01','+1','1 ','1.0',1,String(1-n)]){
  const f=fixture(n);f.folder.attributes[1].value=value;assert.equal(run(f),null);
 }
 const f=fixture(0);f.folder.children.pop();assert.equal(run(f),null);
});
test('reject missing, foreign, duplicate, wrapped or nil nodes throughout',()=>{
 for(const name of Object.keys(fixture()).slice(2))for(const change of ['foreign','nil','missing','duplicate','wrapper']){
  const f=fixture(),node=f[name];
  if(change==='foreign')node.namespaceURI='urn:other';
  else if(change==='nil')node.attributes.push({namespaceURI:'http://www.w3.org/2001/XMLSchema-instance',localName:'nil',value:'1'});
  else if(node===f.root)f.doc.documentElement=null;
  else{
   const siblings=Object.values(f).find(p=>p.children?.includes(node)).children;
   if(change==='duplicate')siblings.push(node);
   else siblings.splice(siblings.indexOf(node),1,...(change==='missing'?[]:[el(t,'Wrapper',[node])]));
  }
  assert.equal(run(f),null,name+': '+change);
 }
});
test('no partial success, ambiguous attributes, mixed or private data',()=>{
 for(const mutate of [f=>f.doc.doctype={},f=>f.body.children.push(el(s,'Fault')),
  f=>f.msg.attributes[0].value='Warning',f=>set(f.code,'ErrorAccessDenied'),
  f=>f.folder.attributes[0].value='false',f=>f.folder.attributes.shift(),
  f=>f.folder.attributes.push({...f.folder.attributes[1],namespaceURI:'urn:x'}),
  f=>f.key.attributes.push({...f.key.attributes[0]}),f=>f.key.children.push(el(t,'Other')),
  f=>f.item.children.push(leaf('Subject','private')),f=>f.start.children.push(el(t,'Other')),
  f=>f.items.childNodes=[...f.items.children,{nodeType:4,textContent:'x'}],
  f=>f.parent.childNodes=[{nodeType:3,textContent:'x'}],
  f=>f.items.children[1].children[0].attributes[0].value='key0',
  f=>f.items.children[1].children[1].attributes[0].value=id.toLowerCase()]){
  const f=fixture(2);mutate(f);assert.equal(run(f),null,String(mutate));
 }
 for(const value of ['','a b','Я','x'.repeat(1025)]){
  const f=fixture();f.key.attributes[0].value=value;assert.equal(run(f),null);
 }
 for(const [name,values] of [['cancel',['true','1','False',' 0']],['status',['Free','NoData','WorkingElsewhere','busy']]])
  for(const value of values){const f=fixture();set(f[name],value);assert.equal(run(f),null);}
});
test('strict UTC and half-open intersection',()=>{
 for(const value of ['2024-02-30T00:00:00Z','2024-02-28T24:00:00Z','0000-01-01T00:00:00Z',
  from.slice(0,-1),from.replace('Z','+00:00'),from.replace('Z','.0000001Z'),from+' ',to]){
  const f=fixture();set(f.start,value);set(f.end,'2024-03-02T00:00:00Z');assert.equal(run(f),null,value);
 }
 for(const [a,b] of [['2024-02-28T00:00:00Z',from],[from,from],[to,from],[from,to.replace('Z','.1234Z')]]){
  const f=fixture();set(f.start,a);set(f.end,b);assert.equal(run(f),null);
 }
});
test('reject bad context and DTD before parsing, contain parser failures',()=>{
 let calls=0;
 const parser={parseFromString(){calls++;return fixture(0).doc;}};
 for(const source of ['',null,'<!DOCTYPE x>','<!ENTITY x "a">','x'.repeat(8*1024*1024+1)])
  assert.equal(parse(parser,source,id,day,day),null);
 for(const args of [[id,day],[id,day,day,0],[' ',day,day],[new String(id),day,day],[id,'2024-02-30',day],
  [id,'2024-01-01',day],[id,day,'2024-02-28'],[id,day,'9999-12-31']])assert.equal(parse(parser,xml,...args),null);
 assert.equal(calls,0);
 assert.equal(run({parser:{parseFromString(){throw Error();}}}),null);
 assert.deepEqual(structuredClone(parse(parser,xml,'~'.repeat(1024),'2024-01-01','2024-01-31')),[]);
});
