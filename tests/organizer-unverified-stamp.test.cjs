'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const owner='owner@dept.invalid',id='meeting-1',folder='calendar-1',uid='uid-1';
const subject='Неясная запись',start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const guest='guest@dept.invalid',mark='a'.repeat(64),oldLocation='Старая переговорная',location='Новая переговорная';
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,
  getAttribute:k=>attrs[k]??null,setAttribute(k,v){attrs[k]=v;},removeAttribute(k){delete attrs[k];}});
const m=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/messages',...args);
const t=(...args)=>node('http://schemas.microsoft.com/exchange/services/2006/types',...args);
const s=(...args)=>node('http://schemas.xmlsoap.org/soap/envelope/',...args);
const field=(name,value)=>t(name,[],{},value);
const mailbox=email=>t('Mailbox',[field('EmailAddress',email)]);
function response(op,content){
  const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
  return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function meeting(ck,unchanged){
  const identity=t('ItemId',[],ck===undefined?{Id:id}:{Id:id,ChangeKey:ck});
  return response('GetItem',m('Items',[t('CalendarItem',[
    identity,t('ParentFolderId',[],{Id:folder}),field('UID',uid),field('Subject',subject),
    field('Location',unchanged?oldLocation:location),field('Start',start),field('End',end),
    field('IsMeeting','true'),field('MeetingRequestWasSent','true'),field('IsCancelled','false'),
    field('IsRecurring','false'),field('IsAllDayEvent','false'),field('CalendarItemType','Single'),field('MyResponseType','Organizer'),
    t('Organizer',[mailbox(owner)]),t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),
    t('EffectiveRights',[field('Modify','true'),field('Delete','true')]),t('ResponseObjects',[t('CancelCalendarItem')]),
    ...(unchanged?[]:[t('ExtendedProperty',[t('ExtendedFieldURI',[],{
      PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String',
    }),field('Value',mark)])]),
  ])]));
}
function element(){
  return {dataset:{},children:[],textContent:'',value:'',hidden:false,
    append(...children){this.children.push(...children);},replaceChildren(){this.children=[];}};
}
function fixture(ck,{unchanged=false,readError,firstRead}={}){
  const nodes=new Map(),$=name=>{if(!nodes.has(name))nodes.set(name,element());return nodes.get(name);};
  $('owner').value=owner;
  const tell=text=>{$('status').textContent=text;};
  const ctx=vm.createContext({URL,Intl,$,tell,document:{createElement:element},
    async work(fn){tell('');try{await fn();}catch(e){tell(e.message);}},
    localInstant:d=>d.toLocaleString(),RosterUI:{clear(){},start(){}},PlannerUI:{setEdit(){}},timedInvitationRange:()=>'',formatLocal:date=>date.toISOString(),
  });
  for(const name of ['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui'])
    vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx,{filename:`${name}.js`});
  const calls=[],writes=[],saves=[],errors=[],results=[];
  const att=[{role:'Required',email:guest}];
  const b={key:owner,email:owner,ready:true,c:{getProperty:()=>false},rows:[{id,title:subject,a:start,organizer:{address:owner},guests:att}]};
  const replies={GetItem:meeting(ck,unchanged),GetFolder:response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]))};
  let entries;
  const ctl=new ctx.OrganizerController({
    binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
    credentials:async()=>null,parser:()=>({parseFromString:op=>replies[op]}),refresh(){},
    hash:value=>createHash('sha256').update(value).digest('hex'),
    readJournal:async()=>structuredClone(entries),saveJournal:async(_,next)=>{saves.push(next);entries=structuredClone(next);},
    async call(_box,_auth,op,body){
      calls.push(op);
      if(op==='GetFolder')return op;
      if(op==='GetItem'){
        assert.match(body,/<t:ItemId Id="meeting-1"\/>/);
        if(firstRead&&calls.indexOf(op)===calls.length-1)return 'firstRead';
        if(readError)throw readError;
        return op;
      }
      writes.push(op);
      throw Error(`Неожиданный вызов SOAP: ${op}`);
    },
  });
  const alias=ctl.guardKey(b,id),original={subject,start,end,location:oldLocation,att};
  entries={[alias]:{state:'pending',orgOp:'change',item:id,title:subject,start,ack:false,at:1,sig:mark,
    anchor:ctl.anchor(b,{id,folder,uid,org:owner}),oldEffect:ctl.effect(original,original),
    expected:ctl.effect(original,{...original,location}),
  }};
  replies.firstRead=firstRead;
  ctx.api={orgList:k=>ctl.orgList(k),occPending:()=>[],orgInspect:(k,i)=>ctl.orgInspect(k,i),
    async orgRecover(k,i){try{const result=await ctl.orgRecover(k,i);results.push({...result});return result;}catch(e){errors.push(e);throw e;}},
  };
  const ui=ctx.OrganizerUI;
  const button=()=>$('orgPending').children.flatMap(p=>p.children).find(b=>b.dataset.item===id);
  return {$,ctl,alias,calls,writes,saves,errors,results,button,entries:()=>structuredClone(entries),
    async audit(){await ui.list();const b=button();assert.ok(b);await b.onclick();return $('status').textContent;},
    async open(){await ui.list();$('orgEvent').value=$('orgEvent').children.find(o=>o.dataset.title===subject).value;await ui.open();},
  };
}

