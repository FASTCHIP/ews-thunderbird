'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const c=vm.createContext({URL,Intl});
for(const n of ['zones.js','core.js','meeting-wire.js','organizer-wire.js','meeting-controller.js','organizer-controller.js'])
  vm.runInContext(fs.readFileSync(`xpi/${n}`,'utf8'),c,{filename:n});

const key='owner@dept.invalid',id='meeting-1',folder='calendar-1';
const uncertain={code:'OrganizerUncertain'};
const gone={code:'ErrorItemNotFound'};
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const m=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/messages',...args);
const t=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/types',...args);
const s=(...args)=>node('http://schemas.xmlsoap.org/soap/envelope/',...args);
const ids=(...attrs)=>m('Items',[t('CancelCalendarItem',attrs.map(x=>t('ItemId',[],x)))]);
function response(...items){
  const msg=m('CreateItemResponseMessage',[m('ResponseCode',[],{},'NoError'),...items],{ResponseClass:'Success'});
  return {documentElement:s('Envelope',[s('Body',[m('CreateItemResponse',[m('ResponseMessages',[msg])])])])};
}

function fixture(ack,readback=gone){
  const item={id,folder,uid:'uid-1',ck:'ck1',org:key,mine:'Organizer',type:'Single',
    subject:'Planning',location:'Room A',start:'2030-10-25T09:00:00.000Z',end:'2030-10-25T09:30:00.000Z',
    meeting:true,sent:true,cancelled:false,recurring:false,allDay:false,complete:true,remove:true,cancelAction:true,
    att:[{role:'Required',email:'guest@dept.invalid'}]};
  const b={key,email:key,hash:'mailbox',rows:[{id,title:item.subject,a:item.start,organizer:{address:key},guests:item.att}]};
  let journal={},tokens=0;
  const writes=[],reads=[],snapshots=[];
  const host={binding:()=>b,refresh:()=>{},uuid:()=>`token-${++tokens}`,
    hash:s=>createHash('sha256').update(s).digest('hex'),readJournal:async()=>structuredClone(journal),
    saveJournal:async(_,entries)=>{journal=structuredClone(entries);snapshots.push(journal);}};
  class Controller extends c.OrganizerController {
    async io(){return {b,parser:{parseFromString:()=>ack},read:async(op,xml)=>{
      writes.push(op);
      a.equal(op,'CreateItem');
      a.match(xml,/<t:ReferenceItemId Id="meeting-1" ChangeKey="ck1"\/>/);
      a.equal(journal[alias]?.state,'pending');
      a.equal(journal[alias]?.ack,false);
      return '';
    }};}
    async owned(){return folder;}
    async orgDetail(_,itemId){
      a.equal(itemId,id);
      if(!writes.length)return structuredClone(item);
      reads.push(structuredClone(journal[alias]));
      if(readback===gone)throw gone;
      return {...item,...readback};
    }
  }
  const ctl=new Controller(host),alias=ctl.guardKey(b,id);
  const preview=async()=>ctl.orgPreview(key,id,(await ctl.orgInspect(key,id)).stamp,'cancel',{reason:''});
  return {ctl,preview,writes,reads,snapshots,pending:()=>journal[alias],entries:()=>journal,
    recover:()=>ctl.orgRecover(key,id)};
}

test('matching ACK is journalled before readback and produces one verified cancellation',async()=>{
  const h=fixture(response(ids({Id:id,ChangeKey:'ck2'})),{cancelled:true});
  const {token}=await h.preview();
  a.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false,slotStatus:'verified'});
  a.equal(h.reads.length,1);
  const {ack,slotStatus,ackId,ackCk,sig}=h.reads[0];
  a.deepEqual({ack,slotStatus,ackId,ackCk},{ack:true,slotStatus:'verified',ackId:id,ackCk:'ck2'});
  a.equal(h.pending(),undefined);
  a.equal(h.entries()[sig].verified,true);
  await a.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  a.deepEqual(h.writes,['CreateItem']);
});

test('another ItemId keeps the pending lock without readback or a follow-up write',async()=>{
  for(const [attrs,status] of [[{Id:'another',ChangeKey:'ck2'},'different-slot'],[{Id:'another'},'unverified']]){
    const h=fixture(response(ids(attrs)));
    const {token}=await h.preview(),second=await h.preview();
    a.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:false,duplicate:false,slotStatus:status});
    const pending=h.pending();
    a.equal(pending?.state,'pending');
    a.equal(pending.ack,true);
    a.equal(pending.slotStatus,status);
    a.equal(pending.ackId,'another');
    a.equal(pending.ackCk,attrs.ChangeKey);
    await a.rejects(h.recover(),uncertain);
    await a.rejects(h.ctl.confirm(second.token),uncertain);
    a.deepEqual(h.pending(),pending);
    a.deepEqual(h.reads,[]);
    a.deepEqual(h.writes,['CreateItem']);
    a.equal(h.snapshots.length,2);
  }
});

test('ACK without Items still verifies on ErrorItemNotFound',async()=>{
  const h=fixture(response());
  const {token}=await h.preview();
  a.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false,slotStatus:'unverified'});
  a.equal(h.reads.length,1);
  const record=h.reads[0];
  a.equal(record.ack,true);
  a.equal(record.slotStatus,'unverified');
  a.equal(Object.hasOwn(record,'ackId'),false);
  a.equal(Object.hasOwn(record,'ackCk'),false);
  a.equal(h.pending(),undefined);
  a.equal(h.entries()[record.sig].verified,true);
  await a.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  a.deepEqual(h.writes,['CreateItem']);
});

test('malformed and duplicated ACKs surface OrganizerUncertain and never verify',async()=>{
  const good={Id:id,ChangeKey:'ck2'};
  for(const ack of [response(ids({ChangeKey:'ck2'})),response(ids(good,good)),response(ids(good),ids(good))]){
    const h=fixture(ack);
    const {token}=await h.preview();
    await a.rejects(h.ctl.confirm(token),uncertain);
    a.equal(h.pending()?.state,'pending');
    a.equal(h.pending().ack,false);
    a.deepEqual(h.reads,[]);
    await a.rejects(h.recover(),{code:'CancelUnverifiedMissing'});
    a.deepEqual(Object.values(h.entries()),[h.pending()]);
    a.deepEqual(h.writes,['CreateItem']);
    a.equal(h.snapshots.length,1);
  }
});
