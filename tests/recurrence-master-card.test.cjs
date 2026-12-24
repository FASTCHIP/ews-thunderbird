'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),env=vm.createContext({URL,Intl});
for(const name of ['zones','core','meeting-wire','recurrence-exceptions','recurrence-master-view','recurrence-master-card'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
const {soap,m,t}=env.Ews;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:''});
const owner='org@example.invalid',folder='calendar';
const detail={id:'row&1',ck:'row-version',type:'Exception',uid:'private-series',folder,org:owner,
  mine:'Organizer',meeting:true,sent:true,cancelled:false,allDay:false};
const master={...detail,id:'master+2=',ck:'master-version',type:'RecurringMaster'};
const day=d=>`2028-01-0${d}T10:00:00Z`;
function doc(d,start,extra){
  const item=n('CalendarItem',[n('ItemId',[],{Id:d.id,ChangeKey:d.ck}),n('ParentFolderId',[],{Id:folder}),
    n('CalendarItemType',d.type),n('UID',d.uid),n('Organizer',[n('Mailbox',[n('EmailAddress',owner)])]),
    n('IsMeeting','true'),n('IsCancelled','false'),n('IsAllDayEvent','false'),n('Start',start),
    n('End',start.replace('T10','T11')),...extra]);
  const msg=n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),n('Items',[item],{},m)],{ResponseClass:'Success'},m);
  const body=n('Body',[n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m)],{},soap);
  return {documentElement:n('Envelope',[body],{},soap)};
}
const boxes=[n('ModifiedOccurrences',[n('Occurrence',[n('OriginalStart',day(5)),n('Start',day(6))])]),
  n('DeletedOccurrences',[n('DeletedOccurrence',[n('Start',day(7))])])];
