'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {MeetingWire:W,Ews:{wrap,soap,m,t}}=ctx;
const update=W.personalBusyUpdate;
const statuses=['Free','Tentative','Busy','OOF'];
const id=`Id&<>"'📌`,ck=`Key&<>"'+/=`;
const nonStrings=[undefined,null,0,false,['Busy'],new String('Busy'),Symbol(),{toString(){assert.fail('Вызван toString');}}];

test('Личное событие: только занятость, без рассылки, с экранированием обоих ключей',()=>{
  for(const busy of statuses){
    assert.equal(update(id,ck,busy),wrap(
      '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
      '<m:ItemChanges><t:ItemChange><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/>'+
      '<t:Updates><t:SetItemField><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
      `<t:CalendarItem><t:LegacyFreeBusyStatus>${busy}</t:LegacyFreeBusyStatus></t:CalendarItem>`+
      '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>'));
  }
});

test('Ровно три аргумента, статус без приведения типа и нормализации',()=>{
  for(const args of [[],[id],[id,ck],[id,ck,'Free',undefined],[id,ck,'Busy','SendToAll']]){
    assert.throws(()=>update(...args),{code:'InvalidDraft'});
  }
  for(const value of [...nonStrings,'',' ','busy','OOF\n',' Free','Tentative ','Busy\0','WorkingElsewhere','NoData','<Busy/>']){
    assert.throws(()=>update(id,ck,value),{code:'InvalidBusy'});
  }
});

test('Id и ChangeKey — непустые строковые токены до 4096 единиц UTF-16',()=>{
  const max='a'.repeat(4096);
  assert.ok(update(max,max,'Free').includes(`<t:ItemId Id="${max}" ChangeKey="${max}"/>`));
  for(const v of [...nonStrings,'','a b','a\u00a0','\tx','x\0','x\x7f','x\x85','\ufffe','\uffff','\ud800','\udfff',max+'a']){
    assert.throws(()=>update(v,ck,'Busy'),{code:'InvalidId'});
    assert.throws(()=>update(id,v,'Busy'),{code:'InvalidId'});
  }
});

const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
  getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
const status=value=>n('LegacyFreeBusyStatus',value);
function read(...fields){
  const item=n('CalendarItem',[n('ItemId',[],{Id:'i',ChangeKey:'c'}),n('ParentFolderId',[],{Id:'f'}),n('Subject','Тема'),
    n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),
    n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),n('IsRecurring','false'),
    n('Organizer',[n('Mailbox',[n('EmailAddress','a@example.invalid'),n('RoutingType','SMTP')])]),
    n('EffectiveRights',[n('Read','true'),n('Modify','true')]),...fields]);
  const msg=n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),n('Items',[item],{},m)],{ResponseClass:'Success'},m);
  const response=n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m);
  const documentElement=n('Envelope',[n('Body',[response],{},soap)],{},soap);
  return W.personalModifyRead({parseFromString:()=>({documentElement})},'<synthetic/>');
}

test('personalModifyRead: статус необязателен и передаётся контроллеру без подстановки и trim',()=>{
  assert.ok(W.personalModifyRequest('i').includes('<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'));
  assert.equal(read().busy,'');
  for(const value of [...statuses,'',' Busy ','\tFree','busy','WorkingElsewhere']){
    assert.equal(read(status(value)).busy,value);
  }
});

test('personalModifyRead отклоняет дубликат и вложенный элемент в статусе',()=>{
  assert.throws(()=>read(status('Free'),status('Free')),{code:'InvalidResponse'});
  assert.throws(()=>read(status([n('Value','Busy')])),{code:'InvalidResponse'});
});
