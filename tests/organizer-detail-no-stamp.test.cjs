'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const owner='owner@dept.invalid',guest='guest@dept.invalid',id='meeting-1',folder='calendar-1',uid='uid-1';
const mark='a'.repeat(64),subject='Встреча',location='Переговорная';
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,
  getAttribute(k){return attrs[k]??null;},hasAttribute(k){return Object.hasOwn(attrs,k);},
  setAttribute(k,v){attrs[k]=v;},removeAttribute(k){delete attrs[k];},
});
const m=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/messages',...args);
const t=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/types',...args);
const s=(...args)=>node('http://schemas.xmlsoap.org/soap/envelope/',...args);
const field=(name,value)=>t(name,[],{},value);
const mailbox=email=>t('Mailbox',[field('EmailAddress',email)]);
function response(op,content){
  const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
  return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(ck,replyId=id){
  const env=vm.createContext({URL,Intl});
  for(const name of ['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller'])
    vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:`${name}.js`});
  const item=t('CalendarItem',[
    t('ItemId',[],ck===undefined?{Id:replyId}:{Id:replyId,ChangeKey:ck}),t('ParentFolderId',[],{Id:folder}),
    field('UID',uid),field('Subject',subject),field('Location',location),field('Start',start),field('End',end),
    field('IsMeeting','true'),field('MeetingRequestWasSent','true'),field('IsCancelled','false'),
    field('IsRecurring','false'),field('IsAllDayEvent','false'),field('MyResponseType','Organizer'),field('CalendarItemType','Single'),
    t('Organizer',[mailbox(owner)]),t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),
    t('EffectiveRights',[field('Modify','true'),field('Delete','true')]),t('ResponseObjects',[t('CancelCalendarItem')]),
    t('ExtendedProperty',[t('ExtendedFieldURI',[],{
      PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String',
    }),field('Value',mark)]),
  ]);
  const replies={GetItem:response('GetItem',m('Items',[item])),
    GetFolder:response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]))};
  // Та же ссылка на узел, которую получают все разборы документа.
  const identity=env.Ews.one(item,env.Ews.t,'ItemId'),mutations=[],observed=[];
  const {getAttribute,setAttribute,removeAttribute}=identity;
  identity.getAttribute=function(name){
    const value=getAttribute.call(this,name);
    if(name==='ChangeKey')observed.push(value);
    return value;
  };
  identity.setAttribute=function(name,value){mutations.push(['set',name,value]);setAttribute.call(this,name,value);};
  identity.removeAttribute=function(name){mutations.push(['remove',name]);removeAttribute.call(this,name);};
  const calls=[],saves=[],refreshes=[],entries={};
  const b={key:owner,email:owner,hash:'test-mailbox',ready:true,c:{getProperty:()=>false}};
  const ctl=new env.OrganizerController({
    binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
    credentials:async()=>null,parser:()=>({parseFromString:op=>replies[op]}),
    hash:value=>createHash('sha256').update(value).digest('hex'),
    readJournal:async()=>structuredClone(entries),saveJournal:async(_,next)=>saves.push(next),
    refresh:key=>refreshes.push(key),
    async call(_box,_auth,op){calls.push(op);assert.ok(Object.hasOwn(replies,op),`Неожиданный SOAP: ${op}`);return op;},
  });
  const before={subject,location,start,end,att:[{role:'Required',email:guest}]};
  const alias=ctl.guardKey(b,id),record=entries[alias]={state:'pending',orgOp:'change',item:id,at:1,ack:true,sig:mark,
    anchor:ctl.anchor(b,{id,folder,uid,org:owner}),expected:ctl.effect(before,before),
    oldEffect:ctl.effect(before,{...before,location:''}),
  };
  return {ctl,identity,mutations,observed,calls,saves,refreshes,record};
}

test('нет ChangeKey: возвращается пустая строка, узел XML не изменяется даже временно',async()=>{
  const h=fixture(),ctx=await h.ctl.io(owner);
  assert.equal((await h.ctl.orgDetail(ctx,id)).ck,'');
  assert.equal(h.identity.hasAttribute('ChangeKey'),false);
  assert.equal(h.identity.getAttribute('ChangeKey'),null);
  assert.deepEqual(h.mutations,[],'разбор не должен записывать или удалять атрибуты XML');
});

test('повторный разбор того же XML не читает синтетический ChangeKey',async()=>{
  const h=fixture(),ctx=await h.ctl.io(owner);
  for(let i=0;i<2;i++){
    assert.equal((await h.ctl.orgDetail(ctx,id)).ck,'');
    assert.equal(h.identity.hasAttribute('ChangeKey'),false);
    assert.equal(h.identity.getAttribute('ChangeKey'),null);
  }
  assert.ok(h.observed.every(value=>value===null),`прочитан ChangeKey из XML: ${JSON.stringify(h.observed)}`);
  assert.deepEqual(h.calls,['GetItem','GetItem']);
});

test('настоящий ChangeKey сохраняется без преобразований в результате и XML',async()=>{
  const ck='  AaZz09+/=é  ',h=fixture(ck),ctx=await h.ctl.io(owner),d=await h.ctl.orgDetail(ctx,id);
  assert.equal(d.ck,ck);
  assert.equal(h.identity.getAttribute('ChangeKey'),ck);
  assert.deepEqual(h.mutations,[]);
  assert.deepEqual({...h.ctl.permissions(d)},{change:true,cancel:true});
  assert.equal(await h.ctl.orgProof(ctx,h.record,folder),true);
});

test('без ChangeKey нельзя редактировать, подтвердить или снять блокировку',async()=>{
  const h=fixture(),ctx=await h.ctl.io(owner),d=await h.ctl.orgDetail(ctx,id);
  assert.deepEqual({...h.ctl.permissions(d)},{change:false,cancel:false});
  assert.equal(await h.ctl.orgProof(ctx,h.record,folder),null);
  assert.deepEqual({...await h.ctl.orgRecover(owner,id)},{verified:false,missingChangeKey:true});
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.refreshes,[]);
  assert.deepEqual(h.calls,['GetItem','GetItem','GetFolder','GetFolder','GetItem']);
});

test('в ответе без ChangeKey несовпадение Id по-прежнему отклоняется',async()=>{
  const {ctl}=fixture(undefined,'other-meeting'),ctx=await ctl.io(owner);
  await assert.rejects(ctl.orgDetail(ctx,id),{code:'InvalidResponse'});
});

test('непустой некорректный ChangeKey по-прежнему отклоняется',async()=>{
  const {ctl}=fixture('bad\tkey'),ctx=await ctl.io(owner);
  await assert.rejects(ctl.orgDetail(ctx,id),{code:'InvalidId'});
});
