/* Разбор ответов по одному экземпляру серии (P2, строка 09).
   Продукт: xpi/meeting-wire.js (occurrenceAck, occurrenceRead, deleteAck).
   Дерево ответа строится программно, как в tests/meeting-series.test.cjs. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const ctx={URL,Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const M=ctx.MeetingWire;

const req=M.occurrenceReadRequest('probe','ck',1);
const S=/xmlns:s="([^"]+)"/.exec(req)[1], MM=/xmlns:m="([^"]+)"/.exec(req)[1], T=/xmlns:t="([^"]+)"/.exec(req)[1];
function node(local,attrs,children,text,ns){const n={namespaceURI:ns,localName:local,children:children||[],getAttribute:k=>Object.hasOwn(attrs||{},k)?String(attrs[k]):null};
  Object.defineProperty(n,'textContent',{get:()=>text!==undefined?text:n.children.map(c=>c.textContent).join('')});return n;}
const leaf=(tag,text)=>node(tag,{},[],String(text),T);
const box=e=>node('Mailbox',{},[leaf('EmailAddress',e)],undefined,T);
const att=(role,e)=>node('Attendee',{},[box(e)],undefined,T);
const group=(tag,list)=>node(tag,{},list.map(e=>att(tag,e)),undefined,T);
const keyNode=(id,ck)=>node('ItemId',{Id:id,ChangeKey:ck},[],undefined,T);
const envelope=(op,item,extra=[])=>{
  const msg=node(op+'ResponseMessage',{ResponseClass:'Success'},[node('ResponseCode',{},[],'NoError',MM),
    node('Items',{},[item],undefined,MM),...extra],undefined,MM);
  const resp=node(op+'Response',{},[node('ResponseMessages',{},[msg],undefined,MM)],undefined,MM);
  return {documentElement:node('Envelope',{},[node('Body',{},[resp],undefined,S)],undefined,S)};
};
const parser=(op,item,extra=[])=>({parseFromString:()=>envelope(op,item,extra)});
const code=f=>{try{f();}catch(e){return e.code;}return 'NO_THROW';};
function occ(over={}){
  const kids=[keyNode(over.id||'o1',over.ck===undefined?'ok1':over.ck),node('ParentFolderId',{Id:'f1'},[],undefined,T),
    leaf('CalendarItemType',over.type||'Occurrence'),leaf('UID','u1'),leaf('Subject','Планёрка'),
    leaf('Start',over.start||'2026-12-14T09:00:00Z'),leaf('End',over.end||'2026-12-14T09:30:00Z'),
    leaf('IsAllDayEvent','false'),leaf('IsCancelled','false'),leaf('IsMeeting','true'),
    node('Organizer',{},[box('a@dept.invalid')],undefined,T),group('RequiredAttendees',['b@dept.invalid'])];
  if(over.series!==undefined&&over.series!==null)kids.push(node('SeriesId',{Id:over.series},[],undefined,T));
  if(over.recurrenceId!==undefined&&over.recurrenceId!==null)kids.push(leaf('RecurrenceId',over.recurrenceId));
  return node('CalendarItem',{},kids,undefined,T);
}

test('occurrenceRead: экземпляр серии разбирается со своим SeriesId и RecurrenceId',()=>{
  const d=M.occurrenceRead(parser('GetItem',occ({series:'s1',recurrenceId:'2026-12-14T09:00:00Z'})),'');
  a.equal(d.itemType,'Occurrence');a.equal(d.seriesId,'s1');a.equal(d.recurrenceId,'2026-12-14T09:00:00Z');
  a.equal(d.start,'2026-12-14T09:00:00.000Z');a.equal(d.end,'2026-12-14T09:30:00.000Z');
  a.equal(d.uid,'u1');a.equal(d.organizer,'a@dept.invalid');a.deepEqual(JSON.parse(JSON.stringify(d.guests)),['b@dept.invalid']);
  a.equal(d.cancelled,false);a.equal(d.isMeeting,true);a.equal(d.allDay,false);
});
test('occurrenceRead: исключение принимается, мастер и одиночная запись — нет',()=>{
  const ex=M.occurrenceRead(parser('GetItem',occ({type:'Exception',series:'s1',recurrenceId:'2026-12-14T09:00:00.000Z',start:'2026-12-14T11:00:00Z',end:'2026-12-14T11:30:00Z'})),'');
  a.equal(ex.itemType,'Exception');a.equal(ex.start,'2026-12-14T11:00:00.000Z');
  for(const type of ['RecurringMaster','Single','Series'])
    a.equal(code(()=>M.occurrenceRead(parser('GetItem',occ({type,series:'s1',recurrenceId:'2026-12-14T09:00:00Z'})),'')),'InvalidResponse','тип '+type);
});
test('occurrenceRead: без SeriesId или RecurrenceId экземпляр не подтверждается',()=>{
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',occ({series:null,recurrenceId:'2026-12-14T09:00:00Z'})),'')),'InvalidResponse');
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',occ({series:'s1',recurrenceId:null})),'')),'InvalidResponse');
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',occ({series:'s1',recurrenceId:'14.12.2026'})),'')),'InvalidResponse');
});
test('occurrenceRead: пустой UID, End<=Start и битые флаги отвергаются',()=>{
  const noUid=occ({series:'s1',recurrenceId:'2026-12-14T09:00:00Z'});
  noUid.children=noUid.children.map(n=>n.localName==='UID'?leaf('UID',''):n);
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',noUid),'')),'InvalidResponse');
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',occ({series:'s1',recurrenceId:'2026-12-14T09:00:00Z',start:'2026-12-14T10:00:00Z',end:'2026-12-14T09:00:00Z'})),'')),'InvalidDate');
  const badFlag=occ({series:'s1',recurrenceId:'2026-12-14T09:00:00Z'});
  badFlag.children=badFlag.children.map(n=>n.localName==='IsCancelled'?leaf('IsCancelled','maybe'):n);
  a.equal(code(()=>M.occurrenceRead(parser('GetItem',badFlag),'')),'InvalidResponse');
});
test('occurrenceAck: UpdateItem возвращает ItemId экземпляра, не мастера',()=>{
  const item=node('CalendarItem',{},[keyNode('occ-9','ck-9')],undefined,T);
  a.deepEqual(JSON.parse(JSON.stringify(M.occurrenceAck(parser('UpdateItem',item),''))),{id:'occ-9',ck:'ck-9'});
});
test('occurrenceAck: без ChangeKey, с конфликтом или двумя элементами — отказ',()=>{
  const noCk=node('CalendarItem',{},[keyNode('occ-9','')],undefined,T);
  a.equal(code(()=>M.occurrenceAck(parser('UpdateItem',noCk),'')),'InvalidResponse');
  const conflict=node('ConflictResults',{},[leaf('Count','1')],undefined,MM);
  const item=node('CalendarItem',{},[keyNode('occ-9','ck-9')],undefined,T);
  a.equal(code(()=>M.occurrenceAck(parser('UpdateItem',item,[conflict]),'')),'InvalidResponse');
  const zero=node('ConflictResults',{},[leaf('Count','0')],undefined,MM);
  a.equal(M.occurrenceAck(parser('UpdateItem',item,[zero]),'').id,'occ-9');
});
test('deleteAck: успешный DeleteItem принимается без ItemId',()=>{
  a.equal(M.deleteAck(parser('DeleteItem',node('CalendarItem',{},[],undefined,T)),''),true);
});
const slot={seriesId:'s1',recurrenceId:'2026-12-14T09:00:00Z'};
const ackParsers=[['UpdateItem',M.occurrenceAck],['DeleteItem',M.cancelOccurrenceAck]];
const ackItem=(...fields)=>node('CalendarItem',{},[keyNode('occ-9','ck-9'),...fields],undefined,T);
const seriesId=id=>node('SeriesId',{Id:id},[],undefined,T);
test('ACK запрошенного слота возвращает неизменяемые идентификаторы сервера',()=>{
  const recurrenceId='2026-12-14T09:00:00.0000000Z';
  for(const [op,parse] of ackParsers){
    const ack=parse(parser(op,ackItem(seriesId('s1'),leaf('RecurrenceId',recurrenceId))),'',slot);
    a.equal(ack.slotStatus,'verified',op);
    a.deepEqual({...ack.identity},{id:'occ-9',ck:'ck-9',seriesId:'s1',recurrenceId});
    a.throws(()=>{ack.identity.id='other';},TypeError);
    a.throws(()=>{ack.identity={};},TypeError);
    a.throws(()=>{ack.slotStatus='different-slot';},TypeError);
  }
});
test('ACK с другим RecurrenceId или SeriesId указывает на другой слот',()=>{
  for(const [op,parse] of ackParsers){
    for(const [ser,rid] of [['s1','2026-12-14T09:00:00.0000001Z'],['s2',slot.recurrenceId]]){
      const ack=parse(parser(op,ackItem(seriesId(ser),leaf('RecurrenceId',rid))),'',slot);
      a.equal(ack.slotStatus,'different-slot',op);
      a.equal(ack.identity.recurrenceId,rid);
      a.equal(ack.identity.seriesId,ser);
    }
  }
});
test('ACK без идентификатора слота или с битым идентификатором его не подтверждает',()=>{
  for(const [op,parse] of ackParsers){
    for(const fields of [[],[seriesId('s1')],[seriesId('s1'),leaf('RecurrenceId','2026-02-30T09:00:00Z')],
      [seriesId('s1'),leaf('RecurrenceId',slot.recurrenceId),leaf('RecurrenceId',slot.recurrenceId)]]){
      const ack=parse(parser(op,ackItem(...fields)),'',slot);
      a.equal(ack.slotStatus,'unverified',op);
      a.equal(ack.identity.recurrenceId,undefined);
      a.equal(ack.identity.seriesId,fields.length?'s1':undefined);
    }
    const badSeries=parse(parser(op,ackItem(seriesId(''),leaf('RecurrenceId',slot.recurrenceId))),'',slot);
    a.equal(badSeries.slotStatus,'unverified',op);
    a.equal(badSeries.identity.seriesId,undefined);
    a.equal(badSeries.identity.recurrenceId,slot.recurrenceId);
  }
  const empty=M.cancelOccurrenceAck(parser('DeleteItem',node('CalendarItem',{},[],undefined,T)),'',slot);
  a.equal(empty.slotStatus,'unverified');a.deepEqual({...empty.identity},{});
  const onlyId=M.cancelOccurrenceAck(parser('DeleteItem',node('ItemId',{Id:'occ-9'},[],undefined,T)),'',slot);
  a.equal(onlyId.slotStatus,'unverified');a.deepEqual({...onlyId.identity},{id:'occ-9'});
});
test('Запросы на один экземпляр не содержат операций над всей серией',()=>{
  for(const x of [M.occurrenceReadRequest('m1','ck',3),M.occurrenceChange('m1','ck',3,{start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'},'SendToAllAndSaveCopy'),M.cancelOccurrence('m1','ck',3,'SendToNone')])
    a.doesNotMatch(x,/RecurringMasterId="[^"]*"[^>]*\/(?!>)/);
  const ch=M.occurrenceChange('m1','ck',3,{start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'},'SendToAllAndSaveCopy');
  a.match(ch,/InstanceIndex="3"/);a.match(ch,/SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"/);
  a.match(ch,/ConflictResolution="NeverOverwrite"/);
  a.doesNotMatch(ch,/AlwaysOverwrite/);
});

test('Запросы изменения и отмены экземпляра совпадают побайтно с исходным XML',()=>{
  const head='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
  const tail='</s:Body></s:Envelope>';
  const item='<t:OccurrenceItemId RecurringMasterId="m1" ChangeKey="ck" InstanceIndex="3"/>';
  const change={start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'};
  a.equal(M.occurrenceChange('m1','ck',3,change,'SendToAllAndSaveCopy'),head+
    '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"><m:ItemChanges><t:ItemChange>'+item+
    '<t:Updates><t:SetItemField><t:FieldURI FieldURI="calendar:Start"/><t:CalendarItem><t:Start>2026-12-14T10:00:00.000Z</t:Start></t:CalendarItem></t:SetItemField>'+
    '<t:SetItemField><t:FieldURI FieldURI="calendar:End"/><t:CalendarItem><t:End>2026-12-14T10:30:00.000Z</t:End></t:CalendarItem></t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>'+tail);
  a.equal(M.cancelOccurrence('m1','ck',3,'SendToNone'),head+
    '<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone"><m:ItemIds>'+item+'</m:ItemIds></m:DeleteItem>'+tail);
});