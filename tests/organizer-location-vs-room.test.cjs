'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({URL,Intl});
for(const name of ['zones.js','core.js','meeting-wire.js','roster-wire.js','organizer-wire.js']){
  const file='xpi/'+name;
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
}
const {OrganizerWire:O,RosterWire:R}=ctx;
const owner='organizer@dept.invalid', required='anna@dept.invalid', optional='ben@dept.invalid';
const north='north@rooms.invalid', south='south@rooms.invalid', locationAddress='display@rooms.invalid';
const roster={required:[required],optional:[optional],resources:[north]};
const bothRooms={...roster,resources:[north,south]};
const old={org:owner,complete:true,att:R.members(roster),subject:'Планёрка',location:'Северное крыло',
  start:'2030-10-25T09:00:00.000Z',end:'2030-10-25T09:30:00.000Z'};
const values=O.values(old), retained=[required,optional,north];
const changedOnly='SendToChangedAndSaveCopy', all='SendToAllAndSaveCopy';

function plan(before,fields,target,notifyAll=false){
  return R.plan(before.org,before.att,target,!O.eq(before,O.edit(fields)),notifyAll);
}
function change(before,fields,target,notifyAll=false){
  return O.changeXml('id1','v3',before,fields,'9'.repeat(64),target,notifyAll);
}
function audience(p,mode,added,removed,updates,silent){
  assert.equal(p.mode,mode);
  assert.deepEqual([...p.added],added,'invitations');
  assert.deepEqual([...p.removed],removed,'cancellations');
  assert.deepEqual([...p.updates],updates,'updates');
  assert.deepEqual([...p.silent],silent,'silent');
}
function addresses(xml){
  return [...xml.matchAll(/<t:EmailAddress>([^<]*)<\/t:EmailAddress>/g)].map(m=>m[1]);
}
function checkXml(xml,mode,fields,resourceAddresses){
  assert.equal(xml.match(/<m:UpdateItem\b[^>]*\bSendMeetingInvitationsOrCancellations="([^"]+)"/)?.[1],mode);
  assert.deepEqual([...xml.matchAll(/<t:(SetItemField|AppendToItemField|DeleteItemField)><t:FieldURI FieldURI="([^"]+)"/g)]
    .map(([,op,field])=>[op,field]),fields);
  const resources=[...xml.matchAll(/<t:Resources>([\s\S]*?)<\/t:Resources>/g)];
  assert.equal(resources.length,resourceAddresses.length?1:0);
  assert.deepEqual(resources.flatMap(m=>addresses(m[1])),resourceAddresses);
  assert.deepEqual(addresses(xml),resourceAddresses,'no addresses outside Resources');
}

const locationField=['SetItemField','calendar:Location'];
const appendResource=['AppendToItemField','calendar:Resources'];
const setResources=['SetItemField','calendar:Resources'];

test('changing only published location sets Location and updates every existing recipient',()=>{
  const fields={...values,location:'Второй этаж'};
  const p=plan(old,fields,roster);
  assert.equal(p.changed,false);
  audience(p,all,[],[],retained,[]);
  const xml=change(old,fields);
  assert.equal(change(old,fields,roster),xml);
  checkXml(xml,all,[locationField],[]);
  assert.equal(xml.match(/<t:Location>([^<]*)<\/t:Location>/)?.[1],fields.location);
});

test('an address typed only in Location remains text, not a recipient',()=>{
  const fields={...values,location:locationAddress};
  audience(plan(old,fields,roster),all,[],[],retained,[]);
  const xml=change(old,fields,roster);
  checkXml(xml,all,[locationField],[]);
  assert.equal(xml.match(/<t:Location>([^<]*)<\/t:Location>/)?.[1],locationAddress);
});

test('room-only addition invites its resource mailbox; notify-all also updates retained recipients',()=>{
  audience(plan(old,values,bothRooms),changedOnly,[south],[],[],retained);
  checkXml(change(old,values,bothRooms),changedOnly,[appendResource],[south]);
  audience(plan(old,values,bothRooms,true),all,[south],[],retained,[]);
  checkXml(change(old,values,bothRooms,true),all,[appendResource],[south]);
});

test('changing Location while adding a room keeps the display address out of the roster',()=>{
  const fields={...values,location:locationAddress};
  audience(plan(old,fields,bothRooms),all,[south],[],retained,[]);
  const xml=change(old,fields,bothRooms);
  checkXml(xml,all,[locationField,appendResource],[south]);
  assert.equal(xml.match(/<t:Location>([^<]*)<\/t:Location>/)?.[1],locationAddress);
});

test('removing a room cancels only its mailbox, even when its address is still published as Location',()=>{
  const before={...old,att:R.members(bothRooms),location:south};
  const fields=O.values(before);
  audience(plan(before,fields,roster),changedOnly,[],[south],[],retained);
  checkXml(change(before,fields,roster),changedOnly,[setResources],[north]);
});
