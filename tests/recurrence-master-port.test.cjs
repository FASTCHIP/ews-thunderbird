'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),env=vm.createContext({URL,Intl});
for(const name of ['zones','core','meeting-wire','recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port'])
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
const get=id=>['read','GetItem',env.MeetingWire.seriesRequest(id)];
const order=[get(detail.id),get(master.id),['orgDetail',master.id]];
function setup(type='Exception',pause=0){
  const card={owner,folder,detail:{...detail,type}},calls=[];
  const answers=[doc(card.detail,day(type==='Exception'?4:3),[n('RecurrenceId',day(3)),n('SeriesId',[],{Id:master.id})]),
    doc(master,day(1),[n('Recurrence',[n('DailyRecurrence',[n('Interval','1')]),
      n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),
      n('DeletedOccurrences',[n('DeletedOccurrence',[n('Start',day(7))])])]),master];
  let signal,resume;
  const waiting=new Promise(resolve=>{signal=resolve;});
  async function request(...args){
    const i=calls.push(args);
    if(i===pause)await new Promise(resolve=>{resume=resolve;signal();});
    return answers[i-1];
  }
  const io={read:(...args)=>request('read',...args),orgDetail:(...args)=>request('orgDetail',...args),checkCurrent:()=>true};
  const {host,page}=env.RecurrenceMasterPort.create({parseFromString:x=>x},io);
  assert.deepEqual(Object.keys(page).sort(),['load','selection']);
  const selection=()=>structuredClone(page.selection());
  const load=async(...args)=>structuredClone(await page.load(...structuredClone(args)));
  assert.equal(selection(),null);
  host.select(card);
  const number=selection();
  assert.ok(Number.isSafeInteger(number));
  assert.deepEqual(calls,[]);
  return {host,card,selection,load,number,calls,io,waiting,resume:()=>resume()};
}
test('страница получает только номер и по запросу полный текст карточки',async()=>{
  for(const type of ['Exception','Occurrence']){
    const {number,load,calls,card}=setup(type),moved=type==='Exception';
    for(const args of [[],[null],[String(number)],[card],[number,card],[number+1]])
      assert.equal(await load(...args),null);
    assert.deepEqual(calls,[]);
    assert.equal(await load(number),(moved?'Выбрано: исключение':'Выбрано: экземпляр')+'\nИсходное начало: 2028-01-03 10:00:00 UTC'+
      `\nФактическое начало: 2028-01-0${moved?4:3} 10:00:00 UTC\n`+
      `Фактическое окончание: 2028-01-0${moved?4:3} 11:00:00 UTC\n\nСводка мастера:\n`+
      'Изменения: неизвестно\nПропуск: 2028-01-07 10:00:00 UTC');
    assert.deepEqual(calls,order);
  }
});
test('A→B→A, отзыв и потеря контекста до ответа каждого шага',async()=>{
  for(const pause of [1,2,3])for(const mode of ['replace','revoke','false','throw']){
    const {host,card,number,selection,load,calls,io,waiting,resume}=setup('Exception',pause);
    const pending=load(number);
    assert.equal(await Promise.race([waiting.then(()=>true),pending.then(()=>false)]),true);
    assert.equal(await load(number),null);
    let next=null;
    if(mode==='replace'){
      host.select({...card,detail:{...detail,id:'B'}});
      const b=selection();
      host.select(card);
      next=selection();
      assert.ok(number<b&&b<next);
      assert.equal(await load(b),null);
    }else if(mode==='revoke')host.revoke();
    else io.checkCurrent=()=>{if(mode==='throw')throw Error('нет контекста');return false;};
    resume();
    assert.equal(await pending,null);
    io.checkCurrent=()=>true;
    assert.equal(selection(),next);
    assert.equal(await load(number),null);
    assert.deepEqual(calls,order.slice(0,pause));
  }
});
test('отказ до первого запроса не снимается восстановлением контекста',async()=>{
  const {io,load,number,selection,calls}=setup();
  io.checkCurrent=()=>false;
  assert.equal(await load(number),null);
  io.checkCurrent=()=>true;
  assert.equal(selection(),null);
  assert.equal(await load(number),null);
  assert.deepEqual(calls,[]);
});
