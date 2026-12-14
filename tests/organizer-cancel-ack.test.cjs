'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({URL,Intl});
for(const file of ['core.js','organizer-wire.js'])vm.runInContext(fs.readFileSync('xpi/'+file,'utf8'),ctx,{filename:file});
const O=ctx.OrganizerWire;
const S='http://schemas.xmlsoap.org/soap/envelope/';
const M='http://schemas.microsoft.com/exchange/services/2006/messages';
const T='http://schemas.microsoft.com/exchange/services/2006/types';
const expected={id:'calendar-id',ck:'old-key'};
const node=(namespaceURI,localName,children=[],attrs={},textContent=children.map(n=>n.textContent).join(''))=>
  ({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const items=(...children)=>node(M,'Items',children);
const cancel=(...children)=>node(T,'CancelCalendarItem',children);
const itemId=(id,ck)=>node(T,'ItemId',[],{Id:id,ChangeKey:ck});
const matching=items(cancel(itemId(expected.id,'new-key')));
const different=items(cancel(itemId('another-id','new-key')));
const noIdentity=[[],[items()],[items(cancel())]];
const malformed=[
  [matching,matching],
  [items(cancel(),cancel())],
  [items(node(T,'CalendarItem'))],
  [items(cancel(itemId(expected.id,'key'),itemId(expected.id,'key')))],
  [items(cancel(itemId(undefined,'key')))],
  [items(cancel(itemId('','key')))],
  [items(cancel(itemId(expected.id,'')))],
  [items(cancel(node(T,'ItemId',[node(T,'Unexpected')],{Id:expected.id})))],
  [items(cancel(node(M,'ItemId',[],{Id:expected.id})))],
  [node(M,'Items',[],{},'not an item')],
];
function response(...fields){
  const msg=node(M,'CreateItemResponseMessage',[node(M,'ResponseCode',[],{},'NoError'),...fields],{ResponseClass:'Success'});
  const root=node(S,'Envelope',[node(S,'Body',[node(M,'CreateItemResponse',[node(M,'ResponseMessages',[msg])])])]);
  return {parseFromString:()=>({documentElement:root})};
}
const parse=(...fields)=>O.cancelAck(response(...fields),'',expected);

test('cancellation ACK verifies the expected ID and reports the returned change key',()=>{
  const ack=parse(matching);
  a.deepEqual({...ack.identity},{id:expected.id,ck:'new-key'});
  a.equal(ack.slotStatus,'verified');
});
test('cancellation ACK identifies a different item without verifying it',()=>{
  const ack=parse(different);
  a.deepEqual({...ack.identity},{id:'another-id',ck:'new-key'});
  a.equal(ack.slotStatus,'different-slot');
});
test('cancellation ACK leaves omitted identity data unverified without substituting request data',()=>{
  for(const fields of noIdentity){
    const ack=parse(...fields);
    a.deepEqual({...ack.identity},{});
    a.equal(ack.slotStatus,'unverified');
  }
  const ack=parse(items(cancel(itemId(expected.id))));
  a.deepEqual({...ack.identity},{id:expected.id});
  a.equal(ack.slotStatus,'unverified');
});
test('cancellation ACK rejects malformed or duplicated items with InvalidResponse',()=>{
  for(const fields of malformed)a.throws(()=>parse(...fields),{code:'InvalidResponse'});
});
test('legacy cancellation ACK still returns true for the same successful response envelopes',()=>{
  for(const fields of [[matching],[different],...noIdentity,[items(cancel(itemId(expected.id)))],...malformed])
    a.equal(O.ack(response(...fields),'','cancel',expected.id),true);
});