// Мутации: пропустить проверку ChangeKey при совпадении результата или исходного состояния;
// принять пустое или нестроковое значение; снять блокировку или записать в SOAP при аудите;
// отклонить корректный ChangeKey; открыть изменение/отмену при pending; поглотить ошибку GetItem.
for(const [name,ck] of [['отсутствующий',undefined],['пустой',''],['нестроковый',42]]){
  for(const unchanged of [false,true])test(`${name} ChangeKey: ${unchanged?'исходное состояние':'совпавший результат'} не снимает блокировку`,async()=>{
    const h=fixture(ck,{unchanged}),before=h.entries();
    assert.match(await h.audit(),/не подтверждён/);
    assert.deepEqual(h.errors,[]);
    assert.deepEqual(h.results,[{verified:false,missingChangeKey:true}]);
    assert.deepEqual(h.entries(),before);
    assert.ok(h.button());
    assert.deepEqual(h.saves,[]);
    assert.deepEqual(h.writes,[]);
    assert.ok(h.calls.includes('GetItem'));
  });
}

test('потеря ChangeKey на повторном чтении не разрешает ручной повтор',async()=>{
  const h=fixture('',{unchanged:true,firstRead:meeting('ck-1',true)}),before=h.entries();
  assert.match(await h.audit(),/не подтверждён/);
  assert.deepEqual(h.calls,['GetFolder','GetFolder','GetItem','GetItem']);
  assert.deepEqual(h.entries(),before);
  assert.deepEqual(h.writes,[]);
});

test('корректный ChangeKey и совпавший результат подтверждают изменение без записи в SOAP',async()=>{
  const h=fixture('ck-2');
  const locked=await h.ctl.orgInspect(owner,id);
  assert.equal(locked.canChange,false);
  assert.equal(locked.canCancel,false);
  assert.equal(await h.audit(),'Изменение проверено чтением Exchange. Повторного уведомления не было.');
  assert.equal(h.entries()[h.alias],undefined);
  assert.equal(h.entries()[mark]?.verified,true);
  assert.equal(h.button(),undefined);
  assert.deepEqual(h.writes,[]);
  const unlocked=await h.ctl.orgInspect(owner,id);
  assert.equal(unlocked.canChange,true);
  assert.equal(unlocked.canCancel,true);
});

test('после аудита встреча без ChangeKey доступна только для просмотра',async()=>{
  const h=fixture(undefined);
  await h.audit();
  const view=await h.ctl.orgInspect(owner,id);
  assert.equal(view.pending,true);
  assert.equal(view.canChange,false);
  assert.equal(view.canCancel,false);
  await h.open();
  assert.equal(h.$('orgDetail').hidden,false);
  assert.equal(h.$('orgEdit').hidden,true);
  assert.equal(h.$('orgCancelBox').hidden,true);
  assert.match(h.$('orgWarning').textContent,/неподтверждённая/);
  assert.deepEqual(h.writes,[]);
});

test('ошибка GetItem сохраняется, результат неизвестен, запись остаётся в ожидании',async()=>{
  const readError=Object.assign(new Error('Exchange временно недоступен.'),{code:'HTTP503'});
  const h=fixture('ck-2',{readError}),before=h.entries();
  const status=await h.audit();
  assert.match(status,/Результат операции неизвестен/);
  assert.ok(status.includes(readError.message));
  assert.doesNotMatch(status,/проверено чтением|не подтверждён/);
  assert.equal(h.errors.length,1);
  assert.equal(h.errors[0],readError);
  assert.deepEqual(h.entries(),before);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.writes,[]);
});
