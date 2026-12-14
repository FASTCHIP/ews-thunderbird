'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const c=vm.createContext({URL,Intl});
for(const n of ['zones.js','core.js','meeting-wire.js','organizer-wire.js','meeting-controller.js','organizer-controller.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),c,{filename:n});

const key='owner@dept.invalid',id='meeting-1',folder='calendar-1';
const old={subject:'Planning',location:'Room A',start:'2030-10-25T09:00:00.000Z',end:'2030-10-25T09:30:00.000Z'};
const draft={...old,subject:'Updated planning',location:'Room B'};
const uncertain={code:'OrganizerUncertain'};

function updateAck(ck){
  const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
  const m=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/messages',...args);
  const t=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/types',...args);
  const s=(...args)=>node('http://schemas.xmlsoap.org/soap/envelope/',...args);
  const items=m('Items',[t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:ck})])]);
  const response=m('UpdateItemResponseMessage',[m('ResponseCode',[],{},'NoError'),items],{ResponseClass:'Success'});
  return {documentElement:s('Envelope',[s('Body',[m('UpdateItemResponse',[m('ResponseMessages',[response])])])])};
}

function fixture(){
  const item={...old,id,folder,uid:'uid-1',ck:'ck1',org:key,mine:'Organizer',type:'Single',
    meeting:true,sent:true,cancelled:false,recurring:false,allDay:false,complete:true,modify:true,mark:'',
    att:[{role:'Required',email:'guest@dept.invalid'}]};
  const b={key,email:key,hash:'mailbox',rows:[{id,title:item.subject,a:item.start,organizer:{address:key},guests:item.att}]};
  let journal={},tokens=0,attempts=0,ack;
  const writes=[],reads=[],readbacks=[];
  const host={binding:()=>b,refresh:()=>{},uuid:()=>`token-${++tokens}`,
    hash:s=>createHash('sha256').update(s).digest('hex'),
    readJournal:async()=>structuredClone(journal),saveJournal:async(_,entries)=>{journal=structuredClone(entries);}};
  class Controller extends c.OrganizerController {
    async io(){return {b,parser:{parseFromString:()=>ack},read:async(op,xml)=>{
      if(op==='GetItem'){
        reads.push(op);
        const state=readbacks.length?readbacks.shift():item;
        if(state instanceof Error)throw state;
        return structuredClone(state);
      }
      writes.push(op);
      a.equal(op,'UpdateItem');
      if(++attempts===1)throw new Error('Response lost before the update arrived');
      const mark=/<t:Value>([0-9a-f]{64})<\/t:Value>/.exec(xml)?.[1];
      a.ok(mark);
      Object.assign(item,draft,{ck:'ck2',mark});
      ack=updateAck(item.ck);
      return '';
    }};}
    async owned(){return folder;}
    async orgDetail(ctx,itemId){a.equal(itemId,id);return ctx.read('GetItem');}
  }
  const ctl=new Controller(host),alias=ctl.guardKey(b,id);
  const preview=async()=>ctl.orgPreview(key,id,(await ctl.orgInspect(key,id)).stamp,'change',draft);
  const submit=async()=>ctl.confirm((await preview()).token);
  return {item,ctl,writes,reads,readbacks,preview,submit,recover:()=>ctl.orgRecover(key,id),
    pending:()=>journal[alias],entries:()=>journal};
}

async function loseResponse(h){
  await a.rejects(h.submit(),uncertain);
  a.equal(h.writes.length,1);
  a.equal(h.pending()?.state,'pending');
  h.writes.length=0;
  h.reads.length=0;
}

test('unchanged readable meeting clears only the pending lock and offers a retry without writing',async()=>{
  const h=fixture();
  await loseResponse(h);
  const record=h.pending();
  a.deepEqual({...await h.recover()},{applied:false,retry:true});
  a.equal(record.oldEffect,h.ctl.effect(h.item,h.item));
  a.notEqual(record.oldEffect,record.expected);
  a.equal(h.reads.length,2);
  a.deepEqual(h.writes,[]);
  a.deepEqual(h.entries(),{});
});

test('partial, different, inactive or unreadable state keeps the lock without writing',async()=>{
  for(const [label,patch] of [
    ['partial',{subject:draft.subject}],['roster',{att:[{role:'Optional',email:'guest@dept.invalid'}]}],
    ['item ID',{id:'other'}],['folder',{folder:'other'}],['UID',{uid:'other'}],['organizer',{org:'other@dept.invalid'}],
    ['organizer response',{mine:'Accept'}],['cancelled',{cancelled:true}],['not a meeting',{meeting:false}],
    ['not sent',{sent:false}],['recurring',{recurring:true}],['series',{type:'RecurringMaster'}],
    ['incomplete roster',{complete:false}],['unreadable',null],
  ]){
    const h=fixture();
    await loseResponse(h);
    const pending=structuredClone(h.pending());
    if(patch)Object.assign(h.item,patch);
    else h.readbacks.push(h.item,new Error('Item unavailable'));
    await a.rejects(h.recover(),uncertain,label);
    a.deepEqual(h.pending(),pending,label);
    a.equal(h.reads.length,2,label);
    a.deepEqual(h.writes,[],label);
  }
});

test('legacy record without oldEffect remains uncertain unless the existing proof succeeds',async()=>{
  const h=fixture();
  await loseResponse(h);
  delete h.pending().oldEffect;
  const pending=structuredClone(h.pending());
  await a.rejects(h.recover(),uncertain);
  a.equal(h.reads.length,1);
  a.deepEqual(h.pending(),pending);
  Object.assign(h.item,draft,{mark:pending.sig});
  a.deepEqual({...await h.recover()},{verified:true,kind:'change'});
  a.equal(h.reads.length,2);
  a.equal(h.pending(),undefined);
  a.equal(h.entries()[pending.sig].state,'sent');
  a.deepEqual(h.writes,[]);
});

test('after recovery a fresh preview and confirmation sends exactly one update',async()=>{
  const h=fixture();
  await loseResponse(h);
  a.equal((await h.recover()).retry,true);
  const v=await h.preview();
  a.deepEqual(h.writes,[]);
  // The fake transport loses only the first update, including across the retry.
  a.deepEqual({...await h.ctl.confirm(v.token)},{accepted:true,verified:true,duplicate:false});
  a.deepEqual(h.writes,['UpdateItem']);
  a.equal(h.pending(),undefined);
  await a.rejects(h.ctl.confirm(v.token),{code:'PreviewExpired'});
  a.deepEqual(h.writes,['UpdateItem']);
});