const get=id=>['GetItem',env.MeetingWire.seriesRequest(id)];
const order=[get(detail.id),get(master.id),[master.id]];
function setup({type='Exception',lists=boxes,start=day(type==='Exception'?4:3),pause,fail,bad,rowId=detail.id}={}){
  const card={owner,folder,detail:{...detail,type}},calls=[];
  const answers=[doc({...card.detail,id:rowId},start,[n('RecurrenceId',day(3)),n('SeriesId',[],{Id:master.id})]),
    doc(master,day(1),[n('Recurrence',[n('DailyRecurrence',[n('Interval','1')]),
      n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),...lists]),bad?{...master,ck:'old'}:master];
  let release,signal;
  const waiting=new Promise(resolve=>{signal=resolve;});
  async function request(...args){
    const i=calls.push(args);
    if(i===pause)await new Promise(resolve=>{release=resolve;signal();});
    if(i===fail)throw Error('отказ');
    return answers[i-1];
  }
  const io={read:request,orgDetail:request,checkCurrent:()=>true};
  const slot=env.RecurrenceMasterCard.create({parseFromString:x=>x},io);
  const handle=slot.select(card);
  assert.deepEqual(calls,[]);
  return {card,slot,handle,calls,io,waiting,resume:()=>release()};
}
test('только по запросу: выбранная дата отдельно от сводки мастера, без идентификаторов',async()=>{
  for(const type of ['Occurrence','Exception']){
    const moved=type==='Exception',{handle,calls}=setup({type,lists:moved?boxes:[]});
    const text=await handle.load();
    assert.deepEqual(calls,order);
    assert.equal(text,(moved?'Выбрано: исключение':'Выбрано: экземпляр')+'\nИсходное начало: 2028-01-03 10:00:00 UTC'+
      `\nФактическое начало: 2028-01-0${moved?4:3} 10:00:00 UTC\n`+
      `Фактическое окончание: 2028-01-0${moved?4:3} 11:00:00 UTC\n\nСводка мастера:\n`+
      (moved?'Изменение: 2028-01-05 10:00:00 UTC → 2028-01-06 10:00:00 UTC\nПропуск: 2028-01-07 10:00:00 UTC':
        'Изменения: неизвестно\nПропуски: неизвестно'));
  }
});
test('отзыв, смена контекста и A→B→A на каждом ожидании останавливают старое чтение',async()=>{
  for(const pause of [1,2,3])for(const mode of ['revoke','context','replace']){
    const {slot,card,handle,io,calls,waiting,resume}=setup({pause});
    const pending=handle.load();
    await waiting;
    if(mode==='revoke')handle.revoke();
    if(mode==='context')io.checkCurrent=()=>false;
    if(mode==='replace'){
      slot.select({...card,detail:{...detail,id:'B'}});
      slot.select(card);
    }
    resume();
    assert.equal(await pending,null);
    assert.equal(await handle.load(),null);
    assert.deepEqual(calls,order.slice(0,pause));
  }
});
test('отзыв старой карточки не мешает явному чтению новой A',async()=>{
  const {slot,card,handle,calls}=setup();
  slot.select({...card,detail:{...detail,id:'B'}});
  const next=slot.select(card);
  handle.revoke();
  assert.deepEqual(calls,[]);
  assert.match(await next.load(),/^Выбрано: исключение\n/);
  assert.deepEqual(calls,order);
});
test('восстановление данных до повторного чтения не возвращает потерянный выбор',async()=>{
  for(const change of [c=>c.detail.ck='different',c=>c.detail.id='replacement',(_,io)=>io.checkCurrent=()=>false,
    (_,io)=>io.checkCurrent=()=>{throw Error('context unavailable');},
    c=>c.owner='other@example.invalid',c=>c.folder='other',c=>c.detail.folder='other',
    c=>c.detail.org='other@example.invalid',c=>c.detail={...c.detail,uid:'other'}]){
    for(const pause of [0,1,2,3]){
      const {card,handle,calls,waiting,resume,io,slot}=setup({pause});
      const pending=pause&&handle.load();
      if(pause)await waiting;
      change(card,io);
      if(pause)resume();
      assert.equal(await (pending||handle.load()),null);
      assert.deepEqual(calls,order.slice(0,pause));
      Object.assign(card,{owner,folder});
      Object.assign(card.detail,detail);
      io.checkCurrent=()=>true;
      assert.equal(await handle.load(),null);
      assert.deepEqual(calls,order.slice(0,pause));
      if(!pause){
        assert.match(await slot.select(card).load(),/^Выбрано: исключение\n/);
        assert.deepEqual(calls,order);
      }
    }
  }
});
test('локальная перепроверка без чтения замечает изменение внутри checkCurrent и отзывает выбор',async()=>{
  const {card,handle,io,calls}=setup();
  io.checkCurrent=()=>{};
  assert.equal(handle.recheck(),true);
  io.checkCurrent=()=>{card.detail.sent=false;return true;};
  assert.equal(handle.recheck(),false);
  card.detail.sent=true;
  io.checkCurrent=()=>true;
  assert.equal(handle.recheck(),false);
  assert.equal(await handle.load(),null);
  assert.deepEqual(calls,[]);
});
test('вложенный выбор из checkCurrent остаётся активным',async()=>{
  const {card,slot,handle,io,calls}=setup();
  let next;
  io.checkCurrent=()=>{next=slot.select(card);return false;};
  assert.equal(await handle.load(),null);
  io.checkCurrent=()=>true;
  assert.equal(await handle.load(),null);
  assert.deepEqual(calls,[]);
  assert.match(await next.load(),/^Выбрано: исключение\n/);
  assert.deepEqual(calls,order);
});
test('исключение из checkCurrent не отзывает вложенный выбор, проверка без возврата успешна',async()=>{
  const {card,slot,handle,io,calls}=setup();
  let next;
  io.checkCurrent=()=>{next=slot.select(card);throw Error('context unavailable');};
  assert.equal(await handle.load(),null);
  io.checkCurrent=()=>{};
  assert.equal(await handle.load(),null);
  assert.deepEqual(calls,[]);
  assert.match(await next.load(),/^Выбрано: исключение\n/);
  assert.deepEqual(calls,order);
});
test('после ошибки транспорта можно повторить чтение без нового выбора',async()=>{
  const {handle,io,calls}=setup(),read=io.read;
  io.read=(...args)=>{calls.push(args);throw Error('отказ');};
  assert.equal(await handle.load(),null);
  assert.deepEqual(calls,order.slice(0,1));
  io.read=read;
  calls.length=0;
  assert.match(await handle.load(),/^Выбрано: исключение\n/);
  assert.deepEqual(calls,order);
});
test('новый выбор фиксирует новые данные, не меняя карточку',async()=>{
  const {slot,card,handle,calls}=setup({rowId:'replacement'});
  card.detail.id='replacement';
  const next=slot.select(card);
  assert.equal(await handle.load(),null);
  assert.deepEqual(calls,[]);
  assert.match(await next.load(),/^Выбрано: исключение\n/);
  assert.deepEqual(calls,[get('replacement'),get(master.id),[master.id]]);
  assert.deepEqual(card,{owner,folder,detail:{...detail,id:'replacement'}});
});
test('отказ без частичной выдачи',async()=>{
  for(const options of [{fail:1},{fail:2},{fail:3},{bad:true},{start:'2028-02-30T10:00:00Z'}]){
    const {handle,calls}=setup(options);
    assert.equal(await handle.load(),null);
    // Некорректная дата экземпляра останавливает чтение до запроса мастера.
    assert.deepEqual(calls,options.start ? [get(detail.id)] : order.slice(0,options.fail??3));
  }
});
