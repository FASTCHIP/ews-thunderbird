'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),env=vm.createContext({URL,Intl});
for(const name of ['zones','core','meeting-wire','recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-port','recurrence-master-card-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
const {soap,m,t}=env.Ews;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:''});
const owner='org@example.invalid',folder='calendar';
const detail={id:'row&1',ck:'row-version',type:'Exception',uid:'private-series',folder,org:owner,
  mine:'Organizer',meeting:true,sent:true,cancelled:false,allDay:false};
const card={owner,folder,detail},master={...detail,id:'master+2=',ck:'master-version',type:'RecurringMaster'};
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
const row=doc(detail,day(4),[n('RecurrenceId',day(3)),n('SeriesId',[],{Id:master.id})]);
const occurrence={...detail,id:'row&2',type:'Occurrence'};
const instance=doc(occurrence,day(3),[n('RecurrenceId',day(3)),n('SeriesId',[],{Id:master.id})]);
const series=doc(master,day(1),[n('Recurrence',[n('DailyRecurrence',[n('Interval','1')]),
  n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),
  n('DeletedOccurrences',[n('DeletedOccurrence',[n('Start',day(7))])])]);
const text='Выбрано: исключение\nИсходное начало: 2028-01-03 10:00:00 UTC\n'+
  'Фактическое начало: 2028-01-04 10:00:00 UTC\nФактическое окончание: 2028-01-04 11:00:00 UTC\n\n'+
  'Сводка мастера:\nИзменения: неизвестно\nПропуск: 2028-01-07 10:00:00 UTC';
function setup(){
  const outside={},document={activeElement:outside,createElement(tag){
    return {tag,textContent:'',attrs:{},setAttribute(k,v){this.attrs[k]=v;},focus(){document.activeElement=this;},
      set disabled(v){if(v&&document.activeElement===this)document.activeElement=null;}};
  }};
  const root={ownerDocument:document,children:[],replaceChildren(...nodes){
    if(this.children.includes(document.activeElement))document.activeElement=null;
    this.children=nodes;
  }};
  const calls=[],loads=[];
  const {host,page}=env.RecurrenceMasterPort.create({parseFromString:x=>x},{checkCurrent:()=>true,
    read(method,request){
      calls.push(method);
      if(request===env.MeetingWire.seriesRequest(occurrence.id))return instance;
      return request===env.MeetingWire.seriesRequest(detail.id)?row:series;
    },
    orgDetail(){calls.push('orgDetail');return master;}});
  const bridge={async selection(...args){
    assert.deepEqual(args,[]);
    return structuredClone(await page.selection());
  },async load(...args){
    assert.equal(args.length,1);
    assert.ok(Number.isSafeInteger(args[0]));
    loads.push(args[0]);
    return structuredClone(await page.load(...structuredClone(args)));
  }};
  const ui=env.RecurrenceMasterCardUI.page(root,bridge);
  return {host,bridge,ui,root,document,outside,calls,loads};
}
// Задерживаем уже готовый ответ, когда порт больше не может его отозвать.
function delay(bridge,key){
  const request=bridge[key];
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  bridge[key]=async(...args)=>{
    bridge[key]=request;
    const answer=await request(...args);
    signal(answer);
    await gate;
    return answer;
  };
  return {release,wait:action=>Promise.race([started,action.then(()=>assert.fail('Действие завершилось до задержки'))])};
}
test('страница: только явный клик, один запрос при двойном клике, повтор и фокус',async()=>{
  const {host,bridge,ui,root,document,outside,calls,loads}=setup();
  await ui.refresh();
  assert.deepEqual(root.children,[]);
  host.select(card);
  await ui.refresh();
  assert.deepEqual(calls,[]);
  assert.deepEqual(loads,[]);
  assert.equal(document.activeElement,outside);
  const [button,status,output]=root.children;
  assert.equal(button.tag,'button');
  assert.equal(button.type,'button');
  assert.equal(button.textContent,'Показать сводку серии');
  assert.equal(status.attrs.role,'status');
  assert.equal(output.textContent,'');
  button.focus();
  const pause=delay(bridge,'load'),action=button.onclick();
  assert.equal(await pause.wait(action),text);
  await button.onclick();
  await ui.refresh();
  assert.equal(button.attrs['aria-disabled'],'true');
  assert.equal(status.textContent,'Чтение серии…');
  assert.equal(document.activeElement,button);
  assert.deepEqual(loads,[1]);
  assert.deepEqual(calls,['GetItem','GetItem','orgDetail']);
  pause.release();
  await action;
  assert.equal(output.textContent,text);
  assert.equal(status.textContent,'Серия прочитана.');
  assert.equal(button.attrs['aria-disabled'],'false');
  assert.equal(document.activeElement,button);
  document.activeElement=outside;
  const retry=button.onclick();
  assert.equal(output.textContent,'');
  await retry;
  assert.deepEqual(loads,[1,1]);
  assert.equal(output.textContent,text);
  assert.equal(document.activeElement,outside);
});
test('смена выбора до доставки текста, с обновлением страницы и без него',async()=>{
  for(const refresh of [false,true]){
    const {host,bridge,ui,root,loads,document}=setup();
    host.select(card);
    await ui.refresh();
    const pause=delay(bridge,'load'),click=root.children[0].onclick,action=click();
    assert.equal(await pause.wait(action),text);
    host.select({...card,detail:{...detail,id:'B'}});
    if(refresh){
      await ui.refresh();
      host.select(card);
      await ui.refresh();
      root.children[0].focus();
      await root.children[0].onclick();
    }
    pause.release();
    await action;
    await click();
    assert.deepEqual(loads,refresh?[1,3]:[1]);
    if(refresh){
      assert.equal(document.activeElement,root.children[0]);
      assert.equal(root.children[2].textContent,text);
    }else assert.ok(!root.children[2]?.textContent);
  }
});
test('смена и отзыв после показа очищают текст и отменяют старую кнопку',async()=>{
  for(const replace of [false,true]){
    const {host,ui,root,loads}=setup();
    host.select(card);
    await ui.refresh();
    const click=root.children[0].onclick;
    await click();
    assert.equal(root.children[2].textContent,text);
    if(replace)host.select({...card,detail:{...detail,id:'B'}});
    else host.revoke();
    await ui.refresh();
    await click();
    assert.deepEqual(loads,[1]);
    if(replace)assert.equal(root.children[2].textContent,'');
    else assert.deepEqual(root.children,[]);
  }
});
for(const type of ['Single','RecurringMaster','Unknown',undefined]){
  for(const late of [false,true]){
    test(`${type??'Без типа'} вместо исключения: ${late?'поздний ответ':'после показа'}`,async()=>{
      const {host,bridge,ui,root,calls,loads}=setup();
      const reads=['GetItem','GetItem','orgDetail'];
      host.select(card);
      await ui.refresh();
      const click=root.children[0].onclick,old=await bridge.selection();
      const pause=late?delay(bridge,'load'):null,action=click();
      if(pause)assert.equal(await pause.wait(action),text);
      else{
        await action;
        assert.equal(root.children[2].textContent,text);
      }
      const unsupported={...detail,type};
      if(type===undefined)delete unsupported.type;
      const accepted=host.select({...card,detail:unsupported});
      await ui.refresh();
      assert.deepEqual(root.children,[]);
      assert.equal(accepted,false);
      assert.equal(await bridge.selection(),null);
      assert.equal(await bridge.load(old),null);
      pause?.release();
      await action;
      await click();
      assert.deepEqual(root.children,[]);
      assert.deepEqual(loads,[old,old]);
      assert.deepEqual(calls,reads);

      assert.equal(host.select({...card,detail:occurrence}),true);
      await ui.refresh();
      assert.equal(await bridge.selection(),old+1);
      await click();
      assert.deepEqual(loads,[old,old]);
      assert.deepEqual(calls,reads);
      assert.equal(root.children[2].textContent,'');
      await root.children[0].onclick();
      assert.match(root.children[2].textContent,/^Выбрано: экземпляр\n/);
      assert.deepEqual(loads,[old,old,old+1]);
      assert.deepEqual(calls,[...reads,...reads]);
    });
  }
}
test('перепроверка после клика отменяет устаревшее обновление при отзыве',async()=>{
  const {host,bridge,ui,root}=setup();
  host.select(card);
  await ui.refresh();
  const pause=delay(bridge,'selection'),action=ui.refresh();
  assert.equal(await pause.wait(action),1);
  host.revoke();
  await root.children[0].onclick();
  assert.deepEqual(root.children,[]);
  pause.release();
  await action;
  assert.deepEqual(root.children,[]);
});
test('поздний selection не возвращает отозванную карточку',async()=>{
  for(const local of [false,true]){
    const {host,bridge,ui,root}=setup();
    host.select(card);
    const pause=delay(bridge,'selection'),action=ui.refresh();
    assert.equal(await pause.wait(action),1);
    if(local)ui.revoke();
    else{host.revoke();await ui.refresh();}
    pause.release();
    await action;
    assert.deepEqual(root.children,[]);
  }
});
