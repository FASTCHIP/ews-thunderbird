'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),env=vm.createContext({URL,Intl});
for(const name of ['zones','core','meeting-wire','recurrence-exceptions','recurrence-master-view','recurrence-master-card','recurrence-master-card-ui'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
const {soap,m,t}=env.Ews;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,getAttribute:k=>attrs[k]??null,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:''});
const owner='org@example.invalid',folder='private-folder';
const detail={id:'row&1',ck:'row-version',type:'Exception',uid:'private-series',folder,org:owner,
  mine:'Organizer',meeting:true,sent:true,cancelled:false,allDay:false};
const card={owner,folder,detail},master={...detail,id:'master+2=',ck:'master-version',type:'RecurringMaster'};
const day=d=>`2028-01-0${d}T10:00:00Z`;
function doc(d,start,extra,bounds=[n('Start',start),n('End',start.replace('T10','T11'))]){
  const item=n('CalendarItem',[n('ItemId',[],{Id:d.id,ChangeKey:d.ck}),n('ParentFolderId',[],{Id:folder}),
    n('CalendarItemType',d.type),n('UID',d.uid),n('Organizer',[n('Mailbox',[n('EmailAddress',owner)])]),
    n('IsMeeting','true'),n('IsCancelled','false'),n('IsAllDayEvent','false'),...bounds,...extra]);
  const msg=n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),n('Items',[item],{},m)],{ResponseClass:'Success'},m);
  const body=n('Body',[n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m)],{},soap);
  return {documentElement:n('Envelope',[body],{},soap)};
}
const change=(original,start,end)=>n('ModifiedOccurrences',[n('Occurrence',[
  n('OriginalStart',original),n('Start',start),...(end?[n('End',end)]:[])
])]);
const answers=(skip=day(7),modified=change(day(5),day(6)),actual=day(4),rid=day(3))=>[
  doc(detail,actual,[n('RecurrenceId',rid),n('SeriesId',[],{Id:master.id})]),
  doc(master,day(1),[n('Recurrence',[n('DailyRecurrence',[n('Interval','1')]),
    n('NoEndRecurrence',[n('StartDate','2028-01-01')])]),
    ...(modified?[modified]:[]),
    n('DeletedOccurrences',[n('DeletedOccurrence',[n('Start',skip)])])]),master];
const get=id=>['read','GetItem',env.MeetingWire.seriesRequest(id)];
const order=[get(detail.id),get(master.id),['orgDetail',master.id]];
const text='Выбрано: исключение\nИсходное начало: 2028-01-03 10:00:00 UTC\n'+
  'Фактическое начало: 2028-01-04 10:00:00 UTC\n'+
  'Фактическое окончание: 2028-01-04 11:00:00 UTC\n\nСводка мастера:\n'+
  'Изменение: 2028-01-05 10:00:00 UTC → 2028-01-06 10:00:00 UTC\nПропуск: 2028-01-07 10:00:00 UTC';
