'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const owner='owner@dept.invalid', key='mailbox', group='west@dept.invalid';
const groups=[{name:'Запад',email:group},{name:'Восток',email:'east@dept.invalid'}];
const rooms=[{name:'Зал',email:'room@dept.invalid'}];
const start=1_900_000_000_000, ttl=10*60_000;
const folders=['GetFolder','GetFolder'];
const plain=v=>JSON.parse(JSON.stringify(v));

function boot(t){
  let now=start, selectedFolder='cal';
  const ctx=vm.createContext({Date:class extends Date{static now(){return now;}}});
  for(const name of ['core.js','meeting-wire.js','planner-wire.js','meeting-controller.js']){
    const file=`xpi/${name}`;
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  }
  const {soap,m,t:types}=ctx.Ews;
  const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({
    namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null,
  });
  const text=(ns,tag,value)=>node(ns,tag,[],{},value);
  const success={ResponseClass:'Success'};
  const ok=()=>text(m,'ResponseCode','NoError');
  const envelope=response=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])});
  const folder=id=>envelope(node(m,'GetFolderResponse',[node(m,'ResponseMessages',[
    node(m,'GetFolderResponseMessage',[ok(),node(m,'Folders',[
      node(types,'CalendarFolder',[node(types,'FolderId',[],{Id:id})]),
    ])],success),
  ])]));
  const address=(tag,name,email)=>node(types,tag,[text(types,'Name',name),
    text(types,'EmailAddress',email),text(types,'RoutingType','SMTP')]);
  const responses={
    GetRoomLists:envelope(node(m,'GetRoomListsResponse',[ok(),node(m,'RoomLists',[
      address('Address','Запад','  West@Dept.INVALID  '),
      address('Address','Восток','East@Dept.INVALID'),
    ])],success)),
    GetRooms:envelope(node(m,'GetRoomsResponse',[ok(),node(m,'Rooms',[
      node(types,'Room',[address('Id','Зал','Room@Dept.INVALID')]),
    ])],success)),
  };
  const binding={key,email:owner,ready:true,gen:1,backoff:0,rows:[],c:{getProperty:()=>false}};
  const original={...binding}, snapshot=plain(binding);
  const calls=[];
  let credentials=0, authDelay=0;
  async function read(b,_auth,op,xml){
    calls.push({op,xml});
    assert.equal(b,binding);
    if(op==='GetFolder'){
      const selected=xml.includes('<t:Mailbox>');
      if(selected) assert.ok(xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
      const id=selected?selectedFolder:'cal';
      responses[id]=folder(id);
      return id;
    }
    assert.ok(Object.hasOwn(responses,op),`Неожиданная операция: ${op}`);
    return op;
  }
  const host={binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>{credentials++;now+=authDelay;return null;},
    parser:()=>({parseFromString:id=>responses[id]}),call:read};
  const controller=new ctx.MeetingController(host);
  t.after(()=>{
    const {plannerLists,...current}=binding;
    assert.equal(host.binding(key),binding);
    assert.deepEqual(current,original);
    assert.deepEqual(plain(current),snapshot);
    for(const {op,xml} of calls){
      assert.doesNotMatch(op,/^(CreateItem|UpdateItem|DeleteItem)$/);
      assert.doesNotMatch(xml,/<\/?(?:[\w.-]+:)?(?:CreateItem|UpdateItem|DeleteItem)(?=[\s/>])/);
    }
  });
  return {binding,calls,roomLists:()=>controller.roomLists(key),rooms:list=>controller.rooms(key,list),
    ops:()=>calls.map(({op})=>op),credentials:()=>credentials,
    advance:ms=>{now+=ms;},delayAuth:ms=>{authDelay=ms;},foreign:()=>{selectedFolder='foreign-cal';}};
}

function checkRoomsRequest(call){
  assert.equal(call.op,'GetRooms');
  assert.ok(call.xml.includes('<m:GetRooms><m:RoomList><t:EmailAddress>west@dept.invalid</t:EmailAddress>'+
    '<t:RoutingType>SMTP</t:RoutingType></m:RoomList></m:GetRooms>'));
}

test('GetRoomLists сохраняет нормализованные id, GetRooms отправляет точный адрес группы',async t=>{
  const h=boot(t);
  assert.deepEqual(plain(await h.roomLists()),{items:groups,complete:true});
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists']);
  assert.ok(h.calls.at(-1).xml.includes('<m:GetRoomLists/>'));
  const cache=h.binding.plannerLists;
  assert.equal(cache.at,start);
  assert.equal(Object.prototype.toString.call(cache.ids),'[object Set]');
  assert.deepEqual([...cache.ids],groups.map(({email})=>email));
  assert.deepEqual(plain(await h.rooms(group)),{items:rooms,complete:true});
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists',...folders,'GetRooms']);
  checkRoomsRequest(h.calls.at(-1));
  assert.equal(h.binding.plannerLists,cache);
});

for(const [label,populate,list,age] of [
  ['список не загружен',false,group,0],
  ['адрес вне списка',true,'other@dept.invalid',0],
  ['список старше 10 минут',true,group,ttl+1],
]){
  test(`${label}: RoomListExpired до получения учётных данных и SOAP`,async t=>{
    const h=boot(t);
    if(populate) await h.roomLists();
    const ops=h.ops(), credentials=h.credentials(), cache=h.binding.plannerLists;
    h.advance(age);
    await assert.rejects(h.rooms(list),{code:'RoomListExpired'});
    assert.deepEqual(h.ops(),ops);
    assert.equal(h.credentials(),credentials);
    assert.equal(h.binding.plannerLists,cache);
  });
}

test('ровно через 10 минут список ещё действителен',async t=>{
  const h=boot(t);
  await h.roomLists();
  h.advance(ttl);
  await h.rooms(group);
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists',...folders,'GetRooms']);
});

test('если список устарел за время получения учётных данных, SOAP не отправляется',async t=>{
  const h=boot(t);
  await h.roomLists();
  h.advance(ttl);
  h.delayAuth(1);
  await assert.rejects(h.rooms(group),{code:'RoomListExpired'});
  assert.equal(h.credentials(),2);
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists']);
});

test('чужой ящик: WrongPrincipal после проверки папок, до чтения переговорных',async t=>{
  const h=boot(t);
  await h.roomLists();
  const cache=h.binding.plannerLists;
  h.foreign();
  await assert.rejects(h.rooms(group),{code:'WrongPrincipal'});
  await assert.rejects(h.roomLists(),{code:'WrongPrincipal'});
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists',...folders,...folders]);
  assert.deepEqual(h.calls.slice(3).map(({xml})=>xml.includes('<t:Mailbox>')),[false,true,false,true]);
  assert.equal(h.binding.plannerLists,cache);
});

test('регистр адреса совпадает после нормализации, префикс smtp: даёт InvalidAddress, не RoomListExpired',async t=>{
  const h=boot(t);
  const result=await h.roomLists();
  assert.ok(h.binding.plannerLists.ids.has(result.items[0].email));
  assert.ok(!h.binding.plannerLists.ids.has('West@Dept.INVALID'));
  await h.rooms('  WEST@dept.INVALID  ');
  checkRoomsRequest(h.calls.at(-1));
  const credentials=h.credentials();
  for(const prefix of ['smtp:','SMTP:'])
    await assert.rejects(h.rooms(prefix+'West@Dept.INVALID'),{code:'InvalidAddress'});
  assert.deepEqual(h.ops(),[...folders,'GetRoomLists',...folders,'GetRooms']);
  assert.equal(h.credentials(),credentials);
});
