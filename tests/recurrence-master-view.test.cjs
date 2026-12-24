'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const env=vm.createContext({URL,Intl});
for(const name of ['zones','core','meeting-wire','recurrence-exceptions','recurrence-master-view'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
const {soap,m,t}=env.Ews;
const node=(localName,content=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
  getAttribute:k=>attrs[k]??null});
const msg=(tag,content,attrs)=>node(tag,content,attrs,m);
function response(item){
  const result=msg('GetItemResponseMessage',[msg('ResponseCode','NoError'),msg('Items',[item])],{ResponseClass:'Success'});
  const body=node('Body',[msg('GetItemResponse',[msg('ResponseMessages',[result])])],{},soap);
  return {documentElement:node('Envelope',[body],{},soap)};
}
const owner='org@example.invalid',folder='calendar',uid='series';
const start='2028-01-01T10:00:00Z',end='2028-01-01T11:00:00Z';
const detail={id:'row',ck:'v1',type:'Occurrence',uid,folder,org:owner,mine:'Organizer',
  meeting:true,sent:true,cancelled:false,allDay:false};
const masterDetail={...detail,id:'master',ck:'v2',type:'RecurringMaster'};
const card={owner,folder,detail,masterDetail};
const modified=node('ModifiedOccurrences',[node('Occurrence',[node('Start',end),node('OriginalStart',start)])]);
const moved={type:'Exception',start:end,end:'2028-01-01T12:00:00Z'};
const skipped=day=>node('DeletedOccurrence',[node('Start',`2028-01-${day}T10:00:00Z`)]);
const deleted=node('DeletedOccurrences',[skipped('02')]);
function item(d,extra){
  return node('CalendarItem',[node('ItemId',[],{Id:d.id,ChangeKey:d.ck}),node('ParentFolderId',[],{Id:d.folder}),
    node('CalendarItemType',d.type),node('UID',d.uid),node('Organizer',[node('Mailbox',[node('EmailAddress',d.org)])]),
    node('IsMeeting',String(d.meeting)),node('IsCancelled',String(d.cancelled)),node('IsAllDayEvent',String(d.allDay)),
    node('Start',d.start??start),node('End',d.end??end),...extra].flatMap(el=>
      el.localName===d.tag?d.replace(el):[el]));
}
function instance(row){
  return response(item({...detail,...row},[node('RecurrenceId',row.rid??start),
    ...(row.link===null?[]:[node('SeriesId',[],{Id:row.link??'master'})])]));
}
function responses(row,master,boxes){
  return {row:instance(row),
    master:response(item({...masterDetail,...master},[node('Recurrence',[
      node('DailyRecurrence',[node('Interval',master.interval??'1')]),
      node('NoEndRecurrence',[node('StartDate','2028-01-01')])]),...boxes]))};
}
function view(row={},master={},context=card,boxes=[modified,deleted]){
  const docs=responses(row,master,boxes);
  const calls=[];
  const parser={parseFromString(key){calls.push(key);return docs[key];}};
  const text=env.RecurrenceMasterView.summary(parser,'row','master',context);
  if(text!==null)assert.deepEqual(calls,['row','master']);
  return text;
}
test('один разбор каждого ответа, только перенос и пропуск мастера',()=>{
  const expected='Изменение: 2028-01-01 10:00:00 UTC → 2028-01-01 11:00:00 UTC\nПропуск: 2028-01-02 10:00:00 UTC';
  assert.equal(view(),expected);
  const type='Exception';
  assert.equal(view(moved,{},{...card,detail:{...detail,type}}),expected);
});
function direct(boxes,master={},context={}){
  const docs=responses({},master,boxes),calls=[];
  const parser={parseFromString(key){calls.push(key);return docs[key];}};
  const text=env.RecurrenceMasterView.directSummary(parser,'master',{owner,folder,detail:masterDetail,...context});
  if(text!==null)assert.deepEqual(calls,['master']);
  return text;
}
test('Exception: только скрытый четвёртый перенос становится первым по RecurrenceId',()=>{
  const context={...card,detail:{...detail,type:'Exception'}};
  const digits=['4','5','6','7'];
  const boxes=[node('ModifiedOccurrences',digits.map(n=>node('Occurrence',[
    node('OriginalStart',`2028-01-01T10:00:00.123456${n}Z`),node('Start',end)])))];
  const row=n=>({...moved,rid:`2028-01-01T10:00:00.123456${n}+00:00`});
  const expected=order=>order.map(n=>
    `Изменение: 2028-01-01 10:00:00.123456${n} UTC → 2028-01-01 11:00:00 UTC`
  ).join('\n')+' (ещё: 1)\nПропуски: неизвестно';
  const normal=expected(['4','5','6']);
  assert.equal(direct(boxes),normal);
  assert.equal(view({...row('7'),type:'Occurrence'},{},card,boxes),normal);
  for(const n of ['4','5','6','8'])assert.equal(view(row(n),{},context,boxes),normal);
  assert.equal(view(row('7'),{},context,boxes),expected(['7','4','5']));
});
test('только проверенный Exception передаёт исходный текст RecurrenceId в сводку',()=>{
  const original=env.RecurrenceExceptions,calls=[];
  const context={...card,detail:{...detail,type:'Exception'}};
  const rid='2028-01-01T10:00:00.1234567+00:00';
  const boxes=[node('ModifiedOccurrences',[node('Occurrence',[
    node('OriginalStart',rid.replace('+00:00','Z')),node('Start',end)])])];
  env.RecurrenceExceptions={summary(item,...args){calls.push(args);return original.summary(item,...args);}};
  try{
    assert.equal(view({...moved,rid,start},{},context,boxes),null);
    assert.equal(view({...moved,rid},{ck:'old'},context,boxes),null);
    assert.deepEqual(calls,[]);
    direct(boxes);
    view({rid,start:end,end:moved.end},{},card,boxes);
    view({...moved,rid},{},context,boxes);
    assert.deepEqual(calls,[[],[],[rid]]);
  }finally{env.RecurrenceExceptions=original;}
});
test('прямой мастер: перенос с точностью до седьмого знака',()=>{
  const box=node('ModifiedOccurrences',[node('Occurrence',[
    node('OriginalStart',start),node('Start',end.replace('Z','.1234567Z'))])]);
  assert.equal(direct([box]),'Изменение: 2028-01-01 10:00:00 UTC → 2028-01-01 11:00:00.1234567 UTC\nПропуски: неизвестно');
});
test('прямой мастер: пропуск',()=>{
  assert.equal(direct([deleted]),'Изменения: неизвестно\nПропуск: 2028-01-02 10:00:00 UTC');
});
test('прямой мастер: конфликт списков не отменяет связь с карточкой',()=>{
  assert.equal(direct([modified,skips(start)]),'Изменения: неизвестно\nПропуски: неизвестно');
  assert.equal(direct([node('ModifiedOccurrences',[...modified.children,...modified.children]),deleted]),
    'Изменения: неизвестно\nПропуск: 2028-01-02 10:00:00 UTC');
});
test('прямой мастер: обязательны ID, версия и UID карточки',()=>{
  for(const change of [{id:'other'},{ck:'old'},{uid:'other'}])assert.equal(direct([],change),null);
  for(const change of [{id:' '},{ck:' '},{uid:' '},{type:'Single'}])
    assert.equal(direct([],change,{detail:{...masterDetail,...change}}),null);
});
test('прямой мастер: проверка владельца, папки и признаков встречи',()=>{
  for(const context of [{owner:'other@example.invalid'},{folder:'other'},{detail:{...masterDetail,mine:'Accept'}},
    {detail:{...masterDetail,sent:false}}])assert.equal(direct([],{},context),null);
  for(const change of [{meeting:false},{cancelled:true},{allDay:true}])assert.equal(direct([],change),null);
});
test('прямой мастер: правило и строго возрастающий интервал UTC',()=>{
  const a=start.replace('Z','.1Z'),b=start.replace('Z','.1000001+00:00');
  assert.equal(direct([],{start:a,end:b}),'Изменения: неизвестно\nПропуски: неизвестно');
  for(const change of [{start:b,end:a},{end:start},{interval:'0'},{tag:'Start',replace:el=>[el,el]}])
    assert.equal(direct([],change),null);
});
const offset=start.slice(0,-1)+'+00:00';
function stages(row={},master={}){
  const docs=responses({rid:offset,...row},master,[modified,deleted]),calls=[];
  const parser={parseFromString(key){calls.push(key);return docs[key];}};
  const step=env.RecurrenceMasterView.begin(parser,'row',{owner,folder,detail});
  assert.deepEqual(calls,['row']);
  return {step,calls};
}
test('до masterDetail доступны только ссылка и продолжение, каждый ответ читается один раз',()=>{
  const {step,calls}=stages();
  assert.deepEqual(Object.keys(step).sort(),['readMaster','seriesId']);
  assert.equal(step.seriesId,'master');
  assert.throws(()=>{step.seriesId='other';},TypeError);
  const finish=step.readMaster('master');
  assert.equal(typeof finish,'function');
  assert.deepEqual(Object.keys(finish),[]);
  const {row,master,text}=finish(masterDetail);
  assert.deepEqual([row.recurrenceId,master.id,text],[start,'master',view()]);
  assert.equal(step.readMaster('master'),null);
  assert.equal(finish(masterDetail),null);
  assert.deepEqual(calls,['row','master']);
});
test('отказ на первой неподтверждённой стадии',()=>{
  for(const row of [{link:null},{link:'row'},{ck:'old'},{uid:'other'},{rid:'bad'}])
    assert.equal(stages(row).step,null);
  for(const master of [{id:'other'},{uid:'other'},{ck:''},{cancelled:true},{end:start},{folder:'other'}])
    assert.equal(stages({},master).step.readMaster('master'),null);
  for(const d of [null,{...masterDetail,id:'other'},{...masterDetail,ck:'old'},{...masterDetail,sent:false}])
    assert.equal(stages().step.readMaster('master')(d),null);
});
async function load({type='Occurrence',row={},master={},boxes=[modified,deleted],d={},stale,fail}={}){
  const id=type+'&1',link='M+2=',calls=[];
  const docs=responses({id,type,link,rid:offset,...row},{id:link,...master},boxes);
  const parser={parseFromString(key){calls.push(key);return docs[key];}};
  let checks=0,reads=0;
  const io={
    checkCurrent(){calls.push('check');if(++checks===stale)throw Error('IdentityChanged');},
    async read(...args){calls.push(args);if(++reads===fail)throw Error('GetItem');return reads===1?'row':'master';},
    async orgDetail(...args){calls.push(args);if(++reads===fail)throw Error('detail');return {...masterDetail,id:link,...d};}
  };
  const result=await env.RecurrenceMasterView.load(parser,{owner,folder,detail:{...detail,id,type}},io);
  const get=key=>['GetItem',env.MeetingWire.seriesRequest(key)];
  const order=['check',get(id),'check','row','check',get(link),'check','master','check',[link],'check'];
  return {result,calls,order};
}
test('чтение серии: точные запросы и ID, один разбор до следующего чтения',async()=>{
  for(const type of ['Occurrence','Exception']){
    const {result,calls,order}=await load({type,row:type==='Exception'?moved:{}});
    assert.deepEqual(calls,order);
    assert.deepEqual(Object.keys(result).sort(),['master','row','text']);
    assert.deepEqual([result.row.id,result.row.recurrenceId,result.master.id,result.text],[type+'&1',start,'M+2=',view()]);
  }
});
const skips=value=>node('DeletedOccurrences',[skipped('02'),node('DeletedOccurrence',[node('Start',value)])]);
const base=start.slice(0,-1);
for(const type of ['Exception','Occurrence']){
  test(`${type}: противоречие End при совпадении слота и Start до orgDetail`,async()=>{
    const context={...card,detail:{...detail,type}};
    const finish=moved.end.replace('Z','.1Z'),other=moved.end.replace('Z','.1000001+00:00');
    for(const actual of [end,start])for(const [original,reported,conflict] of [
      [start,other,true],[start,'2028-01-01T13:00:00Z',true],
      [start,moved.end.replace('Z','.1000000+00:00'),false],[start,undefined,false],
      [base+'.0000001Z',other,false]
    ]){
      const row={type,start:actual,end:finish};
      const boxes=[node('ModifiedOccurrences',[node('Occurrence',[
        node('OriginalStart',original),node('Start',actual.replace('Z','+00:00')),
        ...(reported?[node('End',reported)]:[])
      ])])];
      const reject=conflict&&(type==='Exception'||actual!==start);
      const {result,calls,order}=await load({type,row,boxes});
      assert.deepEqual(calls,reject?order.slice(0,8):order);
      const projected=project(row,context,['row','master'],boxes);
      if(reject)assert.deepEqual([result,projected],[null,null]);
      else assert.deepEqual([result.row.end,projected.row.end],[finish,finish]);
    }
  });
}
test('Occurrence: противоречие для сдвинутого экземпляра до orgDetail',async()=>{
  for(const actual of ['2028-01-02T10:00:00Z',base+'.0000001Z',end.replace('Z','.0000001+00:00')]){
    const row={start:actual,end:'2028-01-02T11:00:00Z'};
    const {result,calls,order}=await load({row});
    assert.deepEqual(calls,order.slice(0,8));
    assert.equal(result,null);
    assert.equal(project(row,card,['row','master']),null);
  }
});
test('Occurrence без сдвига допускает перенос в сводке мастера',()=>{
  assert.equal(project({start:base+'.0000000Z'},card,['row','master']).text,view());
});
test('Occurrence со сдвигом: совпадение UTC, другой слот или отсутствие списка',()=>{
  const row={start:end.replace('Z','.0000000+00:00'),end:moved.end};
  for(const [rid,boxes] of [[offset,[modified]],[base+'.0000001Z',[modified]],[offset,[]]]){
    const result=project({...row,rid},card,['row','master'],boxes);
    assert.equal(result.row.start,row.start);
    assert.equal(result.text,view({},{},card,boxes));
  }
});
test('Exception: явное расхождение Start останавливает чтение до orgDetail, даже без сдвига экземпляра',async()=>{
  for(const actual of [start,'2028-01-01T11:00:00.0000001+00:00']){
    const {result,calls,order}=await load({type:'Exception',row:{start:actual,end:'2028-01-01T12:00:00Z'}});
    assert.equal(result,null);
    assert.deepEqual(calls,order.slice(0,8));
  }
});
test('Exception: неполная запись не подтверждает перенос, совпадение не отменяет пропуск',async()=>{
  const type='Exception',row={start:end,end:'2028-01-01T12:00:00Z'};
  const partial=node('ModifiedOccurrences',[node('Occurrence',[node('OriginalStart',start)])]);
  const ok=await load({type,row,boxes:[partial]});
  assert.deepEqual(ok.calls,ok.order);
  assert.equal(ok.result.text,'Изменения: неизвестно\nПропуски: неизвестно');
  const skipped=await load({type,row,boxes:[modified,skips(start)]});
  assert.equal(skipped.result,null);
  assert.deepEqual(skipped.calls,skipped.order.slice(0,8));
});
test('пропуск исходного RecurrenceId: отказ сразу после разбора мастера',async()=>{
  for(const type of ['Occurrence','Exception'])for(const [rid,skip] of [
    [offset,start],[start,offset],[base+'.1Z',base+'.1000000+00:00'],[base+'.1234567+00:00',base+'.1234567Z']
  ]){
    const row=type==='Exception'?{rid,start:end,end:'2028-01-01T12:00:00Z'}:{rid};
    const {result,calls,order}=await load({type,row,boxes:[skips(skip)]});
    assert.equal(result,null);
    assert.deepEqual(calls,order.slice(0,8));
  }
});
test('соседний день, фактическая дата переноса, отсутствие списков и иной седьмой знак допустимы',async()=>{
  for(const options of [{boxes:[deleted]},
    {type:'Exception',row:{start:'2028-01-02T10:00:00Z',end:'2028-01-02T11:00:00Z'},boxes:[deleted]},
    {boxes:[]},{row:{rid:base+'.1234567Z'},boxes:[skips(base+'.1234568+00:00')]}]){
    const {result,calls,order}=await load(options);
    assert.deepEqual(calls,order);
    assert.ok(result.text);
  }
});
test('отказ останавливает чтение серии на текущем этапе',async()=>{
  for(const [options,n] of [[{row:{ck:'old'}},4],[{master:{id:'other'}},8],[{d:{ck:'old'}},11],
    [{fail:1},3],[{fail:2},7],[{fail:3},11]]){
    const {result,calls,order}=await load(options);
    assert.equal(result,null);
    assert.deepEqual(calls,order.slice(0,n));
  }
});
test('смена контекста до и после каждого ожидания исключает дальнейший разбор и чтение',async()=>{
  for(const [i,n] of [1,3,5,7,9,11].entries()){
    const {result,calls,order}=await load({stale:i+1});
    assert.equal(result,null);
    assert.deepEqual(calls,order.slice(0,n));
  }
});
for(const type of ['Exception','Occurrence']){
  test(`${type}: недостоверные границы исключают чтение мастера`,async()=>{
    const context={...card,detail:{...detail,type}};
    async function reject(fields){
      const row={type,...fields};
      assert.equal(project(row,context,['row']),null);
      const {result,calls,order}=await load({type,row});
      assert.equal(result,null);
      assert.deepEqual(calls,order.slice(0,4));
    }
    // Мастер сообщает 11:00 вместо сохранённого в Start текста 10:00.
    for(const tag of ['Start','End'])for(const replace of [
      el=>({...el,getAttributeNS:()=> 'true'}),el=>({...el,children:[node('Value',el.textContent)]}),
      ()=>[],el=>[el,el],el=>[el,{...el,namespaceURI:m}]
    ])await reject({tag,replace});
    for(const end of ['2028-02-30T12:00:00Z','2028-01-01T12:00:00+01:00',
      base+'.12345678Z',base+'.1234567+00:00',base+'.1234566Z'])
      await reject({start:base+'.1234567Z',end});
  });
}
test('проекция: перенос с точностью до седьмого знака, в том числе без списков',()=>{
  const context={...card,detail:{...detail,type:'Exception'}};
  const actual=end.slice(0,-1)+'.1234567',later=end.slice(0,-1)+'.1234568';
  const box=node('ModifiedOccurrences',[node('Occurrence',[node('OriginalStart',start),node('Start',actual+'Z')])]);
  for(const boxes of [[box],[]]){
    const row={...moved,start:actual+'+00:00',end:later+'Z'};
    const result=project(row,context,['row','master'],boxes);
    assert.deepEqual([result.row.start,result.row.end],[row.start,row.end]);
    if(!boxes.length)assert.equal(result.text,'Изменения: неизвестно\nПропуски: неизвестно');
  }
});
function project(row,context,order,boxes=[modified,deleted]){
  const docs=responses({rid:offset,...row},{start:offset},boxes),calls=[];
  function freeze(obj){
    for(const v of Object.values(obj))if(v&&typeof v==='object')freeze(v);
    Object.freeze(obj);
  }
  freeze(docs);
  const parser={parseFromString(key){calls.push(key);return docs[key];}};
  const result=env.RecurrenceMasterView.project(parser,'row','master',context);
  assert.deepEqual(calls,order);
  return result;
}
test('проекция карточки: исходный слот и фактическое начало, затем мастер и сводка',()=>{
  for(const type of ['Occurrence','Exception']){
    const actual=type==='Exception'?end:start;
    const {row,master,text}=project({type,start:actual,end:'2028-01-01T12:00:00Z'},
      {...card,detail:{...detail,type}},['row','master']);
    assert.deepEqual([row.id,row.ck,row.itemType,row.recurrenceId,row.start],['row','v1',type,start,actual]);
    assert.deepEqual([row.seriesId,master.id,master.ck,master.start],['master','master','v2',offset]);
    assert.ok(master.recurrence);
    assert.equal(text,view());
  }
});
test('проекция отклоняет неверную связь и рассинхронизацию каждой версии',()=>{
  for(const link of [null,'row','other'])assert.equal(project({link},card,['row']),null);
  assert.equal(project({},{...card,detail:{...detail,ck:'old'}},['row']),null);
  assert.equal(project({},{...card,masterDetail:{...masterDetail,ck:'old'}},['row','master']),null);
});
test('исходный series принимает Z и отвергает +00:00',()=>{
  const series=rid=>env.MeetingWire.series({parseFromString:()=>instance({rid})},'row');
  assert.equal(series(start).recurrenceId,start);
  assert.throws(()=>series(offset),{code:'InvalidResponse'});
});
test('RecurrenceId +00:00 только в проекции, исходный узел неизменяем',()=>{
  for(const type of ['Occurrence','Exception'])for(const fraction of ['','.1234567']){
    const context={...card,detail:{...detail,type}},base=start.slice(0,-1)+fraction;
    const row=type==='Exception'?moved:{type};
    const expected=view({...row,rid:base+'Z'},{},context);
    assert.ok(expected);
    assert.equal(view({...row,rid:base+'+00:00',tag:'RecurrenceId',replace:Object.freeze},{},context),expected);
  }
});
test('Start мастера с +00:00 независимо от RecurrenceId',()=>{
  assert.equal(view({},{start:offset}),view());
});
test('проверки экземпляра и мастера при +00:00',()=>{
  for(const replace of [el=>[el,el],el=>({...el,getAttributeNS:()=> 'true'}),
    el=>({...el,namespaceURI:m}),el=>node('Wrapper',[el]),el=>({...el,children:[node('Value')]})])
    assert.equal(view({rid:offset,tag:'RecurrenceId',replace}),null);
  for(const rid of ['2028-02-30T10:00:00+00:00',offset.slice(0,-6),offset.slice(0,-6)+'+01:00'])
    assert.equal(view({rid}),null);
  assert.equal(view({rid:offset,uid:'other'}),null);
  assert.equal(view({rid:offset},{ck:'old'}),null);
});
for(const tag of ['IsCancelled','IsAllDayEvent','IsMeeting']){
  for(const [kind,replace] of [['отсутствует',()=>[]],['неверен',()=>node(tag,'oops')],
    ['дублирован',el=>[el,el]],['вложение',el=>({...el,children:[node('Value')]})],
    ['nil',el=>({...el,getAttributeNS:()=> 'true'})],['чужой namespace',el=>({...el,namespaceURI:m})]]){
    test(`${tag}: ${kind} в любом ответе`,()=>{
      const change={tag,replace};
      assert.deepEqual([view(change),view({},change)],[null,null]);
    });
  }
}
test('Date.parse нормализует 30 февраля, карточка должна отказать во всех трёх полях',()=>{
  const bad='2028-02-30T10:00:00Z';
  assert.equal(Date.parse(bad),Date.parse('2028-03-01T10:00:00Z'));
  assert.deepEqual([view({rid:bad}),view({},{start:bad,end:'2028-03-02T10:00:00Z'}),view({},{end:bad})],
    [null,null,null]);
});
test('только явное UTC, реальный день и строго возрастающие границы',()=>{
  for(const bad of ['2027-02-29T10:00:00Z','2028-01-01T24:00:00Z','0000-01-01T10:00:00Z',
    '2028-01-01','2028-01-01T10:00:00','2028-01-01T10:00:00+01:00','2028-01-01T10:00:00.12345678Z']){
    assert.equal(view({rid:bad}),null);
    assert.equal(view({},{start:bad,end:'2029-01-01T10:00:00Z'}),null);
    assert.equal(view({},{start:'0001-01-01T10:00:00Z',end:bad}),null);
  }
  const rid='2028-02-29T10:00:00.1Z',later='2028-02-29T10:00:00.1000001+00:00';
  assert.equal(view({rid},{start:later,end:rid}),null);
  assert.equal(view({rid},{start:rid,end:later},card,[]),'Изменения: неизвестно\nПропуски: неизвестно');
});
test('Start без OriginalStart не доказывает перенос, отсутствие не означает пустоту',()=>{
  const partial=node('ModifiedOccurrences',[node('Occurrence',[node('Start',end)])]);
  assert.equal(view({},{},card,[partial,deleted]),'Изменения: неизвестно\nПропуск: 2028-01-02 10:00:00 UTC');
  assert.equal(view({},{},card,[node('ModifiedOccurrences')]),'Изменения: нет\nПропуски: неизвестно');
  const many=node('DeletedOccurrences',['02','03','04','05'].map(skipped));
  assert.match(view({},{},card,[many]),/^Изменения: неизвестно(\nПропуск: [^\n]+){3} \(ещё: 1\)$/);
});
test('явная связь разных ID и валидная серия обязательны',()=>{
  for(const row of [{link:null},{link:''},{link:'other'},{rid:''},{type:'Exception'}])assert.equal(view(row),null);
  assert.equal(view({link:'row'},{id:'row'},{...card,masterDetail:{...masterDetail,id:'row'}}),null);
  for(const master of [{type:'Single'},{interval:'0'},{end:start}])assert.equal(view({},master),null);
});
test('оба ответа сверяются с независимой карточкой, включая обе версии',()=>{
  for(const change of [{id:'other'},{uid:'other'},{folder:'other'},{org:'other@example.invalid'},{ck:''},{ck:'old'},
    {cancelled:true},{meeting:false},{allDay:true}]){
    assert.equal(view(change),null);assert.equal(view({},change),null);
  }
  for(const key of ['detail','masterDetail'])for(const change of [{mine:'Accept'},{sent:false},{ck:'old'},{uid:''},{org:''},{folder:''}])
    assert.equal(view({},{},{...card,[key]:{...card[key],...change}}),null);
  for(const change of [{owner:'other@example.invalid'},{folder:'other'},{masterDetail:null}])
    assert.equal(view({},{},{...card,...change}),null);
  assert.equal(view({link:'other'},{id:'other'}),null);
  assert.equal(view({uid:'other'},{uid:'other'}),null);
});