function setup([rowAnswer,masterAnswer]=answers(),selected=card){
  const calls=[],outside={},doc={activeElement:outside,createElement(tag){
    return {tag,attrs:{},textContent:'',setAttribute(k,v){this.attrs[k]=v;},
      set innerHTML(v){assert.fail('HTML');},focus(){doc.activeElement=this;},
      set disabled(v){if(v&&doc.activeElement===this)doc.activeElement=null;}};
  }};
  const root={ownerDocument:doc,replaceChildren(...nodes){
    if(this.children?.includes(doc.activeElement))doc.activeElement=null;
    this.children=nodes;
  }};
  const io={checkCurrent:()=>true,read(...args){
    calls.push(['read',...args]);
    return args[1]===order[0][2]?rowAnswer:masterAnswer;
  },orgDetail(id){calls.push(['orgDetail',id]);return master;}};
  const ui=env.RecurrenceMasterCardUI(root,env.RecurrenceMasterCard.create({parseFromString:x=>x},io));
  ui.select(selected);
  assert.deepEqual(calls,[]);
  assert.equal(doc.activeElement,outside);
  assert.deepEqual(root.children.map(x=>x.tag),['button','div','pre']);
  const [button,status,output]=root.children;
  assert.equal(button.type,'button');
  assert.equal(status.attrs.role,'status');
  function clean(){
    const shown=JSON.stringify(root.children);
    for(const id of [owner,folder,detail.id,detail.ck,detail.uid,master.id,master.ck])assert.ok(!shown.includes(id));
  }
  clean();
  return {ui,root,io,calls,button,status,output,doc,outside,clean};
}
function withBounds(d,bounds,modified){
  const row=doc(d,day(4),[n('RecurrenceId',day(3)),n('SeriesId',[],{Id:master.id})],bounds);
  return setup([row,answers(day(7),modified)[1]],{...card,detail:d});
}
for(const type of ['Exception','Occurrence']){
  test(`кнопка: ${type} с недостоверными границами — только один GetItem`,async()=>{
    const start=n('Start',day(4)),end=n('End',day(5));
    for(const bounds of [
      [n('Start',day(4),{'xsi:nil':'true'}),end],
      [{...start,children:[n('Value',day(4))]},end],[end],[start],
      [start,n('End',day(5),{'xsi:nil':'1'})],[start,{...end,children:[n('Value',day(5))]}],
      [start,end,end],[start,n('End','2028-02-30T10:00:00Z')],[start,n('End',day(4))],[start,n('End',day(3))]
    ]){
      const {button,status,output,calls,clean}=withBounds({...detail,type},bounds,change(day(3),day(6)));
      await button.onclick();
      assert.deepEqual(calls,[get(detail.id)]);
      assert.equal(status.textContent,'Не удалось прочитать серию.');
      assert.equal(output.textContent,'');
      clean();
    }
  });
}
const occurrence={...detail,type:'Occurrence'};
for(const d of [detail,occurrence]){
  test(`кнопка: ${d.type} — окончание выбранной строки и очистка при конфликте`,async()=>{
    for(const [end,shown] of [
      ['2028-01-04T23:59:59.1234567Z','2028-01-04 23:59:59.1234567'],
      ['2028-01-05T00:00:00.0000001+00:00','2028-01-05 00:00:00.0000001']
    ]){
      const bounds=[n('Start',day(4)),n('End',end)];
      const {button,output,status,calls,io}=withBounds(d,bounds);
      await button.onclick();
      const expected=d===detail?text:text.replace('исключение','экземпляр');
      assert.equal(output.textContent,expected.replace('2028-01-04 11:00:00',shown));
      assert.deepEqual(calls,order);
      const read=io.read,conflict=answers(day(7),change(day(3),day(4),day(5)))[1];
      io.read=(...args)=>{
        const answer=read(...args);
        return args[1]===order[1][2]?conflict:answer;
      };
      const pending=button.onclick();
      assert.equal(output.textContent,'');
      await pending;
      assert.equal(output.textContent,'');
      assert.equal(status.textContent,'Не удалось прочитать серию.');
      assert.deepEqual(calls,[...order,...order.slice(0,2)]);
    }
  });
  test(`кнопка: ${d.type} — проверка End до orgDetail`,async()=>{
    const other=day(5).replace('Z','.0000001+00:00');
    for(const [actual,original,end,reject] of [
      [day(4),day(3),other,true],[day(4),day(3),day(6),true],
      [day(3),day(3),other,d.type==='Exception'],
      [day(4),day(3),day(5).replace('Z','.0000000+00:00'),false],
      [day(4),day(3),undefined,false],[day(4),day(2),other,false]
    ]){
      const bounds=[n('Start',actual),n('End',day(5))];
      const modified=change(original.replace('Z','+00:00'),actual.replace('Z','+00:00'),end);
      const {button,status,output,calls,clean}=withBounds(d,bounds,modified);
      await button.onclick();
      assert.deepEqual(calls,reject?order.slice(0,2):order);
      assert.equal(status.textContent,reject?'Не удалось прочитать серию.':'Серия прочитана.');
      if(reject)assert.equal(output.textContent,'');
      else assert.match(output.textContent,/Сводка мастера:/);
      clean();
    }
  });
}
test('кнопка: противоречие для сдвинутого Occurrence или Exception без сдвига до orgDetail',async()=>{
  for(const [d,actual] of [[occurrence,day(4)],[occurrence,day(3).replace('Z','.0000001Z')],
    [occurrence,day(6).replace('Z','.0000001Z')],[detail,day(3)]]){
    const bounds=[n('Start',actual),n('End',day(7))];
    const {button,status,output,calls,clean}=withBounds(d,bounds,change(day(3).replace('Z','+00:00'),day(6)));
    await button.onclick();
    assert.deepEqual(calls,order.slice(0,2));
    assert.equal(status.textContent,'Не удалось прочитать серию.');
    assert.equal(output.textContent,'');
    clean();
  }
});
test('кнопка: Occurrence без сдвига показывает перенос из сводки',async()=>{
  const bounds=[n('Start',day(3).replace('Z','+00:00')),n('End',day(4))];
  const {button,output,calls}=withBounds(occurrence,bounds,change(day(3),day(6)));
  await button.onclick();
  assert.deepEqual(calls,order);
  assert.equal(output.textContent,text.replace('исключение','экземпляр').replace('01-04','01-03').replace('01-05','01-03')
    .replace('11:00:00 UTC','10:00:00 UTC'));
});
test('кнопка: перенос с точностью до седьмого знака с подтверждением и без списка',async()=>{
  const actual=day(4).replace('Z','.1234567'),later=day(4).replace('Z','.1234568Z');
  for(const modified of [change(day(3),actual+'Z'),null]){
    const bounds=[n('Start',actual+'+00:00'),n('End',later)];
    const {button,status,output,calls}=withBounds(detail,bounds,modified);
    await button.onclick();
    assert.deepEqual(calls,order);
    assert.equal(status.textContent,'Серия прочитана.');
    const line=modified?'Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00.1234567 UTC':'Изменения: неизвестно';
    assert.equal(output.textContent,text.replace('04 10:00:00 UTC','04 10:00:00.1234567 UTC')
      .replace('11:00:00 UTC','10:00:00.1234568 UTC').replace(/Изменение: .+/,line));
  }
});
test('кнопка: противоречие для исходного слота исключает выдачу и orgDetail',async()=>{
  const rid=day(3).replace('Z','.1234567Z'),actual=day(4).replace('Z','.1234567Z');
  for(const docs of [answers(day(7),change(day(3),day(6))),
    answers(day(7),change(rid.replace('Z','+00:00'),actual.replace('7Z','8+00:00')),actual,rid)]){
    const {button,status,output,calls,clean}=setup(docs);
    await button.onclick();
    assert.deepEqual(calls,order.slice(0,2));
    assert.equal(output.textContent,'');
    assert.equal(status.textContent,'Не удалось прочитать серию.');
    clean();
  }
});
test('кнопка: перенос на другой день, другой слот или отсутствие списка изменений',async()=>{
  const offset=d=>day(d).replace('Z','+00:00');
  for(const [modified,line] of [
    [change(offset(3),offset(4)),'Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC'],
    [change(day(3).replace('Z','.0000001Z'),day(6)),'Изменение: 2028-01-03 10:00:00.0000001 UTC → 2028-01-06 10:00:00 UTC'],
    [null,'Изменения: неизвестно']
  ]){
    const {button,status,output,calls}=setup(answers(day(7),modified));
    await button.onclick();
    assert.deepEqual(calls,order);
    assert.equal(status.textContent,'Серия прочитана.');
    assert.equal(output.textContent,text.replace(/Изменение: .+/,line));
    const bounds=[n('Start',day(4)),n('End',day(5))];
    const moved=withBounds(occurrence,bounds,modified);
    await moved.button.onclick();
    assert.deepEqual(moved.calls,order);
    assert.equal(moved.status.textContent,'Серия прочитана.');
    assert.equal(moved.output.textContent,text.replace('исключение','экземпляр')
      .replace('04 11:00:00 UTC','05 10:00:00 UTC').replace(/Изменение: .+/,line));
  }
});
test('кнопка: пропуск исходного слота исключения останавливает чтение до orgDetail',async()=>{
  const {button,status,output,calls,clean}=setup(answers(day(3)));
  await button.onclick();
  assert.deepEqual(calls,order.slice(0,2));
  assert.equal(status.textContent,'Не удалось прочитать серию.');
  assert.equal(output.textContent,'');
  clean();
});
test('кнопка: пропуск в фактическую дату переноса не мешает чтению',async()=>{
  const {button,status,output,calls}=setup(answers(day(4)));
  await button.onclick();
  assert.deepEqual(calls,order);
  assert.equal(status.textContent,'Серия прочитана.');
  assert.equal(output.textContent,text.replace('2028-01-07','2028-01-04'));
});
test('одно чтение на два клика в ожидании, текст без идентификаторов, фокус остаётся на кнопке',async()=>{
  const {button,status,output,calls,doc,clean}=setup();
  button.focus();
  const pending=button.onclick();
  const second=button.onclick();
  assert.deepEqual(calls,order.slice(0,1));
  assert.equal(button.attrs['aria-disabled'],'true');
  assert.equal(status.textContent,'Чтение серии…');
  assert.equal(output.textContent,'');
  clean();
  await Promise.all([pending,second]);
  assert.deepEqual(calls,order);
  assert.equal(doc.activeElement,button);
  assert.equal(button.attrs['aria-disabled'],'false');
  assert.equal(status.textContent,'Серия прочитана.');
  assert.equal(output.textContent,text);
  clean();
});
test('перепроверка после выдачи и на каждом ожидании: восстановление не возвращает старое действие',async()=>{
  for(const pause of [0,1,2,3])for(const mode of ['card','false','throw']){
    const {ui,root,io,calls,doc,outside}=setup();
    const selected={...card,detail:{...detail}};
    ui.select(selected);
    const [button,status,output]=root.children,click=button.onclick;
    let release,pending;
    if(pause){
      const key=pause===3?'orgDetail':'read',request=io[key];
      const waiting=new Promise(signal=>{
        io[key]=(...args)=>{
          const answer=request(...args);
          if(calls.length!==pause)return answer;
          return new Promise(resolve=>{release=()=>resolve(answer);signal();});
        };
      });
      pending=click();
      await waiting;
    }else await click();
    button.focus();
    assert.equal(ui.recheck(),true);
    assert.equal(doc.activeElement,button);
    assert.equal(root.children[0],button);
    assert.equal(output.textContent,pause?'':text);
    assert.equal(status.textContent,pause?'Чтение серии…':'Серия прочитана.');
    doc.activeElement=outside;
    if(mode==='card')selected.detail.ck='other';
    if(mode==='false')io.checkCurrent=()=>false;
    if(mode==='throw')io.checkCurrent=()=>{throw Error('отказ');};
    assert.equal(ui.recheck(),false);
    assert.deepEqual(root.children,[]);
    selected.detail.ck=detail.ck;
    io.checkCurrent=()=>true;
    release?.();
    await pending;
    await click();
    assert.equal(ui.recheck(),false);
    assert.deepEqual(root.children,[]);
    assert.deepEqual(calls,order.slice(0,pause||3));
    assert.equal(doc.activeElement,outside);
  }
});
test('перепроверка не удаляет вложенный выбор при любом исходе checkCurrent',async()=>{
  for(const result of [true,false,'throw']){
    const {ui,root,io,calls,button}=setup();
    io.checkCurrent=()=>{
      ui.select(card);
      if(result==='throw')throw Error('отказ');
      return result;
    };
    assert.equal(ui.recheck(),false);
    io.checkCurrent=()=>true;
    await button.onclick();
    assert.deepEqual(calls,[]);
    await root.children[0].onclick();
    assert.equal(root.children[2].textContent,text);
    assert.deepEqual(calls,order);
  }
});
test('потеря контекста при чтении убирает кнопку вместо предложения повтора',async()=>{
  const {root,io,button,calls}=setup();
  const pending=button.onclick();
  io.checkCurrent=()=>false;
  await pending;
  assert.deepEqual(root.children,[]);
  assert.deepEqual(calls,order.slice(0,1));
});
test('ошибка очищает предыдущий текст, повтор не перехватывает фокус',async()=>{
  const {button,status,output,calls,io,doc,outside,clean}=setup();
  await button.onclick();
  const read=io.read;
  io.read=(...args)=>{read(...args);throw Error(detail.uid);};
  const pending=button.onclick();
  assert.equal(output.textContent,'');
  await pending;
  assert.equal(status.textContent,'Не удалось прочитать серию.');
  assert.equal(output.textContent,'');
  clean();
  io.read=read;
  await button.onclick();
  assert.equal(output.textContent,text);
  assert.equal(doc.activeElement,outside);
  assert.deepEqual(calls,[...order,order[0],...order]);
});
test('отзыв и A→B→A очищают показ, отсекают сохранённый клик и ответ на каждом шаге',async()=>{
  for(const revoke of [true,false])for(const pause of [0,1,2,3]){
    const {ui,root,button,calls,io,doc}=setup(),click=button.onclick;
    let pending,release;
    if(pause){
      let signal;
      const waiting=new Promise(resolve=>{signal=resolve;});
      const key=pause===3?'orgDetail':'read',request=io[key];
      io[key]=(...args)=>{
        const answer=request(...args);
        if(calls.length!==pause)return answer;
        return new Promise(resolve=>{release=()=>resolve(answer);signal();});
      };
      pending=click();
      await waiting;
    }else{
      await click();
      assert.equal(root.children[2].textContent,text);
    }
    if(revoke){ui.revoke();assert.deepEqual(root.children,[]);}
    else{
      ui.select({...card,detail:{...detail,id:'B'}});
      assert.equal(root.children[2].textContent,'');
    }
    ui.select(card);
    const [next,status,output]=root.children;
    assert.equal(output.textContent,'');
    next.focus();
    await click();
    const prefix=order.slice(0,pause||3);
    assert.deepEqual(calls,prefix);
    await next.onclick();
    release?.();
    await pending;
    assert.equal(status.textContent,'Серия прочитана.');
    assert.equal(output.textContent,text);
    assert.equal(doc.activeElement,next);
    assert.deepEqual(calls,[...prefix,...order]);
  }
});
